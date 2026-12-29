//! J14: o pedido falado entra no chat do Lumen.
//!
//! O texto reconhecido depois de « OK Coucou » (e o da tecla de comando que as regras de `command`
//! não entendem) vira um turno de `chat_send_with_mochi`, o mesmo do chat digitado: as mesmas
//! ferramentas, as mesmas permissões, os mesmos cartões. Este arquivo não tem registro de
//! ferramentas, nem permissão, nem aprovação próprios.
//!
//! - Ação de risco médio ou alto: o cartão é o mesmo e só o clique aprova (`TauriApprovalRequester`).
//!   Enquanto um cartão espera, o que se diz não vira turno: dizer "sim" não aprova nem cancela
//!   o cartão (`decidir`), e o Lumen avisa que aguarda o clique (por voz se a saída de voz estiver
//!   ligada; com "Só texto" o aviso aparece só em texto na pílula).
//! - Nada aqui grava áudio: o texto vem de `speech::transcribe`, de amostras em memória.
//!
//! Só consulta o estado do chat enquanto um turno falado corre (um temporizador de 300 ms dentro do
//! turno); nada fica ligado com a ilha escondida.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{mpsc, Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde_json::json;
use tauri::{AppHandle, Manager};

use super::{brain, show, VoiceView};
use crate::mochi::{approval_bridge::TauriApprovalRequester, host, MochiRuntime};
use crate::text_fold::normalize_utterance;
use crate::voice_control::{
    can_trigger_tool, classify_route, evaluate_voice_stop, merge_clarification_utterance,
    ConversationSession, InternalCommandKind, PendingClarification, RouteDecision, SpeechUtterance,
    StopAction, TurnStatus, VoiceDestination, VoiceStopInput, DEFAULT_CLARIFICATION_TTL_MS,
};

/// Um pedido falado maior que isto é cortado: ninguém dita um parágrafo para o chat.
pub const MAX_PEDIDO: usize = 1000;

const VOLUME_STEP: i64 = 10;

/// Quantos turnos falados estão em andamento (o atalho de comando os para).
static TURNOS_VOZ_ATIVOS: AtomicUsize = AtomicUsize::new(0);

/// Sessão efêmera de conversa em memória (0 % de CPU ociosa, sem temporizadores).
fn sessao_conversa() -> &'static Mutex<ConversationSession> {
    static SESSAO: OnceLock<Mutex<ConversationSession>> = OnceLock::new();
    SESSAO.get_or_init(|| Mutex::new(ConversationSession::new()))
}

struct TurnoAtivoGuard;

impl TurnoAtivoGuard {
    fn entrar() -> Self {
        TURNOS_VOZ_ATIVOS.fetch_add(1, Ordering::SeqCst);
        Self
    }
}

impl Drop for TurnoAtivoGuard {
    fn drop(&mut self) {
        TURNOS_VOZ_ATIVOS.fetch_sub(1, Ordering::SeqCst);
    }
}

pub fn turno_em_andamento() -> bool {
    TURNOS_VOZ_ATIVOS.load(Ordering::SeqCst) > 0
}

pub fn sessao_tem_turno_ativo() -> bool {
    let sessao = sessao_conversa().lock().unwrap_or_else(|e| e.into_inner());
    session_tem_turno_ativo(&sessao)
}

pub fn limpar_clarificacao_pendente() {
    let mut sessao = sessao_conversa().lock().unwrap_or_else(|e| e.into_inner());
    sessao.clear_pending_clarification();
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Interrompe o turno ativo na sessão de conversa (usado por `voice::parar`).
/// Devolve `true` se havia um turno ativo que foi marcado como interrompido.
pub fn interromper_turno_ativo() -> bool {
    let mut sessao = sessao_conversa().lock().unwrap_or_else(|e| e.into_inner());
    let ativo = session_tem_turno_ativo(&sessao);
    if ativo {
        sessao.interrupt_active_turn();
    }
    ativo
}

fn session_tem_turno_ativo(session: &ConversationSession) -> bool {
    session.active_turn.as_ref().is_some_and(|t| {
        matches!(
            t.status,
            TurnStatus::Active | TurnStatus::SuspendedByNewSpeech
        )
    })
}

/// Constrói uma `SpeechUtterance` final para o roteamento determinístico de voz.
pub fn final_utterance(text: impl Into<String>, destination: VoiceDestination) -> SpeechUtterance {
    SpeechUtterance {
        text: text.into(),
        is_final: true,
        destination,
        has_selection: false,
        command_mode_enabled: true,
    }
}

/// Como envolver o texto quando a rota encaminha o pedido ao chat.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PromptWrapper {
    /// Texto falado direto (wake word / tecla de comando).
    Direto,
    /// Modo PC do agente de voz (`flow/agente.rs::mensagem_pc`).
    Pc { todos_apps: bool },
    /// Modo Web do agente de voz (`flow/agente.rs::mensagem_web`).
    Web,
}

pub fn aplicar_wrapper(prompt: &str, wrapper: PromptWrapper) -> String {
    match wrapper {
        PromptWrapper::Direto => prompt.to_string(),
        PromptWrapper::Pc { todos_apps } => crate::flow::agente::mensagem_pc(todos_apps, prompt),
        PromptWrapper::Web => crate::flow::agente::mensagem_web(prompt),
    }
}

/// Ação decidida para uma fala após checagens de cartão pendente, parada por voz e roteamento.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AcaoVoz {
    /// Há um cartão esperando o clique: nenhuma frase aprova ou cancela.
    AguardarClique,
    /// Frase de parada reconhecida durante turno ativo.
    Interromper { liberar_entradas: bool },
    /// Pedido ambíguo: exibir pergunta de esclarecimento em pt-BR na pílula e parar antes do chat.
    Clarificar(String),
    /// Comando interno determinístico: executar localmente sem chamar o chat LLM.
    ComandoInterno(InternalCommandKind),
    /// Turno liberado para `chat_voice_turn` com `turn_id` monotônico.
    EnviarChat { turn_id: u64, prompt: String },
    /// Transcrição provisória, ditado literal ou fora de escopo: não aciona ferramentas nem chat.
    Ignorar,
}

/// Planeja a ação para uma `SpeechUtterance` usando `evaluate_voice_stop`, `can_trigger_tool`,
/// `classify_route` e `ConversationSession`.
pub fn planejar_turno(
    session: &mut ConversationSession,
    utterance: &SpeechUtterance,
    cartao_aguardando: bool,
    wrapper: PromptWrapper,
) -> AcaoVoz {
    planejar_turno_em(session, utterance, cartao_aguardando, wrapper, now_ms())
}

/// Variante determinística de `planejar_turno` com relógio explícito (em ms) para TTL de esclarecimento.
pub fn planejar_turno_em(
    session: &mut ConversationSession,
    utterance: &SpeechUtterance,
    cartao_aguardando: bool,
    wrapper: PromptWrapper,
    agora_ms: u64,
) -> AcaoVoz {
    // Regra "Nada enviado sozinho": enquanto um cartão espera clique, nenhuma fala aprova nem cancela.
    if cartao_aguardando && !utterance.text.trim().is_empty() {
        return AcaoVoz::AguardarClique;
    }

    // Interrupção por voz durante um turno ativo (nunca aprova cartão).
    let stop_signal = evaluate_voice_stop(&VoiceStopInput {
        text: utterance.text.clone(),
        is_final: utterance.is_final,
        session_active: session_tem_turno_ativo(session),
        destination: utterance.destination,
        is_own_tts: false,
        from_screen_text: false,
    });
    if stop_signal.triggered {
        session.interrupt_active_turn();
        return AcaoVoz::Interromper {
            liberar_entradas: stop_signal.action == StopAction::StopAndReleaseInputs,
        };
    }

    // Ditado literal e transcrição provisória nunca disparam ferramentas nem consomem esclarecimento.
    if !utterance.is_final || utterance.destination == VoiceDestination::Dictate {
        return AcaoVoz::Ignorar;
    }

    let texto_limpo = pedido_do_texto(&utterance.text).unwrap_or_default();
    let pending = session.take_pending_clarification_if_valid(agora_ms);
    let normalizada = if let Some(ref p) = pending {
        SpeechUtterance {
            text: merge_clarification_utterance(p, &texto_limpo),
            destination: p.destination,
            ..utterance.clone()
        }
    } else {
        SpeechUtterance {
            text: texto_limpo.clone(),
            ..utterance.clone()
        }
    };

    let pode_disparar = can_trigger_tool(&normalizada);
    let rota = classify_route(&normalizada);

    match rota {
        RouteDecision::AmbiguousRequest {
            reason,
            candidate_interpretation,
            clarification_prompt,
        } => {
            if let Some(prev_pending) = pending {
                // Se o usuário abandonou a pergunta anterior e iniciou outro pedido ambíguo diferente,
                // substitui o esclarecimento pendente; caso contrário, encerra após 1 tentativa para não entrar em loop.
                let standalone = SpeechUtterance {
                    text: texto_limpo.clone(),
                    ..utterance.clone()
                };
                if let RouteDecision::AmbiguousRequest {
                    reason: standalone_reason,
                    candidate_interpretation: standalone_candidate,
                    clarification_prompt: standalone_prompt,
                } = classify_route(&standalone)
                {
                    if standalone_reason != prev_pending.reason {
                        session.set_pending_clarification(PendingClarification {
                            reason: standalone_reason,
                            original_utterance: texto_limpo,
                            destination: standalone.destination,
                            candidate_interpretation: standalone_candidate,
                            expires_at_ms: agora_ms.saturating_add(DEFAULT_CLARIFICATION_TTL_MS),
                            retries_used: 0,
                        });
                        return AcaoVoz::Clarificar(standalone_prompt);
                    }
                }
                session.clear_pending_clarification();
                return AcaoVoz::Ignorar;
            }

            session.set_pending_clarification(PendingClarification {
                reason,
                original_utterance: normalizada.text,
                destination: normalizada.destination,
                candidate_interpretation,
                expires_at_ms: agora_ms.saturating_add(DEFAULT_CLARIFICATION_TTL_MS),
                retries_used: 0,
            });
            AcaoVoz::Clarificar(clarification_prompt)
        }
        _ if !pode_disparar => AcaoVoz::Ignorar,
        RouteDecision::InternalCommand(cmd) => AcaoVoz::ComandoInterno(cmd),
        RouteDecision::CompositePcChat { prompt } => {
            let turn = session.submit_final_utterance(&prompt);
            AcaoVoz::EnviarChat {
                turn_id: turn.turn_id,
                prompt: aplicar_wrapper(&turn.effective_intent, wrapper),
            }
        }
        RouteDecision::ExternalAppPlan { action_summary, .. } => {
            let turn = session.submit_final_utterance(&action_summary);
            AcaoVoz::EnviarChat {
                turn_id: turn.turn_id,
                prompt: aplicar_wrapper(&turn.effective_intent, wrapper),
            }
        }
        RouteDecision::ProvisionalPreview { .. }
        | RouteDecision::LiteralDictation { .. }
        | RouteDecision::EditSelection { .. }
        | RouteDecision::NotetakerEntry { .. } => AcaoVoz::Ignorar,
    }
}

/// Valida a resposta do provedor contra o `turn_id` ativo na `ConversationSession`.
/// Respostas tardias de turnos substituídos ou interrompidos são descartadas (`None`).
pub fn finalizar_resposta_turno(
    session: &mut ConversationSession,
    turn_id: u64,
    res: Result<crate::chat::ChatReply, String>,
) -> Option<brain::Reply> {
    let check = session.accept_provider_response(turn_id);
    if !check.accepted {
        crate::log::line(format!(
            "voice: discarding late reply (turn {}, active {})",
            check.response_turn_id, check.active_turn_id
        ));
        return None;
    }
    if let Some(active) = session.active_turn.as_mut() {
        if active.turn_id == turn_id {
            active.status = TurnStatus::Completed;
        }
    }
    Some(resposta(res))
}

/// O texto reconhecido, pronto para o chat: espaços normalizados e no máximo `MAX_PEDIDO` letras.
/// `None` quando não sobrou nada.
pub fn pedido_do_texto(heard: &str) -> Option<String> {
    let limpo = heard.split_whitespace().collect::<Vec<_>>().join(" ");
    if limpo.is_empty() {
        return None;
    }
    Some(limpo.chars().take(MAX_PEDIDO).collect())
}

/// O que fazer com uma frase ouvida.
#[allow(dead_code)]
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Destino {
    /// Um turno do chat, com este texto.
    Enviar(String),
    /// Há um cartão esperando o clique: a frase não faz nada.
    AguardarClique,
    /// Nada utilizável.
    Vazio,
}

/// Decide pela frase e pelo estado do cartão. Com um cartão em aberto, nenhuma frase (nem "sim",
/// nem "aprovar") começa turno, aprova ou cancela: só o clique decide.
#[allow(dead_code)]
pub fn decidir(heard: &str, cartao_aguardando: bool) -> Destino {
    let Some(pedido) = pedido_do_texto(heard) else {
        return Destino::Vazio;
    };
    if cartao_aguardando {
        return Destino::AguardarClique;
    }
    Destino::Enviar(pedido)
}

/// O aviso sai uma vez por cartão: quando ele aparece, não a cada olhada.
pub fn precisa_avisar(pendente: bool, ja_avisado: bool) -> bool {
    pendente && !ja_avisado
}

pub fn aviso_clique() -> String {
    crate::i18n::t("Waiting for your click on the card.")
}

fn resposta(res: Result<crate::chat::ChatReply, String>) -> brain::Reply {
    match res {
        Ok(reply) => brain::Reply {
            text: brain::spoken_text(&reply.text),
            acted: true,
        },
        Err(err) => {
            // O erro pode citar o pedido: o registro leva só o tamanho.
            crate::log::line(format!(
                "voice: chat turn failed ({} caracteres)",
                err.chars().count()
            ));
            brain::Reply {
                text: crate::i18n::t("The chat could not answer."),
                acted: false,
            }
        }
    }
}

/// Resposta de um turno de voz com indicador explícito de esclarecimento pendente.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RespostaVoz {
    pub text: String,
    pub acted: bool,
    pub needs_clarification: bool,
}

impl From<brain::Reply> for RespostaVoz {
    fn from(reply: brain::Reply) -> Self {
        Self {
            text: reply.text,
            acted: reply.acted,
            needs_clarification: false,
        }
    }
}

/// Resultado do planejamento para callers que despacham o chat de forma assíncrona.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DespachoVoz {
    Imediata(RespostaVoz),
    ChatAssincrono { turn_id: u64, prompt: String },
}

/// Planeja um pedido falado sem bloquear em chat: comandos locais, clarificações e paradas
/// voltam imediatamente, e turnos de chat voltam prontos para `executar_chat_assincrono`.
pub fn despachar(app: &AppHandle, utterance: SpeechUtterance) -> DespachoVoz {
    despachar_com_wrapper(app, utterance, PromptWrapper::Direto)
}

pub fn despachar_com_wrapper(
    app: &AppHandle,
    utterance: SpeechUtterance,
    wrapper: PromptWrapper,
) -> DespachoVoz {
    let runtime = app.state::<MochiRuntime>().inner().clone();
    let acao = {
        let mut sessao = sessao_conversa().lock().unwrap_or_else(|e| e.into_inner());
        planejar_turno(
            &mut sessao,
            &utterance,
            runtime.has_pending_approval(),
            wrapper,
        )
    };

    match acao {
        AcaoVoz::AguardarClique => DespachoVoz::Imediata(RespostaVoz {
            text: aviso_clique(),
            acted: false,
            needs_clarification: false,
        }),
        AcaoVoz::Interromper { liberar_entradas } => {
            if liberar_entradas {
                super::parar(app);
            }
            DespachoVoz::Imediata(RespostaVoz {
                text: crate::i18n::t("Stopped."),
                acted: false,
                needs_clarification: false,
            })
        }
        AcaoVoz::Clarificar(prompt) => DespachoVoz::Imediata(RespostaVoz {
            text: prompt,
            acted: false,
            needs_clarification: true,
        }),
        AcaoVoz::ComandoInterno(cmd) => {
            DespachoVoz::Imediata(executar_comando_interno(app, cmd).into())
        }
        AcaoVoz::Ignorar => DespachoVoz::Imediata(RespostaVoz {
            text: String::new(),
            acted: false,
            needs_clarification: false,
        }),
        AcaoVoz::EnviarChat { turn_id, prompt } => DespachoVoz::ChatAssincrono { turn_id, prompt },
    }
}

/// Executa o turno de chat no runtime assíncrono do Tauri e devolve o canal de resultado
/// sem bloquear a thread de captura de áudio (`coucou-voice`).
pub fn executar_chat_assincrono(
    app: AppHandle,
    turn_id: u64,
    prompt: String,
) -> mpsc::Receiver<Option<RespostaVoz>> {
    let (tx, rx) = mpsc::channel();
    let runtime = app.state::<MochiRuntime>().inner().clone();
    let guard = TurnoAtivoGuard::entrar();
    tauri::async_runtime::spawn(async move {
        let _guard = guard;
        let res = turno_chat(&app, &runtime, prompt).await;
        let mut sessao = sessao_conversa().lock().unwrap_or_else(|e| e.into_inner());
        let reply = finalizar_resposta_turno(&mut sessao, turn_id, res).map(RespostaVoz::from);
        let _ = tx.send(reply);
    });
    rx
}

/// O pedido falado, passando por roteamento determinístico, checagem de ambiguidade e guarda de turno.
pub fn pedir(app: &AppHandle, utterance: SpeechUtterance) -> RespostaVoz {
    pedir_com_wrapper(app, utterance, PromptWrapper::Direto)
}

/// Variante de `pedir` que preserva os wrappers de prompt PC ou Web quando a rota vai ao chat.
pub fn pedir_com_wrapper(
    app: &AppHandle,
    utterance: SpeechUtterance,
    wrapper: PromptWrapper,
) -> RespostaVoz {
    match despachar_com_wrapper(app, utterance, wrapper) {
        DespachoVoz::Imediata(reply) => reply,
        DespachoVoz::ChatAssincrono { turn_id, prompt } => {
            let runtime = app.state::<MochiRuntime>().inner().clone();
            let _guard = TurnoAtivoGuard::entrar();
            let res = tauri::async_runtime::block_on(turno_chat(app, &runtime, prompt));
            let mut sessao = sessao_conversa().lock().unwrap_or_else(|e| e.into_inner());
            finalizar_resposta_turno(&mut sessao, turn_id, res)
                .map(RespostaVoz::from)
                .unwrap_or(RespostaVoz {
                    text: String::new(),
                    acted: false,
                    needs_clarification: false,
                })
        }
    }
}

fn formatar_busca_notas(query: &str, titulos: &[String]) -> (String, bool) {
    match titulos {
        [] => (
            format!("Não encontrei nenhuma nota sobre \"{query}\"."),
            false,
        ),
        [unico] => (format!("Encontrei a nota \"{unico}\"."), true),
        varios => {
            let lista = varios
                .iter()
                .map(|t| format!("\"{t}\""))
                .collect::<Vec<_>>()
                .join(", ");
            (format!("Encontrei {} notas: {lista}.", varios.len()), true)
        }
    }
}

fn formatar_lista_tarefas(
    scope: &str,
    achadas: &[crate::tasks::model::TodoItem],
    total: usize,
) -> String {
    let rotulo = match scope {
        "hoje" => "para hoje",
        "amanha" => "para amanhã",
        _ => "abertas",
    };
    if total == 0 {
        return format!("Você não tem tarefas {rotulo}.");
    }
    let resumo = achadas
        .iter()
        .map(|item| match item.due_time.as_deref() {
            Some(hora) if !hora.is_empty() => format!("{} às {hora}", item.text),
            _ => item.text.clone(),
        })
        .collect::<Vec<_>>()
        .join("; ");
    if total > achadas.len() {
        let restantes = total - achadas.len();
        format!("Tarefas {rotulo} ({total}): {resumo} e mais {restantes}.")
    } else {
        format!("Tarefas {rotulo} ({total}): {resumo}.")
    }
}

fn volume_delta_do_texto(summary: &str) -> Option<i64> {
    let norm = normalize_utterance(summary);
    if norm.contains("aumentar volume") {
        Some(VOLUME_STEP)
    } else if norm.contains("diminuir volume") {
        Some(-VOLUME_STEP)
    } else {
        None
    }
}

async fn ajustar_volume_relativo(app: &AppHandle, delta: i64) -> Result<String, String> {
    let runtime: MochiRuntime = app.state::<MochiRuntime>().inner().clone();
    let (run_id, cancel_rx) = runtime.begin_run();
    let requester = TauriApprovalRequester::for_run(app.clone(), runtime.clone(), run_id);
    let ctx = host::context(crate::integrations::PAUSED.load(Ordering::Relaxed)).await;
    let res = async {
        let lido = runtime
            .invoke_tool(
                "audio",
                json!({ "acao": "ler" }),
                &ctx,
                &requester,
                cancel_rx.clone(),
            )
            .await
            .map_err(|e| e.to_string())?;
        let atual = lido.output["nivel"]
            .as_i64()
            .ok_or_else(|| "Não consegui ler o volume atual.".to_string())?;
        let novo = (atual + delta).clamp(0, 100);
        let aplicado = runtime
            .invoke_tool(
                "audio",
                json!({ "acao": "definir_volume", "nivel": novo }),
                &ctx,
                &requester,
                cancel_rx,
            )
            .await
            .map_err(|e| e.to_string())?;
        Ok(aplicado.audit_summary)
    }
    .await;
    runtime.finish_run(run_id);
    res
}

fn executar_comando_interno(app: &AppHandle, cmd: InternalCommandKind) -> brain::Reply {
    match cmd {
        InternalCommandKind::OpenNotetaker => {
            crate::show_hub(app, Some("notes"));
            brain::Reply {
                text: "Anotador aberto.".into(),
                acted: true,
            }
        }
        InternalCommandKind::SearchNote { query } => {
            let titulos = crate::notes::buscar_locais(app, &query, 3);
            let (text, acted) = formatar_busca_notas(&query, &titulos);
            if acted {
                crate::show_hub(app, Some("notes"));
            }
            brain::Reply { text, acted }
        }
        InternalCommandKind::ListTasks { scope } => {
            let Some(mgr) = crate::tasks::get(app) else {
                return brain::Reply {
                    text: "As tarefas locais não estão disponíveis agora.".into(),
                    acted: false,
                };
            };
            let abertas = mgr.open_items();
            let busca = crate::tasks::ferramentas::Busca::de_args(&json!({
                "quando": scope,
                "limite": 5,
            }));
            let (achadas, total) = crate::tasks::ferramentas::buscar(
                &abertas,
                &busca,
                crate::tasks::model::now_utc_ms(),
            );
            brain::Reply {
                text: formatar_lista_tarefas(&scope, &achadas, total),
                acted: true,
            }
        }
        InternalCommandKind::QuickRule { summary, .. } => {
            if let Some((tool, args)) = super::command::parse(&summary) {
                match tauri::async_runtime::block_on(super::command::run_tool(app, tool, args)) {
                    Ok(text) => brain::Reply { text, acted: true },
                    Err(text) => brain::Reply { text, acted: false },
                }
            } else if let Some(delta) = volume_delta_do_texto(&summary) {
                match tauri::async_runtime::block_on(ajustar_volume_relativo(app, delta)) {
                    Ok(text) => brain::Reply { text, acted: true },
                    Err(text) => brain::Reply { text, acted: false },
                }
            } else {
                brain::Reply {
                    text: "Qual nível de brilho ou volume você quer definir (de 0 a 100)?".into(),
                    acted: false,
                }
            }
        }
    }
}

async fn turno_chat(
    app: &AppHandle,
    runtime: &MochiRuntime,
    texto: String,
) -> Result<crate::chat::ChatReply, String> {
    let fut = crate::chat_voice_turn(app, texto);
    tokio::pin!(fut);
    let mut avisado = false;
    loop {
        tokio::select! {
            res = &mut fut => return res,
            _ = tokio::time::sleep(Duration::from_millis(300)) => {
                let pendente = runtime.has_pending_approval();
                if precisa_avisar(pendente, avisado) {
                    avisar(app);
                }
                avisado = pendente;
            }
        }
    }
}

/// Mostra e, se a saída de voz estiver ligada, diz que o Lumen aguarda o clique.
fn avisar(app: &AppHandle) {
    let texto = aviso_clique();
    show(
        app,
        Some(VoiceView {
            phase: "speaking".into(),
            heard: String::new(),
            answer: texto.clone(),
        }),
    );
    let app = app.clone();
    std::thread::Builder::new()
        .name("lumen-voice-aviso".into())
        .spawn(move || super::speak(&app, &texto))
        .ok();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_spoken_text_is_cleaned_and_bounded() {
        assert_eq!(
            pedido_do_texto("  volume   20%  \n").as_deref(),
            Some("volume 20%")
        );
        assert_eq!(pedido_do_texto("   "), None);
        let longo = "a".repeat(MAX_PEDIDO + 50);
        assert_eq!(pedido_do_texto(&longo).unwrap().chars().count(), MAX_PEDIDO);
    }

    #[test]
    fn a_spoken_request_becomes_a_chat_turn() {
        assert_eq!(
            decidir("Volume 20%.", false),
            Destino::Enviar("Volume 20%.".into())
        );
        assert_eq!(decidir("", false), Destino::Vazio);
    }

    #[test]
    fn saying_yes_never_approves_or_cancels_a_waiting_card() {
        for frase in [
            "sim",
            "Sim.",
            "pode",
            "aprovar",
            "permitir sempre",
            "ok",
            "volume 20%",
        ] {
            assert_eq!(decidir(frase, true), Destino::AguardarClique, "{frase}");
        }
    }

    #[test]
    fn the_notice_comes_once_per_card() {
        assert!(precisa_avisar(true, false));
        assert!(!precisa_avisar(true, true));
        assert!(!precisa_avisar(false, false));
        assert!(!precisa_avisar(false, true));
    }

    #[test]
    fn the_notice_text_exists() {
        assert!(!aviso_clique().is_empty());
    }

    /// J14.3: nenhum código de voz grava áudio em disco. O reconhecimento recebe as amostras em
    /// memória; só o Notetaker (`notes/`, `speech/audio.rs`) tem um gravador de WAV, e nenhum
    /// arquivo de voz o usa nem escreve arquivos.
    #[test]
    fn voice_code_never_writes_audio_to_disk() {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("src")
            .join("voice");
        let proibidos = [
            "WavWriter",
            "File::create",
            "fs::write",
            "OpenOptions",
            ".wav\"",
            "create_new(",
        ];
        let mut lidos = 0;
        for entry in std::fs::read_dir(&dir).unwrap() {
            let path = entry.unwrap().path();
            if path.extension().and_then(|e| e.to_str()) != Some("rs") {
                continue;
            }
            let src = std::fs::read_to_string(&path).unwrap();
            // O código de produção termina onde começa o módulo de testes.
            let producao = src.split("#[cfg(test)]").next().unwrap();
            for p in proibidos {
                assert!(!producao.contains(p), "{} usa {p}", path.display());
            }
            lidos += 1;
        }
        assert!(lidos >= 5, "os arquivos de voz não foram encontrados");
    }

    #[test]
    fn undated_task_and_missing_target_return_portuguese_clarification_before_chat() {
        let mut session = ConversationSession::new();

        let undated = final_utterance("crie uma tarefa amanhã", VoiceDestination::AskLumen);
        let acao = planejar_turno(&mut session, &undated, false, PromptWrapper::Direto);
        match acao {
            AcaoVoz::Clarificar(prompt) => {
                assert!(prompt.contains("horário"), "prompt inesperado: {prompt}");
            }
            outro => panic!("esperava Clarificar, veio {outro:?}"),
        }
        assert!(
            session.active_turn.is_none(),
            "pedido ambíguo não abre turno no chat"
        );

        let sem_alvo = final_utterance("procure a nota", VoiceDestination::AskLumen);
        assert!(matches!(
            planejar_turno(&mut session, &sem_alvo, false, PromptWrapper::Direto),
            AcaoVoz::Clarificar(_)
        ));
    }

    #[test]
    fn internal_commands_route_locally_without_chat_turn() {
        let mut session = ConversationSession::new();

        let abrir = final_utterance("abra o anotador", VoiceDestination::AskLumen);
        assert_eq!(
            planejar_turno(
                &mut session,
                &abrir,
                false,
                PromptWrapper::Pc { todos_apps: false }
            ),
            AcaoVoz::ComandoInterno(InternalCommandKind::OpenNotetaker)
        );

        let tarefas = final_utterance("minhas tarefas de hoje", VoiceDestination::AskLumen);
        assert_eq!(
            planejar_turno(&mut session, &tarefas, false, PromptWrapper::Direto),
            AcaoVoz::ComandoInterno(InternalCommandKind::ListTasks {
                scope: "hoje".into()
            })
        );

        let buscar = final_utterance("procure a nota Pauta", VoiceDestination::AskLumen);
        assert_eq!(
            planejar_turno(&mut session, &buscar, false, PromptWrapper::Direto),
            AcaoVoz::ComandoInterno(InternalCommandKind::SearchNote {
                query: "Pauta".into()
            })
        );

        let volume = final_utterance("aumentar volume", VoiceDestination::AskLumen);
        assert!(matches!(
            planejar_turno(&mut session, &volume, false, PromptWrapper::Direto),
            AcaoVoz::ComandoInterno(InternalCommandKind::QuickRule { .. })
        ));
        assert!(
            session.active_turn.is_none(),
            "comandos internos nunca abrem turno de chat"
        );
    }

    #[test]
    fn chat_routes_preserve_pc_and_web_wrappers_and_monotonic_turn_ids() {
        let mut session = ConversationSession::new();

        let pc_utt = final_utterance("crie uma tarefa amanhã às 14h", VoiceDestination::AskLumen);
        let AcaoVoz::EnviarChat {
            turn_id: t1,
            prompt,
        } = planejar_turno(
            &mut session,
            &pc_utt,
            false,
            PromptWrapper::Pc { todos_apps: false },
        )
        else {
            panic!("esperava EnviarChat");
        };
        assert_eq!(t1, 1);
        assert!(prompt.starts_with("No PC: crie uma tarefa amanhã às 14h"));

        let web_utt = final_utterance("pesquise previsão do tempo", VoiceDestination::Navigate);
        let AcaoVoz::EnviarChat {
            turn_id: t2,
            prompt,
        } = planejar_turno(&mut session, &web_utt, false, PromptWrapper::Web)
        else {
            panic!("esperava EnviarChat para Navigate");
        };
        assert!(t2 > t1);
        assert!(prompt.starts_with("Na web: pesquise previsão do tempo"));

        // Resposta tardia do turno 1 é descartada após o turno 2 substituí-lo.
        let late = finalizar_resposta_turno(
            &mut session,
            t1,
            Ok(crate::chat::ChatReply {
                text: "resposta antiga".into(),
            }),
        );
        assert!(
            late.is_none(),
            "resposta tardia de turn_id antigo deve ser descartada"
        );

        // Resposta do turno ativo atual é aceita.
        let current = finalizar_resposta_turno(
            &mut session,
            t2,
            Ok(crate::chat::ChatReply {
                text: "Previsão: sol.".into(),
            }),
        );
        assert_eq!(
            current.as_ref().map(|r| r.text.as_str()),
            Some("Previsão: sol.")
        );
        assert_eq!(
            session.active_turn.as_ref().map(|t| t.status),
            Some(TurnStatus::Completed)
        );
    }

    #[test]
    fn voice_stop_interrupts_active_turn_and_rejects_late_reply_without_approving_card() {
        let mut session = ConversationSession::new();
        let req = final_utterance(
            "abra o Bloco de Notas e escreva pauta",
            VoiceDestination::AskLumen,
        );
        let AcaoVoz::EnviarChat { turn_id, .. } =
            planejar_turno(&mut session, &req, false, PromptWrapper::Direto)
        else {
            panic!("esperava EnviarChat");
        };

        // Com cartão esperando clique, até frase de parada ou aprovação não aprova nem cancela.
        let sim = final_utterance("sim", VoiceDestination::AskLumen);
        assert_eq!(
            planejar_turno(&mut session, &sim, true, PromptWrapper::Direto),
            AcaoVoz::AguardarClique
        );

        // Sem cartão pendente, frase de parada interrompe o turno ativo.
        let pare = final_utterance("pare", VoiceDestination::AskLumen);
        assert_eq!(
            planejar_turno(&mut session, &pare, false, PromptWrapper::Direto),
            AcaoVoz::Interromper {
                liberar_entradas: true
            }
        );

        // Resposta tardia após interrupção é descartada.
        let late = finalizar_resposta_turno(
            &mut session,
            turn_id,
            Ok(crate::chat::ChatReply {
                text: "tarde demais".into(),
            }),
        );
        assert!(late.is_none());
    }

    #[test]
    fn provisional_and_dictation_utterances_never_trigger_chat() {
        let mut session = ConversationSession::new();
        let partial = SpeechUtterance {
            text: "crie uma tarefa amanhã às 14h".into(),
            is_final: false,
            destination: VoiceDestination::AskLumen,
            has_selection: false,
            command_mode_enabled: true,
        };
        assert_eq!(
            planejar_turno(&mut session, &partial, false, PromptWrapper::Direto),
            AcaoVoz::Ignorar
        );

        let dictate = final_utterance("abra o anotador", VoiceDestination::Dictate);
        assert_eq!(
            planejar_turno(&mut session, &dictate, false, PromptWrapper::Direto),
            AcaoVoz::Ignorar
        );
    }

    #[test]
    fn local_note_and_task_formatters_return_pt_br_summaries() {
        assert_eq!(
            formatar_busca_notas("Pauta", &[]),
            ("Não encontrei nenhuma nota sobre \"Pauta\".".into(), false)
        );
        assert_eq!(
            formatar_busca_notas("Pauta", &["Pauta semanal".into()]),
            ("Encontrei a nota \"Pauta semanal\".".into(), true)
        );
        assert_eq!(
            formatar_lista_tarefas("hoje", &[], 0),
            "Você não tem tarefas para hoje."
        );
        assert_eq!(volume_delta_do_texto("aumentar volume"), Some(VOLUME_STEP));
        assert_eq!(volume_delta_do_texto("diminuir volume"), Some(-VOLUME_STEP));
    }

    #[test]
    fn missing_time_clarification_saves_merges_and_reroutes_to_chat() {
        let mut session = ConversationSession::new();
        let req = final_utterance("crie uma tarefa para amanhã", VoiceDestination::AskLumen);
        let acao = planejar_turno_em(&mut session, &req, false, PromptWrapper::Direto, 1_000);
        assert!(matches!(acao, AcaoVoz::Clarificar(_)));
        assert!(session.pending_clarification.is_some());

        let answer = final_utterance("às 15h", VoiceDestination::AskLumen);
        let resolved =
            planejar_turno_em(&mut session, &answer, false, PromptWrapper::Direto, 5_000);
        match resolved {
            AcaoVoz::EnviarChat { prompt, .. } => {
                assert_eq!(prompt, "crie uma tarefa para amanhã às 15h");
            }
            other => panic!("esperava EnviarChat após resposta de horário, veio {other:?}"),
        }
        assert!(session.pending_clarification.is_none());
    }

    #[test]
    fn missing_target_clarification_saves_merges_and_reroutes_to_internal_command() {
        let mut session = ConversationSession::new();
        let req = final_utterance("procure a nota", VoiceDestination::AskLumen);
        assert!(matches!(
            planejar_turno_em(&mut session, &req, false, PromptWrapper::Direto, 2_000),
            AcaoVoz::Clarificar(_)
        ));
        assert!(session.pending_clarification.is_some());

        let answer = final_utterance("Pauta semanal", VoiceDestination::AskLumen);
        assert_eq!(
            planejar_turno_em(&mut session, &answer, false, PromptWrapper::Direto, 4_000),
            AcaoVoz::ComandoInterno(InternalCommandKind::SearchNote {
                query: "Pauta semanal".into()
            })
        );
        assert!(session.pending_clarification.is_none());
    }

    #[test]
    fn expired_or_malformed_clarification_clears_stale_state_without_looping() {
        let mut session = ConversationSession::new();
        let req = final_utterance("crie uma tarefa amanhã", VoiceDestination::AskLumen);
        assert!(matches!(
            planejar_turno_em(&mut session, &req, false, PromptWrapper::Direto, 1_000),
            AcaoVoz::Clarificar(_)
        ));

        // Resposta fora do tópico não entra em loop e limpa o estado pendente.
        let off_topic = final_utterance("não sei ainda", VoiceDestination::AskLumen);
        assert_eq!(
            planejar_turno_em(
                &mut session,
                &off_topic,
                false,
                PromptWrapper::Direto,
                2_000
            ),
            AcaoVoz::Ignorar
        );
        assert!(session.pending_clarification.is_none());

        // Esclarecimento expirado é descartado sem mesclar com a nova fala.
        assert!(matches!(
            planejar_turno_em(&mut session, &req, false, PromptWrapper::Direto, 10_000),
            AcaoVoz::Clarificar(_)
        ));
        let late_answer = final_utterance("às 15h", VoiceDestination::AskLumen);
        match planejar_turno_em(
            &mut session,
            &late_answer,
            false,
            PromptWrapper::Direto,
            10_000 + DEFAULT_CLARIFICATION_TTL_MS + 1,
        ) {
            AcaoVoz::EnviarChat { prompt, .. } => assert_eq!(prompt, "às 15h"),
            other => panic!("esperava roteamento independente após expiração, veio {other:?}"),
        }
        assert!(session.pending_clarification.is_none());
    }

    #[test]
    fn refinements_forward_effective_intent_for_composite_chat_and_external_app_plan() {
        let mut session = ConversationSession::new();

        // 1. CompositePcChat + refinement
        let first = final_utterance("pesquise telas AMOLED", VoiceDestination::AskLumen);
        assert!(matches!(
            planejar_turno(
                &mut session,
                &first,
                false,
                PromptWrapper::Pc { todos_apps: false }
            ),
            AcaoVoz::EnviarChat { .. }
        ));

        let refine_chat = final_utterance("apenas de hoje", VoiceDestination::AskLumen);
        match planejar_turno(
            &mut session,
            &refine_chat,
            false,
            PromptWrapper::Pc { todos_apps: false },
        ) {
            AcaoVoz::EnviarChat { prompt, .. } => {
                assert!(
                    prompt.contains("pesquise telas AMOLED + filtro: apenas de hoje"),
                    "prompt não preservou effective_intent: {prompt}"
                );
                assert!(prompt.starts_with("No PC: "));
            }
            other => panic!("esperava EnviarChat refinado, veio {other:?}"),
        }

        // 2. ExternalAppPlan + refinement
        let ext_first = final_utterance(
            "abra o Bloco de Notas e liste arquivos",
            VoiceDestination::AskLumen,
        );
        assert!(matches!(
            planejar_turno(&mut session, &ext_first, false, PromptWrapper::Web),
            AcaoVoz::EnviarChat { .. }
        ));

        let refine_ext = final_utterance(
            "sem arquivos antigos no Bloco de Notas",
            VoiceDestination::AskLumen,
        );
        match planejar_turno(&mut session, &refine_ext, false, PromptWrapper::Web) {
            AcaoVoz::EnviarChat { prompt, .. } => {
                assert!(
                    prompt.contains(
                        "abra o Bloco de Notas e liste arquivos + filtro: sem arquivos antigos no Bloco de Notas"
                    ),
                    "prompt ExternalAppPlan não preservou effective_intent: {prompt}"
                );
                assert!(prompt.starts_with("Na web: "));
            }
            other => panic!("esperava EnviarChat refinado para ExternalAppPlan, veio {other:?}"),
        }
    }

    #[test]
    fn pending_approval_card_blocks_speech_even_with_pending_clarification_and_dictate_is_literal()
    {
        let mut session = ConversationSession::new();
        let req = final_utterance("procure a nota", VoiceDestination::AskLumen);
        assert!(matches!(
            planejar_turno_em(&mut session, &req, false, PromptWrapper::Direto, 1_000),
            AcaoVoz::Clarificar(_)
        ));
        assert!(session.pending_clarification.is_some());

        // Cartão aguardando clique bloqueia qualquer frase, mesmo com esclarecimento pendente.
        let reply = final_utterance("Pauta", VoiceDestination::AskLumen);
        assert_eq!(
            planejar_turno_em(&mut session, &reply, true, PromptWrapper::Direto, 2_000),
            AcaoVoz::AguardarClique
        );
        assert!(
            session.pending_clarification.is_some(),
            "esclarecimento não deve ser consumido enquanto cartão aguarda clique"
        );

        // Ditado literal nunca consome nem mescla esclarecimento pendente.
        let dictate = final_utterance("Pauta", VoiceDestination::Dictate);
        assert_eq!(
            planejar_turno_em(&mut session, &dictate, false, PromptWrapper::Direto, 3_000),
            AcaoVoz::Ignorar
        );
        assert!(
            session.pending_clarification.is_some(),
            "ditado literal não deve consumir esclarecimento pendente"
        );
    }
}
