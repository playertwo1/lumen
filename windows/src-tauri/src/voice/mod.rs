// Leitura em voz alta (TTS) do Lumen no Windows: fala as mensagens do Lumen
// pela voz do sistema (speechSynthesis na pílula) ou ElevenLabs com chave própria.
// Os comandos de voz ("OK Lumen") foram removidos na F4b.

use std::collections::hash_map::DefaultHasher;
use std::collections::HashMap;
use std::hash::{Hash, Hasher};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};

use crate::flow::pill;

/// What the pill shows of a voice conversation (kept for pill state compatibility).
#[derive(Debug, Clone, Serialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct VoiceView {
    pub phase: String,
    pub heard: String,
    pub answer: String,
}

/// The Start menu folders: the user's and the all-users one.
#[cfg(not(test))]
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
#[cfg(not(test))]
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

/// Rust waits on these for the end of speech.
fn pending() -> &'static Mutex<HashMap<u64, mpsc::Sender<String>>> {
    static P: OnceLock<Mutex<HashMap<u64, mpsc::Sender<String>>>> = OnceLock::new();
    P.get_or_init(|| Mutex::new(HashMap::new()))
}
static NEXT_ID: AtomicU64 = AtomicU64::new(1);

/// As falas em curso (`speak`): o botão e o atalho de parar as soltam.
fn falando() -> &'static Mutex<Vec<u64>> {
    static F: OnceLock<Mutex<Vec<u64>>> = OnceLock::new();
    F.get_or_init(|| Mutex::new(Vec::new()))
}

/// Há leitura em voz alta em andamento.
pub fn ativo() -> bool {
    !falando().lock().unwrap().is_empty()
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

/// Para a fala e cancela a ferramenta em execução. Devolve se havia algo a parar.
pub fn parar(app: &AppHandle) -> bool {
    let ferramenta = app
        .try_state::<crate::mochi::MochiRuntime>()
        .is_some_and(|r| r.cancel_execution(Some(app)));
    let fala = parar_fala(app);
    let algo = ferramenta || fala;
    if algo {
        crate::log::line("voice: stopped by the user");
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
    }
    fala
}

// ── Speaking ──────────────────────────────────────────────────────────────────

/// "fr-FR" for a French answer, else None (the system's language).
pub fn speech_lang(text: &str) -> Option<&'static str> {
    let n = crate::text_fold::normalize_utterance(text);
    let words: Vec<&str> = n.split(' ').collect();
    let french = [
        "le", "la", "les", "est", "tu", "vous", "je", "un", "une", "des", "pour", "pas", "c", "et",
        "sur", "avec", "ton", "ta",
    ];
    let count = words.iter().filter(|w| french.contains(w)).count();
    (count * 6 >= words.len().max(1) && count >= 1).then_some("fr-FR")
}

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
            lang: speech_lang(text),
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
/// ditado, sem o Anotador gravando e fora do horário de silêncio configurado.
fn pode_falar_fala(ativo: bool, ditando: bool, gravando: bool, silencio: bool) -> bool {
    !ativo && !ditando && !gravando && !silencio
}

fn pode_falar_fala_agora(
    ativo: bool,
    ditando: bool,
    gravando: bool,
    silencio_horario: bool,
    silencio_os: bool,
) -> bool {
    pode_falar_fala(ativo, ditando, gravando, silencio_horario || silencio_os)
}

fn saida_de_voz_ativa(output: &str) -> bool {
    output != "off"
}

/// Falas do Lumen: lê em voz alta a fala que a ilha abriu, pela mesma saída da voz
/// (sistema ou ElevenLabs; "desligada" não fala). Não fala por cima de outra voz em ação,
/// com o Anotador gravando nem no silêncio configurado ou do Windows. Devolve se falou.
#[tauri::command]
pub async fn voice_say_fala(app: AppHandle, text: String) -> bool {
    let text = texto_da_fala(&text);
    let output = crate::flow::get(&app)
        .map(|f| f.store.lock().unwrap().prefs.voice_output.clone())
        .unwrap_or_else(|| "system".into());
    if text.is_empty()
        || !saida_de_voz_ativa(&output)
        || !pode_falar_fala_agora(
            ativo(),
            pill::dictating(&app),
            crate::notes::is_recording(&app),
            crate::avisos::is_quiet_now(),
            crate::avisos::os_quiet::is_os_quiet(),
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
    let _ = (text, lang);
    false
}

const ELEVENLABS_VOICES_TTL: Duration = Duration::from_secs(30 * 60);

#[derive(Clone)]
struct CachedVoices {
    key_hash: u64,
    fetched_at: Instant,
    voices: Vec<Value>,
}

fn hash_secret_key(key: &str) -> u64 {
    let mut hasher = DefaultHasher::new();
    key.hash(&mut hasher);
    hasher.finish()
}

fn cached_voices_hit(
    cache: &Option<CachedVoices>,
    key_hash: u64,
    now: Instant,
) -> Option<Vec<Value>> {
    let entry = cache.as_ref()?;
    if entry.key_hash == key_hash
        && now.saturating_duration_since(entry.fetched_at) < ELEVENLABS_VOICES_TTL
        && !entry.voices.is_empty()
    {
        Some(entry.voices.clone())
    } else {
        None
    }
}

fn elevenlabs_voices_cache() -> &'static Mutex<Option<CachedVoices>> {
    static CACHE: OnceLock<Mutex<Option<CachedVoices>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(None))
}

async fn fetch_elevenlabs_voices(client: &reqwest::Client, key: &str) -> Option<Vec<Value>> {
    let key_hash = hash_secret_key(key);
    let now = Instant::now();
    if let Some(cached) =
        cached_voices_hit(&elevenlabs_voices_cache().lock().unwrap(), key_hash, now)
    {
        return Some(cached);
    }
    let response = client
        .get("https://api.elevenlabs.io/v1/voices")
        .header("xi-api-key", key)
        .send()
        .await
        .ok()?;
    if !response.status().is_success() {
        crate::log::line(format!("voice: ElevenLabs voices {}", response.status()));
        return None;
    }
    let payload: Value = response.json().await.ok()?;
    let voices = payload["voices"].as_array()?.clone();
    if !voices.is_empty() {
        *elevenlabs_voices_cache().lock().unwrap() = Some(CachedVoices {
            key_hash,
            fetched_at: Instant::now(),
            voices: voices.clone(),
        });
    }
    Some(voices)
}

/// ElevenLabs' MP3 for `text`, with the user's key; None and the system voice speaks.
fn elevenlabs(text: &str, gender: &str) -> Option<Vec<u8>> {
    let key = crate::secrets::get("elevenlabs-api-key")?;
    tauri::async_runtime::block_on(async {
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(10))
            .build()
            .ok()?;
        let voices = fetch_elevenlabs_voices(&client, &key).await?;
        let voice = pick_voice(&voices, gender)?;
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

/// Prefers PT-BR voices of the gender, then any Portuguese voice of the gender,
/// then English (a young one first for a man, same as the Mac), else any voice
/// of the gender, else the first one.
pub fn pick_voice(voices: &[Value], gender: &str) -> Option<String> {
    let label = |v: &Value, k: &str| v["labels"][k].as_str().unwrap_or("").to_lowercase();
    let has_verified_pt = |v: &Value, br_only: bool| {
        v["verified_languages"].as_array().is_some_and(|list| {
            list.iter().any(|item| {
                let lang = item["language"].as_str().unwrap_or("").to_lowercase();
                let accent = item["accent"].as_str().unwrap_or("").to_lowercase();
                let is_pt = lang == "pt" || lang.starts_with("pt-") || lang.starts_with("pt_");
                if !is_pt {
                    return false;
                }
                if br_only {
                    lang == "pt-br"
                        || lang == "pt_br"
                        || accent.contains("brazil")
                        || accent.contains("brasileir")
                } else {
                    true
                }
            })
        })
    };
    let is_pt_br = |v: &Value| {
        let lang = label(v, "language");
        let accent = label(v, "accent");
        lang == "pt-br"
            || lang == "pt_br"
            || accent.contains("brazil")
            || accent.contains("brasileir")
            || has_verified_pt(v, true)
    };
    let is_pt = |v: &Value| {
        let lang = label(v, "language");
        let accent = label(v, "accent");
        is_pt_br(v)
            || lang == "pt"
            || lang.starts_with("pt-")
            || lang.starts_with("pt_")
            || lang.contains("portugues")
            || accent.contains("portugues")
            || has_verified_pt(v, false)
    };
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
    fn pick_preferred<'a>(pool: &[&'a Value], gender: &str) -> Option<&'a Value> {
        let young = if gender == "male" {
            pool.iter()
                .find(|v| {
                    v["labels"]["age"]
                        .as_str()
                        .unwrap_or("")
                        .to_lowercase()
                        .contains("young")
                })
                .copied()
        } else {
            None
        };
        young.or_else(|| pool.first().copied())
    }
    let of_gender: Vec<&Value> = voices
        .iter()
        .filter(|v| label(v, "gender") == gender)
        .collect();
    let pt_br_ones: Vec<&Value> = of_gender.iter().copied().filter(|v| is_pt_br(v)).collect();
    let pt_ones: Vec<&Value> = of_gender.iter().copied().filter(|v| is_pt(v)).collect();
    let english_ones: Vec<&Value> = of_gender.iter().copied().filter(|v| english(v)).collect();
    let v = pick_preferred(&pt_br_ones, gender)
        .or_else(|| pick_preferred(&pt_ones, gender))
        .or_else(|| pick_preferred(&english_ones, gender))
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
    fn voice_say_fala_respects_voice_output_off() {
        assert!(!saida_de_voz_ativa("off"));
        assert!(saida_de_voz_ativa("system"));
        assert!(saida_de_voz_ativa("elevenlabs"));
    }

    #[test]
    fn voice_say_fala_stops_early_when_os_quiet_is_active() {
        assert!(pode_falar_fala_agora(false, false, false, false, false));
        assert!(!pode_falar_fala_agora(false, false, false, false, true));
        assert!(!pode_falar_fala_agora(false, false, false, true, false));
        assert!(!pode_falar_fala_agora(false, false, false, true, true));
    }

    #[test]
    fn pick_voice_prefers_pt_br_over_portuguese_and_english() {
        let voices: Vec<Value> = serde_json::from_str(
            r#"[
            {"voice_id":"en_f","labels":{"gender":"female","accent":"american"}},
            {"voice_id":"pt_pt_f","labels":{"gender":"female","language":"pt","accent":"portuguese"}},
            {"voice_id":"pt_br_f","labels":{"gender":"female","language":"pt","accent":"brazilian"}},
            {"voice_id":"en_m","labels":{"gender":"male","accent":"british","age":"young"}},
            {"voice_id":"pt_br_m","labels":{"gender":"male"},"verified_languages":[{"language":"pt","accent":"brazilian"}]}
        ]"#,
        )
        .unwrap();
        assert_eq!(pick_voice(&voices, "female").as_deref(), Some("pt_br_f"));
        assert_eq!(pick_voice(&voices, "male").as_deref(), Some("pt_br_m"));

        let pt_only: Vec<Value> = serde_json::from_str(
            r#"[
            {"voice_id":"en_f","labels":{"gender":"female","accent":"american"}},
            {"voice_id":"pt_pt_f","labels":{"gender":"female","language":"pt"}}
        ]"#,
        )
        .unwrap();
        assert_eq!(pick_voice(&pt_only, "female").as_deref(), Some("pt_pt_f"));
    }

    #[test]
    fn elevenlabs_voices_cache_hits_invalidates_on_key_change_and_expires() {
        let now = Instant::now();
        let key_a = hash_secret_key("key-a");
        let key_b = hash_secret_key("key-b");
        let voices = vec![json!({"voice_id": "pt_br_f"})];
        let cache = Some(CachedVoices {
            key_hash: key_a,
            fetched_at: now,
            voices: voices.clone(),
        });
        assert_eq!(
            cached_voices_hit(&cache, key_a, now + Duration::from_secs(60)),
            Some(voices)
        );
        assert_eq!(
            cached_voices_hit(&cache, key_b, now + Duration::from_secs(60)),
            None
        );
        assert_eq!(
            cached_voices_hit(&cache, key_a, now + ELEVENLABS_VOICES_TTL),
            None
        );
    }

    #[test]
    fn speech_lang_detects_french() {
        assert_eq!(speech_lang("Bonjour, c'est le matin"), Some("fr-FR"));
        assert_eq!(speech_lang("Bom dia, tudo bem?"), None);
    }
}
