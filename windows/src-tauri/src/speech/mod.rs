// Speech to text on this computer: NVIDIA's Parakeet (25 languages) through
// sherpa-onnx, and the small models that tell the voices of a call apart. The
// Mac runs the same Parakeet through FluidAudio (ParakeetEngine.swift).
//
// Nothing is downloaded until the user clicks Download in Coucou → Settings.
// The files come from Hugging Face at a pinned revision, are checked against
// their SHA-256 and kept in %LOCALAPPDATA%\Coucou\Models (Windows) or
// ~/.local/share/coucou/Models (Linux). From then on everything runs offline.

pub mod audio;
mod fetch;

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::Serialize;
use sherpa_onnx::{
    OfflineRecognizer, OfflineRecognizerConfig, OfflineSpeakerDiarization,
    OfflineSpeakerDiarizationConfig, OfflineTransducerModelConfig, OfflineWhisperModelConfig,
};
use tauri::{AppHandle, Emitter};

use crate::notes::builder::{TimedWord, Turn};

/// Every model works on 16 kHz mono.
pub const SAMPLE_RATE: u32 = 16_000;

struct ModelFile {
    name: &'static str,
    url: &'static str,
    size: u64,
    sha256: &'static str,
}

/// A set of files downloaded together.
pub struct ModelSet {
    pub id: &'static str,
    files: &'static [ModelFile],
}

impl ModelSet {
    pub fn dir(&self) -> PathBuf {
        models_dir().join(self.id)
    }

    fn path(&self, name: &str) -> String {
        self.dir().join(name).to_string_lossy().to_string()
    }

    pub fn total_size(&self) -> u64 {
        self.files.iter().map(|f| f.size).sum()
    }

    /// Every file is there with its size (the hash was checked when it came in).
    pub fn is_present(&self) -> bool {
        self.files.iter().all(|f| {
            std::fs::metadata(self.dir().join(f.name))
                .map(|m| m.len() == f.size)
                .unwrap_or(false)
        })
    }
}

/// Parakeet TDT 0.6B v3, int8: the dictation and the calls' words (about 670 MB).
pub static PARAKEET: ModelSet = ModelSet {
    id: "parakeet-tdt-0.6b-v3-int8",
    files: &[
        ModelFile {
            name: "encoder.int8.onnx",
            url: "https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/2bda32ec70b097a55adaa07d9a7173915b43cc78/encoder.int8.onnx",
            size: 652_184_281,
            sha256: "acfc2b4456377e15d04f0243af540b7fe7c992f8d898d751cf134c3a55fd2247",
        },
        ModelFile {
            name: "decoder.int8.onnx",
            url: "https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/2bda32ec70b097a55adaa07d9a7173915b43cc78/decoder.int8.onnx",
            size: 11_845_275,
            sha256: "179e50c43d1a9de79c8a24149a2f9bac6eb5981823f2a2ed88d655b24248db4e",
        },
        ModelFile {
            name: "joiner.int8.onnx",
            url: "https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/2bda32ec70b097a55adaa07d9a7173915b43cc78/joiner.int8.onnx",
            size: 6_355_277,
            sha256: "3164c13fc2821009440d20fcb5fdc78bff28b4db2f8d0f0b329101719c0948b3",
        },
        ModelFile {
            name: "tokens.txt",
            url: "https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/2bda32ec70b097a55adaa07d9a7173915b43cc78/tokens.txt",
            size: 93_939,
            sha256: "d58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d",
        },
    ],
};

/// pyannote's segmentation and a speaker embedding model: who speaks when, in a
/// call (about 30 MB).
pub static DIARIZER: ModelSet = ModelSet {
    id: "diarizer",
    files: &[
        ModelFile {
            name: "segmentation.int8.onnx",
            url: "https://huggingface.co/csukuangfj/sherpa-onnx-pyannote-segmentation-3-0/resolve/9403a6902bb58e3d5ae8c7e77c3422de279db2e0/model.int8.onnx",
            size: 1_540_506,
            sha256: "d582f4b4c6b48205de7e0643c57df0df5615a3c176189be3fc461e9d18827b5d",
        },
        ModelFile {
            name: "embedding.onnx",
            url: "https://huggingface.co/csukuangfj/speaker-embedding-models/resolve/0743f301363dec56491a490f6d6cbc9d67f9a3bf/3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx",
            size: 28_281_164,
            sha256: "aa3cfc16963a10586a9393f5035d6d6b57e98d358b347f80c2a30bf4f00ceba2",
        },
    ],
};

/// OpenAI's Whisper Large v3 Turbo, int8 (about 1 GB): an optional dictation
/// model, more accurate than Parakeet in Portuguese and slower. Notes and the
/// voice wake-up stay on Parakeet, which gives each word its time.
pub static WHISPER: ModelSet = ModelSet {
    id: "whisper-large-v3-turbo-int8",
    files: &[
        ModelFile {
            name: "turbo-encoder.int8.onnx",
            url: "https://huggingface.co/csukuangfj/sherpa-onnx-whisper-turbo/resolve/2ca6ff69fc878651b770880507669577ac41c2ff/turbo-encoder.int8.onnx",
            size: 674_716_297,
            sha256: "b02dcdf54f348741e93fe732b67d933c8dcb6735655f710640143081db38878b",
        },
        ModelFile {
            name: "turbo-decoder.int8.onnx",
            url: "https://huggingface.co/csukuangfj/sherpa-onnx-whisper-turbo/resolve/2ca6ff69fc878651b770880507669577ac41c2ff/turbo-decoder.int8.onnx",
            size: 361_080_764,
            sha256: "20accd02388482eb3a46bd615631adfdc85e1eb2c7db9ea3f02a40ffe6b81547",
        },
        ModelFile {
            name: "turbo-tokens.txt",
            url: "https://huggingface.co/csukuangfj/sherpa-onnx-whisper-turbo/resolve/2ca6ff69fc878651b770880507669577ac41c2ff/turbo-tokens.txt",
            size: 816_730,
            sha256: "b34b360dbb493e781e479794586d661700670d65564001f23024971d1f2fa126",
        },
    ],
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Engine {
    Parakeet,
    Whisper,
}

/// The selectable desktop dictation profiles; only Windows exposes Arara.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DictationProfile {
    Parakeet,
    Whisper,
    AraraPtBr,
}

impl DictationProfile {
    pub fn from_pref(value: &str) -> Self {
        match value {
            "whisper" => Self::Whisper,
            "arara_pt_br" if cfg!(windows) => Self::AraraPtBr,
            _ => Self::Parakeet,
        }
    }

    pub fn requires_whisper(self) -> bool {
        self == Self::AraraPtBr
    }

    pub fn permits_cleanup(self) -> bool {
        self != Self::AraraPtBr
    }

    pub fn uses_whisper(self) -> bool {
        self != Self::Parakeet
    }

    /// The only engine this profile may run on; nothing stands in for it.
    pub fn exact_engine(self) -> Engine {
        if self.uses_whisper() {
            Engine::Whisper
        } else {
            Engine::Parakeet
        }
    }

    fn language_override(self) -> Option<&'static str> {
        self.requires_whisper().then_some("pt")
    }
}

/// Shared voice commands retain the existing standard Whisper or Parakeet choice.
static DICTATE_WITH_WHISPER: AtomicBool = AtomicBool::new(false);

/// Picks the dictation model; the one no longer used frees its memory.
pub fn set_dictation_model(whisper: bool) {
    if DICTATE_WITH_WHISPER.swap(whisper, Ordering::Relaxed) != whisper && !whisper {
        *whisper_slot().lock().unwrap() = None;
    }
}

fn whisper_chosen() -> bool {
    DICTATE_WITH_WHISPER.load(Ordering::Relaxed) && WHISPER.is_present()
}

pub fn models_dir() -> PathBuf {
    crate::settings::local_dir().join("Models")
}

// ── Download state ────────────────────────────────────────────────────────────

/// What the Settings page shows about the models.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", tag = "state")]
pub enum ModelState {
    Missing,
    Downloading { fraction: f64 },
    Ready,
    Failed { error: String },
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelsStatus {
    pub parakeet: ModelState,
    /// Size of the whole download in MB, both sets.
    pub download_mb: u64,
    /// The optional Whisper dictation model.
    pub whisper: ModelState,
    pub whisper_mb: u64,
}

/// "parakeet" (with the diarizer) or "whisper".
fn sets_of(which: &str) -> &'static [&'static ModelSet] {
    static WHISPER_SETS: [&ModelSet; 1] = [&WHISPER];
    static PARAKEET_SETS: [&ModelSet; 2] = [&PARAKEET, &DIARIZER];
    if which == "whisper" {
        &WHISPER_SETS
    } else {
        &PARAKEET_SETS
    }
}

#[derive(Clone)]
struct Downloads {
    /// The download under way, if any.
    running: Option<&'static str>,
    fraction: f64,
    /// The last failure, with what it was downloading.
    error: Option<(&'static str, String)>,
    /// Copyable text about the last failure (model, step, status, bytes, code): no URL, query or path.
    diagnostic: Option<String>,
    /// Stops the download under way; a new download gets a new token.
    cancel: fetch::CancelToken,
}

fn downloads() -> &'static Mutex<Downloads> {
    static D: OnceLock<Mutex<Downloads>> = OnceLock::new();
    D.get_or_init(|| {
        Mutex::new(Downloads {
            running: None,
            fraction: 0.0,
            error: None,
            diagnostic: None,
            cancel: fetch::CancelToken::default(),
        })
    })
}

fn state_of(d: &Downloads, which: &'static str) -> ModelState {
    if d.running == Some(which) {
        ModelState::Downloading {
            fraction: d.fraction,
        }
    } else if sets_of(which).iter().all(|s| s.is_present()) {
        ModelState::Ready
    } else if let Some((_, error)) = d.error.as_ref().filter(|(w, _)| *w == which) {
        ModelState::Failed {
            error: error.clone(),
        }
    } else {
        ModelState::Missing
    }
}

/// Parakeet and the diarizer count as one download: dictation and the Notetaker are ready together.
pub fn status() -> ModelsStatus {
    // A copy, so the disk checks of `state_of` run without the lock held.
    let d = downloads().lock().unwrap().clone();
    let mb = |which| sets_of(which).iter().map(|s| s.total_size()).sum::<u64>() / 1_000_000;
    ModelsStatus {
        parakeet: state_of(&d, "parakeet"),
        download_mb: mb("parakeet"),
        whisper: state_of(&d, "whisper"),
        whisper_mb: mb("whisper"),
    }
}

pub fn is_ready() -> bool {
    PARAKEET.is_present() || WHISPER.is_present()
}

/// A model can turn a dictation into text.
pub fn dictation_ready() -> bool {
    PARAKEET.is_present() || WHISPER.is_present()
}

fn emit_status(app: &AppHandle) {
    let _ = app.emit("speech-models", status());
    crate::voice::sync(app);
}

/// Downloads what is missing, with the progress in `speech-models` events.
pub fn download(app: AppHandle, which: &str) {
    let which: &'static str = if which == "whisper" {
        "whisper"
    } else {
        "parakeet"
    };
    let cancel = fetch::CancelToken::default();
    {
        let mut d = downloads().lock().unwrap();
        if d.running.is_some() {
            drop(d);
            emit_status(&app);
            return;
        }
        d.running = Some(which);
        d.fraction = 0.0;
        d.error = None;
        d.diagnostic = None;
        d.cancel = cancel.clone();
    }
    emit_status(&app);
    tauri::async_runtime::spawn(async move {
        let result = download_all(&app, sets_of(which), &cancel).await;
        {
            let mut d = downloads().lock().unwrap();
            d.running = None;
            if let Err(err) = &result {
                d.error = Some((which, err.clone()));
            }
        }
        match result {
            Ok(()) => {
                crate::log::line("speech models downloaded");
                preload();
            }
            Err(err) => crate::log::line(format!("speech models download failed: {err}")),
        }
        emit_status(&app);
    });
}

async fn download_all(
    app: &AppHandle,
    sets: &[&ModelSet],
    cancel: &fetch::CancelToken,
) -> Result<(), String> {
    let total: u64 = sets.iter().map(|s| s.total_size()).sum();
    let mut done: u64 = 0;
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(20))
        .read_timeout(Duration::from_secs(60))
        .user_agent(concat!("Coucou/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|e| e.to_string())?;
    let mut last_emit = Instant::now();
    for set in sets {
        let dir = set.dir();
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        for file in set.files {
            let path = dir.join(file.name);
            if std::fs::metadata(&path)
                .map(|m| m.len() == file.size)
                .unwrap_or(false)
            {
                done += file.size;
                continue;
            }
            let spec = fetch::Spec {
                name: file.name,
                url: file.url,
                size: file.size,
                sha256: file.sha256,
            };
            let base = done;
            let mut progress = |got: u64| {
                if last_emit.elapsed() > Duration::from_millis(250) {
                    last_emit = Instant::now();
                    downloads().lock().unwrap().fraction = (base + got) as f64 / total as f64;
                    emit_status(app);
                }
            };
            let policy = fetch::Policy::default();
            if let Err(e) = fetch::fetch(
                &client,
                &spec,
                &path,
                &policy,
                &fetch::RealClock,
                cancel,
                &mut progress,
            )
            .await
            {
                let diag = e.diagnostic(set.id);
                crate::log::line(format!("speech download: {diag}"));
                downloads().lock().unwrap().diagnostic = Some(diag);
                return Err(e.message());
            }
            done += file.size;
        }
    }
    Ok(())
}

/// Copyable diagnostic of the last failed download, without secrets.
pub fn download_diagnostic() -> Option<String> {
    downloads().lock().unwrap().diagnostic.clone()
}

/// Cancels the download under way (its partial stays, to resume later).
pub fn cancel_download() {
    downloads().lock().unwrap().cancel.cancel();
}

/// Deletes the models (Settings → Remove the models).
pub fn remove(app: &AppHandle, which: &str) {
    // A download under way stops first, so it does not write into a folder being deleted.
    downloads().lock().unwrap().cancel.cancel();
    unload();
    for set in sets_of(which) {
        let _ = std::fs::remove_dir_all(set.dir());
    }
    downloads().lock().unwrap().error = None;
    emit_status(app);
}

// ── Recognition ───────────────────────────────────────────────────────────────

fn recognizer_slot() -> &'static Mutex<Option<Arc<OfflineRecognizer>>> {
    static R: OnceLock<Mutex<Option<Arc<OfflineRecognizer>>>> = OnceLock::new();
    R.get_or_init(|| Mutex::new(None))
}

/// Serialises loading: two callers never load the 650 MB model twice.
fn load_lock() -> &'static Mutex<()> {
    static L: OnceLock<Mutex<()>> = OnceLock::new();
    L.get_or_init(|| Mutex::new(()))
}

/// True while a speech model is cold-loading behind `load_lock()`.
pub fn is_loading() -> bool {
    matches!(
        load_lock().try_lock(),
        Err(std::sync::TryLockError::WouldBlock)
    )
}

#[cfg(test)]
pub(crate) fn test_global_lock() -> &'static Mutex<()> {
    static TEST_LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    TEST_LOCK.get_or_init(|| Mutex::new(()))
}

#[cfg(test)]
pub(crate) fn load_lock_guard_for_test() -> std::sync::MutexGuard<'static, ()> {
    load_lock().lock().unwrap_or_else(|e| e.into_inner())
}

fn threads() -> i32 {
    std::thread::available_parallelism()
        .map(|n| n.get().clamp(1, 4) as i32)
        .unwrap_or(2)
}

/// The loaded recognizer, loading it on first use (about 2 s).
pub fn recognizer() -> Option<Arc<OfflineRecognizer>> {
    touch();
    if let Some(r) = recognizer_slot().lock().unwrap().clone() {
        return Some(r);
    }
    if !PARAKEET.is_present() {
        return None;
    }
    let _guard = load_lock().lock().unwrap();
    if let Some(r) = recognizer_slot().lock().unwrap().clone() {
        return Some(r);
    }
    let mut config = OfflineRecognizerConfig::default();
    config.model_config.transducer = OfflineTransducerModelConfig {
        encoder: Some(PARAKEET.path("encoder.int8.onnx")),
        decoder: Some(PARAKEET.path("decoder.int8.onnx")),
        joiner: Some(PARAKEET.path("joiner.int8.onnx")),
    };
    config.model_config.tokens = Some(PARAKEET.path("tokens.txt"));
    config.model_config.model_type = Some("nemo_transducer".into());
    config.model_config.num_threads = threads();
    let started = Instant::now();
    let r = OfflineRecognizer::create(&config).map(Arc::new);
    match &r {
        Some(_) => crate::log::line(format!("Parakeet loaded in {:?}", started.elapsed())),
        None => crate::log::line("Parakeet could not be loaded"),
    }
    *recognizer_slot().lock().unwrap() = r.clone();
    ensure_reaper();
    r
}

// Same model files, with at most one cached recognizer tagged by language.
type CachedWhisper = Option<(String, Arc<OfflineRecognizer>)>;

fn whisper_slot() -> &'static Mutex<CachedWhisper> {
    static W: OnceLock<Mutex<CachedWhisper>> = OnceLock::new();
    W.get_or_init(|| Mutex::new(None))
}

/// Whisper's language code ("pt") from the app's language; empty lets it guess.
fn whisper_language() -> String {
    let lang = crate::i18n::current()
        .split(['-', '_'])
        .next()
        .unwrap_or("")
        .to_lowercase();
    if lang.len() == 2 {
        lang
    } else {
        String::new()
    }
}

fn cached_whisper(language: &str) -> Option<Arc<OfflineRecognizer>> {
    let cache = whisper_slot().lock().unwrap();
    cache
        .as_ref()
        .filter(|(lang, _)| lang == language)
        .map(|(_, r)| Arc::clone(r))
}

/// The loaded Whisper for this language, loading it on first use.
fn whisper_recognizer(language: String) -> Option<Arc<OfflineRecognizer>> {
    touch();
    if !WHISPER.is_present() {
        return None;
    }
    if let Some(r) = cached_whisper(&language) {
        return Some(r);
    }
    let _guard = load_lock().lock().unwrap();
    if let Some(r) = cached_whisper(&language) {
        return Some(r);
    }
    *whisper_slot().lock().unwrap() = None;
    let mut config = OfflineRecognizerConfig::default();
    config.model_config.whisper = OfflineWhisperModelConfig {
        encoder: Some(WHISPER.path("turbo-encoder.int8.onnx")),
        decoder: Some(WHISPER.path("turbo-decoder.int8.onnx")),
        language: Some(language.clone()),
        task: Some("transcribe".into()),
        tail_paddings: -1,
        ..Default::default()
    };
    config.model_config.tokens = Some(WHISPER.path("turbo-tokens.txt"));
    config.model_config.num_threads = threads();
    let started = Instant::now();
    let r = OfflineRecognizer::create(&config).map(Arc::new);
    match &r {
        Some(_) => crate::log::line(format!("Whisper loaded in {:?}", started.elapsed())),
        None => crate::log::line("Whisper could not be loaded"),
    }
    *whisper_slot().lock().unwrap() = r.as_ref().map(|r| (language, Arc::clone(r)));
    ensure_reaper();
    r
}

fn shared_profile() -> DictationProfile {
    if whisper_chosen() {
        DictationProfile::Whisper
    } else {
        DictationProfile::Parakeet
    }
}

fn profile_language(profile: DictationProfile) -> String {
    profile
        .language_override()
        .map(str::to_owned)
        .unwrap_or_else(whisper_language)
}

/// The desktop Flow profile picked at the start of the recording.
pub fn profile_ready(profile: DictationProfile) -> bool {
    (profile.uses_whisper() && WHISPER.is_present())
        || (!profile.requires_whisper() && PARAKEET.is_present())
}

/// Whether the recognizer for this profile is already loaded in memory (warm vs cold).
pub fn profile_is_warm(profile: DictationProfile) -> bool {
    if profile.uses_whisper() {
        let language = profile_language(profile);
        if cached_whisper(&language).is_some() {
            return true;
        }
        if profile.requires_whisper() || WHISPER.is_present() {
            return false;
        }
    }
    recognizer_slot().lock().unwrap().is_some()
}

pub fn preload() {
    preload_profile(shared_profile());
}

/// Loads the selected model while the user is speaking.
pub fn preload_profile(profile: DictationProfile) {
    touch();
    if profile.uses_whisper() && WHISPER.is_present() {
        let language = profile_language(profile);
        if cached_whisper(&language).is_none() {
            std::thread::spawn(move || {
                let _ = whisper_recognizer(language);
            });
        }
        return;
    }
    if profile.requires_whisper() {
        return;
    }
    if !PARAKEET.is_present() || recognizer_slot().lock().unwrap().is_some() {
        return;
    }
    std::thread::spawn(|| {
        let _ = recognizer();
    });
}

/// A model nobody asked for in this long is freed (about 2 s to load again): the recognizers hold
/// hundreds of MB, and dictation is used in bursts.
const IDLE_UNLOAD: Duration = Duration::from_secs(300);

fn last_use() -> &'static Mutex<Instant> {
    static T: OnceLock<Mutex<Instant>> = OnceLock::new();
    T.get_or_init(|| Mutex::new(Instant::now()))
}

/// Marks the models as in use, and makes sure the thread that frees them when idle is running.
fn touch() {
    *last_use().lock().unwrap() = Instant::now();
    ensure_reaper();
}

static REAPER_RUNNING: AtomicBool = AtomicBool::new(false);

fn models_loaded() -> bool {
    recognizer_slot().lock().unwrap().is_some() || whisper_slot().lock().unwrap().is_some()
}

/// Starts the idle reaper when it is not running. It only lives while a model is loaded: with
/// nothing loaded it ends, so a quiet app has no thread waking up every 20 s.
fn ensure_reaper() {
    if REAPER_RUNNING.swap(true, Ordering::SeqCst) {
        return;
    }
    let spawned = std::thread::Builder::new()
        .name("coucou-speech-idle".into())
        .spawn(|| loop {
            std::thread::sleep(Duration::from_secs(20));
            if !models_loaded() {
                REAPER_RUNNING.store(false, Ordering::SeqCst);
                // A model loaded while the flag was being cleared: this thread stays on.
                if models_loaded() && !REAPER_RUNNING.swap(true, Ordering::SeqCst) {
                    continue;
                }
                break;
            }
            // strong_count 1: only the slot holds it, so no transcription is running.
            let parakeet_busy = recognizer_slot()
                .lock()
                .unwrap()
                .as_ref()
                .is_some_and(|r| Arc::strong_count(r) > 1);
            let whisper_busy = whisper_slot()
                .lock()
                .unwrap()
                .as_ref()
                .is_some_and(|(_, r)| Arc::strong_count(r) > 1);
            let busy = parakeet_busy || whisper_busy;
            if !busy && last_use().lock().unwrap().elapsed() >= IDLE_UNLOAD {
                unload();
                crate::log::line("speech models freed (idle)");
            }
        });
    if spawned.is_err() {
        REAPER_RUNNING.store(false, Ordering::SeqCst);
    }
}

/// Frees the models' memory (dictation turned off, models removed).
pub fn unload() {
    *recognizer_slot().lock().unwrap() = None;
    *whisper_slot().lock().unwrap() = None;
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum DecodePriority {
    Final,
    Background,
    Preview,
}

/// Outcome of a transcription attempt against `DecodeGate`.
#[derive(Debug, Clone)]
pub enum DecodeOutcome {
    Transcript(Transcript),
    Yielded,
    Unavailable,
}

struct GateState {
    final_pending: usize,
    decoding: bool,
}

/// Coordinates final, background, and preview transcriptions and serializes ONNX recognizer decodes.
struct DecodeGate {
    state: Mutex<GateState>,
    cvar: Condvar,
}

impl DecodeGate {
    fn new() -> Self {
        Self {
            state: Mutex::new(GateState {
                final_pending: 0,
                decoding: false,
            }),
            cvar: Condvar::new(),
        }
    }

    fn begin_final(&self) -> FinalGuard<'_> {
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        state.final_pending += 1;
        // Wake any preview caller waiting on an in-flight decode so it yields immediately.
        self.cvar.notify_all();
        FinalGuard { gate: self }
    }

    fn has_final_pending(&self) -> bool {
        self.state
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .final_pending
            > 0
    }

    fn acquire_decode(&self, priority: DecodePriority) -> Option<DecodeGuard<'_>> {
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        match priority {
            DecodePriority::Final => {
                while state.decoding {
                    state = self.cvar.wait(state).unwrap_or_else(|e| e.into_inner());
                }
                state.decoding = true;
                Some(DecodeGuard { gate: self })
            }
            DecodePriority::Background => {
                while state.decoding || state.final_pending > 0 {
                    state = self.cvar.wait(state).unwrap_or_else(|e| e.into_inner());
                }
                state.decoding = true;
                Some(DecodeGuard { gate: self })
            }
            DecodePriority::Preview => loop {
                if state.final_pending > 0 {
                    return None;
                }
                if !state.decoding {
                    state.decoding = true;
                    return Some(DecodeGuard { gate: self });
                }
                state = self.cvar.wait(state).unwrap_or_else(|e| e.into_inner());
            },
        }
    }
}

struct DecodeGuard<'a> {
    gate: &'a DecodeGate,
}

impl Drop for DecodeGuard<'_> {
    fn drop(&mut self) {
        let mut state = self.gate.state.lock().unwrap_or_else(|e| e.into_inner());
        state.decoding = false;
        self.gate.cvar.notify_all();
    }
}

pub(crate) struct FinalGuard<'a> {
    gate: &'a DecodeGate,
}

impl Drop for FinalGuard<'_> {
    fn drop(&mut self) {
        let mut state = self.gate.state.lock().unwrap_or_else(|e| e.into_inner());
        state.final_pending = state.final_pending.saturating_sub(1);
        self.gate.cvar.notify_all();
    }
}

fn decode_gate() -> &'static DecodeGate {
    static GATE: OnceLock<DecodeGate> = OnceLock::new();
    GATE.get_or_init(DecodeGate::new)
}

/// True while at least one high-priority final transcription is pending or decoding.
pub fn is_final_pending() -> bool {
    decode_gate().has_final_pending()
}

#[cfg(test)]
pub(crate) fn final_guard_for_test() -> FinalGuard<'static> {
    decode_gate().begin_final()
}

#[cfg(test)]
type TestChunkDecoder = Arc<dyn Fn(&[f32]) -> Option<ChunkResult> + Send + Sync>;

#[cfg(test)]
fn test_decoder_slot() -> &'static Mutex<Option<TestChunkDecoder>> {
    static SLOT: OnceLock<Mutex<Option<TestChunkDecoder>>> = OnceLock::new();
    SLOT.get_or_init(|| Mutex::new(None))
}

#[cfg(test)]
fn active_test_decoder() -> Option<TestChunkDecoder> {
    test_decoder_slot()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
}

#[cfg(test)]
pub(crate) struct TestDecoderGuard;

#[cfg(test)]
impl Drop for TestDecoderGuard {
    fn drop(&mut self) {
        *test_decoder_slot()
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = None;
    }
}

/// Installs a deterministic mock chunk decoder for cross-module concurrency tests
/// without requiring ONNX model files on disk. Callers must hold `test_global_lock()`.
#[cfg(test)]
pub(crate) fn set_test_decoder<F>(decode: F) -> TestDecoderGuard
where
    F: Fn(&[f32]) -> Option<(String, Vec<String>, Vec<f32>)> + Send + Sync + 'static,
{
    let wrapped: TestChunkDecoder = Arc::new(move |audio| {
        let (text, tokens, timestamps) = decode(audio)?;
        Some(ChunkResult {
            text,
            tokens,
            timestamps,
        })
    });
    *test_decoder_slot()
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = Some(wrapped);
    TestDecoderGuard
}

/// A dictation into text, with the model picked for dictation.
pub fn transcribe_dictation(samples: &[f32]) -> Option<Transcript> {
    transcribe_profile(shared_profile(), samples)
}

pub fn transcribe_profile(profile: DictationProfile, samples: &[f32]) -> Option<Transcript> {
    let _final = decode_gate().begin_final();
    if profile.uses_whisper() {
        if let Some(rec) = whisper_recognizer(profile_language(profile)) {
            return transcribe_with(&rec, samples, DecodePriority::Final);
        }
    }
    if profile.requires_whisper() {
        None
    } else {
        let rec = recognizer()?;
        transcribe_with(&rec, samples, DecodePriority::Final)
    }
}

/// Like `transcribe_profile`, but never swaps the engine and runs at background
/// priority: waits behind pending final dictation instead of dropping transcripts,
/// returning `None` only when the profile's own model is missing or fails to load.
pub fn transcribe_profile_exact(profile: DictationProfile, samples: &[f32]) -> Option<Transcript> {
    #[cfg(test)]
    if let Some(decoder) = active_test_decoder() {
        return match transcribe_chunks(samples, decode_gate(), DecodePriority::Background, |a| {
            decoder(a)
        }) {
            DecodeOutcome::Transcript(t) => Some(t),
            DecodeOutcome::Yielded | DecodeOutcome::Unavailable => None,
        };
    }
    if !profile_ready(profile) {
        return None;
    }
    let rec = match profile.exact_engine() {
        Engine::Whisper => whisper_recognizer(profile_language(profile))?,
        Engine::Parakeet => recognizer()?,
    };
    transcribe_with(&rec, samples, DecodePriority::Background)
}

/// Best-effort transcription for live preview: never swaps the engine, yields
/// immediately when final dictation is pending, and distinguishes yielding from
/// model unavailability via `DecodeOutcome`.
pub fn transcribe_profile_preview(profile: DictationProfile, samples: &[f32]) -> DecodeOutcome {
    if decode_gate().has_final_pending() {
        return DecodeOutcome::Yielded;
    }
    #[cfg(test)]
    if let Some(decoder) = active_test_decoder() {
        return transcribe_chunks(samples, decode_gate(), DecodePriority::Preview, |a| {
            decoder(a)
        });
    }
    if !profile_ready(profile) {
        return DecodeOutcome::Unavailable;
    }
    let rec = match profile.exact_engine() {
        Engine::Whisper => whisper_recognizer(profile_language(profile)),
        Engine::Parakeet => recognizer(),
    };
    let Some(rec) = rec else {
        return if decode_gate().has_final_pending() {
            DecodeOutcome::Yielded
        } else {
            DecodeOutcome::Unavailable
        };
    };
    transcribe_with_outcome(&rec, samples, DecodePriority::Preview)
}

/// What was said, and each word with its place in the audio.
#[derive(Debug, Clone, Default)]
pub struct Transcript {
    pub text: String,
    pub words: Vec<TimedWord>,
}

/// Longest stretch given to the model at once. Longer audio is cut where it is
/// quietest, near this length.
const MAX_CHUNK_SECONDS: f64 = 28.0;

/// Silence given to the model before and after each stretch, in samples.
///
/// A dictation starts the moment the key goes down: the microphone opens with
/// a little click and the first word is already under way. Parakeet, which
/// guesses the language by itself, then often starts in English and keeps
/// going ("Okay, that marche plutôt bien. Moi, le truc is that…"). Half a
/// second of silence first, as a call always has, and it hears the language
/// that is spoken (tests: `a_sudden_start_keeps_its_language`).
const LEAD_SILENCE: usize = SAMPLE_RATE as usize / 2;
const TAIL_SILENCE: usize = SAMPLE_RATE as usize * 3 / 10;

/// `chunk` between the silences the model is given it with.
pub fn padded(chunk: &[f32]) -> Vec<f32> {
    let mut out = Vec::with_capacity(LEAD_SILENCE + chunk.len() + TAIL_SILENCE);
    out.resize(LEAD_SILENCE, 0.0);
    out.extend_from_slice(chunk);
    out.resize(out.len() + TAIL_SILENCE, 0.0);
    out
}

/// Transcribes 16 kHz mono audio at background priority behind pending final dictation.
pub fn transcribe(samples: &[f32]) -> Option<Transcript> {
    #[cfg(test)]
    if let Some(decoder) = active_test_decoder() {
        return match transcribe_chunks(samples, decode_gate(), DecodePriority::Background, |a| {
            decoder(a)
        }) {
            DecodeOutcome::Transcript(t) => Some(t),
            DecodeOutcome::Yielded | DecodeOutcome::Unavailable => None,
        };
    }
    let rec = recognizer()?;
    transcribe_with(&rec, samples, DecodePriority::Background)
}

/// Minimum chunk length worth sending to the model (50 ms; `padded` adds 0.8 s of silence).
const MIN_CHUNK_SAMPLES: usize = (SAMPLE_RATE as usize) / 20;

struct ChunkResult {
    text: String,
    tokens: Vec<String>,
    timestamps: Vec<f32>,
}

fn transcribe_with(
    rec: &OfflineRecognizer,
    samples: &[f32],
    priority: DecodePriority,
) -> Option<Transcript> {
    match transcribe_with_outcome(rec, samples, priority) {
        DecodeOutcome::Transcript(t) => Some(t),
        DecodeOutcome::Yielded | DecodeOutcome::Unavailable => None,
    }
}

fn transcribe_with_outcome(
    rec: &OfflineRecognizer,
    samples: &[f32],
    priority: DecodePriority,
) -> DecodeOutcome {
    transcribe_chunks(samples, decode_gate(), priority, |audio| {
        let stream = rec.create_stream();
        stream.accept_waveform(SAMPLE_RATE as i32, audio);
        rec.decode(&stream);
        let result = stream.get_result()?;
        Some(ChunkResult {
            text: result.text,
            tokens: result.tokens,
            timestamps: result.timestamps.unwrap_or_default(),
        })
    })
}

fn transcribe_chunks<F>(
    samples: &[f32],
    gate: &DecodeGate,
    priority: DecodePriority,
    mut decode_chunk: F,
) -> DecodeOutcome
where
    F: FnMut(&[f32]) -> Option<ChunkResult>,
{
    if priority == DecodePriority::Preview && gate.has_final_pending() {
        return DecodeOutcome::Yielded;
    }
    let mut out = Transcript::default();
    for (offset, chunk) in audio::split_for_model(samples, SAMPLE_RATE, MAX_CHUNK_SECONDS) {
        if chunk.len() < MIN_CHUNK_SAMPLES {
            continue;
        }
        let audio = padded(chunk);
        let result = {
            let Some(_decode_guard) = gate.acquire_decode(priority) else {
                return DecodeOutcome::Yielded;
            };
            decode_chunk(&audio)
        };
        let Some(result) = result else {
            continue;
        };
        // The words' times count from the start of the silence: take it off.
        let start = (offset as f64 - LEAD_SILENCE as f64) / SAMPLE_RATE as f64;
        let mut words = words_from_tokens(
            &result.tokens,
            &result.timestamps,
            start,
            audio.len() as f64 / SAMPLE_RATE as f64,
        );
        // A word the model places a hair into the silence starts with the audio.
        let from = offset as f64 / SAMPLE_RATE as f64;
        for w in &mut words {
            w.start = w.start.max(from);
            w.end = w.end.max(w.start);
        }
        let text = result.text.trim();
        if !text.is_empty() {
            if !out.text.is_empty() {
                out.text.push(' ');
            }
            out.text.push_str(text);
        }
        out.words.extend(words);
    }
    touch();
    DecodeOutcome::Transcript(out)
}

/// Parakeet's tokens (" Ne", " vous", " dem", "ande", "z") → words with times.
/// A token starting with a space starts a word; a word ends where the next
/// token begins (or a moment after its last token, for the last word).
pub fn words_from_tokens(
    tokens: &[String],
    timestamps: &[f32],
    offset: f64,
    length: f64,
) -> Vec<TimedWord> {
    let mut out: Vec<TimedWord> = Vec::new();
    for (i, token) in tokens.iter().enumerate() {
        let at = offset + timestamps.get(i).copied().unwrap_or(0.0) as f64;
        let starts_word = token.starts_with(' ') || token.starts_with('▁') || out.is_empty();
        let piece = token.trim_start_matches([' ', '▁']);
        if starts_word {
            if let Some(last) = out.last_mut() {
                last.end = last.end.max(at);
            }
            if piece.is_empty() {
                continue;
            }
            out.push(TimedWord {
                text: piece.to_string(),
                start: at,
                end: at + 0.08,
            });
        } else if let Some(last) = out.last_mut() {
            last.text.push_str(piece);
            last.end = at + 0.08;
        }
    }
    if let Some(last) = out.last_mut() {
        last.end = (last.end + 0.25).min(offset + length).max(last.start);
    }
    out.retain(|w| !w.text.is_empty());
    out
}

// ── Who speaks when ───────────────────────────────────────────────────────────

/// The voices of a recording, as turns "0", "1"… Empty when it can't tell.
pub fn diarize(samples: &[f32]) -> Vec<Turn> {
    if !DIARIZER.is_present() || samples.len() < SAMPLE_RATE as usize * 2 {
        return Vec::new();
    }
    let mut config = OfflineSpeakerDiarizationConfig::default();
    config.segmentation.pyannote.model = Some(DIARIZER.path("segmentation.int8.onnx"));
    config.segmentation.num_threads = threads();
    config.embedding.model = Some(DIARIZER.path("embedding.onnx"));
    config.embedding.num_threads = threads();
    config.clustering.num_clusters = -1;
    // Higher than the default 0.5: a voice is not split in two over a call.
    config.clustering.threshold = 0.7;
    let Some(d) = OfflineSpeakerDiarization::create(&config) else {
        crate::log::line("diarizer could not be loaded");
        return Vec::new();
    };
    let Some(result) = d.process(samples) else {
        return Vec::new();
    };
    result
        .sort_by_start_time()
        .into_iter()
        .map(|s| Turn {
            speaker: s.speaker.to_string(),
            start: s.start as f64,
            end: s.end as f64,
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn arara_is_opt_in_and_does_not_use_shared_whisper_policy() {
        assert_eq!(
            DictationProfile::from_pref("whisper"),
            DictationProfile::Whisper
        );
        assert_eq!(
            DictationProfile::from_pref("unknown"),
            DictationProfile::Parakeet
        );
        assert_eq!(
            DictationProfile::from_pref("arara_pt_br"),
            if cfg!(windows) {
                DictationProfile::AraraPtBr
            } else {
                DictationProfile::Parakeet
            }
        );
        assert_eq!(DictationProfile::AraraPtBr.language_override(), Some("pt"));
        assert!(DictationProfile::AraraPtBr.requires_whisper());
        assert!(!DictationProfile::AraraPtBr.permits_cleanup());
        assert_eq!(DictationProfile::Whisper.language_override(), None);
        assert!(!DictationProfile::Whisper.requires_whisper());
        assert!(DictationProfile::Whisper.permits_cleanup());
    }

    #[test]
    fn each_profile_has_one_exact_engine() {
        assert_eq!(DictationProfile::Parakeet.exact_engine(), Engine::Parakeet);
        assert_eq!(DictationProfile::Whisper.exact_engine(), Engine::Whisper);
        assert_eq!(DictationProfile::AraraPtBr.exact_engine(), Engine::Whisper);
    }

    #[test]
    fn switching_between_whisper_and_arara_retains_shared_whisper_state() {
        let prev = DICTATE_WITH_WHISPER.load(Ordering::Relaxed);
        assert!(!DictationProfile::Parakeet.uses_whisper());
        assert!(DictationProfile::Whisper.uses_whisper());
        assert!(DictationProfile::AraraPtBr.uses_whisper());

        set_dictation_model(DictationProfile::Whisper.uses_whisper());
        assert!(DICTATE_WITH_WHISPER.load(Ordering::Relaxed));

        set_dictation_model(DictationProfile::AraraPtBr.uses_whisper());
        assert!(DICTATE_WITH_WHISPER.load(Ordering::Relaxed));

        set_dictation_model(DictationProfile::Parakeet.uses_whisper());
        assert!(!DICTATE_WITH_WHISPER.load(Ordering::Relaxed));

        DICTATE_WITH_WHISPER.store(prev, Ordering::Relaxed);
    }

    #[test]
    fn min_chunk_samples_keeps_short_trailing_chunks() {
        assert_eq!(MIN_CHUNK_SAMPLES, (SAMPLE_RATE as usize) / 20);
        assert!(MIN_CHUNK_SAMPLES < (SAMPLE_RATE as usize) / 4);
    }

    fn toks(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn tokens_make_words_with_their_times() {
        let words = words_from_tokens(
            &toks(&[" Ne", " vous", " dem", "ande", "z", " pas", "."]),
            &[0.0, 0.16, 0.32, 0.4, 0.56, 0.72, 0.8],
            10.0,
            2.0,
        );
        let texts: Vec<&str> = words.iter().map(|w| w.text.as_str()).collect();
        assert_eq!(texts, ["Ne", "vous", "demandez", "pas."]);
        assert!((words[2].start - 10.32).abs() < 1e-6);
        assert!(words[2].end >= 10.72 - 1e-9);
        assert!(words[3].end <= 12.0);
    }

    #[test]
    fn the_downloads_add_up() {
        assert_eq!(
            PARAKEET.total_size(),
            652_184_281 + 11_845_275 + 6_355_277 + 93_939
        );
        assert!(DIARIZER.total_size() < 40_000_000);
        assert_eq!(WHISPER.total_size(), 674_716_297 + 361_080_764 + 816_730);
        assert_eq!(sets_of("whisper").len(), 1);
        assert_eq!(sets_of("parakeet").len(), 2);
        for set in [&PARAKEET, &DIARIZER, &WHISPER] {
            for f in set.files {
                assert_eq!(f.sha256.len(), 64, "{}", f.name);
                assert!(f.url.starts_with("https://huggingface.co/"), "{}", f.name);
            }
        }
    }

    #[test]
    fn preview_decode_yields_immediately_when_final_work_is_pending() {
        let gate = DecodeGate::new();
        let samples = vec![0.1f32; SAMPLE_RATE as usize];

        let guard_a = gate.begin_final();
        let guard_b = gate.begin_final();
        assert!(gate.has_final_pending());

        let mut called = false;
        let preview = transcribe_chunks(&samples, &gate, DecodePriority::Preview, |_| {
            called = true;
            Some(ChunkResult {
                text: "olá".into(),
                tokens: vec!["olá".into()],
                timestamps: vec![0.0],
            })
        });
        assert!(matches!(preview, DecodeOutcome::Yielded));
        assert!(!called);

        // Still blocked until every pending final request completes.
        drop(guard_a);
        assert!(gate.has_final_pending());
        assert!(gate.acquire_decode(DecodePriority::Preview).is_none());

        // Once all final work finishes, preview decodes proceed normally.
        drop(guard_b);
        assert!(!gate.has_final_pending());
        let preview = transcribe_chunks(&samples, &gate, DecodePriority::Preview, |_| {
            called = true;
            Some(ChunkResult {
                text: "olá".into(),
                tokens: vec!["olá".into()],
                timestamps: vec![0.0],
            })
        });
        assert!(called);
        match preview {
            DecodeOutcome::Transcript(t) => assert_eq!(t.text, "olá"),
            other => panic!("expected Transcript, got {other:?}"),
        }
    }

    #[test]
    fn background_decode_waits_for_final_guard_and_completes_after_drop() {
        let gate = Arc::new(DecodeGate::new());
        let final_guard = gate.begin_final();
        let started = Arc::new(AtomicBool::new(false));
        let decoded = Arc::new(AtomicBool::new(false));

        let gate_bg = Arc::clone(&gate);
        let started_bg = Arc::clone(&started);
        let decoded_bg = Arc::clone(&decoded);
        let handle = std::thread::spawn(move || {
            let samples = vec![0.1f32; SAMPLE_RATE as usize];
            started_bg.store(true, Ordering::SeqCst);
            transcribe_chunks(&samples, &gate_bg, DecodePriority::Background, |_| {
                decoded_bg.store(true, Ordering::SeqCst);
                Some(ChunkResult {
                    text: "nota".into(),
                    tokens: vec!["nota".into()],
                    timestamps: vec![0.0],
                })
            })
        });

        while !started.load(Ordering::SeqCst) {
            std::thread::yield_now();
        }
        std::thread::sleep(Duration::from_millis(30));
        assert!(
            !decoded.load(Ordering::SeqCst),
            "background decode must wait while FinalGuard is active"
        );

        drop(final_guard);
        match handle.join().unwrap() {
            DecodeOutcome::Transcript(t) => assert_eq!(t.text, "nota"),
            other => panic!("expected Transcript, got {other:?}"),
        }
        assert!(decoded.load(Ordering::SeqCst));
    }

    #[test]
    fn transcribe_waits_for_final_guard_and_completes_after_drop() {
        let _global = test_global_lock().lock().unwrap_or_else(|e| e.into_inner());
        let decoded = Arc::new(AtomicBool::new(false));
        let decoded_cb = Arc::clone(&decoded);
        let _decoder = set_test_decoder(move |_| {
            decoded_cb.store(true, Ordering::SeqCst);
            Some(("chamada".into(), vec!["chamada".into()], vec![0.0]))
        });

        let final_guard = final_guard_for_test();
        let started = Arc::new(AtomicBool::new(false));
        let started_bg = Arc::clone(&started);
        let handle = std::thread::spawn(move || {
            let samples = vec![0.1f32; SAMPLE_RATE as usize];
            started_bg.store(true, Ordering::SeqCst);
            transcribe(&samples)
        });

        while !started.load(Ordering::SeqCst) {
            std::thread::yield_now();
        }
        std::thread::sleep(Duration::from_millis(30));
        assert!(
            !decoded.load(Ordering::SeqCst),
            "speech::transcribe must wait while FinalGuard is active"
        );

        drop(final_guard);
        let transcript = handle
            .join()
            .unwrap()
            .expect("speech::transcribe must complete after FinalGuard drops");
        assert_eq!(transcript.text, "chamada");
        assert!(decoded.load(Ordering::SeqCst));
    }

    #[test]
    fn final_decode_runs_ahead_of_queued_background_and_preview_yields() {
        use std::sync::mpsc;

        let gate = Arc::new(DecodeGate::new());
        let order = Arc::new(Mutex::new(Vec::<&'static str>::new()));

        // Hold the decode slot with an in-flight chunk so both Background and Final queue up.
        let active_decode = gate
            .acquire_decode(DecodePriority::Background)
            .expect("initial slot");

        let (bg_ready_tx, bg_ready_rx) = mpsc::channel();
        let gate_bg = Arc::clone(&gate);
        let order_bg = Arc::clone(&order);
        let bg_handle = std::thread::spawn(move || {
            let samples = vec![0.1f32; SAMPLE_RATE as usize];
            bg_ready_tx.send(()).unwrap();
            transcribe_chunks(&samples, &gate_bg, DecodePriority::Background, |_| {
                order_bg.lock().unwrap().push("background");
                Some(ChunkResult {
                    text: "bg".into(),
                    tokens: vec!["bg".into()],
                    timestamps: vec![0.0],
                })
            })
        });
        bg_ready_rx.recv().unwrap();
        std::thread::sleep(Duration::from_millis(20));

        // Final arrives while the initial decode is still running: must beat queued Background.
        let (final_ready_tx, final_ready_rx) = mpsc::channel();
        let gate_final = Arc::clone(&gate);
        let order_final = Arc::clone(&order);
        let final_handle = std::thread::spawn(move || {
            let samples = vec![0.1f32; SAMPLE_RATE as usize];
            let _guard = gate_final.begin_final();
            final_ready_tx.send(()).unwrap();
            transcribe_chunks(&samples, &gate_final, DecodePriority::Final, |_| {
                order_final.lock().unwrap().push("final");
                Some(ChunkResult {
                    text: "final".into(),
                    tokens: vec!["final".into()],
                    timestamps: vec![0.0],
                })
            })
        });
        final_ready_rx.recv().unwrap();
        std::thread::sleep(Duration::from_millis(20));

        // Preview yields immediately while Final is pending.
        let preview_samples = vec![0.1f32; SAMPLE_RATE as usize];
        let preview_outcome =
            transcribe_chunks(&preview_samples, &gate, DecodePriority::Preview, |_| {
                panic!("preview must not run while final is pending");
            });
        assert!(matches!(preview_outcome, DecodeOutcome::Yielded));

        // Release the initial decode slot: Final must acquire before queued Background.
        drop(active_decode);

        match final_handle.join().unwrap() {
            DecodeOutcome::Transcript(t) => assert_eq!(t.text, "final"),
            other => panic!("expected final Transcript, got {other:?}"),
        }
        match bg_handle.join().unwrap() {
            DecodeOutcome::Transcript(t) => assert_eq!(t.text, "bg"),
            other => panic!("expected background Transcript, got {other:?}"),
        }
        assert_eq!(*order.lock().unwrap(), vec!["final", "background"]);
    }

    #[test]
    fn decode_gate_serializes_concurrent_decodes() {
        use std::sync::atomic::AtomicUsize;
        use std::sync::Barrier;

        let gate = Arc::new(DecodeGate::new());
        let in_flight = Arc::new(AtomicUsize::new(0));
        let max_concurrent = Arc::new(AtomicUsize::new(0));
        let barrier = Arc::new(Barrier::new(2));

        let mut handles = Vec::new();
        for _ in 0..2 {
            let gate = Arc::clone(&gate);
            let in_flight = Arc::clone(&in_flight);
            let max_concurrent = Arc::clone(&max_concurrent);
            let barrier = Arc::clone(&barrier);
            handles.push(std::thread::spawn(move || {
                let samples = vec![0.1f32; SAMPLE_RATE as usize];
                barrier.wait();
                transcribe_chunks(&samples, &gate, DecodePriority::Final, |_| {
                    let active = in_flight.fetch_add(1, Ordering::SeqCst) + 1;
                    max_concurrent.fetch_max(active, Ordering::SeqCst);
                    std::thread::sleep(Duration::from_millis(25));
                    in_flight.fetch_sub(1, Ordering::SeqCst);
                    Some(ChunkResult {
                        text: "ok".into(),
                        tokens: vec!["ok".into()],
                        timestamps: vec![0.0],
                    })
                })
            }));
        }
        for handle in handles {
            match handle.join().unwrap() {
                DecodeOutcome::Transcript(t) => assert_eq!(t.text, "ok"),
                other => panic!("expected Transcript, got {other:?}"),
            }
        }
        assert_eq!(max_concurrent.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn touch_updates_last_use_after_transcribe_finishes() {
        let _global = test_global_lock().lock().unwrap_or_else(|e| e.into_inner());
        let gate = DecodeGate::new();
        let samples = vec![0.1f32; SAMPLE_RATE as usize];
        let stale = Instant::now() - Duration::from_secs(60);
        *last_use().lock().unwrap() = stale;

        let mut finished_at = None;
        let transcript = transcribe_chunks(&samples, &gate, DecodePriority::Final, |_| {
            finished_at = Some(Instant::now());
            Some(ChunkResult {
                text: "teste".into(),
                tokens: vec!["teste".into()],
                timestamps: vec![0.0],
            })
        });

        match transcript {
            DecodeOutcome::Transcript(t) => assert_eq!(t.text, "teste"),
            other => panic!("expected Transcript, got {other:?}"),
        }
        let updated = *last_use().lock().unwrap();
        assert!(updated > stale);
        assert!(updated >= finished_at.unwrap());
        assert_eq!(IDLE_UNLOAD, Duration::from_secs(300));
    }
}

/// With the models downloaded: `COUCOU_TEST_WAV=… cargo test -- --ignored speech`.
#[cfg(test)]
mod with_models {
    #[test]
    fn the_model_hears_silence_around_the_words() {
        let chunk = vec![0.5f32; 1000];
        let audio = super::padded(&chunk);
        assert_eq!(
            audio.len(),
            super::LEAD_SILENCE + 1000 + super::TAIL_SILENCE
        );
        assert!(audio[..super::LEAD_SILENCE].iter().all(|&s| s == 0.0));
        assert_eq!(
            &audio[super::LEAD_SILENCE..super::LEAD_SILENCE + 1000],
            &chunk[..]
        );
        assert!(audio[super::LEAD_SILENCE + 1000..]
            .iter()
            .all(|&s| s == 0.0));
    }

    /// A dictation that starts with the microphone's click and the first word
    /// already under way (a French one, from `COUCOU_SUDDEN_WAV`, 16 kHz):
    /// Parakeet used to write half of it in English.
    /// `cargo test -p coucou --lib a_sudden_start -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn a_sudden_start_keeps_its_language() {
        let path = std::env::var("COUCOU_SUDDEN_WAV").expect("COUCOU_SUDDEN_WAV");
        let samples = super::audio::read_wav(std::path::Path::new(&path)).unwrap();
        let t = super::transcribe(&samples).expect("models");
        println!("{}", t.text);
        let english = ["that", "is", "for", "it", "when", "the"];
        let words: Vec<String> = t
            .text
            .split(|c: char| !c.is_alphabetic())
            .map(str::to_lowercase)
            .collect();
        assert!(
            !words.iter().any(|w| english.contains(&w.as_str())),
            "{}",
            t.text
        );
        assert!(t.words.first().is_some_and(|w| w.start >= 0.0));
    }

    #[test]
    #[ignore]
    fn transcribes_a_recording() {
        let path = std::env::var("COUCOU_TEST_WAV").expect("COUCOU_TEST_WAV");
        let bytes = std::fs::read(&path).unwrap();
        let rate = u32::from_le_bytes([bytes[24], bytes[25], bytes[26], bytes[27]]);
        let pcm: Vec<f32> = bytes[44..]
            .as_chunks::<2>()
            .0
            .iter()
            .map(|&b| i16::from_le_bytes(b) as f32 / 32768.0)
            .collect();
        let mut r = super::audio::Resampler::new(rate);
        let mut samples = Vec::new();
        r.process(&pcm, &mut samples);
        let t = super::transcribe(&samples).expect("models");
        println!(
            "{}\n{:?}",
            t.text,
            t.words
                .iter()
                .map(|w| (&w.text, (w.start * 100.0).round() / 100.0))
                .collect::<Vec<_>>()
        );
        assert!(!t.text.is_empty());
        let turns = super::diarize(&samples);
        println!("{turns:?}");
    }
}
