//! A local, best-effort preview. Nothing here touches the final transcript.
use std::sync::{
    atomic::{AtomicBool, AtomicU64, Ordering},
    Arc, Mutex,
};
use std::time::{Duration, Instant};

use tauri::AppHandle;

use super::pill::{self, LivePreview};
use super::telemetry::{PreviewMetrics, PreviewSuppressedReason};
use crate::speech::{self, DictationProfile, SAMPLE_RATE};

const SECOND: usize = SAMPLE_RATE as usize;
const MAX_PCM: usize = 5 * SECOND;
const MIN_PCM: usize = SECOND * 12 / 10;
const TAIL: usize = SECOND * 55 / 100;
const GROWTH: usize = SECOND * 11 / 10;
const OVERLAP: usize = SECOND / 2;
const LEVEL: f32 = 0.008;

static NEXT_SESSION_ID: AtomicU64 = AtomicU64::new(1);

static BUSY: AtomicBool = AtomicBool::new(false);
struct Permit;
impl Permit {
    fn try_acquire() -> Option<Self> {
        BUSY.compare_exchange(false, true, Ordering::AcqRel, Ordering::Relaxed)
            .ok()
            .map(|_| Self)
    }
}
impl Drop for Permit {
    fn drop(&mut self) {
        BUSY.store(false, Ordering::Release);
    }
}

struct Session {
    id: u64,
    seq: u64,
    closed: bool,
    disabled: bool,
    /// The first inference also loads the model: it is exempt from the time limit.
    warmed: bool,
    /// Slow slices in a row (a fast one resets it).
    slow_streak: u8,
    /// The preview was shown at least once (logged once per recording).
    shown: bool,
    cursor: usize,
    requested: usize,
    probe: Option<Instant>,
    stable: String,
    confirmed_offset: usize,
    /// True right after a MAX_PCM boundary rolled back by OVERLAP without a real pause.
    after_overlap: bool,
    /// Ganho de «Melhorar gravações baixas», fixado na primeira fatia com voz e reaproveitado nas seguintes.
    gain: Option<f32>,
    started_at: Instant,
    first_emit_ms: Option<u64>,
    pause_confirm_ms: Option<u64>,
    slices_ok: u64,
    slices_slow: u64,
    last_skip_reason: Option<PreviewSuppressedReason>,
    disabled_reason: Option<PreviewSuppressedReason>,
}

impl Default for Session {
    fn default() -> Self {
        Self::new_with_id(1)
    }
}

impl Session {
    fn new_with_id(id: u64) -> Self {
        Self {
            id,
            seq: 0,
            closed: false,
            disabled: false,
            warmed: false,
            slow_streak: 0,
            shown: false,
            cursor: 0,
            requested: 0,
            probe: None,
            stable: String::new(),
            confirmed_offset: 0,
            after_overlap: false,
            gain: None,
            started_at: Instant::now(),
            first_emit_ms: None,
            pause_confirm_ms: None,
            slices_ok: 0,
            slices_slow: 0,
            last_skip_reason: None,
            disabled_reason: None,
        }
    }
}

/// The preview listens with the profile picked when the recording began.
pub struct Preview {
    session: Arc<Mutex<Session>>,
    closed_flag: Arc<AtomicBool>,
    profile: DictationProfile,
    boost: bool,
}

impl Preview {
    pub fn new(profile: DictationProfile, boost: bool) -> Self {
        let id = NEXT_SESSION_ID.fetch_add(1, Ordering::Relaxed);
        let closed_flag = Arc::new(AtomicBool::new(false));
        Self {
            session: Arc::new(Mutex::new(Session::new_with_id(id))),
            closed_flag,
            profile,
            boost,
        }
    }

    pub fn telemetry_metrics(&self, samples_len: usize) -> PreviewMetrics {
        let session = self.session.lock().unwrap_or_else(|e| e.into_inner());
        let suppressed_reason = if session.disabled_reason.is_some() {
            session.disabled_reason
        } else if session.first_emit_ms.is_none() {
            if samples_len < MIN_PCM {
                Some(PreviewSuppressedReason::BelowMinPcm)
            } else {
                session.last_skip_reason
            }
        } else {
            None
        };
        PreviewMetrics {
            first_emit_ms: session.first_emit_ms,
            pause_confirm_ms: session.pause_confirm_ms,
            slices_ok: Some(session.slices_ok),
            slices_slow: Some(session.slices_slow),
            suppressed_reason,
        }
    }
}

impl Drop for Preview {
    fn drop(&mut self) {
        self.closed_flag.store(true, Ordering::Release);
        let mut session = self.session.lock().unwrap_or_else(|e| e.into_inner());
        session.closed = true;
        session.stable.clear();
    }
}

/// A slice slower than this counts as slow.
const SLOW: Duration = Duration::from_millis(4000);
/// Slow slices in a row that turn the preview off.
const SLOW_LIMIT: u8 = 2;

/// Whether the preview turns off after a slice. A failed slice turns it off at
/// once; the first slice (it loads the model) is exempt from the time limit;
/// otherwise only `SLOW_LIMIT` slow slices in a row do (a fast one resets).
fn should_disable(first: bool, elapsed: Duration, ok: bool, slow_streak: &mut u8) -> bool {
    if !ok {
        return true;
    }
    if first {
        return false;
    }
    if elapsed > SLOW {
        *slow_streak = slow_streak.saturating_add(1);
    } else {
        *slow_streak = 0;
    }
    *slow_streak >= SLOW_LIMIT
}

#[derive(Debug, PartialEq, Eq)]
enum Slice {
    Wait,
    Skip(usize),
    Text {
        end: usize,
        boundary: bool,
        overlap: bool,
    },
}

fn has_rms_frame(samples: &[f32], min_rms: f32) -> bool {
    let frame = SECOND / 50;
    let threshold = min_rms * min_rms;
    samples
        .chunks_exact(frame)
        .any(|chunk| chunk.iter().map(|x| x * x).sum::<f32>() / chunk.len() as f32 >= threshold)
}

fn prepare_preview_pcm(slice: &[f32], boost: bool, gain: &mut Option<f32>) -> Option<Vec<f32>> {
    if !boost {
        return Some(slice.to_vec());
    }
    if gain.is_none() {
        *gain = speech::audio::quiet_voice_gain(slice);
    }
    if let Some(g) = *gain {
        Some(speech::audio::apply_gain(slice, g))
    } else if has_rms_frame(slice, LEVEL) {
        Some(slice.to_vec())
    } else {
        None
    }
}

fn select(samples: &[f32], cursor: usize, requested: usize, min_rms: f32) -> Slice {
    let end = samples.len().min(cursor.saturating_add(MAX_PCM));
    if end.saturating_sub(cursor) < MIN_PCM {
        return Slice::Wait;
    }
    let part = &samples[cursor..end];
    let ready = part.len() == MAX_PCM;
    // Short RMS frames avoid treating a single click as continued speech.
    let frame = SECOND / 50;
    let threshold = min_rms * min_rms;
    let speech_end = part
        .chunks_exact(frame)
        .rposition(|chunk| {
            chunk.iter().map(|x| x * x).sum::<f32>() / chunk.len() as f32 >= threshold
        })
        .map(|i| (i + 1) * frame);
    let Some(last_voice) = speech_end else {
        return Slice::Skip(end);
    };
    let has_pause = part.len() - last_voice >= TAIL;
    let boundary = ready || has_pause;
    if !boundary && end.saturating_sub(requested.max(cursor)) < GROWTH {
        return Slice::Wait;
    }
    let overlap = boundary && !has_pause;
    Slice::Text {
        end,
        boundary,
        overlap,
    }
}

fn normalize_word(word: &str) -> String {
    word.trim_matches(|c: char| !c.is_alphanumeric())
        .to_lowercase()
}

fn word_spans(text: &str) -> Vec<(String, usize)> {
    let mut out = Vec::new();
    let mut start: Option<usize> = None;
    for (idx, ch) in text.char_indices() {
        if ch.is_whitespace() {
            if let Some(s) = start.take() {
                let norm = normalize_word(&text[s..idx]);
                if !norm.is_empty() {
                    out.push((norm, s));
                }
            }
        } else if start.is_none() {
            start = Some(idx);
        }
    }
    if let Some(s) = start {
        let norm = normalize_word(&text[s..]);
        if !norm.is_empty() {
            out.push((norm, s));
        }
    }
    out
}

fn dedup_overlap(stable: &str, incoming: &str) -> String {
    let incoming_trimmed = incoming.trim();
    if stable.is_empty() || incoming_trimmed.is_empty() {
        return incoming_trimmed.to_string();
    }
    let stable_words = word_spans(stable);
    let incoming_words = word_spans(incoming_trimmed);
    if stable_words.is_empty() || incoming_words.is_empty() {
        return incoming_trimmed.to_string();
    }
    let max_k = stable_words.len().min(incoming_words.len()).min(12);
    for k in (1..=max_k).rev() {
        let stable_tail = &stable_words[stable_words.len() - k..];
        let incoming_head = &incoming_words[..k];
        if stable_tail
            .iter()
            .zip(incoming_head.iter())
            .all(|(a, b)| a.0 == b.0)
        {
            if k == incoming_words.len() {
                return String::new();
            }
            let cut = incoming_words[k].1;
            return incoming_trimmed[cut..].trim_start().to_string();
        }
    }
    incoming_trimmed.to_string()
}

fn tail(text: &str, max: usize) -> String {
    let mut chars = text.char_indices().rev().skip(max);
    let Some((i, _)) = chars.next() else {
        return text.trim().into();
    };
    text[i..]
        .chars()
        .skip(1)
        .collect::<String>()
        .trim_start()
        .into()
}

/// Raw PCM window copied under `l.take` so slice selection and boost math run off-lock.
pub struct RawWindow {
    cursor: usize,
    pcm: Vec<f32>,
}

struct ScheduledSlice {
    permit: Permit,
    pcm: Vec<f32>,
    end: usize,
    boundary: bool,
    overlap: bool,
    scheduled_at: Instant,
}

#[derive(Debug, PartialEq, Eq)]
enum SliceAction {
    Ignored,
    Disable {
        session_id: u64,
        seq: u64,
        status: &'static str,
        confirmed: String,
        confirmed_offset: usize,
    },
    Update {
        session_id: u64,
        seq: u64,
        confirmed: String,
        provisional: String,
        confirmed_offset: usize,
        show: bool,
        first_shown: bool,
    },
}

fn handle_boost_discard(session: &mut Session, end: usize, boundary: bool) {
    if session.closed {
        return;
    }
    if !session.shown {
        session.last_skip_reason = Some(PreviewSuppressedReason::SkippedBoostFloor);
    }
    if boundary {
        session.cursor = session.cursor.max(end);
    }
    session.requested = session.cursor;
}

#[allow(clippy::too_many_arguments)]
fn finish_slice(
    session: &mut Session,
    outcome: speech::DecodeOutcome,
    pcm_len: usize,
    elapsed: Duration,
    scheduled_at: Instant,
    end: usize,
    boundary: bool,
    overlap: bool,
) -> SliceAction {
    if session.closed {
        return SliceAction::Ignored;
    }
    let transcript = match outcome {
        speech::DecodeOutcome::Yielded => {
            if !session.shown {
                session.last_skip_reason = Some(PreviewSuppressedReason::SkippedPendingFinal);
            }
            return SliceAction::Ignored;
        }
        speech::DecodeOutcome::Transcript(t) => Some(t),
        speech::DecodeOutcome::Unavailable => None,
    };
    let ok = transcript.is_some();
    let first = !std::mem::replace(&mut session.warmed, true);
    if ok {
        session.slices_ok = session.slices_ok.saturating_add(1);
        if elapsed > SLOW {
            session.slices_slow = session.slices_slow.saturating_add(1);
        }
    }
    // Numbers only, never the words.
    crate::log::line(format!(
        "flow: preview slice {} ms of audio took {} ms (first={}, ok={}, boundary={boundary}, overlap={overlap})",
        pcm_len * 1000 / SAMPLE_RATE as usize,
        elapsed.as_millis(),
        first,
        ok
    ));
    if should_disable(first, elapsed, ok, &mut session.slow_streak) {
        crate::log::line("flow: preview turned off for this recording");
        session.disabled = true;
        let (status, reason) = if !ok {
            (
                pill::PREVIEW_STATUS_UNAVAILABLE,
                PreviewSuppressedReason::DisabledUnavailable,
            )
        } else {
            (
                pill::PREVIEW_STATUS_DELAYED,
                PreviewSuppressedReason::DisabledSlowStreak,
            )
        };
        session.disabled_reason = Some(reason);
        session.seq = session.seq.saturating_add(1);
        return SliceAction::Disable {
            session_id: session.id,
            seq: session.seq,
            status,
            confirmed: session.stable.clone(),
            confirmed_offset: session.confirmed_offset,
        };
    }
    let raw_text = tail(&transcript.unwrap().text, 230);
    let mut provisional = if session.after_overlap {
        dedup_overlap(&session.stable, &raw_text)
    } else {
        raw_text
    };
    if boundary {
        if !provisional.is_empty() {
            let added_units = if session.stable.is_empty() {
                provisional.encode_utf16().count()
            } else {
                session.stable.push(' ');
                1 + provisional.encode_utf16().count()
            };
            session.stable.push_str(&provisional);
            session.stable = tail(&session.stable, 360);
            session.confirmed_offset = session.confirmed_offset.saturating_add(added_units);
            let confirm_ms = scheduled_at.elapsed().as_millis().min(u64::MAX as u128) as u64;
            session.pause_confirm_ms = Some(
                session
                    .pause_confirm_ms
                    .map_or(confirm_ms, |prev| prev.max(confirm_ms)),
            );
            provisional.clear();
        }
        session.cursor = if overlap {
            end.saturating_sub(OVERLAP).max(session.cursor)
        } else {
            end
        };
        session.after_overlap = overlap;
    }
    let confirmed = session.stable.clone();
    let show = !confirmed.is_empty() || !provisional.is_empty();
    let first_shown = show && !std::mem::replace(&mut session.shown, true);
    if show && session.first_emit_ms.is_none() {
        let emit_ms = session
            .started_at
            .elapsed()
            .as_millis()
            .min(u64::MAX as u128) as u64;
        session.first_emit_ms = Some(emit_ms);
    }
    session.seq = session.seq.saturating_add(1);
    SliceAction::Update {
        session_id: session.id,
        seq: session.seq,
        confirmed,
        provisional,
        confirmed_offset: session.confirmed_offset,
        show,
        first_shown,
    }
}

fn apply_preview_state(
    s: &mut pill::PillState,
    closed: bool,
    incoming: Option<LivePreview>,
    session_id: u64,
    seq: u64,
) {
    if closed || !matches!(s.phase.as_str(), "listening" | "locked") || s.edge == "hidden" {
        return;
    }
    if let Some(current) = &s.live_preview {
        if current.session_id > session_id
            || (current.session_id == session_id && current.seq >= seq)
        {
            return;
        }
    }
    s.live_preview = incoming;
}

fn apply_preview_boost(session: &Mutex<Session>, boost: bool, pcm: Vec<f32>) -> Option<Vec<f32>> {
    if !boost {
        return Some(pcm);
    }
    let existing_gain = session.lock().unwrap().gain;
    let mut gain = existing_gain;
    let prepared = prepare_preview_pcm(&pcm, true, &mut gain);
    if existing_gain.is_none() {
        if let Some(computed) = gain {
            let mut guard = session.lock().unwrap();
            if guard.gain.is_none() {
                guard.gain = Some(computed);
            }
        }
    }
    prepared
}

impl Preview {
    /// Copies only the bounded raw PCM window while the caller holds `l.take`.
    /// Performs no RMS scanning, gain calculation, or thread spawning under the lock.
    pub fn copy_window(&self, samples: &[f32]) -> Option<RawWindow> {
        if BUSY.load(Ordering::Acquire) {
            return None;
        }
        let final_pending = speech::is_final_pending();
        let loading = speech::is_loading();
        let Ok(mut session) = self.session.try_lock() else {
            return None;
        };
        if session.closed || session.disabled {
            return None;
        }
        if final_pending {
            if !session.shown {
                session.last_skip_reason = Some(PreviewSuppressedReason::SkippedPendingFinal);
            }
            return None;
        }
        if loading {
            if !session.shown {
                session.last_skip_reason = Some(PreviewSuppressedReason::SkippedLoading);
            }
            return None;
        }
        if session
            .probe
            .is_some_and(|last| last.elapsed() < Duration::from_millis(220))
        {
            return None;
        }
        let cursor = session.cursor;
        let end = samples.len().min(cursor.saturating_add(MAX_PCM));
        if end.saturating_sub(cursor) < MIN_PCM {
            if !session.shown {
                session.last_skip_reason = Some(PreviewSuppressedReason::BelowMinPcm);
            }
            return None;
        }
        session.probe = Some(Instant::now());
        Some(RawWindow {
            cursor,
            pcm: samples[cursor..end].to_vec(),
        })
    }

    fn prepare_tick(&self, window: RawWindow) -> Option<ScheduledSlice> {
        if BUSY.load(Ordering::Acquire) || speech::is_final_pending() || speech::is_loading() {
            return None;
        }
        let Ok(mut session) = self.session.try_lock() else {
            return None;
        };
        if session.closed || session.disabled || session.cursor != window.cursor {
            return None;
        }
        let local_requested = session.requested.saturating_sub(window.cursor);
        let min_rms = if self.boost {
            speech::audio::BOOST_FLOOR_RMS
        } else {
            LEVEL
        };
        match select(&window.pcm, 0, local_requested, min_rms) {
            Slice::Wait => None,
            Slice::Skip(local_end) => {
                session.cursor = window.cursor.saturating_add(local_end);
                session.requested = session.cursor;
                session.after_overlap = false;
                if !session.shown {
                    session.last_skip_reason = Some(PreviewSuppressedReason::SkippedSilence);
                }
                None
            }
            Slice::Text {
                end: local_end,
                boundary,
                overlap,
            } => {
                let permit = Permit::try_acquire()?;
                let end = window.cursor.saturating_add(local_end);
                session.requested = end;
                Some(ScheduledSlice {
                    permit,
                    pcm: window.pcm,
                    end,
                    boundary,
                    overlap,
                    scheduled_at: Instant::now(),
                })
            }
        }
    }

    pub fn tick(&self, app: &AppHandle, window: RawWindow) {
        let Some(ScheduledSlice {
            permit,
            pcm,
            end,
            boundary,
            overlap,
            scheduled_at,
        }) = self.prepare_tick(window)
        else {
            return;
        };
        let session = Arc::clone(&self.session);
        let closed_flag = Arc::clone(&self.closed_flag);
        let profile = self.profile;
        let boost = self.boost;
        let app = app.clone();
        let _ = std::thread::Builder::new()
            .name("lumen-dictation-preview".into())
            .spawn(move || {
                let _permit = permit;
                // Check once before and again after inference: cancellation never revives old text.
                if closed_flag.load(Ordering::Acquire)
                    || speech::is_final_pending()
                    || speech::is_loading()
                {
                    return;
                }
                let Some(pcm) = apply_preview_boost(&session, boost, pcm) else {
                    let mut session = session.lock().unwrap();
                    handle_boost_discard(&mut session, end, boundary);
                    return;
                };
                if closed_flag.load(Ordering::Acquire) || speech::is_final_pending() {
                    return;
                }
                let start = Instant::now();
                let outcome = speech::transcribe_profile_preview(profile, &pcm);
                let elapsed = start.elapsed();
                let action = {
                    let mut session = session.lock().unwrap();
                    finish_slice(
                        &mut session,
                        outcome,
                        pcm.len(),
                        elapsed,
                        scheduled_at,
                        end,
                        boundary,
                        overlap,
                    )
                };
                match action {
                    SliceAction::Ignored => {}
                    SliceAction::Disable {
                        session_id,
                        seq,
                        status,
                        confirmed,
                        confirmed_offset,
                    } => {
                        let preserved = LivePreview {
                            confirmed,
                            provisional: String::new(),
                            session_id,
                            seq,
                            status: status.to_string(),
                            confirmed_offset,
                        };
                        pill::update(&app, |s| {
                            apply_preview_state(
                                s,
                                closed_flag.load(Ordering::Acquire),
                                Some(preserved),
                                session_id,
                                seq,
                            );
                        });
                    }
                    SliceAction::Update {
                        session_id,
                        seq,
                        confirmed,
                        provisional,
                        confirmed_offset,
                        show,
                        first_shown,
                    } => {
                        if first_shown {
                            // Numbers only, never the words.
                            crate::log::line(format!(
                                "flow: preview shown ({} chars)",
                                confirmed.chars().count() + provisional.chars().count()
                            ));
                        }
                        let next = show.then_some(LivePreview {
                            confirmed,
                            provisional,
                            session_id,
                            seq,
                            status: pill::PREVIEW_STATUS_ACTIVE.to_string(),
                            confirmed_offset,
                        });
                        pill::update(&app, |s| {
                            apply_preview_state(
                                s,
                                closed_flag.load(Ordering::Acquire),
                                next,
                                session_id,
                                seq,
                            );
                        });
                    }
                }
            });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preview_waits_then_marks_a_pause_as_a_confirmed_boundary() {
        let mut audio = vec![0.1; SECOND];
        assert_eq!(select(&audio, 0, 0, LEVEL), Slice::Wait);
        audio.extend(vec![0.1; SECOND / 2]);
        assert_eq!(
            select(&audio, 0, 0, LEVEL),
            Slice::Text {
                end: audio.len(),
                boundary: false,
                overlap: false,
            }
        );
        assert_eq!(select(&audio, 0, audio.len(), LEVEL), Slice::Wait);
        audio.extend(vec![0.0; TAIL]);
        assert_eq!(
            select(&audio, 0, SECOND * 3 / 2, LEVEL),
            Slice::Text {
                end: audio.len(),
                boundary: true,
                overlap: false,
            }
        );
        assert_eq!(select(&audio, audio.len(), audio.len(), LEVEL), Slice::Wait);
    }

    fn ms(n: u64) -> Duration {
        Duration::from_millis(n)
    }

    #[test]
    fn a_slow_first_slice_never_turns_the_preview_off() {
        let mut streak = 0;
        assert!(!should_disable(true, ms(9000), true, &mut streak));
        assert_eq!(streak, 0);
    }

    #[test]
    fn an_isolated_slow_slice_is_tolerated() {
        let mut streak = 0;
        assert!(!should_disable(false, ms(1980), true, &mut streak));
        assert!(!should_disable(false, ms(4500), true, &mut streak));
    }

    #[test]
    fn two_slow_slices_in_a_row_turn_it_off() {
        let mut streak = 0;
        assert!(!should_disable(false, ms(4500), true, &mut streak));
        assert!(should_disable(false, ms(4100), true, &mut streak));
    }

    #[test]
    fn slow_fast_slow_does_not_turn_it_off() {
        let mut streak = 0;
        assert!(!should_disable(false, ms(4500), true, &mut streak));
        assert!(!should_disable(false, ms(1500), true, &mut streak));
        assert!(!should_disable(false, ms(4500), true, &mut streak));
    }

    #[test]
    fn a_failed_slice_turns_it_off_at_once() {
        let mut streak = 0;
        assert!(should_disable(false, ms(100), false, &mut streak));
        assert!(should_disable(true, ms(100), false, &mut streak));
    }

    #[test]
    fn silence_skips_and_long_speech_never_copies_unbounded_audio() {
        assert_eq!(
            select(&vec![0.0; SECOND * 3], 0, 0, LEVEL),
            Slice::Skip(SECOND * 3)
        );
        assert_eq!(
            select(&vec![0.1; SECOND * 60], 0, 0, LEVEL),
            Slice::Text {
                end: MAX_PCM,
                boundary: true,
                overlap: true,
            }
        );
        assert_eq!(tail("Olá, João!", 5), "João!");
    }

    fn quiet_voice(seconds: f32) -> Vec<f32> {
        let n = (SECOND as f32 * seconds) as usize;
        (0..n).map(|i| 0.02 * (i as f32 * 0.17).sin()).collect()
    }

    #[test]
    fn copy_window_and_prepare_tick_do_not_compute_gain_on_take_lock() {
        let _global = speech::test_global_lock()
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let preview = Preview::new(DictationProfile::Whisper, true);
        let samples = quiet_voice(1.5);

        let window = preview.copy_window(&samples).expect("raw window copied");
        assert_eq!(window.pcm, samples);
        assert!(preview.session.lock().unwrap().gain.is_none());

        let scheduled = preview.prepare_tick(window).expect("slice scheduled");
        assert_eq!(scheduled.pcm, samples);
        assert!(preview.session.lock().unwrap().gain.is_none());

        // Gain is only computed and applied on the preview worker thread.
        let boosted = apply_preview_boost(&preview.session, true, scheduled.pcm)
            .expect("quiet speech boosted");
        assert!(preview.session.lock().unwrap().gain.is_some());
        assert_ne!(boosted, samples);
        drop(scheduled.permit);
    }

    #[test]
    fn preview_skips_scheduling_while_final_dictation_is_active() {
        let _global = speech::test_global_lock()
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let preview = Preview::new(DictationProfile::Whisper, true);
        let samples = quiet_voice(1.5);

        let _final_guard = speech::final_guard_for_test();
        assert!(preview.copy_window(&samples).is_none());
        let raw = RawWindow {
            cursor: 0,
            pcm: samples,
        };
        assert!(preview.prepare_tick(raw).is_none());
    }

    #[test]
    fn preview_skips_scheduling_while_model_is_cold_loading() {
        let _global = speech::test_global_lock()
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let preview = Preview::new(DictationProfile::Whisper, true);
        let samples = quiet_voice(1.5);

        let _load_guard = speech::load_lock_guard_for_test();
        assert!(speech::is_loading());
        assert!(preview.copy_window(&samples).is_none());
        let raw = RawWindow {
            cursor: 0,
            pcm: samples,
        };
        assert!(preview.prepare_tick(raw).is_none());
    }

    #[test]
    fn quiet_speech_passes_select_and_boost_when_boost_is_enabled() {
        // RMS = 0.005: below LEVEL (0.008) but above BOOST_FLOOR_RMS (0.003).
        let audio = vec![0.005f32; SECOND * 2];
        assert_eq!(select(&audio, 0, 0, LEVEL), Slice::Skip(audio.len()));
        assert_eq!(
            select(&audio, 0, 0, speech::audio::BOOST_FLOOR_RMS),
            Slice::Text {
                end: audio.len(),
                boundary: false,
                overlap: false,
            }
        );
        let mut gain = None;
        let boosted = prepare_preview_pcm(&audio, true, &mut gain).expect("quiet speech boosted");
        assert!(gain.is_some());
        assert!(has_rms_frame(&boosted, LEVEL));
    }

    #[test]
    fn brief_hum_between_floor_and_level_skips_inference_with_boost() {
        // Only 3 frames (60 ms) at 0.005 RMS (< BOOST_MIN_VOICE_FRAMES = 8), rest silent.
        let mut audio = vec![0.0f32; SECOND * 2];
        for s in &mut audio[..3 * (SECOND / 50)] {
            *s = 0.005;
        }
        assert_eq!(
            select(&audio, 0, 0, speech::audio::BOOST_FLOOR_RMS),
            Slice::Text {
                end: audio.len(),
                boundary: true,
                overlap: false,
            }
        );
        let mut gain = None;
        assert!(prepare_preview_pcm(&audio, true, &mut gain).is_none());
        assert!(gain.is_none());
    }

    #[test]
    fn yielded_outcome_never_disables_preview_even_after_final_guard_drops() {
        let _global = speech::test_global_lock()
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let samples = quiet_voice(1.5);

        let final_guard = speech::final_guard_for_test();
        let outcome = speech::transcribe_profile_preview(DictationProfile::Whisper, &samples);
        assert!(matches!(outcome, speech::DecodeOutcome::Yielded));

        // Simulate the TOCTOU window: FinalGuard drops before finish_slice runs.
        drop(final_guard);
        assert!(!speech::is_final_pending());

        let mut session = Session::default();
        let action = finish_slice(
            &mut session,
            outcome,
            samples.len(),
            ms(50),
            Instant::now(),
            samples.len(),
            true,
            false,
        );
        assert_eq!(action, SliceAction::Ignored);
        assert!(!session.disabled);
        assert!(!session.warmed);
        assert_eq!(session.slow_streak, 0);
    }

    #[test]
    fn unavailable_outcome_disables_preview_immediately_while_preserving_confirmed_text() {
        let mut session = Session {
            stable: "A reunião mudou".into(),
            confirmed_offset: 15,
            ..Default::default()
        };
        let action = finish_slice(
            &mut session,
            speech::DecodeOutcome::Unavailable,
            SECOND * 2,
            ms(50),
            Instant::now(),
            SECOND * 2,
            false,
            false,
        );
        assert_eq!(
            action,
            SliceAction::Disable {
                session_id: 1,
                seq: 1,
                status: pill::PREVIEW_STATUS_UNAVAILABLE,
                confirmed: "A reunião mudou".into(),
                confirmed_offset: 15,
            }
        );
        assert!(session.disabled);
        assert_eq!(
            session.disabled_reason,
            Some(PreviewSuppressedReason::DisabledUnavailable)
        );
    }

    #[test]
    fn b3_slow_streak_emits_delayed_status_and_preserves_confirmed_text() {
        let mut session = Session::default();
        let first = finish_slice(
            &mut session,
            speech::DecodeOutcome::Transcript(speech::Transcript {
                text: "A reunião mudou".into(),
                words: Vec::new(),
            }),
            SECOND * 2,
            ms(100),
            Instant::now(),
            SECOND * 2,
            true,
            false,
        );
        assert!(matches!(first, SliceAction::Update { seq: 1, .. }));

        // Slow slice 1: tolerated (streak = 1).
        let slow_one = finish_slice(
            &mut session,
            speech::DecodeOutcome::Transcript(speech::Transcript {
                text: "para sexta".into(),
                words: Vec::new(),
            }),
            SECOND * 2,
            ms(4500),
            Instant::now(),
            SECOND * 4,
            false,
            false,
        );
        assert!(matches!(slow_one, SliceAction::Update { seq: 2, .. }));

        // Slow slice 2 in a row: disables with status = "delayed" and preserves confirmed.
        let slow_two = finish_slice(
            &mut session,
            speech::DecodeOutcome::Transcript(speech::Transcript {
                text: "às dez".into(),
                words: Vec::new(),
            }),
            SECOND * 2,
            ms(4200),
            Instant::now(),
            SECOND * 4,
            false,
            false,
        );
        assert_eq!(
            slow_two,
            SliceAction::Disable {
                session_id: 1,
                seq: 3,
                status: pill::PREVIEW_STATUS_DELAYED,
                confirmed: "A reunião mudou".into(),
                confirmed_offset: 15,
            }
        );
        assert!(session.disabled);
        assert_eq!(
            session.disabled_reason,
            Some(PreviewSuppressedReason::DisabledSlowStreak)
        );
        assert_eq!(session.slices_ok, 3);
        assert_eq!(session.slices_slow, 2);
    }

    #[test]
    fn max_pcm_without_real_pause_keeps_500ms_overlap_and_dedups_across_windows() {
        let mut session = Session::default();
        // Window 1 hits MAX_PCM (5s) with continuous speech -> boundary=true, overlap=true.
        let w1 = finish_slice(
            &mut session,
            speech::DecodeOutcome::Transcript(speech::Transcript {
                text: "A reunião foi marcada para".into(),
                words: Vec::new(),
            }),
            MAX_PCM,
            ms(200),
            Instant::now(),
            MAX_PCM,
            true,
            true,
        );
        assert!(matches!(
            w1,
            SliceAction::Update {
                confirmed,
                provisional,
                seq: 1,
                ..
            } if confirmed == "A reunião foi marcada para" && provisional.is_empty()
        ));
        assert_eq!(session.cursor, MAX_PCM - OVERLAP);
        assert!(session.after_overlap);

        // Provisional slice from Window 2 (4.5s..) repeats overlap words "marcada para".
        let w2_prov = finish_slice(
            &mut session,
            speech::DecodeOutcome::Transcript(speech::Transcript {
                text: "Marcada para, sexta-feira".into(),
                words: Vec::new(),
            }),
            SECOND * 2,
            ms(150),
            Instant::now(),
            MAX_PCM - OVERLAP + SECOND * 2,
            false,
            false,
        );
        assert!(matches!(
            w2_prov,
            SliceAction::Update {
                confirmed,
                provisional,
                seq: 2,
                ..
            } if confirmed == "A reunião foi marcada para" && provisional == "sexta-feira"
        ));

        // Real pause ends Window 2 -> deduplicates overlap, confirms suffix, and clears after_overlap.
        let w2_pause = finish_slice(
            &mut session,
            speech::DecodeOutcome::Transcript(speech::Transcript {
                text: "para sexta-feira às dez".into(),
                words: Vec::new(),
            }),
            SECOND * 3,
            ms(180),
            Instant::now(),
            MAX_PCM - OVERLAP + SECOND * 3,
            true,
            false,
        );
        assert!(matches!(
            w2_pause,
            SliceAction::Update {
                confirmed,
                provisional,
                seq: 3,
                ..
            } if confirmed == "A reunião foi marcada para sexta-feira às dez" && provisional.is_empty()
        ));
        assert_eq!(session.cursor, MAX_PCM - OVERLAP + SECOND * 3);
        assert!(!session.after_overlap);

        // Real pause at MAX_PCM does NOT rewind by OVERLAP, and intentional repeats after a pause stay intact.
        let after_pause = finish_slice(
            &mut session,
            speech::DecodeOutcome::Transcript(speech::Transcript {
                text: "dez".into(),
                words: Vec::new(),
            }),
            SECOND * 2,
            ms(120),
            Instant::now(),
            MAX_PCM - OVERLAP + SECOND * 5,
            true,
            false,
        );
        assert!(matches!(
            after_pause,
            SliceAction::Update { confirmed, .. }
                if confirmed == "A reunião foi marcada para sexta-feira às dez dez"
        ));
    }

    #[test]
    fn b4_boost_discard_resets_requested_so_next_speech_is_not_delayed() {
        let mut session = Session {
            cursor: 0,
            requested: SECOND * 2,
            ..Default::default()
        };

        // Discarding short noise when boundary=false must reset requested back to cursor.
        handle_boost_discard(&mut session, SECOND * 2, false);
        assert_eq!(session.cursor, 0);
        assert_eq!(session.requested, 0);
        assert_eq!(
            session.last_skip_reason,
            Some(PreviewSuppressedReason::SkippedBoostFloor)
        );

        // Next speech arriving shortly after (only +0.2s past the discarded end, total 2.2s)
        // satisfies GROWTH immediately because requested was reset to cursor (0).
        let audio = vec![0.02f32; SECOND * 2 + SECOND / 5];
        assert_eq!(
            select(&audio, session.cursor, session.requested, LEVEL),
            Slice::Text {
                end: audio.len(),
                boundary: false,
                overlap: false,
            }
        );
    }

    #[test]
    fn session_id_and_seq_reject_closed_and_out_of_order_updates() {
        let mut state = pill::PillState {
            phase: "listening".into(),
            edge: "bottom".into(),
            ..Default::default()
        };
        let p1 = LivePreview {
            confirmed: "Primeiro".into(),
            provisional: String::new(),
            session_id: 2,
            seq: 3,
            status: pill::PREVIEW_STATUS_ACTIVE.into(),
            confirmed_offset: 8,
        };
        apply_preview_state(&mut state, false, Some(p1.clone()), 2, 3);
        assert_eq!(state.live_preview.as_ref(), Some(&p1));

        // Stale seq on same session is ignored.
        let stale_seq = LivePreview {
            confirmed: "Velho".into(),
            seq: 2,
            ..p1.clone()
        };
        apply_preview_state(&mut state, false, Some(stale_seq), 2, 2);
        assert_eq!(state.live_preview.as_ref(), Some(&p1));

        // Older session_id is ignored.
        let old_session = LivePreview {
            confirmed: "Sessao 1".into(),
            session_id: 1,
            seq: 99,
            ..p1.clone()
        };
        apply_preview_state(&mut state, false, Some(old_session), 1, 99);
        assert_eq!(state.live_preview.as_ref(), Some(&p1));

        // Closed session update is ignored even with higher session_id/seq.
        let closed_update = LivePreview {
            confirmed: "Pos cancel".into(),
            session_id: 3,
            seq: 1,
            ..p1.clone()
        };
        apply_preview_state(&mut state, true, Some(closed_update), 3, 1);
        assert_eq!(state.live_preview.as_ref(), Some(&p1));
    }

    #[test]
    fn confirmed_offset_grows_monotonically_past_360_char_window_trim() {
        let mut session = Session::default();
        let chunk1 = "a".repeat(200);
        let chunk2 = "b".repeat(200);
        let _ = finish_slice(
            &mut session,
            speech::DecodeOutcome::Transcript(speech::Transcript {
                text: chunk1,
                words: Vec::new(),
            }),
            SECOND * 2,
            ms(80),
            Instant::now(),
            SECOND * 2,
            true,
            false,
        );
        assert_eq!(session.confirmed_offset, 200);

        let a2 = finish_slice(
            &mut session,
            speech::DecodeOutcome::Transcript(speech::Transcript {
                text: chunk2,
                words: Vec::new(),
            }),
            SECOND * 2,
            ms(80),
            Instant::now(),
            SECOND * 4,
            true,
            false,
        );
        match a2 {
            SliceAction::Update {
                confirmed,
                confirmed_offset,
                ..
            } => {
                assert!(confirmed.chars().count() <= 360);
                // 200 + ' ' + 200 = 401 UTF-16 units confirmed in session.
                assert_eq!(confirmed_offset, 401);
            }
            other => panic!("expected Update, got {other:?}"),
        }
    }

    #[test]
    fn preview_telemetry_metrics_reports_suppressed_reasons_and_slice_counts() {
        let _global = speech::test_global_lock()
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let p1 = Preview::new(DictationProfile::Whisper, false);
        let p2 = Preview::new(DictationProfile::Whisper, false);
        assert!(p2.session.lock().unwrap().id > p1.session.lock().unwrap().id);

        // Short audio (< MIN_PCM) reports below_min_pcm.
        let m_short = p1.telemetry_metrics(SECOND / 2);
        assert_eq!(
            m_short.suppressed_reason,
            Some(PreviewSuppressedReason::BelowMinPcm)
        );
        assert_eq!(m_short.slices_ok, Some(0));
        assert_eq!(m_short.slices_slow, Some(0));
    }

    #[test]
    fn preview_worker_does_not_lower_thread_priority() {
        let src = include_str!("live_preview.rs")
            .split("#[cfg(test)]")
            .next()
            .unwrap();
        assert!(!src.contains("THREAD_PRIORITY_BELOW_NORMAL"));
        assert!(!src.contains("lower_preview_thread_priority"));
    }
}
