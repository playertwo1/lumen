//! NB4 (2ª parte): gerenciador em memória de sessões abertas de agentes (`claude`, `codex`, `agy`).
//!
//! - Mantém no máximo `MAX_SESSOES` sessões em memória (FIFO), sem gravar instrução nem resultado
//!   em claro em disco nem em logs.
//! - Monta argumentos de continuação/turno sem shell (`Command::new` direto via `launch::cli_program`).
//! - Guarda o handle do processo em execução para encerramento limpo sem processo órfão.

use std::collections::VecDeque;
use std::io::Read;
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex, OnceLock, PoisonError};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::launch::LaunchAgent;

pub const MAX_SESSOES: usize = 20;
pub const MAX_RESULTADO_CHARS: usize = 280;
const MAX_OUTPUT_BYTES: usize = 64 * 1024;
const MAX_CLI_SESSION_ID_LEN: usize = 128;
const TURN_TIMEOUT: Duration = Duration::from_secs(10 * 60);
const POLL_INTERVAL: Duration = Duration::from_millis(50);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgenteSessao {
    Claude,
    Codex,
    Agy,
}

impl AgenteSessao {
    pub fn from_str_id(raw: &str) -> Option<Self> {
        match raw.trim() {
            "claude" => Some(Self::Claude),
            "codex" => Some(Self::Codex),
            "agy" | "antigravity" => Some(Self::Agy),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Codex => "codex",
            Self::Agy => "agy",
        }
    }

    pub fn rotulo(self) -> &'static str {
        match self {
            Self::Claude => "Claude Code",
            Self::Codex => "Codex",
            Self::Agy => "Antigravity (agy)",
        }
    }

    pub fn to_launch_agent(self) -> LaunchAgent {
        match self {
            Self::Claude => LaunchAgent::Claude,
            Self::Codex => LaunchAgent::Codex,
            Self::Agy => LaunchAgent::Antigravity,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EstadoSessao {
    AguardandoInstrucao,
    Executando,
    Encerrada,
    Falhou,
}

/// Visão pública mínima de uma sessão (nunca expõe `pasta` nem `instrucao`/`tarefa` cruas).
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct SnapshotSessao {
    pub sessao_id: String,
    pub agente: String,
    pub proposta_id: String,
    pub estado: EstadoSessao,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ultimo_resultado: Option<String>,
    pub atualizada_em: i64,
}

/// Estado atômico do slot de processo de uma sessão.
///
/// Uma vez em `Closed`, o slot nunca aceita novos processos nem volta para `Idle`.
enum EstadoProcesso {
    Idle,
    Running(std::process::Child),
    Closed,
}

/// Slot sincronizado do processo filho ativo da sessão.
#[derive(Clone)]
pub struct SlotProcesso {
    inner: Arc<Mutex<EstadoProcesso>>,
}

enum ResultadoEspera {
    EmAndamento,
    Concluido(std::process::ExitStatus),
    Expirou(std::process::Child),
    Cancelado,
    Erro(String),
}

impl SlotProcesso {
    fn novo() -> Self {
        Self {
            inner: Arc::new(Mutex::new(EstadoProcesso::Idle)),
        }
    }

    fn esta_fechado(&self) -> bool {
        let slot = self.inner.lock().unwrap_or_else(PoisonError::into_inner);
        matches!(*slot, EstadoProcesso::Closed)
    }

    /// Instala o processo recém-iniciado se o slot não tiver sido fechado.
    /// Se o slot já estiver em `Closed`, devolve `Err(child)` para o chamador encerrar imediatamente.
    fn instalar(&self, child: std::process::Child) -> Result<(), std::process::Child> {
        let mut slot = self.inner.lock().unwrap_or_else(PoisonError::into_inner);
        if matches!(*slot, EstadoProcesso::Closed) {
            return Err(child);
        }
        let anterior = std::mem::replace(&mut *slot, EstadoProcesso::Running(child));
        drop(slot);
        if let EstadoProcesso::Running(mut prev) = anterior {
            let _ = prev.kill();
            let _ = prev.wait();
        }
        Ok(())
    }

    /// Transiciona atomicamente para `Closed` e devolve o processo em execução, se houver.
    fn fechar(&self) -> Option<std::process::Child> {
        let mut slot = self.inner.lock().unwrap_or_else(PoisonError::into_inner);
        match std::mem::replace(&mut *slot, EstadoProcesso::Closed) {
            EstadoProcesso::Running(child) => Some(child),
            EstadoProcesso::Idle | EstadoProcesso::Closed => None,
        }
    }

    fn tentar_esperar(&self, expirou: bool) -> ResultadoEspera {
        let mut slot = self.inner.lock().unwrap_or_else(PoisonError::into_inner);
        match &mut *slot {
            EstadoProcesso::Closed | EstadoProcesso::Idle => ResultadoEspera::Cancelado,
            EstadoProcesso::Running(child) => match child.try_wait() {
                Ok(Some(status)) => {
                    *slot = EstadoProcesso::Idle;
                    ResultadoEspera::Concluido(status)
                }
                Ok(None) => {
                    if expirou {
                        match std::mem::replace(&mut *slot, EstadoProcesso::Idle) {
                            EstadoProcesso::Running(c) => ResultadoEspera::Expirou(c),
                            _ => ResultadoEspera::Cancelado,
                        }
                    } else {
                        ResultadoEspera::EmAndamento
                    }
                }
                Err(e) => {
                    *slot = EstadoProcesso::Idle;
                    ResultadoEspera::Erro(e.to_string())
                }
            },
        }
    }
}

/// Dados internos necessários para disparar o próximo turno fora do lock do gerenciador.
#[derive(Clone)]
pub struct TurnoPreparado {
    #[cfg_attr(not(test), allow(dead_code))]
    pub sessao_id: String,
    pub agente: AgenteSessao,
    pub pasta: String,
    pub cli_session_id: Option<String>,
    pub processo: SlotProcesso,
}

/// Resultado retornado pela execução de um turno no CLI.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ResultadoTurno {
    pub ok: bool,
    pub cancelado: bool,
    pub resumo: String,
    pub cli_session_id: Option<String>,
}

struct RegistroSessao {
    sessao_id: String,
    agente: AgenteSessao,
    pasta: String,
    proposta_id: String,
    cli_session_id: Option<String>,
    quadro_id: Option<String>,
    estado: EstadoSessao,
    ultimo_resultado: Option<String>,
    atualizada_em: i64,
    processo: SlotProcesso,
}

impl RegistroSessao {
    fn snapshot(&self) -> SnapshotSessao {
        SnapshotSessao {
            sessao_id: self.sessao_id.clone(),
            agente: self.agente.as_str().to_string(),
            proposta_id: self.proposta_id.clone(),
            estado: self.estado,
            ultimo_resultado: self.ultimo_resultado.clone(),
            atualizada_em: self.atualizada_em,
        }
    }
}

#[derive(Default)]
struct EstadoGerenciador {
    next_id: u64,
    sessoes: VecDeque<RegistroSessao>,
}

type LookupSessaoFn = Arc<dyn Fn(&str) -> Option<String> + Send + Sync>;

#[derive(Clone, Default)]
pub struct GerenciadorSessoes {
    inner: Arc<Mutex<EstadoGerenciador>>,
    lookup_sessao: Option<LookupSessaoFn>,
}

fn agora_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Valida um identificador de sessão retornado por um CLI antes de usá-lo em argumentos.
pub fn validar_cli_session_id(id: &str) -> Option<String> {
    let trimmed = id.trim();
    if trimmed.is_empty()
        || trimmed.len() > MAX_CLI_SESSION_ID_LEN
        || trimmed.starts_with('-')
        || trimmed.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return None;
    }
    Some(trimmed.to_string())
}

/// Remove caracteres de controle, compacta espaços e trunca o texto para resumo/nota curta.
pub fn sanitizar_resultado(raw: &str, max_chars: usize) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    let collapsed = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.is_empty() {
        return "(sem saída)".to_string();
    }
    if max_chars == 0 {
        return String::new();
    }
    let count = collapsed.chars().count();
    if count <= max_chars {
        return collapsed;
    }
    if max_chars == 1 {
        return "…".to_string();
    }
    let mut out: String = collapsed.chars().take(max_chars - 1).collect();
    out.push('…');
    out
}

/// Monta os argumentos de continuação/turno para `claude`, `codex` e `agy` sem shell.
/// A instrução sempre entra como um único argumento literal validado por `delegar::validar_pedido`.
pub fn montar_args_turno(
    agente: AgenteSessao,
    cli_session_id: Option<&str>,
    instrucao: &str,
) -> Result<Vec<String>, String> {
    let texto = crate::delegar::validar_pedido(instrucao).map_err(|e| e.to_string())?;
    let sid = cli_session_id.and_then(validar_cli_session_id);
    let mut args = Vec::new();
    match agente {
        AgenteSessao::Claude => {
            if let Some(id) = sid {
                args.extend(["--resume".to_string(), id]);
            }
            args.extend([
                "--output-format".to_string(),
                "json".to_string(),
                "-p".to_string(),
                texto,
            ]);
        }
        AgenteSessao::Codex => {
            args.push("exec".to_string());
            if let Some(id) = sid {
                args.extend(["resume".to_string(), id]);
            }
            args.extend(["--json".to_string(), texto]);
        }
        AgenteSessao::Agy => {
            if let Some(id) = sid {
                args.extend(["--resume".to_string(), id]);
            }
            args.extend(["-p".to_string(), texto]);
        }
    }
    Ok(args)
}

fn encerrar_processo(slot: &SlotProcesso) {
    if let Some(mut child) = slot.fechar() {
        let _ = child.kill();
        let _ = child.wait();
    }
}

fn ler_pipe_limitado<R: Read>(mut reader: R) -> Vec<u8> {
    let mut buf = Vec::new();
    let mut chunk = [0u8; 4096];
    loop {
        match reader.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                if buf.len() < MAX_OUTPUT_BYTES {
                    let take = n.min(MAX_OUTPUT_BYTES - buf.len());
                    buf.extend_from_slice(&chunk[..take]);
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => break,
        }
    }
    buf
}

struct CapturaStdout {
    bytes: Vec<u8>,
    streamed_session_id: Option<String>,
}

const STREAM_OVERLAP_BYTES: usize = 256;

/// Procura `"session_id":"..."` ou `"thread_id":"..."` em uma fatia de bytes UTF-8/JSON,
/// sem alocar memória além do ID validado.
fn extrair_id_json_em_slice(haystack: &[u8]) -> Option<String> {
    let mut ultimo: Option<String> = None;
    for chave in [b"\"session_id\"".as_slice(), b"\"thread_id\"".as_slice()] {
        let mut offset = 0usize;
        while offset + chave.len() <= haystack.len() {
            let Some(rel) = haystack[offset..]
                .windows(chave.len())
                .position(|w| w == chave)
            else {
                break;
            };
            let mut idx = offset + rel + chave.len();
            while idx < haystack.len() && haystack[idx].is_ascii_whitespace() {
                idx += 1;
            }
            if idx >= haystack.len() || haystack[idx] != b':' {
                offset = offset + rel + chave.len();
                continue;
            }
            idx += 1;
            while idx < haystack.len() && haystack[idx].is_ascii_whitespace() {
                idx += 1;
            }
            if idx >= haystack.len() || haystack[idx] != b'"' {
                offset = idx;
                continue;
            }
            idx += 1;
            let start = idx;
            let limit = (start + MAX_CLI_SESSION_ID_LEN).min(haystack.len());
            let mut escaped = false;
            let mut end = None;
            while idx < limit {
                match haystack[idx] {
                    b'\\' => {
                        escaped = true;
                        break;
                    }
                    b'"' => {
                        end = Some(idx);
                        break;
                    }
                    _ => idx += 1,
                }
            }
            if !escaped {
                if let Some(end_idx) = end {
                    if let Ok(raw) = std::str::from_utf8(&haystack[start..end_idx]) {
                        if let Some(valid) = validar_cli_session_id(raw) {
                            ultimo = Some(valid);
                        }
                    }
                }
            }
            offset = idx.saturating_add(1);
        }
    }
    ultimo
}

/// Lê stdout até EOF mantendo no máximo `MAX_OUTPUT_BYTES` no buffer e drenando o restante.
/// Se a saída ultrapassar `MAX_OUTPUT_BYTES`, inspeciona uma janela deslizante fixa na pilha
/// para ainda recuperar `session_id`/`thread_id` sem crescimento ilimitado de memória.
fn ler_pipe_stdout<R: Read>(mut reader: R) -> CapturaStdout {
    let mut bytes = Vec::new();
    let mut chunk = [0u8; 4096];
    let mut overlap = [0u8; STREAM_OVERLAP_BYTES];
    let mut overlap_len = 0usize;
    let mut janela = [0u8; STREAM_OVERLAP_BYTES + 4096];
    let mut streamed_session_id: Option<String> = None;

    loop {
        match reader.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                let excedeu = bytes.len() + n > MAX_OUTPUT_BYTES;
                if bytes.len() < MAX_OUTPUT_BYTES {
                    let take = n.min(MAX_OUTPUT_BYTES - bytes.len());
                    bytes.extend_from_slice(&chunk[..take]);
                }
                if excedeu {
                    let total = overlap_len + n;
                    janela[..overlap_len].copy_from_slice(&overlap[..overlap_len]);
                    janela[overlap_len..total].copy_from_slice(&chunk[..n]);
                    if let Some(found) = extrair_id_json_em_slice(&janela[..total]) {
                        streamed_session_id = Some(found);
                    }
                }
                let keep = (overlap_len + n).min(STREAM_OVERLAP_BYTES);
                if n >= STREAM_OVERLAP_BYTES {
                    overlap.copy_from_slice(&chunk[n - STREAM_OVERLAP_BYTES..n]);
                } else {
                    let from_old = keep - n;
                    if from_old > 0 {
                        overlap.copy_within(overlap_len - from_old..overlap_len, 0);
                    }
                    overlap[from_old..keep].copy_from_slice(&chunk[..n]);
                }
                overlap_len = keep;
            }
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => break,
        }
    }

    CapturaStdout {
        bytes,
        streamed_session_id,
    }
}

#[derive(Debug, Default, PartialEq, Eq)]
struct SaidaEstruturada {
    cli_session_id: Option<String>,
    texto: Option<String>,
    is_error: bool,
}

fn ultimo_objeto_json(text: &str) -> Option<serde_json::Value> {
    if let Ok(v @ serde_json::Value::Object(_)) =
        serde_json::from_str::<serde_json::Value>(text.trim())
    {
        return Some(v);
    }
    let start = text.rfind("\n{")?;
    match serde_json::from_str::<serde_json::Value>(text[start + 1..].trim()) {
        Ok(v @ serde_json::Value::Object(_)) => Some(v),
        _ => None,
    }
}

fn extrair_saida_estruturada(
    agente: AgenteSessao,
    stdout_text: &str,
    streamed_session_id: Option<&str>,
) -> SaidaEstruturada {
    let fallback_sid = streamed_session_id.and_then(validar_cli_session_id);
    match agente {
        AgenteSessao::Claude => {
            if let Some(obj) = ultimo_objeto_json(stdout_text) {
                let cli_session_id = obj
                    .get("session_id")
                    .and_then(serde_json::Value::as_str)
                    .and_then(validar_cli_session_id)
                    .or(fallback_sid);
                let is_error = obj
                    .get("is_error")
                    .and_then(serde_json::Value::as_bool)
                    .unwrap_or(false);
                let texto = obj
                    .get("result")
                    .and_then(serde_json::Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(String::from);
                return SaidaEstruturada {
                    cli_session_id,
                    texto,
                    is_error,
                };
            }
            SaidaEstruturada {
                cli_session_id: fallback_sid
                    .or_else(|| extrair_id_json_em_slice(stdout_text.as_bytes())),
                texto: None,
                is_error: false,
            }
        }
        AgenteSessao::Codex => {
            let mut saw_event = false;
            let mut cli_session_id: Option<String> = None;
            let mut last_message: Option<String> = None;
            let mut last_error: Option<String> = None;
            for line in stdout_text.lines() {
                let Ok(event) = serde_json::from_str::<serde_json::Value>(line) else {
                    continue;
                };
                if !event.is_object() {
                    continue;
                }
                saw_event = true;
                if let Some(sid) = event
                    .get("thread_id")
                    .or_else(|| event.get("session_id"))
                    .and_then(serde_json::Value::as_str)
                    .and_then(validar_cli_session_id)
                {
                    cli_session_id = Some(sid);
                }
                match event.get("type").and_then(serde_json::Value::as_str) {
                    Some("item.completed")
                        if event
                            .get("item")
                            .and_then(|i| i.get("type"))
                            .and_then(serde_json::Value::as_str)
                            == Some("agent_message") =>
                    {
                        if let Some(text) = event
                            .get("item")
                            .and_then(|i| i.get("text"))
                            .and_then(serde_json::Value::as_str)
                            .map(str::trim)
                            .filter(|t| !t.is_empty())
                        {
                            last_message = Some(text.to_string());
                        }
                    }
                    Some("turn.failed") => {
                        if let Some(msg) = event
                            .get("error")
                            .and_then(|e| e.get("message"))
                            .and_then(serde_json::Value::as_str)
                            .map(str::trim)
                            .filter(|m| !m.is_empty())
                        {
                            last_error = Some(msg.to_string());
                        }
                    }
                    Some("error") => {
                        if let Some(msg) = event
                            .get("message")
                            .and_then(serde_json::Value::as_str)
                            .map(str::trim)
                            .filter(|m| !m.is_empty())
                        {
                            last_error = Some(msg.to_string());
                        }
                    }
                    _ => {}
                }
            }
            if saw_event {
                let is_error = last_message.is_none() && last_error.is_some();
                let texto = last_message.or(last_error);
                return SaidaEstruturada {
                    cli_session_id: cli_session_id.or(fallback_sid),
                    texto,
                    is_error,
                };
            }
            SaidaEstruturada {
                cli_session_id: fallback_sid,
                texto: None,
                is_error: false,
            }
        }
        AgenteSessao::Agy => {
            if let Some(obj) = ultimo_objeto_json(stdout_text) {
                let cli_session_id = obj
                    .get("session_id")
                    .and_then(serde_json::Value::as_str)
                    .and_then(validar_cli_session_id)
                    .or(fallback_sid);
                let texto = obj
                    .get("response")
                    .or_else(|| obj.get("result"))
                    .and_then(serde_json::Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(String::from);
                return SaidaEstruturada {
                    cli_session_id,
                    texto,
                    is_error: false,
                };
            }
            SaidaEstruturada {
                cli_session_id: fallback_sid,
                texto: None,
                is_error: false,
            }
        }
    }
}

fn resultado_cancelado() -> ResultadoTurno {
    ResultadoTurno {
        ok: false,
        cancelado: true,
        resumo: "sessão encerrada durante o turno".to_string(),
        cli_session_id: None,
    }
}

fn executar_comando_turno(
    turno: &TurnoPreparado,
    mut cmd: Command,
    on_after_spawn: Option<&dyn Fn()>,
) -> ResultadoTurno {
    if turno.processo.esta_fechado() {
        return resultado_cancelado();
    }

    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            return ResultadoTurno {
                ok: false,
                cancelado: false,
                resumo: sanitizar_resultado(
                    &format!("não foi possível executar {}: {e}", turno.agente.rotulo()),
                    MAX_RESULTADO_CHARS,
                ),
                cli_session_id: None,
            };
        }
    };
    crate::platform::job::adopt_std(&child);

    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();
    let stdout_task = stdout_pipe.map(|r| std::thread::spawn(move || ler_pipe_stdout(r)));
    let stderr_task = stderr_pipe.map(|r| std::thread::spawn(move || ler_pipe_limitado(r)));

    if let Some(hook) = on_after_spawn {
        hook();
    }

    if let Err(mut child) = turno.processo.instalar(child) {
        let _ = child.kill();
        let _ = child.wait();
        if let Some(h) = stdout_task {
            let _ = h.join();
        }
        if let Some(h) = stderr_task {
            let _ = h.join();
        }
        return resultado_cancelado();
    }

    let deadline = Instant::now() + TURN_TIMEOUT;
    let mut exit_status: Option<std::process::ExitStatus> = None;
    let mut cancelado = false;
    let mut erro_espera: Option<String> = None;

    loop {
        let expirou = Instant::now() >= deadline;
        match turno.processo.tentar_esperar(expirou) {
            ResultadoEspera::Cancelado => {
                cancelado = true;
                break;
            }
            ResultadoEspera::Concluido(status) => {
                exit_status = Some(status);
                break;
            }
            ResultadoEspera::Expirou(mut child) => {
                let _ = child.kill();
                let _ = child.wait();
                break;
            }
            ResultadoEspera::Erro(err) => {
                erro_espera = Some(err);
                break;
            }
            ResultadoEspera::EmAndamento => {
                std::thread::sleep(POLL_INTERVAL);
            }
        }
    }

    let stdout_cap = stdout_task
        .and_then(|h| h.join().ok())
        .unwrap_or(CapturaStdout {
            bytes: Vec::new(),
            streamed_session_id: None,
        });
    let stderr_bytes = stderr_task.and_then(|h| h.join().ok()).unwrap_or_default();

    if cancelado {
        return resultado_cancelado();
    }
    if let Some(err) = erro_espera {
        return ResultadoTurno {
            ok: false,
            cancelado: false,
            resumo: sanitizar_resultado(
                &format!("falha ao aguardar CLI: {err}"),
                MAX_RESULTADO_CHARS,
            ),
            cli_session_id: None,
        };
    }
    let Some(status) = exit_status else {
        return ResultadoTurno {
            ok: false,
            cancelado: false,
            resumo: "tempo esgotado ao aguardar o turno".to_string(),
            cli_session_id: None,
        };
    };

    let stdout_text = String::from_utf8_lossy(&stdout_cap.bytes);
    let stderr_text = String::from_utf8_lossy(&stderr_bytes);
    let estruturada = extrair_saida_estruturada(
        turno.agente,
        stdout_text.as_ref(),
        stdout_cap.streamed_session_id.as_deref(),
    );
    let ok = status.success() && !estruturada.is_error;
    let raw: &str = if let Some(ref texto) = estruturada.texto {
        texto.as_str()
    } else if ok {
        if stdout_text.trim().is_empty() {
            stderr_text.as_ref()
        } else {
            stdout_text.as_ref()
        }
    } else if stderr_text.trim().is_empty() {
        stdout_text.as_ref()
    } else {
        stderr_text.as_ref()
    };
    let resumo = if !ok && raw.trim().is_empty() {
        format!(
            "CLI encerrou com código {}",
            status
                .code()
                .map(|c| c.to_string())
                .unwrap_or_else(|| "desconhecido".into())
        )
    } else {
        sanitizar_resultado(raw, MAX_RESULTADO_CHARS)
    };
    ResultadoTurno {
        ok,
        cancelado: false,
        resumo,
        cli_session_id: estruturada.cli_session_id,
    }
}

#[cfg(test)]
pub(crate) fn executar_comando_para_teste(turno: &TurnoPreparado, cmd: Command) -> ResultadoTurno {
    executar_comando_turno(turno, cmd, None)
}

/// Executa um turno direto via `Command::new` (sem shell), monitorando encerramento limpo e timeout.
pub fn executar_turno_cli(turno: &TurnoPreparado, instrucao: &str) -> ResultadoTurno {
    if turno.processo.esta_fechado() {
        return resultado_cancelado();
    }
    let Some((program, prefix_args)) = crate::launch::cli_program(turno.agente.to_launch_agent())
    else {
        return ResultadoTurno {
            ok: false,
            cancelado: false,
            resumo: sanitizar_resultado(
                &format!(
                    "{} não está instalado neste computador.",
                    turno.agente.rotulo()
                ),
                MAX_RESULTADO_CHARS,
            ),
            cli_session_id: None,
        };
    };
    let turn_args =
        match montar_args_turno(turno.agente, turno.cli_session_id.as_deref(), instrucao) {
            Ok(a) => a,
            Err(e) => {
                return ResultadoTurno {
                    ok: false,
                    cancelado: false,
                    resumo: sanitizar_resultado(&e, MAX_RESULTADO_CHARS),
                    cli_session_id: None,
                };
            }
        };

    let mut cmd = Command::new(&program);
    cmd.args(prefix_args)
        .args(turn_args)
        .current_dir(&turno.pasta)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    crate::platform::no_console(&mut cmd);

    executar_comando_turno(turno, cmd, None)
}

impl GerenciadorSessoes {
    #[cfg(test)]
    pub(crate) fn com_lookup_sessao(
        lookup: impl Fn(&str) -> Option<String> + Send + Sync + 'static,
    ) -> Self {
        Self {
            inner: Arc::new(Mutex::new(EstadoGerenciador::default())),
            lookup_sessao: Some(Arc::new(lookup)),
        }
    }

    fn resolver_cli_session_id(&self, quadro_id: Option<&str>) -> Option<String> {
        let qid = quadro_id?.trim();
        if qid.is_empty() {
            return None;
        }
        let bruto = if let Some(ref lookup) = self.lookup_sessao {
            lookup(qid)
        } else {
            crate::delegar_quadro::destino(qid).and_then(|(sessao, _)| sessao)
        };
        bruto.and_then(|id| validar_cli_session_id(&id))
    }

    pub fn registrar(
        &self,
        agente_raw: &str,
        pasta: &str,
        proposta_id: &str,
        quadro_id: Option<String>,
    ) -> Result<SnapshotSessao, String> {
        let agente = AgenteSessao::from_str_id(agente_raw)
            .ok_or_else(|| "agente inválido para sessão.".to_string())?;
        let cli_session_id = self.resolver_cli_session_id(quadro_id.as_deref());
        let mut evicted: Vec<SlotProcesso> = Vec::new();
        let snap = {
            let mut guard = self.inner.lock().unwrap_or_else(PoisonError::into_inner);
            guard.next_id += 1;
            let sessao_id = format!("ses-{}", guard.next_id);
            let reg = RegistroSessao {
                sessao_id,
                agente,
                pasta: pasta.to_string(),
                proposta_id: proposta_id.to_string(),
                cli_session_id,
                quadro_id,
                estado: EstadoSessao::AguardandoInstrucao,
                ultimo_resultado: None,
                atualizada_em: agora_ms(),
                processo: SlotProcesso::novo(),
            };
            let snap = reg.snapshot();
            guard.sessoes.push_back(reg);
            while guard.sessoes.len() > MAX_SESSOES {
                if let Some(old) = guard.sessoes.pop_front() {
                    evicted.push(old.processo);
                }
            }
            snap
        };
        for slot in evicted {
            encerrar_processo(&slot);
        }
        Ok(snap)
    }

    pub fn snapshot(&self, sessao_id: &str) -> Option<SnapshotSessao> {
        let guard = self.inner.lock().unwrap_or_else(PoisonError::into_inner);
        guard
            .sessoes
            .iter()
            .find(|s| s.sessao_id == sessao_id)
            .map(RegistroSessao::snapshot)
    }

    pub fn pasta(&self, sessao_id: &str) -> Option<String> {
        let guard = self.inner.lock().unwrap_or_else(PoisonError::into_inner);
        guard
            .sessoes
            .iter()
            .find(|s| s.sessao_id == sessao_id)
            .map(|s| s.pasta.clone())
    }

    pub fn validar_para_instrucao(&self, sessao_id: &str) -> Result<SnapshotSessao, String> {
        let guard = self.inner.lock().unwrap_or_else(PoisonError::into_inner);
        let Some(reg) = guard.sessoes.iter().find(|s| s.sessao_id == sessao_id) else {
            return Err("sessao_id não encontrado.".to_string());
        };
        match reg.estado {
            EstadoSessao::Encerrada => Err("a sessão já foi encerrada.".to_string()),
            EstadoSessao::Executando => {
                Err("a sessão já está executando outra instrução.".to_string())
            }
            EstadoSessao::AguardandoInstrucao | EstadoSessao::Falhou => Ok(reg.snapshot()),
        }
    }

    pub fn preparar_turno(&self, sessao_id: &str) -> Result<TurnoPreparado, String> {
        let (mut turno, quadro_id) = {
            let mut guard = self.inner.lock().unwrap_or_else(PoisonError::into_inner);
            let Some(reg) = guard.sessoes.iter_mut().find(|s| s.sessao_id == sessao_id) else {
                return Err("sessao_id não encontrado.".to_string());
            };
            match reg.estado {
                EstadoSessao::Encerrada => return Err("a sessão já foi encerrada.".to_string()),
                EstadoSessao::Executando => {
                    return Err("a sessão já está executando outra instrução.".to_string());
                }
                EstadoSessao::AguardandoInstrucao | EstadoSessao::Falhou => {}
            }
            reg.estado = EstadoSessao::Executando;
            reg.atualizada_em = agora_ms();
            (
                TurnoPreparado {
                    sessao_id: reg.sessao_id.clone(),
                    agente: reg.agente,
                    pasta: reg.pasta.clone(),
                    cli_session_id: reg.cli_session_id.clone(),
                    processo: reg.processo.clone(),
                },
                reg.quadro_id.clone(),
            )
        };
        if turno.cli_session_id.is_none() {
            if let Some(resolved) = self.resolver_cli_session_id(quadro_id.as_deref()) {
                let mut guard = self.inner.lock().unwrap_or_else(PoisonError::into_inner);
                if let Some(reg) = guard.sessoes.iter_mut().find(|s| s.sessao_id == sessao_id) {
                    if reg.estado != EstadoSessao::Encerrada && reg.cli_session_id.is_none() {
                        reg.cli_session_id = Some(resolved.clone());
                    }
                }
                turno.cli_session_id = Some(resolved);
            }
        }
        Ok(turno)
    }

    pub fn finalizar_turno(
        &self,
        sessao_id: &str,
        resultado: &ResultadoTurno,
    ) -> Option<SnapshotSessao> {
        let mut guard = self.inner.lock().unwrap_or_else(PoisonError::into_inner);
        let reg = guard
            .sessoes
            .iter_mut()
            .find(|s| s.sessao_id == sessao_id)?;
        // Nunca sobrescreve um encerramento explícito feito durante a execução.
        if reg.estado == EstadoSessao::Encerrada {
            return Some(reg.snapshot());
        }
        if let Some(ref sid) = resultado.cli_session_id {
            if let Some(valid) = validar_cli_session_id(sid) {
                reg.cli_session_id = Some(valid);
            }
        }
        reg.ultimo_resultado = Some(sanitizar_resultado(&resultado.resumo, MAX_RESULTADO_CHARS));
        reg.estado = if resultado.ok {
            EstadoSessao::AguardandoInstrucao
        } else {
            EstadoSessao::Falhou
        };
        reg.atualizada_em = agora_ms();
        Some(reg.snapshot())
    }

    /// Encerra a sessão, mata processo ativo se houver e devolve `(snapshot, transicionou, quadro_id)`.
    pub fn encerrar(
        &self,
        sessao_id: &str,
    ) -> Result<(SnapshotSessao, bool, Option<String>), String> {
        let (snap, transicionou, quadro_id, proc_slot) = {
            let mut guard = self.inner.lock().unwrap_or_else(PoisonError::into_inner);
            let Some(reg) = guard.sessoes.iter_mut().find(|s| s.sessao_id == sessao_id) else {
                return Err("sessao_id não encontrado.".to_string());
            };
            let transicionou = reg.estado != EstadoSessao::Encerrada;
            reg.estado = EstadoSessao::Encerrada;
            reg.atualizada_em = agora_ms();
            (
                reg.snapshot(),
                transicionou,
                reg.quadro_id.clone(),
                reg.processo.clone(),
            )
        };
        encerrar_processo(&proc_slot);
        Ok((snap, transicionou, quadro_id))
    }

    pub fn encerrar_todas(&self) {
        let slots: Vec<SlotProcesso> = {
            let mut guard = self.inner.lock().unwrap_or_else(PoisonError::into_inner);
            let agora = agora_ms();
            guard
                .sessoes
                .iter_mut()
                .map(|reg| {
                    reg.estado = EstadoSessao::Encerrada;
                    reg.atualizada_em = agora;
                    reg.processo.clone()
                })
                .collect()
        };
        for slot in slots {
            encerrar_processo(&slot);
        }
    }
}

pub fn global() -> &'static GerenciadorSessoes {
    static GLOBAL: OnceLock<GerenciadorSessoes> = OnceLock::new();
    GLOBAL.get_or_init(GerenciadorSessoes::default)
}

pub fn shutdown_all() {
    global().encerrar_todas();
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::sync::atomic::{AtomicBool, Ordering};

    fn comando_dormir() -> Command {
        #[cfg(windows)]
        {
            let mut cmd = Command::new("ping");
            cmd.args(["-n", "60", "127.0.0.1"])
                .stdout(Stdio::piped())
                .stderr(Stdio::piped());
            cmd
        }
        #[cfg(not(windows))]
        {
            let mut cmd = Command::new("sleep");
            cmd.arg("60").stdout(Stdio::piped()).stderr(Stdio::piped());
            cmd
        }
    }

    fn comando_emitir_arquivos(
        stdout_file: &std::path::Path,
        stderr_file: Option<&std::path::Path>,
    ) -> Command {
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            let mut cmd = Command::new("cmd");
            let script = if let Some(err) = stderr_file {
                format!(
                    "\"type \"{}\" & type \"{}\" 1>&2\"",
                    stdout_file.display(),
                    err.display()
                )
            } else {
                format!("\"type \"{}\"\"", stdout_file.display())
            };
            cmd.arg("/C")
                .raw_arg(script)
                .stdout(Stdio::piped())
                .stderr(Stdio::piped());
            cmd
        }
        #[cfg(not(windows))]
        {
            let mut cmd = Command::new("sh");
            if let Some(err) = stderr_file {
                cmd.args(["-c", "cat \"$1\"; cat \"$2\" >&2", "_"])
                    .arg(stdout_file)
                    .arg(err);
            } else {
                cmd.args(["-c", "cat \"$1\"", "_"]).arg(stdout_file);
            }
            cmd.stdout(Stdio::piped()).stderr(Stdio::piped());
            cmd
        }
    }

    #[test]
    fn montar_args_turno_sem_shell_para_claude_codex_e_agy() {
        let instrucao = "Explique \"x\"; & | ^ %PATH% $(id) `z`\nsegunda linha";
        assert_eq!(
            montar_args_turno(AgenteSessao::Claude, None, instrucao).unwrap(),
            vec!["--output-format", "json", "-p", instrucao]
        );
        assert_eq!(
            montar_args_turno(AgenteSessao::Claude, Some("sid-123"), instrucao).unwrap(),
            vec![
                "--resume",
                "sid-123",
                "--output-format",
                "json",
                "-p",
                instrucao
            ]
        );
        assert_eq!(
            montar_args_turno(AgenteSessao::Codex, None, instrucao).unwrap(),
            vec!["exec", "--json", instrucao]
        );
        assert_eq!(
            montar_args_turno(AgenteSessao::Codex, Some("sid-456"), instrucao).unwrap(),
            vec!["exec", "resume", "sid-456", "--json", instrucao]
        );
        assert_eq!(
            montar_args_turno(AgenteSessao::Agy, None, instrucao).unwrap(),
            vec!["-p", instrucao]
        );
        assert_eq!(
            montar_args_turno(AgenteSessao::Agy, Some("sid-789"), instrucao).unwrap(),
            vec!["--resume", "sid-789", "-p", instrucao]
        );

        // Um session_id hostil (começando com `-` ou com espaço) é ignorado, nunca vira flag.
        assert_eq!(
            montar_args_turno(
                AgenteSessao::Claude,
                Some("--dangerously-skip-permissions"),
                "ok"
            )
            .unwrap(),
            vec!["--output-format", "json", "-p", "ok"]
        );
        assert_eq!(
            montar_args_turno(AgenteSessao::Codex, Some("id com espaco"), "ok").unwrap(),
            vec!["exec", "--json", "ok"]
        );

        // Instrução hostil continua recusada por delegar::validar_pedido.
        for ruim in ["", "   ", "--flag", "/cmd", "!shell", "#mem", "a\0b"] {
            assert!(montar_args_turno(AgenteSessao::Claude, None, ruim).is_err());
        }
    }

    #[test]
    fn sanitizar_resultado_limpa_controle_e_trunca() {
        assert_eq!(sanitizar_resultado("  \n\t  ", 50), "(sem saída)");
        assert_eq!(
            sanitizar_resultado("Linha 1\r\n\u{0007}  linha\t2", 50),
            "Linha 1 linha 2"
        );
        let longo = "a".repeat(300);
        let out = sanitizar_resultado(&longo, 20);
        assert_eq!(out.chars().count(), 20);
        assert!(out.ends_with('…'));
    }

    #[test]
    fn gerenciador_limita_capacidade_e_recusa_apos_encerrar() {
        let g = GerenciadorSessoes::default();
        for i in 1..=(MAX_SESSOES + 3) {
            let snap = g
                .registrar("codex", "C:\\sintetico\\repo", &format!("prop-{i}"), None)
                .unwrap();
            assert_eq!(snap.sessao_id, format!("ses-{i}"));
            assert_eq!(snap.estado, EstadoSessao::AguardandoInstrucao);
        }
        assert!(g.snapshot("ses-1").is_none());
        assert!(g.snapshot("ses-3").is_none());
        assert!(g.snapshot("ses-4").is_some());

        let id = format!("ses-{}", MAX_SESSOES + 3);
        let turno = g.preparar_turno(&id).unwrap();
        assert_eq!(g.snapshot(&id).unwrap().estado, EstadoSessao::Executando);
        assert!(g.validar_para_instrucao(&id).is_err());

        // Encerrar durante execução prevalece sobre finalizar_turno atrasado.
        let (enc, mudou, _) = g.encerrar(&id).unwrap();
        assert!(mudou);
        assert_eq!(enc.estado, EstadoSessao::Encerrada);
        let snap_pos = g
            .finalizar_turno(
                &turno.sessao_id,
                &ResultadoTurno {
                    ok: true,
                    cancelado: false,
                    resumo: "tardio".into(),
                    cli_session_id: None,
                },
            )
            .unwrap();
        assert_eq!(snap_pos.estado, EstadoSessao::Encerrada);
        assert!(g.validar_para_instrucao(&id).is_err());
        assert!(g.preparar_turno(&id).is_err());

        // Segunda chamada de encerrar é idempotente com transicionou=false.
        let (_, mudou2, _) = g.encerrar(&id).unwrap();
        assert!(!mudou2);
    }

    #[test]
    fn snapshot_nao_expoe_pasta_nem_instrucao_nem_cli_session_id() {
        let g = GerenciadorSessoes::com_lookup_sessao(|_| Some("sid-secreto-999".into()));
        let snap = g
            .registrar(
                "agy",
                "C:\\sintetico\\segredo-pasta",
                "prop-1",
                Some("sessao-abc".into()),
            )
            .unwrap();
        let json = serde_json::to_string(&snap).unwrap();
        assert!(!json.contains("segredo-pasta"));
        assert!(!json.contains("pasta"));
        assert!(!json.contains("tarefa"));
        assert!(!json.contains("sid-secreto-999"));
        assert!(!json.contains("cli_session_id"));
    }

    #[test]
    fn resolve_cli_session_id_no_registro_e_no_preparar_turno_rejeitando_hostil() {
        let disponivel = Arc::new(Mutex::new(None::<String>));
        let disp_c = Arc::clone(&disponivel);
        let g = GerenciadorSessoes::com_lookup_sessao(move |qid| {
            if qid == "sessao-quadro-1" {
                disp_c.lock().unwrap().clone()
            } else {
                None
            }
        });

        // 1) Hook ainda não chegou no registro -> cli_session_id fica None inicialmente.
        let snap = g
            .registrar(
                "claude",
                "C:\\sintetico\\repo",
                "prop-1",
                Some("sessao-quadro-1".into()),
            )
            .unwrap();

        // 2) Hook entrega um ID hostil -> rejeitado por validar_cli_session_id.
        *disponivel.lock().unwrap() = Some("--dangerously-skip-permissions".into());
        let turno1 = g.preparar_turno(&snap.sessao_id).unwrap();
        assert_eq!(turno1.cli_session_id, None);
        g.finalizar_turno(
            &snap.sessao_id,
            &ResultadoTurno {
                ok: true,
                cancelado: false,
                resumo: "ok".into(),
                cli_session_id: None,
            },
        );

        // 3) Hook liga um ID válido antes do próximo turno -> preparar_turno resolve e persiste.
        *disponivel.lock().unwrap() = Some("claude-hook-sid-42".into());
        let turno2 = g.preparar_turno(&snap.sessao_id).unwrap();
        assert_eq!(turno2.cli_session_id.as_deref(), Some("claude-hook-sid-42"));
        let args = montar_args_turno(
            turno2.agente,
            turno2.cli_session_id.as_deref(),
            "Rode os testes",
        )
        .unwrap();
        assert_eq!(
            args,
            vec![
                "--resume",
                "claude-hook-sid-42",
                "--output-format",
                "json",
                "-p",
                "Rode os testes"
            ]
        );

        // 4) Quando o hook já está ligado na hora do registrar, o primeiro turno já traz o ID.
        let snap2 = g
            .registrar(
                "codex",
                "C:\\sintetico\\repo",
                "prop-2",
                Some("sessao-quadro-1".into()),
            )
            .unwrap();
        *disponivel.lock().unwrap() = None;
        let turno3 = g.preparar_turno(&snap2.sessao_id).unwrap();
        assert_eq!(turno3.cli_session_id.as_deref(), Some("claude-hook-sid-42"));
    }

    #[test]
    fn extrair_saida_estruturada_cobre_claude_codex_agy_e_fallback_texto() {
        // Claude JSON sucesso
        let claude = extrair_saida_estruturada(
            AgenteSessao::Claude,
            "aviso previo\n{\"type\":\"result\",\"is_error\":false,\"result\":\"Tudo certo.\",\"session_id\":\"cl-sid-1\"}",
            None,
        );
        assert_eq!(claude.cli_session_id.as_deref(), Some("cl-sid-1"));
        assert_eq!(claude.texto.as_deref(), Some("Tudo certo."));
        assert!(!claude.is_error);

        // Claude JSON com is_error=true e session_id hostil
        let claude_err = extrair_saida_estruturada(
            AgenteSessao::Claude,
            "{\"type\":\"result\",\"is_error\":true,\"result\":\"falha controlada\",\"session_id\":\"--evil\"}",
            None,
        );
        assert_eq!(claude_err.cli_session_id, None);
        assert_eq!(claude_err.texto.as_deref(), Some("falha controlada"));
        assert!(claude_err.is_error);

        // Codex JSONL com thread.started e item.completed
        let codex = extrair_saida_estruturada(
            AgenteSessao::Codex,
            "{\"type\":\"thread.started\",\"thread_id\":\"th-codex-9\"}\n\
             {\"type\":\"item.completed\",\"item\":{\"type\":\"reasoning\",\"text\":\"pensando\"}}\n\
             {\"type\":\"item.completed\",\"item\":{\"type\":\"agent_message\",\"text\":\"Build verde.\"}}\n",
            None,
        );
        assert_eq!(codex.cli_session_id.as_deref(), Some("th-codex-9"));
        assert_eq!(codex.texto.as_deref(), Some("Build verde."));
        assert!(!codex.is_error);

        // Codex JSONL com turn.failed
        let codex_fail = extrair_saida_estruturada(
            AgenteSessao::Codex,
            "{\"type\":\"thread.started\",\"thread_id\":\"th-codex-10\"}\n\
             {\"type\":\"turn.failed\",\"error\":{\"message\":\"limite atingido\"}}\n",
            None,
        );
        assert_eq!(codex_fail.cli_session_id.as_deref(), Some("th-codex-10"));
        assert_eq!(codex_fail.texto.as_deref(), Some("limite atingido"));
        assert!(codex_fail.is_error);

        // Antigravity texto puro -> fallback limpo
        let agy_plain =
            extrair_saida_estruturada(AgenteSessao::Agy, "Resposta em texto puro", None);
        assert_eq!(agy_plain.cli_session_id, None);
        assert_eq!(agy_plain.texto, None);
        assert!(!agy_plain.is_error);

        // Antigravity JSON opcional
        let agy_json = extrair_saida_estruturada(
            AgenteSessao::Agy,
            "{\"response\":\"Feito\",\"session_id\":\"agy-sid-3\"}",
            None,
        );
        assert_eq!(agy_json.cli_session_id.as_deref(), Some("agy-sid-3"));
        assert_eq!(agy_json.texto.as_deref(), Some("Feito"));
    }

    #[test]
    fn ler_pipe_limitado_drena_ate_eof_sem_broken_pipe_e_limita_buffer() {
        let total_bytes = MAX_OUTPUT_BYTES * 3 + 1234;
        let payload = vec![b'x'; total_bytes];
        let mut cursor = std::io::Cursor::new(payload);
        let capturado = ler_pipe_limitado(&mut cursor);
        assert_eq!(capturado.len(), MAX_OUTPUT_BYTES);
        assert_eq!(cursor.position() as usize, total_bytes);
    }

    #[test]
    fn ler_pipe_stdout_drena_acima_de_64kib_e_recupera_session_id_no_fim() {
        let mut payload = String::from("{\"type\":\"result\",\"result\":\"");
        payload.push_str(&"a".repeat(MAX_OUTPUT_BYTES + 8192));
        payload.push_str("\",\"session_id\":\"sid-apos-64k\"}");
        let total = payload.len();
        let mut cursor = std::io::Cursor::new(payload.into_bytes());
        let cap = ler_pipe_stdout(&mut cursor);
        assert_eq!(cap.bytes.len(), MAX_OUTPUT_BYTES);
        assert_eq!(cursor.position() as usize, total);
        assert_eq!(cap.streamed_session_id.as_deref(), Some("sid-apos-64k"));
    }

    #[test]
    fn encerrar_antes_do_spawn_bloqueia_criacao_de_processo_e_retorna_cancelado() {
        let g = GerenciadorSessoes::default();
        let snap = g
            .registrar("claude", "C:\\sintetico\\repo", "prop-pre", None)
            .unwrap();
        let turno = g.preparar_turno(&snap.sessao_id).unwrap();

        let (enc, mudou, _) = g.encerrar(&snap.sessao_id).unwrap();
        assert!(mudou);
        assert_eq!(enc.estado, EstadoSessao::Encerrada);
        assert!(turno.processo.esta_fechado());

        let res = executar_turno_cli(&turno, "Rode os testes");
        assert!(!res.ok);
        assert!(res.cancelado);
        assert_eq!(res.cli_session_id, None);
    }

    #[test]
    fn encerrar_durante_spawn_mata_processo_recem_criado_e_retorna_cancelado() {
        let g = GerenciadorSessoes::default();
        let snap = g
            .registrar("codex", "C:\\sintetico\\repo", "prop-race", None)
            .unwrap();
        let turno = g.preparar_turno(&snap.sessao_id).unwrap();
        let fechou = AtomicBool::new(false);

        let res = executar_comando_turno(
            &turno,
            comando_dormir(),
            Some(&|| {
                let _ = g.encerrar(&snap.sessao_id);
                fechou.store(true, Ordering::SeqCst);
            }),
        );

        assert!(fechou.load(Ordering::SeqCst));
        assert!(!res.ok);
        assert!(res.cancelado);
        assert!(turno.processo.esta_fechado());
    }

    #[test]
    fn eviccao_fifo_fecha_slot_e_impede_processo_orfao() {
        let g = GerenciadorSessoes::default();
        let primeiro = g
            .registrar("claude", "C:\\sintetico\\repo", "prop-0", None)
            .unwrap();
        let turno = g.preparar_turno(&primeiro.sessao_id).unwrap();

        for i in 1..=MAX_SESSOES {
            g.registrar("claude", "C:\\sintetico\\repo", &format!("prop-{i}"), None)
                .unwrap();
        }
        assert!(g.snapshot(&primeiro.sessao_id).is_none());
        assert!(turno.processo.esta_fechado());

        let res = executar_comando_turno(&turno, comando_dormir(), None);
        assert!(!res.ok);
        assert!(res.cancelado);
    }

    #[test]
    fn turno_real_extrai_session_id_propaga_para_proximo_turno_e_drena_acima_de_64kib() {
        let temp_dir =
            std::env::temp_dir().join(format!("lumen-sessao-agente-test-{}", agora_ms()));
        std::fs::create_dir_all(&temp_dir).unwrap();
        let stdout_path = temp_dir.join("stdout.json");
        let stderr_path = temp_dir.join("stderr.log");

        // Saída estruturada > 64 KiB no stdout e > 64 KiB no stderr.
        {
            let mut out = std::fs::File::create(&stdout_path).unwrap();
            writeln!(
                out,
                "{{\"type\":\"thread.started\",\"thread_id\":\"codex-real-77\"}}"
            )
            .unwrap();
            let grande = "z".repeat(MAX_OUTPUT_BYTES + 10_000);
            writeln!(
                out,
                "{{\"type\":\"item.completed\",\"item\":{{\"type\":\"reasoning\",\"text\":\"{grande}\"}}}}"
            )
            .unwrap();
            writeln!(
                out,
                "{{\"type\":\"item.completed\",\"item\":{{\"type\":\"agent_message\",\"text\":\"Concluído.\"}}}}"
            )
            .unwrap();

            let mut err = std::fs::File::create(&stderr_path).unwrap();
            err.write_all(&vec![b'e'; MAX_OUTPUT_BYTES + 10_000])
                .unwrap();
        }

        let g = GerenciadorSessoes::default();
        let snap = g
            .registrar("codex", &temp_dir.to_string_lossy(), "prop-real", None)
            .unwrap();
        let turno1 = g.preparar_turno(&snap.sessao_id).unwrap();
        assert_eq!(turno1.cli_session_id, None);

        let res1 = executar_comando_para_teste(
            &turno1,
            comando_emitir_arquivos(&stdout_path, Some(&stderr_path)),
        );
        assert!(res1.ok);
        assert!(!res1.cancelado);
        assert_eq!(res1.cli_session_id.as_deref(), Some("codex-real-77"));

        g.finalizar_turno(&snap.sessao_id, &res1).unwrap();
        let turno2 = g.preparar_turno(&snap.sessao_id).unwrap();
        assert_eq!(turno2.cli_session_id.as_deref(), Some("codex-real-77"));
        let args2 = montar_args_turno(
            turno2.agente,
            turno2.cli_session_id.as_deref(),
            "Próximo passo",
        )
        .unwrap();
        assert_eq!(
            args2,
            vec!["exec", "resume", "codex-real-77", "--json", "Próximo passo"]
        );

        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn encerrar_mata_processo_ativo_sem_orfao() {
        let g = GerenciadorSessoes::default();
        let snap = g
            .registrar("claude", "C:\\sintetico\\repo", "prop-9", None)
            .unwrap();
        let turno = g.preparar_turno(&snap.sessao_id).unwrap();
        let child = comando_dormir().spawn().unwrap();
        assert!(turno.processo.instalar(child).is_ok());

        let (enc, mudou, _) = g.encerrar(&snap.sessao_id).unwrap();
        assert!(mudou);
        assert_eq!(enc.estado, EstadoSessao::Encerrada);
        assert!(turno.processo.esta_fechado());
    }
}
