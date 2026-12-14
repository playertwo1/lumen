// « OK Coucou » on Windows and Linux: say it, then ask anything. Port of the
// Mac's Voice/ (VoiceEngine.swift and its friends).
//
// While it is on, the microphone is open and a cheap energy detector cuts what
// you say into stretches; only a stretch of speech goes to Parakeet, on this
// computer, and only a stretch that starts with « OK Coucou » goes further:
// what you said after it goes to Claude with your own key (brain.rs), never
// the audio. Mochi shows it all in the pill at the bottom of the screen —
// listening, thinking, then the answer, said out loud by the system's voice
// (the pill's speechSynthesis) or ElevenLabs with your key.
//
// It stops listening while you dictate, while a call is recorded and while it
// speaks itself.

pub mod brain;
pub mod command;
pub mod via_chat;
pub mod wake;

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};

use crate::flow::pill;
use crate::speech::{self, audio};

/// What the pill shows of a conversation.
#[derive(Debug, Clone, Serialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct VoiceView {
    /// "listening", "thinking", "speaking".
    pub phase: String,
    /// What you said (after « OK Coucou »).
    pub heard: String,
    /// Coucou's answer.
    pub answer: String,
}

struct Running {
    stop: Arc<AtomicBool>,
}

static RUNNING: Mutex<Option<Running>> = Mutex::new(None);

/// Rust waits on these for the island's answers and the end of speech.
fn pending() -> &'static Mutex<HashMap<u64, mpsc::Sender<String>>> {
    static P: OnceLock<Mutex<HashMap<u64, mpsc::Sender<String>>>> = OnceLock::new();
    P.get_or_init(|| Mutex::new(HashMap::new()))
}
static NEXT_ID: AtomicU64 = AtomicU64::new(1);

/// Whether « OK Coucou » can run: the voice model and a Claude key.
pub fn requirements_met() -> bool {
    speech::is_ready() && crate::secrets::present(crate::claude::KEY)
}

/// Starts or stops listening to follow the preference.
pub fn sync(app: &AppHandle) {
    let wanted = crate::flow::get(app).is_some_and(|f| f.store.lock().unwrap().prefs.voice);
    let mut running = RUNNING.lock().unwrap();
    match (wanted && requirements_met(), running.is_some()) {
        (true, false) => {
            let stop = Arc::new(AtomicBool::new(false));
            let app2 = app.clone();
            let stop2 = stop.clone();
            std::thread::Builder::new()
                .name("coucou-voice".into())
                .spawn(move || run(app2, stop2))
                .ok();
            *running = Some(Running { stop });
            speech::preload();
            crate::log::line("voice: « OK Coucou » listening");
        }
        (false, true) => {
            if let Some(r) = running.take() {
                r.stop.store(true, Ordering::Relaxed);
            }
            let dictation =
                crate::flow::get(app).is_some_and(|f| f.store.lock().unwrap().prefs.enabled);
            if !dictation && !crate::notes::is_recording(app) {
                speech::unload();
            }
            crate::log::line("voice: « OK Coucou » off");
        }
        _ => {}
    }
}

/// « OK Coucou » is listening (the voice model stays loaded).
pub fn is_listening() -> bool {
    RUNNING.lock().unwrap().is_some()
}

/// Starts again on another microphone.
pub fn restart(app: &AppHandle) {
    if let Some(r) = RUNNING.lock().unwrap().take() {
        r.stop.store(true, Ordering::Relaxed);
    }
    sync(app);
}

fn show(app: &AppHandle, view: Option<VoiceView>) {
    pill::update(app, |s| s.voice = view);
}

/// J14.3: a pílula mostra o ponto vermelho enquanto o microfone da voz está aberto. Só muda o estado
/// (e só redesenha) quando o valor muda.
fn mic_aberto(app: &AppHandle, aberto: bool) {
    pill::update(app, |s| s.mic_open = aberto);
}

/// As falas em curso (`speak`): o botão e o atalho de parar as soltam.
fn falando() -> &'static Mutex<Vec<u64>> {
    static F: OnceLock<Mutex<Vec<u64>>> = OnceLock::new();
    F.get_or_init(|| Mutex::new(Vec::new()))
}

/// Há voz em ação (escuta do comando, turno falado ou fala): o atalho de comando, apertado de novo, para.
pub fn ativo() -> bool {
    command::busy() || via_chat::turno_em_andamento() || !falando().lock().unwrap().is_empty()
}

/// A parte de parar a leitura sem AppHandle: tira os ids das falas em curso e solta quem espera cada uma.
/// Devolve os ids parados. Não toca na ferramenta do chat.
fn soltar_falas() -> Vec<u64> {
    let ids: Vec<u64> = std::mem::take(&mut *falando().lock().unwrap());
    for id in &ids {
        voice_done(*id, None);
    }
    ids
}

/// Para a leitura em andamento e avisa a pílula (`voice-stop`). Não cancela a ferramenta do chat.
/// Devolve se havia alguma fala para parar.
fn parar_fala(app: &AppHandle) -> bool {
    let ids = soltar_falas();
    if ids.is_empty() {
        return false;
    }
    let _ = app.emit_to(pill::LABEL, "voice-stop", ());
    true
}

/// J14.3: para a fala e cancela a ferramenta em execução (o mesmo cancelamento do botão do chat:
/// o cartão em espera expira sem executar). Devolve se havia algo a parar.
pub fn parar(app: &AppHandle) -> bool {
    let ferramenta = app
        .try_state::<crate::mochi::MochiRuntime>()
        .is_some_and(|r| r.cancel_execution(Some(app)));
    let fala = parar_fala(app);
    let escuta = command::parar_escuta();
    let algo = ferramenta || fala || escuta;
    if algo {
        crate::log::line("voice: stopped by the user");
        show(app, None);
    }
    algo
}

/// O botão "Parar" da pílula.
#[tauri::command]
pub fn voice_stop(app: AppHandle) -> bool {
    parar(&app)
}

/// Fechar ou trocar a fala do Lumen: para só a leitura em andamento. Nunca cancela a ferramenta do chat
/// (ao contrário de `voice_stop`). Devolve se havia leitura para parar.
#[tauri::command]
pub fn voice_stop_fala(app: AppHandle) -> bool {
    let fala = parar_fala(&app);
    if fala {
        crate::log::line("voice: speech stopped by the user");
        show(&app, None);
    }
    fala
}

enum Mode {
    /// Waiting for « OK Coucou ».
    Wake,
    /// Heard « OK Coucou » alone: what comes next is the question.
    Command { text: String, until: Instant },
    /// Coucou asked something back: an answer comes without « OK Coucou ».
    FollowUp { until: Instant },
}

fn is_paused() -> bool {
    crate::integrations::PAUSED.load(Ordering::Relaxed)
}

fn should_process_voice(paused: bool, dictating: bool, recording: bool) -> bool {
    !paused && !dictating && !recording
}

fn run(app: AppHandle, stop: Arc<AtomicBool>) {
    let mic = crate::flow::get(&app)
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
            crate::log::line(format!("voice: microphone: {err}"));
            *RUNNING.lock().unwrap() = None;
            return;
        }
    };
    let mut vad = wake::Vad::default();
    let mut mode = Mode::Wake;
    let mut brain = brain::Brain::default();
    let mut mic_on = false;
    let mut hide_at: Option<Instant> = None;
    // Silence for the question that follows « OK Coucou » (flow/hush.rs).
    let mut hush: Option<crate::flow::hush::Guard> = None;
    let quiet =
        || crate::flow::get(&app).is_some_and(|f| f.store.lock().unwrap().prefs.mute_others);
    while !stop.load(Ordering::Relaxed) {
        // Listening for a question or an answer: the other apps are quiet.
        let asking = matches!(mode, Mode::Command { .. } | Mode::FollowUp { .. });
        if asking && hush.is_none() {
            hush = crate::flow::hush::hush(quiet());
        } else if !asking {
            hush = None;
        }
        let chunk = match rx.recv_timeout(Duration::from_millis(300)) {
            Ok(c) => Some(c),
            Err(mpsc::RecvTimeoutError::Timeout) => None,
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        };
        let now = Instant::now();
        // The pill's last answer goes away after a while.
        if hide_at.is_some_and(|t| now > t) {
            hide_at = None;
            show(&app, None);
        }
        match &mode {
            Mode::Command { until, .. } | Mode::FollowUp { until } if now > *until => {
                mode = Mode::Wake;
                vad.hangover = 25;
                show(&app, None);
            }
            _ => {}
        }
        // Ditado, reunião ou pausa rápida silenciam o microfone do assistente.
        let processing = should_process_voice(
            is_paused(),
            pill::dictating(&app),
            crate::notes::is_recording(&app),
        );
        if processing != mic_on {
            mic_on = processing;
            mic_aberto(&app, mic_on);
        }
        if !processing {
            if is_paused() {
                mode = Mode::Wake;
                show(&app, None);
            }
            vad.reset();
            continue;
        }
        let Some(chunk) = chunk else { continue };
        for segment in vad.feed(&chunk) {
            if segment.len() < speech::SAMPLE_RATE as usize * 35 / 100 {
                continue;
            }
            let Some(heard) = speech::transcribe(&segment).map(|t| t.text.trim().to_string())
            else {
                continue;
            };
            if heard.is_empty() {
                continue;
            }
            let question = match &mut mode {
                Mode::Wake => match wake::after_wake(&heard) {
                    Some(rest) => {
                        crate::log::line("voice: « OK Coucou » heard");
                        hide_at = None;
                        if crate::flow::text::word_count(&rest) >= 2 {
                            Some(rest)
                        } else {
                            show(
                                &app,
                                Some(VoiceView {
                                    phase: "listening".into(),
                                    heard: rest.clone(),
                                    answer: String::new(),
                                }),
                            );
                            mode = Mode::Command {
                                text: rest,
                                until: now + Duration::from_secs(7),
                            };
                            // A question may come with pauses in it.
                            vad.hangover = 40;
                            None
                        }
                    }
                    None => None,
                },
                Mode::Command { text, .. } => {
                    let full = format!("{text} {heard}").trim().to_string();
                    Some(full)
                }
                Mode::FollowUp { .. } => Some(heard),
            };
            let Some(question) = question else { continue };
            mode = Mode::Wake;
            vad.hangover = 25;
            if is_paused() {
                crate::log::line("voice: ignored wake command while paused");
                show(&app, None);
                continue;
            }
            show(
                &app,
                Some(VoiceView {
                    phase: "thinking".into(),
                    heard: question.clone(),
                    answer: String::new(),
                }),
            );
            let via_chat = crate::flow::get(&app)
                .is_some_and(|f| f.store.lock().unwrap().prefs.voice_via_chat);
            let reply = if via_chat {
                Some(via_chat::pedir(&app, &question))
            } else {
                brain.respond(&app, &question)
            };
            let answer = reply.as_ref().map(|r| r.text.clone()).unwrap_or_default();
            if answer.is_empty() {
                let done = reply.is_some_and(|r| r.acted);
                show(
                    &app,
                    Some(VoiceView {
                        phase: "speaking".into(),
                        heard: question,
                        answer: if done {
                            "✓".into()
                        } else {
                            crate::i18n::t(
                                "Coucou couldn't answer: check your Claude key in Agents and connections → Chat.",
                            )
                        },
                    }),
                );
                hide_at = Some(Instant::now() + Duration::from_secs(5));
                continue;
            }
            show(
                &app,
                Some(VoiceView {
                    phase: "speaking".into(),
                    heard: question.clone(),
                    answer: answer.clone(),
                }),
            );
            speak(&app, &answer);
            vad.reset();
            // Drop what the microphone heard of Coucou's own voice.
            while rx.try_recv().is_ok() {}
            if answer.trim_end().ends_with('?') {
                mode = Mode::FollowUp {
                    until: Instant::now() + Duration::from_secs(8),
                };
                vad.hangover = 40;
                show(
                    &app,
                    Some(VoiceView {
                        phase: "listening".into(),
                        heard: String::new(),
                        answer,
                    }),
                );
            } else {
                hide_at = Some(Instant::now() + Duration::from_secs(6));
            }
        }
    }
    capture.stop();
    mic_aberto(&app, false);
    show(&app, None);
}

// ── Speaking ──────────────────────────────────────────────────────────────────

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Say {
    id: u64,
    text: String,
    lang: Option<&'static str>,
    /// ElevenLabs' MP3, base64.
    audio: Option<String>,
    gender: String,
}

/// Says `text` and returns once it is said (or after a sensible time).
fn speak(app: &AppHandle, text: &str) {
    let (output, gender) = crate::flow::get(app)
        .map(|f| {
            let p = &f.store.lock().unwrap().prefs;
            (p.voice_output.clone(), p.voice_gender.clone())
        })
        .unwrap_or_else(|| ("system".into(), "female".into()));
    if output == "off" {
        std::thread::sleep(Duration::from_millis(1500));
        return;
    }
    let audio = if output == "elevenlabs" {
        elevenlabs(text, &gender).map(|mp3| base64(&mp3))
    } else {
        None
    };
    let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
    let (tx, rx) = mpsc::channel();
    pending().lock().unwrap().insert(id, tx);
    falando().lock().unwrap().push(id);
    let _ = app.emit_to(
        pill::LABEL,
        "voice-say",
        Say {
            id,
            text: text.into(),
            lang: wake::speech_lang(text),
            audio,
            gender,
        },
    );
    let words = crate::flow::text::word_count(text) as u64;
    let _ = rx.recv_timeout(Duration::from_millis(4000 + words * 600));
    pending().lock().unwrap().remove(&id);
    falando().lock().unwrap().retain(|x| *x != id);
}

/// The pill says it has finished speaking (`id`), or the island answers a question.
#[tauri::command]
pub fn voice_done(id: u64, text: Option<String>) {
    if let Some(tx) = pending().lock().unwrap().remove(&id) {
        let _ = tx.send(text.unwrap_or_default());
    }
}

/// O texto de uma fala do Lumen como vai ser dito: sem caracteres de controle e com no máximo 400 caracteres.
fn texto_da_fala(text: &str) -> String {
    text.chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .take(400)
        .collect::<String>()
        .trim()
        .to_string()
}

/// A fala do Lumen só fala com a voz livre e fora do silêncio do dono: sem outra voz em ação, sem o
/// ditado, sem o Anotador gravando e fora do horário de silêncio configurado (a spec e a dica dos
/// Ajustes prometem "nunca com o microfone em uso" e "nada no silêncio").
fn pode_falar_fala(ativo: bool, ditando: bool, gravando: bool, silencio: bool) -> bool {
    !ativo && !ditando && !gravando && !silencio
}

/// Falas do Lumen (spec docs/superpowers/specs/2026-12-12-lumen-proativo.md): lê em voz alta a fala que a
/// ilha abriu, pela mesma saída da voz (sistema ou ElevenLabs; "desligada" não fala). Não fala por cima de
/// outra voz em ação, com o Anotador gravando nem no silêncio configurado. Devolve se falou.
#[tauri::command]
pub async fn voice_say_fala(app: AppHandle, text: String) -> bool {
    let text = texto_da_fala(&text);
    if text.is_empty()
        || !pode_falar_fala(
            ativo(),
            pill::dictating(&app),
            crate::notes::is_recording(&app),
            crate::proativo::is_quiet_now(),
        )
    {
        return false;
    }
    tauri::async_runtime::spawn_blocking(move || speak(&app, &text))
        .await
        .is_ok()
}

/// Where the webview has no voice (WebKitGTK often): speech-dispatcher or
/// espeak-ng, when installed.
#[tauri::command]
pub async fn voice_say_native(text: String, lang: Option<String>) -> bool {
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(target_os = "linux")]
        {
            let lang = lang.unwrap_or_default();
            let short = lang.split('-').next().unwrap_or("").to_string();
            if let Some(spd) = crate::platform::find_on_path("spd-say") {
                let mut cmd = std::process::Command::new(spd);
                cmd.arg("-w");
                if !short.is_empty() {
                    cmd.args(["-l", &short]);
                }
                return cmd.arg(&text).status().is_ok_and(|s| s.success());
            }
            if let Some(espeak) = crate::platform::find_on_path("espeak-ng") {
                let mut cmd = std::process::Command::new(espeak);
                if !short.is_empty() {
                    cmd.args(["-v", &short]);
                }
                return cmd.arg(&text).status().is_ok_and(|s| s.success());
            }
            false
        }
        #[cfg(windows)]
        {
            let _ = (text, lang);
            false
        }
    })
    .await
    .unwrap_or(false)
}

/// ElevenLabs' MP3 for `text`, with the user's key; None and the system voice speaks.
fn elevenlabs(text: &str, gender: &str) -> Option<Vec<u8>> {
    let key = crate::secrets::get("elevenlabs-api-key")?;
    tauri::async_runtime::block_on(async {
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(10))
            .build()
            .ok()?;
        let voices: Value = client
            .get("https://api.elevenlabs.io/v1/voices")
            .header("xi-api-key", &key)
            .send()
            .await
            .ok()?
            .json()
            .await
            .ok()?;
        let voice = pick_voice(voices["voices"].as_array()?, gender)?;
        let response = client
            .post(format!(
                "https://api.elevenlabs.io/v1/text-to-speech/{voice}?output_format=mp3_44100_128"
            ))
            .header("xi-api-key", &key)
            .header("accept", "audio/mpeg")
            .json(&json!({ "text": text, "model_id": "eleven_flash_v2_5" }))
            .send()
            .await
            .ok()?;
        if !response.status().is_success() {
            crate::log::line(format!("voice: ElevenLabs {}", response.status()));
            return None;
        }
        Some(response.bytes().await.ok()?.to_vec())
    })
}

/// First English voice of the gender (a young one first for a man); else any
/// voice of the gender; else the first one. Same choice as the Mac.
pub fn pick_voice(voices: &[Value], gender: &str) -> Option<String> {
    let label = |v: &Value, k: &str| v["labels"][k].as_str().unwrap_or("").to_lowercase();
    let english = |v: &Value| {
        let lang = label(v, "language");
        if !lang.is_empty() {
            return lang.starts_with("en");
        }
        let accent = label(v, "accent");
        accent.is_empty()
            || [
                "american",
                "british",
                "australian",
                "irish",
                "english",
                "us",
                "uk",
            ]
            .iter()
            .any(|a| accent.contains(a))
    };
    let of_gender: Vec<&Value> = voices
        .iter()
        .filter(|v| label(v, "gender") == gender)
        .collect();
    let english_ones: Vec<&&Value> = of_gender.iter().filter(|v| english(v)).collect();
    let young = if gender == "male" {
        english_ones
            .iter()
            .find(|v| label(v, "age").contains("young"))
            .copied()
    } else {
        None
    };
    let v = young
        .or_else(|| english_ones.first().copied())
        .copied()
        .or_else(|| of_gender.first().copied())
        .or_else(|| voices.first())?;
    v["voice_id"].as_str().map(String::from)
}

fn base64(bytes: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b = [
            chunk[0],
            *chunk.get(1).unwrap_or(&0),
            *chunk.get(2).unwrap_or(&0),
        ];
        let n = (b[0] as u32) << 16 | (b[1] as u32) << 8 | b[2] as u32;
        out.push(T[(n >> 18) as usize & 63] as char);
        out.push(T[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 {
            T[(n >> 6) as usize & 63] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            T[n as usize & 63] as char
        } else {
            '='
        });
    }
    out
}

// ── The tools ─────────────────────────────────────────────────────────────────

/// Asks the island (it knows the pills and the services' data) and waits for its answer.
pub fn ask_island(app: &AppHandle, kind: &str, input: Value) -> Option<String> {
    let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
    let (tx, rx) = mpsc::channel();
    pending().lock().unwrap().insert(id, tx);
    let _ = app.emit_to(
        crate::island::WINDOW_LABEL,
        "voice-ask",
        json!({ "id": id, "kind": kind, "input": input }),
    );
    let answer = rx.recv_timeout(Duration::from_secs(5)).ok();
    pending().lock().unwrap().remove(&id);
    answer
}

/// Runs one of Claude's tools: what goes back to Claude, and whether something changed.
pub fn run_tool(app: &AppHandle, name: &str, input: &Value) -> (String, bool) {
    match name {
        "pills" => {
            let answer = ask_island(app, "pills", input.clone())
                .unwrap_or_else(|| "the island did not answer".into());
            let acted = input["action"].as_str() != Some("list") && !answer.contains("unknown");
            (answer, acted)
        }
        "service_info" => (
            ask_island(app, "info", json!({})).unwrap_or_else(|| "no data".into()),
            false,
        ),
        "music" => music(app, input),
        "open_app" => open_app(input["name"].as_str().unwrap_or("")),
        "prepare_email" => {
            let to = input["recipient"].as_str().unwrap_or("").trim().to_string();
            if !to.contains('@') {
                return ("No email address: ask the user to spell it.".into(), false);
            }
            let enc = |s: &str| -> String {
                s.bytes()
                    .map(|b| match b {
                        b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                            (b as char).to_string()
                        }
                        _ => format!("%{b:02X}"),
                    })
                    .collect()
            };
            let url = format!(
                "mailto:{}?subject={}&body={}",
                enc(&to).replace("%40", "@"),
                enc(input["subject"].as_str().unwrap_or("")),
                enc(input["body"].as_str().unwrap_or(""))
            );
            crate::platform::open_url(&url);
            (format!("The mail app opened with the email to {to}. Nothing is sent until the user sends it."), true)
        }
        _ => (format!("unknown tool {name}"), false),
    }
}

fn music(app: &AppHandle, input: &Value) -> (String, bool) {
    let action = input["action"].as_str().unwrap_or("");
    let (control, value) = match action {
        "play_pause" => ("playPause", None),
        "next" => ("next", None),
        "previous" => ("previous", None),
        "set_volume" => (
            "volume",
            Some(input["volume"].as_f64().unwrap_or(50.0).clamp(0.0, 100.0)),
        ),
        "search" => {
            let q = input["query"].as_str().unwrap_or("").trim();
            if q.is_empty() {
                return ("missing query".into(), false);
            }
            let encoded: String = q
                .chars()
                .map(|c| {
                    if c.is_alphanumeric() {
                        c.to_string()
                    } else {
                        "%20".into()
                    }
                })
                .collect();
            crate::platform::open_url(&format!("spotify:search:{encoded}"));
            return (
                format!("Spotify opened on a search for {q}: the user picks what to play."),
                true,
            );
        }
        _ => return ("unknown action".into(), false),
    };
    let app2 = app.clone();
    let done = tauri::async_runtime::block_on(crate::spotify::spotify_control(
        app2,
        control.into(),
        value,
    ));
    if done {
        ("done".into(), true)
    } else {
        (
            "Spotify is not running or not playing: tell the user to open it.".into(),
            false,
        )
    }
}

/// Opens an app whose name matches: a Start menu shortcut on Windows, a
/// .desktop entry on Linux. Nothing else is ever run.
fn open_app(name: &str) -> (String, bool) {
    let wanted = wake::normalize(name);
    if wanted.is_empty() {
        return ("no name".into(), false);
    }
    match find_app(&wanted) {
        Some((label, launch)) => {
            launch();
            (format!("{label} opened"), true)
        }
        None => (format!("No app named {name} on this computer."), false),
    }
}

/// The Start menu folders: the user's and the all-users one.
#[cfg(windows)]
pub(crate) fn start_menu_roots() -> Vec<std::path::PathBuf> {
    let mut roots = Vec::new();
    if let Some(p) = std::env::var_os("APPDATA") {
        roots.push(std::path::PathBuf::from(p).join("Microsoft\\Windows\\Start Menu\\Programs"));
    }
    if let Some(p) = std::env::var_os("ProgramData") {
        roots.push(std::path::PathBuf::from(p).join("Microsoft\\Windows\\Start Menu\\Programs"));
    }
    roots
}

/// Every `.lnk` under the Start menu folders, in the order the scan finds them.
#[cfg(windows)]
pub(crate) fn start_menu_shortcuts() -> Vec<std::path::PathBuf> {
    let mut found = Vec::new();
    let mut stack = start_menu_roots();
    while let Some(dir) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for e in entries.flatten() {
            let path = e.path();
            if path.is_dir() {
                stack.push(path);
            } else if path
                .extension()
                .is_some_and(|x| x.eq_ignore_ascii_case("lnk"))
            {
                found.push(path);
            }
        }
    }
    found
}

#[cfg(windows)]
fn find_app(wanted: &str) -> Option<(String, Box<dyn FnOnce()>)> {
    let mut best: Option<(usize, std::path::PathBuf)> = None;
    for path in start_menu_shortcuts() {
        let stem = wake::normalize(&path.file_stem().unwrap_or_default().to_string_lossy());
        let score = if stem == wanted {
            0
        } else if stem.starts_with(wanted) {
            1
        } else if stem.contains(wanted) {
            2
        } else {
            continue;
        };
        if best.as_ref().is_none_or(|(s, p)| {
            score < *s || (score == *s && path.as_os_str().len() < p.as_os_str().len())
        }) {
            best = Some((score, path));
        }
    }
    let (_, path) = best?;
    let label = path.file_stem()?.to_string_lossy().to_string();
    Some((
        label,
        Box::new(move || crate::platform::reveal_folder(&path.to_string_lossy())),
    ))
}

#[cfg(target_os = "linux")]
fn find_app(wanted: &str) -> Option<(String, Box<dyn FnOnce()>)> {
    let mut dirs = vec![
        std::path::PathBuf::from("/usr/share/applications"),
        std::path::PathBuf::from("/var/lib/flatpak/exports/share/applications"),
    ];
    dirs.push(crate::platform::home_dir().join(".local/share/applications"));
    dirs.push(crate::platform::home_dir().join(".local/share/flatpak/exports/share/applications"));
    let mut best: Option<(usize, String, String)> = None;
    for dir in dirs {
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for e in entries.flatten() {
            let path = e.path();
            if path.extension().is_none_or(|x| x != "desktop") {
                continue;
            }
            let Ok(text) = std::fs::read_to_string(&path) else {
                continue;
            };
            if text.lines().any(|l| l.trim() == "NoDisplay=true") {
                continue;
            }
            let Some(app_name) = text
                .lines()
                .find_map(|l| l.strip_prefix("Name="))
                .map(str::trim)
            else {
                continue;
            };
            let n = wake::normalize(app_name);
            let score = if n == wanted {
                0
            } else if n.starts_with(wanted) {
                1
            } else if n.contains(wanted) {
                2
            } else {
                continue;
            };
            let id = path
                .file_stem()
                .unwrap_or_default()
                .to_string_lossy()
                .to_string();
            if best.as_ref().is_none_or(|(s, _, _)| score < *s) {
                best = Some((score, app_name.to_string(), id));
            }
        }
    }
    let (_, label, id) = best?;
    Some((
        label,
        Box::new(move || {
            let mut cmd = std::process::Command::new("gtk-launch");
            cmd.arg(&id);
            let _ = crate::platform::no_console(&mut cmd).spawn();
        }),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_fala_do_lumen_nao_fala_com_o_microfone_em_uso_nem_no_silencio() {
        assert!(pode_falar_fala(false, false, false, false));
        assert!(
            !pode_falar_fala(true, false, false, false),
            "outra voz em ação"
        );
        assert!(
            !pode_falar_fala(false, true, false, false),
            "o ditado está com o microfone"
        );
        assert!(
            !pode_falar_fala(false, false, true, false),
            "o Anotador está gravando"
        );
        assert!(
            !pode_falar_fala(false, false, false, true),
            "no silêncio configurado não fala"
        );
    }

    #[test]
    fn a_fala_is_said_without_control_characters_and_at_most_400_characters() {
        assert_eq!(
            texto_da_fala("  Bom dia!\nÀs 10:00, Revisão.\t "),
            "Bom dia! Às 10:00, Revisão."
        );
        assert_eq!(texto_da_fala(&"á".repeat(500)).chars().count(), 400);
        assert_eq!(texto_da_fala("\n\t"), "");
    }

    #[test]
    fn base64_matches_the_standard() {
        assert_eq!(base64(b"Man"), "TWFu");
        assert_eq!(base64(b"Ma"), "TWE=");
        assert_eq!(base64(b"M"), "TQ==");
        assert_eq!(base64(b""), "");
    }

    #[test]
    fn the_voice_is_picked_like_on_the_mac() {
        let voices: Vec<Value> = serde_json::from_str(
            r#"[
            {"voice_id":"a","labels":{"gender":"male","accent":"american","age":"middle aged"}},
            {"voice_id":"b","labels":{"gender":"male","accent":"british","age":"young"}},
            {"voice_id":"c","labels":{"gender":"female","accent":"american"}},
            {"voice_id":"d","labels":{"gender":"female","language":"fr"}}
        ]"#,
        )
        .unwrap();
        assert_eq!(pick_voice(&voices, "male").as_deref(), Some("b"));
        assert_eq!(pick_voice(&voices, "female").as_deref(), Some("c"));
        assert_eq!(pick_voice(&[], "female"), None);
    }

    #[test]
    fn parar_a_fala_solta_quem_espera_e_nao_mexe_em_mais_nada() {
        // Ids altos, para não colidir com as falas reais de outros testes.
        let (a, b) = (9_000_101_u64, 9_000_102_u64);
        let (tx_a, rx_a) = mpsc::channel();
        let (tx_b, rx_b) = mpsc::channel();
        pending().lock().unwrap().insert(a, tx_a);
        pending().lock().unwrap().insert(b, tx_b);
        falando().lock().unwrap().extend([a, b]);

        let paradas = soltar_falas();

        assert_eq!(paradas, vec![a, b]);
        assert!(
            falando().lock().unwrap().is_empty(),
            "nenhuma leitura continua em andamento"
        );
        assert_eq!(rx_a.try_recv().unwrap(), "", "quem esperava a fala é solto");
        assert_eq!(rx_b.try_recv().unwrap(), "");
        assert!(
            soltar_falas().is_empty(),
            "parar de novo não acha mais nada"
        );
    }

    #[test]
    fn quick_pause_blocks_voice_capture_and_reply() {
        assert!(should_process_voice(false, false, false));
        assert!(!should_process_voice(true, false, false));
        assert!(!should_process_voice(false, true, false));
        assert!(!should_process_voice(false, false, true));
    }
}

/// With the models downloaded: `COUCOU_TEST_WAKE_WAV=… cargo test -- --ignored wake_in`.
#[cfg(test)]
mod with_models {
    #[test]
    #[ignore]
    fn hears_the_wake_phrase_in_a_recording() {
        let path = std::env::var("COUCOU_TEST_WAKE_WAV").expect("COUCOU_TEST_WAKE_WAV");
        let bytes = std::fs::read(&path).unwrap();
        let rate = u32::from_le_bytes([bytes[24], bytes[25], bytes[26], bytes[27]]);
        let pcm: Vec<f32> = bytes[44..]
            .as_chunks::<2>()
            .0
            .iter()
            .map(|&b| i16::from_le_bytes(b) as f32 / 32768.0)
            .collect();
        let mut r = crate::speech::audio::Resampler::new(rate);
        let mut samples = Vec::new();
        r.process(&pcm, &mut samples);
        let mut vad = super::wake::Vad::default();
        let mut heard = Vec::new();
        for chunk in samples.chunks(1600) {
            for segment in vad.feed(chunk) {
                let text = crate::speech::transcribe(&segment).expect("models").text;
                println!("segment {:.2} s: {text}", segment.len() as f32 / 16_000.0);
                heard.push(super::wake::after_wake(&text));
            }
        }
        println!("{heard:?}");
        assert!(heard
            .iter()
            .any(|h| h.as_deref().is_some_and(|q| !q.is_empty())));
    }
}
