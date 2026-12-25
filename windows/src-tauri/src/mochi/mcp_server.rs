//! Servidor MCP local loopback autenticado do núcleo Mochi/Lumen.
//!
//! Expõe exclusivamente em `127.0.0.1:0` (nunca `0.0.0.0`) um protocolo NDJSON
//! protegido por handshake de token aleatório de 32 bytes (comparado em tempo
//! constante via `subtle`) para ser ponteado pelo `--mcp` do `coucou-hook`.

use std::collections::VecDeque;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use ring::rand::{SecureRandom, SystemRandom};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use subtle::ConstantTimeEq;
use tauri::AppHandle;
use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::watch;

use super::approval_bridge::TauriApprovalRequester;
use super::audit::{AuditDecision, AuditResult};
use super::permissions::{
    ApprovalPromptRequest, ApprovalRequester, DefaultDenyRequester, UserApprovalReply,
};
use super::registry::RiskLevel;
use super::MochiRuntime;

pub const MCP_ENDPOINT_FILE_NAME: &str = "mochi-mcp-endpoint.json";
pub const MCP_PROTOCOL_VERSION: &str = "2025-06-18";
pub const PROPOR_DELEGACAO_ID: &str = "propor_delegacao";
pub const STATUS_DELEGACAO_ID: &str = "status_delegacao";

const AUTH_TIMEOUT: Duration = Duration::from_secs(2);
const MAX_AUTH_LINE_BYTES: usize = 4 * 1024;
const MAX_RPC_LINE_BYTES: usize = 1024 * 1024;
const MAX_PROPOSTAS_HIST: usize = 10;

/// Estado de ciclo de vida de uma proposta externa de delegação.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum EstadoProposta {
    AguardandoAprovacao,
    AprovadaAberta,
    AprovadaFalhou,
    Negada,
    Expirada,
    Cancelada,
    BloqueadaPausa,
}

/// Registro resumido em memória (nunca guarda tarefa, pasta nem erro cru).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct RegistroProposta {
    pub proposta_id: String,
    pub agente: String,
    pub estado: EstadoProposta,
    pub motivo: &'static str,
    pub atualizada_em: i64,
}

type DesfechoCallback = Arc<dyn Fn(&RegistroProposta) + Send + Sync>;

fn agora_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Metadados de descoberta local gravados atomicamente enquanto o servidor está ativo.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct McpEndpoint {
    pub version: u32,
    pub port: u16,
    pub token: String,
    pub pid: u32,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct AuthRequest {
    token: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct ProporDelegacaoArgs {
    agente: String,
    pasta: String,
    tarefa: String,
}

struct PropostaDelegacaoValidada {
    agente_mcp: &'static str,
    agente_delegar: &'static str,
    rotulo: &'static str,
    pasta: String,
    tarefa: String,
}

#[cfg(test)]
type LaunchDelegacaoFn = Arc<dyn Fn(&str, &str, &str) -> Result<String, String> + Send + Sync>;

#[derive(Clone)]
struct DelegacaoExternaState {
    pendente: Arc<AtomicBool>,
    next_id: Arc<AtomicU64>,
    propostas: Arc<Mutex<VecDeque<RegistroProposta>>>,
    on_desfecho: Option<DesfechoCallback>,
    #[cfg(test)]
    projetos_override: Option<Vec<String>>,
    #[cfg(test)]
    launcher: LaunchDelegacaoFn,
    #[cfg(test)]
    pausado_override: Option<Arc<AtomicBool>>,
}

impl DelegacaoExternaState {
    fn production(app: Option<AppHandle>) -> Self {
        let on_desfecho: Option<DesfechoCallback> = app.map(|app_handle| {
            let cb: DesfechoCallback = Arc::new(move |registro: &RegistroProposta| {
                crate::nanobot::registrar_desfecho_proposta(&app_handle, registro);
            });
            cb
        });
        Self {
            pendente: Arc::new(AtomicBool::new(false)),
            next_id: Arc::new(AtomicU64::new(1)),
            propostas: Arc::new(Mutex::new(VecDeque::new())),
            on_desfecho,
            #[cfg(test)]
            projetos_override: None,
            #[cfg(test)]
            launcher: Arc::new(crate::delegar::abrir_por_clique),
            #[cfg(test)]
            pausado_override: None,
        }
    }

    fn esta_pausado(&self) -> bool {
        #[cfg(test)]
        if let Some(ref flag) = self.pausado_override {
            return flag.load(Ordering::Relaxed);
        }
        crate::integrations::PAUSED.load(Ordering::Relaxed) || crate::proativo::pausa_global_ativa()
    }

    fn registrar(&self, agente: &str, estado: EstadoProposta, motivo: &'static str) -> String {
        let seq = self.next_id.fetch_add(1, Ordering::Relaxed);
        let proposta_id = format!("prop-{seq}");
        let registro = RegistroProposta {
            proposta_id: proposta_id.clone(),
            agente: agente.to_string(),
            estado,
            motivo,
            atualizada_em: agora_ms(),
        };
        if let Ok(mut hist) = self.propostas.lock() {
            hist.push_back(registro);
            while hist.len() > MAX_PROPOSTAS_HIST {
                hist.pop_front();
            }
        }
        proposta_id
    }

    fn atualizar(&self, proposta_id: &str, estado: EstadoProposta, motivo: &'static str) {
        let atualizado = {
            let Ok(mut hist) = self.propostas.lock() else {
                return;
            };
            let Some(item) = hist.iter_mut().find(|p| p.proposta_id == proposta_id) else {
                return;
            };
            item.estado = estado;
            item.motivo = motivo;
            item.atualizada_em = agora_ms();
            item.clone()
        };
        if let Some(ref cb) = self.on_desfecho {
            cb(&atualizado);
        }
    }

    fn consultar(&self, proposta_id: Option<&str>) -> Result<Option<RegistroProposta>, String> {
        let hist = self
            .propostas
            .lock()
            .map_err(|_| "histórico de propostas indisponível.".to_string())?;
        match proposta_id {
            None => Ok(hist.back().cloned()),
            Some(id) => hist
                .iter()
                .find(|p| p.proposta_id == id)
                .cloned()
                .map(Some)
                .ok_or_else(|| "proposta_id não encontrado.".to_string()),
        }
    }

    fn projetos(&self) -> Vec<String> {
        #[cfg(test)]
        if let Some(ref lista) = self.projetos_override {
            return lista.clone();
        }
        crate::delegar::projetos()
    }

    fn lancar(&self, pasta: &str, tarefa: &str, agente_delegar: &str) -> Result<String, String> {
        #[cfg(test)]
        {
            (self.launcher)(pasta, tarefa, agente_delegar)
        }
        #[cfg(not(test))]
        {
            crate::delegar::abrir_por_clique(pasta, tarefa, agente_delegar)
        }
    }
}

struct PropostaPendenteGuard(Arc<AtomicBool>);

impl Drop for PropostaPendenteGuard {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

fn propor_delegacao_descriptor() -> Value {
    json!({
        "name": PROPOR_DELEGACAO_ID,
        "description": "Propõe abrir uma sessão do Claude Code, Codex ou Antigravity (agy) numa pasta de projeto permitida, com a tarefa desejada. Só propõe e devolve imediatamente que aguarda aprovação; nada executa até o dono clicar no cartão de confirmação.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "agente": {
                    "type": "string",
                    "enum": ["claude", "codex", "agy"]
                },
                "pasta": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 260
                },
                "tarefa": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": crate::delegar::MAX_PEDIDO
                }
            },
            "required": ["agente", "pasta", "tarefa"],
            "additionalProperties": false
        }
    })
}

fn status_delegacao_descriptor() -> Value {
    json!({
        "name": STATUS_DELEGACAO_ID,
        "description": "Consulta (somente leitura) o desfecho da última proposta de delegação ou de uma proposta específica pelo proposta_id. Não aprova, não nega e não lança agentes.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "proposta_id": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 64
                }
            },
            "additionalProperties": false
        }
    })
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct StatusDelegacaoArgs {
    proposta_id: Option<String>,
}

fn validar_proposta_delegacao(
    args: &Value,
    projetos_permitidos: &[String],
) -> Result<PropostaDelegacaoValidada, String> {
    let parsed: ProporDelegacaoArgs = serde_json::from_value(args.clone())
        .map_err(|e| format!("argumentos inválidos para {PROPOR_DELEGACAO_ID}: {e}"))?;
    let (agente_mcp, agente_delegar, rotulo) = match parsed.agente.as_str() {
        "claude" => ("claude", "claude", "Claude Code"),
        "codex" => ("codex", "codex", "Codex"),
        "agy" => ("agy", "antigravity", "Antigravity (agy)"),
        _ => return Err("agente inválido: use claude, codex ou agy.".to_string()),
    };
    let pasta = crate::delegar::resolver_projeto(&parsed.pasta, projetos_permitidos)
        .map_err(|e| e.to_string())?;
    let tarefa = crate::delegar::validar_pedido(&parsed.tarefa).map_err(|e| e.to_string())?;
    Ok(PropostaDelegacaoValidada {
        agente_mcp,
        agente_delegar,
        rotulo,
        pasta,
        tarefa,
    })
}

fn resumo_proposta(rotulo: &str, pasta: &str, tarefa: &str) -> String {
    let tarefa_linha = tarefa.replace("\r\n", " / ").replace(['\n', '\r'], " / ");
    format!("Pedido externo para {rotulo} na pasta \"{pasta}\" com a tarefa: \"{tarefa_linha}\"")
}

#[cfg(test)]
type ApprovalRequesterFactory =
    Arc<dyn Fn(&MochiRuntime, u64) -> Arc<dyn ApprovalRequester> + Send + Sync>;

#[derive(Clone)]
enum McpRequesterSource {
    App(AppHandle),
    Custom(Arc<dyn ApprovalRequester>),
    #[cfg(test)]
    Factory(ApprovalRequesterFactory),
}

struct McpActiveRunGuard<'a> {
    runtime: &'a MochiRuntime,
    run_id: u64,
}

impl Drop for McpActiveRunGuard<'_> {
    fn drop(&mut self) {
        self.runtime.finish_run(self.run_id);
    }
}

/// Handle de ciclo de vida do servidor MCP local.
#[derive(Debug)]
pub struct McpServerHandle {
    #[cfg(test)]
    port: u16,
    endpoint_path: PathBuf,
    shutdown_tx: watch::Sender<bool>,
    accept_task: tokio::task::JoinHandle<()>,
    stopped: AtomicBool,
}

impl McpServerHandle {
    /// Inicia o listener loopback em `127.0.0.1:0`, grava o endpoint e aceita clientes autenticados.
    pub async fn start(
        runtime: MochiRuntime,
        app: Option<AppHandle>,
        endpoint_path: PathBuf,
    ) -> Result<Self, String> {
        let delegacao = DelegacaoExternaState::production(app.clone());
        let requester_source = match app {
            Some(app_handle) => McpRequesterSource::App(app_handle),
            None => McpRequesterSource::Custom(Arc::new(DefaultDenyRequester)),
        };
        Self::start_with_source(runtime, requester_source, endpoint_path, delegacao).await
    }

    /// Inicia o servidor com um `ApprovalRequester` explícito (isolando testes unitários da UI Tauri).
    #[cfg(test)]
    pub async fn start_with_requester(
        runtime: MochiRuntime,
        requester: Arc<dyn ApprovalRequester>,
        endpoint_path: PathBuf,
    ) -> Result<Self, String> {
        Self::start_with_source(
            runtime,
            McpRequesterSource::Custom(requester),
            endpoint_path,
            DelegacaoExternaState::production(None),
        )
        .await
    }

    #[cfg(test)]
    pub(crate) async fn start_with_requester_factory(
        runtime: MochiRuntime,
        factory: ApprovalRequesterFactory,
        endpoint_path: PathBuf,
    ) -> Result<Self, String> {
        Self::start_with_source(
            runtime,
            McpRequesterSource::Factory(factory),
            endpoint_path,
            DelegacaoExternaState::production(None),
        )
        .await
    }

    async fn start_with_source(
        runtime: MochiRuntime,
        requester_source: McpRequesterSource,
        endpoint_path: PathBuf,
        delegacao: DelegacaoExternaState,
    ) -> Result<Self, String> {
        let token = generate_token_hex()?;
        let listener = TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0)))
            .await
            .map_err(|e| format!("falha ao abrir listener MCP em 127.0.0.1:0: {e}"))?;
        let port = listener
            .local_addr()
            .map_err(|e| format!("falha ao ler porta do listener MCP: {e}"))?
            .port();

        let endpoint = McpEndpoint {
            version: 1,
            port,
            token: token.clone(),
            pid: std::process::id(),
        };
        write_endpoint_file(&endpoint_path, &endpoint)?;

        let (shutdown_tx, shutdown_rx) = watch::channel(false);
        let detached_runtime = runtime.detached_for_mcp();
        let accept_task = tokio::spawn(accept_loop(
            listener,
            detached_runtime,
            requester_source,
            delegacao,
            token,
            shutdown_rx,
        ));

        Ok(Self {
            #[cfg(test)]
            port,
            endpoint_path,
            shutdown_tx,
            accept_task,
            stopped: AtomicBool::new(false),
        })
    }

    #[cfg(test)]
    pub fn port(&self) -> u16 {
        self.port
    }

    /// Encerra o servidor e remove o arquivo de descoberta.
    pub fn shutdown(&self) {
        if self.stopped.swap(true, Ordering::SeqCst) {
            return;
        }
        let _ = self.shutdown_tx.send(true);
        self.accept_task.abort();
        let _ = std::fs::remove_file(&self.endpoint_path);
    }
}

impl Drop for McpServerHandle {
    fn drop(&mut self) {
        self.shutdown();
    }
}

/// Caminho padrão do arquivo de descoberta do servidor MCP local.
pub fn default_endpoint_path() -> PathBuf {
    crate::platform::local_dir().join(MCP_ENDPOINT_FILE_NAME)
}

/// Aceita apenas pares em endereço de loopback canônico (`127.0.0.0/8` ou `::1`).
pub fn is_allowed_peer(addr: SocketAddr) -> bool {
    addr.ip().to_canonical().is_loopback()
}

fn generate_token_hex() -> Result<String, String> {
    let rng = SystemRandom::new();
    let mut raw = [0u8; 32];
    rng.fill(&mut raw)
        .map_err(|_| "falha ao gerar entropia para o token MCP".to_string())?;
    let mut hex = String::with_capacity(64);
    for byte in raw {
        use std::fmt::Write as _;
        let _ = write!(&mut hex, "{byte:02x}");
    }
    Ok(hex)
}

fn constant_time_str_eq(a: &str, b: &str) -> bool {
    let a_bytes = a.as_bytes();
    let b_bytes = b.as_bytes();
    a_bytes.len() == b_bytes.len() && bool::from(a_bytes.ct_eq(b_bytes))
}

fn write_endpoint_file(path: &Path, endpoint: &McpEndpoint) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        crate::platform::ensure_private_dir(parent)
            .map_err(|e| format!("falha ao preparar diretório de endpoint MCP: {e}"))?;
    }
    let bytes = serde_json::to_vec(endpoint)
        .map_err(|e| format!("falha ao serializar endpoint MCP: {e}"))?;
    crate::tasks::store::write_atomic(path, &bytes)?;
    Ok(())
}

async fn accept_loop(
    listener: TcpListener,
    runtime: MochiRuntime,
    requester_source: McpRequesterSource,
    delegacao: DelegacaoExternaState,
    expected_token: String,
    mut shutdown_rx: watch::Receiver<bool>,
) {
    loop {
        if *shutdown_rx.borrow() {
            break;
        }
        tokio::select! {
            changed = shutdown_rx.changed() => {
                if changed.is_err() || *shutdown_rx.borrow() {
                    break;
                }
            }
            accepted = listener.accept() => {
                let (stream, peer_addr) = match accepted {
                    Ok(pair) => pair,
                    Err(err) => {
                        crate::log::line(format!("mochi mcp accept error: {err}"));
                        tokio::time::sleep(Duration::from_millis(50)).await;
                        continue;
                    }
                };
                if !is_allowed_peer(peer_addr) {
                    drop(stream);
                    continue;
                }
                let runtime_clone = runtime.clone();
                let source_clone = requester_source.clone();
                let delegacao_clone = delegacao.clone();
                let token_clone = expected_token.clone();
                let shutdown_clone = shutdown_rx.clone();
                tokio::spawn(async move {
                    handle_connection(
                        stream,
                        runtime_clone,
                        source_clone,
                        delegacao_clone,
                        token_clone,
                        shutdown_clone,
                    )
                    .await;
                });
            }
        }
    }
}

async fn handle_connection(
    stream: TcpStream,
    runtime: MochiRuntime,
    requester_source: McpRequesterSource,
    delegacao: DelegacaoExternaState,
    expected_token: String,
    mut shutdown_rx: watch::Receiver<bool>,
) {
    let (read_half, mut write_half) = stream.into_split();
    let mut reader = BufReader::new(read_half);

    let auth_line = match tokio::time::timeout(
        AUTH_TIMEOUT,
        read_bounded_line(&mut reader, MAX_AUTH_LINE_BYTES),
    )
    .await
    {
        Ok(Ok(Some(line))) => line,
        _ => return,
    };

    let Ok(auth) = serde_json::from_slice::<AuthRequest>(&auth_line) else {
        return;
    };
    if !constant_time_str_eq(&auth.token, &expected_token) {
        return;
    }

    if write_half.write_all(b"{\"ok\":true}\n").await.is_err() {
        return;
    }
    if write_half.flush().await.is_err() {
        return;
    }

    loop {
        if *shutdown_rx.borrow() {
            break;
        }
        let line_result = tokio::select! {
            changed = shutdown_rx.changed() => {
                if changed.is_err() || *shutdown_rx.borrow() {
                    break;
                }
                continue;
            }
            res = read_bounded_line(&mut reader, MAX_RPC_LINE_BYTES) => res,
        };

        let line = match line_result {
            Ok(Some(bytes)) => bytes,
            Ok(None) => break,
            Err(ReadLineError::TooLarge) => {
                let err = rpc_error(
                    Value::Null,
                    -32600,
                    "Invalid Request: linha JSON-RPC excede o limite de 1 MiB.",
                );
                let _ = write_json_line(&mut write_half, &err).await;
                break;
            }
            Err(ReadLineError::Io) => break,
        };

        if line.iter().all(|b| b.is_ascii_whitespace()) {
            continue;
        }

        if let Some(reply) =
            process_rpc_bytes(&line, &runtime, &requester_source, &delegacao, &shutdown_rx).await
        {
            if write_json_line(&mut write_half, &reply).await.is_err() {
                break;
            }
        }
    }
}

#[derive(Debug)]
enum ReadLineError {
    TooLarge,
    Io,
}

async fn read_bounded_line<R: AsyncBufRead + Unpin>(
    reader: &mut R,
    max_bytes: usize,
) -> Result<Option<Vec<u8>>, ReadLineError> {
    let mut buf = Vec::new();
    loop {
        let available = reader.fill_buf().await.map_err(|_| ReadLineError::Io)?;
        if available.is_empty() {
            if buf.is_empty() {
                return Ok(None);
            }
            if buf.last() == Some(&b'\r') {
                buf.pop();
            }
            return Ok(Some(buf));
        }

        if let Some(nl_pos) = available.iter().position(|&b| b == b'\n') {
            let take = nl_pos + 1;
            if buf.len().saturating_add(take) > max_bytes {
                return Err(ReadLineError::TooLarge);
            }
            buf.extend_from_slice(&available[..nl_pos]);
            reader.consume(take);
            if buf.last() == Some(&b'\r') {
                buf.pop();
            }
            return Ok(Some(buf));
        }

        let len = available.len();
        if buf.len().saturating_add(len) > max_bytes {
            return Err(ReadLineError::TooLarge);
        }
        buf.extend_from_slice(available);
        reader.consume(len);
    }
}

async fn write_json_line<W: tokio::io::AsyncWrite + Unpin>(
    writer: &mut W,
    value: &Value,
) -> std::io::Result<()> {
    let mut bytes = serde_json::to_vec(value)
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))?;
    bytes.push(b'\n');
    writer.write_all(&bytes).await?;
    writer.flush().await
}

fn is_valid_rpc_id(id: &Value) -> bool {
    id.is_string() || id.is_number() || id.is_null()
}

fn rpc_ok(id: Value, result: Value) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "result": result,
    })
}

fn rpc_error(id: Value, code: i64, message: impl Into<String>) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": {
            "code": code,
            "message": message.into(),
        },
    })
}

async fn process_rpc_bytes(
    bytes: &[u8],
    runtime: &MochiRuntime,
    requester_source: &McpRequesterSource,
    delegacao: &DelegacaoExternaState,
    shutdown_rx: &watch::Receiver<bool>,
) -> Option<Value> {
    let req: Value = match serde_json::from_slice(bytes) {
        Ok(value) => value,
        Err(_) => return Some(rpc_error(Value::Null, -32700, "Parse error")),
    };

    let Some(obj) = req.as_object() else {
        return Some(rpc_error(
            Value::Null,
            -32600,
            "Invalid Request: payload deve ser um objeto JSON.",
        ));
    };

    let raw_id = obj.get("id").cloned();
    if obj.get("jsonrpc").and_then(Value::as_str) != Some("2.0") {
        return Some(rpc_error(
            raw_id.filter(is_valid_rpc_id).unwrap_or(Value::Null),
            -32600,
            "Invalid Request: 'jsonrpc' deve ser '2.0'.",
        ));
    }

    if let Some(ref id_val) = raw_id {
        if !is_valid_rpc_id(id_val) {
            return Some(rpc_error(
                Value::Null,
                -32600,
                "Invalid Request: 'id' inválido.",
            ));
        }
    }

    let Some(method) = obj.get("method").and_then(Value::as_str) else {
        return Some(rpc_error(
            raw_id.unwrap_or(Value::Null),
            -32600,
            "Invalid Request: 'method' obrigatório.",
        ));
    };

    if raw_id.is_none() && method.starts_with("notifications/") {
        return None;
    }

    let Some(reply_id) = raw_id else {
        return Some(rpc_error(
            Value::Null,
            -32600,
            "Invalid Request: 'id' obrigatório.",
        ));
    };

    Some(
        dispatch_rpc_request(
            reply_id,
            method,
            obj.get("params"),
            runtime,
            requester_source,
            delegacao,
            shutdown_rx,
        )
        .await,
    )
}

async fn handle_propor_delegacao(
    id: Value,
    arguments: Value,
    runtime: &MochiRuntime,
    requester_source: &McpRequesterSource,
    delegacao: &DelegacaoExternaState,
    shutdown_rx: &watch::Receiver<bool>,
) -> Value {
    let err_reply = |msg: String| {
        rpc_ok(
            id.clone(),
            json!({
                "content": [{ "type": "text", "text": msg }],
                "isError": true,
            }),
        )
    };

    if delegacao.esta_pausado() {
        return err_reply("O assistente está em pausa; nenhum pedido pode ser enviado.".into());
    }

    let projetos = delegacao.projetos();
    let proposta = match validar_proposta_delegacao(&arguments, &projetos) {
        Ok(p) => p,
        Err(msg) => return err_reply(msg),
    };

    if delegacao
        .pendente
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return err_reply("Já existe um pedido externo de delegação aguardando aprovação.".into());
    }
    let guard = PropostaPendenteGuard(Arc::clone(&delegacao.pendente));
    let proposta_id = delegacao.registrar(
        proposta.agente_mcp,
        EstadoProposta::AguardandoAprovacao,
        "aguardando aprovação do dono",
    );

    let prompt = ApprovalPromptRequest {
        tool_id: PROPOR_DELEGACAO_ID.to_string(),
        summary: resumo_proposta(proposta.rotulo, &proposta.pasta, &proposta.tarefa),
        // Sempre risco alto e sem "lembrar": nenhuma configuração pode dispensar o clique.
        risk: RiskLevel::High,
        allow_always: false,
    };

    let requester_arc: Arc<dyn ApprovalRequester> = match requester_source {
        McpRequesterSource::App(app_handle) => {
            Arc::new(TauriApprovalRequester::new(app_handle.clone()))
        }
        McpRequesterSource::Custom(req) => Arc::clone(req),
        #[cfg(test)]
        McpRequesterSource::Factory(factory) => factory(runtime, 0),
    };

    let runtime_clone = runtime.clone();
    let delegacao_clone = delegacao.clone();
    let mut shutdown_watch = shutdown_rx.clone();
    let agente_mcp = proposta.agente_mcp;
    let agente_delegar = proposta.agente_delegar;
    let pasta = proposta.pasta;
    let tarefa = proposta.tarefa;
    let proposta_id_task = proposta_id.clone();

    tokio::spawn(async move {
        let _guard = guard;
        let reply = tokio::select! {
            _ = super::wait_for_cancel(&mut shutdown_watch) => {
                let _ = runtime_clone.audit.record(
                    PROPOR_DELEGACAO_ID,
                    RiskLevel::High,
                    AuditDecision::Cancelled,
                    AuditResult::Cancelled,
                    &format!("delegação externa ({agente_mcp}): cancelada"),
                );
                delegacao_clone.atualizar(&proposta_id_task, EstadoProposta::Cancelada, "cancelada");
                return;
            }
            r = requester_arc.request(prompt) => r,
        };

        if *shutdown_watch.borrow() {
            let _ = runtime_clone.audit.record(
                PROPOR_DELEGACAO_ID,
                RiskLevel::High,
                AuditDecision::Cancelled,
                AuditResult::Cancelled,
                &format!("delegação externa ({agente_mcp}): cancelada"),
            );
            delegacao_clone.atualizar(&proposta_id_task, EstadoProposta::Cancelada, "cancelada");
            return;
        }

        if delegacao_clone.esta_pausado() {
            let _ = runtime_clone.audit.record(
                PROPOR_DELEGACAO_ID,
                RiskLevel::High,
                AuditDecision::BlockedPaused,
                AuditResult::Blocked,
                &format!("delegação externa ({agente_mcp}): bloqueada pela pausa"),
            );
            delegacao_clone.atualizar(
                &proposta_id_task,
                EstadoProposta::BloqueadaPausa,
                "bloqueada pela pausa",
            );
            return;
        }

        match reply {
            // Mesmo que o solicitante devolva AllowAlways, nunca é salvo em alwaysAllow.
            UserApprovalReply::AllowOnce | UserApprovalReply::AllowAlways => {
                let delegacao_exec = delegacao_clone.clone();
                let exec_res = tokio::task::spawn_blocking(move || {
                    delegacao_exec.lancar(&pasta, &tarefa, agente_delegar)
                })
                .await;
                match exec_res {
                    Ok(Ok(_)) => {
                        let _ = runtime_clone.audit.record(
                            PROPOR_DELEGACAO_ID,
                            RiskLevel::High,
                            AuditDecision::AllowedOnce,
                            AuditResult::Success,
                            &format!("delegação externa ({agente_mcp}): sessão aberta"),
                        );
                        delegacao_clone.atualizar(
                            &proposta_id_task,
                            EstadoProposta::AprovadaAberta,
                            "sessão aberta",
                        );
                    }
                    Ok(Err(_)) | Err(_) => {
                        let _ = runtime_clone.audit.record(
                            PROPOR_DELEGACAO_ID,
                            RiskLevel::High,
                            AuditDecision::AllowedOnce,
                            AuditResult::Failed,
                            &format!("delegação externa ({agente_mcp}): falhou"),
                        );
                        delegacao_clone.atualizar(
                            &proposta_id_task,
                            EstadoProposta::AprovadaFalhou,
                            "falha ao abrir sessão",
                        );
                    }
                }
            }
            UserApprovalReply::Timeout => {
                let _ = runtime_clone.audit.record(
                    PROPOR_DELEGACAO_ID,
                    RiskLevel::High,
                    AuditDecision::TimedOut,
                    AuditResult::Blocked,
                    &format!("delegação externa ({agente_mcp}): expirou sem clique"),
                );
                delegacao_clone.atualizar(
                    &proposta_id_task,
                    EstadoProposta::Expirada,
                    "expirou sem clique",
                );
            }
            UserApprovalReply::Deny
            | UserApprovalReply::Declined
            | UserApprovalReply::NoResponse => {
                let _ = runtime_clone.audit.record(
                    PROPOR_DELEGACAO_ID,
                    RiskLevel::High,
                    AuditDecision::Denied,
                    AuditResult::Blocked,
                    &format!("delegação externa ({agente_mcp}): recusada ou sem clique"),
                );
                delegacao_clone.atualizar(
                    &proposta_id_task,
                    EstadoProposta::Negada,
                    "negada ou sem clique",
                );
            }
        }
    });

    let payload = json!({
        "proposta_id": proposta_id,
        "status": "aguardando_aprovacao",
        "agente": agente_mcp,
        "mensagem": "Pedido enviado para aprovação do dono."
    });
    rpc_ok(
        id,
        json!({
            "content": [{ "type": "text", "text": payload.to_string() }],
            "isError": false,
        }),
    )
}

fn handle_status_delegacao(
    id: Value,
    arguments: Value,
    delegacao: &DelegacaoExternaState,
) -> Value {
    let err_reply = |msg: String| {
        rpc_ok(
            id.clone(),
            json!({
                "content": [{ "type": "text", "text": msg }],
                "isError": true,
            }),
        )
    };

    let parsed: StatusDelegacaoArgs = match serde_json::from_value(arguments) {
        Ok(args) => args,
        Err(e) => {
            return err_reply(format!(
                "argumentos inválidos para {STATUS_DELEGACAO_ID}: {e}"
            ))
        }
    };
    let filtro = parsed.proposta_id.as_deref().map(str::trim);
    if matches!(filtro, Some("")) {
        return err_reply("proposta_id inválido.".into());
    }

    match delegacao.consultar(filtro) {
        Ok(Some(reg)) => {
            let text = serde_json::to_string(&reg).unwrap_or_else(|_| "{}".to_string());
            rpc_ok(
                id,
                json!({
                    "content": [{ "type": "text", "text": text }],
                    "isError": false,
                }),
            )
        }
        Ok(None) => {
            let payload = json!({ "status": "nenhuma_proposta" });
            rpc_ok(
                id,
                json!({
                    "content": [{ "type": "text", "text": payload.to_string() }],
                    "isError": false,
                }),
            )
        }
        Err(msg) => err_reply(msg),
    }
}

async fn dispatch_rpc_request(
    id: Value,
    method: &str,
    params: Option<&Value>,
    runtime: &MochiRuntime,
    requester_source: &McpRequesterSource,
    delegacao: &DelegacaoExternaState,
    shutdown_rx: &watch::Receiver<bool>,
) -> Value {
    match method {
        "initialize" => rpc_ok(
            id,
            json!({
                "protocolVersion": MCP_PROTOCOL_VERSION,
                "capabilities": {
                    "tools": {}
                },
                "serverInfo": {
                    "name": "lumen-mochi",
                    "version": env!("CARGO_PKG_VERSION"),
                }
            }),
        ),
        "ping" => rpc_ok(id, json!({})),
        "tools/list" => {
            let mut tools: Vec<Value> = runtime
                .list_available(
                    &super::host::context(crate::integrations::PAUSED.load(Ordering::Relaxed))
                        .await,
                )
                .into_iter()
                .map(|desc| {
                    json!({
                        "name": desc.id,
                        "description": desc.description,
                        "inputSchema": desc.input_schema,
                    })
                })
                .collect();
            tools.push(propor_delegacao_descriptor());
            tools.push(status_delegacao_descriptor());
            rpc_ok(id, json!({ "tools": tools }))
        }
        "tools/call" => {
            let Some(params_obj) = params.and_then(Value::as_object) else {
                return rpc_error(
                    id,
                    -32602,
                    "Invalid params: 'params' deve ser um objeto JSON.",
                );
            };
            let Some(name) = params_obj
                .get("name")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
            else {
                return rpc_error(id, -32602, "Invalid params: 'params.name' é obrigatório.");
            };
            let arguments = match params_obj.get("arguments") {
                None | Some(Value::Null) => json!({}),
                Some(v @ Value::Object(_)) => v.clone(),
                Some(_) => {
                    return rpc_error(
                        id,
                        -32602,
                        "Invalid params: 'params.arguments' deve ser um objeto JSON.",
                    );
                }
            };

            if name == PROPOR_DELEGACAO_ID {
                return handle_propor_delegacao(
                    id,
                    arguments,
                    runtime,
                    requester_source,
                    delegacao,
                    shutdown_rx,
                )
                .await;
            }
            if name == STATUS_DELEGACAO_ID {
                return handle_status_delegacao(id, arguments, delegacao);
            }

            let (run_id, mut run_cancel_rx) = runtime.begin_run();
            let _run_guard = McpActiveRunGuard { runtime, run_id };
            let requester_arc: Arc<dyn ApprovalRequester> = match requester_source {
                McpRequesterSource::App(app_handle) => Arc::new(TauriApprovalRequester::for_run(
                    app_handle.clone(),
                    runtime.clone(),
                    run_id,
                )),
                McpRequesterSource::Custom(req) => Arc::clone(req),
                #[cfg(test)]
                McpRequesterSource::Factory(factory) => factory(runtime, run_id),
            };

            let (combined_tx, combined_rx) =
                watch::channel(*shutdown_rx.borrow() || *run_cancel_rx.borrow());
            let mut shutdown_watch = shutdown_rx.clone();
            let cancel_relay = tokio::spawn(async move {
                tokio::select! {
                    _ = super::wait_for_cancel(&mut shutdown_watch) => {
                        let _ = combined_tx.send(true);
                    }
                    _ = super::wait_for_cancel(&mut run_cancel_rx) => {
                        let _ = combined_tx.send(true);
                    }
                }
            });

            let outcome = runtime
                .invoke_tool(
                    name,
                    arguments,
                    // A pausa rápida corta também os pedidos que chegam pelo MCP.
                    &super::host::context(crate::integrations::PAUSED.load(Ordering::Relaxed))
                        .await,
                    requester_arc.as_ref(),
                    combined_rx,
                )
                .await;
            cancel_relay.abort();

            let result = match outcome {
                Ok(ok) => {
                    let text = match &ok.output {
                        Value::String(s) => s.clone(),
                        other => serde_json::to_string(other).unwrap_or_else(|_| other.to_string()),
                    };
                    json!({
                        "content": [{ "type": "text", "text": text }],
                        "isError": false,
                    })
                }
                Err(err) => json!({
                    "content": [{ "type": "text", "text": err.to_string() }],
                    "isError": true,
                }),
            };
            rpc_ok(id, result)
        }
        other => rpc_error(id, -32601, format!("Method not found: {other}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
    use std::sync::atomic::AtomicUsize;
    use std::sync::Arc;
    use tokio::io::{AsyncReadExt, BufReader};

    use crate::mochi::audit::{AuditDecision, AuditLog, AuditResult};
    use crate::mochi::permissions::{bootstrap_default_if_first_run, PermissionEngine};
    use crate::mochi::registry::{
        Availability, ExecutionContext, RiskLevel, ToolDefinition, ToolFuture, ToolRegistry,
    };

    struct TestDir {
        path: PathBuf,
    }

    impl TestDir {
        fn new(prefix: &str) -> Self {
            static SEQ: AtomicUsize = AtomicUsize::new(0);
            let seq = SEQ.fetch_add(1, Ordering::Relaxed);
            let dir = std::env::temp_dir().join(format!(
                "lumen-mcp-server-{prefix}-{}-{seq}",
                std::process::id()
            ));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            Self { path: dir }
        }
    }

    impl Drop for TestDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.path);
        }
    }

    async fn start_test_server(runtime: MochiRuntime, endpoint_path: PathBuf) -> McpServerHandle {
        McpServerHandle::start_with_requester(
            runtime,
            Arc::new(DefaultDenyRequester),
            endpoint_path,
        )
        .await
        .unwrap()
    }

    fn test_runtime(dir: &Path, registry: ToolRegistry) -> MochiRuntime {
        let perms_path = dir.join("permissions.json");
        let marker_path = dir.join("permissions.init");
        bootstrap_default_if_first_run(&perms_path, &marker_path).unwrap();
        let permissions = PermissionEngine::load_from(perms_path);
        let audit = AuditLog::load_from(dir.join("audit.jsonl"));
        MochiRuntime::new_with_parts(Arc::new(registry), Arc::new(permissions), Arc::new(audit))
    }

    async fn connect_and_auth(
        port: u16,
        token: &str,
    ) -> (
        BufReader<tokio::net::tcp::OwnedReadHalf>,
        tokio::net::tcp::OwnedWriteHalf,
    ) {
        let stream = TcpStream::connect(SocketAddr::from(([127, 0, 0, 1], port)))
            .await
            .unwrap();
        let (read_half, mut write_half) = stream.into_split();
        let mut reader = BufReader::new(read_half);
        let auth_line = format!("{}\n", json!({ "token": token }));
        write_half.write_all(auth_line.as_bytes()).await.unwrap();
        write_half.flush().await.unwrap();

        let mut reply = String::new();
        reader.read_line(&mut reply).await.unwrap();
        let parsed: Value = serde_json::from_str(reply.trim()).unwrap();
        assert_eq!(parsed, json!({ "ok": true }));
        (reader, write_half)
    }

    async fn rpc_roundtrip(
        reader: &mut BufReader<tokio::net::tcp::OwnedReadHalf>,
        writer: &mut tokio::net::tcp::OwnedWriteHalf,
        payload: Value,
    ) -> Value {
        let line = format!("{}\n", serde_json::to_string(&payload).unwrap());
        writer.write_all(line.as_bytes()).await.unwrap();
        writer.flush().await.unwrap();

        let mut reply = String::new();
        reader.read_line(&mut reply).await.unwrap();
        serde_json::from_str(reply.trim()).unwrap()
    }

    #[test]
    fn is_allowed_peer_accepts_only_loopback_addresses() {
        assert!(is_allowed_peer(SocketAddr::new(
            IpAddr::V4(Ipv4Addr::new(127, 0, 0, 1)),
            1234
        )));
        assert!(is_allowed_peer(SocketAddr::new(
            IpAddr::V4(Ipv4Addr::new(127, 0, 0, 42)),
            80
        )));
        assert!(is_allowed_peer(SocketAddr::new(
            IpAddr::V6(Ipv6Addr::LOCALHOST),
            443
        )));
        assert!(is_allowed_peer(SocketAddr::new(
            IpAddr::V6("::ffff:127.0.0.1".parse().unwrap()),
            9000
        )));

        assert!(!is_allowed_peer(SocketAddr::new(
            IpAddr::V4(Ipv4Addr::new(192, 168, 1, 50)),
            1234
        )));
        assert!(!is_allowed_peer(SocketAddr::new(
            IpAddr::V4(Ipv4Addr::new(10, 0, 0, 5)),
            1234
        )));
        assert!(!is_allowed_peer(SocketAddr::new(
            IpAddr::V4(Ipv4Addr::new(8, 8, 8, 8)),
            443
        )));
        assert!(!is_allowed_peer(SocketAddr::new(
            IpAddr::V6("::ffff:192.168.1.10".parse().unwrap()),
            1234
        )));
        assert!(!is_allowed_peer(SocketAddr::new(
            IpAddr::V4(Ipv4Addr::UNSPECIFIED),
            1234
        )));
        assert!(!is_allowed_peer(SocketAddr::new(
            IpAddr::V6(Ipv6Addr::UNSPECIFIED),
            1234
        )));
        assert!(!is_allowed_peer(SocketAddr::new(
            IpAddr::V6("2001:db8::1".parse().unwrap()),
            1234
        )));
    }

    #[tokio::test]
    async fn wrong_token_closes_connection_immediately() {
        let dir = TestDir::new("bad-token");
        let endpoint_path = dir.path.join(MCP_ENDPOINT_FILE_NAME);
        let runtime = test_runtime(&dir.path, ToolRegistry::with_default_tools());
        let handle = start_test_server(runtime, endpoint_path).await;

        let mut stream = TcpStream::connect(SocketAddr::from(([127, 0, 0, 1], handle.port())))
            .await
            .unwrap();
        let wrong = "0".repeat(64);
        let line = format!("{}\n", json!({ "token": wrong }));
        stream.write_all(line.as_bytes()).await.unwrap();
        stream.flush().await.unwrap();

        let mut buf = Vec::new();
        let n = tokio::time::timeout(Duration::from_secs(2), stream.read_to_end(&mut buf))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(n, 0);
        assert!(buf.is_empty());

        handle.shutdown();
    }

    #[tokio::test]
    async fn http_payload_is_rejected_and_closed() {
        let dir = TestDir::new("http");
        let endpoint_path = dir.path.join(MCP_ENDPOINT_FILE_NAME);
        let runtime = test_runtime(&dir.path, ToolRegistry::with_default_tools());
        let handle = start_test_server(runtime, endpoint_path).await;

        let mut stream = TcpStream::connect(SocketAddr::from(([127, 0, 0, 1], handle.port())))
            .await
            .unwrap();
        stream
            .write_all(b"POST / HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 2\r\n\r\n{}")
            .await
            .unwrap();
        stream.flush().await.unwrap();

        let mut buf = Vec::new();
        let n = tokio::time::timeout(Duration::from_secs(2), stream.read_to_end(&mut buf))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(n, 0);
        assert!(buf.is_empty());

        handle.shutdown();
    }

    fn unavailable_tool() -> ToolDefinition {
        fn exec(_args: Value, _ctx: ExecutionContext) -> ToolFuture {
            Box::pin(async { Ok(json!({ "ok": true })) })
        }
        ToolDefinition {
            id: "missing_dep",
            description: "Ferramenta indisponível no teste",
            input_schema: json!({
                "type": "object",
                "properties": {},
                "additionalProperties": false
            }),
            risk: RiskLevel::Low,
            timeout: Duration::from_secs(2),
            check_availability: |_| Availability::Unavailable {
                reason: "adapter ausente".to_string(),
            },
            dry_run: |_| Ok("unavailable".to_string()),
            execute: exec,
            verify: |_, _| Ok(()),
            audit_summary: |_, _| "unavailable".to_string(),
        }
    }

    #[tokio::test]
    async fn initialize_ping_and_tools_list_omits_unavailable() {
        let dir = TestDir::new("list");
        let endpoint_path = dir.path.join(MCP_ENDPOINT_FILE_NAME);
        let mut registry = ToolRegistry::with_default_tools();
        registry.register_and_enable(unavailable_tool()).unwrap();

        let disabled_only = ToolDefinition {
            id: "disabled_tool",
            description: "Nunca habilitada",
            ..unavailable_tool()
        };
        registry.register(disabled_only).unwrap();

        let runtime = test_runtime(&dir.path, registry);
        let handle = start_test_server(runtime, endpoint_path.clone()).await;
        let endpoint: McpEndpoint =
            serde_json::from_slice(&std::fs::read(&endpoint_path).unwrap()).unwrap();

        let (mut reader, mut writer) = connect_and_auth(endpoint.port, &endpoint.token).await;

        let init = rpc_roundtrip(
            &mut reader,
            &mut writer,
            json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": { "protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": { "name": "test", "version": "1.0" } }
            }),
        )
        .await;
        assert_eq!(init["result"]["protocolVersion"], MCP_PROTOCOL_VERSION);
        assert_eq!(init["result"]["serverInfo"]["name"], "lumen-mochi");

        writer
            .write_all(b"{\"jsonrpc\":\"2.0\",\"method\":\"notifications/initialized\"}\n")
            .await
            .unwrap();
        writer.flush().await.unwrap();

        let ping = rpc_roundtrip(
            &mut reader,
            &mut writer,
            json!({ "jsonrpc": "2.0", "id": 2, "method": "ping" }),
        )
        .await;
        assert_eq!(ping["id"], 2);
        assert_eq!(ping["result"], json!({}));

        let list = rpc_roundtrip(
            &mut reader,
            &mut writer,
            json!({ "jsonrpc": "2.0", "id": 3, "method": "tools/list" }),
        )
        .await;
        let tools = list["result"]["tools"].as_array().unwrap();
        // bloquear_tela depende só do Windows; as demais ferramentas precisam de capacidade do computador.
        // A de e-mail depende das contas deste computador, não do teste.
        let nomes: Vec<&str> = tools
            .iter()
            .map(|t| t["name"].as_str().unwrap())
            .filter(|n| *n != crate::mail::rascunho_tool::TOOL_ID)
            .collect();
        assert_eq!(
            nomes,
            if cfg!(windows) {
                vec![
                    "bloquear_tela",
                    "ping",
                    "propor_delegacao",
                    "status_delegacao",
                ]
            } else {
                vec!["ping", "propor_delegacao", "status_delegacao"]
            }
        );
        let ping = tools.iter().find(|t| t["name"] == "ping").unwrap();
        assert!(ping["inputSchema"].is_object());

        handle.shutdown();
    }

    #[tokio::test]
    async fn tools_call_ping_runs_through_permission_engine_and_logs_audit() {
        let dir = TestDir::new("call-ping");
        let endpoint_path = dir.path.join(MCP_ENDPOINT_FILE_NAME);
        let runtime = test_runtime(&dir.path, ToolRegistry::with_default_tools());
        let handle = start_test_server(runtime.clone(), endpoint_path.clone()).await;
        let endpoint: McpEndpoint =
            serde_json::from_slice(&std::fs::read(&endpoint_path).unwrap()).unwrap();

        let (mut reader, mut writer) = connect_and_auth(endpoint.port, &endpoint.token).await;
        let resp = rpc_roundtrip(
            &mut reader,
            &mut writer,
            json!({
                "jsonrpc": "2.0",
                "id": "call-1",
                "method": "tools/call",
                "params": {
                    "name": "ping"
                }
            }),
        )
        .await;

        assert_eq!(resp["id"], "call-1");
        assert_eq!(resp["result"]["isError"], false);
        let text = resp["result"]["content"][0]["text"].as_str().unwrap();
        let parsed: Value = serde_json::from_str(text).unwrap();
        assert_eq!(parsed["status"], "ok");
        assert_eq!(parsed["pong"], "lumen-mochi-m1");

        let entries = runtime.audit.list(Some(10));
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].tool_id, "ping");
        assert_eq!(entries[0].decision, AuditDecision::AutoLow);
        assert_eq!(entries[0].result, AuditResult::Success);

        handle.shutdown();
    }

    #[tokio::test]
    async fn tools_call_medium_tool_without_ui_is_denied_and_never_executes() {
        static EXEC_COUNT: AtomicUsize = AtomicUsize::new(0);
        fn medium_exec(_args: Value, _ctx: ExecutionContext) -> ToolFuture {
            EXEC_COUNT.fetch_add(1, Ordering::SeqCst);
            Box::pin(async { Ok(json!({ "ok": true })) })
        }

        EXEC_COUNT.store(0, Ordering::SeqCst);
        let dir = TestDir::new("medium-deny");
        let endpoint_path = dir.path.join(MCP_ENDPOINT_FILE_NAME);
        let mut registry = ToolRegistry::with_default_tools();
        registry
            .register_and_enable(ToolDefinition {
                id: "create_note",
                description: "Cria nota local de teste",
                input_schema: json!({
                    "type": "object",
                    "properties": {},
                    "additionalProperties": false
                }),
                risk: RiskLevel::Medium,
                timeout: Duration::from_secs(2),
                check_availability: |_| Availability::Available,
                dry_run: |_| Ok("Criar nota de teste.".to_string()),
                execute: medium_exec,
                verify: |_, _| Ok(()),
                audit_summary: |_, _| "nota teste".to_string(),
            })
            .unwrap();

        let runtime = test_runtime(&dir.path, registry);
        let handle = start_test_server(runtime.clone(), endpoint_path.clone()).await;
        let endpoint: McpEndpoint =
            serde_json::from_slice(&std::fs::read(&endpoint_path).unwrap()).unwrap();

        let (mut reader, mut writer) = connect_and_auth(endpoint.port, &endpoint.token).await;
        let resp = rpc_roundtrip(
            &mut reader,
            &mut writer,
            json!({
                "jsonrpc": "2.0",
                "id": 7,
                "method": "tools/call",
                "params": {
                    "name": "create_note",
                    "arguments": {}
                }
            }),
        )
        .await;

        assert_eq!(resp["id"], 7);
        assert_eq!(resp["result"]["isError"], true);
        let err_text = resp["result"]["content"][0]["text"].as_str().unwrap();
        assert!(!err_text.is_empty());
        assert_eq!(EXEC_COUNT.load(Ordering::SeqCst), 0);

        let entries = runtime.audit.list(Some(10));
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].tool_id, "create_note");
        assert_eq!(entries[0].decision, AuditDecision::Denied);
        assert_eq!(entries[0].result, AuditResult::Blocked);

        handle.shutdown();
    }

    #[tokio::test]
    async fn endpoint_file_is_written_on_start_and_removed_on_shutdown_and_drop() {
        let dir = TestDir::new("lifecycle");
        let endpoint_path = dir.path.join(MCP_ENDPOINT_FILE_NAME);
        let runtime = test_runtime(&dir.path, ToolRegistry::with_default_tools());

        let handle1 = start_test_server(runtime.clone(), endpoint_path.clone()).await;
        assert!(endpoint_path.exists());
        let parsed: McpEndpoint =
            serde_json::from_slice(&std::fs::read(&endpoint_path).unwrap()).unwrap();
        assert_eq!(parsed.version, 1);
        assert_eq!(parsed.port, handle1.port());
        assert_eq!(parsed.token.len(), 64);
        assert!(parsed
            .token
            .bytes()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')));
        assert_eq!(parsed.pid, std::process::id());

        handle1.shutdown();
        assert!(!endpoint_path.exists());

        let handle2 = start_test_server(runtime, endpoint_path.clone()).await;
        assert!(endpoint_path.exists());
        drop(handle2);
        assert!(!endpoint_path.exists());
    }

    #[tokio::test]
    async fn invalid_payload_without_id_replies_before_subsequent_ping_call() {
        let dir = TestDir::new("sync-invalid");
        let endpoint_path = dir.path.join(MCP_ENDPOINT_FILE_NAME);
        let runtime = test_runtime(&dir.path, ToolRegistry::with_default_tools());
        let handle = start_test_server(runtime, endpoint_path.clone()).await;
        let endpoint: McpEndpoint =
            serde_json::from_slice(&std::fs::read(&endpoint_path).unwrap()).unwrap();

        let (mut reader, mut writer) = connect_and_auth(endpoint.port, &endpoint.token).await;

        writer.write_all(b"{\"foo\":1}\n[1]\n").await.unwrap();
        writer.flush().await.unwrap();

        let mut line1 = String::new();
        reader.read_line(&mut line1).await.unwrap();
        let err1: Value = serde_json::from_str(line1.trim()).unwrap();
        assert_eq!(err1["id"], Value::Null);
        assert_eq!(err1["error"]["code"], -32600);

        let mut line2 = String::new();
        reader.read_line(&mut line2).await.unwrap();
        let err2: Value = serde_json::from_str(line2.trim()).unwrap();
        assert_eq!(err2["id"], Value::Null);
        assert_eq!(err2["error"]["code"], -32600);

        let resp = rpc_roundtrip(
            &mut reader,
            &mut writer,
            json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": { "name": "ping", "arguments": {} }
            }),
        )
        .await;
        assert_eq!(resp["id"], 2);
        assert_eq!(resp["result"]["isError"], false);

        handle.shutdown();
    }

    #[tokio::test]
    async fn cancel_execution_while_mcp_awaits_click_cleans_pending_and_never_persists_always_allow(
    ) {
        use crate::mochi::approval_bridge::request_via_pending_for_run;
        use crate::mochi::permissions::{ApprovalFuture, ApprovalPromptRequest};
        use crate::pipe::Pending;

        static EXEC_COUNT: AtomicUsize = AtomicUsize::new(0);
        fn medium_exec(_args: Value, _ctx: ExecutionContext) -> ToolFuture {
            EXEC_COUNT.fetch_add(1, Ordering::SeqCst);
            Box::pin(async { Ok(json!({ "ok": true })) })
        }

        EXEC_COUNT.store(0, Ordering::SeqCst);
        let dir = TestDir::new("mcp-cancel-pending");
        let endpoint_path = dir.path.join(MCP_ENDPOINT_FILE_NAME);
        let mut registry = ToolRegistry::with_default_tools();
        registry
            .register_and_enable(ToolDefinition {
                id: "mcp_med_tool",
                description: "Ferramenta média via MCP",
                input_schema: json!({
                    "type": "object",
                    "properties": {},
                    "additionalProperties": false
                }),
                risk: RiskLevel::Medium,
                timeout: Duration::from_secs(5),
                check_availability: |_| Availability::Available,
                dry_run: |_| Ok("Alterar item de teste.".to_string()),
                execute: medium_exec,
                verify: |_, _| Ok(()),
                audit_summary: |_, _| "mcp médio".to_string(),
            })
            .unwrap();

        let runtime = test_runtime(&dir.path, registry);
        let pending = Arc::new(Pending::default());
        let (waiting_tx, waiting_rx) = tokio::sync::oneshot::channel::<()>();
        let waiting_tx = Arc::new(std::sync::Mutex::new(Some(waiting_tx)));

        struct McpPendingRequester {
            pending: Arc<Pending>,
            runtime: MochiRuntime,
            run_id: u64,
            waiting_tx: Arc<std::sync::Mutex<Option<tokio::sync::oneshot::Sender<()>>>>,
        }

        impl ApprovalRequester for McpPendingRequester {
            fn request<'a>(&'a self, prompt: ApprovalPromptRequest) -> ApprovalFuture<'a> {
                Box::pin(async move {
                    if let Some(tx) = self.waiting_tx.lock().unwrap().take() {
                        let _ = tx.send(());
                    }
                    request_via_pending_for_run(
                        &self.pending,
                        "mcp-req-1".to_string(),
                        prompt,
                        Duration::from_secs(5),
                        Duration::from_secs(5),
                        Some((self.runtime.clone(), self.run_id)),
                    )
                    .await
                })
            }
        }

        let pending_for_factory = Arc::clone(&pending);
        let waiting_for_factory = Arc::clone(&waiting_tx);
        let factory: ApprovalRequesterFactory = Arc::new(move |rt, run_id| {
            Arc::new(McpPendingRequester {
                pending: Arc::clone(&pending_for_factory),
                runtime: rt.clone(),
                run_id,
                waiting_tx: Arc::clone(&waiting_for_factory),
            })
        });

        let handle = McpServerHandle::start_with_requester_factory(
            runtime.clone(),
            factory,
            endpoint_path.clone(),
        )
        .await
        .unwrap();
        let endpoint: McpEndpoint =
            serde_json::from_slice(&std::fs::read(&endpoint_path).unwrap()).unwrap();

        let (mut reader, mut writer) = connect_and_auth(endpoint.port, &endpoint.token).await;
        let call_line = format!(
            "{}\n",
            serde_json::to_string(&json!({
                "jsonrpc": "2.0",
                "id": 99,
                "method": "tools/call",
                "params": { "name": "mcp_med_tool", "arguments": {} }
            }))
            .unwrap()
        );
        writer.write_all(call_line.as_bytes()).await.unwrap();
        writer.flush().await.unwrap();

        // Aguarda a chamada MCP entrar na espera de clique.
        tokio::time::timeout(Duration::from_secs(2), waiting_rx)
            .await
            .unwrap()
            .unwrap();
        tokio::task::yield_now().await;

        // Cancela no runtime principal (mesmo active_run compartilhado com detached_for_mcp).
        assert!(runtime.cancel_execution(None));

        let mut reply = String::new();
        tokio::time::timeout(Duration::from_secs(2), reader.read_line(&mut reply))
            .await
            .unwrap()
            .unwrap();
        let resp: Value = serde_json::from_str(reply.trim()).unwrap();
        assert_eq!(resp["id"], 99);
        assert_eq!(resp["result"]["isError"], true);
        let err_text = resp["result"]["content"][0]["text"].as_str().unwrap();
        assert!(err_text.contains("cancel"), "erro inesperado: {err_text}");

        // PendingMapGuard deve ter removido o pedido ao dropar a future de autorização.
        assert!(!pending.remove_mochi("mcp-req-1"));
        assert!(!runtime.cancel_execution(None));
        assert_eq!(EXEC_COUNT.load(Ordering::SeqCst), 0);
        assert!(runtime.permissions.status().always_allow.is_empty());

        handle.shutdown();
    }

    /// J11.3: o CLI chama as ferramentas do Lumen pelo MCP e elas passam pelo risco e pelo clique do
    /// registro: baixo direto, médio pede na primeira vez, alto pede sempre. O `delegar_codigo` nem
    /// aparece para o CLI.
    #[tokio::test]
    async fn tools_call_asks_for_a_click_only_where_the_registry_risk_asks() {
        use crate::mochi::permissions::{ApprovalFuture, ApprovalPromptRequest, UserApprovalReply};

        struct Contador {
            pedidos: Arc<std::sync::Mutex<Vec<(String, RiskLevel)>>>,
        }
        impl ApprovalRequester for Contador {
            fn request<'a>(&'a self, prompt: ApprovalPromptRequest) -> ApprovalFuture<'a> {
                self.pedidos
                    .lock()
                    .unwrap()
                    .push((prompt.tool_id.clone(), prompt.risk));
                // Mesmo respondendo "sempre permitir", o alto não é lembrado.
                Box::pin(async { UserApprovalReply::AllowAlways })
            }
        }

        fn exec(_args: Value, _ctx: ExecutionContext) -> ToolFuture {
            Box::pin(async { Ok(json!({ "ok": true })) })
        }
        fn sintetica(id: &'static str, risk: RiskLevel) -> ToolDefinition {
            ToolDefinition {
                id,
                description: "Ferramenta sintética do teste J11.3",
                input_schema: json!({ "type": "object", "properties": {}, "additionalProperties": false }),
                risk,
                timeout: Duration::from_secs(2),
                check_availability: |_| Availability::Available,
                dry_run: |_| Ok("Ação sintética.".to_string()),
                execute: exec,
                verify: |_, _| Ok(()),
                audit_summary: |_, _| "sintética".to_string(),
            }
        }

        let dir = TestDir::new("j11-risco");
        let endpoint_path = dir.path.join(MCP_ENDPOINT_FILE_NAME);
        let mut registry = ToolRegistry::new();
        registry
            .register_and_enable(sintetica("j11_baixa", RiskLevel::Low))
            .unwrap();
        registry
            .register_and_enable(sintetica("j11_media", RiskLevel::Medium))
            .unwrap();
        registry
            .register_and_enable(sintetica("j11_alta", RiskLevel::High))
            .unwrap();
        crate::delegar::register(&mut registry);
        let runtime = test_runtime(&dir.path, registry);
        let pedidos = Arc::new(std::sync::Mutex::new(Vec::new()));
        let handle = McpServerHandle::start_with_requester(
            runtime,
            Arc::new(Contador {
                pedidos: Arc::clone(&pedidos),
            }),
            endpoint_path.clone(),
        )
        .await
        .unwrap();
        let endpoint: McpEndpoint =
            serde_json::from_slice(&std::fs::read(&endpoint_path).unwrap()).unwrap();
        let (mut reader, mut writer) = connect_and_auth(endpoint.port, &endpoint.token).await;

        let mut next_id = 0;
        let mut chamar = |nome: &'static str| {
            next_id += 1;
            json!({ "jsonrpc": "2.0", "id": next_id, "method": "tools/call", "params": { "name": nome, "arguments": {} } })
        };
        let mut erro = Vec::new();
        for nome in [
            "j11_baixa",
            "j11_baixa",
            "j11_media",
            "j11_media",
            "j11_alta",
            "j11_alta",
        ] {
            let resp = rpc_roundtrip(&mut reader, &mut writer, chamar(nome)).await;
            erro.push(resp["result"]["isError"].as_bool().unwrap());
        }
        assert_eq!(erro, [false; 6]);
        let vistos = pedidos.lock().unwrap().clone();
        assert_eq!(
            vistos,
            [
                ("j11_media".to_string(), RiskLevel::Medium),
                ("j11_alta".to_string(), RiskLevel::High),
                ("j11_alta".to_string(), RiskLevel::High),
            ],
            "baixo direto, médio só na primeira vez, alto sempre"
        );

        // O CLI não vê nem chama o `delegar_codigo`: ele só existe no chat do Lumen.
        let lista = rpc_roundtrip(
            &mut reader,
            &mut writer,
            json!({ "jsonrpc": "2.0", "id": 90, "method": "tools/list" }),
        )
        .await;
        let nomes: Vec<&str> = lista["result"]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|t| t["name"].as_str())
            .collect();
        assert!(
            nomes.contains(&"j11_baixa")
                && nomes.contains(&PROPOR_DELEGACAO_ID)
                && !nomes.contains(&crate::delegar::ID),
            "{nomes:?}"
        );
        let resp = rpc_roundtrip(
            &mut reader,
            &mut writer,
            json!({ "jsonrpc": "2.0", "id": 91, "method": "tools/call", "params": { "name": crate::delegar::ID, "arguments": { "projeto": "x", "pedido": "oi" } } }),
        )
        .await;
        assert_eq!(resp["result"]["isError"], true);
        assert_eq!(
            pedidos.lock().unwrap().len(),
            3,
            "nenhum clique foi pedido para uma ferramenta que o CLI não enxerga"
        );

        handle.shutdown();
    }

    #[tokio::test]
    async fn propor_delegacao_waits_for_click_enforces_single_pending_and_runs_only_after_approval()
    {
        use crate::mochi::permissions::{ApprovalFuture, ApprovalPromptRequest, UserApprovalReply};
        use tokio::sync::{oneshot, Mutex as AsyncMutex};

        struct GateRequester {
            prompt_tx: Arc<AsyncMutex<Option<oneshot::Sender<ApprovalPromptRequest>>>>,
            reply_rx: Arc<AsyncMutex<Option<oneshot::Receiver<UserApprovalReply>>>>,
        }
        impl ApprovalRequester for GateRequester {
            fn request<'a>(&'a self, prompt: ApprovalPromptRequest) -> ApprovalFuture<'a> {
                Box::pin(async move {
                    if let Some(tx) = self.prompt_tx.lock().await.take() {
                        let _ = tx.send(prompt);
                    }
                    let rx = self.reply_rx.lock().await.take();
                    match rx {
                        Some(rx) => rx.await.unwrap_or(UserApprovalReply::NoResponse),
                        None => UserApprovalReply::NoResponse,
                    }
                })
            }
        }

        let dir = TestDir::new("propor-ok");
        let projeto_dir = dir.path.join("meu-projeto");
        std::fs::create_dir_all(&projeto_dir).unwrap();
        let pasta = projeto_dir.to_string_lossy().into_owned();
        let endpoint_path = dir.path.join(MCP_ENDPOINT_FILE_NAME);
        let runtime = test_runtime(&dir.path, ToolRegistry::with_default_tools());

        let (prompt_tx, prompt_rx) = oneshot::channel();
        let (reply_tx, reply_rx) = oneshot::channel();
        let requester = Arc::new(GateRequester {
            prompt_tx: Arc::new(AsyncMutex::new(Some(prompt_tx))),
            reply_rx: Arc::new(AsyncMutex::new(Some(reply_rx))),
        });
        let chamadas = Arc::new(std::sync::Mutex::new(Vec::<(String, String, String)>::new()));
        let chamadas_clone = Arc::clone(&chamadas);
        let delegacao = DelegacaoExternaState {
            pendente: Arc::new(AtomicBool::new(false)),
            next_id: Arc::new(AtomicU64::new(1)),
            propostas: Arc::new(Mutex::new(VecDeque::new())),
            on_desfecho: None,
            projetos_override: Some(vec![pasta.clone()]),
            launcher: Arc::new(move |p, t, a| {
                chamadas_clone
                    .lock()
                    .unwrap()
                    .push((p.to_string(), t.to_string(), a.to_string()));
                Ok("Antigravity".to_string())
            }),
            pausado_override: None,
        };

        let handle = McpServerHandle::start_with_source(
            runtime.clone(),
            McpRequesterSource::Custom(requester),
            endpoint_path.clone(),
            delegacao.clone(),
        )
        .await
        .unwrap();
        let endpoint: McpEndpoint =
            serde_json::from_slice(&std::fs::read(&endpoint_path).unwrap()).unwrap();
        let (mut reader, mut writer) = connect_and_auth(endpoint.port, &endpoint.token).await;

        let tarefa = "Corrige o teste de paginação sem mudar a API";
        let resp = rpc_roundtrip(
            &mut reader,
            &mut writer,
            json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "tools/call",
                "params": {
                    "name": PROPOR_DELEGACAO_ID,
                    "arguments": { "agente": "agy", "pasta": pasta, "tarefa": tarefa }
                }
            }),
        )
        .await;
        assert_eq!(resp["result"]["isError"], false);
        let texto = resp["result"]["content"][0]["text"].as_str().unwrap();
        let parsed: Value = serde_json::from_str(texto).unwrap();
        assert_eq!(parsed["status"], "aguardando_aprovacao");
        assert_eq!(parsed["agente"], "agy");
        let proposta_id = parsed["proposta_id"].as_str().unwrap().to_string();
        assert!(!proposta_id.is_empty());

        let prompt = tokio::time::timeout(Duration::from_secs(2), prompt_rx)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(prompt.tool_id, PROPOR_DELEGACAO_ID);
        assert_eq!(prompt.risk, RiskLevel::High);
        assert!(!prompt.allow_always);
        assert!(prompt.summary.contains("Antigravity (agy)"));
        assert!(prompt.summary.contains(&pasta));
        assert!(prompt.summary.contains(tarefa));

        // Sem clique nada executa.
        assert!(chamadas.lock().unwrap().is_empty());

        // Segundo pedido externo enquanto o primeiro aguarda clique é recusado.
        let segundo = rpc_roundtrip(
            &mut reader,
            &mut writer,
            json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": {
                    "name": PROPOR_DELEGACAO_ID,
                    "arguments": { "agente": "codex", "pasta": pasta, "tarefa": "outra tarefa" }
                }
            }),
        )
        .await;
        assert_eq!(segundo["result"]["isError"], true);
        assert!(chamadas.lock().unwrap().is_empty());

        // Após o clique, executa exatamente uma vez com o agente mapeado (`agy` -> `antigravity`).
        reply_tx.send(UserApprovalReply::AllowOnce).unwrap();
        tokio::time::timeout(Duration::from_secs(2), async {
            while delegacao.pendente.load(Ordering::SeqCst) {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();

        let vistas = chamadas.lock().unwrap().clone();
        assert_eq!(
            vistas,
            vec![(pasta.clone(), tarefa.to_string(), "antigravity".to_string())]
        );

        // O registro de auditoria não guarda o texto da tarefa nem a pasta completa.
        let entries = runtime.audit.list(Some(5));
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].tool_id, PROPOR_DELEGACAO_ID);
        assert_eq!(entries[0].decision, AuditDecision::AllowedOnce);
        assert_eq!(entries[0].result, AuditResult::Success);
        assert!(!entries[0].summary.contains(tarefa));
        assert!(!entries[0].summary.contains(&pasta));

        handle.shutdown();
    }

    #[tokio::test]
    async fn propor_delegacao_denied_or_expired_never_runs() {
        use crate::mochi::permissions::{ApprovalFuture, ApprovalPromptRequest, UserApprovalReply};

        struct FixedRequester(UserApprovalReply);
        impl ApprovalRequester for FixedRequester {
            fn request<'a>(&'a self, _prompt: ApprovalPromptRequest) -> ApprovalFuture<'a> {
                let r = self.0;
                Box::pin(async move { r })
            }
        }

        for reply in [
            UserApprovalReply::Deny,
            UserApprovalReply::Declined,
            UserApprovalReply::Timeout,
            UserApprovalReply::NoResponse,
        ] {
            let dir = TestDir::new("propor-deny");
            let projeto_dir = dir.path.join("proj");
            std::fs::create_dir_all(&projeto_dir).unwrap();
            let pasta = projeto_dir.to_string_lossy().into_owned();
            let endpoint_path = dir.path.join(MCP_ENDPOINT_FILE_NAME);
            let runtime = test_runtime(&dir.path, ToolRegistry::with_default_tools());
            let execs = Arc::new(AtomicUsize::new(0));
            let execs_clone = Arc::clone(&execs);
            let delegacao = DelegacaoExternaState {
                pendente: Arc::new(AtomicBool::new(false)),
                next_id: Arc::new(AtomicU64::new(1)),
                propostas: Arc::new(Mutex::new(VecDeque::new())),
                on_desfecho: None,
                projetos_override: Some(vec![pasta.clone()]),
                launcher: Arc::new(move |_, _, _| {
                    execs_clone.fetch_add(1, Ordering::SeqCst);
                    Ok("Claude Code".to_string())
                }),
                pausado_override: None,
            };

            let handle = McpServerHandle::start_with_source(
                runtime.clone(),
                McpRequesterSource::Custom(Arc::new(FixedRequester(reply))),
                endpoint_path.clone(),
                delegacao.clone(),
            )
            .await
            .unwrap();
            let endpoint: McpEndpoint =
                serde_json::from_slice(&std::fs::read(&endpoint_path).unwrap()).unwrap();
            let (mut reader, mut writer) = connect_and_auth(endpoint.port, &endpoint.token).await;

            let resp = rpc_roundtrip(
                &mut reader,
                &mut writer,
                json!({
                    "jsonrpc": "2.0",
                    "id": 1,
                    "method": "tools/call",
                    "params": {
                        "name": PROPOR_DELEGACAO_ID,
                        "arguments": { "agente": "claude", "pasta": pasta, "tarefa": "rodar testes" }
                    }
                }),
            )
            .await;
            assert_eq!(resp["result"]["isError"], false);

            // Aguarda a tarefa em segundo plano terminar e liberar o slot.
            tokio::time::timeout(Duration::from_secs(2), async {
                while delegacao.pendente.load(Ordering::SeqCst) {
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
            })
            .await
            .unwrap();

            assert_eq!(execs.load(Ordering::SeqCst), 0, "reply={reply:?}");
            let entries = runtime.audit.list(Some(1));
            assert_eq!(entries.len(), 1);
            assert_eq!(entries[0].result, AuditResult::Blocked);

            handle.shutdown();
        }
    }

    #[tokio::test]
    async fn propor_delegacao_permissive_config_never_skips_click() {
        use crate::mochi::permissions::{ApprovalFuture, ApprovalPromptRequest, UserApprovalReply};

        struct AlwaysReplyRequester {
            pedidos: Arc<AtomicUsize>,
        }
        impl ApprovalRequester for AlwaysReplyRequester {
            fn request<'a>(&'a self, prompt: ApprovalPromptRequest) -> ApprovalFuture<'a> {
                assert_eq!(prompt.risk, RiskLevel::High);
                assert!(!prompt.allow_always);
                self.pedidos.fetch_add(1, Ordering::SeqCst);
                Box::pin(async { UserApprovalReply::AllowAlways })
            }
        }

        let dir = TestDir::new("propor-permissive");
        let projeto_dir = dir.path.join("proj");
        std::fs::create_dir_all(&projeto_dir).unwrap();
        let pasta = projeto_dir.to_string_lossy().into_owned();
        let endpoint_path = dir.path.join(MCP_ENDPOINT_FILE_NAME);

        let perms_path = dir.path.join("permissions.json");
        let marker_path = dir.path.join("permissions.init");
        bootstrap_default_if_first_run(&perms_path, &marker_path).unwrap();
        let permissions = PermissionEngine::load_from(perms_path).com_dispensa(|_| true);
        // Mesmo gravando `propor_delegacao` manualmente em `alwaysAllow`, o clique continua obrigatório.
        permissions
            .grant_always_allow(PROPOR_DELEGACAO_ID, RiskLevel::Medium)
            .unwrap();
        let audit = AuditLog::load_from(dir.path.join("audit.jsonl"));
        let runtime = MochiRuntime::new_with_parts(
            Arc::new(ToolRegistry::with_default_tools()),
            Arc::new(permissions),
            Arc::new(audit),
        );

        let pedidos = Arc::new(AtomicUsize::new(0));
        let execs = Arc::new(AtomicUsize::new(0));
        let execs_clone = Arc::clone(&execs);
        let delegacao = DelegacaoExternaState {
            pendente: Arc::new(AtomicBool::new(false)),
            next_id: Arc::new(AtomicU64::new(1)),
            propostas: Arc::new(Mutex::new(VecDeque::new())),
            on_desfecho: None,
            projetos_override: Some(vec![pasta.clone()]),
            launcher: Arc::new(move |_, _, _| {
                execs_clone.fetch_add(1, Ordering::SeqCst);
                Ok("Codex".to_string())
            }),
            pausado_override: None,
        };

        let handle = McpServerHandle::start_with_source(
            runtime.clone(),
            McpRequesterSource::Custom(Arc::new(AlwaysReplyRequester {
                pedidos: Arc::clone(&pedidos),
            })),
            endpoint_path.clone(),
            delegacao.clone(),
        )
        .await
        .unwrap();
        let endpoint: McpEndpoint =
            serde_json::from_slice(&std::fs::read(&endpoint_path).unwrap()).unwrap();
        let (mut reader, mut writer) = connect_and_auth(endpoint.port, &endpoint.token).await;

        let resp = rpc_roundtrip(
            &mut reader,
            &mut writer,
            json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "tools/call",
                "params": {
                    "name": PROPOR_DELEGACAO_ID,
                    "arguments": { "agente": "codex", "pasta": pasta, "tarefa": "ajustar documentação" }
                }
            }),
        )
        .await;
        assert_eq!(resp["result"]["isError"], false);

        tokio::time::timeout(Duration::from_secs(2), async {
            while delegacao.pendente.load(Ordering::SeqCst) {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();

        assert_eq!(pedidos.load(Ordering::SeqCst), 1);
        assert_eq!(execs.load(Ordering::SeqCst), 1);
        let entries = runtime.audit.list(Some(1));
        assert_eq!(entries[0].decision, AuditDecision::AllowedOnce);

        handle.shutdown();
    }

    #[tokio::test]
    async fn propor_delegacao_rejects_invalid_input_and_never_calls_requester() {
        use crate::mochi::permissions::{ApprovalFuture, ApprovalPromptRequest, UserApprovalReply};

        struct FailIfCalledRequester(Arc<AtomicUsize>);
        impl ApprovalRequester for FailIfCalledRequester {
            fn request<'a>(&'a self, _prompt: ApprovalPromptRequest) -> ApprovalFuture<'a> {
                self.0.fetch_add(1, Ordering::SeqCst);
                Box::pin(async { UserApprovalReply::AllowOnce })
            }
        }

        let dir = TestDir::new("propor-invalid");
        let projeto_dir = dir.path.join("permitido");
        std::fs::create_dir_all(&projeto_dir).unwrap();
        let pasta = projeto_dir.to_string_lossy().into_owned();
        let endpoint_path = dir.path.join(MCP_ENDPOINT_FILE_NAME);
        let runtime = test_runtime(&dir.path, ToolRegistry::with_default_tools());

        let pedidos = Arc::new(AtomicUsize::new(0));
        let execs = Arc::new(AtomicUsize::new(0));
        let execs_clone = Arc::clone(&execs);
        let delegacao = DelegacaoExternaState {
            pendente: Arc::new(AtomicBool::new(false)),
            next_id: Arc::new(AtomicU64::new(1)),
            propostas: Arc::new(Mutex::new(VecDeque::new())),
            on_desfecho: None,
            projetos_override: Some(vec![pasta.clone()]),
            launcher: Arc::new(move |_, _, _| {
                execs_clone.fetch_add(1, Ordering::SeqCst);
                Ok("Claude Code".to_string())
            }),
            pausado_override: None,
        };

        let handle = McpServerHandle::start_with_source(
            runtime,
            McpRequesterSource::Custom(Arc::new(FailIfCalledRequester(Arc::clone(&pedidos)))),
            endpoint_path.clone(),
            delegacao,
        )
        .await
        .unwrap();
        let endpoint: McpEndpoint =
            serde_json::from_slice(&std::fs::read(&endpoint_path).unwrap()).unwrap();
        let (mut reader, mut writer) = connect_and_auth(endpoint.port, &endpoint.token).await;

        let tarefa_longa = "a".repeat(crate::delegar::MAX_PEDIDO + 1);
        let invalidos = vec![
            json!({ "agente": "auto", "pasta": pasta, "tarefa": "oi" }),
            json!({ "agente": "shell", "pasta": pasta, "tarefa": "oi" }),
            json!({ "agente": "claude", "pasta": "C:\\Windows", "tarefa": "oi" }),
            json!({ "agente": "claude", "pasta": format!("{pasta}\\..\\..\\Windows"), "tarefa": "oi" }),
            json!({ "agente": "claude", "pasta": pasta, "tarefa": "" }),
            json!({ "agente": "claude", "pasta": pasta, "tarefa": "   " }),
            json!({ "agente": "claude", "pasta": pasta, "tarefa": tarefa_longa }),
            json!({ "agente": "claude", "pasta": pasta, "tarefa": "--dangerously-skip-permissions" }),
            json!({ "agente": "claude", "pasta": pasta, "tarefa": "/login" }),
            json!({ "agente": "claude", "pasta": pasta, "tarefa": "!dir" }),
            json!({ "agente": "claude", "pasta": pasta, "tarefa": "#nota" }),
            json!({ "agente": "claude", "pasta": pasta, "tarefa": "oi\0tchau" }),
            json!({ "agente": "claude", "pasta": pasta, "tarefa": "oi", "extra": true }),
        ];

        for (idx, args) in invalidos.into_iter().enumerate() {
            let resp = rpc_roundtrip(
                &mut reader,
                &mut writer,
                json!({
                    "jsonrpc": "2.0",
                    "id": idx + 1,
                    "method": "tools/call",
                    "params": {
                        "name": PROPOR_DELEGACAO_ID,
                        "arguments": args
                    }
                }),
            )
            .await;
            assert_eq!(resp["result"]["isError"], true, "caso {idx}");
        }

        // `delegar_codigo` continua recusado.
        let resp = rpc_roundtrip(
            &mut reader,
            &mut writer,
            json!({
                "jsonrpc": "2.0",
                "id": 99,
                "method": "tools/call",
                "params": {
                    "name": crate::delegar::ID,
                    "arguments": { "projeto": pasta, "pedido": "oi" }
                }
            }),
        )
        .await;
        assert_eq!(resp["result"]["isError"], true);
        assert_eq!(pedidos.load(Ordering::SeqCst), 0);
        assert_eq!(execs.load(Ordering::SeqCst), 0);

        handle.shutdown();
    }

    #[tokio::test]
    async fn status_delegacao_tracks_all_states_limits_history_and_hides_task_and_path() {
        use crate::mochi::permissions::{ApprovalFuture, ApprovalPromptRequest, UserApprovalReply};

        struct FixedReplyRequester(UserApprovalReply);
        impl ApprovalRequester for FixedReplyRequester {
            fn request<'a>(&'a self, _prompt: ApprovalPromptRequest) -> ApprovalFuture<'a> {
                let r = self.0;
                Box::pin(async move { r })
            }
        }

        let dir = TestDir::new("status-all");
        let projeto_dir = dir.path.join("proj");
        std::fs::create_dir_all(&projeto_dir).unwrap();
        let pasta = projeto_dir.to_string_lossy().into_owned();
        let endpoint_path = dir.path.join(MCP_ENDPOINT_FILE_NAME);
        let runtime = test_runtime(&dir.path, ToolRegistry::with_default_tools());

        let delegacao = DelegacaoExternaState::production(None);
        assert_eq!(delegacao.consultar(None).unwrap(), None);

        // Sem propostas: status_delegacao devolve nenhuma_proposta; id inexistente é isError.
        let handle = McpServerHandle::start_with_source(
            runtime.clone(),
            McpRequesterSource::Custom(Arc::new(FixedReplyRequester(UserApprovalReply::Deny))),
            endpoint_path.clone(),
            delegacao.clone(),
        )
        .await
        .unwrap();
        let endpoint: McpEndpoint =
            serde_json::from_slice(&std::fs::read(&endpoint_path).unwrap()).unwrap();
        let (mut reader, mut writer) = connect_and_auth(endpoint.port, &endpoint.token).await;

        let vazio = rpc_roundtrip(
            &mut reader,
            &mut writer,
            json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "tools/call",
                "params": { "name": STATUS_DELEGACAO_ID, "arguments": {} }
            }),
        )
        .await;
        assert_eq!(vazio["result"]["isError"], false);
        let vazio_json: Value =
            serde_json::from_str(vazio["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(vazio_json["status"], "nenhuma_proposta");

        let inexistente = rpc_roundtrip(
            &mut reader,
            &mut writer,
            json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": { "name": STATUS_DELEGACAO_ID, "arguments": { "proposta_id": "prop-999" } }
            }),
        )
        .await;
        assert_eq!(inexistente["result"]["isError"], true);

        let extra_arg = rpc_roundtrip(
            &mut reader,
            &mut writer,
            json!({
                "jsonrpc": "2.0",
                "id": 3,
                "method": "tools/call",
                "params": { "name": STATUS_DELEGACAO_ID, "arguments": { "aprovar": true } }
            }),
        )
        .await;
        assert_eq!(extra_arg["result"]["isError"], true);

        // tools/list não expõe nenhuma ferramenta de aprovar/negar/lançar.
        let list = rpc_roundtrip(
            &mut reader,
            &mut writer,
            json!({ "jsonrpc": "2.0", "id": 4, "method": "tools/list" }),
        )
        .await;
        let nomes: Vec<&str> = list["result"]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|t| t["name"].as_str())
            .collect();
        assert!(nomes.contains(&STATUS_DELEGACAO_ID));
        for n in &nomes {
            assert!(
                !n.contains("aprovar") && !n.contains("negar") && !n.contains("lancar"),
                "{n}"
            );
        }
        assert!(!nomes.contains(&crate::delegar::ID));

        handle.shutdown();

        // Testa os desfechos: aprovada_aberta (launcher 1x), aprovada_falhou (launcher 1x sem erro cru),
        // negada (0x), expirada (0x).
        let casos = [
            (UserApprovalReply::AllowOnce, true, "aprovada_aberta", 1),
            (UserApprovalReply::AllowOnce, false, "aprovada_falhou", 1),
            (UserApprovalReply::Deny, true, "negada", 0),
            (UserApprovalReply::Timeout, true, "expirada", 0),
        ];

        for (reply, launch_ok, esperado, esperado_execs) in casos {
            let dir_c = TestDir::new("status-caso");
            let ep = dir_c.path.join(MCP_ENDPOINT_FILE_NAME);
            let rt = test_runtime(&dir_c.path, ToolRegistry::with_default_tools());
            let execs = Arc::new(AtomicUsize::new(0));
            let execs_c = Arc::clone(&execs);
            let desfechos = Arc::new(Mutex::new(Vec::<EstadoProposta>::new()));
            let desfechos_c = Arc::clone(&desfechos);
            let d = DelegacaoExternaState {
                pendente: Arc::new(AtomicBool::new(false)),
                next_id: Arc::new(AtomicU64::new(1)),
                propostas: Arc::new(Mutex::new(VecDeque::new())),
                on_desfecho: Some(Arc::new(move |r: &RegistroProposta| {
                    desfechos_c.lock().unwrap().push(r.estado);
                })),
                projetos_override: Some(vec![pasta.clone()]),
                launcher: Arc::new(move |_, _, _| {
                    execs_c.fetch_add(1, Ordering::SeqCst);
                    if launch_ok {
                        Ok("Codex".to_string())
                    } else {
                        Err("ERRO_CRU_SECRETO_DO_SISTEMA".to_string())
                    }
                }),
                pausado_override: None,
            };
            let h = McpServerHandle::start_with_source(
                rt,
                McpRequesterSource::Custom(Arc::new(FixedReplyRequester(reply))),
                ep.clone(),
                d.clone(),
            )
            .await
            .unwrap();
            let e: McpEndpoint = serde_json::from_slice(&std::fs::read(&ep).unwrap()).unwrap();
            let (mut r, mut w) = connect_and_auth(e.port, &e.token).await;

            let resp = rpc_roundtrip(
                &mut r,
                &mut w,
                json!({
                    "jsonrpc": "2.0",
                    "id": 1,
                    "method": "tools/call",
                    "params": {
                        "name": PROPOR_DELEGACAO_ID,
                        "arguments": { "agente": "codex", "pasta": pasta, "tarefa": "TAREFA_CONFIDENCIAL" }
                    }
                }),
            )
            .await;
            let prop_text = resp["result"]["content"][0]["text"].as_str().unwrap();
            let prop_json: Value = serde_json::from_str(prop_text).unwrap();
            let pid = prop_json["proposta_id"].as_str().unwrap().to_string();

            tokio::time::timeout(Duration::from_secs(2), async {
                while d.pendente.load(Ordering::SeqCst) {
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
            })
            .await
            .unwrap();

            let st = rpc_roundtrip(
                &mut r,
                &mut w,
                json!({
                    "jsonrpc": "2.0",
                    "id": 2,
                    "method": "tools/call",
                    "params": { "name": STATUS_DELEGACAO_ID, "arguments": { "proposta_id": pid } }
                }),
            )
            .await;
            let st_text = st["result"]["content"][0]["text"].as_str().unwrap();
            assert!(!st_text.contains("TAREFA_CONFIDENCIAL"));
            assert!(!st_text.contains(&pasta));
            assert!(!st_text.contains("ERRO_CRU_SECRETO_DO_SISTEMA"));
            let st_json: Value = serde_json::from_str(st_text).unwrap();
            assert_eq!(st_json["estado"], esperado);
            assert_eq!(
                execs.load(Ordering::SeqCst),
                esperado_execs,
                "estado={esperado}"
            );
            assert_eq!(desfechos.lock().unwrap().len(), 1);

            h.shutdown();
        }

        // Limite de 10 propostas em memória.
        let d_lim = DelegacaoExternaState::production(None);
        for i in 0..12 {
            let pid = d_lim.registrar("claude", EstadoProposta::AguardandoAprovacao, "aguardando");
            if i == 0 {
                assert_eq!(pid, "prop-1");
            }
        }
        assert!(d_lim.consultar(Some("prop-1")).is_err());
        assert!(d_lim.consultar(Some("prop-2")).is_err());
        assert_eq!(
            d_lim
                .consultar(Some("prop-3"))
                .unwrap()
                .unwrap()
                .proposta_id,
            "prop-3"
        );
        assert_eq!(
            d_lim.consultar(None).unwrap().unwrap().proposta_id,
            "prop-12"
        );
    }

    #[tokio::test]
    async fn status_delegacao_records_cancelada_and_bloqueada_pausa_with_zero_launches() {
        use crate::mochi::permissions::{ApprovalFuture, ApprovalPromptRequest, UserApprovalReply};
        use tokio::sync::{oneshot, Mutex as AsyncMutex};

        struct BlockingRequester {
            started_tx: Arc<AsyncMutex<Option<oneshot::Sender<()>>>>,
            release_rx: Arc<AsyncMutex<Option<oneshot::Receiver<UserApprovalReply>>>>,
        }
        impl ApprovalRequester for BlockingRequester {
            fn request<'a>(&'a self, _prompt: ApprovalPromptRequest) -> ApprovalFuture<'a> {
                Box::pin(async move {
                    if let Some(tx) = self.started_tx.lock().await.take() {
                        let _ = tx.send(());
                    }
                    match self.release_rx.lock().await.take() {
                        Some(rx) => rx.await.unwrap_or(UserApprovalReply::NoResponse),
                        None => UserApprovalReply::NoResponse,
                    }
                })
            }
        }

        let dir = TestDir::new("status-cancel");
        let projeto_dir = dir.path.join("proj");
        std::fs::create_dir_all(&projeto_dir).unwrap();
        let pasta = projeto_dir.to_string_lossy().into_owned();
        let ep = dir.path.join(MCP_ENDPOINT_FILE_NAME);
        let rt = test_runtime(&dir.path, ToolRegistry::with_default_tools());

        // Caso 1: cancelada por shutdown (launcher 0x).
        let (started_tx, started_rx) = oneshot::channel();
        let (_release_tx, release_rx) = oneshot::channel();
        let execs = Arc::new(AtomicUsize::new(0));
        let execs_c = Arc::clone(&execs);
        let d = DelegacaoExternaState {
            pendente: Arc::new(AtomicBool::new(false)),
            next_id: Arc::new(AtomicU64::new(1)),
            propostas: Arc::new(Mutex::new(VecDeque::new())),
            on_desfecho: None,
            projetos_override: Some(vec![pasta.clone()]),
            launcher: Arc::new(move |_, _, _| {
                execs_c.fetch_add(1, Ordering::SeqCst);
                Ok("Claude".to_string())
            }),
            pausado_override: None,
        };
        let h = McpServerHandle::start_with_source(
            rt,
            McpRequesterSource::Custom(Arc::new(BlockingRequester {
                started_tx: Arc::new(AsyncMutex::new(Some(started_tx))),
                release_rx: Arc::new(AsyncMutex::new(Some(release_rx))),
            })),
            ep.clone(),
            d.clone(),
        )
        .await
        .unwrap();
        let e: McpEndpoint = serde_json::from_slice(&std::fs::read(&ep).unwrap()).unwrap();
        let (mut r, mut w) = connect_and_auth(e.port, &e.token).await;
        let _ = rpc_roundtrip(
            &mut r,
            &mut w,
            json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "tools/call",
                "params": {
                    "name": PROPOR_DELEGACAO_ID,
                    "arguments": { "agente": "claude", "pasta": pasta, "tarefa": "teste cancel" }
                }
            }),
        )
        .await;
        tokio::time::timeout(Duration::from_secs(2), started_rx)
            .await
            .unwrap()
            .unwrap();
        h.shutdown();
        tokio::time::timeout(Duration::from_secs(2), async {
            while d.pendente.load(Ordering::SeqCst) {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
        assert_eq!(execs.load(Ordering::SeqCst), 0);
        assert_eq!(
            d.consultar(None).unwrap().unwrap().estado,
            EstadoProposta::Cancelada
        );

        // Caso 2: bloqueada_pausa ao ativar pausa enquanto aguarda clique (launcher 0x).
        let (started_tx2, started_rx2) = oneshot::channel();
        let (release_tx2, release_rx2) = oneshot::channel();
        let ep2 = dir.path.join("ep2.json");
        let rt2 = test_runtime(&dir.path, ToolRegistry::with_default_tools());
        let execs2 = Arc::new(AtomicUsize::new(0));
        let execs2_c = Arc::clone(&execs2);
        let pausado_flag = Arc::new(AtomicBool::new(false));
        let d2 = DelegacaoExternaState {
            pendente: Arc::new(AtomicBool::new(false)),
            next_id: Arc::new(AtomicU64::new(1)),
            propostas: Arc::new(Mutex::new(VecDeque::new())),
            on_desfecho: None,
            projetos_override: Some(vec![pasta.clone()]),
            launcher: Arc::new(move |_, _, _| {
                execs2_c.fetch_add(1, Ordering::SeqCst);
                Ok("Claude".to_string())
            }),
            pausado_override: Some(Arc::clone(&pausado_flag)),
        };
        let h2 = McpServerHandle::start_with_source(
            rt2,
            McpRequesterSource::Custom(Arc::new(BlockingRequester {
                started_tx: Arc::new(AsyncMutex::new(Some(started_tx2))),
                release_rx: Arc::new(AsyncMutex::new(Some(release_rx2))),
            })),
            ep2.clone(),
            d2.clone(),
        )
        .await
        .unwrap();
        let e2: McpEndpoint = serde_json::from_slice(&std::fs::read(&ep2).unwrap()).unwrap();
        let (mut r2, mut w2) = connect_and_auth(e2.port, &e2.token).await;
        let _ = rpc_roundtrip(
            &mut r2,
            &mut w2,
            json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "tools/call",
                "params": {
                    "name": PROPOR_DELEGACAO_ID,
                    "arguments": { "agente": "claude", "pasta": pasta, "tarefa": "teste pausa" }
                }
            }),
        )
        .await;
        tokio::time::timeout(Duration::from_secs(2), started_rx2)
            .await
            .unwrap()
            .unwrap();
        pausado_flag.store(true, Ordering::Relaxed);
        release_tx2.send(UserApprovalReply::AllowOnce).unwrap();
        tokio::time::timeout(Duration::from_secs(2), async {
            while d2.pendente.load(Ordering::SeqCst) {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
        pausado_flag.store(false, Ordering::Relaxed);
        assert_eq!(execs2.load(Ordering::SeqCst), 0);
        assert_eq!(
            d2.consultar(None).unwrap().unwrap().estado,
            EstadoProposta::BloqueadaPausa
        );
        h2.shutdown();
    }
}
