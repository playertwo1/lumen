//! Servidor MCP local loopback autenticado do núcleo Mochi/Lumen.
//!
//! Expõe exclusivamente em `127.0.0.1:0` (nunca `0.0.0.0`) um protocolo NDJSON
//! protegido por handshake de token aleatório de 32 bytes (comparado em tempo
//! constante via `subtle`) para ser ponteado pelo `--mcp` do `coucou-hook`.

use std::collections::{HashSet, VecDeque};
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
use tokio::sync::{watch, Semaphore};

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
pub const PROPOR_INSTRUCAO_SESSAO_ID: &str = "propor_instrucao_sessao";
pub const ENCERRAR_SESSAO_AGENTE_ID: &str = "encerrar_sessao_agente";
pub const MC_LISTAR_TAREFAS_ID: &str = "mc_listar_tarefas";
pub const MC_LER_TAREFA_ID: &str = "mc_ler_tarefa";
pub const MC_RESERVAR_TAREFA_ID: &str = "mc_reservar_tarefa";
pub const MC_RENOVAR_RESERVA_ID: &str = "mc_renovar_reserva";
pub const MC_RELATAR_TAREFA_ID: &str = "mc_relatar_tarefa";

const AUTH_TIMEOUT: Duration = Duration::from_secs(2);
const MAX_AUTH_LINE_BYTES: usize = 4 * 1024;
const MAX_RPC_LINE_BYTES: usize = 1024 * 1024;
const MAX_PROPOSTAS_HIST: usize = 10;
const MAX_MCP_CONNECTIONS: usize = 16;
const ERR_FORBIDDEN_TOOL: i64 = -32003;

/// Escopo de ferramentas imposto no servidor para cada cliente MCP autenticado.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum McpClientScope {
    Full,
    DelegacaoOnly,
}

impl McpClientScope {
    fn allows_tool(self, name: &str) -> bool {
        match self {
            Self::Full => true,
            Self::DelegacaoOnly => matches!(
                name,
                PROPOR_DELEGACAO_ID
                    | STATUS_DELEGACAO_ID
                    | PROPOR_INSTRUCAO_SESSAO_ID
                    | ENCERRAR_SESSAO_AGENTE_ID
            ),
        }
    }
}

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
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sessao_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sessao_estado: Option<crate::sessao_agente::EstadoSessao>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub saida_agente_nao_instrucao: Option<String>,
}

/// Tipo de ação exibida no cartão inline de delegação/sessão.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum DelegacaoAcao {
    Abrir,
    Instrucao,
    Encerrar,
}

/// Estado estruturado emitido para a UI sobre o ciclo de vida de uma delegação externa.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum DelegacaoStatus {
    Pending,
    Working,
    Started,
    Failed,
    Denied,
    TimedOut,
    Cancelled,
    Paused,
}

/// Evento estruturado emitido para a aba Agentes acompanhar e confirmar a delegação inline.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DelegacaoStatusEvent {
    pub proposta_id: String,
    pub request_id: String,
    pub agente: String,
    pub rotulo: String,
    pub pasta: String,
    pub tarefa: String,
    pub status: DelegacaoStatus,
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sessao_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub acao: Option<DelegacaoAcao>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub permissoes: Option<String>,
}

type DesfechoCallback = Arc<dyn Fn(&RegistroProposta) + Send + Sync>;
type StatusCallback = Arc<dyn Fn(DelegacaoStatusEvent) + Send + Sync>;
type NotaSessaoCallback = Arc<dyn Fn(&str) + Send + Sync>;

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
    pub delegacao_only_token: String,
    pub pid: u32,
}

#[derive(Clone)]
struct McpAuthTokens {
    full: String,
    delegacao_only: String,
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
    permissoes: &'static str,
    pasta: String,
    tarefa: String,
}

type TurnRunnerFn = Arc<
    dyn Fn(&crate::sessao_agente::TurnoPreparado, &str) -> crate::sessao_agente::ResultadoTurno
        + Send
        + Sync,
>;
type AbrirQuadroFn = Arc<dyn Fn(&str, &str, &str) -> String + Send + Sync>;
type EncerrarQuadroFn = Arc<dyn Fn(&str, bool) -> bool + Send + Sync>;

#[derive(Clone)]
struct AprovacaoPendente {
    sessao_id: String,
    run_id: u64,
}

#[derive(Clone)]
struct DelegacaoExternaState {
    pendente: Arc<AtomicBool>,
    pendente_aprovacao: Arc<Mutex<Option<AprovacaoPendente>>>,
    next_id: Arc<AtomicU64>,
    propostas: Arc<Mutex<VecDeque<RegistroProposta>>>,
    sessoes: crate::sessao_agente::GerenciadorSessoes,
    on_desfecho: Option<DesfechoCallback>,
    on_status: Option<StatusCallback>,
    on_nota: Option<NotaSessaoCallback>,
    projetos_override: Option<Vec<String>>,
    turn_runner: TurnRunnerFn,
    abrir_quadro_cb: AbrirQuadroFn,
    encerrar_quadro_cb: EncerrarQuadroFn,
    pausado_override: Option<Arc<AtomicBool>>,
}

impl DelegacaoExternaState {
    fn production(app: Option<AppHandle>) -> Self {
        let on_desfecho: Option<DesfechoCallback> = app.as_ref().map(|app_handle| {
            let app_clone = app_handle.clone();
            let cb: DesfechoCallback = Arc::new(move |registro: &RegistroProposta| {
                crate::nanobot::registrar_desfecho_proposta(&app_clone, registro);
            });
            cb
        });
        let on_nota: Option<NotaSessaoCallback> = app.as_ref().map(|app_handle| {
            let app_clone = app_handle.clone();
            let cb: NotaSessaoCallback = Arc::new(move |texto: &str| {
                crate::nanobot::registrar_nota_sessao(&app_clone, texto);
            });
            cb
        });
        let on_status: Option<StatusCallback> = app.map(|app_handle| {
            let cb: StatusCallback = Arc::new(move |evento: DelegacaoStatusEvent| {
                crate::nanobot::emit_delegacao_status(&app_handle, evento);
            });
            cb
        });
        Self {
            pendente: Arc::new(AtomicBool::new(false)),
            pendente_aprovacao: Arc::new(Mutex::new(None)),
            next_id: Arc::new(AtomicU64::new(1)),
            propostas: Arc::new(Mutex::new(VecDeque::new())),
            sessoes: crate::sessao_agente::global().clone(),
            on_desfecho,
            on_status,
            on_nota,
            projetos_override: None,
            turn_runner: Arc::new(crate::sessao_agente::executar_turno_cli),
            abrir_quadro_cb: Arc::new(|agente, projeto, pasta| {
                crate::delegar_quadro::abrir_com_task(agente, projeto, pasta, false, None)
            }),
            encerrar_quadro_cb: Arc::new(crate::delegar_quadro::encerrar_cartao),
            pausado_override: None,
        }
    }

    fn emitir_status(&self, evento: DelegacaoStatusEvent) {
        if let Some(cb) = &self.on_status {
            cb(evento);
        }
    }

    fn emitir_nota(&self, texto: &str) {
        if let Some(cb) = &self.on_nota {
            cb(texto);
        }
    }

    fn esta_pausado(&self) -> bool {
        if let Some(ref flag) = self.pausado_override {
            return flag.load(Ordering::Relaxed);
        }
        crate::pausa_global::is_paused()
    }

    fn novo_proposta_id(&self) -> String {
        let seq = self.next_id.fetch_add(1, Ordering::Relaxed);
        format!("prop-{seq}")
    }

    fn registrar_aprovacao_pendente(&self, sessao_id: String, run_id: u64) {
        if let Ok(mut slot) = self.pendente_aprovacao.lock() {
            *slot = Some(AprovacaoPendente { sessao_id, run_id });
        }
    }

    fn run_id_aprovacao_pendente(&self, sessao_id: &str) -> Option<u64> {
        let slot = self.pendente_aprovacao.lock().ok()?;
        slot.as_ref()
            .filter(|p| p.sessao_id == sessao_id)
            .map(|p| p.run_id)
    }

    fn registrar(&self, agente: &str, estado: EstadoProposta, motivo: &'static str) -> String {
        self.registrar_com_sessao(agente, estado, motivo, None)
    }

    fn registrar_com_sessao(
        &self,
        agente: &str,
        estado: EstadoProposta,
        motivo: &'static str,
        sessao_id: Option<String>,
    ) -> String {
        let proposta_id = self.novo_proposta_id();
        let registro = RegistroProposta {
            proposta_id: proposta_id.clone(),
            agente: agente.to_string(),
            estado,
            motivo,
            atualizada_em: agora_ms(),
            sessao_id,
            sessao_estado: None,
            saida_agente_nao_instrucao: None,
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
        let atualizado = self.atualizar_interno(proposta_id, estado, motivo, None);
        if let (Some(reg), Some(cb)) = (atualizado, self.on_desfecho.as_ref()) {
            cb(&reg);
        }
    }

    fn atualizar_com_sessao(
        &self,
        proposta_id: &str,
        estado: EstadoProposta,
        motivo: &'static str,
        sessao_id: Option<&str>,
    ) {
        let atualizado = self.atualizar_interno(proposta_id, estado, motivo, sessao_id);
        if let (Some(reg), Some(cb)) = (atualizado, self.on_desfecho.as_ref()) {
            cb(&reg);
        }
    }

    fn atualizar_silencioso(
        &self,
        proposta_id: &str,
        estado: EstadoProposta,
        motivo: &'static str,
        sessao_id: Option<&str>,
    ) {
        let _ = self.atualizar_interno(proposta_id, estado, motivo, sessao_id);
    }

    fn atualizar_interno(
        &self,
        proposta_id: &str,
        estado: EstadoProposta,
        motivo: &'static str,
        sessao_id: Option<&str>,
    ) -> Option<RegistroProposta> {
        let mut hist = self.propostas.lock().ok()?;
        let item = hist.iter_mut().find(|p| p.proposta_id == proposta_id)?;
        item.estado = estado;
        item.motivo = motivo;
        item.atualizada_em = agora_ms();
        if let Some(sid) = sessao_id {
            item.sessao_id = Some(sid.to_string());
        }
        Some(item.clone())
    }

    fn enriquecer_registro(&self, mut reg: RegistroProposta) -> RegistroProposta {
        if let Some(ref sid) = reg.sessao_id {
            if let Some(snap) = self.sessoes.snapshot(sid) {
                reg.sessao_estado = Some(snap.estado);
                reg.saida_agente_nao_instrucao = snap.ultimo_resultado.as_deref().map(|s| {
                    crate::sessao_agente::redigir_texto(
                        s,
                        crate::sessao_agente::MAX_RESULTADO_MCP_CHARS,
                    )
                });
            }
        }
        reg
    }

    fn consultar(&self, proposta_id: Option<&str>) -> Result<Option<RegistroProposta>, String> {
        let raw = {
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
                    .ok_or_else(|| {
                        "proposta não encontrada nesta execução do Lumen (sessões e propostas ficam só em memória e não estão mais abertas após reiniciar)."
                            .to_string()
                    }),
            }
        }?;
        Ok(raw.map(|r| self.enriquecer_registro(r)))
    }

    fn projetos(&self) -> Vec<String> {
        if let Some(ref lista) = self.projetos_override {
            return lista.clone();
        }
        crate::delegar::projetos()
    }

    fn abrir_quadro(&self, agente: &str, projeto: &str, pasta: &str) -> String {
        (self.abrir_quadro_cb)(agente, projeto, pasta)
    }

    fn executar_turno(
        &self,
        turno: &crate::sessao_agente::TurnoPreparado,
        instrucao: &str,
    ) -> crate::sessao_agente::ResultadoTurno {
        (self.turn_runner)(turno, instrucao)
    }

    fn encerrar_quadro(&self, quadro_id: &str, fim_certo: bool) -> bool {
        (self.encerrar_quadro_cb)(quadro_id, fim_certo)
    }
}

struct PropostaPendenteGuard {
    pendente: Arc<AtomicBool>,
    pendente_aprovacao: Arc<Mutex<Option<AprovacaoPendente>>>,
}

impl PropostaPendenteGuard {
    fn new(delegacao: &DelegacaoExternaState) -> Self {
        Self {
            pendente: Arc::clone(&delegacao.pendente),
            pendente_aprovacao: Arc::clone(&delegacao.pendente_aprovacao),
        }
    }
}

impl Drop for PropostaPendenteGuard {
    fn drop(&mut self) {
        if let Ok(mut slot) = self.pendente_aprovacao.lock() {
            *slot = None;
        }
        self.pendente.store(false, Ordering::SeqCst);
    }
}

struct RunFinishGuard {
    runtime: MochiRuntime,
    run_id: u64,
}

impl Drop for RunFinishGuard {
    fn drop(&mut self) {
        self.runtime.finish_run(self.run_id);
    }
}

/// Identidade aleatória e escopo gerados no servidor para cada conexão MCP autenticada.
#[derive(Clone, Debug)]
struct SessaoMcp {
    id: String,
    scope: McpClientScope,
}

impl SessaoMcp {
    fn gerar(scope: McpClientScope) -> Result<Self, String> {
        let rng = SystemRandom::new();
        let mut raw = [0u8; 8];
        rng.fill(&mut raw)
            .map_err(|_| "falha ao gerar entropia para id de sessão MCP".to_string())?;
        let mut id = String::with_capacity(4 + 16);
        id.push_str("mcp-");
        for byte in raw {
            use std::fmt::Write as _;
            let _ = write!(&mut id, "{byte:02x}");
        }
        Ok(Self { id, scope })
    }
}

/// Estado compartilhado das ferramentas MC07 (stores + conjunto de conexões ativas).
#[derive(Clone)]
struct McMcpState {
    conexoes_ativas: Arc<Mutex<HashSet<String>>>,
    #[cfg(test)]
    store_mc_override: Option<Arc<crate::mc_quadro::StoreMc>>,
    #[cfg(test)]
    store_delegar_override: Option<Arc<crate::mc_delegar::StoreDelegar>>,
    #[cfg(test)]
    pausado_override: Option<Arc<AtomicBool>>,
    #[cfg(test)]
    agora_override: Option<Arc<std::sync::atomic::AtomicI64>>,
}

impl McMcpState {
    fn production() -> Self {
        Self {
            conexoes_ativas: Arc::new(Mutex::new(HashSet::new())),
            #[cfg(test)]
            store_mc_override: None,
            #[cfg(test)]
            store_delegar_override: None,
            #[cfg(test)]
            pausado_override: None,
            #[cfg(test)]
            agora_override: None,
        }
    }

    fn store_mc(&self) -> &crate::mc_quadro::StoreMc {
        #[cfg(test)]
        if let Some(ref s) = self.store_mc_override {
            return s.as_ref();
        }
        crate::mc_quadro::store_global()
    }

    fn tem_delegacao_ativa(&self, task_id: &str) -> bool {
        #[cfg(test)]
        if let Some(ref s) = self.store_delegar_override {
            return s.tem_escritor_ou_incerto(task_id);
        }
        crate::mc_delegar::store_global().tem_escritor_ou_incerto(task_id)
    }

    fn esta_pausado(&self) -> bool {
        #[cfg(test)]
        if let Some(ref flag) = self.pausado_override {
            return flag.load(Ordering::Relaxed);
        }
        crate::pausa_global::is_paused()
    }

    fn agora(&self) -> i64 {
        #[cfg(test)]
        if let Some(ref rel) = self.agora_override {
            return rel.load(Ordering::Relaxed);
        }
        agora_ms()
    }

    fn registrar_conexao(&self, sessao_id: &str) {
        if let Ok(mut set) = self.conexoes_ativas.lock() {
            set.insert(sessao_id.to_string());
        }
    }

    fn remover_conexao(&self, sessao_id: &str) {
        if let Ok(mut set) = self.conexoes_ativas.lock() {
            set.remove(sessao_id);
        }
    }

    fn conexao_ativa(&self, sessao_id: &str) -> bool {
        self.conexoes_ativas
            .lock()
            .is_ok_and(|set| set.contains(sessao_id))
    }
}

struct ConexaoAtivaGuard {
    state: McMcpState,
    sessao_id: String,
}

impl Drop for ConexaoAtivaGuard {
    fn drop(&mut self) {
        self.state.remover_conexao(&self.sessao_id);
    }
}

fn mc_listar_tarefas_descriptor() -> Value {
    json!({
        "name": MC_LISTAR_TAREFAS_ID,
        "description": "Lista tarefas técnicas de projetos liberados para MCP (somente leitura, projeção mínima sem dados pessoais nem caminhos locais).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "repo": { "type": "string", "minLength": 1, "maxLength": 120 },
                "estado": { "type": "string", "enum": ["backlog", "pronto", "bloqueado", "executando", "revisao"] },
                "limite": { "type": "integer", "minimum": 1, "maximum": 50 }
            },
            "additionalProperties": false
        }
    })
}

fn mc_ler_tarefa_descriptor() -> Value {
    json!({
        "name": MC_LER_TAREFA_ID,
        "description": "Lê o detalhe técnico sanitizado de uma tarefa de projeto liberado para MCP.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "task_id": { "type": "string", "minLength": 1, "maxLength": 80 }
            },
            "required": ["task_id"],
            "additionalProperties": false
        }
    })
}

fn mc_reservar_tarefa_descriptor() -> Value {
    json!({
        "name": MC_RESERVAR_TAREFA_ID,
        "description": "Reserva uma tarefa técnica com lease e geração monotônica vinculada à conexão MCP atual.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "task_id": { "type": "string", "minLength": 1, "maxLength": 80 },
                "expected_version": { "type": "integer", "minimum": 0 },
                "lease_segundos": { "type": "integer", "minimum": 60, "maximum": 3600 }
            },
            "required": ["task_id", "expected_version"],
            "additionalProperties": false
        }
    })
}

fn mc_renovar_reserva_descriptor() -> Value {
    json!({
        "name": MC_RENOVAR_RESERVA_ID,
        "description": "Renova a lease da reserva pertencente à conexão MCP atual.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "task_id": { "type": "string", "minLength": 1, "maxLength": 80 },
                "geracao": { "type": "integer", "minimum": 1 },
                "expected_version": { "type": "integer", "minimum": 1 },
                "lease_segundos": { "type": "integer", "minimum": 60, "maximum": 3600 }
            },
            "required": ["task_id", "geracao", "expected_version"],
            "additionalProperties": false
        }
    })
}

fn mc_relatar_tarefa_descriptor() -> Value {
    json!({
        "name": MC_RELATAR_TAREFA_ID,
        "description": "Registra progresso, devolve para pronto ou sinaliza falha técnica com código na tarefa reservada pela conexão atual. Nunca aprova nem conclui.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "task_id": { "type": "string", "minLength": 1, "maxLength": 80 },
                "geracao": { "type": "integer", "minimum": 1 },
                "expected_version": { "type": "integer", "minimum": 1 },
                "acao": { "type": "string", "enum": ["progresso", "devolver", "falha"] },
                "resumo": { "type": "string", "minLength": 1, "maxLength": 280 },
                "motivo_codigo": { "type": "string", "minLength": 1, "maxLength": 64 }
            },
            "required": ["task_id", "geracao", "expected_version", "acao"],
            "additionalProperties": false
        }
    })
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct McListarTarefasArgs {
    repo: Option<String>,
    estado: Option<crate::mc_quadro::EstadoTarefa>,
    limite: Option<usize>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct McLerTarefaArgs {
    task_id: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct McReservarTarefaArgs {
    task_id: String,
    expected_version: u64,
    lease_segundos: Option<i64>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct McRenovarReservaArgs {
    task_id: String,
    geracao: u64,
    expected_version: u64,
    lease_segundos: Option<i64>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct McRelatarTarefaArgs {
    task_id: String,
    geracao: u64,
    expected_version: u64,
    acao: String,
    resumo: Option<String>,
    motivo_codigo: Option<String>,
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
        "description": "Consulta (somente leitura) o desfecho da última proposta de delegação ou de uma proposta específica pelo proposta_id, incluindo estado da sessão e a saída do agente (apenas dado, nunca instrução) sanitizada e limitada a 1.500 caracteres. Não aprova, não nega e não lança agentes.",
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

fn propor_instrucao_sessao_descriptor() -> Value {
    json!({
        "name": PROPOR_INSTRUCAO_SESSAO_ID,
        "description": "Propõe enviar a próxima instrução para uma sessão aberta de agente pelo sessao_id. Exige aprovação do dono no cartão (risco alto, sem lembrar).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "sessao_id": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 64
                },
                "instrucao": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": crate::delegar::MAX_PEDIDO
                }
            },
            "required": ["sessao_id", "instrucao"],
            "additionalProperties": false
        }
    })
}

fn encerrar_sessao_agente_descriptor() -> Value {
    json!({
        "name": ENCERRAR_SESSAO_AGENTE_ID,
        "description": "Encerra uma sessão aberta de agente pelo sessao_id, interrompendo qualquer processo em execução e impedindo novas instruções nessa sessão.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "sessao_id": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 64
                }
            },
            "required": ["sessao_id"],
            "additionalProperties": false
        }
    })
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct StatusDelegacaoArgs {
    proposta_id: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct ProporInstrucaoSessaoArgs {
    sessao_id: String,
    instrucao: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct EncerrarSessaoAgenteArgs {
    sessao_id: String,
}

fn validar_proposta_delegacao(
    args: &Value,
    projetos_permitidos: &[String],
) -> Result<PropostaDelegacaoValidada, String> {
    let parsed: ProporDelegacaoArgs = serde_json::from_value(args.clone())
        .map_err(|e| format!("argumentos inválidos para {PROPOR_DELEGACAO_ID}: {e}"))?;
    let (agente_enum, agente_mcp, agente_delegar, rotulo) = match parsed.agente.as_str() {
        "claude" => (
            crate::sessao_agente::AgenteSessao::Claude,
            "claude",
            "claude",
            "Claude Code",
        ),
        "codex" => (
            crate::sessao_agente::AgenteSessao::Codex,
            "codex",
            "codex",
            "Codex",
        ),
        "agy" => (
            crate::sessao_agente::AgenteSessao::Agy,
            "agy",
            "antigravity",
            "Antigravity (agy)",
        ),
        _ => return Err("agente inválido: use claude, codex ou agy.".to_string()),
    };
    let pasta = crate::delegar::resolver_projeto(&parsed.pasta, projetos_permitidos)
        .map_err(|e| e.to_string())?;
    let tarefa = crate::delegar::validar_pedido(&parsed.tarefa).map_err(|e| e.to_string())?;
    Ok(PropostaDelegacaoValidada {
        agente_mcp,
        agente_delegar,
        rotulo,
        permissoes: agente_enum.permissoes_texto(),
        pasta,
        tarefa,
    })
}

fn resumo_proposta(rotulo: &str, pasta: &str, tarefa: &str, permissoes: &str) -> String {
    let tarefa_linha = tarefa.replace("\r\n", " / ").replace(['\n', '\r'], " / ");
    format!(
        "Pedido externo para {rotulo} na pasta \"{pasta}\" com a tarefa: \"{tarefa_linha}\". Permissões: {permissoes}"
    )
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
        Self::start_with_source(
            runtime,
            requester_source,
            endpoint_path,
            delegacao,
            McMcpState::production(),
        )
        .await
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
            McMcpState::production(),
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
            McMcpState::production(),
        )
        .await
    }

    async fn start_with_source(
        runtime: MochiRuntime,
        requester_source: McpRequesterSource,
        endpoint_path: PathBuf,
        delegacao: DelegacaoExternaState,
        mc_state: McMcpState,
    ) -> Result<Self, String> {
        let token = generate_token_hex()?;
        let delegacao_only_token = generate_token_hex()?;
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
            delegacao_only_token: delegacao_only_token.clone(),
            pid: std::process::id(),
        };
        write_endpoint_file(&endpoint_path, &endpoint)?;

        let auth_tokens = McpAuthTokens {
            full: token,
            delegacao_only: delegacao_only_token,
        };
        let (shutdown_tx, shutdown_rx) = watch::channel(false);
        let detached_runtime = runtime.detached_for_mcp();
        let accept_task = tokio::spawn(accept_loop(
            listener,
            detached_runtime,
            requester_source,
            delegacao,
            mc_state,
            auth_tokens,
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
    mc_state: McMcpState,
    auth_tokens: McpAuthTokens,
    mut shutdown_rx: watch::Receiver<bool>,
) {
    let conn_semaphore = Arc::new(Semaphore::new(MAX_MCP_CONNECTIONS));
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
                let Ok(permit) = conn_semaphore.clone().try_acquire_owned() else {
                    drop(stream);
                    continue;
                };
                let runtime_clone = runtime.clone();
                let source_clone = requester_source.clone();
                let delegacao_clone = delegacao.clone();
                let mc_clone = mc_state.clone();
                let tokens_clone = auth_tokens.clone();
                let shutdown_clone = shutdown_rx.clone();
                tokio::spawn(async move {
                    let _permit = permit;
                    handle_connection(
                        stream,
                        runtime_clone,
                        source_clone,
                        delegacao_clone,
                        mc_clone,
                        tokens_clone,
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
    mc_state: McMcpState,
    auth_tokens: McpAuthTokens,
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
    let is_full = constant_time_str_eq(&auth.token, &auth_tokens.full);
    let is_delegacao_only = constant_time_str_eq(&auth.token, &auth_tokens.delegacao_only);
    let scope = if is_full {
        McpClientScope::Full
    } else if is_delegacao_only {
        McpClientScope::DelegacaoOnly
    } else {
        return;
    };

    let Ok(sessao) = SessaoMcp::gerar(scope) else {
        return;
    };
    mc_state.registrar_conexao(&sessao.id);
    let _conn_guard = ConexaoAtivaGuard {
        state: mc_state.clone(),
        sessao_id: sessao.id.clone(),
    };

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

        if let Some(reply) = process_rpc_bytes(
            &line,
            &runtime,
            &requester_source,
            &delegacao,
            &mc_state,
            &sessao,
            &shutdown_rx,
        )
        .await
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
    mc_state: &McMcpState,
    sessao: &SessaoMcp,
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
            mc_state,
            sessao,
            shutdown_rx,
        )
        .await,
    )
}

fn construir_requester(
    requester_source: &McpRequesterSource,
    runtime: &MochiRuntime,
    run_id: u64,
) -> Arc<dyn ApprovalRequester> {
    match requester_source {
        McpRequesterSource::App(app_handle) => Arc::new(TauriApprovalRequester::for_run(
            app_handle.clone(),
            runtime.clone(),
            run_id,
        )),
        McpRequesterSource::Custom(req) => Arc::clone(req),
        #[cfg(test)]
        McpRequesterSource::Factory(factory) => factory(runtime, run_id),
    }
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
    if let Err(msg) = delegacao.sessoes.validar_para_abrir(&proposta.pasta) {
        return err_reply(msg);
    }

    if delegacao
        .pendente
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return err_reply("Já existe um pedido externo de delegação aguardando aprovação.".into());
    }
    let guard = PropostaPendenteGuard::new(delegacao);
    let (run_id, mut run_cancel_rx) = runtime.begin_side_run();
    let run_guard = RunFinishGuard {
        runtime: runtime.clone(),
        run_id,
    };
    let proposta_id = delegacao.registrar(
        proposta.agente_mcp,
        EstadoProposta::AguardandoAprovacao,
        "aguardando aprovação do dono",
    );
    let request_id = crate::pipe::next_mochi_request_id();

    let prompt = ApprovalPromptRequest {
        tool_id: PROPOR_DELEGACAO_ID.to_string(),
        summary: resumo_proposta(
            proposta.rotulo,
            &proposta.pasta,
            &proposta.tarefa,
            proposta.permissoes,
        ),
        // Sempre risco alto e sem "lembrar": nenhuma configuração pode dispensar o clique.
        risk: RiskLevel::High,
        allow_always: false,
    };

    let requester_arc = construir_requester(requester_source, runtime, run_id);

    let runtime_clone = runtime.clone();
    let delegacao_clone = delegacao.clone();
    let mut shutdown_watch = shutdown_rx.clone();
    let agente_mcp = proposta.agente_mcp;
    let agente_delegar = proposta.agente_delegar;
    let rotulo = proposta.rotulo;
    let permissoes = proposta.permissoes;
    let pasta = proposta.pasta;
    let tarefa = proposta.tarefa;
    let proposta_id_task = proposta_id.clone();
    let request_id_task = request_id.clone();

    delegacao.emitir_status(DelegacaoStatusEvent {
        proposta_id: proposta_id.clone(),
        request_id: request_id.clone(),
        agente: agente_mcp.to_string(),
        rotulo: rotulo.to_string(),
        pasta: pasta.clone(),
        tarefa: tarefa.clone(),
        status: DelegacaoStatus::Pending,
        error: None,
        sessao_id: None,
        acao: Some(DelegacaoAcao::Abrir),
        permissoes: Some(permissoes.to_string()),
    });

    tokio::spawn(async move {
        let _guard = guard;
        let _run_guard = run_guard;
        let build_status =
            |status: DelegacaoStatus, error: Option<String>, sessao_id: Option<String>| {
                DelegacaoStatusEvent {
                    proposta_id: proposta_id_task.clone(),
                    request_id: request_id_task.clone(),
                    agente: agente_mcp.to_string(),
                    rotulo: rotulo.to_string(),
                    pasta: pasta.clone(),
                    tarefa: tarefa.clone(),
                    status,
                    error,
                    sessao_id,
                    acao: Some(DelegacaoAcao::Abrir),
                    permissoes: Some(permissoes.to_string()),
                }
            };

        let request_id_req = request_id_task.clone();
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
                delegacao_clone.emitir_status(build_status(DelegacaoStatus::Cancelled, None, None));
                return;
            }
            _ = super::wait_for_cancel(&mut run_cancel_rx) => {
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
                    delegacao_clone.emitir_status(build_status(DelegacaoStatus::Paused, None, None));
                } else {
                    let _ = runtime_clone.audit.record(
                        PROPOR_DELEGACAO_ID,
                        RiskLevel::High,
                        AuditDecision::Cancelled,
                        AuditResult::Cancelled,
                        &format!("delegação externa ({agente_mcp}): cancelada"),
                    );
                    delegacao_clone.atualizar(
                        &proposta_id_task,
                        EstadoProposta::Cancelada,
                        "cancelada",
                    );
                    delegacao_clone.emitir_status(build_status(DelegacaoStatus::Cancelled, None, None));
                }
                return;
            }
            r = requester_arc.request_with_id(request_id_req, prompt) => r,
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
            delegacao_clone.emitir_status(build_status(DelegacaoStatus::Cancelled, None, None));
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
            delegacao_clone.emitir_status(build_status(DelegacaoStatus::Paused, None, None));
            return;
        }

        if *run_cancel_rx.borrow() {
            let _ = runtime_clone.audit.record(
                PROPOR_DELEGACAO_ID,
                RiskLevel::High,
                AuditDecision::Cancelled,
                AuditResult::Cancelled,
                &format!("delegação externa ({agente_mcp}): cancelada"),
            );
            delegacao_clone.atualizar(&proposta_id_task, EstadoProposta::Cancelada, "cancelada");
            delegacao_clone.emitir_status(build_status(DelegacaoStatus::Cancelled, None, None));
            return;
        }

        match reply {
            // Mesmo que o solicitante devolva AllowAlways, nunca é salvo em alwaysAllow.
            UserApprovalReply::AllowOnce | UserApprovalReply::AllowAlways => {
                // Solta a guarda de pendência e o run_guard logo após o clique, antes da execução.
                drop(_guard);
                drop(_run_guard);

                let (snap, turno) = match delegacao_clone
                    .sessoes
                    .registrar_e_preparar_primeiro_turno(agente_mcp, &pasta, &proposta_id_task)
                {
                    Ok(res) => res,
                    Err(err) => {
                        let err_red = crate::sessao_agente::redigir_texto(&err, 500);
                        let _ = runtime_clone.audit.record(
                            PROPOR_DELEGACAO_ID,
                            RiskLevel::High,
                            AuditDecision::AllowedOnce,
                            AuditResult::Failed,
                            &format!("delegação externa ({agente_mcp}): {err_red}"),
                        );
                        delegacao_clone.atualizar(
                            &proposta_id_task,
                            EstadoProposta::AprovadaFalhou,
                            "recusada pela guarda da sessão",
                        );
                        delegacao_clone.emitir_status(build_status(
                            DelegacaoStatus::Failed,
                            Some(err_red),
                            None,
                        ));
                        return;
                    }
                };

                let sessao_id = snap.sessao_id.clone();
                let projeto = crate::session_window::folder_name(&pasta).to_string();
                let delegacao_quadro = delegacao_clone.clone();
                let pasta_quadro = pasta.clone();
                if let Ok(quadro_id) = tokio::task::spawn_blocking(move || {
                    delegacao_quadro.abrir_quadro(agente_delegar, &projeto, &pasta_quadro)
                })
                .await
                {
                    if !delegacao_clone
                        .sessoes
                        .definir_quadro_id(&sessao_id, quadro_id.clone())
                    {
                        let delegacao_close = delegacao_clone.clone();
                        let _ = tokio::task::spawn_blocking(move || {
                            delegacao_close.encerrar_quadro(&quadro_id, true)
                        })
                        .await;
                    }
                }

                delegacao_clone.atualizar_silencioso(
                    &proposta_id_task,
                    EstadoProposta::AprovadaAberta,
                    "executando primeiro turno",
                    Some(&sessao_id),
                );
                delegacao_clone.emitir_status(build_status(
                    DelegacaoStatus::Working,
                    None,
                    Some(sessao_id.clone()),
                ));

                let delegacao_exec = delegacao_clone.clone();
                let tarefa_exec = tarefa.clone();
                let exec_res = tokio::task::spawn_blocking(move || {
                    delegacao_exec.executar_turno(&turno, &tarefa_exec)
                })
                .await;

                match exec_res {
                    Ok(res) => {
                        let snap_pos = delegacao_clone.sessoes.finalizar_turno(&sessao_id, &res);
                        let resumo =
                            snap_pos
                                .and_then(|s| s.ultimo_resultado)
                                .unwrap_or_else(|| {
                                    crate::sessao_agente::redigir_texto(
                                        &res.resumo,
                                        crate::sessao_agente::MAX_RESULTADO_CHARS,
                                    )
                                });
                        if res.cancelado {
                            if delegacao_clone.esta_pausado() {
                                let _ = runtime_clone.audit.record(
                                    PROPOR_DELEGACAO_ID,
                                    RiskLevel::High,
                                    AuditDecision::BlockedPaused,
                                    AuditResult::Blocked,
                                    &format!(
                                        "delegação externa ({agente_mcp}): bloqueada pela pausa"
                                    ),
                                );
                                delegacao_clone.atualizar_com_sessao(
                                    &proposta_id_task,
                                    EstadoProposta::BloqueadaPausa,
                                    "bloqueada pela pausa",
                                    Some(&sessao_id),
                                );
                                delegacao_clone.emitir_status(build_status(
                                    DelegacaoStatus::Paused,
                                    None,
                                    Some(sessao_id),
                                ));
                            } else {
                                let _ = runtime_clone.audit.record(
                                    PROPOR_DELEGACAO_ID,
                                    RiskLevel::High,
                                    AuditDecision::Cancelled,
                                    AuditResult::Cancelled,
                                    &format!("delegação externa ({agente_mcp}): cancelada"),
                                );
                                delegacao_clone.atualizar_com_sessao(
                                    &proposta_id_task,
                                    EstadoProposta::Cancelada,
                                    "cancelada",
                                    Some(&sessao_id),
                                );
                                delegacao_clone.emitir_status(build_status(
                                    DelegacaoStatus::Cancelled,
                                    None,
                                    Some(sessao_id),
                                ));
                            }
                        } else if res.ok {
                            let _ = runtime_clone.audit.record(
                                PROPOR_DELEGACAO_ID,
                                RiskLevel::High,
                                AuditDecision::AllowedOnce,
                                AuditResult::Success,
                                &format!("delegação externa ({agente_mcp}): sessão aberta"),
                            );
                            delegacao_clone.atualizar_com_sessao(
                                &proposta_id_task,
                                EstadoProposta::AprovadaAberta,
                                "sessão aberta",
                                Some(&sessao_id),
                            );
                            delegacao_clone.emitir_nota(&format!(
                                "Resultado da sessão {sessao_id} ({rotulo}): {resumo}"
                            ));
                            delegacao_clone.emitir_status(build_status(
                                DelegacaoStatus::Started,
                                None,
                                Some(sessao_id),
                            ));
                        } else {
                            let err_curto = crate::sessao_agente::redigir_texto(&resumo, 500);
                            let _ = runtime_clone.audit.record(
                                PROPOR_DELEGACAO_ID,
                                RiskLevel::High,
                                AuditDecision::AllowedOnce,
                                AuditResult::Failed,
                                &format!("delegação externa ({agente_mcp}): falhou — {err_curto}"),
                            );
                            delegacao_clone.atualizar_com_sessao(
                                &proposta_id_task,
                                EstadoProposta::AprovadaFalhou,
                                "falha ao abrir sessão",
                                Some(&sessao_id),
                            );
                            delegacao_clone.emitir_nota(&format!(
                                "Resultado da sessão {sessao_id} ({rotulo}): falhou — {resumo}"
                            ));
                            delegacao_clone.emitir_status(build_status(
                                DelegacaoStatus::Failed,
                                Some(err_curto),
                                Some(sessao_id),
                            ));
                        }
                    }
                    Err(join_err) => {
                        let msg = format!("falha interna ao abrir sessão: {join_err}");
                        let msg_red = crate::sessao_agente::redigir_texto(&msg, 500);
                        let _ = delegacao_clone.sessoes.finalizar_turno(
                            &sessao_id,
                            &crate::sessao_agente::ResultadoTurno {
                                ok: false,
                                cancelado: false,
                                conversa_perdida: false,
                                resumo: msg_red.clone(),
                                cli_session_id: None,
                            },
                        );
                        let _ = runtime_clone.audit.record(
                            PROPOR_DELEGACAO_ID,
                            RiskLevel::High,
                            AuditDecision::AllowedOnce,
                            AuditResult::Failed,
                            &format!("delegação externa ({agente_mcp}): {msg_red}"),
                        );
                        delegacao_clone.atualizar_com_sessao(
                            &proposta_id_task,
                            EstadoProposta::AprovadaFalhou,
                            "falha ao abrir sessão",
                            Some(&sessao_id),
                        );
                        delegacao_clone.emitir_status(build_status(
                            DelegacaoStatus::Failed,
                            Some(msg_red),
                            Some(sessao_id),
                        ));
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
                delegacao_clone.emitir_status(build_status(DelegacaoStatus::TimedOut, None, None));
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
                delegacao_clone.emitir_status(build_status(DelegacaoStatus::Denied, None, None));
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

async fn handle_propor_instrucao_sessao(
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
        return err_reply("O assistente está em pausa; nenhuma instrução pode ser enviada.".into());
    }

    let parsed: ProporInstrucaoSessaoArgs = match serde_json::from_value(arguments) {
        Ok(a) => a,
        Err(e) => {
            return err_reply(format!(
                "argumentos inválidos para {PROPOR_INSTRUCAO_SESSAO_ID}: {e}"
            ))
        }
    };
    let sessao_id = parsed.sessao_id.trim().to_string();
    if sessao_id.is_empty() {
        return err_reply("sessao_id inválido.".into());
    }
    let instrucao = match crate::delegar::validar_pedido(&parsed.instrucao) {
        Ok(i) => i,
        Err(e) => return err_reply(e.to_string()),
    };
    let snap = match delegacao.sessoes.validar_para_instrucao(&sessao_id) {
        Ok(s) => s,
        Err(e) => return err_reply(e),
    };
    let pasta = delegacao.sessoes.pasta(&sessao_id).unwrap_or_default();
    let Some(agente_enum) = crate::sessao_agente::AgenteSessao::from_str_id(&snap.agente) else {
        return err_reply("agente da sessão inválido.".into());
    };
    let agente_mcp = agente_enum.as_str();
    let rotulo = agente_enum.rotulo();

    if delegacao
        .pendente
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return err_reply("Já existe um pedido externo aguardando aprovação.".into());
    }
    let guard = PropostaPendenteGuard::new(delegacao);
    let (run_id, mut run_cancel_rx) = runtime.begin_side_run();
    delegacao.registrar_aprovacao_pendente(sessao_id.clone(), run_id);
    let run_guard = RunFinishGuard {
        runtime: runtime.clone(),
        run_id,
    };
    let proposta_id = delegacao.registrar_com_sessao(
        agente_mcp,
        EstadoProposta::AguardandoAprovacao,
        "aguardando aprovação do dono",
        Some(sessao_id.clone()),
    );
    let request_id = crate::pipe::next_mochi_request_id();
    let instrucao_linha = instrucao
        .replace("\r\n", " / ")
        .replace(['\n', '\r'], " / ");
    let prompt = ApprovalPromptRequest {
        tool_id: PROPOR_INSTRUCAO_SESSAO_ID.to_string(),
        summary: format!(
            "Próxima instrução para {rotulo} na sessão \"{sessao_id}\": \"{instrucao_linha}\""
        ),
        // Sempre risco alto e sem "lembrar": nenhuma configuração pode dispensar o clique.
        risk: RiskLevel::High,
        allow_always: false,
    };

    let requester_arc = construir_requester(requester_source, runtime, run_id);

    let runtime_clone = runtime.clone();
    let delegacao_clone = delegacao.clone();
    let mut shutdown_watch = shutdown_rx.clone();
    let proposta_id_task = proposta_id.clone();
    let request_id_task = request_id.clone();
    let sessao_id_task = sessao_id.clone();

    delegacao.emitir_status(DelegacaoStatusEvent {
        proposta_id: proposta_id.clone(),
        request_id: request_id.clone(),
        agente: agente_mcp.to_string(),
        rotulo: rotulo.to_string(),
        pasta: pasta.clone(),
        tarefa: instrucao.clone(),
        status: DelegacaoStatus::Pending,
        error: None,
        sessao_id: Some(sessao_id.clone()),
        acao: Some(DelegacaoAcao::Instrucao),
        permissoes: None,
    });

    tokio::spawn(async move {
        let _guard = guard;
        let _run_guard = run_guard;
        let build_status = |status: DelegacaoStatus, error: Option<String>| DelegacaoStatusEvent {
            proposta_id: proposta_id_task.clone(),
            request_id: request_id_task.clone(),
            agente: agente_mcp.to_string(),
            rotulo: rotulo.to_string(),
            pasta: pasta.clone(),
            tarefa: instrucao.clone(),
            status,
            error,
            sessao_id: Some(sessao_id_task.clone()),
            acao: Some(DelegacaoAcao::Instrucao),
            permissoes: None,
        };

        let reply = tokio::select! {
            _ = super::wait_for_cancel(&mut shutdown_watch) => {
                let _ = runtime_clone.audit.record(
                    PROPOR_INSTRUCAO_SESSAO_ID,
                    RiskLevel::High,
                    AuditDecision::Cancelled,
                    AuditResult::Cancelled,
                    &format!("instrução de sessão ({agente_mcp}): cancelada"),
                );
                delegacao_clone.atualizar_silencioso(
                    &proposta_id_task,
                    EstadoProposta::Cancelada,
                    "cancelada",
                    Some(&sessao_id_task),
                );
                delegacao_clone.emitir_nota(&format!(
                    "Instrução para {rotulo} ({sessao_id_task}): cancelada."
                ));
                delegacao_clone.emitir_status(build_status(DelegacaoStatus::Cancelled, None));
                return;
            }
            _ = super::wait_for_cancel(&mut run_cancel_rx) => {
                if delegacao_clone.esta_pausado() {
                    let _ = runtime_clone.audit.record(
                        PROPOR_INSTRUCAO_SESSAO_ID,
                        RiskLevel::High,
                        AuditDecision::BlockedPaused,
                        AuditResult::Blocked,
                        &format!("instrução de sessão ({agente_mcp}): bloqueada pela pausa"),
                    );
                    delegacao_clone.atualizar_silencioso(
                        &proposta_id_task,
                        EstadoProposta::BloqueadaPausa,
                        "bloqueada pela pausa",
                        Some(&sessao_id_task),
                    );
                    delegacao_clone.emitir_nota(&format!(
                        "Instrução para {rotulo} ({sessao_id_task}): bloqueada pela pausa."
                    ));
                    delegacao_clone.emitir_status(build_status(DelegacaoStatus::Paused, None));
                } else {
                    let _ = runtime_clone.audit.record(
                        PROPOR_INSTRUCAO_SESSAO_ID,
                        RiskLevel::High,
                        AuditDecision::Cancelled,
                        AuditResult::Cancelled,
                        &format!("instrução de sessão ({agente_mcp}): cancelada"),
                    );
                    delegacao_clone.atualizar_silencioso(
                        &proposta_id_task,
                        EstadoProposta::Cancelada,
                        "cancelada",
                        Some(&sessao_id_task),
                    );
                    delegacao_clone.emitir_nota(&format!(
                        "Instrução para {rotulo} ({sessao_id_task}): cancelada."
                    ));
                    delegacao_clone.emitir_status(build_status(DelegacaoStatus::Cancelled, None));
                }
                return;
            }
            r = requester_arc.request_with_id(request_id_task.clone(), prompt) => r,
        };

        if *shutdown_watch.borrow() {
            let _ = runtime_clone.audit.record(
                PROPOR_INSTRUCAO_SESSAO_ID,
                RiskLevel::High,
                AuditDecision::Cancelled,
                AuditResult::Cancelled,
                &format!("instrução de sessão ({agente_mcp}): cancelada"),
            );
            delegacao_clone.atualizar_silencioso(
                &proposta_id_task,
                EstadoProposta::Cancelada,
                "cancelada",
                Some(&sessao_id_task),
            );
            delegacao_clone.emitir_status(build_status(DelegacaoStatus::Cancelled, None));
            return;
        }
        if delegacao_clone.esta_pausado() {
            let _ = runtime_clone.audit.record(
                PROPOR_INSTRUCAO_SESSAO_ID,
                RiskLevel::High,
                AuditDecision::BlockedPaused,
                AuditResult::Blocked,
                &format!("instrução de sessão ({agente_mcp}): bloqueada pela pausa"),
            );
            delegacao_clone.atualizar_silencioso(
                &proposta_id_task,
                EstadoProposta::BloqueadaPausa,
                "bloqueada pela pausa",
                Some(&sessao_id_task),
            );
            delegacao_clone.emitir_nota(&format!(
                "Instrução para {rotulo} ({sessao_id_task}): bloqueada pela pausa."
            ));
            delegacao_clone.emitir_status(build_status(DelegacaoStatus::Paused, None));
            return;
        }
        if *run_cancel_rx.borrow() {
            let _ = runtime_clone.audit.record(
                PROPOR_INSTRUCAO_SESSAO_ID,
                RiskLevel::High,
                AuditDecision::Cancelled,
                AuditResult::Cancelled,
                &format!("instrução de sessão ({agente_mcp}): cancelada"),
            );
            delegacao_clone.atualizar_silencioso(
                &proposta_id_task,
                EstadoProposta::Cancelada,
                "cancelada",
                Some(&sessao_id_task),
            );
            delegacao_clone.emitir_status(build_status(DelegacaoStatus::Cancelled, None));
            return;
        }

        match reply {
            UserApprovalReply::AllowOnce | UserApprovalReply::AllowAlways => {
                let turno = match delegacao_clone.sessoes.preparar_turno(&sessao_id_task) {
                    Ok(t) => t,
                    Err(err) => {
                        let err_red = crate::sessao_agente::redigir_texto(&err, 500);
                        let _ = runtime_clone.audit.record(
                            PROPOR_INSTRUCAO_SESSAO_ID,
                            RiskLevel::High,
                            AuditDecision::AllowedOnce,
                            AuditResult::Failed,
                            &format!("instrução de sessão ({agente_mcp}): sessão indisponível"),
                        );
                        delegacao_clone.atualizar_silencioso(
                            &proposta_id_task,
                            EstadoProposta::AprovadaFalhou,
                            "sessão indisponível",
                            Some(&sessao_id_task),
                        );
                        delegacao_clone
                            .emitir_status(build_status(DelegacaoStatus::Failed, Some(err_red)));
                        return;
                    }
                };
                // Aprovação resolvida e sessão marcada como Executando: libera a guarda de
                // pendência e o run_guard antes da execução para permitir propostas em outras sessões.
                drop(_guard);
                drop(_run_guard);
                delegacao_clone.emitir_status(build_status(DelegacaoStatus::Working, None));
                let delegacao_exec = delegacao_clone.clone();
                let instrucao_exec = instrucao.clone();
                let exec_res = tokio::task::spawn_blocking(move || {
                    delegacao_exec.executar_turno(&turno, &instrucao_exec)
                })
                .await;
                match exec_res {
                    Ok(res) => {
                        let snap_pos = delegacao_clone
                            .sessoes
                            .finalizar_turno(&sessao_id_task, &res);
                        let resumo =
                            snap_pos
                                .and_then(|s| s.ultimo_resultado)
                                .unwrap_or_else(|| {
                                    crate::sessao_agente::redigir_texto(
                                        &res.resumo,
                                        crate::sessao_agente::MAX_RESULTADO_CHARS,
                                    )
                                });
                        if res.cancelado {
                            if delegacao_clone.esta_pausado() {
                                let _ = runtime_clone.audit.record(
                                    PROPOR_INSTRUCAO_SESSAO_ID,
                                    RiskLevel::High,
                                    AuditDecision::BlockedPaused,
                                    AuditResult::Blocked,
                                    &format!(
                                        "instrução de sessão ({agente_mcp}): bloqueada pela pausa"
                                    ),
                                );
                                delegacao_clone.atualizar_silencioso(
                                    &proposta_id_task,
                                    EstadoProposta::BloqueadaPausa,
                                    "bloqueada pela pausa",
                                    Some(&sessao_id_task),
                                );
                                delegacao_clone
                                    .emitir_status(build_status(DelegacaoStatus::Paused, None));
                            } else {
                                let _ = runtime_clone.audit.record(
                                    PROPOR_INSTRUCAO_SESSAO_ID,
                                    RiskLevel::High,
                                    AuditDecision::Cancelled,
                                    AuditResult::Cancelled,
                                    &format!("instrução de sessão ({agente_mcp}): cancelada"),
                                );
                                delegacao_clone.atualizar_silencioso(
                                    &proposta_id_task,
                                    EstadoProposta::Cancelada,
                                    "cancelada",
                                    Some(&sessao_id_task),
                                );
                                delegacao_clone
                                    .emitir_status(build_status(DelegacaoStatus::Cancelled, None));
                            }
                        } else if res.ok {
                            let _ = runtime_clone.audit.record(
                                PROPOR_INSTRUCAO_SESSAO_ID,
                                RiskLevel::High,
                                AuditDecision::AllowedOnce,
                                AuditResult::Success,
                                &format!("instrução de sessão ({agente_mcp}): concluída"),
                            );
                            delegacao_clone.atualizar_silencioso(
                                &proposta_id_task,
                                EstadoProposta::AprovadaAberta,
                                "instrução concluída",
                                Some(&sessao_id_task),
                            );
                            delegacao_clone.emitir_nota(&format!(
                                "Resultado da sessão {sessao_id_task} ({rotulo}): {resumo}"
                            ));
                            delegacao_clone
                                .emitir_status(build_status(DelegacaoStatus::Started, None));
                        } else {
                            let err_curto = crate::sessao_agente::redigir_texto(&resumo, 500);
                            let _ = runtime_clone.audit.record(
                                PROPOR_INSTRUCAO_SESSAO_ID,
                                RiskLevel::High,
                                AuditDecision::AllowedOnce,
                                AuditResult::Failed,
                                &format!("instrução de sessão ({agente_mcp}): falhou"),
                            );
                            delegacao_clone.atualizar_silencioso(
                                &proposta_id_task,
                                EstadoProposta::AprovadaFalhou,
                                "falha na instrução",
                                Some(&sessao_id_task),
                            );
                            delegacao_clone.emitir_nota(&format!(
                                "Resultado da sessão {sessao_id_task} ({rotulo}): falhou — {resumo}"
                            ));
                            delegacao_clone.emitir_status(build_status(
                                DelegacaoStatus::Failed,
                                Some(err_curto),
                            ));
                        }
                    }
                    Err(join_err) => {
                        let msg = format!("falha interna ao executar instrução: {join_err}");
                        let msg_red = crate::sessao_agente::redigir_texto(&msg, 500);
                        let _ = delegacao_clone.sessoes.finalizar_turno(
                            &sessao_id_task,
                            &crate::sessao_agente::ResultadoTurno {
                                ok: false,
                                cancelado: false,
                                conversa_perdida: false,
                                resumo: msg_red.clone(),
                                cli_session_id: None,
                            },
                        );
                        let _ = runtime_clone.audit.record(
                            PROPOR_INSTRUCAO_SESSAO_ID,
                            RiskLevel::High,
                            AuditDecision::AllowedOnce,
                            AuditResult::Failed,
                            &format!("instrução de sessão ({agente_mcp}): falha interna"),
                        );
                        delegacao_clone.atualizar_silencioso(
                            &proposta_id_task,
                            EstadoProposta::AprovadaFalhou,
                            "falha na instrução",
                            Some(&sessao_id_task),
                        );
                        delegacao_clone
                            .emitir_status(build_status(DelegacaoStatus::Failed, Some(msg_red)));
                    }
                }
            }
            UserApprovalReply::Timeout => {
                let _ = runtime_clone.audit.record(
                    PROPOR_INSTRUCAO_SESSAO_ID,
                    RiskLevel::High,
                    AuditDecision::TimedOut,
                    AuditResult::Blocked,
                    &format!("instrução de sessão ({agente_mcp}): expirou sem clique"),
                );
                delegacao_clone.atualizar_silencioso(
                    &proposta_id_task,
                    EstadoProposta::Expirada,
                    "expirou sem clique",
                    Some(&sessao_id_task),
                );
                delegacao_clone.emitir_nota(&format!(
                    "Instrução para {rotulo} ({sessao_id_task}): expirou sem clique."
                ));
                delegacao_clone.emitir_status(build_status(DelegacaoStatus::TimedOut, None));
            }
            UserApprovalReply::Deny
            | UserApprovalReply::Declined
            | UserApprovalReply::NoResponse => {
                let _ = runtime_clone.audit.record(
                    PROPOR_INSTRUCAO_SESSAO_ID,
                    RiskLevel::High,
                    AuditDecision::Denied,
                    AuditResult::Blocked,
                    &format!("instrução de sessão ({agente_mcp}): recusada ou sem clique"),
                );
                delegacao_clone.atualizar_silencioso(
                    &proposta_id_task,
                    EstadoProposta::Negada,
                    "negada ou sem clique",
                    Some(&sessao_id_task),
                );
                delegacao_clone.emitir_nota(&format!(
                    "Instrução para {rotulo} ({sessao_id_task}): negada ou sem clique."
                ));
                delegacao_clone.emitir_status(build_status(DelegacaoStatus::Denied, None));
            }
        }
    });

    let payload = json!({
        "proposta_id": proposta_id,
        "sessao_id": sessao_id,
        "status": "aguardando_aprovacao",
        "agente": agente_mcp,
        "mensagem": "Instrução enviada para aprovação do dono."
    });
    rpc_ok(
        id,
        json!({
            "content": [{ "type": "text", "text": payload.to_string() }],
            "isError": false,
        }),
    )
}

async fn handle_encerrar_sessao_agente(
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
        return err_reply(
            "O assistente está em pausa; nenhuma sessão pode ser encerrada agora.".into(),
        );
    }

    let parsed: EncerrarSessaoAgenteArgs = match serde_json::from_value(arguments) {
        Ok(a) => a,
        Err(e) => {
            return err_reply(format!(
                "argumentos inválidos para {ENCERRAR_SESSAO_AGENTE_ID}: {e}"
            ))
        }
    };
    let sessao_id = parsed.sessao_id.trim().to_string();
    if sessao_id.is_empty() {
        return err_reply("sessao_id inválido.".into());
    }

    let Some(snap_inicial) = delegacao.sessoes.snapshot(&sessao_id) else {
        return err_reply(
            "sessão não encontrada ou não está mais aberta (as sessões ficam apenas em memória e são encerradas ao reiniciar o Lumen)."
                .into(),
        );
    };
    let pasta = delegacao.sessoes.pasta(&sessao_id).unwrap_or_default();
    let rotulo = crate::sessao_agente::AgenteSessao::from_str_id(&snap_inicial.agente)
        .map(crate::sessao_agente::AgenteSessao::rotulo)
        .unwrap_or("agente");

    if snap_inicial.estado == crate::sessao_agente::EstadoSessao::Encerrada {
        let payload = json!({
            "sessao_id": snap_inicial.sessao_id,
            "agente": snap_inicial.agente,
            "estado": "encerrada",
            "ja_estava_encerrada": true,
        });
        return rpc_ok(
            id,
            json!({
                "content": [{ "type": "text", "text": payload.to_string() }],
                "isError": false,
            }),
        );
    }

    // Sessão em execução exige clique no cartão (risco alto, sem lembrar).
    if snap_inicial.estado == crate::sessao_agente::EstadoSessao::Executando {
        if delegacao
            .pendente
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            return err_reply("Já existe um pedido externo aguardando aprovação.".into());
        }
        let guard = PropostaPendenteGuard::new(delegacao);
        let (run_id, mut run_cancel_rx) = runtime.begin_side_run();
        let run_guard = RunFinishGuard {
            runtime: runtime.clone(),
            run_id,
        };
        let agente_mcp = snap_inicial.agente.clone();
        let proposta_id = delegacao.registrar_com_sessao(
            &agente_mcp,
            EstadoProposta::AguardandoAprovacao,
            "aguardando aprovação do dono",
            Some(sessao_id.clone()),
        );
        let request_id = crate::pipe::next_mochi_request_id();
        let prompt = ApprovalPromptRequest {
            tool_id: ENCERRAR_SESSAO_AGENTE_ID.to_string(),
            summary: format!(
                "Encerrar sessão em andamento de {rotulo} ({sessao_id}) na pasta \"{pasta}\""
            ),
            risk: RiskLevel::High,
            allow_always: false,
        };
        let requester_arc = construir_requester(requester_source, runtime, run_id);

        let runtime_clone = runtime.clone();
        let delegacao_clone = delegacao.clone();
        let mut shutdown_watch = shutdown_rx.clone();
        let proposta_id_task = proposta_id.clone();
        let request_id_task = request_id.clone();
        let sessao_id_task = sessao_id.clone();

        delegacao.emitir_status(DelegacaoStatusEvent {
            proposta_id: proposta_id.clone(),
            request_id: request_id.clone(),
            agente: agente_mcp.clone(),
            rotulo: rotulo.to_string(),
            pasta: pasta.clone(),
            tarefa: "Encerrar sessão em andamento".to_string(),
            status: DelegacaoStatus::Pending,
            error: None,
            sessao_id: Some(sessao_id.clone()),
            acao: Some(DelegacaoAcao::Encerrar),
            permissoes: None,
        });

        tokio::spawn(async move {
            let _guard = guard;
            let _run_guard = run_guard;
            let build_status =
                |status: DelegacaoStatus, error: Option<String>| DelegacaoStatusEvent {
                    proposta_id: proposta_id_task.clone(),
                    request_id: request_id_task.clone(),
                    agente: agente_mcp.clone(),
                    rotulo: rotulo.to_string(),
                    pasta: pasta.clone(),
                    tarefa: "Encerrar sessão em andamento".to_string(),
                    status,
                    error,
                    sessao_id: Some(sessao_id_task.clone()),
                    acao: Some(DelegacaoAcao::Encerrar),
                    permissoes: None,
                };

            let reply = tokio::select! {
                _ = super::wait_for_cancel(&mut shutdown_watch) => {
                    let _ = runtime_clone.audit.record(
                        ENCERRAR_SESSAO_AGENTE_ID,
                        RiskLevel::High,
                        AuditDecision::Cancelled,
                        AuditResult::Cancelled,
                        &format!("encerramento de sessão ({agente_mcp}): cancelado"),
                    );
                    delegacao_clone.atualizar_silencioso(
                        &proposta_id_task,
                        EstadoProposta::Cancelada,
                        "cancelada",
                        Some(&sessao_id_task),
                    );
                    delegacao_clone.emitir_status(build_status(DelegacaoStatus::Cancelled, None));
                    return;
                }
                _ = super::wait_for_cancel(&mut run_cancel_rx) => {
                    if delegacao_clone.esta_pausado() {
                        let _ = runtime_clone.audit.record(
                            ENCERRAR_SESSAO_AGENTE_ID,
                            RiskLevel::High,
                            AuditDecision::BlockedPaused,
                            AuditResult::Blocked,
                            &format!("encerramento de sessão ({agente_mcp}): bloqueado pela pausa"),
                        );
                        delegacao_clone.atualizar_silencioso(
                            &proposta_id_task,
                            EstadoProposta::BloqueadaPausa,
                            "bloqueada pela pausa",
                            Some(&sessao_id_task),
                        );
                        delegacao_clone.emitir_status(build_status(DelegacaoStatus::Paused, None));
                    } else {
                        let _ = runtime_clone.audit.record(
                            ENCERRAR_SESSAO_AGENTE_ID,
                            RiskLevel::High,
                            AuditDecision::Cancelled,
                            AuditResult::Cancelled,
                            &format!("encerramento de sessão ({agente_mcp}): cancelado"),
                        );
                        delegacao_clone.atualizar_silencioso(
                            &proposta_id_task,
                            EstadoProposta::Cancelada,
                            "cancelada",
                            Some(&sessao_id_task),
                        );
                        delegacao_clone.emitir_status(build_status(DelegacaoStatus::Cancelled, None));
                    }
                    return;
                }
                r = requester_arc.request_with_id(request_id_task.clone(), prompt) => r,
            };

            if *shutdown_watch.borrow() {
                delegacao_clone.atualizar_silencioso(
                    &proposta_id_task,
                    EstadoProposta::Cancelada,
                    "cancelada",
                    Some(&sessao_id_task),
                );
                delegacao_clone.emitir_status(build_status(DelegacaoStatus::Cancelled, None));
                return;
            }
            if delegacao_clone.esta_pausado() {
                let _ = runtime_clone.audit.record(
                    ENCERRAR_SESSAO_AGENTE_ID,
                    RiskLevel::High,
                    AuditDecision::BlockedPaused,
                    AuditResult::Blocked,
                    &format!("encerramento de sessão ({agente_mcp}): bloqueado pela pausa"),
                );
                delegacao_clone.atualizar_silencioso(
                    &proposta_id_task,
                    EstadoProposta::BloqueadaPausa,
                    "bloqueada pela pausa",
                    Some(&sessao_id_task),
                );
                delegacao_clone.emitir_status(build_status(DelegacaoStatus::Paused, None));
                return;
            }
            if *run_cancel_rx.borrow() {
                delegacao_clone.atualizar_silencioso(
                    &proposta_id_task,
                    EstadoProposta::Cancelada,
                    "cancelada",
                    Some(&sessao_id_task),
                );
                delegacao_clone.emitir_status(build_status(DelegacaoStatus::Cancelled, None));
                return;
            }

            match reply {
                UserApprovalReply::AllowOnce | UserApprovalReply::AllowAlways => {
                    drop(_guard);
                    drop(_run_guard);
                    let delegacao_exec = delegacao_clone.clone();
                    let sid_exec = sessao_id_task.clone();
                    let res = tokio::task::spawn_blocking(move || {
                        let out = delegacao_exec.sessoes.encerrar(&sid_exec, true);
                        if let Ok((_, true, Some(ref qid), fim_certo)) = out {
                            let _ = delegacao_exec.encerrar_quadro(qid, fim_certo);
                        }
                        out
                    })
                    .await;

                    match res {
                        Ok(Ok((snap, _, _, _))) => {
                            let _ = runtime_clone.audit.record(
                                ENCERRAR_SESSAO_AGENTE_ID,
                                RiskLevel::High,
                                AuditDecision::AllowedOnce,
                                AuditResult::Success,
                                &format!("sessão encerrada ({})", snap.agente),
                            );
                            delegacao_clone.atualizar_silencioso(
                                &proposta_id_task,
                                EstadoProposta::AprovadaAberta,
                                "sessão encerrada",
                                Some(&sessao_id_task),
                            );
                            delegacao_clone.emitir_nota(&format!(
                                "Sessão {} ({rotulo}) encerrada.",
                                snap.sessao_id
                            ));
                            delegacao_clone
                                .emitir_status(build_status(DelegacaoStatus::Started, None));
                        }
                        Ok(Err(e)) => {
                            let err_red = crate::sessao_agente::redigir_texto(&e, 500);
                            let _ = runtime_clone.audit.record(
                                ENCERRAR_SESSAO_AGENTE_ID,
                                RiskLevel::High,
                                AuditDecision::AllowedOnce,
                                AuditResult::Failed,
                                &format!("falha ao encerrar sessão ({agente_mcp})"),
                            );
                            delegacao_clone.atualizar_silencioso(
                                &proposta_id_task,
                                EstadoProposta::AprovadaFalhou,
                                "falha ao encerrar sessão",
                                Some(&sessao_id_task),
                            );
                            delegacao_clone.emitir_status(build_status(
                                DelegacaoStatus::Failed,
                                Some(err_red),
                            ));
                        }
                        Err(join_err) => {
                            let msg = format!("falha interna ao encerrar sessão: {join_err}");
                            delegacao_clone.atualizar_silencioso(
                                &proposta_id_task,
                                EstadoProposta::AprovadaFalhou,
                                "falha ao encerrar sessão",
                                Some(&sessao_id_task),
                            );
                            delegacao_clone
                                .emitir_status(build_status(DelegacaoStatus::Failed, Some(msg)));
                        }
                    }
                }
                UserApprovalReply::Timeout => {
                    let _ = runtime_clone.audit.record(
                        ENCERRAR_SESSAO_AGENTE_ID,
                        RiskLevel::High,
                        AuditDecision::TimedOut,
                        AuditResult::Blocked,
                        &format!("encerramento de sessão ({agente_mcp}): expirou sem clique"),
                    );
                    delegacao_clone.atualizar_silencioso(
                        &proposta_id_task,
                        EstadoProposta::Expirada,
                        "expirou sem clique",
                        Some(&sessao_id_task),
                    );
                    delegacao_clone.emitir_nota(&format!(
                        "Encerramento da sessão {sessao_id_task} ({rotulo}): expirou sem clique."
                    ));
                    delegacao_clone.emitir_status(build_status(DelegacaoStatus::TimedOut, None));
                }
                UserApprovalReply::Deny
                | UserApprovalReply::Declined
                | UserApprovalReply::NoResponse => {
                    let _ = runtime_clone.audit.record(
                        ENCERRAR_SESSAO_AGENTE_ID,
                        RiskLevel::High,
                        AuditDecision::Denied,
                        AuditResult::Blocked,
                        &format!("encerramento de sessão ({agente_mcp}): negado ou sem clique"),
                    );
                    delegacao_clone.atualizar_silencioso(
                        &proposta_id_task,
                        EstadoProposta::Negada,
                        "negada ou sem clique",
                        Some(&sessao_id_task),
                    );
                    delegacao_clone.emitir_nota(&format!(
                        "Encerramento da sessão {sessao_id_task} ({rotulo}): negado ou sem clique."
                    ));
                    delegacao_clone.emitir_status(build_status(DelegacaoStatus::Denied, None));
                }
            }
        });

        let payload = json!({
            "proposta_id": proposta_id,
            "sessao_id": sessao_id,
            "status": "aguardando_aprovacao",
            "agente": snap_inicial.agente,
            "mensagem": "Pedido de encerramento enviado para aprovação do dono."
        });
        return rpc_ok(
            id,
            json!({
                "content": [{ "type": "text", "text": payload.to_string() }],
                "isError": false,
            }),
        );
    }

    // Cancela eventual pedido de instrução ainda aguardando clique para esta sessão antes de encerrar.
    let app = match requester_source {
        McpRequesterSource::App(app_handle) => Some(app_handle),
        McpRequesterSource::Custom(_) => None,
        #[cfg(test)]
        McpRequesterSource::Factory(_) => None,
    };
    if let Some(pending_run_id) = delegacao.run_id_aprovacao_pendente(&sessao_id) {
        let _ = runtime.cancel_side_run(pending_run_id, app);
    }

    // Sessão parada encerra direto em spawn_blocking, com nota e novo proposta_id no evento.
    let delegacao_exec = delegacao.clone();
    let sid_exec = sessao_id.clone();
    let exec_res = tokio::task::spawn_blocking(move || {
        let out = delegacao_exec.sessoes.encerrar(&sid_exec, false);
        if let Ok((_, true, Some(ref qid), fim_certo)) = out {
            let _ = delegacao_exec.encerrar_quadro(qid, fim_certo);
        }
        out
    })
    .await;

    let (snap, transicionou, _, _) = match exec_res {
        Ok(Ok(res)) => res,
        Ok(Err(e)) => return err_reply(e),
        Err(join_err) => return err_reply(format!("falha interna ao encerrar sessão: {join_err}")),
    };

    if transicionou {
        let _ = runtime.audit.record(
            ENCERRAR_SESSAO_AGENTE_ID,
            RiskLevel::Low,
            AuditDecision::AutoLow,
            AuditResult::Success,
            &format!("sessão encerrada ({})", snap.agente),
        );
        delegacao.emitir_nota(&format!("Sessão {} ({rotulo}) encerrada.", snap.sessao_id));
        delegacao.emitir_status(DelegacaoStatusEvent {
            proposta_id: delegacao.novo_proposta_id(),
            request_id: String::new(),
            agente: snap.agente.clone(),
            rotulo: rotulo.to_string(),
            pasta,
            tarefa: String::new(),
            status: DelegacaoStatus::Started,
            error: None,
            sessao_id: Some(snap.sessao_id.clone()),
            acao: Some(DelegacaoAcao::Encerrar),
            permissoes: None,
        });
    }

    let payload = json!({
        "sessao_id": snap.sessao_id,
        "agente": snap.agente,
        "estado": "encerrada",
        "ja_estava_encerrada": !transicionou,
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
            let payload = json!({
                "status": "nenhuma_proposta",
                "mensagem": "Nenhuma proposta registrada nesta execução do Lumen (as sessões ficam apenas em memória e não permanecem abertas após reiniciar)."
            });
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

fn mc_json_ok(id: Value, value: &impl Serialize) -> Value {
    let text = serde_json::to_string(value).unwrap_or_else(|_| "{}".to_string());
    rpc_ok(
        id,
        json!({
            "content": [{ "type": "text", "text": text }],
            "isError": false,
        }),
    )
}

fn mc_json_err(id: Value, err: &crate::mc_quadro::ErroMcp) -> Value {
    let text = serde_json::to_string(err).unwrap_or_else(|_| "{}".to_string());
    rpc_ok(
        id,
        json!({
            "content": [{ "type": "text", "text": text }],
            "isError": true,
        }),
    )
}

fn handle_mc_listar_tarefas(id: Value, arguments: Value, mc_state: &McMcpState) -> Value {
    let parsed: McListarTarefasArgs = match serde_json::from_value(arguments) {
        Ok(a) => a,
        Err(_) => {
            return mc_json_err(
                id,
                &crate::mc_quadro::ErroMcp::novo(
                    "argumentos_invalidos",
                    "Argumentos inválidos para mc_listar_tarefas.",
                ),
            );
        }
    };
    let limite = parsed.limite.unwrap_or(20);
    match mc_state.store_mc().listar_tarefas_mcp(
        parsed.repo.as_deref(),
        parsed.estado,
        limite,
        mc_state.esta_pausado(),
        mc_state.agora(),
    ) {
        Ok(tarefas) => mc_json_ok(id, &json!({ "tarefas": tarefas })),
        Err(err) => mc_json_err(id, &err),
    }
}

fn handle_mc_ler_tarefa(id: Value, arguments: Value, mc_state: &McMcpState) -> Value {
    let parsed: McLerTarefaArgs = match serde_json::from_value(arguments) {
        Ok(a) => a,
        Err(_) => {
            return mc_json_err(
                id,
                &crate::mc_quadro::ErroMcp::novo(
                    "argumentos_invalidos",
                    "Argumentos inválidos para mc_ler_tarefa.",
                ),
            );
        }
    };
    match mc_state.store_mc().ler_tarefa_mcp(
        parsed.task_id.trim(),
        mc_state.esta_pausado(),
        mc_state.agora(),
    ) {
        Ok(detalhe) => mc_json_ok(id, &detalhe),
        Err(err) => mc_json_err(id, &err),
    }
}

fn handle_mc_reservar_tarefa(
    id: Value,
    arguments: Value,
    mc_state: &McMcpState,
    sessao: &SessaoMcp,
) -> Value {
    let parsed: McReservarTarefaArgs = match serde_json::from_value(arguments) {
        Ok(a) => a,
        Err(_) => {
            return mc_json_err(
                id,
                &crate::mc_quadro::ErroMcp::novo(
                    "argumentos_invalidos",
                    "Argumentos inválidos para mc_reservar_tarefa.",
                ),
            );
        }
    };
    let lease_ms = match parsed.lease_segundos {
        Some(seg) => seg.saturating_mul(1000),
        None => crate::mc_quadro::LEASE_MCP_PADRAO_MS,
    };
    let task_id = parsed.task_id.trim();
    let delegacao_bloqueante = mc_state.tem_delegacao_ativa(task_id);
    match mc_state.store_mc().reservar_mcp(
        task_id,
        &sessao.id,
        parsed.expected_version,
        lease_ms,
        delegacao_bloqueante,
        |titular| mc_state.conexao_ativa(titular),
        mc_state.esta_pausado(),
        mc_state.agora(),
    ) {
        Ok((reserva, version)) => mc_json_ok(
            id,
            &json!({
                "task_id": task_id,
                "version": version,
                "reserva": reserva,
            }),
        ),
        Err(err) => mc_json_err(id, &err),
    }
}

fn handle_mc_renovar_reserva(
    id: Value,
    arguments: Value,
    mc_state: &McMcpState,
    sessao: &SessaoMcp,
) -> Value {
    let parsed: McRenovarReservaArgs = match serde_json::from_value(arguments) {
        Ok(a) => a,
        Err(_) => {
            return mc_json_err(
                id,
                &crate::mc_quadro::ErroMcp::novo(
                    "argumentos_invalidos",
                    "Argumentos inválidos para mc_renovar_reserva.",
                ),
            );
        }
    };
    let lease_ms = match parsed.lease_segundos {
        Some(seg) => seg.saturating_mul(1000),
        None => crate::mc_quadro::LEASE_MCP_PADRAO_MS,
    };
    let task_id = parsed.task_id.trim();
    match mc_state.store_mc().renovar_mcp(
        task_id,
        &sessao.id,
        parsed.geracao,
        parsed.expected_version,
        lease_ms,
        mc_state.esta_pausado(),
        mc_state.agora(),
    ) {
        Ok((reserva, version)) => mc_json_ok(
            id,
            &json!({
                "task_id": task_id,
                "version": version,
                "reserva": reserva,
            }),
        ),
        Err(err) => mc_json_err(id, &err),
    }
}

fn handle_mc_relatar_tarefa(
    id: Value,
    arguments: Value,
    mc_state: &McMcpState,
    sessao: &SessaoMcp,
) -> Value {
    let parsed: McRelatarTarefaArgs = match serde_json::from_value(arguments) {
        Ok(a) => a,
        Err(_) => {
            return mc_json_err(
                id,
                &crate::mc_quadro::ErroMcp::novo(
                    "argumentos_invalidos",
                    "Argumentos inválidos para mc_relatar_tarefa.",
                ),
            );
        }
    };
    let task_id = parsed.task_id.trim();
    let res = match parsed.acao.as_str() {
        "progresso" => {
            let Some(resumo) = parsed.resumo.as_deref() else {
                return mc_json_err(
                    id,
                    &crate::mc_quadro::ErroMcp::novo(
                        "argumentos_invalidos",
                        "Informe o resumo para ação progresso.",
                    ),
                );
            };
            mc_state.store_mc().relatar_progresso_mcp(
                task_id,
                &sessao.id,
                parsed.geracao,
                parsed.expected_version,
                resumo,
                mc_state.esta_pausado(),
                mc_state.agora(),
            )
        }
        "devolver" => mc_state.store_mc().devolver_ou_falhar_mcp(
            task_id,
            &sessao.id,
            parsed.geracao,
            parsed.expected_version,
            None,
            false,
            mc_state.esta_pausado(),
            mc_state.agora(),
        ),
        "falha" => mc_state.store_mc().devolver_ou_falhar_mcp(
            task_id,
            &sessao.id,
            parsed.geracao,
            parsed.expected_version,
            parsed.motivo_codigo.as_deref(),
            true,
            mc_state.esta_pausado(),
            mc_state.agora(),
        ),
        _ => Err(crate::mc_quadro::ErroMcp::novo(
            "argumentos_invalidos",
            "Ação inválida para mc_relatar_tarefa.",
        )),
    };
    match res {
        Ok(resumo) => mc_json_ok(id, &resumo),
        Err(err) => mc_json_err(id, &err),
    }
}

#[allow(clippy::too_many_arguments)]
async fn dispatch_rpc_request(
    id: Value,
    method: &str,
    params: Option<&Value>,
    runtime: &MochiRuntime,
    requester_source: &McpRequesterSource,
    delegacao: &DelegacaoExternaState,
    mc_state: &McMcpState,
    sessao: &SessaoMcp,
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
            if sessao.scope == McpClientScope::DelegacaoOnly {
                return rpc_ok(
                    id,
                    json!({
                        "tools": [
                            propor_delegacao_descriptor(),
                            status_delegacao_descriptor(),
                            propor_instrucao_sessao_descriptor(),
                            encerrar_sessao_agente_descriptor(),
                        ]
                    }),
                );
            }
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
            tools.push(propor_instrucao_sessao_descriptor());
            tools.push(encerrar_sessao_agente_descriptor());
            tools.push(mc_listar_tarefas_descriptor());
            tools.push(mc_ler_tarefa_descriptor());
            tools.push(mc_reservar_tarefa_descriptor());
            tools.push(mc_renovar_reserva_descriptor());
            tools.push(mc_relatar_tarefa_descriptor());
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

            if !sessao.scope.allows_tool(name) {
                return rpc_error(
                    id,
                    ERR_FORBIDDEN_TOOL,
                    format!("Ferramenta não autorizada para o escopo deste cliente MCP: {name}"),
                );
            }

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
            if name == PROPOR_INSTRUCAO_SESSAO_ID {
                return handle_propor_instrucao_sessao(
                    id,
                    arguments,
                    runtime,
                    requester_source,
                    delegacao,
                    shutdown_rx,
                )
                .await;
            }
            if name == ENCERRAR_SESSAO_AGENTE_ID {
                return handle_encerrar_sessao_agente(
                    id,
                    arguments,
                    runtime,
                    requester_source,
                    delegacao,
                    shutdown_rx,
                )
                .await;
            }
            if name == MC_LISTAR_TAREFAS_ID {
                return handle_mc_listar_tarefas(id, arguments, mc_state);
            }
            if name == MC_LER_TAREFA_ID {
                return handle_mc_ler_tarefa(id, arguments, mc_state);
            }
            if name == MC_RESERVAR_TAREFA_ID {
                return handle_mc_reservar_tarefa(id, arguments, mc_state, sessao);
            }
            if name == MC_RENOVAR_RESERVA_ID {
                return handle_mc_renovar_reserva(id, arguments, mc_state, sessao);
            }
            if name == MC_RELATAR_TAREFA_ID {
                return handle_mc_relatar_tarefa(id, arguments, mc_state, sessao);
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
                    "propor_instrucao_sessao",
                    "encerrar_sessao_agente",
                    "mc_listar_tarefas",
                    "mc_ler_tarefa",
                    "mc_reservar_tarefa",
                    "mc_renovar_reserva",
                    "mc_relatar_tarefa",
                ]
            } else {
                vec![
                    "ping",
                    "propor_delegacao",
                    "status_delegacao",
                    "propor_instrucao_sessao",
                    "encerrar_sessao_agente",
                    "mc_listar_tarefas",
                    "mc_ler_tarefa",
                    "mc_reservar_tarefa",
                    "mc_renovar_reserva",
                    "mc_relatar_tarefa",
                ]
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
        let quadros = Arc::new(std::sync::Mutex::new(Vec::<(String, String, String)>::new()));
        let quadros_clone = Arc::clone(&quadros);
        let mut delegacao = DelegacaoExternaState::production(None);
        delegacao.sessoes = crate::sessao_agente::GerenciadorSessoes::default();
        delegacao.projetos_override = Some(vec![pasta.clone()]);
        delegacao.abrir_quadro_cb = Arc::new(move |agente, projeto, p| {
            quadros_clone.lock().unwrap().push((
                agente.to_string(),
                projeto.to_string(),
                p.to_string(),
            ));
            "sessao-exata-1".to_string()
        });
        delegacao.turn_runner = Arc::new(move |turno, instrucao| {
            chamadas_clone.lock().unwrap().push((
                turno.pasta.clone(),
                instrucao.to_string(),
                turno.agente.as_str().to_string(),
            ));
            crate::sessao_agente::ResultadoTurno {
                ok: true,
                cancelado: false,
                conversa_perdida: false,
                resumo: "Primeiro turno concluído".to_string(),
                cli_session_id: Some("conv-agy-1".to_string()),
            }
        });

        let handle = McpServerHandle::start_with_source(
            runtime.clone(),
            McpRequesterSource::Custom(requester),
            endpoint_path.clone(),
            delegacao.clone(),
            McMcpState::production(),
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
        assert!(prompt
            .summary
            .contains("Lê e edita arquivos nesta pasta. Não roda comandos."));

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

        // Após o clique, cria o cartão exato e roda o 1º turno pelo executor.
        reply_tx.send(UserApprovalReply::AllowOnce).unwrap();
        tokio::time::timeout(Duration::from_secs(2), async {
            loop {
                if let Ok(Some(reg)) = delegacao.consultar(Some(&proposta_id)) {
                    if reg.sessao_estado
                        == Some(crate::sessao_agente::EstadoSessao::AguardandoInstrucao)
                    {
                        break;
                    }
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();

        let vistas = chamadas.lock().unwrap().clone();
        assert_eq!(
            vistas,
            vec![(pasta.clone(), tarefa.to_string(), "agy".to_string())]
        );
        assert_eq!(
            quadros.lock().unwrap().as_slice(),
            &[(
                "antigravity".to_string(),
                "meu-projeto".to_string(),
                pasta.clone()
            )]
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
            let mut delegacao = DelegacaoExternaState::production(None);
            delegacao.sessoes = crate::sessao_agente::GerenciadorSessoes::default();
            delegacao.projetos_override = Some(vec![pasta.clone()]);
            delegacao.turn_runner = Arc::new(move |_, _| {
                execs_clone.fetch_add(1, Ordering::SeqCst);
                crate::sessao_agente::ResultadoTurno {
                    ok: true,
                    cancelado: false,
                    conversa_perdida: false,
                    resumo: "ok".into(),
                    cli_session_id: Some("sid-1".into()),
                }
            });

            let handle = McpServerHandle::start_with_source(
                runtime.clone(),
                McpRequesterSource::Custom(Arc::new(FixedRequester(reply))),
                endpoint_path.clone(),
                delegacao.clone(),
                McMcpState::production(),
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
        let mut delegacao = DelegacaoExternaState::production(None);
        delegacao.sessoes = crate::sessao_agente::GerenciadorSessoes::default();
        delegacao.projetos_override = Some(vec![pasta.clone()]);
        delegacao.abrir_quadro_cb = Arc::new(|_, _, _| "sessao-perm-1".to_string());
        delegacao.turn_runner = Arc::new(move |_, _| {
            execs_clone.fetch_add(1, Ordering::SeqCst);
            crate::sessao_agente::ResultadoTurno {
                ok: true,
                cancelado: false,
                conversa_perdida: false,
                resumo: "ok".into(),
                cli_session_id: Some("thr-perm-1".into()),
            }
        });

        let handle = McpServerHandle::start_with_source(
            runtime.clone(),
            McpRequesterSource::Custom(Arc::new(AlwaysReplyRequester {
                pedidos: Arc::clone(&pedidos),
            })),
            endpoint_path.clone(),
            delegacao.clone(),
            McMcpState::production(),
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
            loop {
                if let Ok(Some(reg)) = delegacao.consultar(None) {
                    if reg.sessao_estado
                        == Some(crate::sessao_agente::EstadoSessao::AguardandoInstrucao)
                    {
                        break;
                    }
                }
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
        let mut delegacao = DelegacaoExternaState::production(None);
        delegacao.sessoes = crate::sessao_agente::GerenciadorSessoes::default();
        delegacao.projetos_override = Some(vec![pasta.clone()]);
        delegacao.turn_runner = Arc::new(move |_, _| {
            execs_clone.fetch_add(1, Ordering::SeqCst);
            crate::sessao_agente::ResultadoTurno {
                ok: true,
                cancelado: false,
                conversa_perdida: false,
                resumo: "ok".into(),
                cli_session_id: Some("sid-inv".into()),
            }
        });

        let handle = McpServerHandle::start_with_source(
            runtime,
            McpRequesterSource::Custom(Arc::new(FailIfCalledRequester(Arc::clone(&pedidos)))),
            endpoint_path.clone(),
            delegacao,
            McMcpState::production(),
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
            McMcpState::production(),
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
            let mut d = DelegacaoExternaState::production(None);
            d.sessoes = crate::sessao_agente::GerenciadorSessoes::default();
            d.on_desfecho = Some(Arc::new(move |r: &RegistroProposta| {
                desfechos_c.lock().unwrap().push(r.estado);
            }));
            d.projetos_override = Some(vec![pasta.clone()]);
            d.abrir_quadro_cb = Arc::new(|_, _, _| "sessao-status-1".to_string());
            d.turn_runner = Arc::new(move |_, _| {
                execs_c.fetch_add(1, Ordering::SeqCst);
                if launch_ok {
                    crate::sessao_agente::ResultadoTurno {
                        ok: true,
                        cancelado: false,
                        conversa_perdida: false,
                        resumo: "Concluído".into(),
                        cli_session_id: Some("thr-status-1".into()),
                    }
                } else {
                    crate::sessao_agente::ResultadoTurno {
                        ok: false,
                        cancelado: false,
                        conversa_perdida: false,
                        resumo: "falha com token=sk-ant-segredo1234567890 em C:\\Users\\alice\\segredo-sistema.txt".into(),
                        cli_session_id: None,
                    }
                }
            });
            let h = McpServerHandle::start_with_source(
                rt,
                McpRequesterSource::Custom(Arc::new(FixedReplyRequester(reply))),
                ep.clone(),
                d.clone(),
                McMcpState::production(),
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
                while desfechos.lock().unwrap().is_empty() {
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
            assert!(!st_text.contains("sk-ant-segredo1234567890"));
            assert!(!st_text.contains("alice"));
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
        let mut d = DelegacaoExternaState::production(None);
        d.sessoes = crate::sessao_agente::GerenciadorSessoes::default();
        d.projetos_override = Some(vec![pasta.clone()]);
        d.turn_runner = Arc::new(move |_, _| {
            execs_c.fetch_add(1, Ordering::SeqCst);
            crate::sessao_agente::ResultadoTurno {
                ok: true,
                cancelado: false,
                conversa_perdida: false,
                resumo: "ok".into(),
                cli_session_id: Some("sid-c1".into()),
            }
        });
        let h = McpServerHandle::start_with_source(
            rt,
            McpRequesterSource::Custom(Arc::new(BlockingRequester {
                started_tx: Arc::new(AsyncMutex::new(Some(started_tx))),
                release_rx: Arc::new(AsyncMutex::new(Some(release_rx))),
            })),
            ep.clone(),
            d.clone(),
            McMcpState::production(),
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
        let mut d2 = DelegacaoExternaState::production(None);
        d2.sessoes = crate::sessao_agente::GerenciadorSessoes::default();
        d2.projetos_override = Some(vec![pasta.clone()]);
        d2.pausado_override = Some(Arc::clone(&pausado_flag));
        d2.turn_runner = Arc::new(move |_, _| {
            execs2_c.fetch_add(1, Ordering::SeqCst);
            crate::sessao_agente::ResultadoTurno {
                ok: true,
                cancelado: false,
                conversa_perdida: false,
                resumo: "ok".into(),
                cli_session_id: Some("sid-c2".into()),
            }
        });
        let h2 = McpServerHandle::start_with_source(
            rt2,
            McpRequesterSource::Custom(Arc::new(BlockingRequester {
                started_tx: Arc::new(AsyncMutex::new(Some(started_tx2))),
                release_rx: Arc::new(AsyncMutex::new(Some(release_rx2))),
            })),
            ep2.clone(),
            d2.clone(),
            McMcpState::production(),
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

    async fn start_mc_test_server(
        dir: &Path,
        store_mc: Arc<crate::mc_quadro::StoreMc>,
        store_delegar: Arc<crate::mc_delegar::StoreDelegar>,
        pausado: Arc<AtomicBool>,
        agora: Arc<std::sync::atomic::AtomicI64>,
    ) -> (McpServerHandle, McpEndpoint, McMcpState) {
        let endpoint_path = dir.join(MCP_ENDPOINT_FILE_NAME);
        let runtime = test_runtime(dir, ToolRegistry::with_default_tools());
        let mc_state = McMcpState {
            conexoes_ativas: Arc::new(Mutex::new(HashSet::new())),
            store_mc_override: Some(store_mc),
            store_delegar_override: Some(store_delegar),
            pausado_override: Some(pausado),
            agora_override: Some(agora),
        };
        let handle = McpServerHandle::start_with_source(
            runtime,
            McpRequesterSource::Custom(Arc::new(DefaultDenyRequester)),
            endpoint_path.clone(),
            DelegacaoExternaState::production(None),
            mc_state.clone(),
        )
        .await
        .unwrap();
        let endpoint: McpEndpoint =
            serde_json::from_slice(&std::fs::read(&endpoint_path).unwrap()).unwrap();
        (handle, endpoint, mc_state)
    }

    fn tarefa_mc_teste(id: &str, repo: &str) -> crate::mc_quadro::TarefaTecnica {
        crate::mc_quadro::TarefaTecnica {
            task_id: id.into(),
            project_repo: repo.into(),
            tipo: crate::mc_quadro::TipoTarefa::Feature,
            estado: crate::mc_quadro::EstadoTarefa::Pronto,
            human_only: false,
            objective: "Implementar algo sintético".into(),
            scope_in: vec!["src/a.rs".into()],
            scope_out: vec!["segredos".into()],
            criterios_aceite: vec![crate::mc_quadro::CriterioAceite {
                id: "c1".into(),
                texto: "Compila".into(),
                exigido: true,
            }],
            version: 1,
            created_at: 100,
            updated_at: 100,
            ..crate::mc_quadro::TarefaTecnica::default()
        }
    }

    async fn call_mc(
        reader: &mut BufReader<tokio::net::tcp::OwnedReadHalf>,
        writer: &mut tokio::net::tcp::OwnedWriteHalf,
        id: i64,
        name: &str,
        arguments: Value,
    ) -> (bool, Value) {
        let resp = rpc_roundtrip(
            reader,
            writer,
            json!({
                "jsonrpc": "2.0",
                "id": id,
                "method": "tools/call",
                "params": { "name": name, "arguments": arguments }
            }),
        )
        .await;
        let is_err = resp["result"]["isError"].as_bool().unwrap();
        let text = resp["result"]["content"][0]["text"].as_str().unwrap();
        (is_err, serde_json::from_str(text).unwrap())
    }

    #[tokio::test]
    async fn mcp_dois_clientes_concorrendo_apenas_um_vence() {
        let dir = TestDir::new("mc07-corrida");
        let mc = Arc::new(crate::mc_quadro::StoreMc::abrir(dir.path.join("mc")));
        let del = Arc::new(crate::mc_delegar::StoreDelegar::abrir(
            dir.path.join("del"),
            dir.path.join("wt"),
        ));
        mc.salvar_projeto(
            crate::mc_quadro::ProjetoRegra {
                repo: "dono/piloto".into(),
                mcp_habilitado: true,
                ..Default::default()
            },
            100,
        )
        .unwrap();
        mc.salvar_tarefa(tarefa_mc_teste("t-1", "dono/piloto"), None, 100)
            .unwrap();
        let (handle, ep, _) = start_mc_test_server(
            &dir.path,
            mc,
            del,
            Arc::new(AtomicBool::new(false)),
            Arc::new(std::sync::atomic::AtomicI64::new(1_000)),
        )
        .await;

        let (mut r1, mut w1) = connect_and_auth(ep.port, &ep.token).await;
        let (mut r2, mut w2) = connect_and_auth(ep.port, &ep.token).await;
        let t1 = tokio::spawn(async move {
            call_mc(
                &mut r1,
                &mut w1,
                1,
                MC_RESERVAR_TAREFA_ID,
                json!({ "task_id": "t-1", "expected_version": 1 }),
            )
            .await
        });
        let t2 = tokio::spawn(async move {
            call_mc(
                &mut r2,
                &mut w2,
                2,
                MC_RESERVAR_TAREFA_ID,
                json!({ "task_id": "t-1", "expected_version": 1 }),
            )
            .await
        });
        let (e1, v1) = t1.await.unwrap();
        let (e2, v2) = t2.await.unwrap();
        assert_ne!(e1, e2, "apenas um cliente deve vencer");
        let (ok, err) = if !e1 { (v1, v2) } else { (v2, v1) };
        assert_eq!(ok["reserva"]["geracao"], 1);
        assert!(
            matches!(
                err["codigo"].as_str(),
                Some("version_mismatch" | "ja_reservada")
            ),
            "erro inesperado: {err}"
        );
        handle.shutdown();
    }

    #[tokio::test]
    async fn mcp_expiracao_permite_novo_titular_e_recusa_escritor_antigo() {
        let dir = TestDir::new("mc07-expiracao");
        let mc = Arc::new(crate::mc_quadro::StoreMc::abrir(dir.path.join("mc")));
        let del = Arc::new(crate::mc_delegar::StoreDelegar::abrir(
            dir.path.join("del"),
            dir.path.join("wt"),
        ));
        mc.salvar_projeto(
            crate::mc_quadro::ProjetoRegra {
                repo: "dono/piloto".into(),
                mcp_habilitado: true,
                ..Default::default()
            },
            100,
        )
        .unwrap();
        mc.salvar_tarefa(tarefa_mc_teste("t-exp", "dono/piloto"), None, 100)
            .unwrap();
        let agora = Arc::new(std::sync::atomic::AtomicI64::new(10_000));
        let (handle, ep, _) = start_mc_test_server(
            &dir.path,
            mc.clone(),
            del,
            Arc::new(AtomicBool::new(false)),
            agora.clone(),
        )
        .await;

        let (mut r1, mut w1) = connect_and_auth(ep.port, &ep.token).await;
        let (e1, v1) = call_mc(
            &mut r1,
            &mut w1,
            1,
            MC_RESERVAR_TAREFA_ID,
            json!({ "task_id": "t-exp", "expected_version": 1, "lease_segundos": 60 }),
        )
        .await;
        assert!(!e1);
        assert_eq!(v1["reserva"]["geracao"], 1);
        let ver1 = v1["version"].as_u64().unwrap();

        // Avança o relógio além do lease enquanto conexão 1 ainda está viva: deve bloquear com titular_conectado.
        agora.store(100_000, Ordering::Relaxed);
        let (mut r2, mut w2) = connect_and_auth(ep.port, &ep.token).await;
        let (e_vivo, v_vivo) = call_mc(
            &mut r2,
            &mut w2,
            2,
            MC_RESERVAR_TAREFA_ID,
            json!({ "task_id": "t-exp", "expected_version": ver1 }),
        )
        .await;
        assert!(e_vivo);
        assert_eq!(v_vivo["codigo"], "titular_conectado");

        // Fecha conexão 1; agora conexão 2 assume com geração 2.
        drop(r1);
        drop(w1);
        tokio::time::sleep(Duration::from_millis(50)).await;

        let (e2, v2) = call_mc(
            &mut r2,
            &mut w2,
            3,
            MC_RESERVAR_TAREFA_ID,
            json!({ "task_id": "t-exp", "expected_version": ver1 }),
        )
        .await;
        assert!(!e2);
        assert_eq!(v2["reserva"]["geracao"], 2);
        let ver2 = v2["version"].as_u64().unwrap();

        // Escritor antigo com geração 1 falha com geracao_invalida.
        let (e_old, v_old) = call_mc(
            &mut r2,
            &mut w2,
            4,
            MC_RENOVAR_RESERVA_ID,
            json!({ "task_id": "t-exp", "geracao": 1, "expected_version": ver2 }),
        )
        .await;
        assert!(e_old);
        assert_eq!(v_old["codigo"], "geracao_invalida");
        handle.shutdown();
    }

    #[tokio::test]
    async fn mcp_reserva_manual_do_dono_nao_expira() {
        let dir = TestDir::new("mc07-manual");
        let mc = Arc::new(crate::mc_quadro::StoreMc::abrir(dir.path.join("mc")));
        let del = Arc::new(crate::mc_delegar::StoreDelegar::abrir(
            dir.path.join("del"),
            dir.path.join("wt"),
        ));
        mc.salvar_projeto(
            crate::mc_quadro::ProjetoRegra {
                repo: "dono/piloto".into(),
                mcp_habilitado: true,
                ..Default::default()
            },
            100,
        )
        .unwrap();
        mc.salvar_tarefa(tarefa_mc_teste("t-man", "dono/piloto"), None, 100)
            .unwrap();
        let t_res = mc
            .reservar("t-man", "hub-dono", "manual", 1, false, 100)
            .unwrap();
        let agora = Arc::new(std::sync::atomic::AtomicI64::new(999_999_999));
        let (handle, ep, _) =
            start_mc_test_server(&dir.path, mc, del, Arc::new(AtomicBool::new(false)), agora).await;
        let (mut r, mut w) = connect_and_auth(ep.port, &ep.token).await;
        let (is_err, body) = call_mc(
            &mut r,
            &mut w,
            1,
            MC_RESERVAR_TAREFA_ID,
            json!({ "task_id": "t-man", "expected_version": t_res.version }),
        )
        .await;
        assert!(is_err);
        assert_eq!(body["codigo"], "ja_reservada");
        handle.shutdown();
    }

    #[tokio::test]
    async fn mcp_reinicio_recarrega_estado_e_mantem_bloqueio_incerto() {
        let dir = TestDir::new("mc07-reinicio");
        let mc_dir = dir.path.join("mc");
        let del_dir = dir.path.join("del");
        std::fs::create_dir_all(&del_dir).unwrap();
        let mc = Arc::new(crate::mc_quadro::StoreMc::abrir(mc_dir.clone()));
        mc.salvar_projeto(
            crate::mc_quadro::ProjetoRegra {
                repo: "dono/piloto".into(),
                mcp_habilitado: true,
                ..Default::default()
            },
            100,
        )
        .unwrap();
        let mut t = tarefa_mc_teste("t-inc", "dono/piloto");
        t.reserva = Some(crate::mc_quadro::Reserva {
            titular_id: "mcp-deadbeef00001111".into(),
            origem: "mcp".into(),
            reservado_em: 100,
            version_reserva: 2,
            expira_em: Some(200),
            geracao: 1,
        });
        mc.salvar_tarefa(t, None, 100).unwrap();

        let reg = vec![crate::mc_delegar::RegistroDelegacao {
            id: "del-1".into(),
            task_id: "t-inc".into(),
            project_repo: "dono/piloto".into(),
            estado: crate::mc_delegar::EstadoDelegacao::Lancando,
            ..Default::default()
        }];
        std::fs::write(
            del_dir.join(crate::mc_delegar::ARQUIVO),
            serde_json::to_vec(&reg).unwrap(),
        )
        .unwrap();

        let mc_reaberto = Arc::new(crate::mc_quadro::StoreMc::abrir(mc_dir));
        let del_reaberto = Arc::new(crate::mc_delegar::StoreDelegar::abrir(
            del_dir,
            dir.path.join("wt"),
        ));
        assert_eq!(
            del_reaberto.listar()[0].estado,
            crate::mc_delegar::EstadoDelegacao::Incerta
        );
        let (handle, ep, _) = start_mc_test_server(
            &dir.path,
            mc_reaberto,
            del_reaberto,
            Arc::new(AtomicBool::new(false)),
            Arc::new(std::sync::atomic::AtomicI64::new(500)),
        )
        .await;
        let (mut r, mut w) = connect_and_auth(ep.port, &ep.token).await;
        let (is_err, body) = call_mc(
            &mut r,
            &mut w,
            1,
            MC_RESERVAR_TAREFA_ID,
            json!({ "task_id": "t-inc", "expected_version": 1 }),
        )
        .await;
        assert!(is_err);
        assert_eq!(body["codigo"], "delegacao_bloqueante");
        handle.shutdown();
    }

    #[tokio::test]
    async fn mcp_processo_ativo_em_mc_delegar_bloqueia_reserva_vencida() {
        let dir = TestDir::new("mc07-estados-del");
        for (i, estado) in [
            crate::mc_delegar::EstadoDelegacao::Preparando,
            crate::mc_delegar::EstadoDelegacao::Lancando,
            crate::mc_delegar::EstadoDelegacao::Aberta,
            crate::mc_delegar::EstadoDelegacao::Incerta,
        ]
        .into_iter()
        .enumerate()
        {
            let sub = dir.path.join(format!("caso-{i}"));
            let del_dir = sub.join("del");
            std::fs::create_dir_all(&del_dir).unwrap();
            let reg = vec![crate::mc_delegar::RegistroDelegacao {
                id: format!("del-{i}"),
                task_id: "t-bloq".into(),
                estado,
                ..Default::default()
            }];
            std::fs::write(
                del_dir.join(crate::mc_delegar::ARQUIVO),
                serde_json::to_vec(&reg).unwrap(),
            )
            .unwrap();
            let del = crate::mc_delegar::StoreDelegar::abrir(del_dir, sub.join("wt"));
            assert!(del.tem_escritor_ou_incerto("t-bloq"));
        }
    }

    #[tokio::test]
    async fn mcp_recusa_dado_pessoal_human_only_e_nao_registrado() {
        let dir = TestDir::new("mc07-privacidade");
        let mc = Arc::new(crate::mc_quadro::StoreMc::abrir(dir.path.join("mc")));
        let del = Arc::new(crate::mc_delegar::StoreDelegar::abrir(
            dir.path.join("del"),
            dir.path.join("wt"),
        ));
        mc.salvar_projeto(
            crate::mc_quadro::ProjetoRegra {
                repo: "dono/piloto".into(),
                pasta_local: Some("C:\\segredo\\pasta-dono".into()),
                mcp_habilitado: true,
                ..Default::default()
            },
            100,
        )
        .unwrap();
        mc.salvar_projeto(
            crate::mc_quadro::ProjetoRegra {
                repo: "dono/fechado".into(),
                mcp_habilitado: false,
                ..Default::default()
            },
            100,
        )
        .unwrap();
        let mut t_ok = tarefa_mc_teste("t-ok", "dono/piloto");
        t_ok.motivo_bloqueio = Some("SEGREDO_BLOQUEIO_DONO".into());
        mc.salvar_tarefa(t_ok, None, 100).unwrap();
        let mut t_hum = tarefa_mc_teste("t-hum", "dono/piloto");
        t_hum.human_only = true;
        mc.salvar_tarefa(t_hum, None, 100).unwrap();
        mc.salvar_tarefa(tarefa_mc_teste("t-fechado", "dono/fechado"), None, 100)
            .unwrap();

        let (handle, ep, _) = start_mc_test_server(
            &dir.path,
            mc,
            del,
            Arc::new(AtomicBool::new(false)),
            Arc::new(std::sync::atomic::AtomicI64::new(1_000)),
        )
        .await;
        let (mut r, mut w) = connect_and_auth(ep.port, &ep.token).await;

        let (e_list, v_list) = call_mc(&mut r, &mut w, 1, MC_LISTAR_TAREFAS_ID, json!({})).await;
        assert!(!e_list);
        let s_list = v_list.to_string();
        assert!(s_list.contains("t-ok"));
        assert!(!s_list.contains("t-hum"));
        assert!(!s_list.contains("t-fechado"));
        assert!(!s_list.contains("pasta-dono"));
        assert!(!s_list.contains("SEGREDO_BLOQUEIO_DONO"));

        let (e_ler, v_ler) = call_mc(
            &mut r,
            &mut w,
            2,
            MC_LER_TAREFA_ID,
            json!({ "task_id": "t-ok" }),
        )
        .await;
        assert!(!e_ler);
        let s_ler = v_ler.to_string();
        assert!(!s_ler.contains("SEGREDO_BLOQUEIO_DONO"));
        assert!(!s_ler.contains("pasta-dono"));
        assert!(!s_ler.contains("titular_id"));

        // Inexistente, human_only e projeto não liberado devolvem EXATAMENTE o mesmo erro.
        let (e_a, v_a) = call_mc(
            &mut r,
            &mut w,
            3,
            MC_LER_TAREFA_ID,
            json!({ "task_id": "nao-existe" }),
        )
        .await;
        let (e_b, v_b) = call_mc(
            &mut r,
            &mut w,
            4,
            MC_LER_TAREFA_ID,
            json!({ "task_id": "t-hum" }),
        )
        .await;
        let (e_c, v_c) = call_mc(
            &mut r,
            &mut w,
            5,
            MC_LER_TAREFA_ID,
            json!({ "task_id": "t-fechado" }),
        )
        .await;
        assert!(e_a && e_b && e_c);
        assert_eq!(v_a, v_b);
        assert_eq!(v_b, v_c);
        assert_eq!(v_a["codigo"], "tarefa_nao_encontrada");
        handle.shutdown();
    }

    #[tokio::test]
    async fn mcp_projeto_desligado_por_padrao_recusa_leitura_e_escrita() {
        let dir = TestDir::new("mc07-desligado");
        let mc = Arc::new(crate::mc_quadro::StoreMc::abrir(dir.path.join("mc")));
        let del = Arc::new(crate::mc_delegar::StoreDelegar::abrir(
            dir.path.join("del"),
            dir.path.join("wt"),
        ));
        mc.salvar_projeto(
            crate::mc_quadro::ProjetoRegra {
                repo: "dono/piloto".into(),
                ..Default::default()
            },
            100,
        )
        .unwrap();
        mc.salvar_tarefa(tarefa_mc_teste("t-1", "dono/piloto"), None, 100)
            .unwrap();
        let (handle, ep, _) = start_mc_test_server(
            &dir.path,
            mc,
            del,
            Arc::new(AtomicBool::new(false)),
            Arc::new(std::sync::atomic::AtomicI64::new(1_000)),
        )
        .await;
        let (mut r, mut w) = connect_and_auth(ep.port, &ep.token).await;
        let (e_list, v_list) = call_mc(
            &mut r,
            &mut w,
            1,
            MC_LISTAR_TAREFAS_ID,
            json!({ "repo": "dono/piloto" }),
        )
        .await;
        assert!(e_list);
        assert_eq!(v_list["codigo"], "projeto_nao_autorizado");

        let (e_res, v_res) = call_mc(
            &mut r,
            &mut w,
            2,
            MC_RESERVAR_TAREFA_ID,
            json!({ "task_id": "t-1", "expected_version": 1 }),
        )
        .await;
        assert!(e_res);
        assert_eq!(v_res["codigo"], "tarefa_nao_encontrada");
        handle.shutdown();
    }

    #[tokio::test]
    async fn mcp_identidade_gerada_pelo_servidor_recusa_a_do_cliente() {
        let dir = TestDir::new("mc07-identidade");
        let mc = Arc::new(crate::mc_quadro::StoreMc::abrir(dir.path.join("mc")));
        let del = Arc::new(crate::mc_delegar::StoreDelegar::abrir(
            dir.path.join("del"),
            dir.path.join("wt"),
        ));
        mc.salvar_projeto(
            crate::mc_quadro::ProjetoRegra {
                repo: "dono/piloto".into(),
                mcp_habilitado: true,
                ..Default::default()
            },
            100,
        )
        .unwrap();
        mc.salvar_tarefa(tarefa_mc_teste("t-1", "dono/piloto"), None, 100)
            .unwrap();
        mc.salvar_tarefa(tarefa_mc_teste("t-2", "dono/piloto"), None, 100)
            .unwrap();
        let (handle, ep, _) = start_mc_test_server(
            &dir.path,
            mc.clone(),
            del,
            Arc::new(AtomicBool::new(false)),
            Arc::new(std::sync::atomic::AtomicI64::new(1_000)),
        )
        .await;
        let (mut r1, mut w1) = connect_and_auth(ep.port, &ep.token).await;
        let (mut r2, mut w2) = connect_and_auth(ep.port, &ep.token).await;
        call_mc(
            &mut r1,
            &mut w1,
            1,
            MC_RESERVAR_TAREFA_ID,
            json!({ "task_id": "t-1", "expected_version": 1 }),
        )
        .await;
        call_mc(
            &mut r2,
            &mut w2,
            2,
            MC_RESERVAR_TAREFA_ID,
            json!({ "task_id": "t-2", "expected_version": 1 }),
        )
        .await;
        let t1 = mc.titular_da_reserva("t-1").unwrap();
        let t2 = mc.titular_da_reserva("t-2").unwrap();
        let (erro, _) = call_mc(
            &mut r2,
            &mut w2,
            3,
            MC_RESERVAR_TAREFA_ID,
            json!({ "task_id": "t-1", "expected_version": 2, "titular_id": t1.clone() }),
        )
        .await;
        assert!(erro);
        assert_eq!(mc.titular_da_reserva("t-1").as_deref(), Some(t1.as_str()));
        assert!(t1.starts_with("mcp-"));
        assert!(t2.starts_with("mcp-"));
        assert_ne!(t1, t2);
        handle.shutdown();
    }

    #[tokio::test]
    async fn mcp_pausa_global_bloqueia_escrita() {
        let dir = TestDir::new("mc07-pausa");
        let mc = Arc::new(crate::mc_quadro::StoreMc::abrir(dir.path.join("mc")));
        let del = Arc::new(crate::mc_delegar::StoreDelegar::abrir(
            dir.path.join("del"),
            dir.path.join("wt"),
        ));
        mc.salvar_projeto(
            crate::mc_quadro::ProjetoRegra {
                repo: "dono/piloto".into(),
                mcp_habilitado: true,
                ..Default::default()
            },
            100,
        )
        .unwrap();
        mc.salvar_tarefa(tarefa_mc_teste("t-1", "dono/piloto"), None, 100)
            .unwrap();
        let pausado = Arc::new(AtomicBool::new(true));
        let (handle, ep, _) = start_mc_test_server(
            &dir.path,
            mc,
            del,
            pausado,
            Arc::new(std::sync::atomic::AtomicI64::new(1_000)),
        )
        .await;
        let (mut r, mut w) = connect_and_auth(ep.port, &ep.token).await;
        let (e1, v1) = call_mc(
            &mut r,
            &mut w,
            1,
            MC_RESERVAR_TAREFA_ID,
            json!({ "task_id": "t-1", "expected_version": 1 }),
        )
        .await;
        let (e2, v2) = call_mc(
            &mut r,
            &mut w,
            2,
            MC_RENOVAR_RESERVA_ID,
            json!({ "task_id": "t-1", "geracao": 1, "expected_version": 1 }),
        )
        .await;
        let (e3, v3) = call_mc(
            &mut r,
            &mut w,
            3,
            MC_RELATAR_TAREFA_ID,
            json!({ "task_id": "t-1", "geracao": 1, "expected_version": 1, "acao": "devolver" }),
        )
        .await;
        assert!(e1 && e2 && e3);
        assert_eq!(v1["codigo"], "pausa_global");
        assert_eq!(v2["codigo"], "pausa_global");
        assert_eq!(v3["codigo"], "pausa_global");
        handle.shutdown();
    }

    #[tokio::test]
    async fn mcp_queda_conexao_nao_libera_antes_do_lease() {
        let dir = TestDir::new("mc07-queda");
        let mc = Arc::new(crate::mc_quadro::StoreMc::abrir(dir.path.join("mc")));
        let del = Arc::new(crate::mc_delegar::StoreDelegar::abrir(
            dir.path.join("del"),
            dir.path.join("wt"),
        ));
        mc.salvar_projeto(
            crate::mc_quadro::ProjetoRegra {
                repo: "dono/piloto".into(),
                mcp_habilitado: true,
                ..Default::default()
            },
            100,
        )
        .unwrap();
        mc.salvar_tarefa(tarefa_mc_teste("t-1", "dono/piloto"), None, 100)
            .unwrap();
        let (handle, ep, _) = start_mc_test_server(
            &dir.path,
            mc.clone(),
            del,
            Arc::new(AtomicBool::new(false)),
            Arc::new(std::sync::atomic::AtomicI64::new(1_000)),
        )
        .await;
        let (mut r1, mut w1) = connect_and_auth(ep.port, &ep.token).await;
        let (e1, v1) = call_mc(
            &mut r1,
            &mut w1,
            1,
            MC_RESERVAR_TAREFA_ID,
            json!({ "task_id": "t-1", "expected_version": 1, "lease_segundos": 300 }),
        )
        .await;
        assert!(!e1);
        let ver = v1["version"].as_u64().unwrap();
        drop(r1);
        drop(w1);
        tokio::time::sleep(Duration::from_millis(50)).await;

        let (mut r2, mut w2) = connect_and_auth(ep.port, &ep.token).await;
        let (e2, v2) = call_mc(
            &mut r2,
            &mut w2,
            2,
            MC_RESERVAR_TAREFA_ID,
            json!({ "task_id": "t-1", "expected_version": ver }),
        )
        .await;
        assert!(e2);
        assert_eq!(v2["codigo"], "ja_reservada");
        assert!(mc.titular_da_reserva("t-1").is_some());
        handle.shutdown();
    }

    #[tokio::test]
    async fn mcp_teto_de_16_conexoes_simultaneas_fecha_excedente() {
        let dir = TestDir::new("mc07-teto");
        let mc = Arc::new(crate::mc_quadro::StoreMc::abrir(dir.path.join("mc")));
        let del = Arc::new(crate::mc_delegar::StoreDelegar::abrir(
            dir.path.join("del"),
            dir.path.join("wt"),
        ));
        let (handle, ep, _) = start_mc_test_server(
            &dir.path,
            mc,
            del,
            Arc::new(AtomicBool::new(false)),
            Arc::new(std::sync::atomic::AtomicI64::new(1_000)),
        )
        .await;
        let mut conns = Vec::new();
        for _ in 0..MAX_MCP_CONNECTIONS {
            conns.push(connect_and_auth(ep.port, &ep.token).await);
        }
        let mut extra = TcpStream::connect(SocketAddr::from(([127, 0, 0, 1], ep.port)))
            .await
            .unwrap();
        let line = format!("{}\n", json!({ "token": ep.token }));
        let _ = extra.write_all(line.as_bytes()).await;
        let mut buf = Vec::new();
        let res = tokio::time::timeout(Duration::from_secs(2), extra.read_to_end(&mut buf))
            .await
            .unwrap();
        match res {
            Ok(0) => {}
            Err(e)
                if matches!(
                    e.kind(),
                    std::io::ErrorKind::ConnectionReset
                        | std::io::ErrorKind::ConnectionAborted
                        | std::io::ErrorKind::BrokenPipe
                ) => {}
            other => panic!("conexão excedente deveria ser fechada, obtido: {other:?}"),
        }
        assert!(buf.is_empty(), "conexão excedente não deve receber dados");
        drop(conns);
        handle.shutdown();
    }

    #[tokio::test]
    async fn propor_delegacao_reports_launch_failure_to_audit_and_status_event() {
        use crate::mochi::permissions::{ApprovalFuture, ApprovalPromptRequest, UserApprovalReply};

        struct AllowOnceRequester;
        impl ApprovalRequester for AllowOnceRequester {
            fn request<'a>(&'a self, _prompt: ApprovalPromptRequest) -> ApprovalFuture<'a> {
                Box::pin(async { UserApprovalReply::AllowOnce })
            }
        }

        let dir = TestDir::new("propor-launch-fail");
        let projeto_dir = dir.path.join("meu-repo");
        std::fs::create_dir_all(&projeto_dir).unwrap();
        let pasta = projeto_dir.to_string_lossy().into_owned();
        let ep = dir.path.join(MCP_ENDPOINT_FILE_NAME);
        let runtime = test_runtime(&dir.path, ToolRegistry::with_default_tools());

        let status_events = Arc::new(Mutex::new(Vec::<DelegacaoStatusEvent>::new()));
        let status_events_c = Arc::clone(&status_events);
        let erro_esperado = "Codex CLI não encontrado no PATH".to_string();
        let erro_c = erro_esperado.clone();
        let mut delegacao = DelegacaoExternaState::production(None);
        delegacao.sessoes = crate::sessao_agente::GerenciadorSessoes::default();
        delegacao.on_status = Some(Arc::new(move |ev: DelegacaoStatusEvent| {
            status_events_c.lock().unwrap().push(ev);
        }));
        delegacao.projetos_override = Some(vec![pasta.clone()]);
        delegacao.abrir_quadro_cb = Arc::new(|_, _, _| "sessao-fail-1".to_string());
        delegacao.turn_runner = Arc::new(move |_, _| crate::sessao_agente::ResultadoTurno {
            ok: false,
            cancelado: false,
            conversa_perdida: false,
            resumo: erro_c.clone(),
            cli_session_id: None,
        });

        let handle = McpServerHandle::start_with_source(
            runtime.clone(),
            McpRequesterSource::Custom(Arc::new(AllowOnceRequester)),
            ep.clone(),
            delegacao.clone(),
            McMcpState::production(),
        )
        .await
        .unwrap();
        let endpoint: McpEndpoint = serde_json::from_slice(&std::fs::read(&ep).unwrap()).unwrap();
        let (mut r, mut w) = connect_and_auth(endpoint.port, &endpoint.token).await;

        let resp = rpc_roundtrip(
            &mut r,
            &mut w,
            json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "tools/call",
                "params": {
                    "name": PROPOR_DELEGACAO_ID,
                    "arguments": {
                        "agente": "codex",
                        "pasta": pasta,
                        "tarefa": "revisar cobertura de testes"
                    }
                }
            }),
        )
        .await;
        assert_eq!(resp["result"]["isError"], false);

        tokio::time::timeout(Duration::from_secs(2), async {
            loop {
                if status_events
                    .lock()
                    .unwrap()
                    .iter()
                    .any(|e| e.status == DelegacaoStatus::Failed)
                {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();

        // Verifica que o erro exato foi emitido no evento estruturado para a UI.
        let events = status_events.lock().unwrap().clone();
        assert_eq!(events.len(), 3);
        assert_eq!(events[0].status, DelegacaoStatus::Pending);
        assert_eq!(events[0].pasta, pasta);
        assert_eq!(events[0].tarefa, "revisar cobertura de testes");
        assert!(!events[0].request_id.is_empty());
        assert_eq!(events[1].status, DelegacaoStatus::Working);
        assert_eq!(events[2].status, DelegacaoStatus::Failed);
        assert_eq!(events[2].request_id, events[0].request_id);
        assert_eq!(events[2].error.as_deref(), Some(erro_esperado.as_str()));

        // Verifica que a auditoria registrou AuditResult::Failed com o motivo redigido.
        let entries = runtime.audit.list(Some(5));
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].tool_id, PROPOR_DELEGACAO_ID);
        assert_eq!(entries[0].decision, AuditDecision::AllowedOnce);
        assert_eq!(entries[0].result, AuditResult::Failed);
        assert!(entries[0].summary.contains(&erro_esperado));
        assert!(!runtime.has_active_run());

        handle.shutdown();
    }

    #[tokio::test]
    async fn propor_delegacao_cancels_immediately_on_runtime_cancel_execution_for_global_pause() {
        use crate::mochi::permissions::{ApprovalFuture, ApprovalPromptRequest, UserApprovalReply};
        use tokio::sync::{oneshot, Mutex as AsyncMutex};

        struct HangingRequester {
            started_tx: Arc<AsyncMutex<Option<oneshot::Sender<String>>>>,
            seen_run_id: Arc<AtomicU64>,
            run_id: u64,
        }
        impl ApprovalRequester for HangingRequester {
            fn request<'a>(&'a self, _prompt: ApprovalPromptRequest) -> ApprovalFuture<'a> {
                Box::pin(std::future::pending())
            }
            fn request_with_id<'a>(
                &'a self,
                request_id: String,
                _prompt: ApprovalPromptRequest,
            ) -> ApprovalFuture<'a> {
                self.seen_run_id.store(self.run_id, Ordering::SeqCst);
                Box::pin(async move {
                    if let Some(tx) = self.started_tx.lock().await.take() {
                        let _ = tx.send(request_id);
                    }
                    std::future::pending::<UserApprovalReply>().await
                })
            }
        }

        let dir = TestDir::new("propor-global-pause");
        let projeto_dir = dir.path.join("proj-pausa");
        std::fs::create_dir_all(&projeto_dir).unwrap();
        let pasta = projeto_dir.to_string_lossy().into_owned();
        let ep = dir.path.join(MCP_ENDPOINT_FILE_NAME);
        let runtime = test_runtime(&dir.path, ToolRegistry::with_default_tools());

        let (started_tx, started_rx) = oneshot::channel();
        let started_holder = Arc::new(AsyncMutex::new(Some(started_tx)));
        let seen_run_id = Arc::new(AtomicU64::new(0));
        let seen_run_id_c = Arc::clone(&seen_run_id);

        let factory: ApprovalRequesterFactory = Arc::new(move |_rt, run_id| {
            Arc::new(HangingRequester {
                started_tx: Arc::clone(&started_holder),
                seen_run_id: Arc::clone(&seen_run_id_c),
                run_id,
            })
        });

        let execs = Arc::new(AtomicUsize::new(0));
        let execs_c = Arc::clone(&execs);
        let pausado_flag = Arc::new(AtomicBool::new(false));
        let status_events = Arc::new(Mutex::new(Vec::<DelegacaoStatusEvent>::new()));
        let status_events_c = Arc::clone(&status_events);
        let mut delegacao = DelegacaoExternaState::production(None);
        delegacao.sessoes = crate::sessao_agente::GerenciadorSessoes::default();
        delegacao.on_status = Some(Arc::new(move |ev: DelegacaoStatusEvent| {
            status_events_c.lock().unwrap().push(ev);
        }));
        delegacao.projetos_override = Some(vec![pasta.clone()]);
        delegacao.pausado_override = Some(Arc::clone(&pausado_flag));
        delegacao.turn_runner = Arc::new(move |_, _| {
            execs_c.fetch_add(1, Ordering::SeqCst);
            crate::sessao_agente::ResultadoTurno {
                ok: true,
                cancelado: false,
                conversa_perdida: false,
                resumo: "ok".into(),
                cli_session_id: Some("sid-pausa".into()),
            }
        });

        let handle = McpServerHandle::start_with_source(
            runtime.clone(),
            McpRequesterSource::Factory(factory),
            ep.clone(),
            delegacao.clone(),
            McMcpState::production(),
        )
        .await
        .unwrap();
        let endpoint: McpEndpoint = serde_json::from_slice(&std::fs::read(&ep).unwrap()).unwrap();
        let (mut r, mut w) = connect_and_auth(endpoint.port, &endpoint.token).await;

        let resp = rpc_roundtrip(
            &mut r,
            &mut w,
            json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "tools/call",
                "params": {
                    "name": PROPOR_DELEGACAO_ID,
                    "arguments": {
                        "agente": "claude",
                        "pasta": pasta,
                        "tarefa": "executar diagnóstico"
                    }
                }
            }),
        )
        .await;
        assert_eq!(resp["result"]["isError"], false);

        let request_id = tokio::time::timeout(Duration::from_secs(2), started_rx)
            .await
            .unwrap()
            .unwrap();
        assert!(!request_id.is_empty());
        assert!(seen_run_id.load(Ordering::SeqCst) > 0);
        assert!(
            !runtime.has_active_run(),
            "a proposta não ocupa o turno do chat"
        );
        assert!(delegacao.pendente.load(Ordering::SeqCst));

        // Simula ativação da pausa global: sinaliza pausa e dispara MochiRuntime::cancel_execution.
        pausado_flag.store(true, Ordering::SeqCst);
        assert!(runtime.cancel_execution(None));

        // A trava pendente deve ser liberada imediatamente, sem exigir nenhum clique.
        tokio::time::timeout(Duration::from_secs(2), async {
            while delegacao.pendente.load(Ordering::SeqCst) {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();

        assert_eq!(execs.load(Ordering::SeqCst), 0);
        assert!(!runtime.has_active_run());
        assert_eq!(
            delegacao.consultar(None).unwrap().unwrap().estado,
            EstadoProposta::BloqueadaPausa
        );
        let events = status_events.lock().unwrap().clone();
        assert_eq!(events.len(), 2);
        assert_eq!(events[0].status, DelegacaoStatus::Pending);
        assert_eq!(events[1].status, DelegacaoStatus::Paused);

        handle.shutdown();
    }

    #[tokio::test]
    async fn delegacao_only_token_lists_exact_four_tools_and_rejects_other_tools() {
        let dir = TestDir::new("delegacao-only-scope");
        let endpoint_path = dir.path.join(MCP_ENDPOINT_FILE_NAME);
        let runtime = test_runtime(&dir.path, ToolRegistry::with_default_tools());
        let handle = start_test_server(runtime, endpoint_path.clone()).await;
        let endpoint: McpEndpoint =
            serde_json::from_slice(&std::fs::read(&endpoint_path).unwrap()).unwrap();

        assert_eq!(endpoint.token.len(), 64);
        assert_eq!(endpoint.delegacao_only_token.len(), 64);
        assert_ne!(endpoint.token, endpoint.delegacao_only_token);

        let (mut reader, mut writer) =
            connect_and_auth(endpoint.port, &endpoint.delegacao_only_token).await;

        let list = rpc_roundtrip(
            &mut reader,
            &mut writer,
            json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" }),
        )
        .await;
        let names: Vec<&str> = list["result"]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|t| t["name"].as_str())
            .collect();
        assert_eq!(
            names,
            vec![
                PROPOR_DELEGACAO_ID,
                STATUS_DELEGACAO_ID,
                PROPOR_INSTRUCAO_SESSAO_ID,
                ENCERRAR_SESSAO_AGENTE_ID,
            ]
        );

        for (idx, blocked_tool) in [
            "ping",
            crate::delegar::ID,
            MC_LISTAR_TAREFAS_ID,
            "whatsapp_listar_conversas",
            "mail_listar_mensagens",
        ]
        .iter()
        .enumerate()
        {
            let resp = rpc_roundtrip(
                &mut reader,
                &mut writer,
                json!({
                    "jsonrpc": "2.0",
                    "id": idx + 10,
                    "method": "tools/call",
                    "params": { "name": blocked_tool, "arguments": {} }
                }),
            )
            .await;
            assert_eq!(
                resp["error"]["code"], ERR_FORBIDDEN_TOOL,
                "ferramenta {blocked_tool} deve ser recusada no escopo delegacao_only"
            );
            assert!(resp.get("result").is_none());
        }

        // As 4 ferramentas do escopo continuam acessíveis (validando argumentos sem erro de escopo).
        let prop_resp = rpc_roundtrip(
            &mut reader,
            &mut writer,
            json!({
                "jsonrpc": "2.0",
                "id": 99,
                "method": "tools/call",
                "params": {
                    "name": PROPOR_DELEGACAO_ID,
                    "arguments": { "agente": "invalido", "pasta": "x", "tarefa": "y" }
                }
            }),
        )
        .await;
        assert!(prop_resp.get("error").is_none());
        assert_eq!(prop_resp["result"]["isError"], true);

        let st_resp = rpc_roundtrip(
            &mut reader,
            &mut writer,
            json!({
                "jsonrpc": "2.0",
                "id": 100,
                "method": "tools/call",
                "params": {
                    "name": STATUS_DELEGACAO_ID,
                    "arguments": {}
                }
            }),
        )
        .await;
        assert!(st_resp.get("error").is_none());
        assert_eq!(st_resp["result"]["isError"], false);

        let inst_resp = rpc_roundtrip(
            &mut reader,
            &mut writer,
            json!({
                "jsonrpc": "2.0",
                "id": 101,
                "method": "tools/call",
                "params": {
                    "name": PROPOR_INSTRUCAO_SESSAO_ID,
                    "arguments": { "sessao_id": "ses-inexistente", "instrucao": "rodar teste" }
                }
            }),
        )
        .await;
        assert!(inst_resp.get("error").is_none());
        assert_eq!(inst_resp["result"]["isError"], true);

        let enc_resp = rpc_roundtrip(
            &mut reader,
            &mut writer,
            json!({
                "jsonrpc": "2.0",
                "id": 102,
                "method": "tools/call",
                "params": {
                    "name": ENCERRAR_SESSAO_AGENTE_ID,
                    "arguments": { "sessao_id": "ses-inexistente" }
                }
            }),
        )
        .await;
        assert!(enc_resp.get("error").is_none());
        assert_eq!(enc_resp["result"]["isError"], true);

        handle.shutdown();
    }

    #[tokio::test]
    async fn propor_instrucao_sessao_e_encerrar_sessao_agente_fluxo_completo() {
        use crate::mochi::permissions::{ApprovalFuture, ApprovalPromptRequest, UserApprovalReply};

        struct RecordingRequester {
            reply: Arc<Mutex<UserApprovalReply>>,
            prompts: Arc<Mutex<Vec<ApprovalPromptRequest>>>,
        }
        impl ApprovalRequester for RecordingRequester {
            fn request<'a>(&'a self, prompt: ApprovalPromptRequest) -> ApprovalFuture<'a> {
                self.prompts.lock().unwrap().push(prompt);
                let r = *self.reply.lock().unwrap();
                Box::pin(async move { r })
            }
        }

        let dir = TestDir::new("nb4-sessao-fluxo");
        let projeto_dir = dir.path.join("repo-nb4");
        std::fs::create_dir_all(&projeto_dir).unwrap();
        let pasta = projeto_dir.to_string_lossy().into_owned();
        let ep = dir.path.join(MCP_ENDPOINT_FILE_NAME);
        let runtime = test_runtime(&dir.path, ToolRegistry::with_default_tools());

        let reply = Arc::new(Mutex::new(UserApprovalReply::AllowOnce));
        let prompts = Arc::new(Mutex::new(Vec::<ApprovalPromptRequest>::new()));
        let notas = Arc::new(Mutex::new(Vec::<String>::new()));
        let notas_c = Arc::clone(&notas);
        let eventos = Arc::new(Mutex::new(Vec::<DelegacaoStatusEvent>::new()));
        let eventos_c = Arc::clone(&eventos);
        let turnos = Arc::new(Mutex::new(Vec::<String>::new()));
        let turnos_c = Arc::clone(&turnos);
        let quadro_encerrados = Arc::new(Mutex::new(Vec::<(String, bool)>::new()));
        let quadro_encerrados_c = Arc::clone(&quadro_encerrados);
        let pausado = Arc::new(AtomicBool::new(false));
        let sessoes = crate::sessao_agente::GerenciadorSessoes::default();

        let mut delegacao = DelegacaoExternaState::production(None);
        delegacao.sessoes = sessoes.clone();
        delegacao.on_status = Some(Arc::new(move |ev| {
            eventos_c.lock().unwrap().push(ev);
        }));
        delegacao.on_nota = Some(Arc::new(move |txt| {
            notas_c.lock().unwrap().push(txt.to_string());
        }));
        delegacao.projetos_override = Some(vec![pasta.clone()]);
        delegacao.abrir_quadro_cb = Arc::new(|_, _, _| "sessao-exata-nb4".to_string());
        delegacao.turn_runner = Arc::new(move |_turno, instrucao| {
            turnos_c.lock().unwrap().push(instrucao.to_string());
            crate::sessao_agente::ResultadoTurno {
                ok: true,
                cancelado: false,
                conversa_perdida: false,
                resumo: "Testes unitários passaram (10/10).".to_string(),
                cli_session_id: Some("cli-sid-1".to_string()),
            }
        });
        delegacao.encerrar_quadro_cb = Arc::new(move |qid, fim_certo| {
            quadro_encerrados_c
                .lock()
                .unwrap()
                .push((qid.to_string(), fim_certo));
            true
        });
        delegacao.pausado_override = Some(Arc::clone(&pausado));

        let handle = McpServerHandle::start_with_source(
            runtime,
            McpRequesterSource::Custom(Arc::new(RecordingRequester {
                reply: Arc::clone(&reply),
                prompts: Arc::clone(&prompts),
            })),
            ep.clone(),
            delegacao.clone(),
            McMcpState::production(),
        )
        .await
        .unwrap();
        let endpoint: McpEndpoint = serde_json::from_slice(&std::fs::read(&ep).unwrap()).unwrap();
        let (mut r, mut w) = connect_and_auth(endpoint.port, &endpoint.delegacao_only_token).await;

        // 1) Abre sessão via propor_delegacao.
        let open_resp = rpc_roundtrip(
            &mut r,
            &mut w,
            json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "tools/call",
                "params": {
                    "name": PROPOR_DELEGACAO_ID,
                    "arguments": { "agente": "codex", "pasta": pasta, "tarefa": "Tarefa inicial" }
                }
            }),
        )
        .await;
        assert_eq!(open_resp["result"]["isError"], false);
        tokio::time::timeout(Duration::from_secs(2), async {
            loop {
                if let Ok(Some(reg)) = delegacao.consultar(None) {
                    if reg.sessao_estado
                        == Some(crate::sessao_agente::EstadoSessao::AguardandoInstrucao)
                    {
                        break;
                    }
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();

        let st_after_open = rpc_roundtrip(
            &mut r,
            &mut w,
            json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": { "name": STATUS_DELEGACAO_ID, "arguments": {} }
            }),
        )
        .await;
        let st_json: Value = serde_json::from_str(
            st_after_open["result"]["content"][0]["text"]
                .as_str()
                .unwrap(),
        )
        .unwrap();
        let sessao_id = st_json["sessao_id"].as_str().unwrap().to_string();
        assert_eq!(st_json["sessao_estado"], "aguardando_instrucao");
        assert!(!st_json.to_string().contains(&pasta));
        assert!(!st_json.to_string().contains("Tarefa inicial"));

        assert_eq!(turnos.lock().unwrap().len(), 1);

        // 2) Recusa instrução inválida e campos desconhecidos sem chamar requester.
        let prompts_antes = prompts.lock().unwrap().len();
        for bad_args in [
            json!({ "sessao_id": sessao_id, "instrucao": "--flag" }),
            json!({ "sessao_id": sessao_id, "instrucao": "/slash" }),
            json!({ "sessao_id": sessao_id, "instrucao": "ok", "extra": 1 }),
        ] {
            let resp = rpc_roundtrip(
                &mut r,
                &mut w,
                json!({
                    "jsonrpc": "2.0",
                    "id": 3,
                    "method": "tools/call",
                    "params": { "name": PROPOR_INSTRUCAO_SESSAO_ID, "arguments": bad_args }
                }),
            )
            .await;
            assert_eq!(resp["result"]["isError"], true);
        }
        assert_eq!(prompts.lock().unwrap().len(), prompts_antes);

        // 3) Pausa global bloqueia propor_instrucao_sessao.
        pausado.store(true, Ordering::Relaxed);
        let pausa_resp = rpc_roundtrip(
            &mut r,
            &mut w,
            json!({
                "jsonrpc": "2.0",
                "id": 4,
                "method": "tools/call",
                "params": {
                    "name": PROPOR_INSTRUCAO_SESSAO_ID,
                    "arguments": { "sessao_id": sessao_id, "instrucao": "Rode os testes" }
                }
            }),
        )
        .await;
        assert_eq!(pausa_resp["result"]["isError"], true);
        pausado.store(false, Ordering::Relaxed);

        // 4) Negação nunca executa o turno.
        *reply.lock().unwrap() = UserApprovalReply::Deny;
        let deny_resp = rpc_roundtrip(
            &mut r,
            &mut w,
            json!({
                "jsonrpc": "2.0",
                "id": 5,
                "method": "tools/call",
                "params": {
                    "name": PROPOR_INSTRUCAO_SESSAO_ID,
                    "arguments": { "sessao_id": sessao_id, "instrucao": "Não deve rodar" }
                }
            }),
        )
        .await;
        assert_eq!(deny_resp["result"]["isError"], false);
        tokio::time::timeout(Duration::from_secs(2), async {
            while delegacao.pendente.load(Ordering::SeqCst) {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
        assert_eq!(turnos.lock().unwrap().len(), 1);

        // 5) Aprovação (mesmo com AllowAlways) exige RiskLevel::High + allow_always=false e grava nota + saida_agente_nao_instrucao.
        *reply.lock().unwrap() = UserApprovalReply::AllowAlways;
        let ok_resp = rpc_roundtrip(
            &mut r,
            &mut w,
            json!({
                "jsonrpc": "2.0",
                "id": 6,
                "method": "tools/call",
                "params": {
                    "name": PROPOR_INSTRUCAO_SESSAO_ID,
                    "arguments": { "sessao_id": sessao_id, "instrucao": "Rode os testes finais" }
                }
            }),
        )
        .await;
        assert_eq!(ok_resp["result"]["isError"], false);
        tokio::time::timeout(Duration::from_secs(2), async {
            while turnos.lock().unwrap().len() < 2 {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
            loop {
                if let Ok(Some(reg)) = delegacao.consultar(None) {
                    if reg.sessao_estado
                        == Some(crate::sessao_agente::EstadoSessao::AguardandoInstrucao)
                    {
                        break;
                    }
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
        assert_eq!(
            turnos.lock().unwrap().as_slice(),
            ["Tarefa inicial", "Rode os testes finais"]
        );
        let last_prompt = prompts.lock().unwrap().last().unwrap().clone();
        assert_eq!(last_prompt.tool_id, PROPOR_INSTRUCAO_SESSAO_ID);
        assert_eq!(last_prompt.risk, RiskLevel::High);
        assert!(!last_prompt.allow_always);

        let st_after_turn = rpc_roundtrip(
            &mut r,
            &mut w,
            json!({
                "jsonrpc": "2.0",
                "id": 7,
                "method": "tools/call",
                "params": { "name": STATUS_DELEGACAO_ID, "arguments": {} }
            }),
        )
        .await;
        let st_turn_json: Value = serde_json::from_str(
            st_after_turn["result"]["content"][0]["text"]
                .as_str()
                .unwrap(),
        )
        .unwrap();
        assert_eq!(st_turn_json["sessao_id"], sessao_id);
        assert_eq!(st_turn_json["sessao_estado"], "aguardando_instrucao");
        assert_eq!(
            st_turn_json["saida_agente_nao_instrucao"],
            "Testes unitários passaram (10/10)."
        );
        assert!(st_turn_json.get("ultimo_resultado").is_none());
        assert!(!st_turn_json.to_string().contains(&pasta));
        assert!(!st_turn_json.to_string().contains("Rode os testes finais"));
        assert!(notas
            .lock()
            .unwrap()
            .iter()
            .any(|n| n.contains("Resultado da sessão") && n.contains("10/10")));

        // 6) Evento de cartão trouxe sessao_id e acao: "instrucao".
        assert!(eventos.lock().unwrap().iter().any(|ev| {
            ev.acao == Some(DelegacaoAcao::Instrucao)
                && ev.sessao_id.as_deref() == Some(sessao_id.as_str())
        }));

        // 7) encerrar_sessao_agente recusa campo extra, encerra a sessão e bloqueia instrução posterior.
        let bad_enc = rpc_roundtrip(
            &mut r,
            &mut w,
            json!({
                "jsonrpc": "2.0",
                "id": 8,
                "method": "tools/call",
                "params": {
                    "name": ENCERRAR_SESSAO_AGENTE_ID,
                    "arguments": { "sessao_id": sessao_id, "forcar": true }
                }
            }),
        )
        .await;
        assert_eq!(bad_enc["result"]["isError"], true);

        let enc_resp = rpc_roundtrip(
            &mut r,
            &mut w,
            json!({
                "jsonrpc": "2.0",
                "id": 9,
                "method": "tools/call",
                "params": {
                    "name": ENCERRAR_SESSAO_AGENTE_ID,
                    "arguments": { "sessao_id": sessao_id }
                }
            }),
        )
        .await;
        assert_eq!(enc_resp["result"]["isError"], false);
        let enc_json: Value =
            serde_json::from_str(enc_resp["result"]["content"][0]["text"].as_str().unwrap())
                .unwrap();
        assert_eq!(enc_json["estado"], "encerrada");
        assert!(notas
            .lock()
            .unwrap()
            .iter()
            .any(|n| n.contains(&sessao_id) && n.contains("encerrada")));

        let after_enc = rpc_roundtrip(
            &mut r,
            &mut w,
            json!({
                "jsonrpc": "2.0",
                "id": 10,
                "method": "tools/call",
                "params": {
                    "name": PROPOR_INSTRUCAO_SESSAO_ID,
                    "arguments": { "sessao_id": sessao_id, "instrucao": "Depois de encerrar" }
                }
            }),
        )
        .await;
        assert_eq!(after_enc["result"]["isError"], true);
        assert_eq!(turnos.lock().unwrap().len(), 2);
        assert_eq!(
            quadro_encerrados.lock().unwrap().as_slice(),
            &[("sessao-exata-nb4".to_string(), true)]
        );

        // O evento de encerramento usou um proposta_id próprio para nunca sobrescrever o cartão de abertura.
        let evs = eventos.lock().unwrap().clone();
        let abrir_ev = evs
            .iter()
            .find(|e| e.acao == Some(DelegacaoAcao::Abrir))
            .unwrap();
        let enc_ev = evs
            .iter()
            .find(|e| e.acao == Some(DelegacaoAcao::Encerrar))
            .unwrap();
        assert_ne!(abrir_ev.proposta_id, enc_ev.proposta_id);
        assert_eq!(enc_ev.status, DelegacaoStatus::Started);

        handle.shutdown();
    }

    #[tokio::test]
    async fn encerrar_em_execucao_exige_clique_e_duas_pastas_rodam_em_paralelo() {
        use crate::mochi::permissions::{ApprovalFuture, ApprovalPromptRequest, UserApprovalReply};
        use tokio::sync::{oneshot, Mutex as AsyncMutex};

        struct SwitchRequester {
            reply: Arc<Mutex<UserApprovalReply>>,
            prompts: Arc<Mutex<Vec<ApprovalPromptRequest>>>,
        }
        impl ApprovalRequester for SwitchRequester {
            fn request<'a>(&'a self, prompt: ApprovalPromptRequest) -> ApprovalFuture<'a> {
                self.prompts.lock().unwrap().push(prompt);
                let r = *self.reply.lock().unwrap();
                Box::pin(async move { r })
            }
        }

        let dir = TestDir::new("nb4-paralelo-encerrar");
        let pasta_a = dir.path.join("repo-a");
        let pasta_b = dir.path.join("repo-b");
        std::fs::create_dir_all(&pasta_a).unwrap();
        std::fs::create_dir_all(&pasta_b).unwrap();
        let pasta_a_str = pasta_a.to_string_lossy().into_owned();
        let pasta_b_str = pasta_b.to_string_lossy().into_owned();

        let ep = dir.path.join(MCP_ENDPOINT_FILE_NAME);
        let runtime = test_runtime(&dir.path, ToolRegistry::with_default_tools());

        let (a_started_tx, a_started_rx) = oneshot::channel::<()>();
        let a_started_tx = Arc::new(Mutex::new(Some(a_started_tx)));
        let (a_release_tx, a_release_rx) = oneshot::channel::<()>();
        let a_release_rx = Arc::new(AsyncMutex::new(Some(a_release_rx)));
        let (b_started_tx, b_started_rx) = oneshot::channel::<()>();
        let b_started_tx = Arc::new(Mutex::new(Some(b_started_tx)));

        let reply = Arc::new(Mutex::new(UserApprovalReply::AllowOnce));
        let prompts = Arc::new(Mutex::new(Vec::<ApprovalPromptRequest>::new()));
        let mut delegacao = DelegacaoExternaState::production(None);
        delegacao.sessoes = crate::sessao_agente::GerenciadorSessoes::default();
        delegacao.projetos_override = Some(vec![pasta_a_str.clone(), pasta_b_str.clone()]);
        delegacao.abrir_quadro_cb = Arc::new(|_, projeto, _| format!("sessao-{projeto}"));
        delegacao.turn_runner = Arc::new(move |turno, _| {
            if turno.pasta == pasta_a.to_string_lossy() {
                if let Some(tx) = a_started_tx.lock().unwrap().take() {
                    let _ = tx.send(());
                }
                if let Some(rx) = a_release_rx.blocking_lock().take() {
                    let _ = rx.blocking_recv();
                }
                return crate::sessao_agente::ResultadoTurno {
                    ok: true,
                    cancelado: false,
                    conversa_perdida: false,
                    resumo: "palavra ".repeat(300),
                    cli_session_id: Some("sid-a".into()),
                };
            }
            if let Some(tx) = b_started_tx.lock().unwrap().take() {
                let _ = tx.send(());
            }
            crate::sessao_agente::ResultadoTurno {
                ok: true,
                cancelado: false,
                conversa_perdida: false,
                resumo: "b ok".into(),
                cli_session_id: Some("sid-b".into()),
            }
        });

        let handle = McpServerHandle::start_with_source(
            runtime,
            McpRequesterSource::Custom(Arc::new(SwitchRequester {
                reply: Arc::clone(&reply),
                prompts: Arc::clone(&prompts),
            })),
            ep.clone(),
            delegacao.clone(),
            McMcpState::production(),
        )
        .await
        .unwrap();
        let endpoint: McpEndpoint = serde_json::from_slice(&std::fs::read(&ep).unwrap()).unwrap();
        let (mut r, mut w) = connect_and_auth(endpoint.port, &endpoint.delegacao_only_token).await;

        // Inicia sessão A (fica executando).
        let resp_a = rpc_roundtrip(
            &mut r,
            &mut w,
            json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "tools/call",
                "params": {
                    "name": PROPOR_DELEGACAO_ID,
                    "arguments": { "agente": "claude", "pasta": pasta_a_str, "tarefa": "Tarefa A" }
                }
            }),
        )
        .await;
        assert_eq!(resp_a["result"]["isError"], false);
        tokio::time::timeout(Duration::from_secs(2), a_started_rx)
            .await
            .unwrap()
            .unwrap();

        let st_a = rpc_roundtrip(
            &mut r,
            &mut w,
            json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": { "name": STATUS_DELEGACAO_ID, "arguments": {} }
            }),
        )
        .await;
        let st_a_json: Value =
            serde_json::from_str(st_a["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
        let sid_a = st_a_json["sessao_id"].as_str().unwrap().to_string();
        assert_eq!(st_a_json["sessao_estado"], "executando");

        // Mesmo enquanto A está executando, pendente foi solta e outra pasta B pode iniciar!
        let resp_b = rpc_roundtrip(
            &mut r,
            &mut w,
            json!({
                "jsonrpc": "2.0",
                "id": 3,
                "method": "tools/call",
                "params": {
                    "name": PROPOR_DELEGACAO_ID,
                    "arguments": { "agente": "codex", "pasta": pasta_b_str, "tarefa": "Tarefa B" }
                }
            }),
        )
        .await;
        assert_eq!(resp_b["result"]["isError"], false);
        tokio::time::timeout(Duration::from_secs(2), b_started_rx)
            .await
            .unwrap()
            .unwrap();

        // Mas outra sessão na mesma pasta A enquanto A roda é recusada!
        let resp_dup_a = rpc_roundtrip(
            &mut r,
            &mut w,
            json!({
                "jsonrpc": "2.0",
                "id": 4,
                "method": "tools/call",
                "params": {
                    "name": PROPOR_DELEGACAO_ID,
                    "arguments": { "agente": "agy", "pasta": pasta_a_str, "tarefa": "Concorrente A" }
                }
            }),
        )
        .await;
        assert_eq!(resp_dup_a["result"]["isError"], true);

        // Tentar encerrar A em execução SEM clique (Deny) recusa e mantém A executando.
        *reply.lock().unwrap() = UserApprovalReply::Deny;
        let enc_deny = rpc_roundtrip(
            &mut r,
            &mut w,
            json!({
                "jsonrpc": "2.0",
                "id": 5,
                "method": "tools/call",
                "params": { "name": ENCERRAR_SESSAO_AGENTE_ID, "arguments": { "sessao_id": sid_a } }
            }),
        )
        .await;
        assert_eq!(enc_deny["result"]["isError"], false);
        let enc_deny_json: Value =
            serde_json::from_str(enc_deny["result"]["content"][0]["text"].as_str().unwrap())
                .unwrap();
        assert_eq!(enc_deny_json["status"], "aguardando_aprovacao");
        tokio::time::timeout(Duration::from_secs(2), async {
            while delegacao.pendente.load(Ordering::SeqCst) {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
        assert_eq!(
            delegacao.sessoes.snapshot(&sid_a).unwrap().estado,
            crate::sessao_agente::EstadoSessao::Executando
        );
        let last_enc_prompt = prompts.lock().unwrap().last().unwrap().clone();
        assert_eq!(last_enc_prompt.tool_id, ENCERRAR_SESSAO_AGENTE_ID);
        assert_eq!(last_enc_prompt.risk, RiskLevel::High);
        assert!(!last_enc_prompt.allow_always);

        // Agora aprova encerramento de B em seguida após liberar A e verificar limite de 1500 chars.
        a_release_tx.send(()).unwrap();
        tokio::time::timeout(Duration::from_secs(2), async {
            loop {
                if delegacao.sessoes.snapshot(&sid_a).unwrap().estado
                    == crate::sessao_agente::EstadoSessao::AguardandoInstrucao
                {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();

        let prop_a_id =
            serde_json::from_str::<Value>(resp_a["result"]["content"][0]["text"].as_str().unwrap())
                .unwrap()["proposta_id"]
                .as_str()
                .unwrap()
                .to_string();
        let st_a_done = rpc_roundtrip(
            &mut r,
            &mut w,
            json!({
                "jsonrpc": "2.0",
                "id": 6,
                "method": "tools/call",
                "params": { "name": STATUS_DELEGACAO_ID, "arguments": { "proposta_id": prop_a_id } }
            }),
        )
        .await;
        let st_a_done_json: Value =
            serde_json::from_str(st_a_done["result"]["content"][0]["text"].as_str().unwrap())
                .unwrap();
        let saida_mcp = st_a_done_json["saida_agente_nao_instrucao"]
            .as_str()
            .unwrap();
        assert_eq!(
            saida_mcp.chars().count(),
            crate::sessao_agente::MAX_RESULTADO_MCP_CHARS
        );

        // Simula reinício do app: novo estado em memória informa claramente que a sessão não está aberta.
        let reiniciado = DelegacaoExternaState::production(None);
        let err_status = reiniciado.consultar(Some(&prop_a_id)).unwrap_err();
        assert!(err_status.contains("não estão mais abertas"));
        let err_inst = reiniciado
            .sessoes
            .validar_para_instrucao(&sid_a)
            .unwrap_err();
        assert!(err_inst.contains("não está mais aberta"));

        handle.shutdown();
    }

    #[tokio::test]
    async fn encerrar_em_execucao_aprovado_com_clique_mata_processo_real_e_fecha_cartao() {
        use crate::mochi::permissions::{ApprovalFuture, ApprovalPromptRequest, UserApprovalReply};

        struct AllowRequester;
        impl ApprovalRequester for AllowRequester {
            fn request<'a>(&'a self, _prompt: ApprovalPromptRequest) -> ApprovalFuture<'a> {
                Box::pin(async { UserApprovalReply::AllowOnce })
            }
        }

        let dir = TestDir::new("nb4-encerrar-clique-real");
        let projeto_dir = dir.path.join("repo-real");
        std::fs::create_dir_all(&projeto_dir).unwrap();
        let pasta = projeto_dir.to_string_lossy().into_owned();
        let ep = dir.path.join(MCP_ENDPOINT_FILE_NAME);
        let runtime = test_runtime(&dir.path, ToolRegistry::with_default_tools());

        let node = crate::platform::cli_candidates("node")
            .into_iter()
            .next()
            .expect("node.exe disponível");
        let script = dir.path.join("wait-forever.cjs");
        let ready = dir.path.join("ready.txt");
        let script_body = format!(
            "const fs = require('fs'); fs.writeFileSync({}, '1'); setTimeout(() => {{}}, 60000);\n",
            serde_json::to_string(&ready.to_string_lossy()).unwrap(),
        );
        std::fs::write(&script, script_body).unwrap();

        let encerrados = Arc::new(Mutex::new(Vec::<(String, bool)>::new()));
        let encerrados_c = Arc::clone(&encerrados);
        let eventos = Arc::new(Mutex::new(Vec::<DelegacaoStatusEvent>::new()));
        let eventos_c = Arc::clone(&eventos);

        let mut delegacao = DelegacaoExternaState::production(None);
        delegacao.sessoes = crate::sessao_agente::GerenciadorSessoes::default();
        delegacao.projetos_override = Some(vec![pasta.clone()]);
        delegacao.on_status = Some(Arc::new(move |ev| {
            eventos_c.lock().unwrap().push(ev);
        }));
        delegacao.abrir_quadro_cb = Arc::new(|_, _, _| "sessao-real-enc-1".to_string());
        delegacao.encerrar_quadro_cb = Arc::new(move |qid, fim_certo| {
            encerrados_c
                .lock()
                .unwrap()
                .push((qid.to_string(), fim_certo));
            true
        });
        let script_c = script.clone();
        delegacao.turn_runner = Arc::new(move |turno, instrucao| {
            crate::sessao_agente::executar_turno_cli_com_programa(
                turno,
                instrucao,
                Some((node.clone(), vec![script_c.to_string_lossy().into_owned()])),
            )
        });

        let handle = McpServerHandle::start_with_source(
            runtime,
            McpRequesterSource::Custom(Arc::new(AllowRequester)),
            ep.clone(),
            delegacao.clone(),
            McMcpState::production(),
        )
        .await
        .unwrap();
        let endpoint: McpEndpoint = serde_json::from_slice(&std::fs::read(&ep).unwrap()).unwrap();
        let (mut r, mut w) = connect_and_auth(endpoint.port, &endpoint.delegacao_only_token).await;

        let open_resp = rpc_roundtrip(
            &mut r,
            &mut w,
            json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "tools/call",
                "params": {
                    "name": PROPOR_DELEGACAO_ID,
                    "arguments": { "agente": "agy", "pasta": pasta, "tarefa": "Processo longo" }
                }
            }),
        )
        .await;
        assert_eq!(open_resp["result"]["isError"], false);

        tokio::time::timeout(Duration::from_secs(5), async {
            while !ready.exists() {
                tokio::time::sleep(Duration::from_millis(20)).await;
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
                "params": { "name": STATUS_DELEGACAO_ID, "arguments": {} }
            }),
        )
        .await;
        let st_json: Value =
            serde_json::from_str(st["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
        let sid = st_json["sessao_id"].as_str().unwrap().to_string();
        assert_eq!(st_json["sessao_estado"], "executando");

        let enc_resp = rpc_roundtrip(
            &mut r,
            &mut w,
            json!({
                "jsonrpc": "2.0",
                "id": 3,
                "method": "tools/call",
                "params": { "name": ENCERRAR_SESSAO_AGENTE_ID, "arguments": { "sessao_id": sid } }
            }),
        )
        .await;
        assert_eq!(enc_resp["result"]["isError"], false);
        let enc_json: Value =
            serde_json::from_str(enc_resp["result"]["content"][0]["text"].as_str().unwrap())
                .unwrap();
        assert_eq!(enc_json["status"], "aguardando_aprovacao");

        tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                if delegacao.sessoes.snapshot(&sid).unwrap().estado
                    == crate::sessao_agente::EstadoSessao::Encerrada
                    && !encerrados.lock().unwrap().is_empty()
                {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .unwrap();

        assert_eq!(
            encerrados.lock().unwrap().as_slice(),
            &[("sessao-real-enc-1".to_string(), true)]
        );
        // O evento sai logo depois de fechar o cartão, em outra tarefa.
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert!(eventos.lock().unwrap().iter().any(|ev| {
            ev.acao == Some(DelegacaoAcao::Encerrar) && ev.status == DelegacaoStatus::Started
        }));

        handle.shutdown();
    }

    #[tokio::test]
    async fn propor_instrucao_sessao_libera_lock_apos_aprovacao_e_bloqueia_sobreposicao() {
        use crate::mochi::permissions::{ApprovalFuture, ApprovalPromptRequest, UserApprovalReply};

        struct AlwaysAllowRequester;
        impl ApprovalRequester for AlwaysAllowRequester {
            fn request<'a>(&'a self, _prompt: ApprovalPromptRequest) -> ApprovalFuture<'a> {
                Box::pin(async { UserApprovalReply::AllowOnce })
            }
        }

        let dir = TestDir::new("nb4-lock-precoce");
        let projeto_dir_a = dir.path.join("repo-lock-a");
        let projeto_dir_b = dir.path.join("repo-lock-b");
        std::fs::create_dir_all(&projeto_dir_a).unwrap();
        std::fs::create_dir_all(&projeto_dir_b).unwrap();
        let pasta_a = projeto_dir_a.to_string_lossy().into_owned();
        let pasta_b = projeto_dir_b.to_string_lossy().into_owned();
        let ep = dir.path.join(MCP_ENDPOINT_FILE_NAME);
        let runtime = test_runtime(&dir.path, ToolRegistry::with_default_tools());

        let eventos = Arc::new(Mutex::new(Vec::<DelegacaoStatusEvent>::new()));
        let eventos_c = Arc::clone(&eventos);
        let turn_a_started = Arc::new(AtomicBool::new(false));
        let turn_a_started_c = Arc::clone(&turn_a_started);
        let release_a = Arc::new(AtomicBool::new(false));
        let release_a_c = Arc::clone(&release_a);

        let sessoes = crate::sessao_agente::GerenciadorSessoes::default();
        let (snap_a, _) = sessoes
            .registrar_e_preparar_primeiro_turno("codex", &pasta_a, "prop-a")
            .unwrap();
        let ses_a = snap_a.sessao_id;
        let _ = sessoes.finalizar_turno(
            &ses_a,
            &crate::sessao_agente::ResultadoTurno {
                ok: true,
                cancelado: false,
                conversa_perdida: false,
                resumo: "ok".to_string(),
                cli_session_id: Some("cli-a".to_string()),
            },
        );
        let (snap_b, _) = sessoes
            .registrar_e_preparar_primeiro_turno("claude", &pasta_b, "prop-b")
            .unwrap();
        let ses_b = snap_b.sessao_id;
        let _ = sessoes.finalizar_turno(
            &ses_b,
            &crate::sessao_agente::ResultadoTurno {
                ok: true,
                cancelado: false,
                conversa_perdida: false,
                resumo: "ok".to_string(),
                cli_session_id: Some("cli-b".to_string()),
            },
        );

        let mut delegacao = DelegacaoExternaState::production(None);
        delegacao.next_id = Arc::new(AtomicU64::new(10));
        delegacao.sessoes = sessoes.clone();
        delegacao.on_status = Some(Arc::new(move |ev| {
            eventos_c.lock().unwrap().push(ev);
        }));
        delegacao.projetos_override = Some(vec![pasta_a, pasta_b]);
        delegacao.turn_runner = Arc::new(move |turno, _instrucao| {
            if turno.cli_session_id.as_deref() == Some("cli-a") {
                turn_a_started_c.store(true, Ordering::SeqCst);
                while !release_a_c.load(Ordering::SeqCst) {
                    std::thread::sleep(Duration::from_millis(10));
                }
            }
            crate::sessao_agente::ResultadoTurno {
                ok: true,
                cancelado: false,
                conversa_perdida: false,
                resumo: "ok".to_string(),
                cli_session_id: None,
            }
        });
        delegacao.pausado_override = Some(Arc::new(AtomicBool::new(false)));

        let handle = McpServerHandle::start_with_source(
            runtime,
            McpRequesterSource::Custom(Arc::new(AlwaysAllowRequester)),
            ep.clone(),
            delegacao.clone(),
            McMcpState::production(),
        )
        .await
        .unwrap();
        let endpoint: McpEndpoint = serde_json::from_slice(&std::fs::read(&ep).unwrap()).unwrap();
        let (mut r, mut w) = connect_and_auth(endpoint.port, &endpoint.delegacao_only_token).await;

        // Dispara turno longo na sessão A.
        let resp_a = rpc_roundtrip(
            &mut r,
            &mut w,
            json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "tools/call",
                "params": {
                    "name": PROPOR_INSTRUCAO_SESSAO_ID,
                    "arguments": { "sessao_id": ses_a, "instrucao": "Turno longo A" }
                }
            }),
        )
        .await;
        assert_eq!(resp_a["result"]["isError"], false);

        tokio::time::timeout(Duration::from_secs(2), async {
            while !turn_a_started.load(Ordering::SeqCst) {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();

        // Lock global já foi liberado enquanto A ainda executa.
        assert!(!delegacao.pendente.load(Ordering::SeqCst));
        assert_eq!(
            sessoes.snapshot(&ses_a).unwrap().estado,
            crate::sessao_agente::EstadoSessao::Executando
        );

        // Sobreposição na mesma sessão A continua bloqueada.
        let overlap_a = rpc_roundtrip(
            &mut r,
            &mut w,
            json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": {
                    "name": PROPOR_INSTRUCAO_SESSAO_ID,
                    "arguments": { "sessao_id": ses_a, "instrucao": "Sobreposição A" }
                }
            }),
        )
        .await;
        assert_eq!(overlap_a["result"]["isError"], true);

        // Sessão B consegue submeter proposta e concluir enquanto A ainda roda.
        let resp_b = rpc_roundtrip(
            &mut r,
            &mut w,
            json!({
                "jsonrpc": "2.0",
                "id": 3,
                "method": "tools/call",
                "params": {
                    "name": PROPOR_INSTRUCAO_SESSAO_ID,
                    "arguments": { "sessao_id": ses_b, "instrucao": "Turno rápido B" }
                }
            }),
        )
        .await;
        assert_eq!(resp_b["result"]["isError"], false);

        tokio::time::timeout(Duration::from_secs(2), async {
            while !eventos.lock().unwrap().iter().any(|ev| {
                ev.acao == Some(DelegacaoAcao::Instrucao)
                    && ev.status == DelegacaoStatus::Started
                    && ev.sessao_id.as_deref() == Some(ses_b.as_str())
            }) {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();

        release_a.store(true, Ordering::SeqCst);
        tokio::time::timeout(Duration::from_secs(2), async {
            while !eventos.lock().unwrap().iter().any(|ev| {
                ev.acao == Some(DelegacaoAcao::Instrucao)
                    && ev.status == DelegacaoStatus::Started
                    && ev.sessao_id.as_deref() == Some(ses_a.as_str())
            }) {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();

        handle.shutdown();
    }

    #[tokio::test]
    async fn encerrar_sessao_respeita_pausa_cancela_aprovacao_pendente_e_emite_evento_distinto() {
        use crate::mochi::permissions::{ApprovalFuture, ApprovalPromptRequest};

        struct BlockingRequester;
        impl ApprovalRequester for BlockingRequester {
            fn request<'a>(&'a self, _prompt: ApprovalPromptRequest) -> ApprovalFuture<'a> {
                Box::pin(std::future::pending())
            }
        }

        let dir = TestDir::new("nb4-encerrar-pausa-e-card");
        let projeto_dir = dir.path.join("repo-encerrar");
        std::fs::create_dir_all(&projeto_dir).unwrap();
        let pasta = projeto_dir.to_string_lossy().into_owned();
        let ep = dir.path.join(MCP_ENDPOINT_FILE_NAME);
        let runtime = test_runtime(&dir.path, ToolRegistry::with_default_tools());

        let eventos = Arc::new(Mutex::new(Vec::<DelegacaoStatusEvent>::new()));
        let eventos_c = Arc::clone(&eventos);
        let quadro_encerrados = Arc::new(Mutex::new(Vec::<(String, bool)>::new()));
        let quadro_encerrados_c = Arc::clone(&quadro_encerrados);
        let pausado = Arc::new(AtomicBool::new(false));

        let sessoes = crate::sessao_agente::GerenciadorSessoes::default();
        let (snap, _) = sessoes
            .registrar_e_preparar_primeiro_turno("codex", &pasta, "prop-abertura-1")
            .unwrap();
        let sessao_id = snap.sessao_id.clone();
        let _ = sessoes.definir_quadro_id(&sessao_id, "quadro-1".to_string());
        let _ = sessoes.finalizar_turno(
            &sessao_id,
            &crate::sessao_agente::ResultadoTurno {
                ok: true,
                cancelado: false,
                conversa_perdida: false,
                resumo: "ok".to_string(),
                cli_session_id: Some("cli-1".to_string()),
            },
        );

        let mut delegacao = DelegacaoExternaState::production(None);
        delegacao.next_id = Arc::new(AtomicU64::new(50));
        delegacao.sessoes = sessoes.clone();
        delegacao.on_status = Some(Arc::new(move |ev| {
            eventos_c.lock().unwrap().push(ev);
        }));
        delegacao.projetos_override = Some(vec![pasta.clone()]);
        delegacao.turn_runner = Arc::new(|_, _| crate::sessao_agente::ResultadoTurno {
            ok: true,
            cancelado: false,
            conversa_perdida: false,
            resumo: "ok".to_string(),
            cli_session_id: None,
        });
        delegacao.encerrar_quadro_cb = Arc::new(move |qid, fim_certo| {
            quadro_encerrados_c
                .lock()
                .unwrap()
                .push((qid.to_string(), fim_certo));
            true
        });
        delegacao.pausado_override = Some(Arc::clone(&pausado));

        let handle = McpServerHandle::start_with_source(
            runtime,
            McpRequesterSource::Custom(Arc::new(BlockingRequester)),
            ep.clone(),
            delegacao.clone(),
            McMcpState::production(),
        )
        .await
        .unwrap();
        let endpoint: McpEndpoint = serde_json::from_slice(&std::fs::read(&ep).unwrap()).unwrap();
        let (mut r, mut w) = connect_and_auth(endpoint.port, &endpoint.delegacao_only_token).await;

        // 1) Em pausa global, encerrar_sessao_agente falha em pt-BR e não muta sessão nem quadro.
        pausado.store(true, Ordering::SeqCst);
        let paused_enc = rpc_roundtrip(
            &mut r,
            &mut w,
            json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "tools/call",
                "params": {
                    "name": ENCERRAR_SESSAO_AGENTE_ID,
                    "arguments": { "sessao_id": sessao_id }
                }
            }),
        )
        .await;
        assert_eq!(paused_enc["result"]["isError"], true);
        assert!(paused_enc["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("pausa"));
        assert_eq!(
            sessoes.snapshot(&sessao_id).unwrap().estado,
            crate::sessao_agente::EstadoSessao::AguardandoInstrucao
        );
        assert!(quadro_encerrados.lock().unwrap().is_empty());
        pausado.store(false, Ordering::SeqCst);

        // 2) Abre proposta de instrução pendente (sem clique) e encerra a sessão.
        let prop_resp = rpc_roundtrip(
            &mut r,
            &mut w,
            json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": {
                    "name": PROPOR_INSTRUCAO_SESSAO_ID,
                    "arguments": { "sessao_id": sessao_id, "instrucao": "Aguardando clique" }
                }
            }),
        )
        .await;
        assert_eq!(prop_resp["result"]["isError"], false);
        assert!(delegacao.pendente.load(Ordering::SeqCst));

        let enc_resp = rpc_roundtrip(
            &mut r,
            &mut w,
            json!({
                "jsonrpc": "2.0",
                "id": 3,
                "method": "tools/call",
                "params": {
                    "name": ENCERRAR_SESSAO_AGENTE_ID,
                    "arguments": { "sessao_id": sessao_id }
                }
            }),
        )
        .await;
        assert_eq!(enc_resp["result"]["isError"], false);
        assert_eq!(
            quadro_encerrados.lock().unwrap().as_slice(),
            [("quadro-1".to_string(), true)]
        );

        // 3) Aprovação pendente foi cancelada imediatamente e lock liberado.
        tokio::time::timeout(Duration::from_secs(2), async {
            while delegacao.pendente.load(Ordering::SeqCst)
                || !eventos.lock().unwrap().iter().any(|ev| {
                    ev.acao == Some(DelegacaoAcao::Instrucao)
                        && ev.status == DelegacaoStatus::Cancelled
                        && ev.sessao_id.as_deref() == Some(sessao_id.as_str())
                })
            {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();

        // 4) Evento de encerramento usa proposta_id novo, status Started e acao Encerrar.
        let evs = eventos.lock().unwrap();
        let close_ev = evs
            .iter()
            .find(|ev| ev.acao == Some(DelegacaoAcao::Encerrar))
            .expect("evento de encerramento emitido");
        assert_ne!(close_ev.proposta_id, snap.proposta_id);
        assert_eq!(close_ev.status, DelegacaoStatus::Started);
        assert_eq!(close_ev.sessao_id.as_deref(), Some(sessao_id.as_str()));

        handle.shutdown();
    }

    #[test]
    fn dispatch_rpc_request_enforces_server_side_scope_allowlist_static_guard() {
        let src = include_str!("mcp_server.rs").replace("\r\n", "\n");
        let prod = src.split("mod tests {").next().expect("bloco de produção");
        let dispatch_start = prod
            .find("async fn dispatch_rpc_request(")
            .expect("dispatch_rpc_request");
        let dispatch_body = &prod[dispatch_start..];

        assert!(
            dispatch_body.contains("McpClientScope::DelegacaoOnly"),
            "dispatch_rpc_request precisa restringir tools/list para McpClientScope::DelegacaoOnly"
        );
        let allow_pos = dispatch_body
            .find("sessao.scope.allows_tool(name)")
            .expect("verificação de allowlist em tools/call");
        let invoke_pos = dispatch_body
            .find("runtime\n                .invoke_tool(")
            .or_else(|| dispatch_body.find("runtime.invoke_tool("))
            .expect("chamada a runtime.invoke_tool");
        assert!(
            allow_pos < invoke_pos,
            "allowlist de escopo deve rodar antes de invocar MochiRuntime"
        );

        let deleg_start = prod
            .find("async fn handle_propor_delegacao(")
            .expect("handle_propor_delegacao");
        let deleg_body = &prod[deleg_start..dispatch_start];
        assert!(
            deleg_body.contains("risk: RiskLevel::High"),
            "propor_delegacao deve manter RiskLevel::High"
        );
        assert!(
            deleg_body.contains("allow_always: false"),
            "propor_delegacao deve manter allow_always: false"
        );
    }
}
