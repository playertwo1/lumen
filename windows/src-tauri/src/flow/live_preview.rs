//! A local, best-effort preview. Nothing here touches the final transcript.
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use std::time::{Duration, Instant};

use tauri::AppHandle;

use super::pill::{self, LivePreview};
use crate::speech::{self, DictationProfile, SAMPLE_RATE};

const SECOND: usize = SAMPLE_RATE as usize;
const MAX_PCM: usize = 5 * SECOND;
const MIN_PCM: usize = SECOND * 12 / 10;
const TAIL: usize = SECOND * 55 / 100;
const GROWTH: usize = SECOND * 11 / 10;
const LEVEL: f32 = 0.008;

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

#[derive(Default)]
struct Session {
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
    /// Ganho de «Melhorar gravações baixas», fixado na primeira fatia com voz e reaproveitado nas seguintes.
    gain: Option<f32>,
}

/// The preview listens with the profile picked when the recording began.
pub struct Preview {
    session: Arc<Mutex<Session>>,
    profile: DictationProfile,
    boost: bool,
}

impl Preview {
    pub fn new(profile: DictationProfile, boost: bool) -> Self {
        Self {
            session: Arc::default(),
            profile,
            boost,
        }
    }
}

impl Drop for Preview {
    fn drop(&mut self) {
        let mut session = self.session.lock().unwrap();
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
    Text { end: usize, boundary: bool },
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
    let boundary = ready || part.len() - last_voice >= TAIL;
    if !boundary && end.saturating_sub(requested.max(cursor)) < GROWTH {
        return Slice::Wait;
    }
    Slice::Text { end, boundary }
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

impl Preview {
    pub fn tick(&self, app: &AppHandle, samples: &[f32]) {
        if BUSY.load(Ordering::Acquire) {
            return;
        }
        let (permit, pcm, end, boundary) = {
            let Ok(mut session) = self.session.try_lock() else {
                return;
            };
            if session.closed
                || session.disabled
                || session
                    .probe
                    .is_some_and(|last| last.elapsed() < Duration::from_millis(220))
            {
                return;
            }
            session.probe = Some(Instant::now());
            let min_rms = if self.boost {
                speech::audio::BOOST_FLOOR_RMS
            } else {
                LEVEL
            };
            match select(samples, session.cursor, session.requested, min_rms) {
                Slice::Wait => return,
                Slice::Skip(end) => {
                    session.cursor = end;
                    return;
                }
                Slice::Text { end, boundary } => {
                    let Some(pcm) = prepare_preview_pcm(
                        &samples[session.cursor..end],
                        self.boost,
                        &mut session.gain,
                    ) else {
                        if boundary {
                            session.cursor = end;
                        } else {
                            session.requested = end;
                        }
                        return;
                    };
                    let Some(permit) = Permit::try_acquire() else {
                        return;
                    };
                    session.requested = end;
                    (permit, pcm, end, boundary)
                }
            }
        };
        let session = Arc::clone(&self.session);
        let profile = self.profile;
        let app = app.clone();
        let _ = std::thread::Builder::new().name("lumen-dictation-preview".into()).spawn(move || {
            let _permit = permit;
            // Check once before and again after inference: cancellation never revives old text.
            if session.lock().unwrap().closed {
                return;
            }
            let start = Instant::now();
            let result = speech::transcribe_profile_exact(profile, &pcm);
            let mut session = session.lock().unwrap();
            if session.closed {
                return;
            }
            let elapsed = start.elapsed();
            let first = !std::mem::replace(&mut session.warmed, true);
            // Numbers only, never the words.
            crate::log::line(format!(
                "flow: preview slice {} ms of audio took {} ms (first={}, ok={}, boundary={boundary})",
                pcm.len() * 1000 / SAMPLE_RATE as usize, elapsed.as_millis(), first, result.is_some()
            ));
            if should_disable(first, elapsed, result.is_some(), &mut session.slow_streak) {
                crate::log::line("flow: preview turned off for this recording");
                session.disabled = true;
                pill::update(&app, |s| s.live_preview = None);
                return;
            }
            let text = tail(&result.unwrap().text, 230);
            let mut provisional = text;
            if boundary {
                if !provisional.is_empty() {
                    if !session.stable.is_empty() {
                        session.stable.push(' ');
                    }
                    session.stable.push_str(&provisional);
                    session.stable = tail(&session.stable, 360);
                    provisional.clear();
                }
                session.cursor = end;
            }
            let confirmed = session.stable.clone();
            let show = !confirmed.is_empty() || !provisional.is_empty();
            if show && !std::mem::replace(&mut session.shown, true) {
                // Numbers only, never the words.
                crate::log::line(format!("flow: preview shown ({} chars)", confirmed.chars().count() + provisional.chars().count()));
            }
            pill::update(&app, |s| {
                if matches!(s.phase.as_str(), "listening" | "locked") && s.edge != "hidden" {
                    s.live_preview = show.then_some(LivePreview { confirmed, provisional });
                }
            });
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
                boundary: false
            }
        );
        assert_eq!(select(&audio, 0, audio.len(), LEVEL), Slice::Wait);
        audio.extend(vec![0.0; TAIL]);
        assert_eq!(
            select(&audio, 0, SECOND * 3 / 2, LEVEL),
            Slice::Text {
                end: audio.len(),
                boundary: true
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
                boundary: true
            }
        );
        assert_eq!(tail("Olá, João!", 5), "João!");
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
                boundary: false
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
                boundary: true
            }
        );
        let mut gain = None;
        assert!(prepare_preview_pcm(&audio, true, &mut gain).is_none());
        assert!(gain.is_none());
    }
}
