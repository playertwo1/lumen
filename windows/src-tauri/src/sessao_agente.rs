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

/// Dados internos necessários para disparar o próximo turno fora do lock do gerenciador.
#[derive(Clone)]
pub struct TurnoPreparado {
    #[cfg_attr(not(test), allow(dead_code))]
    pub sessao_id: String,
    pub agente: AgenteSessao,
    pub pasta: String,
    pub cli_session_id: Option<String>,
    pub processo: Arc<Mutex<Option<std::process::Child>>>,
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
    processo: Arc<Mutex<Option<std::process::Child>>>,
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
            args.extend(["-p".to_string(), texto]);
        }
        AgenteSessao::Codex => {
            args.push("exec".to_string());
            if let Some(id) = sid {
                args.extend(["resume".to_string(), id]);
            }
            args.push(texto);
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

fn encerrar_processo(slot: &Arc<Mutex<Option<std::process::Child>>>) {
    let maybe_child = slot.lock().unwrap_or_else(PoisonError::into_inner).take();
    if let Some(mut child) = maybe_child {
        let _ = child.kill();
        let _ = child.wait();
    }
}

fn ler_pipe_limitado<R: Read>(mut reader: R) -> Vec<u8> {
    let mut buf = Vec::new();
    let mut chunk = [0u8; 4096];
    while buf.len() < MAX_OUTPUT_BYTES {
        match reader.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                let take = n.min(MAX_OUTPUT_BYTES - buf.len());
                buf.extend_from_slice(&chunk[..take]);
            }
            Err(_) => break,
        }
    }
    buf
}

/// Executa um turno direto via `Command::new` (sem shell), monitorando encerramento limpo, pausa global e timeout.
pub fn executar_turno_cli(turno: &TurnoPreparado, instrucao: &str) -> ResultadoTurno {
    if crate::pausa_global::is_paused() {
        return ResultadoTurno {
            ok: false,
            cancelado: true,
            resumo: "turno interrompido pela pausa global".to_string(),
            cli_session_id: None,
        };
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
    let stdout_task = stdout_pipe.map(|r| std::thread::spawn(move || ler_pipe_limitado(r)));
    let stderr_task = stderr_pipe.map(|r| std::thread::spawn(move || ler_pipe_limitado(r)));

    {
        let mut slot = turno
            .processo
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        *slot = Some(child);
    }

    aguardar_processo_turno(
        &turno.processo,
        stdout_task,
        stderr_task,
        crate::pausa_global::is_paused,
    )
}

fn aguardar_processo_turno(
    processo: &Arc<Mutex<Option<std::process::Child>>>,
    stdout_task: Option<std::thread::JoinHandle<Vec<u8>>>,
    stderr_task: Option<std::thread::JoinHandle<Vec<u8>>>,
    esta_pausado: impl Fn() -> bool,
) -> ResultadoTurno {
    let deadline = Instant::now() + TURN_TIMEOUT;
    let mut exit_status: Option<std::process::ExitStatus> = None;
    let mut cancelado = false;
    let mut interrompido_por_pausa = false;
    let mut erro_espera: Option<String> = None;

    loop {
        if esta_pausado() {
            encerrar_processo(processo);
            cancelado = true;
            interrompido_por_pausa = true;
            break;
        }
        let state = {
            let mut slot = processo.lock().unwrap_or_else(PoisonError::into_inner);
            match slot.as_mut() {
                None => Err(()),
                Some(child) => match child.try_wait() {
                    Ok(Some(status)) => {
                        let _ = slot.take();
                        Ok(Some(status))
                    }
                    Ok(None) => {
                        if Instant::now() >= deadline {
                            if let Some(mut c) = slot.take() {
                                let _ = c.kill();
                                let _ = c.wait();
                            }
                            Ok(None)
                        } else {
                            // Continua esperando fora do lock.
                            return_wait_sentinel(&mut erro_espera)
                        }
                    }
                    Err(e) => {
                        let _ = slot.take();
                        erro_espera = Some(e.to_string());
                        Ok(None)
                    }
                },
            }
        };

        match state {
            Err(()) => {
                cancelado = true;
                break;
            }
            Ok(Some(status)) => {
                exit_status = Some(status);
                break;
            }
            Ok(None) => {
                if erro_espera.is_none() && Instant::now() < deadline {
                    std::thread::sleep(POLL_INTERVAL);
                    continue;
                }
                break;
            }
        }
    }

    let stdout_bytes = stdout_task.and_then(|h| h.join().ok()).unwrap_or_default();
    let stderr_bytes = stderr_task.and_then(|h| h.join().ok()).unwrap_or_default();

    if cancelado {
        return ResultadoTurno {
            ok: false,
            cancelado: true,
            resumo: if interrompido_por_pausa {
                "turno interrompido pela pausa global".to_string()
            } else {
                "sessão encerrada durante o turno".to_string()
            },
            cli_session_id: None,
        };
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

    let stdout_text = String::from_utf8_lossy(&stdout_bytes);
    let stderr_text = String::from_utf8_lossy(&stderr_bytes);
    let raw = if status.success() {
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
    let ok = status.success();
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
        cli_session_id: None,
    }
}

#[inline]
fn return_wait_sentinel(
    _erro: &mut Option<String>,
) -> Result<Option<std::process::ExitStatus>, ()> {
    Ok(None)
}

impl GerenciadorSessoes {
    pub fn registrar(
        &self,
        agente_raw: &str,
        pasta: &str,
        proposta_id: &str,
        quadro_id: Option<String>,
    ) -> Result<SnapshotSessao, String> {
        let agente = AgenteSessao::from_str_id(agente_raw)
            .ok_or_else(|| "agente inválido para sessão.".to_string())?;
        let mut evicted: Vec<Arc<Mutex<Option<std::process::Child>>>> = Vec::new();
        let snap = {
            let mut guard = self.inner.lock().unwrap_or_else(PoisonError::into_inner);
            guard.next_id += 1;
            let sessao_id = format!("ses-{}", guard.next_id);
            let reg = RegistroSessao {
                sessao_id,
                agente,
                pasta: pasta.to_string(),
                proposta_id: proposta_id.to_string(),
                cli_session_id: None,
                quadro_id,
                estado: EstadoSessao::AguardandoInstrucao,
                ultimo_resultado: None,
                atualizada_em: agora_ms(),
                processo: Arc::new(Mutex::new(None)),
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
        Ok(TurnoPreparado {
            sessao_id: reg.sessao_id.clone(),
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
                Arc::clone(&reg.processo),
            )
        };
        encerrar_processo(&proc_slot);
        Ok((snap, transicionou, quadro_id))
    }

    pub fn encerrar_todas(&self) {
        let slots: Vec<Arc<Mutex<Option<std::process::Child>>>> = {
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

    #[test]
    fn montar_args_turno_sem_shell_para_claude_codex_e_agy() {
        let instrucao = "Explique \"x\"; & | ^ %PATH% $(id) `z`\nsegunda linha";
        assert_eq!(
            montar_args_turno(AgenteSessao::Claude, None, instrucao).unwrap(),
            vec!["-p", instrucao]
        );
        assert_eq!(
            montar_args_turno(AgenteSessao::Claude, Some("sid-123"), instrucao).unwrap(),
            vec!["--resume", "sid-123", "-p", instrucao]
        );
        assert_eq!(
            montar_args_turno(AgenteSessao::Codex, None, instrucao).unwrap(),
            vec!["exec", instrucao]
        );
        assert_eq!(
            montar_args_turno(AgenteSessao::Codex, Some("sid-456"), instrucao).unwrap(),
            vec!["exec", "resume", "sid-456", instrucao]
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
            vec!["-p", "ok"]
        );
        assert_eq!(
            montar_args_turno(AgenteSessao::Codex, Some("id com espaco"), "ok").unwrap(),
            vec!["exec", "ok"]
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
    fn snapshot_nao_expoe_pasta_nem_instrucao() {
        let g = GerenciadorSessoes::default();
        let snap = g
            .registrar("agy", "C:\\sintetico\\segredo-pasta", "prop-1", None)
            .unwrap();
        let json = serde_json::to_string(&snap).unwrap();
        assert!(!json.contains("segredo-pasta"));
        assert!(!json.contains("pasta"));
        assert!(!json.contains("tarefa"));
    }

    #[cfg(windows)]
    #[test]
    fn encerrar_mata_processo_ativo_sem_orfao() {
        let g = GerenciadorSessoes::default();
        let snap = g
            .registrar("claude", "C:\\sintetico\\repo", "prop-9", None)
            .unwrap();
        let turno = g.preparar_turno(&snap.sessao_id).unwrap();
        let child = Command::new("ping")
            .args(["-n", "60", "127.0.0.1"])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        {
            let mut slot = turno.processo.lock().unwrap();
            *slot = Some(child);
        }
        let (enc, mudou, _) = g.encerrar(&snap.sessao_id).unwrap();
        assert!(mudou);
        assert_eq!(enc.estado, EstadoSessao::Encerrada);
        assert!(turno.processo.lock().unwrap().is_none());
    }

    #[test]
    fn executar_turno_cli_retorna_cancelado_quando_pausa_global_esta_ativa() {
        let _guard = crate::proativo::pausa_global_test_guard();
        crate::proativo::silencio::definir_pausa_global_em_memoria_para_teste(true);
        let g = GerenciadorSessoes::default();
        let snap = g
            .registrar("claude", "C:\\sintetico\\repo", "prop-pausa", None)
            .unwrap();
        let turno = g.preparar_turno(&snap.sessao_id).unwrap();
        let res = executar_turno_cli(&turno, "Rode os testes");
        assert!(!res.ok);
        assert!(res.cancelado);
        assert!(res.resumo.contains("pausa"));
    }

    #[cfg(windows)]
    #[test]
    fn pausa_global_mata_processo_ativo_durante_poll_do_turno() {
        let _guard = crate::proativo::pausa_global_test_guard();
        let g = GerenciadorSessoes::default();
        let snap = g
            .registrar("claude", "C:\\sintetico\\repo", "prop-10", None)
            .unwrap();
        let turno = g.preparar_turno(&snap.sessao_id).unwrap();
        let child = Command::new("ping")
            .args(["-n", "60", "127.0.0.1"])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        {
            let mut slot = turno.processo.lock().unwrap();
            *slot = Some(child);
        }

        let trigger = std::thread::spawn(|| {
            std::thread::sleep(Duration::from_millis(80));
            crate::proativo::silencio::definir_pausa_global_em_memoria_para_teste(true);
        });

        let inicio = Instant::now();
        let res =
            aguardar_processo_turno(&turno.processo, None, None, crate::pausa_global::is_paused);
        let duracao = inicio.elapsed();
        trigger.join().unwrap();

        assert!(!res.ok);
        assert!(res.cancelado);
        assert!(res.resumo.contains("pausa"));
        assert!(turno.processo.lock().unwrap().is_none());
        assert!(
            duracao < Duration::from_secs(5),
            "processo deveria ser encerrado logo após ativar pausa global, levou {duracao:?}"
        );
    }
}
