// Comando de voz por atalho (M2b): uma tecla, uma frase curta, uma ferramenta.
//
// O atalho `voiceCommand` (shortcuts.rs) chama `voice_command`. O microfone fica aberto até a pessoa parar
// de falar; o modelo de ditado local escreve a frase, e `parse` a traduz por regras, sem IA, numa chamada
// das ferramentas da M2. A execução passa por `invoke_tool`, como os botões e o chat: pausa rápida,
// permissões, cartão de confirmação e registro local.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};

use super::{show, wake, VoiceView};
use crate::mochi::{approval_bridge::TauriApprovalRequester, host, MochiRuntime};
use crate::speech::{self, audio};

/// Quanto tempo se espera pela frase, contando de quando a tecla foi apertada.
const LISTEN_FOR: Duration = Duration::from_secs(8);

static BUSY: AtomicBool = AtomicBool::new(false);
/// J14.3: o botão ou o atalho de parar encerram a escuta do comando sem esperar o fim da frase.
static PARAR_ESCUTA: AtomicBool = AtomicBool::new(false);

/// Um comando de voz está escutando ou executando.
pub fn busy() -> bool {
    BUSY.load(Ordering::SeqCst)
}

/// Pede o fim da escuta em curso. `true` se havia uma.
pub fn parar_escuta() -> bool {
    let havia = busy();
    if havia {
        PARAR_ESCUTA.store(true, Ordering::SeqCst);
    }
    havia
}

/// Número de 0 a 100 dito por extenso.
fn word_value(w: &str) -> Option<i64> {
    Some(match w {
        "zero" => 0,
        "um" | "uma" => 1,
        "dois" | "duas" => 2,
        "tres" => 3,
        "quatro" => 4,
        "cinco" => 5,
        "seis" => 6,
        "sete" => 7,
        "oito" => 8,
        "nove" => 9,
        "dez" => 10,
        "onze" => 11,
        "doze" => 12,
        "treze" => 13,
        "catorze" | "quatorze" => 14,
        "quinze" => 15,
        "dezesseis" => 16,
        "dezessete" => 17,
        "dezoito" => 18,
        "dezenove" => 19,
        "vinte" => 20,
        "trinta" => 30,
        "quarenta" => 40,
        "cinquenta" => 50,
        "sessenta" => 60,
        "setenta" => 70,
        "oitenta" => 80,
        "noventa" => 90,
        "cem" | "cento" => 100,
        _ => return None,
    })
}

/// O primeiro número em `words`: dígitos ("20"), ou por extenso ("trinta e cinco").
fn number(words: &[&str]) -> Option<i64> {
    let mut total: Option<i64> = None;
    for w in words {
        if let Ok(n) = w.parse::<i64>() {
            return Some(total.unwrap_or(0) + n);
        }
        match (word_value(w), total) {
            (Some(v), t) => total = Some(t.unwrap_or(0) + v),
            (None, Some(_)) if *w == "e" => {}
            (None, Some(_)) => break,
            (None, None) => {}
        }
    }
    total
}

/// A frase ouvida → (ferramenta, argumentos). `None` quando não é um comando conhecido.
pub fn parse(heard: &str) -> Option<(&'static str, Value)> {
    let norm = crate::text_fold::normalize_wake(heard);
    let words: Vec<&str> = norm.split(' ').collect();
    // "birlho" e "brilo": como o modelo às vezes escreve "brilho".
    if let Some(at) = words
        .iter()
        .position(|w| matches!(*w, "brilho" | "birlho" | "brilo" | "brillo"))
    {
        let nivel = number(&words[at + 1..])?.clamp(0, 100);
        return Some(("brilho", json!({ "nivel": nivel })));
    }
    let padded = format!(" {norm} ");
    let has = |phrases: &[&str]| phrases.iter().any(|p| padded.contains(&format!(" {p} ")));
    if has(&[
        "volta o som",
        "voltar o som",
        "volta som",
        "voltar som",
        "liga o som",
        "ligar o som",
        "ligar som",
        "reativar o som",
        "reativar som",
        "reativa o som",
    ]) {
        return Some(("audio", json!({ "acao": "reativar_som" })));
    }
    if has(&[
        "tirar o som",
        "tira o som",
        "tirar som",
        "tira som",
        "silenciar",
        "silencia",
        "mudo",
        "sem som",
    ]) {
        return Some(("audio", json!({ "acao": "silenciar" })));
    }
    None
}

fn is_paused() -> bool {
    crate::integrations::PAUSED.load(Ordering::Relaxed)
}

fn should_start_command(paused: bool) -> bool {
    !paused
}

fn should_speak_answer(answer: &str, stopped: bool) -> bool {
    !stopped && !answer.trim().is_empty()
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct CommandOutcome {
    answer: String,
    needs_clarification: bool,
}

fn should_open_clarification_follow_up(
    needs_clarification: bool,
    follow_up_used: bool,
    stopped: bool,
    paused: bool,
) -> bool {
    needs_clarification && !follow_up_used && !stopped && !paused
}

/// A tecla do comando de voz foi apertada: escuta uma frase e a executa.
#[tauri::command]
pub fn voice_command(app: AppHandle) {
    // J14.3: com a voz em ação (escutando, executando ou falando), a mesma tecla para tudo.
    if super::ativo() {
        super::parar(&app);
        return;
    }
    if !should_start_command(is_paused()) {
        crate::log::line("voice command: ignored while paused");
        return;
    }
    if BUSY.swap(true, Ordering::SeqCst) {
        return;
    }
    PARAR_ESCUTA.store(false, Ordering::SeqCst);
    std::thread::Builder::new()
        .name("lumen-voice-command".into())
        .spawn(move || {
            let mut outcome = listen_and_run(&app, false, None);
            let mut follow_up_used = false;
            loop {
                let stopped = PARAR_ESCUTA.load(Ordering::SeqCst);
                if outcome.answer.is_empty() {
                    BUSY.store(false, Ordering::SeqCst);
                    show(&app, None);
                    return;
                }
                crate::log::line(format!("voice command: {}", outcome.answer));
                show(
                    &app,
                    Some(VoiceView {
                        phase: "speaking".into(),
                        heard: String::new(),
                        answer: outcome.answer.clone(),
                    }),
                );
                if should_speak_answer(&outcome.answer, stopped) {
                    super::speak(&app, &outcome.answer);
                }
                if should_open_clarification_follow_up(
                    outcome.needs_clarification,
                    follow_up_used,
                    PARAR_ESCUTA.load(Ordering::SeqCst),
                    is_paused(),
                ) {
                    follow_up_used = true;
                    outcome = listen_and_run(&app, true, Some(outcome.answer.clone()));
                    continue;
                }
                break;
            }
            BUSY.store(false, Ordering::SeqCst);
            if !PARAR_ESCUTA.load(Ordering::SeqCst) {
                std::thread::sleep(Duration::from_secs(4));
            }
            // Só some se nenhum outro comando começou nesse meio-tempo.
            if !BUSY.load(Ordering::SeqCst) {
                show(&app, None);
            }
        })
        .ok();
}

fn listen_and_run(
    app: &AppHandle,
    is_follow_up: bool,
    prompt_hint: Option<String>,
) -> CommandOutcome {
    if !speech::dictation_ready() {
        return CommandOutcome {
            answer: "Baixe o modelo de voz em Ajustes → Reconhecimento.".into(),
            needs_clarification: false,
        };
    }
    speech::preload();
    let Some(samples) = listen(app, prompt_hint) else {
        if PARAR_ESCUTA.load(Ordering::SeqCst) {
            return CommandOutcome {
                answer: crate::i18n::t("Stopped."),
                needs_clarification: false,
            };
        }
        if is_follow_up {
            super::via_chat::limpar_clarificacao_pendente();
            return CommandOutcome {
                answer: "Não ouvi a resposta.".into(),
                needs_clarification: false,
            };
        }
        return CommandOutcome {
            answer: "Não ouvi nenhum comando.".into(),
            needs_clarification: false,
        };
    };
    if is_paused() {
        crate::log::line("voice command: ignored while paused");
        return CommandOutcome {
            answer: String::new(),
            needs_clarification: false,
        };
    }
    show(
        app,
        Some(VoiceView {
            phase: "thinking".into(),
            heard: String::new(),
            answer: String::new(),
        }),
    );
    let heard = speech::transcribe_dictation(&samples)
        .or_else(|| speech::transcribe_profile(speech::DictationProfile::Whisper, &samples))
        .map(|t| t.text.trim().to_string())
        .unwrap_or_default();
    if is_paused() {
        crate::log::line("voice command: ignored while paused");
        return CommandOutcome {
            answer: String::new(),
            needs_clarification: false,
        };
    }
    let via_chat =
        crate::flow::get(app).is_some_and(|f| f.store.lock().unwrap().prefs.voice_via_chat);
    if is_follow_up && via_chat && !heard.is_empty() {
        show(
            app,
            Some(VoiceView {
                phase: "thinking".into(),
                heard: heard.clone(),
                answer: String::new(),
            }),
        );
        let utterance = super::via_chat::final_utterance(
            heard,
            crate::voice_control::VoiceDestination::AskLumen,
        );
        let reply = super::via_chat::pedir(app, utterance);
        return CommandOutcome {
            answer: reply.text,
            needs_clarification: reply.needs_clarification,
        };
    }
    let Some((tool, args)) = parse(&heard) else {
        // J14.1: o que as regras não entendem segue o caminho do chat digitado, se a pessoa ligou isso.
        if via_chat && !heard.is_empty() {
            show(
                app,
                Some(VoiceView {
                    phase: "thinking".into(),
                    heard: heard.clone(),
                    answer: String::new(),
                }),
            );
            let utterance = super::via_chat::final_utterance(
                heard,
                crate::voice_control::VoiceDestination::AskLumen,
            );
            let reply = super::via_chat::pedir(app, utterance);
            return CommandOutcome {
                answer: reply.text,
                needs_clarification: reply.needs_clarification,
            };
        }
        return CommandOutcome {
            answer: format!("Não entendi: \"{heard}\""),
            needs_clarification: false,
        };
    };
    show(
        app,
        Some(VoiceView {
            phase: "thinking".into(),
            heard: heard.clone(),
            answer: String::new(),
        }),
    );
    CommandOutcome {
        answer: tauri::async_runtime::block_on(run_tool(app, tool, args)).unwrap_or_else(|e| e),
        needs_clarification: false,
    }
}

/// Grava até o fim da primeira fala (o mesmo detector do « OK Lumen »), ou até `LISTEN_FOR`.
fn listen(app: &AppHandle, prompt_hint: Option<String>) -> Option<Vec<f32>> {
    let mic = crate::flow::get(app)
        .map(|f| f.store.lock().unwrap().prefs.mic.clone())
        .unwrap_or_default();
    let (tx, rx) = mpsc::channel::<Vec<f32>>();
    let capture = audio::Capture::start(
        audio::Source::Mic(if mic.is_empty() { None } else { Some(mic) }),
        move |s| {
            let _ = tx.send(s.to_vec());
        },
    );
    let mut capture = match capture {
        Ok(c) => c,
        Err(err) => {
            crate::log::line(format!("voice command: microphone: {err}"));
            return None;
        }
    };
    super::mic_aberto(app, true);
    show(
        app,
        Some(VoiceView {
            phase: "listening".into(),
            heard: String::new(),
            answer: prompt_hint.unwrap_or_default(),
        }),
    );
    let mut vad = wake::Vad::default();
    // 1,2 s de silêncio encerram a frase, como as perguntas do « OK Lumen »: com 0,75 s, "brilho a … vinte" era cortado.
    vad.hangover = 40;
    let until = Instant::now() + LISTEN_FOR;
    let mut heard = None;
    let mut all = Vec::new();
    // Os pontinhos da pílula seguem a voz, como no ditado: dá para ver que o Lumen está ouvindo.
    let mut meter = audio::BandMeter::default();
    while heard.is_none() && Instant::now() < until && !PARAR_ESCUTA.load(Ordering::SeqCst) {
        if let Ok(chunk) = rx.recv_timeout(Duration::from_millis(200)) {
            all.extend_from_slice(&chunk);
            meter.feed(&chunk);
            let _ = app.emit_to(crate::flow::pill::LABEL, "pill-bands", meter.levels);
            heard = vad
                .feed(&chunk)
                .into_iter()
                .find(|s| s.len() >= speech::SAMPLE_RATE as usize * 3 / 10);
        }
    }
    capture.stop();
    super::mic_aberto(app, false);
    if PARAR_ESCUTA.load(Ordering::SeqCst) {
        return None;
    }
    // O tempo acabou no meio de uma fala (ruído perto do limiar, frase longa): vale o que foi gravado.
    let peak = all.iter().fold(0f32, |m, s| m.max(s.abs()));
    crate::log::line(format!(
        "voice command: {:.1} s gravados, pico {peak:.3}, fim de frase {}",
        all.len() as f32 / speech::SAMPLE_RATE as f32,
        heard.is_some()
    ));

    heard.or_else(|| (peak >= 0.02).then_some(all))
}

/// O mesmo caminho do botão de comando (`mochi_button_run`), com os argumentos já montados.
pub(super) async fn run_tool(app: &AppHandle, tool: &str, args: Value) -> Result<String, String> {
    let runtime: MochiRuntime = app.state::<MochiRuntime>().inner().clone();
    let (run_id, cancel_rx) = runtime.begin_run();
    let requester = TauriApprovalRequester::for_run(app.clone(), runtime.clone(), run_id);
    let ctx = host::context(crate::integrations::PAUSED.load(Ordering::Relaxed)).await;
    let result = runtime
        .invoke_tool(tool, args, &ctx, &requester, cancel_rx)
        .await;
    runtime.finish_run(run_id);
    result.map(|ok| ok.audit_summary).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn brightness_with_digits_words_and_the_misheard_word() {
        assert_eq!(
            parse("Brilho a 20%."),
            Some(("brilho", json!({ "nivel": 20 })))
        );
        assert_eq!(
            parse("birlho a 20%"),
            Some(("brilho", json!({ "nivel": 20 })))
        );
        assert_eq!(
            parse("brilho em vinte por cento"),
            Some(("brilho", json!({ "nivel": 20 })))
        );
        assert_eq!(
            parse("põe o brilho em trinta e cinco"),
            Some(("brilho", json!({ "nivel": 35 })))
        );
        assert_eq!(
            parse("brilho cem"),
            Some(("brilho", json!({ "nivel": 100 })))
        );
        assert_eq!(
            parse("brilho 250"),
            Some(("brilho", json!({ "nivel": 100 })))
        );
        assert_eq!(parse("brilho"), None, "sem número, nada acontece");
    }

    #[test]
    fn mute_and_unmute() {
        assert_eq!(
            parse("Tirar som."),
            Some(("audio", json!({ "acao": "silenciar" })))
        );
        assert_eq!(
            parse("tira o som"),
            Some(("audio", json!({ "acao": "silenciar" })))
        );
        assert_eq!(
            parse("silenciar"),
            Some(("audio", json!({ "acao": "silenciar" })))
        );
        assert_eq!(
            parse("Volta o som"),
            Some(("audio", json!({ "acao": "reativar_som" })))
        );
    }

    #[test]
    fn anything_else_is_not_a_command() {
        assert_eq!(parse(""), None);
        assert_eq!(parse("abre o navegador"), None);
        assert_eq!(
            parse("somente isso"),
            None,
            "\"som\" dentro de outra palavra não conta"
        );
    }

    #[test]
    fn quick_pause_blocks_voice_command_and_empty_or_stopped_answers_do_not_speak() {
        assert!(should_start_command(false));
        assert!(!should_start_command(true));
        assert!(should_speak_answer("Brilho ajustado para 20%.", false));
        assert!(!should_speak_answer("Parado.", true));
        assert!(!should_speak_answer("   ", false));
    }

    #[test]
    fn clarification_triggers_single_bounded_follow_up_window() {
        assert!(should_open_clarification_follow_up(
            true, false, false, false
        ));
        assert!(
            !should_open_clarification_follow_up(true, true, false, false),
            "no máximo uma janela de esclarecimento por comando"
        );
        assert!(!should_open_clarification_follow_up(
            false, false, false, false
        ));
        assert!(!should_open_clarification_follow_up(
            true, false, true, false
        ));
        assert!(!should_open_clarification_follow_up(
            true, false, false, true
        ));
    }

    #[test]
    fn every_command_is_valid_for_its_tool() {
        let registry = crate::mochi::registry::ToolRegistry::with_default_tools();
        let caps = ["audio_endpoint", "internal_display", "display"]
            .into_iter()
            .fold(crate::mochi::registry::ToolContext::new(), |c, cap| {
                c.with_capability(cap)
            });
        for heard in ["brilho a 20%", "tirar som", "volta o som"] {
            let (tool, args) = parse(heard).unwrap();
            let def = registry.get_if_available(tool, &caps).unwrap();
            crate::mochi::validate_schema(&def.input_schema, &args).unwrap();
        }
    }
}
