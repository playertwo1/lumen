// Structured local dictation attempt telemetry (%LOCALAPPDATA%\Coucou\Flow\dictation-telemetry.jsonl
// on Windows, ~/.local/share/coucou/Flow/dictation-telemetry.jsonl on Linux).
//
// Strict privacy by type design: AttemptEvent holds only opaque IDs, timestamps, app version,
// engine profile, boolean flags, allowlisted target buckets, stage codes, and integer milliseconds.
// Audio, dictated text, window titles, and clipboard contents are never accepted, stored, or exported.

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::Instant;

use serde::{Deserialize, Serialize};

use crate::speech::DictationProfile;

use super::paste;
use super::store;
use super::text;

pub const FILE_NAME: &str = "dictation-telemetry.jsonl";
/// Default rotation threshold: 2 MiB per active file.
pub const DEFAULT_MAX_BYTES: u64 = 2 * 1024 * 1024;
/// Number of rotated archive files kept alongside the active file.
pub const DEFAULT_MAX_ARCHIVES: usize = 3;

fn write_lock() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

/// Allowlisted target application bucket. Window titles and arbitrary process names are never stored.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TargetBucket {
    Chatgpt,
    Word,
    Vscode,
    Other,
    None,
}

impl TargetBucket {
    pub fn from_app_id(app_id: Option<&str>) -> Self {
        let Some(raw) = app_id.map(str::trim).filter(|s| !s.is_empty()) else {
            return Self::None;
        };
        let lower = raw.to_ascii_lowercase();
        let stem = lower.strip_suffix(".exe").unwrap_or(&lower);
        match stem {
            "chatgpt" => Self::Chatgpt,
            "winword" | "word" => Self::Word,
            "code" | "code-insiders" | "vscodium" => Self::Vscode,
            _ => Self::Other,
        }
    }
}

/// Dictation speech engine profile active for the attempt.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EngineProfile {
    AraraPtBr,
    #[serde(other)]
    Whisper,
}

impl From<DictationProfile> for EngineProfile {
    fn from(profile: DictationProfile) -> Self {
        match profile {
            DictationProfile::Whisper => Self::Whisper,
            DictationProfile::AraraPtBr => Self::AraraPtBr,
        }
    }
}

/// High-level stage outcome for one dictation attempt.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OutcomeStage {
    /// Paste keystroke was emitted by Lumen to the recorded target (does not prove editor insertion).
    InsertedSent,
    FocusFailed,
    TranscriptionFailed,
    PasteFailed,
    Cancelled,
}

/// Fine-grained failure or cancellation reason code.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FailureReason {
    TooShort,
    Silent,
    ModelNotLoaded,
    MicOpenFailed,
    CaptureFailed,
    EmptyTranscript,
    WindowChanged,
    MissingTarget,
    ModifierHeld,
    ElevatedTarget,
    MenuActive,
    KeystrokeFailed,
    ClipboardFailed,
    UserCancelled,
}

/// Millisecond stage durations measured relative to key release.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct StageTimings {
    pub audio_duration_ms: u64,
    pub capture_stop_ms: u64,
    pub transcription_ms: u64,
    pub cleanup_ms: u64,
    pub paste_delivery_ms: u64,
    pub total_post_release_ms: u64,
}

impl StageTimings {
    pub fn elapsed_ms(since: Instant) -> u64 {
        since.elapsed().as_millis().min(u64::MAX as u128) as u64
    }
}

/// Closed set of reasons why live preview did not emit or was disabled during an attempt.
/// Strictly enum-backed: never stores dictated text, audio, titles, or file paths.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PreviewSuppressedReason {
    PrefOff,
    EdgeHidden,
    NonWindows,
    BelowMinPcm,
    SkippedLoading,
    SkippedPendingFinal,
    SkippedSilence,
    SkippedBoostFloor,
    DisabledUnavailable,
    DisabledSlowStreak,
    Cancelled,
}

impl PreviewSuppressedReason {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::PrefOff => "pref_off",
            Self::EdgeHidden => "edge_hidden",
            Self::NonWindows => "non_windows",
            Self::BelowMinPcm => "below_min_pcm",
            Self::SkippedLoading => "skipped_loading",
            Self::SkippedPendingFinal => "skipped_pending_final",
            Self::SkippedSilence => "skipped_silence",
            Self::SkippedBoostFloor => "skipped_boost_floor",
            Self::DisabledUnavailable => "disabled_unavailable",
            Self::DisabledSlowStreak => "disabled_slow_streak",
            Self::Cancelled => "cancelled",
        }
    }
}

/// Numeric-only live preview telemetry captured in memory during one dictation attempt.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct PreviewMetrics {
    pub first_emit_ms: Option<u64>,
    pub pause_confirm_ms: Option<u64>,
    pub slices_ok: Option<u64>,
    pub slices_slow: Option<u64>,
    pub suppressed_reason: Option<PreviewSuppressedReason>,
}

/// One typed, privacy-safe dictation attempt record written as a single JSONL line.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AttemptEvent {
    pub id: String,
    pub timestamp_ms: u64,
    pub app_version: String,
    pub engine_profile: EngineProfile,
    pub model_warm: bool,
    pub target_bucket: TargetBucket,
    pub outcome: OutcomeStage,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<FailureReason>,
    pub audio_duration_ms: u64,
    pub capture_stop_ms: u64,
    pub transcription_ms: u64,
    pub cleanup_ms: u64,
    pub paste_delivery_ms: u64,
    pub total_post_release_ms: u64,
    pub cleanup_used: bool,
    pub boost_used: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview_first_emit_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview_pause_confirm_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview_slices_ok: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview_slices_slow: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview_suppressed_reason: Option<String>,
}

impl AttemptEvent {
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        profile: DictationProfile,
        model_warm: bool,
        target_app_id: Option<&str>,
        outcome: OutcomeStage,
        reason: Option<FailureReason>,
        timings: StageTimings,
        cleanup_used: bool,
        boost_used: bool,
    ) -> Self {
        Self {
            id: text::new_id(),
            timestamp_ms: store::now_ms(),
            app_version: env!("CARGO_PKG_VERSION").to_string(),
            engine_profile: EngineProfile::from(profile),
            model_warm,
            target_bucket: TargetBucket::from_app_id(target_app_id),
            outcome,
            reason,
            audio_duration_ms: timings.audio_duration_ms,
            capture_stop_ms: timings.capture_stop_ms,
            transcription_ms: timings.transcription_ms,
            cleanup_ms: timings.cleanup_ms,
            paste_delivery_ms: timings.paste_delivery_ms,
            total_post_release_ms: timings.total_post_release_ms,
            cleanup_used,
            boost_used,
            preview_first_emit_ms: None,
            preview_pause_confirm_ms: None,
            preview_slices_ok: None,
            preview_slices_slow: None,
            preview_suppressed_reason: None,
        }
    }

    pub fn with_preview_metrics(mut self, metrics: PreviewMetrics) -> Self {
        self.preview_first_emit_ms = metrics.first_emit_ms;
        self.preview_pause_confirm_ms = metrics.pause_confirm_ms;
        self.preview_slices_ok = metrics.slices_ok;
        self.preview_slices_slow = metrics.slices_slow;
        self.preview_suppressed_reason = metrics
            .suppressed_reason
            .map(|reason| reason.as_str().to_string());
        self
    }
}

/// Classifies an early audio drop before transcription starts.
pub fn classify_early_drop(
    sample_count: usize,
    peak: f32,
) -> Option<(OutcomeStage, FailureReason)> {
    if sample_count < super::MIN_FINISH_SAMPLES || peak < super::MIN_FINISH_PEAK {
        if peak < super::MIN_FINISH_PEAK {
            Some((OutcomeStage::TranscriptionFailed, FailureReason::Silent))
        } else {
            Some((OutcomeStage::TranscriptionFailed, FailureReason::TooShort))
        }
    } else {
        None
    }
}

/// Classifies paste delivery outcome, separating focus, paste, cancellation, and sent states.
pub fn classify_delivery(
    delivery: paste::Delivery,
    has_target: bool,
) -> (OutcomeStage, Option<FailureReason>) {
    match delivery {
        paste::Delivery::Sent => {
            if has_target {
                (OutcomeStage::InsertedSent, None)
            } else {
                (
                    OutcomeStage::FocusFailed,
                    Some(FailureReason::MissingTarget),
                )
            }
        }
        paste::Delivery::WindowChanged => (
            OutcomeStage::FocusFailed,
            Some(if has_target {
                FailureReason::WindowChanged
            } else {
                FailureReason::MissingTarget
            }),
        ),
        paste::Delivery::ModifierHeld => {
            (OutcomeStage::PasteFailed, Some(FailureReason::ModifierHeld))
        }
        paste::Delivery::ElevatedTarget => (
            OutcomeStage::PasteFailed,
            Some(FailureReason::ElevatedTarget),
        ),
        paste::Delivery::MenuActive => (OutcomeStage::PasteFailed, Some(FailureReason::MenuActive)),
        paste::Delivery::KeystrokeFailed => (
            OutcomeStage::PasteFailed,
            Some(FailureReason::KeystrokeFailed),
        ),
        paste::Delivery::ClipboardFailed => (
            OutcomeStage::PasteFailed,
            Some(FailureReason::ClipboardFailed),
        ),
        paste::Delivery::Cancelled => (OutcomeStage::Cancelled, Some(FailureReason::UserCancelled)),
    }
}

pub fn active_path(folder: &Path) -> PathBuf {
    folder.join(FILE_NAME)
}

fn archive_path(folder: &Path, index: usize) -> PathBuf {
    folder.join(format!("dictation-telemetry.{index}.jsonl"))
}

/// Appends one JSONL attempt event, rotating the active file by size so history is preserved.
pub fn record(folder: &Path, event: &AttemptEvent) -> std::io::Result<()> {
    record_with_limits(folder, event, DEFAULT_MAX_BYTES, DEFAULT_MAX_ARCHIVES)
}

pub(crate) fn record_with_limits(
    folder: &Path,
    event: &AttemptEvent,
    max_bytes: u64,
    max_archives: usize,
) -> std::io::Result<()> {
    let _guard = write_lock()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    crate::platform::ensure_private_dir(folder)?;
    let path = active_path(folder);
    let line = serde_json::to_string(event).map_err(std::io::Error::other)?;
    let line_len = (line.len() + 1) as u64;
    let current_len = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
    if current_len > 0 && current_len.saturating_add(line_len) > max_bytes {
        rotate(folder, max_archives)?;
    }
    let mut options = OpenOptions::new();
    options.create(true).append(true);
    let mut file = options.open(&path)?;
    writeln!(file, "{line}")?;
    file.flush()
}

fn rotate(folder: &Path, max_archives: usize) -> std::io::Result<()> {
    if max_archives == 0 {
        return Ok(());
    }
    let oldest = archive_path(folder, max_archives);
    if oldest.exists() {
        fs::remove_file(&oldest)?;
    }
    for idx in (1..max_archives).rev() {
        let src = archive_path(folder, idx);
        let dst = archive_path(folder, idx + 1);
        if src.exists() {
            fs::rename(&src, &dst)?;
        }
    }
    let active = active_path(folder);
    if active.exists() {
        fs::rename(&active, archive_path(folder, 1))?;
    }
    Ok(())
}

/// Removes active and rotated telemetry files (called by `flow_clear(true)`).
pub fn clear(folder: &Path) -> std::io::Result<()> {
    clear_with_archives(folder, DEFAULT_MAX_ARCHIVES)
}

fn clear_with_archives(folder: &Path, max_archives: usize) -> std::io::Result<()> {
    let _guard = write_lock()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let mut paths = Vec::with_capacity(max_archives + 1);
    paths.push(active_path(folder));
    for idx in 1..=max_archives {
        paths.push(archive_path(folder, idx));
    }
    for path in paths {
        match fs::remove_file(&path) {
            Ok(()) => {}
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
            Err(err) => return Err(err),
        }
    }
    Ok(())
}

/// Reads all stored attempt events from oldest rotated archive to active file.
pub fn read_events(folder: &Path) -> Vec<AttemptEvent> {
    read_events_with_archives(folder, DEFAULT_MAX_ARCHIVES)
}

pub(crate) fn read_events_with_archives(folder: &Path, max_archives: usize) -> Vec<AttemptEvent> {
    let _guard = write_lock()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let mut out = Vec::new();
    for idx in (1..=max_archives).rev() {
        append_parsed_events(&archive_path(folder, idx), &mut out);
    }
    append_parsed_events(&active_path(folder), &mut out);
    out
}

fn append_parsed_events(path: &Path, out: &mut Vec<AttemptEvent>) {
    let Ok(content) = fs::read_to_string(path) else {
        return;
    };
    for line in content.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Ok(event) = serde_json::from_str::<AttemptEvent>(trimmed) {
            out.push(event);
        }
    }
}

/// Aggregated numeric-only summary returned by `flow_dictation_diagnostic`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticSummary {
    pub app_version: String,
    pub total_attempts: u64,
    pub inserted_sent: u64,
    pub focus_failed: u64,
    pub transcription_failed: u64,
    pub paste_failed: u64,
    pub cancelled: u64,
    pub insertion_rate_pct: f64,
    pub total_post_release_p50_ms: Option<u64>,
    pub total_post_release_p95_ms: Option<u64>,
    pub warm_p50_ms: Option<u64>,
    pub warm_p95_ms: Option<u64>,
    pub cold_p50_ms: Option<u64>,
    pub cold_p95_ms: Option<u64>,
    pub capture_stop_p50_ms: Option<u64>,
    pub transcription_p50_ms: Option<u64>,
    pub cleanup_p50_ms: Option<u64>,
    pub paste_delivery_p50_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview_first_emit_p50_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview_first_emit_p95_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview_pause_confirm_p50_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview_pause_confirm_p95_ms: Option<u64>,
    #[serde(default)]
    pub preview_slices_ok_total: u64,
    #[serde(default)]
    pub preview_slices_slow_total: u64,
    #[serde(default)]
    pub preview_suppressed_count: u64,
}

pub fn percentile(values: &[u64], p: f64) -> Option<u64> {
    if values.is_empty() {
        return None;
    }
    let mut sorted = values.to_vec();
    sorted.sort_unstable();
    let rank = ((p / 100.0) * sorted.len() as f64).ceil() as usize;
    let idx = rank.saturating_sub(1).min(sorted.len() - 1);
    Some(sorted[idx])
}

pub fn summarize(events: &[AttemptEvent]) -> DiagnosticSummary {
    let mut inserted_sent = 0u64;
    let mut focus_failed = 0u64;
    let mut transcription_failed = 0u64;
    let mut paste_failed = 0u64;
    let mut cancelled = 0u64;

    let mut all_post_release = Vec::new();
    let mut warm_post_release = Vec::new();
    let mut cold_post_release = Vec::new();
    let mut capture_stop = Vec::new();
    let mut transcription = Vec::new();
    let mut cleanup = Vec::new();
    let mut paste_delivery = Vec::new();
    let mut preview_first_emit = Vec::new();
    let mut preview_pause_confirm = Vec::new();
    let mut preview_slices_ok_total = 0u64;
    let mut preview_slices_slow_total = 0u64;
    let mut preview_suppressed_count = 0u64;

    for ev in events {
        match ev.outcome {
            OutcomeStage::InsertedSent => inserted_sent += 1,
            OutcomeStage::FocusFailed => focus_failed += 1,
            OutcomeStage::TranscriptionFailed => transcription_failed += 1,
            OutcomeStage::PasteFailed => paste_failed += 1,
            OutcomeStage::Cancelled => cancelled += 1,
        }
        if ev.outcome == OutcomeStage::InsertedSent {
            all_post_release.push(ev.total_post_release_ms);
            if ev.model_warm {
                warm_post_release.push(ev.total_post_release_ms);
            } else {
                cold_post_release.push(ev.total_post_release_ms);
            }
            capture_stop.push(ev.capture_stop_ms);
            if ev.transcription_ms > 0 {
                transcription.push(ev.transcription_ms);
            }
            if ev.cleanup_used {
                cleanup.push(ev.cleanup_ms);
            }
            if ev.paste_delivery_ms > 0 {
                paste_delivery.push(ev.paste_delivery_ms);
            }
        }
        if let Some(ms) = ev.preview_first_emit_ms {
            preview_first_emit.push(ms);
        }
        if let Some(ms) = ev.preview_pause_confirm_ms {
            preview_pause_confirm.push(ms);
        }
        preview_slices_ok_total =
            preview_slices_ok_total.saturating_add(ev.preview_slices_ok.unwrap_or(0));
        preview_slices_slow_total =
            preview_slices_slow_total.saturating_add(ev.preview_slices_slow.unwrap_or(0));
        if ev.preview_suppressed_reason.is_some() {
            preview_suppressed_count = preview_suppressed_count.saturating_add(1);
        }
    }

    let total_attempts = events.len() as u64;
    let non_cancelled = total_attempts.saturating_sub(cancelled);
    let insertion_rate_pct = if non_cancelled == 0 {
        0.0
    } else {
        ((inserted_sent as f64 / non_cancelled as f64) * 1000.0).round() / 10.0
    };

    DiagnosticSummary {
        app_version: env!("CARGO_PKG_VERSION").to_string(),
        total_attempts,
        inserted_sent,
        focus_failed,
        transcription_failed,
        paste_failed,
        cancelled,
        insertion_rate_pct,
        total_post_release_p50_ms: percentile(&all_post_release, 50.0),
        total_post_release_p95_ms: percentile(&all_post_release, 95.0),
        warm_p50_ms: percentile(&warm_post_release, 50.0),
        warm_p95_ms: percentile(&warm_post_release, 95.0),
        cold_p50_ms: percentile(&cold_post_release, 50.0),
        cold_p95_ms: percentile(&cold_post_release, 95.0),
        capture_stop_p50_ms: percentile(&capture_stop, 50.0),
        transcription_p50_ms: percentile(&transcription, 50.0),
        cleanup_p50_ms: percentile(&cleanup, 50.0),
        paste_delivery_p50_ms: percentile(&paste_delivery, 50.0),
        preview_first_emit_p50_ms: percentile(&preview_first_emit, 50.0),
        preview_first_emit_p95_ms: percentile(&preview_first_emit, 95.0),
        preview_pause_confirm_p50_ms: percentile(&preview_pause_confirm, 50.0),
        preview_pause_confirm_p95_ms: percentile(&preview_pause_confirm, 95.0),
        preview_slices_ok_total,
        preview_slices_slow_total,
        preview_suppressed_count,
    }
}

fn fmt_opt_ms(v: Option<u64>) -> String {
    v.map(|ms| ms.to_string()).unwrap_or_else(|| "-".into())
}

/// Formats a numeric-only, privacy-safe summary suitable for clipboard sharing.
pub fn format_diagnostic_text(summary: &DiagnosticSummary) -> String {
    format!(
        "Lumen {} · Ditado (telemetria local)\n\
Tentativas: {} | Enviadas: {} ({:.1}%) | Canceladas: {}\n\
Falhas: foco={}, transcricao={}, colagem={}\n\
Latencia pos-soltar (ms): p50={}, p95={} | aquecido p50={}/p95={} | frio p50={}/p95={}\n\
Etapas p50 (ms): captura={}, transcricao={}, limpeza={}, colagem={}\n\
Previa (ms): 1o_texto p50={}/p95={} | pausa_confirm p50={}/p95={} | fatias ok={}, lentas={} | suprimida={}",
        summary.app_version,
        summary.total_attempts,
        summary.inserted_sent,
        summary.insertion_rate_pct,
        summary.cancelled,
        summary.focus_failed,
        summary.transcription_failed,
        summary.paste_failed,
        fmt_opt_ms(summary.total_post_release_p50_ms),
        fmt_opt_ms(summary.total_post_release_p95_ms),
        fmt_opt_ms(summary.warm_p50_ms),
        fmt_opt_ms(summary.warm_p95_ms),
        fmt_opt_ms(summary.cold_p50_ms),
        fmt_opt_ms(summary.cold_p95_ms),
        fmt_opt_ms(summary.capture_stop_p50_ms),
        fmt_opt_ms(summary.transcription_p50_ms),
        fmt_opt_ms(summary.cleanup_p50_ms),
        fmt_opt_ms(summary.paste_delivery_p50_ms),
        fmt_opt_ms(summary.preview_first_emit_p50_ms),
        fmt_opt_ms(summary.preview_first_emit_p95_ms),
        fmt_opt_ms(summary.preview_pause_confirm_p50_ms),
        fmt_opt_ms(summary.preview_pause_confirm_p95_ms),
        summary.preview_slices_ok_total,
        summary.preview_slices_slow_total,
        summary.preview_suppressed_count,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "lumen-telemetry-{label}-{}-{}",
            std::process::id(),
            text::new_id()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn target_bucket_maps_only_allowlisted_apps() {
        assert_eq!(
            TargetBucket::from_app_id(Some("ChatGPT")),
            TargetBucket::Chatgpt
        );
        assert_eq!(
            TargetBucket::from_app_id(Some("WINWORD.EXE")),
            TargetBucket::Word
        );
        assert_eq!(
            TargetBucket::from_app_id(Some("code")),
            TargetBucket::Vscode
        );
        assert_eq!(
            TargetBucket::from_app_id(Some("code-insiders.exe")),
            TargetBucket::Vscode
        );
        assert_eq!(
            TargetBucket::from_app_id(Some("notepad")),
            TargetBucket::Other
        );
        assert_eq!(TargetBucket::from_app_id(None), TargetBucket::None);
        assert_eq!(TargetBucket::from_app_id(Some("  ")), TargetBucket::None);
    }

    #[test]
    fn early_drop_classifies_silent_and_too_short() {
        assert_eq!(
            classify_early_drop(16_000, 0.001),
            Some((OutcomeStage::TranscriptionFailed, FailureReason::Silent))
        );
        assert_eq!(
            classify_early_drop(1_000, 0.25),
            Some((OutcomeStage::TranscriptionFailed, FailureReason::TooShort))
        );
        assert_eq!(classify_early_drop(8_000, 0.25), None);
    }

    #[test]
    fn delivery_classification_separates_focus_paste_and_cancelled() {
        assert_eq!(
            classify_delivery(paste::Delivery::Sent, true),
            (OutcomeStage::InsertedSent, None)
        );
        assert_eq!(
            classify_delivery(paste::Delivery::Sent, false),
            (
                OutcomeStage::FocusFailed,
                Some(FailureReason::MissingTarget)
            )
        );
        assert_eq!(
            classify_delivery(paste::Delivery::WindowChanged, true),
            (
                OutcomeStage::FocusFailed,
                Some(FailureReason::WindowChanged)
            )
        );
        assert_eq!(
            classify_delivery(paste::Delivery::WindowChanged, false),
            (
                OutcomeStage::FocusFailed,
                Some(FailureReason::MissingTarget)
            )
        );
        assert_eq!(
            classify_delivery(paste::Delivery::ModifierHeld, true),
            (OutcomeStage::PasteFailed, Some(FailureReason::ModifierHeld))
        );
        assert_eq!(
            classify_delivery(paste::Delivery::MenuActive, true),
            (OutcomeStage::PasteFailed, Some(FailureReason::MenuActive))
        );
        assert_eq!(
            classify_delivery(paste::Delivery::KeystrokeFailed, true),
            (
                OutcomeStage::PasteFailed,
                Some(FailureReason::KeystrokeFailed)
            )
        );
        assert_eq!(
            classify_delivery(paste::Delivery::ClipboardFailed, true),
            (
                OutcomeStage::PasteFailed,
                Some(FailureReason::ClipboardFailed)
            )
        );
        assert_eq!(
            classify_delivery(paste::Delivery::Cancelled, true),
            (OutcomeStage::Cancelled, Some(FailureReason::UserCancelled))
        );
    }

    #[test]
    fn rotation_preserves_older_events_without_silent_deletion() {
        let dir = temp_dir("rotation");
        for i in 0..8 {
            let ev = AttemptEvent::new(
                DictationProfile::Whisper,
                i > 0,
                Some("code"),
                OutcomeStage::InsertedSent,
                None,
                StageTimings {
                    audio_duration_ms: 1200,
                    capture_stop_ms: 15,
                    transcription_ms: 300 + i * 10,
                    cleanup_ms: 0,
                    paste_delivery_ms: 45,
                    total_post_release_ms: 360 + i * 10,
                },
                false,
                false,
            );
            // Tiny max size forces multiple rotations.
            record_with_limits(&dir, &ev, 450, 3).unwrap();
        }
        assert!(active_path(&dir).exists());
        assert!(archive_path(&dir, 1).exists());
        let events = read_events_with_archives(&dir, 3);
        assert!(
            events.len() >= 4,
            "rotated archives keep prior events instead of deleting them: got {}",
            events.len()
        );
        clear_with_archives(&dir, 3).unwrap();
        assert!(!active_path(&dir).exists());
        assert!(!archive_path(&dir, 1).exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn privacy_telemetry_and_diagnostic_never_contain_text_clipboard_or_window_titles() {
        let dir = temp_dir("privacy");
        let secret_dictation = "texto ditado confidencial exemplo 98765";
        let secret_clipboard = "conteudo secreto da area de transferencia exemplo";
        let secret_window_title = "Documento Privado - Cliente Ficticio - Word";

        // AttemptEvent only accepts allowlisted/typed metadata; passing an unknown app id maps to "other".
        let ev = AttemptEvent::new(
            DictationProfile::Whisper,
            true,
            Some(secret_window_title),
            OutcomeStage::InsertedSent,
            None,
            StageTimings {
                audio_duration_ms: 1500,
                capture_stop_ms: 20,
                transcription_ms: 280,
                cleanup_ms: 0,
                paste_delivery_ms: 50,
                total_post_release_ms: 350,
            },
            false,
            false,
        );
        record(&dir, &ev).unwrap();
        let raw_jsonl = fs::read_to_string(active_path(&dir)).unwrap();
        let summary = summarize(&read_events(&dir));
        let diagnostic = format_diagnostic_text(&summary);

        for forbidden in [secret_dictation, secret_clipboard, secret_window_title] {
            assert!(
                !raw_jsonl.contains(forbidden),
                "JSONL must never contain {forbidden}"
            );
            assert!(
                !diagnostic.contains(forbidden),
                "Diagnostic must never contain {forbidden}"
            );
        }
        assert!(raw_jsonl.contains("\"target_bucket\":\"other\""));
        assert!(diagnostic.contains("Tentativas: 1 | Enviadas: 1 (100.0%)"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn summary_computes_stage_splits_and_warm_cold_percentiles() {
        let events = vec![
            AttemptEvent::new(
                DictationProfile::Whisper,
                false,
                Some("winword"),
                OutcomeStage::InsertedSent,
                None,
                StageTimings {
                    audio_duration_ms: 2000,
                    capture_stop_ms: 25,
                    transcription_ms: 1800,
                    cleanup_ms: 0,
                    paste_delivery_ms: 60,
                    total_post_release_ms: 1900,
                },
                false,
                false,
            ),
            AttemptEvent::new(
                DictationProfile::Whisper,
                true,
                Some("code"),
                OutcomeStage::InsertedSent,
                None,
                StageTimings {
                    audio_duration_ms: 1500,
                    capture_stop_ms: 15,
                    transcription_ms: 320,
                    cleanup_ms: 100,
                    paste_delivery_ms: 50,
                    total_post_release_ms: 485,
                },
                true,
                false,
            ),
            AttemptEvent::new(
                DictationProfile::Whisper,
                true,
                Some("chatgpt"),
                OutcomeStage::FocusFailed,
                Some(FailureReason::WindowChanged),
                StageTimings {
                    audio_duration_ms: 1400,
                    capture_stop_ms: 10,
                    transcription_ms: 300,
                    cleanup_ms: 0,
                    paste_delivery_ms: 20,
                    total_post_release_ms: 330,
                },
                false,
                false,
            ),
            AttemptEvent::new(
                DictationProfile::Whisper,
                true,
                Some("code"),
                OutcomeStage::PasteFailed,
                Some(FailureReason::ModifierHeld),
                StageTimings {
                    audio_duration_ms: 1000,
                    capture_stop_ms: 12,
                    transcription_ms: 290,
                    cleanup_ms: 0,
                    paste_delivery_ms: 1010,
                    total_post_release_ms: 1312,
                },
                false,
                false,
            ),
            AttemptEvent::new(
                DictationProfile::Whisper,
                true,
                Some("code"),
                OutcomeStage::TranscriptionFailed,
                Some(FailureReason::Silent),
                StageTimings {
                    audio_duration_ms: 500,
                    capture_stop_ms: 8,
                    transcription_ms: 0,
                    cleanup_ms: 0,
                    paste_delivery_ms: 0,
                    total_post_release_ms: 8,
                },
                false,
                false,
            ),
            AttemptEvent::new(
                DictationProfile::Whisper,
                true,
                Some("code"),
                OutcomeStage::Cancelled,
                Some(FailureReason::UserCancelled),
                StageTimings::default(),
                false,
                false,
            ),
        ];

        let s = summarize(&events);
        assert_eq!(s.total_attempts, 6);
        assert_eq!(s.inserted_sent, 2);
        assert_eq!(s.focus_failed, 1);
        assert_eq!(s.transcription_failed, 1);
        assert_eq!(s.paste_failed, 1);
        assert_eq!(s.cancelled, 1);
        assert_eq!(s.insertion_rate_pct, 40.0);
        assert_eq!(s.cold_p50_ms, Some(1900));
        assert_eq!(s.cold_p95_ms, Some(1900));
        assert_eq!(s.warm_p50_ms, Some(485));
        assert_eq!(s.warm_p95_ms, Some(485));
        assert_eq!(s.total_post_release_p50_ms, Some(485));
        assert_eq!(s.total_post_release_p95_ms, Some(1900));
        assert_eq!(s.capture_stop_p50_ms, Some(15));
        assert_eq!(s.transcription_p50_ms, Some(320));
        assert_eq!(s.cleanup_p50_ms, Some(100));
        assert_eq!(s.paste_delivery_p50_ms, Some(50));
    }

    #[test]
    fn failure_reason_roundtrips_new_variants_and_parses_legacy_jsonl() {
        let legacy_line = r#"{"id":"legacy-1","timestamp_ms":1700000000000,"app_version":"0.6.18","engine_profile":"whisper","model_warm":true,"target_bucket":"vscode","outcome":"focus_failed","reason":"window_changed","audio_duration_ms":1200,"capture_stop_ms":15,"transcription_ms":300,"cleanup_ms":0,"paste_delivery_ms":20,"total_post_release_ms":335,"cleanup_used":false,"boost_used":false}"#;
        let legacy: AttemptEvent = serde_json::from_str(legacy_line).unwrap();
        assert_eq!(legacy.outcome, OutcomeStage::FocusFailed);
        assert_eq!(legacy.reason, Some(FailureReason::WindowChanged));
        assert_eq!(legacy.preview_first_emit_ms, None);
        assert_eq!(legacy.preview_pause_confirm_ms, None);
        assert_eq!(legacy.preview_slices_ok, None);
        assert_eq!(legacy.preview_slices_slow, None);
        assert_eq!(legacy.preview_suppressed_reason, None);

        for reason in [FailureReason::MicOpenFailed, FailureReason::CaptureFailed] {
            let ev = AttemptEvent::new(
                DictationProfile::AraraPtBr,
                false,
                Some("chatgpt"),
                OutcomeStage::TranscriptionFailed,
                Some(reason),
                StageTimings::default(),
                false,
                false,
            );
            let json = serde_json::to_string(&ev).unwrap();
            let parsed: AttemptEvent = serde_json::from_str(&json).unwrap();
            assert_eq!(parsed.reason, Some(reason));
        }
    }

    #[test]
    fn preview_telemetry_roundtrips_and_summarizes_numeric_metrics() {
        let ev1 = AttemptEvent::new(
            DictationProfile::Whisper,
            true,
            Some("code"),
            OutcomeStage::InsertedSent,
            None,
            StageTimings {
                audio_duration_ms: 3500,
                capture_stop_ms: 15,
                transcription_ms: 400,
                cleanup_ms: 0,
                paste_delivery_ms: 40,
                total_post_release_ms: 455,
            },
            false,
            false,
        )
        .with_preview_metrics(PreviewMetrics {
            first_emit_ms: Some(1350),
            pause_confirm_ms: Some(620),
            slices_ok: Some(3),
            slices_slow: Some(0),
            suppressed_reason: None,
        });

        let ev2 = AttemptEvent::new(
            DictationProfile::AraraPtBr,
            false,
            Some("winword"),
            OutcomeStage::InsertedSent,
            None,
            StageTimings {
                audio_duration_ms: 5200,
                capture_stop_ms: 20,
                transcription_ms: 900,
                cleanup_ms: 0,
                paste_delivery_ms: 50,
                total_post_release_ms: 970,
            },
            false,
            true,
        )
        .with_preview_metrics(PreviewMetrics {
            first_emit_ms: Some(2100),
            pause_confirm_ms: Some(1150),
            slices_ok: Some(2),
            slices_slow: Some(2),
            suppressed_reason: Some(PreviewSuppressedReason::DisabledSlowStreak),
        });

        let ev3 = AttemptEvent::new(
            DictationProfile::Whisper,
            true,
            Some("notepad"),
            OutcomeStage::TranscriptionFailed,
            Some(FailureReason::TooShort),
            StageTimings::default(),
            false,
            false,
        )
        .with_preview_metrics(PreviewMetrics {
            first_emit_ms: None,
            pause_confirm_ms: None,
            slices_ok: Some(0),
            slices_slow: Some(0),
            suppressed_reason: Some(PreviewSuppressedReason::BelowMinPcm),
        });

        let json1 = serde_json::to_string(&ev1).unwrap();
        assert!(json1.contains("\"preview_first_emit_ms\":1350"));
        assert!(json1.contains("\"preview_pause_confirm_ms\":620"));
        assert!(json1.contains("\"preview_slices_ok\":3"));
        assert!(json1.contains("\"preview_slices_slow\":0"));
        assert!(!json1.contains("preview_suppressed_reason"));

        let parsed2: AttemptEvent =
            serde_json::from_str(&serde_json::to_string(&ev2).unwrap()).unwrap();
        assert_eq!(parsed2, ev2);
        assert_eq!(
            parsed2.preview_suppressed_reason.as_deref(),
            Some("disabled_slow_streak")
        );

        let summary = summarize(&[ev1, ev2, ev3]);
        assert_eq!(summary.preview_first_emit_p50_ms, Some(1350));
        assert_eq!(summary.preview_first_emit_p95_ms, Some(2100));
        assert_eq!(summary.preview_pause_confirm_p50_ms, Some(620));
        assert_eq!(summary.preview_pause_confirm_p95_ms, Some(1150));
        assert_eq!(summary.preview_slices_ok_total, 5);
        assert_eq!(summary.preview_slices_slow_total, 2);
        assert_eq!(summary.preview_suppressed_count, 2);

        let diag = format_diagnostic_text(&summary);
        assert!(diag.contains(
            "Previa (ms): 1o_texto p50=1350/p95=2100 | pausa_confirm p50=620/p95=1150 | fatias ok=5, lentas=2 | suprimida=2"
        ));
    }

    #[test]
    fn unknown_legacy_engine_profile_deserializes_as_whisper() {
        let profile: EngineProfile = serde_json::from_str(r#""legacy_removed_engine""#).unwrap();
        assert_eq!(profile, EngineProfile::Whisper);
        assert_eq!(
            serde_json::to_string(&EngineProfile::Whisper).unwrap(),
            r#""whisper""#
        );
    }
}
