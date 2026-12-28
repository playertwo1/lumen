//! NB4: gerenciador em memória de sessões abertas de agentes (`claude`, `codex`, `agy`).
//!
//! - Mantém no máximo `MAX_SESSOES` sessões em memória (sem gravar instrução nem resultado em claro
//!   em disco nem em logs), preservando sessões em execução ao podar sessões antigas.
//! - Monta argumentos sem shell (`Command::new` direto via `launch::cli_program`), com permissões
//!   restritas a leitura/edição na pasta (sem shell nos três; Codex em caixa de areia sem rede).
//! - Um `platform::job::Job` por turno garante encerramento de toda a árvore de processos (netos
//!   incluídos) em encerramento, timeout (30 min) e pausa global.

use std::collections::VecDeque;
use std::io::Read;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::sync::{Arc, Mutex, OnceLock, PoisonError};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use ring::rand::{SecureRandom, SystemRandom};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::delegar::{mesma_pasta, sem_barra_final};
use crate::launch::LaunchAgent;

pub const MAX_SESSOES: usize = 20;
pub const MAX_RESULTADO_CHARS: usize = 4_000;
pub const MAX_RESULTADO_MCP_CHARS: usize = 1_500;
const MAX_OUTPUT_BYTES: usize = 4 * 1024 * 1024;
const MAX_CLI_SESSION_ID_LEN: usize = 128;
const TURN_TIMEOUT: Duration = Duration::from_secs(30 * 60);
const POLL_INTERVAL: Duration = Duration::from_millis(50);
const PIPE_DRAIN_TIMEOUT: Duration = Duration::from_secs(2);
const PIPE_KILL_DRAIN_TIMEOUT: Duration = Duration::from_millis(500);
const PROCESS_EXIT_WAIT_TIMEOUT: Duration = Duration::from_secs(3);
const MSG_PAUSADO: &str = "o assistente está em pausa.";
const MSG_CONTINUACAO_SEM_ID: &str = "não foi possível continuar esta conversa";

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

    pub fn permissoes_texto(self) -> &'static str {
        match self {
            Self::Codex => "Edita arquivos nesta pasta, em caixa de areia sem rede.",
            Self::Claude | Self::Agy => "Lê e edita arquivos nesta pasta. Não roda comandos.",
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

struct ProcessoAtivo {
    child: std::process::Child,
    job: Option<crate::platform::job::Job>,
}

#[derive(Default)]
struct SlotProcesso {
    cancelado: bool,
    ativo: Option<ProcessoAtivo>,
}

/// Dados internos necessários para disparar um turno fora do lock do gerenciador.
#[derive(Clone)]
pub struct TurnoPreparado {
    pub agente: AgenteSessao,
    pub pasta: String,
    pub cli_session_id: Option<String>,
    processo: Arc<Mutex<SlotProcesso>>,
}

/// Resultado retornado pela execução de um turno no CLI.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ResultadoTurno {
    pub ok: bool,
    pub cancelado: bool,
    pub conversa_perdida: bool,
    pub resumo: String,
    pub cli_session_id: Option<String>,
}

struct RegistroSessao {
    sessao_id: String,
    agente: AgenteSessao,
    pasta: String,
    proposta_id: String,
    cli_session_id: Option<String>,
    conversa_perdida: bool,
    quadro_id: Option<String>,
    estado: EstadoSessao,
    ultimo_resultado: Option<String>,
    atualizada_em: i64,
    processo: Arc<Mutex<SlotProcesso>>,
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
    sessoes: VecDeque<RegistroSessao>,
}

#[derive(Clone, Default)]
pub struct GerenciadorSessoes {
    inner: Arc<Mutex<EstadoGerenciador>>,
}

fn agora_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn random_bytes<const N: usize>() -> Result<[u8; N], String> {
    let rng = SystemRandom::new();
    let mut buf = [0u8; N];
    rng.fill(&mut buf)
        .map_err(|_| "falha ao gerar entropia para sessão".to_string())?;
    Ok(buf)
}

fn gerar_sessao_id_unico(sessoes: &VecDeque<RegistroSessao>) -> Result<String, String> {
    for _ in 0..8 {
        let raw = random_bytes::<8>()?;
        let mut id = String::with_capacity(4 + 16);
        id.push_str("ses-");
        for b in raw {
            use std::fmt::Write as _;
            let _ = write!(&mut id, "{b:02x}");
        }
        if !sessoes.iter().any(|s| s.sessao_id == id) {
            return Ok(id);
        }
    }
    Err("não foi possível gerar identificador único para a sessão.".to_string())
}

/// Gera UUID v4 para o 1º turno do Claude Code (`--session-id`).
pub fn gerar_uuid_v4() -> Result<String, String> {
    let mut b = random_bytes::<16>()?;
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    Ok(format!(
        "{:02x}{:02x}{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
        b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7], b[8], b[9], b[10], b[11], b[12], b[13], b[14], b[15]
    ))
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

/// Quanto da saída bruta passa pela máscara. Muito acima do que é mostrado.
const MAX_ENTRADA_REDACAO: usize = 64 * 1024;

fn normalize_controls_keep_text(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut last_space = true;
    for ch in raw.chars() {
        if ch.is_control() || ch.is_whitespace() {
            if !last_space {
                out.push(' ');
                last_space = true;
            }
            continue;
        }
        out.push(ch);
        last_space = false;
    }
    if out.ends_with(' ') {
        out.pop();
    }
    out
}

fn is_unsafe_split_prefix(before_space: &str) -> bool {
    let trimmed = before_space.trim_end();
    if trimmed.ends_with('=') || trimmed.ends_with(':') {
        return true;
    }
    trimmed
        .rsplit(|c: char| c.is_whitespace())
        .next()
        .is_some_and(|w| w.eq_ignore_ascii_case("bearer"))
}

/// `true` quando a linha termina dentro de um valor entre aspas (`token="parte 1`).
fn aspa_de_valor_aberta(linha: &str) -> bool {
    let mut aberta: Option<char> = None;
    let mut anterior: Option<char> = None;
    for ch in linha.chars() {
        match aberta {
            Some(q) if ch == q && anterior != Some('\\') => aberta = None,
            None if matches!(ch, '"' | '\'')
                && anterior.is_none_or(|c| c.is_whitespace() || c == '=' || c == ':') =>
            {
                aberta = Some(ch);
            }
            _ => {}
        }
        anterior = Some(ch);
    }
    aberta.is_some()
}

/// Junta linhas que formam um mesmo par nome e segredo, para o valor ser mascarado junto do nome:
/// a de cima termina em `=`, `:`, `Bearer` ou aspa aberta, ou a de baixo começa com `=` ou `:`.
fn linhas_logicas(raw: &str) -> Vec<String> {
    let mut linhas: Vec<String> = Vec::new();
    for crua in raw.lines() {
        let linha = normalize_controls_keep_text(crua);
        if linha.is_empty() {
            continue;
        }
        match linhas.last_mut() {
            Some(anterior)
                if is_unsafe_split_prefix(anterior)
                    || linha.starts_with(['=', ':'])
                    || aspa_de_valor_aberta(anterior) =>
            {
                anterior.push(' ');
                anterior.push_str(&linha);
            }
            _ => linhas.push(linha),
        }
    }
    linhas
}

/// Remove controles, mascara segredos e caminhos pessoais (`mochi::audit::redact_unbounded`) e limita ao máximo pedido (`max_chars`). Mantém as quebras de linha para o dono conseguir ler.
pub fn redigir_texto(raw: &str, max_chars: usize) -> String {
    if max_chars == 0 {
        return String::new();
    }
    // A saída pode ter megabytes: só o começo pode aparecer. O corte cai entre palavras.
    let raw = match raw.char_indices().nth(MAX_ENTRADA_REDACAO) {
        Some((fim, _)) => {
            let inicio = &raw[..fim];
            inicio
                .rfind(char::is_whitespace)
                .map_or("", |i| &inicio[..i])
        }
        None => raw,
    };
    let collapsed = linhas_logicas(raw)
        .iter()
        .map(|linha| crate::mochi::audit::redact_unbounded(linha))
        .filter(|linha| !linha.is_empty())
        .collect::<Vec<_>>()
        .join("\n");
    if collapsed.is_empty() {
        return "(sem saída)".to_string();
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

/// Monta os argumentos do turno para `claude`, `codex` e `agy` sem shell.
/// A instrução sempre entra como último argumento literal validado por `delegar::validar_pedido`.
pub fn montar_args_turno(
    agente: AgenteSessao,
    cli_session_id: Option<&str>,
    pasta: &str,
    instrucao: &str,
) -> Result<Vec<String>, String> {
    let texto = crate::delegar::validar_pedido(instrucao).map_err(|e| e.to_string())?;
    let sid = cli_session_id.and_then(validar_cli_session_id);
    let mut args = Vec::new();
    match agente {
        AgenteSessao::Claude => {
            args.push("-p".to_string());
            if let Some(id) = sid {
                args.extend(["--resume".to_string(), id]);
            } else {
                args.extend(["--session-id".to_string(), gerar_uuid_v4()?]);
            }
            args.extend([
                "--allowedTools".to_string(),
                "Read,Grep,Glob,Edit,Write".to_string(),
                "--disallowedTools".to_string(),
                "Bash,WebFetch,WebSearch,Task".to_string(),
                "--output-format".to_string(),
                "json".to_string(),
                texto,
            ]);
        }
        AgenteSessao::Agy => {
            args.extend([
                "--mode".to_string(),
                "accept-edits".to_string(),
                "--output-format".to_string(),
                "json".to_string(),
            ]);
            if let Some(id) = sid {
                args.extend(["--conversation".to_string(), id]);
            }
            args.extend(["-p".to_string(), texto]);
        }
        AgenteSessao::Codex => {
            let pasta_limpa = pasta.trim();
            if pasta_limpa.is_empty() || pasta_limpa.contains('\0') {
                return Err("pasta inválida para Codex.".to_string());
            }
            args.extend([
                "exec".to_string(),
                "--json".to_string(),
                "--sandbox".to_string(),
                "workspace-write".to_string(),
                "-c".to_string(),
                "sandbox_workspace_write.network_access=false".to_string(),
                "--skip-git-repo-check".to_string(),
                "--cd".to_string(),
                pasta_limpa.to_string(),
            ]);
            if let Some(id) = sid {
                args.extend(["resume".to_string(), id]);
            }
            args.push(texto);
        }
    }
    Ok(args)
}

fn wait_processo_terminado(child: &mut std::process::Child, timeout: Duration) -> bool {
    let deadline = Instant::now() + timeout;
    loop {
        match child.try_wait() {
            Ok(Some(_)) => return true,
            Ok(None) => {
                if Instant::now() >= deadline {
                    return false;
                }
                std::thread::sleep(Duration::from_millis(20));
            }
            Err(_) => return false,
        }
    }
}

fn matar_processo_ativo(mut proc_ativo: ProcessoAtivo) -> bool {
    drop(proc_ativo.job.take());
    let _ = proc_ativo.child.kill();
    wait_processo_terminado(&mut proc_ativo.child, PROCESS_EXIT_WAIT_TIMEOUT)
}

/// Encerra qualquer processo associado ao slot fora do mutex e devolve `true` apenas se o
/// término foi realmente confirmado.
fn encerrar_processo(slot: &Arc<Mutex<SlotProcesso>>) -> bool {
    let ativo = {
        let mut guard = slot.lock().unwrap_or_else(PoisonError::into_inner);
        guard.cancelado = true;
        guard.ativo.take()
    };
    match ativo {
        None => true,
        Some(proc_ativo) => matar_processo_ativo(proc_ativo),
    }
}

struct PipeCapture {
    bytes: Vec<u8>,
    truncated: bool,
}

/// Drena o pipe até EOF descartando o excedente acima de `MAX_OUTPUT_BYTES`.
fn ler_pipe_ate_eof<R: Read>(mut reader: R) -> PipeCapture {
    let mut bytes = Vec::new();
    let mut truncated = false;
    let mut chunk = [0u8; 8192];
    loop {
        match reader.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                let restante = MAX_OUTPUT_BYTES.saturating_sub(bytes.len());
                if restante > 0 {
                    let take = n.min(restante);
                    bytes.extend_from_slice(&chunk[..take]);
                }
                if n > restante {
                    truncated = true;
                }
            }
            Err(_) => break,
        }
    }
    PipeCapture { bytes, truncated }
}

fn spawn_pipe_drainer<R: Read + Send + 'static>(
    reader: Option<R>,
) -> Option<mpsc::Receiver<PipeCapture>> {
    let r = reader?;
    let (tx, rx) = mpsc::sync_channel(1);
    std::thread::spawn(move || {
        let _ = tx.send(ler_pipe_ate_eof(r));
    });
    Some(rx)
}

fn recv_pipe_bounded(rx: Option<mpsc::Receiver<PipeCapture>>, timeout: Duration) -> PipeCapture {
    rx.and_then(|r| r.recv_timeout(timeout).ok())
        .unwrap_or(PipeCapture {
            bytes: Vec::new(),
            truncated: false,
        })
}

fn fallback_erro_cli(
    stderr_text: &str,
    exit_ok: bool,
    exit_code: Option<i32>,
    padrao: &str,
) -> String {
    let stderr_trim = stderr_text.trim();
    if !stderr_trim.is_empty() {
        return redigir_texto(stderr_trim, MAX_RESULTADO_CHARS);
    }
    if !exit_ok {
        return format!(
            "{padrao} (código {})",
            exit_code
                .map(|c| c.to_string())
                .unwrap_or_else(|| "desconhecido".to_string())
        );
    }
    padrao.to_string()
}

/// Interpreta a saída estruturada dos três CLIs (`claude`, `agy`, `codex`) com redação e
/// validação estrita de `id` e campos obrigatórios.
pub fn parse_cli_output(
    agente: AgenteSessao,
    cli_session_id_anterior: Option<&str>,
    stdout_bytes: &[u8],
    stderr_bytes: &[u8],
    exit_ok: bool,
    exit_code: Option<i32>,
    stdout_truncated: bool,
) -> ResultadoTurno {
    let eh_continuacao = cli_session_id_anterior.is_some();
    if stdout_truncated {
        return ResultadoTurno {
            ok: false,
            cancelado: false,
            conversa_perdida: eh_continuacao,
            resumo: "saída do agente excedeu o limite de 4 MB".to_string(),
            cli_session_id: None,
        };
    }

    let stdout_text = String::from_utf8_lossy(stdout_bytes);
    let stderr_text = String::from_utf8_lossy(stderr_bytes);

    match agente {
        AgenteSessao::Claude => parse_claude_output(
            eh_continuacao,
            stdout_text.as_ref(),
            stderr_text.as_ref(),
            exit_ok,
            exit_code,
        ),
        AgenteSessao::Agy => parse_agy_output(
            eh_continuacao,
            stdout_text.as_ref(),
            stderr_text.as_ref(),
            exit_ok,
            exit_code,
        ),
        AgenteSessao::Codex => parse_codex_output(
            eh_continuacao,
            stdout_text.as_ref(),
            stderr_text.as_ref(),
            exit_ok,
            exit_code,
        ),
    }
}

fn parse_claude_output(
    eh_continuacao: bool,
    stdout_text: &str,
    stderr_text: &str,
    exit_ok: bool,
    exit_code: Option<i32>,
) -> ResultadoTurno {
    let trimmed = stdout_text.trim();
    if trimmed.is_empty() {
        let msg = if eh_continuacao {
            format!(
                "{MSG_CONTINUACAO_SEM_ID}: {}",
                fallback_erro_cli(
                    stderr_text,
                    exit_ok,
                    exit_code,
                    "saída vazia do Claude Code"
                )
            )
        } else {
            fallback_erro_cli(
                stderr_text,
                exit_ok,
                exit_code,
                "saída vazia do Claude Code",
            )
        };
        return ResultadoTurno {
            ok: false,
            cancelado: false,
            conversa_perdida: eh_continuacao,
            resumo: redigir_texto(&msg, MAX_RESULTADO_CHARS),
            cli_session_id: None,
        };
    }

    let Ok(val) = serde_json::from_str::<Value>(trimmed) else {
        let msg = if eh_continuacao {
            format!("{MSG_CONTINUACAO_SEM_ID}: saída JSON inválida do Claude Code")
        } else {
            fallback_erro_cli(
                stderr_text,
                exit_ok,
                exit_code,
                "saída JSON inválida do Claude Code",
            )
        };
        return ResultadoTurno {
            ok: false,
            cancelado: false,
            conversa_perdida: eh_continuacao,
            resumo: redigir_texto(&msg, MAX_RESULTADO_CHARS),
            cli_session_id: None,
        };
    };

    // Com `verbose` ligado na configuração do dono, o JSON vem como lista de eventos e o desfecho é o
    // último do tipo `result`.
    let val = match val {
        Value::Array(eventos) => eventos
            .into_iter()
            .rev()
            .find(|e| e.get("type").and_then(Value::as_str) == Some("result"))
            .unwrap_or(Value::Null),
        outro => outro,
    };

    let Some(obj) = val.as_object() else {
        return ResultadoTurno {
            ok: false,
            cancelado: false,
            conversa_perdida: eh_continuacao,
            resumo: "resposta do Claude Code não é um objeto JSON".to_string(),
            cli_session_id: None,
        };
    };

    let sid = obj
        .get("session_id")
        .and_then(Value::as_str)
        .and_then(validar_cli_session_id);
    let is_error = obj.get("is_error").and_then(Value::as_bool);
    let result_text = obj.get("result").and_then(Value::as_str);
    let denials_count = obj
        .get("permission_denials")
        .and_then(Value::as_array)
        .map_or(0, Vec::len);

    if is_error == Some(true) || !exit_ok {
        let base = result_text
            .filter(|s| !s.trim().is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| {
                fallback_erro_cli(stderr_text, exit_ok, exit_code, "Claude Code retornou erro")
            });
        // Se o 1º turno falhou antes de criar a conversa, não marque session_id.
        let (cli_sid, perda, resumo_final) = if !eh_continuacao {
            (None, false, base)
        } else if let Some(valid_sid) = sid {
            (Some(valid_sid), false, base)
        } else {
            (None, true, format!("{MSG_CONTINUACAO_SEM_ID}: {base}"))
        };
        return ResultadoTurno {
            ok: false,
            cancelado: false,
            conversa_perdida: perda,
            resumo: redigir_texto(&resumo_final, MAX_RESULTADO_CHARS),
            cli_session_id: cli_sid,
        };
    }

    let (Some(false), Some(raw_result)) = (is_error, result_text) else {
        let base = "resposta do Claude Code sem campos obrigatórios (is_error/result)";
        return ResultadoTurno {
            ok: false,
            cancelado: false,
            conversa_perdida: eh_continuacao && sid.is_none(),
            resumo: if sid.is_none() {
                format!("{MSG_CONTINUACAO_SEM_ID}: {base}")
            } else {
                base.to_string()
            },
            cli_session_id: if eh_continuacao { sid } else { None },
        };
    };

    let Some(valid_sid) = sid else {
        return ResultadoTurno {
            ok: false,
            cancelado: false,
            conversa_perdida: true,
            resumo: format!("{MSG_CONTINUACAO_SEM_ID} (session_id ausente no JSON do Claude Code)"),
            cli_session_id: None,
        };
    };

    let mut texto = raw_result.to_string();
    if denials_count > 0 {
        texto.push_str(&format!(" [permissões negadas: {denials_count}]"));
    }
    ResultadoTurno {
        ok: true,
        cancelado: false,
        conversa_perdida: false,
        resumo: redigir_texto(&texto, MAX_RESULTADO_CHARS),
        cli_session_id: Some(valid_sid),
    }
}

fn parse_agy_output(
    eh_continuacao: bool,
    stdout_text: &str,
    stderr_text: &str,
    exit_ok: bool,
    exit_code: Option<i32>,
) -> ResultadoTurno {
    let trimmed = stdout_text.trim();
    if trimmed.is_empty() {
        let msg = if eh_continuacao {
            format!(
                "{MSG_CONTINUACAO_SEM_ID}: {}",
                fallback_erro_cli(
                    stderr_text,
                    exit_ok,
                    exit_code,
                    "saída vazia do Antigravity (agy)"
                )
            )
        } else {
            fallback_erro_cli(
                stderr_text,
                exit_ok,
                exit_code,
                "saída vazia do Antigravity (agy)",
            )
        };
        return ResultadoTurno {
            ok: false,
            cancelado: false,
            conversa_perdida: eh_continuacao,
            resumo: redigir_texto(&msg, MAX_RESULTADO_CHARS),
            cli_session_id: None,
        };
    }

    let Ok(val) = serde_json::from_str::<Value>(trimmed) else {
        let msg = if eh_continuacao {
            format!("{MSG_CONTINUACAO_SEM_ID}: saída JSON inválida do Antigravity (agy)")
        } else {
            fallback_erro_cli(
                stderr_text,
                exit_ok,
                exit_code,
                "saída JSON inválida do Antigravity (agy)",
            )
        };
        return ResultadoTurno {
            ok: false,
            cancelado: false,
            conversa_perdida: eh_continuacao,
            resumo: redigir_texto(&msg, MAX_RESULTADO_CHARS),
            cli_session_id: None,
        };
    };

    let Some(obj) = val.as_object() else {
        return ResultadoTurno {
            ok: false,
            cancelado: false,
            conversa_perdida: eh_continuacao,
            resumo: "resposta do Antigravity (agy) não é um objeto JSON".to_string(),
            cli_session_id: None,
        };
    };

    let cid = obj
        .get("conversation_id")
        .and_then(Value::as_str)
        .and_then(validar_cli_session_id);
    let status = obj.get("status").and_then(Value::as_str);
    let response = obj.get("response").and_then(Value::as_str);

    if status != Some("SUCCESS") || !exit_ok {
        let base = response
            .filter(|s| !s.trim().is_empty())
            .map(str::to_string)
            .or_else(|| {
                obj.get("error")
                    .or_else(|| obj.get("message"))
                    .and_then(Value::as_str)
                    .filter(|s| !s.trim().is_empty())
                    .map(str::to_string)
            })
            .unwrap_or_else(|| {
                fallback_erro_cli(
                    stderr_text,
                    exit_ok,
                    exit_code,
                    status
                        .map(|s| {
                            if s.is_empty() {
                                "status vazio no agy"
                            } else {
                                s
                            }
                        })
                        .unwrap_or("resposta do Antigravity (agy) sem campo status"),
                )
            });
        let (cli_sid, perda, resumo_final) = if !eh_continuacao {
            (None, false, base)
        } else if let Some(valid_cid) = cid {
            (Some(valid_cid), false, base)
        } else {
            (None, true, format!("{MSG_CONTINUACAO_SEM_ID}: {base}"))
        };
        return ResultadoTurno {
            ok: false,
            cancelado: false,
            conversa_perdida: perda,
            resumo: redigir_texto(&resumo_final, MAX_RESULTADO_CHARS),
            cli_session_id: cli_sid,
        };
    }

    let Some(raw_response) = response else {
        return ResultadoTurno {
            ok: false,
            cancelado: false,
            conversa_perdida: eh_continuacao && cid.is_none(),
            resumo: if cid.is_none() {
                format!(
                    "{MSG_CONTINUACAO_SEM_ID}: resposta do Antigravity (agy) sem campo response"
                )
            } else {
                "resposta do Antigravity (agy) sem campo response".to_string()
            },
            cli_session_id: if eh_continuacao { cid } else { None },
        };
    };

    let Some(valid_cid) = cid else {
        return ResultadoTurno {
            ok: false,
            cancelado: false,
            conversa_perdida: true,
            resumo: format!(
                "{MSG_CONTINUACAO_SEM_ID} (conversation_id ausente no JSON do Antigravity)"
            ),
            cli_session_id: None,
        };
    };

    ResultadoTurno {
        ok: true,
        cancelado: false,
        conversa_perdida: false,
        resumo: redigir_texto(raw_response, MAX_RESULTADO_CHARS),
        cli_session_id: Some(valid_cid),
    }
}

fn parse_codex_output(
    eh_continuacao: bool,
    stdout_text: &str,
    stderr_text: &str,
    exit_ok: bool,
    exit_code: Option<i32>,
) -> ResultadoTurno {
    let mut thread_id: Option<String> = None;
    let mut messages: Vec<String> = Vec::new();
    let mut errors: Vec<String> = Vec::new();
    let mut saw_valid_event = false;

    for raw_line in stdout_text.lines() {
        let line = raw_line.trim();
        if line.is_empty() {
            continue;
        }
        let Ok(val) = serde_json::from_str::<Value>(line) else {
            errors.push("linha JSONL inválida na saída do Codex".to_string());
            break;
        };
        let Some(obj) = val.as_object() else {
            errors.push("evento JSONL do Codex não é objeto".to_string());
            break;
        };
        saw_valid_event = true;
        match obj.get("type").and_then(Value::as_str) {
            Some("thread.started") => {
                if let Some(tid) = obj
                    .get("thread_id")
                    .and_then(Value::as_str)
                    .and_then(validar_cli_session_id)
                {
                    thread_id = Some(tid);
                } else {
                    errors.push("evento thread.started sem thread_id válido".to_string());
                }
            }
            Some("item.completed") => {
                let Some(item) = obj.get("item").and_then(Value::as_object) else {
                    errors.push("evento item.completed sem campo item".to_string());
                    continue;
                };
                if item.get("type").and_then(Value::as_str) == Some("agent_message") {
                    if let Some(txt) = item.get("text").and_then(Value::as_str) {
                        messages.push(txt.to_string());
                    } else {
                        errors.push("agent_message sem campo text".to_string());
                    }
                }
            }
            Some("turn.failed") => {
                let msg = val
                    .pointer("/error/message")
                    .or_else(|| obj.get("message"))
                    .and_then(Value::as_str)
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or("turno falhou no Codex");
                errors.push(msg.to_string());
            }
            Some("error") => {
                let msg = obj
                    .get("message")
                    .or_else(|| val.pointer("/error/message"))
                    .and_then(Value::as_str)
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or("erro no Codex");
                errors.push(msg.to_string());
            }
            Some(_) => {}
            None => errors.push("evento JSONL do Codex sem campo type".to_string()),
        }
    }

    if !saw_valid_event && errors.is_empty() {
        let msg = if eh_continuacao {
            format!(
                "{MSG_CONTINUACAO_SEM_ID}: {}",
                fallback_erro_cli(stderr_text, exit_ok, exit_code, "saída vazia do Codex")
            )
        } else {
            fallback_erro_cli(stderr_text, exit_ok, exit_code, "saída vazia do Codex")
        };
        return ResultadoTurno {
            ok: false,
            cancelado: false,
            conversa_perdida: eh_continuacao,
            resumo: redigir_texto(&msg, MAX_RESULTADO_CHARS),
            cli_session_id: None,
        };
    }

    if !errors.is_empty() || !exit_ok {
        let base = if !errors.is_empty() {
            errors.join("; ")
        } else {
            fallback_erro_cli(stderr_text, exit_ok, exit_code, "Codex encerrou com falha")
        };
        let (cli_sid, perda, resumo_final) = if !eh_continuacao {
            (None, false, base)
        } else if let Some(valid_tid) = thread_id {
            (Some(valid_tid), false, base)
        } else {
            (None, true, format!("{MSG_CONTINUACAO_SEM_ID}: {base}"))
        };
        return ResultadoTurno {
            ok: false,
            cancelado: false,
            conversa_perdida: perda,
            resumo: redigir_texto(&resumo_final, MAX_RESULTADO_CHARS),
            cli_session_id: cli_sid,
        };
    }

    let Some(valid_tid) = thread_id else {
        return ResultadoTurno {
            ok: false,
            cancelado: false,
            conversa_perdida: true,
            resumo: format!("{MSG_CONTINUACAO_SEM_ID} (thread_id ausente na saída do Codex)"),
            cli_session_id: None,
        };
    };

    if messages.is_empty() {
        return ResultadoTurno {
            ok: false,
            cancelado: false,
            conversa_perdida: false,
            resumo: "Codex encerrou sem mensagem de resposta".to_string(),
            cli_session_id: Some(valid_tid),
        };
    }

    ResultadoTurno {
        ok: true,
        cancelado: false,
        conversa_perdida: false,
        resumo: redigir_texto(&messages.join("\n"), MAX_RESULTADO_CHARS),
        cli_session_id: Some(valid_tid),
    }
}

/// Executa um turno direto via `Command::new` (sem shell) resolvendo o CLI via `launch::cli_program`.
pub fn executar_turno_cli(turno: &TurnoPreparado, instrucao: &str) -> ResultadoTurno {
    executar_turno_cli_com_programa(
        turno,
        instrucao,
        crate::launch::cli_program(turno.agente.to_launch_agent()),
    )
}

/// Executor real parametrizado apenas pelo caminho do programa (permite testar o fluxo completo com
/// um executável falso que grava argumentos e imprime JSON).
pub fn executar_turno_cli_com_programa(
    turno: &TurnoPreparado,
    instrucao: &str,
    programa: Option<(PathBuf, Vec<String>)>,
) -> ResultadoTurno {
    let Some((program, prefix_args)) = programa else {
        return ResultadoTurno {
            ok: false,
            cancelado: false,
            conversa_perdida: false,
            resumo: redigir_texto(
                &format!(
                    "{} não está instalado neste computador.",
                    turno.agente.rotulo()
                ),
                MAX_RESULTADO_CHARS,
            ),
            cli_session_id: None,
        };
    };
    let turn_args = match montar_args_turno(
        turno.agente,
        turno.cli_session_id.as_deref(),
        &turno.pasta,
        instrucao,
    ) {
        Ok(a) => a,
        Err(e) => {
            return ResultadoTurno {
                ok: false,
                cancelado: false,
                conversa_perdida: false,
                resumo: redigir_texto(&e, MAX_RESULTADO_CHARS),
                cli_session_id: None,
            };
        }
    };

    let cancelado_antes = turno
        .processo
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .cancelado;
    if cancelado_antes || crate::pausa_global::is_paused() {
        return ResultadoTurno {
            ok: false,
            cancelado: true,
            conversa_perdida: false,
            resumo: "turno interrompido pela pausa global".to_string(),
            cli_session_id: None,
        };
    }

    let mut cmd = Command::new(&program);
    cmd.args(prefix_args)
        .args(turn_args)
        .current_dir(&turno.pasta)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    crate::platform::no_console(&mut cmd);

    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            return ResultadoTurno {
                ok: false,
                cancelado: false,
                conversa_perdida: false,
                resumo: redigir_texto(
                    &format!("não foi possível executar {}: {e}", turno.agente.rotulo()),
                    MAX_RESULTADO_CHARS,
                ),
                cli_session_id: None,
            };
        }
    };

    let turn_job = {
        let j = crate::platform::job::Job::new();
        if let Some(ref job) = j {
            let _ = job.adopt_std(&child);
        }
        j
    };
    // Mantém o job global como proteção complementar na saída do app caso o job do turno falhe.
    crate::platform::job::adopt_std(&child);

    let stdout_rx = spawn_pipe_drainer(child.stdout.take());
    let stderr_rx = spawn_pipe_drainer(child.stderr.take());

    let abort_proc = {
        let mut slot = turno
            .processo
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        let novo = ProcessoAtivo {
            child,
            job: turn_job,
        };
        if slot.cancelado || crate::pausa_global::is_paused() {
            slot.cancelado = true;
            Some(novo)
        } else {
            slot.ativo = Some(novo);
            None
        }
    };

    if let Some(proc_abort) = abort_proc {
        let _ = matar_processo_ativo(proc_abort);
        let _ = recv_pipe_bounded(stdout_rx, PIPE_KILL_DRAIN_TIMEOUT);
        let _ = recv_pipe_bounded(stderr_rx, PIPE_KILL_DRAIN_TIMEOUT);
        return ResultadoTurno {
            ok: false,
            cancelado: true,
            conversa_perdida: false,
            resumo: "sessão encerrada durante o turno".to_string(),
            cli_session_id: None,
        };
    }

    let deadline = Instant::now() + TURN_TIMEOUT;
    let mut exit_status: Option<std::process::ExitStatus> = None;
    let mut cancelado = false;
    let mut timed_out = false;
    let mut erro_espera: Option<String> = None;

    loop {
        enum PollStep {
            Running,
            Cancelled,
            Exited(std::process::ExitStatus, Option<ProcessoAtivo>),
            TimedOut(Option<ProcessoAtivo>),
            Paused(Option<ProcessoAtivo>),
            WaitErr(String, Option<ProcessoAtivo>),
        }

        let step = {
            let mut slot = turno
                .processo
                .lock()
                .unwrap_or_else(PoisonError::into_inner);
            if slot.cancelado {
                PollStep::Cancelled
            } else {
                let paused_now = crate::pausa_global::is_paused();
                match slot.ativo.as_mut() {
                    None => PollStep::Cancelled,
                    Some(ativo) => {
                        if paused_now {
                            slot.cancelado = true;
                            PollStep::Paused(slot.ativo.take())
                        } else if Instant::now() >= deadline {
                            slot.cancelado = true;
                            PollStep::TimedOut(slot.ativo.take())
                        } else {
                            match ativo.child.try_wait() {
                                Ok(Some(status)) => PollStep::Exited(status, slot.ativo.take()),
                                Ok(None) => PollStep::Running,
                                Err(e) => PollStep::WaitErr(e.to_string(), slot.ativo.take()),
                            }
                        }
                    }
                }
            }
        };

        // Todo `drop(Job)`, `kill()` e `wait()` acontece fora do mutex.
        match step {
            PollStep::Running => {
                std::thread::sleep(POLL_INTERVAL);
            }
            PollStep::Cancelled => {
                cancelado = true;
                break;
            }
            PollStep::Paused(maybe_proc) => {
                if let Some(p) = maybe_proc {
                    let _ = matar_processo_ativo(p);
                }
                cancelado = true;
                break;
            }
            PollStep::TimedOut(maybe_proc) => {
                if let Some(p) = maybe_proc {
                    let _ = matar_processo_ativo(p);
                }
                timed_out = true;
                break;
            }
            PollStep::Exited(status, maybe_proc) => {
                // Fecha o Job Object do turno após o processo principal sair para não deixar netos.
                drop(maybe_proc);
                exit_status = Some(status);
                break;
            }
            PollStep::WaitErr(err, maybe_proc) => {
                if let Some(p) = maybe_proc {
                    let _ = matar_processo_ativo(p);
                }
                erro_espera = Some(err);
                break;
            }
        }
    }

    let drain_timeout = if cancelado || timed_out || erro_espera.is_some() {
        PIPE_KILL_DRAIN_TIMEOUT
    } else {
        PIPE_DRAIN_TIMEOUT
    };
    let stdout_cap = recv_pipe_bounded(stdout_rx, drain_timeout);
    let stderr_cap = recv_pipe_bounded(stderr_rx, drain_timeout);

    if cancelado {
        return ResultadoTurno {
            ok: false,
            cancelado: true,
            conversa_perdida: false,
            resumo: if crate::pausa_global::is_paused() {
                "turno interrompido pela pausa global".to_string()
            } else {
                "sessão encerrada durante o turno".to_string()
            },
            cli_session_id: None,
        };
    }
    if timed_out {
        return ResultadoTurno {
            ok: false,
            cancelado: false,
            conversa_perdida: false,
            resumo: "tempo esgotado ao aguardar o turno (limite de 30 min)".to_string(),
            cli_session_id: None,
        };
    }
    if let Some(err) = erro_espera {
        return ResultadoTurno {
            ok: false,
            cancelado: false,
            conversa_perdida: false,
            resumo: redigir_texto(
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
            conversa_perdida: false,
            resumo: "tempo esgotado ao aguardar o turno".to_string(),
            cli_session_id: None,
        };
    };

    parse_cli_output(
        turno.agente,
        turno.cli_session_id.as_deref(),
        &stdout_cap.bytes,
        &stderr_cap.bytes,
        status.success(),
        status.code(),
        stdout_cap.truncated,
    )
}

fn pasta_em_execucao(
    sessoes: &VecDeque<RegistroSessao>,
    pasta: &str,
    ignorar_sessao_id: Option<&str>,
) -> bool {
    let pasta_norm = sem_barra_final(pasta);
    sessoes.iter().any(|s| {
        s.estado == EstadoSessao::Executando
            && ignorar_sessao_id.is_none_or(|id| s.sessao_id != id)
            && mesma_pasta(&sem_barra_final(&s.pasta), &pasta_norm)
    })
}

fn podar_capacidade(
    sessoes: &mut VecDeque<RegistroSessao>,
    evicted: &mut Vec<Arc<Mutex<SlotProcesso>>>,
) {
    while sessoes.len() > MAX_SESSOES {
        let idx = sessoes
            .iter()
            .position(|s| s.estado == EstadoSessao::Encerrada)
            .or_else(|| {
                sessoes
                    .iter()
                    .position(|s| s.estado != EstadoSessao::Executando)
            });
        let Some(i) = idx else {
            break;
        };
        if let Some(old) = sessoes.remove(i) {
            evicted.push(old.processo);
        }
    }
}

impl GerenciadorSessoes {
    pub fn validar_para_abrir(&self, pasta: &str) -> Result<(), String> {
        let guard = self.inner.lock().unwrap_or_else(PoisonError::into_inner);
        if pasta_em_execucao(&guard.sessoes, pasta, None) {
            return Err("já existe uma sessão executando nesta pasta.".to_string());
        }
        Ok(())
    }

    pub fn registrar_e_preparar_primeiro_turno(
        &self,
        agente_raw: &str,
        pasta: &str,
        proposta_id: &str,
    ) -> Result<(SnapshotSessao, TurnoPreparado), String> {
        let agente = AgenteSessao::from_str_id(agente_raw)
            .ok_or_else(|| "agente inválido para sessão.".to_string())?;
        let mut evicted: Vec<Arc<Mutex<SlotProcesso>>> = Vec::new();
        let (snap, turno) = {
            let mut guard = self.inner.lock().unwrap_or_else(PoisonError::into_inner);
            // Sob a trava: quem registrou antes da pausa é morto por `pausar_ativas`; quem chega
            // depois para aqui.
            if crate::pausa_global::is_paused() {
                return Err(MSG_PAUSADO.to_string());
            }
            if pasta_em_execucao(&guard.sessoes, pasta, None) {
                return Err("já existe uma sessão executando nesta pasta.".to_string());
            }
            let sessao_id = gerar_sessao_id_unico(&guard.sessoes)?;
            let processo = Arc::new(Mutex::new(SlotProcesso::default()));
            let reg = RegistroSessao {
                sessao_id,
                agente,
                pasta: pasta.to_string(),
                proposta_id: proposta_id.to_string(),
                cli_session_id: None,
                conversa_perdida: false,
                quadro_id: None,
                estado: EstadoSessao::Executando,
                ultimo_resultado: None,
                atualizada_em: agora_ms(),
                processo: Arc::clone(&processo),
            };
            let snap = reg.snapshot();
            let turno = TurnoPreparado {
                agente,
                pasta: reg.pasta.clone(),
                cli_session_id: None,
                processo,
            };
            guard.sessoes.push_back(reg);
            podar_capacidade(&mut guard.sessoes, &mut evicted);
            (snap, turno)
        };
        for slot in evicted {
            let _ = encerrar_processo(&slot);
        }
        Ok((snap, turno))
    }

    pub fn definir_quadro_id(&self, sessao_id: &str, quadro_id: String) -> bool {
        let mut guard = self.inner.lock().unwrap_or_else(PoisonError::into_inner);
        let Some(reg) = guard.sessoes.iter_mut().find(|s| s.sessao_id == sessao_id) else {
            return false;
        };
        if reg.estado == EstadoSessao::Encerrada {
            return false;
        }
        reg.quadro_id = Some(quadro_id);
        true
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
            return Err(
                "sessão não encontrada ou não está mais aberta (as sessões ficam apenas em memória e são encerradas ao reiniciar o Lumen)."
                    .to_string(),
            );
        };
        match reg.estado {
            EstadoSessao::Encerrada => Err("a sessão já foi encerrada.".to_string()),
            EstadoSessao::Executando => {
                Err("a sessão já está executando outra instrução.".to_string())
            }
            EstadoSessao::AguardandoInstrucao | EstadoSessao::Falhou => {
                if reg.conversa_perdida {
                    return Err(format!("{MSG_CONTINUACAO_SEM_ID}; abra uma nova sessão."));
                }
                if pasta_em_execucao(&guard.sessoes, &reg.pasta, Some(sessao_id)) {
                    return Err(
                        "já existe outra sessão executando nesta pasta no momento.".to_string()
                    );
                }
                Ok(reg.snapshot())
            }
        }
    }

    pub fn preparar_turno(&self, sessao_id: &str) -> Result<TurnoPreparado, String> {
        let mut guard = self.inner.lock().unwrap_or_else(PoisonError::into_inner);
        if crate::pausa_global::is_paused() {
            return Err(MSG_PAUSADO.to_string());
        }
        let idx = guard
            .sessoes
            .iter()
            .position(|s| s.sessao_id == sessao_id)
            .ok_or_else(|| {
                "sessão não encontrada ou não está mais aberta (as sessões ficam apenas em memória e são encerradas ao reiniciar o Lumen)."
                    .to_string()
            })?;
        let pasta = guard.sessoes[idx].pasta.clone();
        match guard.sessoes[idx].estado {
            EstadoSessao::Encerrada => return Err("a sessão já foi encerrada.".to_string()),
            EstadoSessao::Executando => {
                return Err("a sessão já está executando outra instrução.".to_string());
            }
            EstadoSessao::AguardandoInstrucao | EstadoSessao::Falhou => {}
        }
        if guard.sessoes[idx].conversa_perdida {
            return Err(format!("{MSG_CONTINUACAO_SEM_ID}; abra uma nova sessão."));
        }
        if pasta_em_execucao(&guard.sessoes, &pasta, Some(sessao_id)) {
            return Err("já existe outra sessão executando nesta pasta no momento.".to_string());
        }
        let reg = &mut guard.sessoes[idx];
        {
            let mut slot = reg.processo.lock().unwrap_or_else(PoisonError::into_inner);
            slot.cancelado = false;
            slot.ativo = None;
        }
        reg.estado = EstadoSessao::Executando;
        reg.atualizada_em = agora_ms();
        Ok(TurnoPreparado {
            agente: reg.agente,
            pasta: reg.pasta.clone(),
            cli_session_id: reg.cli_session_id.clone(),
            processo: Arc::clone(&reg.processo),
        })
    }

    pub fn finalizar_turno(
        &self,
        sessao_id: &str,
        resultado: &ResultadoTurno,
    ) -> Option<SnapshotSessao> {
        let mut evicted: Vec<Arc<Mutex<SlotProcesso>>> = Vec::new();
        let snap = {
            let mut guard = self.inner.lock().unwrap_or_else(PoisonError::into_inner);
            let reg = guard
                .sessoes
                .iter_mut()
                .find(|s| s.sessao_id == sessao_id)?;
            // Nunca sobrescreve um encerramento explícito feito durante a execução.
            if reg.estado == EstadoSessao::Encerrada {
                return Some(reg.snapshot());
            }
            if resultado.conversa_perdida {
                reg.conversa_perdida = true;
                reg.cli_session_id = None;
            } else if let Some(ref sid) = resultado.cli_session_id {
                if let Some(valid) = validar_cli_session_id(sid) {
                    reg.cli_session_id = Some(valid);
                }
            }
            reg.ultimo_resultado = Some(redigir_texto(&resultado.resumo, MAX_RESULTADO_CHARS));
            reg.estado = if resultado.ok && !resultado.conversa_perdida {
                EstadoSessao::AguardandoInstrucao
            } else {
                EstadoSessao::Falhou
            };
            reg.atualizada_em = agora_ms();
            let snap = reg.snapshot();
            podar_capacidade(&mut guard.sessoes, &mut evicted);
            snap
        };
        for slot in evicted {
            let _ = encerrar_processo(&slot);
        }
        Some(snap)
    }

    /// Encerra a sessão, mata o processo e seus netos se houver e devolve
    /// `(snapshot, transicionou, quadro_id, fim_certo)`. Sem `com_clique`, recusa a sessão que está
    /// executando: a conferência é feita sob a mesma trava que encerra.
    pub fn encerrar(
        &self,
        sessao_id: &str,
        com_clique: bool,
    ) -> Result<(SnapshotSessao, bool, Option<String>, bool), String> {
        let (mut snap, transicionou, quadro_id, proc_slot) = {
            let mut guard = self.inner.lock().unwrap_or_else(PoisonError::into_inner);
            let Some(reg) = guard.sessoes.iter_mut().find(|s| s.sessao_id == sessao_id) else {
                return Err(
                    "sessão não encontrada ou não está mais aberta (as sessões ficam apenas em memória e são encerradas ao reiniciar o Lumen)."
                        .to_string(),
                );
            };
            if !com_clique && reg.estado == EstadoSessao::Executando {
                return Err(
                    "a sessão começou a executar agora; peça o encerramento de novo para o dono aprovar."
                        .to_string(),
                );
            }
            let transicionou = reg.estado != EstadoSessao::Encerrada;
            reg.estado = EstadoSessao::Encerrada;
            reg.atualizada_em = agora_ms();
            (
                reg.snapshot(),
                transicionou,
                reg.quadro_id.clone(),
                Arc::clone(&reg.processo),
            )
        };
        let fim_certo = encerrar_processo(&proc_slot);
        if let Some(updated) = self.snapshot(sessao_id) {
            snap = updated;
        }
        Ok((snap, transicionou, quadro_id, fim_certo))
    }

    /// Mata os turnos em andamento por pausa global. A sessão só deixa de estar `Executando` em
    /// `finalizar_turno`: um turno velho nunca escreve por cima de um novo.
    pub fn pausar_ativas(&self) {
        let slots: Vec<Arc<Mutex<SlotProcesso>>> = {
            let guard = self.inner.lock().unwrap_or_else(PoisonError::into_inner);
            guard
                .sessoes
                .iter()
                .filter(|reg| reg.estado == EstadoSessao::Executando)
                .map(|reg| Arc::clone(&reg.processo))
                .collect()
        };
        for slot in slots {
            let _ = encerrar_processo(&slot);
        }
    }

    pub fn encerrar_todas(&self) {
        let slots: Vec<Arc<Mutex<SlotProcesso>>> = {
            let mut guard = self.inner.lock().unwrap_or_else(PoisonError::into_inner);
            let agora = agora_ms();
            guard
                .sessoes
                .iter_mut()
                .map(|reg| {
                    reg.estado = EstadoSessao::Encerrada;
                    reg.atualizada_em = agora;
                    Arc::clone(&reg.processo)
                })
                .collect()
        };
        for slot in slots {
            let _ = encerrar_processo(&slot);
        }
    }
}

pub fn global() -> &'static GerenciadorSessoes {
    static GLOBAL: OnceLock<GerenciadorSessoes> = OnceLock::new();
    GLOBAL.get_or_init(GerenciadorSessoes::default)
}

pub fn pausar_ativas() {
    global().pausar_ativas();
}

pub fn shutdown_all() {
    global().encerrar_todas();
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    struct TestDir {
        path: PathBuf,
    }

    impl TestDir {
        fn new(prefix: &str) -> Self {
            let path = std::env::temp_dir().join(format!(
                "lumen-sessao-{prefix}-{}-{}",
                std::process::id(),
                agora_ms()
            ));
            let _ = std::fs::remove_dir_all(&path);
            std::fs::create_dir_all(&path).unwrap();
            Self { path }
        }
    }

    impl Drop for TestDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.path);
        }
    }

    fn find_node() -> PathBuf {
        crate::platform::cli_candidates("node")
            .into_iter()
            .next()
            .expect("node.exe precisa estar disponível para testar o executor real")
    }

    #[test]
    fn montar_args_turno_segue_contrato_dos_tres_clis_sem_shell() {
        let instrucao = "Explique \"x\"; & | ^ %PATH% $(id) `z`\nsegunda linha";
        let pasta = "C:\\sintetico\\repo";

        // Claude 1º turno: -p --session-id <uuid v4> --allowedTools ... --disallowedTools ... --output-format json <texto>
        let claude_1 = montar_args_turno(AgenteSessao::Claude, None, pasta, instrucao).unwrap();
        assert_eq!(claude_1[0], "-p");
        assert_eq!(claude_1[1], "--session-id");
        assert_eq!(claude_1[2].len(), 36);
        assert_eq!(claude_1[2].chars().nth(14), Some('4'));
        assert_eq!(
            &claude_1[3..],
            &[
                "--allowedTools",
                "Read,Grep,Glob,Edit,Write",
                "--disallowedTools",
                "Bash,WebFetch,WebSearch,Task",
                "--output-format",
                "json",
                instrucao,
            ]
        );

        // Claude seguinte: --resume <uuid> no lugar de --session-id
        let claude_2 =
            montar_args_turno(AgenteSessao::Claude, Some("sid-123"), pasta, instrucao).unwrap();
        assert_eq!(
            claude_2,
            vec![
                "-p",
                "--resume",
                "sid-123",
                "--allowedTools",
                "Read,Grep,Glob,Edit,Write",
                "--disallowedTools",
                "Bash,WebFetch,WebSearch,Task",
                "--output-format",
                "json",
                instrucao,
            ]
        );

        // Agy 1º turno e seguinte (--conversation <id> antes de -p)
        assert_eq!(
            montar_args_turno(AgenteSessao::Agy, None, pasta, instrucao).unwrap(),
            vec![
                "--mode",
                "accept-edits",
                "--output-format",
                "json",
                "-p",
                instrucao
            ]
        );
        assert_eq!(
            montar_args_turno(AgenteSessao::Agy, Some("conv-789"), pasta, instrucao).unwrap(),
            vec![
                "--mode",
                "accept-edits",
                "--output-format",
                "json",
                "--conversation",
                "conv-789",
                "-p",
                instrucao,
            ]
        );

        // Codex 1º turno e seguinte (resume <id> <texto>)
        assert_eq!(
            montar_args_turno(AgenteSessao::Codex, None, pasta, instrucao).unwrap(),
            vec![
                "exec",
                "--json",
                "--sandbox",
                "workspace-write",
                "-c",
                "sandbox_workspace_write.network_access=false",
                "--skip-git-repo-check",
                "--cd",
                pasta,
                instrucao,
            ]
        );
        assert_eq!(
            montar_args_turno(AgenteSessao::Codex, Some("thr-456"), pasta, instrucao).unwrap(),
            vec![
                "exec",
                "--json",
                "--sandbox",
                "workspace-write",
                "-c",
                "sandbox_workspace_write.network_access=false",
                "--skip-git-repo-check",
                "--cd",
                pasta,
                "resume",
                "thr-456",
                instrucao,
            ]
        );

        // session_id hostil é ignorado como flag
        let hostil = montar_args_turno(
            AgenteSessao::Claude,
            Some("--dangerously-skip-permissions"),
            pasta,
            "ok",
        )
        .unwrap();
        assert_eq!(hostil[1], "--session-id");

        // Instrução hostil continua recusada por delegar::validar_pedido
        for ruim in ["", "   ", "--flag", "/cmd", "!shell", "#mem", "a\0b"] {
            assert!(montar_args_turno(AgenteSessao::Claude, None, pasta, ruim).is_err());
        }
    }

    #[test]
    fn leitores_de_saida_dos_tres_clis_tratam_sucesso_erro_invalido_vazio_e_id_ausente() {
        // Claude OK
        let claude_ok = parse_cli_output(
            AgenteSessao::Claude,
            None,
            br#"{"type":"result","subtype":"success","is_error":false,"result":"Tudo certo","session_id":"uuid-111","permission_denials":[]}"#,
            b"",
            true,
            Some(0),
            false,
        );
        assert!(claude_ok.ok);
        assert_eq!(claude_ok.cli_session_id.as_deref(), Some("uuid-111"));
        assert_eq!(claude_ok.resumo, "Tudo certo");

        // Claude 1º turno falhou antes de criar a conversa -> cli_session_id fica None mesmo se veio eco
        let claude_fail_1 = parse_cli_output(
            AgenteSessao::Claude,
            None,
            br#"{"is_error":true,"result":"Falha ao autenticar","session_id":"uuid-nao-criado"}"#,
            b"",
            false,
            Some(1),
            false,
        );
        assert!(!claude_fail_1.ok);
        assert!(claude_fail_1.cli_session_id.is_none());

        // Claude sem session_id -> falha clara "não foi possível continuar esta conversa"
        let claude_sem_id = parse_cli_output(
            AgenteSessao::Claude,
            Some("uuid-111"),
            br#"{"is_error":false,"result":"ok","permission_denials":[]}"#,
            b"",
            true,
            Some(0),
            false,
        );
        assert!(!claude_sem_id.ok);
        assert!(claude_sem_id.conversa_perdida);
        assert!(claude_sem_id.resumo.contains(MSG_CONTINUACAO_SEM_ID));

        // Claude JSON inválido e vazio
        assert!(
            !parse_cli_output(
                AgenteSessao::Claude,
                None,
                b"{ruim",
                b"",
                true,
                Some(0),
                false
            )
            .ok
        );
        assert!(!parse_cli_output(AgenteSessao::Claude, None, b"", b"", true, Some(0), false).ok);

        // Agy OK
        let agy_ok = parse_cli_output(
            AgenteSessao::Agy,
            None,
            br#"{"conversation_id":"conv-222","status":"SUCCESS","response":"Feito no agy"}"#,
            b"",
            true,
            Some(0),
            false,
        );
        assert!(agy_ok.ok);
        assert_eq!(agy_ok.cli_session_id.as_deref(), Some("conv-222"));
        assert_eq!(agy_ok.resumo, "Feito no agy");

        // Agy erro, id ausente, campo ausente, inválido, vazio
        assert!(
            !parse_cli_output(
                AgenteSessao::Agy,
                None,
                br#"{"conversation_id":"conv-222","status":"ERROR","response":"Falhou"}"#,
                b"",
                true,
                Some(0),
                false,
            )
            .ok
        );
        let agy_sem_id = parse_cli_output(
            AgenteSessao::Agy,
            Some("conv-222"),
            br#"{"status":"SUCCESS","response":"ok"}"#,
            b"",
            true,
            Some(0),
            false,
        );
        assert!(!agy_sem_id.ok);
        assert!(agy_sem_id.conversa_perdida);
        assert!(agy_sem_id.resumo.contains(MSG_CONTINUACAO_SEM_ID));
        assert!(
            !parse_cli_output(
                AgenteSessao::Agy,
                None,
                br#"{"conversation_id":"c1","status":"SUCCESS"}"#,
                b"",
                true,
                Some(0),
                false,
            )
            .ok
        );
        assert!(!parse_cli_output(AgenteSessao::Agy, None, b"nope", b"", true, Some(0), false).ok);
        assert!(!parse_cli_output(AgenteSessao::Agy, None, b"  ", b"", true, Some(0), false).ok);

        // Claude com `verbose` ligado: lista de eventos, o desfecho é o `result`.
        let claude_lista = parse_cli_output(
            AgenteSessao::Claude,
            None,
            br#"[{"type":"system","subtype":"init","session_id":"sid-9"},{"type":"assistant"},{"type":"result","subtype":"success","is_error":false,"result":"ok","session_id":"sid-9","permission_denials":[]}]"#,
            b"",
            true,
            Some(0),
            false,
        );
        assert!(claude_lista.ok);
        assert_eq!(claude_lista.resumo, "ok");
        assert_eq!(claude_lista.cli_session_id.as_deref(), Some("sid-9"));
        assert!(
            !parse_cli_output(
                AgenteSessao::Claude,
                None,
                br#"[{"type":"system"}]"#,
                b"",
                true,
                Some(0),
                false,
            )
            .ok
        );

        // Codex JSONL OK
        let codex_jsonl = concat!(
            "{\"type\":\"thread.started\",\"thread_id\":\"thr-333\"}\n",
            "{\"type\":\"turn.started\"}\n",
            "{\"type\":\"item.completed\",\"item\":{\"id\":\"i1\",\"type\":\"agent_message\",\"text\":\"Linha 1\"}}\n",
            "{\"type\":\"item.completed\",\"item\":{\"id\":\"i2\",\"type\":\"agent_message\",\"text\":\"Linha 2\"}}\n",
            "{\"type\":\"turn.completed\"}\n"
        );
        let codex_ok = parse_cli_output(
            AgenteSessao::Codex,
            None,
            codex_jsonl.as_bytes(),
            b"",
            true,
            Some(0),
            false,
        );
        assert!(codex_ok.ok);
        assert_eq!(codex_ok.cli_session_id.as_deref(), Some("thr-333"));
        assert_eq!(codex_ok.resumo, "Linha 1\nLinha 2");

        // Codex turn.failed, error, id ausente, campo text ausente, JSONL inválido, vazio
        let codex_failed = parse_cli_output(
            AgenteSessao::Codex,
            None,
            br#"{"type":"thread.started","thread_id":"thr-1"}
{"type":"turn.failed","error":{"message":"sandbox negou"}}"#,
            b"",
            true,
            Some(0),
            false,
        );
        assert!(!codex_failed.ok);
        assert!(codex_failed.resumo.contains("sandbox negou"));

        let codex_err = parse_cli_output(
            AgenteSessao::Codex,
            None,
            br#"{"type":"error","message":"falha de rede"}"#,
            b"",
            false,
            Some(1),
            false,
        );
        assert!(!codex_err.ok);
        assert!(codex_err.resumo.contains("falha de rede"));

        let codex_sem_id = parse_cli_output(
            AgenteSessao::Codex,
            Some("thr-333"),
            br#"{"type":"item.completed","item":{"type":"agent_message","text":"sem id"}}"#,
            b"",
            true,
            Some(0),
            false,
        );
        assert!(!codex_sem_id.ok);
        assert!(codex_sem_id.conversa_perdida);
        assert!(codex_sem_id.resumo.contains(MSG_CONTINUACAO_SEM_ID));

        assert!(
            !parse_cli_output(
                AgenteSessao::Codex,
                None,
                br#"{"type":"thread.started","thread_id":"thr-1"}
{"type":"item.completed","item":{"type":"agent_message"}}"#,
                b"",
                true,
                Some(0),
                false,
            )
            .ok
        );
        assert!(
            !parse_cli_output(
                AgenteSessao::Codex,
                None,
                b"not json",
                b"",
                true,
                Some(0),
                false
            )
            .ok
        );
        assert!(!parse_cli_output(AgenteSessao::Codex, None, b"", b"", true, Some(0), false).ok);
    }

    #[test]
    fn redigir_texto_mascara_segredos_e_caminhos_sem_corte_de_160_chars() {
        let prefixo = "palavra ".repeat(40); // > 300 chars
        let bruto = format!(
            "{prefixo} token = \"sk-ant-segredo123456\" Bearer abcdef1234567890 C:\\Users\\alice\\segredo.txt /home/usuario/.ssh/id_rsa fim"
        );
        let redigido = redigir_texto(&bruto, MAX_RESULTADO_CHARS);
        assert!(redigido.chars().count() > 300);
        assert!(!redigido.contains("sk-ant-"));
        assert!(!redigido.contains("abcdef1234567890"));
        assert!(!redigido.contains("alice"));
        assert!(!redigido.contains("/home/usuario"));
        assert!(redigido.contains("[redigido]"));
        assert!(redigido.contains("[caminho]"));
        assert!(redigido.ends_with("fim"));
    }

    #[test]
    fn redigir_texto_mantem_linhas_e_mascara_segredo_na_linha_de_baixo() {
        assert_eq!(
            redigir_texto("Feito.\r\n\n- a\n- b", 100),
            "Feito.\n- a\n- b"
        );
        let redigido = redigir_texto("Authorization: Bearer\nabcdef1234567890\nfim", 200);
        assert!(!redigido.contains("abcdef1234567890"));
        assert!(redigido.ends_with("\nfim"));
        for bruto in [
            "token:\nsegredoCurto123\nfim".to_string(),
            "password\n= segredoCurto123".to_string(),
            "token=\"parte1\nsegredoCurto123\"\nfim".to_string(),
            format!("{} token = segredoCurto123", "ab ".repeat(37)),
            format!(
                "C:\\Users\\alice\\{}segredoCurto123.txt",
                "pasta\\".repeat(30)
            ),
        ] {
            let redigido = redigir_texto(&bruto, 4_000);
            assert!(!redigido.contains("segredoCurto123"), "{redigido}");
        }
        let aspa_solta = format!("diz \"oi {}", "palavra ".repeat(60));
        assert!(redigir_texto(&aspa_solta, 4_000).chars().count() > 400);
    }

    /// Prova com o Claude Code e o Antigravity instalados e logados: gasta cota, por isso é manual.
    /// `cargo test --lib prova_real_dois_turnos -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn prova_real_dois_turnos_na_mesma_conversa() {
        for agente in ["claude", "agy"] {
            let dir = TestDir::new(&format!("prova-{agente}"));
            std::fs::write(dir.path.join("nota.txt"), "um\n").unwrap();
            let ger = GerenciadorSessoes::default();
            let pasta = dir.path.to_string_lossy().to_string();
            let (snap, turno) = ger
                .registrar_e_preparar_primeiro_turno(agente, &pasta, "prop-1")
                .unwrap();
            let r1 = executar_turno_cli(
                &turno,
                "A palavra combinada é jabuti. Acrescente a linha dois no arquivo nota.txt e responda só: ok",
            );
            println!("{agente} turno 1: {} {}", r1.ok, r1.resumo);
            assert!(r1.ok);
            ger.finalizar_turno(&snap.sessao_id, &r1);
            let conteudo = std::fs::read_to_string(dir.path.join("nota.txt")).unwrap();
            assert!(conteudo.contains("dois"), "{agente}: {conteudo}");

            let turno2 = ger.preparar_turno(&snap.sessao_id).unwrap();
            assert_eq!(turno2.cli_session_id, r1.cli_session_id);
            let r2 = executar_turno_cli(&turno2, "Qual é a palavra combinada? Responda só ela.");
            println!("{agente} turno 2: {} {}", r2.ok, r2.resumo);
            assert!(r2.ok && r2.resumo.to_lowercase().contains("jabuti"));
        }
    }

    #[test]
    fn fluxo_pelo_executor_real_passa_id_do_primeiro_turno_para_o_segundo_nos_tres_clis() {
        let dir = TestDir::new("real-exec");
        let node = find_node();
        let pasta_str = dir.path.to_string_lossy().into_owned();

        for (agente, mode, flag_esperada, id_esperado) in [
            (
                AgenteSessao::Claude,
                "claude",
                "--resume",
                "uuid-claude-real-1",
            ),
            (
                AgenteSessao::Agy,
                "agy",
                "--conversation",
                "conv-agy-real-1",
            ),
            (AgenteSessao::Codex, "codex", "resume", "thr-codex-real-1"),
        ] {
            let script = dir.path.join(format!("fake-{mode}.cjs"));
            let args_log = dir.path.join(format!("args-{mode}.jsonl"));
            let script_body = format!(
                r#"
const fs = require('fs');
const args = process.argv.slice(2);
const logFile = {log_file};
const mode = {mode_str};
fs.appendFileSync(logFile, JSON.stringify(args) + '\n');
if (mode === 'claude') {{
  console.log(JSON.stringify({{
    type: 'result',
    is_error: false,
    result: 'ok claude ' + args[args.length - 1],
    session_id: 'uuid-claude-real-1',
    permission_denials: []
  }}));
}} else if (mode === 'agy') {{
  console.log(JSON.stringify({{
    conversation_id: 'conv-agy-real-1',
    status: 'SUCCESS',
    response: 'ok agy ' + args[args.length - 1]
  }}));
}} else if (mode === 'codex') {{
  console.log(JSON.stringify({{ type: 'thread.started', thread_id: 'thr-codex-real-1' }}));
  console.log(JSON.stringify({{ type: 'item.completed', item: {{ type: 'agent_message', text: 'ok codex ' + args[args.length - 1] }} }}));
}}
"#,
                log_file = serde_json::to_string(&args_log.to_string_lossy()).unwrap(),
                mode_str = serde_json::to_string(mode).unwrap(),
            );
            std::fs::write(&script, script_body).unwrap();

            let g = GerenciadorSessoes::default();
            let (snap, t1) = g
                .registrar_e_preparar_primeiro_turno(agente.as_str(), &pasta_str, "prop-1")
                .unwrap();
            let res1 = executar_turno_cli_com_programa(
                &t1,
                "Primeiro pedido",
                Some((node.clone(), vec![script.to_string_lossy().into_owned()])),
            );
            assert!(res1.ok, "1º turno falhou para {mode}: {}", res1.resumo);
            assert_eq!(res1.cli_session_id.as_deref(), Some(id_esperado));
            g.finalizar_turno(&snap.sessao_id, &res1);

            let t2 = g.preparar_turno(&snap.sessao_id).unwrap();
            assert_eq!(t2.cli_session_id.as_deref(), Some(id_esperado));
            let res2 = executar_turno_cli_com_programa(
                &t2,
                "Segundo pedido",
                Some((node.clone(), vec![script.to_string_lossy().into_owned()])),
            );
            assert!(res2.ok, "2º turno falhou para {mode}: {}", res2.resumo);

            let logged: Vec<Vec<String>> = std::fs::read_to_string(&args_log)
                .unwrap()
                .lines()
                .map(|l| serde_json::from_str(l).unwrap())
                .collect();
            assert_eq!(logged.len(), 2);
            assert_eq!(
                logged[0].last().map(String::as_str),
                Some("Primeiro pedido")
            );
            assert_eq!(logged[1].last().map(String::as_str), Some("Segundo pedido"));
            let pos = logged[1]
                .iter()
                .position(|a| a == flag_esperada)
                .expect("2º turno deve receber a flag de continuação");
            assert_eq!(logged[1][pos + 1], id_esperado);
        }
    }

    #[test]
    fn claude_primeiro_turno_falho_nao_usa_resume_e_sem_id_recusa_continuacao() {
        let dir = TestDir::new("claude-sem-id");
        let node = find_node();
        let script = dir.path.join("claude-fail.cjs");
        let args_log = dir.path.join("args.jsonl");
        let stage_file = dir.path.join("stage.txt");
        std::fs::write(&stage_file, "fail_1").unwrap();
        let script_body = format!(
            r#"
const fs = require('fs');
const args = process.argv.slice(2);
fs.appendFileSync({log_file}, JSON.stringify(args) + '\n');
const stage = fs.readFileSync({stage_file}, 'utf8').trim();
if (stage === 'fail_1') {{
  console.log(JSON.stringify({{ is_error: true, result: 'falha inicial', session_id: 'nao-existe' }}));
  process.exit(1);
}}
console.log(JSON.stringify({{ is_error: false, result: 'sem id agora', permission_denials: [] }}));
"#,
            log_file = serde_json::to_string(&args_log.to_string_lossy()).unwrap(),
            stage_file = serde_json::to_string(&stage_file.to_string_lossy()).unwrap(),
        );
        std::fs::write(&script, script_body).unwrap();

        let g = GerenciadorSessoes::default();
        let pasta_str = dir.path.to_string_lossy().into_owned();
        let (snap, t1) = g
            .registrar_e_preparar_primeiro_turno("claude", &pasta_str, "prop-f")
            .unwrap();
        let res1 = executar_turno_cli_com_programa(
            &t1,
            "Tentativa 1",
            Some((node.clone(), vec![script.to_string_lossy().into_owned()])),
        );
        assert!(!res1.ok);
        assert!(res1.cli_session_id.is_none());
        g.finalizar_turno(&snap.sessao_id, &res1);

        // 2ª tentativa após 1º turno falho não pode passar --resume de id inexistente.
        std::fs::write(&stage_file, "no_id").unwrap();
        let t2 = g.preparar_turno(&snap.sessao_id).unwrap();
        assert!(t2.cli_session_id.is_none());
        let res2 = executar_turno_cli_com_programa(
            &t2,
            "Tentativa 2",
            Some((node, vec![script.to_string_lossy().into_owned()])),
        );
        assert!(!res2.ok);
        assert!(res2.conversa_perdida);
        assert!(res2.resumo.contains(MSG_CONTINUACAO_SEM_ID));
        g.finalizar_turno(&snap.sessao_id, &res2);

        let logged: Vec<Vec<String>> = std::fs::read_to_string(&args_log)
            .unwrap()
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect();
        assert!(!logged[1].contains(&"--resume".to_string()));
        assert!(logged[1].contains(&"--session-id".to_string()));

        // Depois de terminar sem id legível, nunca começa conversa nova em silêncio.
        let err = g.validar_para_instrucao(&snap.sessao_id).unwrap_err();
        assert!(err.contains(MSG_CONTINUACAO_SEM_ID));
        assert!(g.preparar_turno(&snap.sessao_id).is_err());
    }

    #[cfg(windows)]
    #[test]
    fn encerrar_mata_neto_segurando_pipe_em_poucos_segundos_e_libera_pasta() {
        let dir = TestDir::new("neto-pipe");
        let node = find_node();
        let script = dir.path.join("spawn-grandchild.cjs");
        let flag = dir.path.join("ready.txt");
        let script_body = format!(
            r#"
const {{ spawn }} = require('child_process');
const fs = require('fs');
// Neto herda stdout/stderr e dorme 60s segurando o pipe.
spawn(process.execPath, ['-e', 'setTimeout(() => {{}}, 60000)'], {{ stdio: 'inherit' }});
fs.writeFileSync({flag_file}, '1');
setTimeout(() => {{}}, 60000);
"#,
            flag_file = serde_json::to_string(&flag.to_string_lossy()).unwrap(),
        );
        std::fs::write(&script, script_body).unwrap();

        let g = GerenciadorSessoes::default();
        let pasta_str = dir.path.to_string_lossy().into_owned();
        let (snap, t1) = g
            .registrar_e_preparar_primeiro_turno("agy", &pasta_str, "prop-neto")
            .unwrap();

        let g_turn = g.clone();
        let script_c = script.clone();
        let node_c = node.clone();
        let sid = snap.sessao_id.clone();
        let handle = std::thread::spawn(move || {
            let res = executar_turno_cli_com_programa(
                &t1,
                "Segura pipe",
                Some((node_c, vec![script_c.to_string_lossy().into_owned()])),
            );
            g_turn.finalizar_turno(&sid, &res);
            res
        });

        let wait_start = Instant::now();
        while !flag.exists() {
            assert!(wait_start.elapsed() < Duration::from_secs(5));
            std::thread::sleep(Duration::from_millis(20));
        }

        let kill_start = Instant::now();
        let (enc, mudou, _, fim_certo) = g.encerrar(&snap.sessao_id, true).unwrap();
        let res = handle.join().unwrap();
        assert!(kill_start.elapsed() < Duration::from_secs(5));
        assert!(mudou);
        assert!(fim_certo);
        assert_eq!(enc.estado, EstadoSessao::Encerrada);
        assert!(res.cancelado);

        // Próxima sessão na mesma pasta é aceita imediatamente.
        assert!(g.validar_para_abrir(&pasta_str).is_ok());
    }

    #[test]
    fn ids_opacos_capacidade_nao_derruba_executando_e_mesma_pasta_e_recusada() {
        let g = GerenciadorSessoes::default();
        let (long_snap, _t_long) = g
            .registrar_e_preparar_primeiro_turno("codex", "C:\\sintetico\\repo-long", "prop-0")
            .unwrap();
        assert!(long_snap.sessao_id.starts_with("ses-"));
        assert!(long_snap.sessao_id.len() >= 20);

        // Mesma pasta enquanto executando -> recusado com motivo.
        assert!(g.validar_para_abrir("c:\\sintetico\\repo-long\\").is_err());
        assert!(g
            .registrar_e_preparar_primeiro_turno("claude", "C:\\sintetico\\repo-long", "prop-dup")
            .is_err());

        // Pastas diferentes podem rodar e encher além de MAX_SESSOES sem derrubar a em execução.
        let mut ids = HashSet::new();
        ids.insert(long_snap.sessao_id.clone());
        for i in 1..=(MAX_SESSOES + 4) {
            let pasta = format!("C:\\sintetico\\repo-{i}");
            let (snap, _turno) = g
                .registrar_e_preparar_primeiro_turno("claude", &pasta, &format!("prop-{i}"))
                .unwrap();
            assert!(ids.insert(snap.sessao_id.clone()));
            g.finalizar_turno(
                &snap.sessao_id,
                &ResultadoTurno {
                    ok: true,
                    cancelado: false,
                    conversa_perdida: false,
                    resumo: "ok".into(),
                    cli_session_id: Some(format!("sid-{i}")),
                },
            );
        }
        assert_eq!(
            g.snapshot(&long_snap.sessao_id).unwrap().estado,
            EstadoSessao::Executando
        );
    }

    #[test]
    fn pausar_ativas_mata_turno_em_andamento() {
        let dir = TestDir::new("pausa-turno");
        let node = find_node();
        let script = dir.path.join("sleep.cjs");
        let ready = dir.path.join("started.txt");
        let script_body = format!(
            r#"
const fs = require('fs');
fs.writeFileSync({ready_file}, '1');
setTimeout(() => {{}}, 60000);
"#,
            ready_file = serde_json::to_string(&ready.to_string_lossy()).unwrap(),
        );
        std::fs::write(&script, script_body).unwrap();

        let g = GerenciadorSessoes::default();
        let pasta = dir.path.to_string_lossy().into_owned();
        let (snap, t1) = g
            .registrar_e_preparar_primeiro_turno("claude", &pasta, "prop-p")
            .unwrap();
        let g_turn = g.clone();
        let sid = snap.sessao_id.clone();
        let handle = std::thread::spawn(move || {
            executar_turno_cli_com_programa(
                &t1,
                "Rodando",
                Some((node, vec![script.to_string_lossy().into_owned()])),
            )
        });

        let wait_start = Instant::now();
        while !ready.exists() {
            assert!(wait_start.elapsed() < Duration::from_secs(5));
            std::thread::sleep(Duration::from_millis(20));
        }

        g_turn.pausar_ativas();
        let res = handle.join().unwrap();
        assert!(res.cancelado);
        g.finalizar_turno(&sid, &res);
        assert_eq!(g.snapshot(&sid).unwrap().estado, EstadoSessao::Falhou);

        // Pausa entre o preparo e o início: o processo nem é criado.
        let _ = std::fs::remove_file(&ready);
        let t2 = g.preparar_turno(&sid).unwrap();
        g.pausar_ativas();
        let res2 = executar_turno_cli_com_programa(
            &t2,
            "Não deve abrir",
            Some((
                find_node(),
                vec![dir.path.join("sleep.cjs").to_string_lossy().into_owned()],
            )),
        );
        assert!(res2.cancelado);
        assert!(!ready.exists());

        // Executando não encerra sem clique.
        assert!(g.encerrar(&sid, false).is_err());
        assert!(g.encerrar(&sid, true).is_ok());
    }

    #[test]
    fn ler_pipe_ate_eof_drena_tudo_com_limite_4mb() {
        let medio = vec![b'a'; 256 * 1024];
        let cap_medio = ler_pipe_ate_eof(medio.as_slice());
        assert!(!cap_medio.truncated);
        assert_eq!(cap_medio.bytes.len(), 256 * 1024);

        let grande = vec![b'x'; MAX_OUTPUT_BYTES + 1024];
        let cap_grande = ler_pipe_ate_eof(grande.as_slice());
        assert!(cap_grande.truncated);
        assert_eq!(cap_grande.bytes.len(), MAX_OUTPUT_BYTES);
    }

    #[test]
    fn snapshot_nao_expoe_pasta_nem_instrucao() {
        let g = GerenciadorSessoes::default();
        let (snap, _) = g
            .registrar_e_preparar_primeiro_turno("agy", "C:\\sintetico\\segredo-pasta", "prop-1")
            .unwrap();
        let json = serde_json::to_string(&snap).unwrap();
        assert!(!json.contains("segredo-pasta"));
        assert!(!json.contains("pasta"));
        assert!(!json.contains("tarefa"));
    }
}
