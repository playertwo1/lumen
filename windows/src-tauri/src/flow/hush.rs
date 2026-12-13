// Silence while you speak to Coucou: the other apps' sound (a video, music, a
// call) is muted from the moment Coucou listens until it has heard you, so
// nothing playing gets in the way of your voice. Windows mutes each app's
// session in the mixer, never Coucou's own; only the sessions Coucou muted are
// given their sound back, and a list on disk does it at the next launch if
// Coucou quit in between. Elsewhere it does nothing.

use std::collections::HashSet;
use std::path::Path;
use std::sync::mpsc::{self, Sender};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

/// Maximum number of unrecovered session IDs persisted in `hushed.json`.
#[cfg_attr(not(windows), allow(dead_code))]
const MAX_HUSHED_ENTRIES: usize = 64;
/// Unrecovered session IDs expire after 24 hours so stale entries never accumulate forever.
#[cfg_attr(not(windows), allow(dead_code))]
const HUSHED_TTL_MS: u64 = 24 * 60 * 60 * 1000;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(not(windows), allow(dead_code))]
struct HushedEntry {
    id: String,
    muted_at_ms: u64,
}

#[cfg_attr(not(windows), allow(dead_code))]
fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

/// Held while Coucou listens: dropping the last one gives the sound back.
pub struct Guard(());

impl Drop for Guard {
    fn drop(&mut self) {
        let mut depth = DEPTH.lock().unwrap();
        *depth = depth.saturating_sub(1);
        if *depth == 0 {
            send(Job::Restore);
        }
    }
}

static DEPTH: Mutex<u32> = Mutex::new(0);

enum Job {
    Mute,
    Restore,
}

/// One thread does the work, in order: a mute is never undone by a restore
/// that started before it.
fn send(job: Job) {
    static WORKER: OnceLock<Mutex<Sender<Job>>> = OnceLock::new();
    let tx = WORKER.get_or_init(|| {
        let (tx, rx) = mpsc::channel::<Job>();
        let _ = std::thread::Builder::new()
            .name("coucou-hush".into())
            .spawn(move || {
                imp::restore_left_over();
                for job in rx {
                    match job {
                        Job::Mute => imp::mute_others(),
                        Job::Restore => imp::restore(),
                    }
                }
            });
        Mutex::new(tx)
    });
    let _ = tx.lock().unwrap().send(job);
}

/// Mutes the other apps until the guard is dropped, when `on` (the user's
/// choice). Several listeners at once share the silence.
pub fn hush(on: bool) -> Option<Guard> {
    if !on || !imp::SUPPORTED {
        return None;
    }
    let mut depth = DEPTH.lock().unwrap();
    *depth += 1;
    if *depth == 1 {
        send(Job::Mute);
    }
    Some(Guard(()))
}

/// At launch: a silence left by a Coucou that quit while listening is undone.
pub fn setup() {
    if imp::SUPPORTED {
        send(Job::Restore);
    }
}

/// The sessions Coucou muted, by their instance id, kept on disk until given back.
#[cfg_attr(not(windows), allow(dead_code))]
fn list_path() -> std::path::PathBuf {
    crate::settings::local_dir().join("hushed.json")
}

/// Prunes expired entries, deduplicates by session ID (keeping the newest timestamp),
/// and caps the list to `MAX_HUSHED_ENTRIES` most recent entries.
#[cfg_attr(not(windows), allow(dead_code))]
fn normalize_entries(entries: Vec<HushedEntry>, now: u64) -> Vec<HushedEntry> {
    let mut fresh: Vec<HushedEntry> = entries
        .into_iter()
        .filter(|e| !e.id.is_empty() && now.saturating_sub(e.muted_at_ms) <= HUSHED_TTL_MS)
        .collect();
    // Sort newest first so dedupe and truncation keep the most recent entries.
    fresh.sort_by_key(|e| std::cmp::Reverse(e.muted_at_ms));
    let mut seen = HashSet::new();
    fresh.retain(|e| seen.insert(e.id.clone()));
    fresh.truncate(MAX_HUSHED_ENTRIES);
    fresh
}

#[cfg_attr(not(windows), allow(dead_code))]
fn load_entries_at(path: &Path, now: u64) -> Vec<HushedEntry> {
    let Ok(text) = std::fs::read_to_string(path) else {
        return Vec::new();
    };
    let parsed = serde_json::from_str::<Vec<HushedEntry>>(&text).or_else(|_| {
        // Backward compatibility with legacy `Vec<String>` format.
        serde_json::from_str::<Vec<String>>(&text).map(|ids| {
            ids.into_iter()
                .map(|id| HushedEntry {
                    id,
                    muted_at_ms: now,
                })
                .collect()
        })
    });
    match parsed {
        Ok(entries) => normalize_entries(entries, now),
        Err(_) => Vec::new(),
    }
}

#[cfg_attr(not(windows), allow(dead_code))]
fn save_entries_at(path: &Path, entries: Vec<HushedEntry>, now: u64) {
    let normalized = normalize_entries(entries, now);
    if normalized.is_empty() {
        let _ = std::fs::remove_file(path);
    } else if let Ok(text) = serde_json::to_string(&normalized) {
        let _ = std::fs::write(path, text);
    }
}

/// Restores muted sessions via `unmute_matching`, removing only the IDs that were
/// actually unmuted and persisting any unrecovered IDs back to `path`.
/// Returns `(unmuted_count, remaining_count)`.
#[cfg_attr(not(windows), allow(dead_code))]
fn restore_with<F>(path: &Path, now: u64, mut unmute_matching: F) -> (usize, usize)
where
    F: FnMut(&HashSet<String>) -> HashSet<String>,
{
    let entries = load_entries_at(path, now);
    if entries.is_empty() {
        // Clean up the file if all previously stored entries expired.
        if path.exists() {
            let _ = std::fs::remove_file(path);
        }
        return (0, 0);
    }
    let wanted: HashSet<String> = entries.iter().map(|e| e.id.clone()).collect();
    let unmuted = unmute_matching(&wanted);
    let remaining: Vec<HushedEntry> = entries
        .into_iter()
        .filter(|e| !unmuted.contains(&e.id))
        .collect();
    let unmuted_count = wanted.len().saturating_sub(remaining.len());
    let remaining_count = remaining.len();
    save_entries_at(path, remaining, now);
    (unmuted_count, remaining_count)
}

#[cfg(windows)]
mod imp {
    use std::collections::HashSet;
    use std::time::Instant;

    use windows::core::Interface;
    use windows::Win32::Media::Audio::{
        eRender, IAudioSessionControl2, IAudioSessionManager2, IMMDeviceEnumerator,
        ISimpleAudioVolume, MMDeviceEnumerator, DEVICE_STATE_ACTIVE,
    };
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_ALL,
        COINIT_MULTITHREADED,
    };

    use super::{list_path, load_entries_at, now_ms, restore_with, save_entries_at, HushedEntry};

    pub const SUPPORTED: bool = true;

    /// COM da thread atual. Desfaz só o que este código inicializou.
    struct Com(bool);

    impl Com {
        fn init() -> Self {
            Com(unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.is_ok())
        }
    }

    impl Drop for Com {
        fn drop(&mut self) {
            if self.0 {
                unsafe { CoUninitialize() };
            }
        }
    }

    /// All sessions across all active render endpoints (including `eCommunications`
    /// headsets): (instance id, process, volume). Requires a live [`Com`] guard.
    fn sessions(_com: &Com) -> Vec<(String, u32, ISimpleAudioVolume)> {
        let mut out = Vec::new();
        unsafe {
            let Ok(devices) =
                CoCreateInstance::<_, IMMDeviceEnumerator>(&MMDeviceEnumerator, None, CLSCTX_ALL)
            else {
                return out;
            };
            let Ok(collection) = devices.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE) else {
                return out;
            };
            let endpoint_count = collection.GetCount().unwrap_or(0);
            for dev_idx in 0..endpoint_count {
                let Ok(device) = collection.Item(dev_idx) else {
                    continue;
                };
                let Ok(manager) = device.Activate::<IAudioSessionManager2>(CLSCTX_ALL, None) else {
                    continue;
                };
                let Ok(list) = manager.GetSessionEnumerator() else {
                    continue;
                };
                for i in 0..list.GetCount().unwrap_or(0) {
                    let Ok(control) = list.GetSession(i) else {
                        continue;
                    };
                    let Ok(control) = control.cast::<IAudioSessionControl2>() else {
                        continue;
                    };
                    // Windows' own sounds (notifications, errors) are left alone.
                    if control.IsSystemSoundsSession().0 == 0 {
                        continue;
                    }
                    let Ok(raw) = control.GetSessionInstanceIdentifier() else {
                        continue;
                    };
                    let id = raw.to_string().unwrap_or_default();
                    CoTaskMemFree(Some(raw.0 as *const _));
                    let pid = control.GetProcessId().unwrap_or(0);
                    if let Ok(volume) = control.cast::<ISimpleAudioVolume>() {
                        out.push((id, pid, volume));
                    }
                }
            }
        }
        out
    }

    /// Coucou itself, or one of its webviews: its own sounds keep playing.
    fn is_ours(pid: u32) -> bool {
        let me = std::process::id();
        pid == me || crate::platform::process_ancestors(pid).contains(&me)
    }

    pub fn mute_others() {
        let started = Instant::now();
        let com = Com::init();
        let path = list_path();
        let now = now_ms();
        let mut entries = load_entries_at(&path, now);
        let mut added = 0usize;
        for (id, pid, volume) in sessions(&com) {
            if pid == 0 || is_ours(pid) || entries.iter().any(|e| e.id == id) {
                continue;
            }
            unsafe {
                // Already muted by the user: theirs to unmute, not ours.
                if volume.GetMute().map(|m| m.as_bool()).unwrap_or(true) {
                    continue;
                }
                if volume.SetMute(true, std::ptr::null()).is_ok() {
                    entries.push(HushedEntry {
                        id,
                        muted_at_ms: now,
                    });
                    added += 1;
                }
            }
        }
        let total = entries.len();
        save_entries_at(&path, entries, now);
        crate::log::line(format!(
            "hush: mute added={added} total={total} elapsed_ms={}",
            started.elapsed().as_millis()
        ));
    }

    pub fn restore() {
        let started = Instant::now();
        let com = Com::init();
        let path = list_path();
        let now = now_ms();
        let (unmuted, remaining) = restore_with(&path, now, |wanted| {
            let mut recovered = HashSet::new();
            for (id, _, volume) in sessions(&com) {
                if wanted.contains(&id) {
                    unsafe {
                        if volume.SetMute(false, std::ptr::null()).is_ok() {
                            recovered.insert(id);
                        }
                    }
                }
            }
            recovered
        });
        if unmuted > 0 || remaining > 0 {
            crate::log::line(format!(
                "hush: restore unmuted={unmuted} remaining={remaining} elapsed_ms={}",
                started.elapsed().as_millis()
            ));
        }
    }

    pub fn restore_left_over() {
        restore();
    }
}

#[cfg(not(windows))]
mod imp {
    pub const SUPPORTED: bool = false;
    pub fn mute_others() {}
    pub fn restore() {}
    pub fn restore_left_over() {}
}

#[cfg(test)]
mod tests {
    use super::*;

    struct TempPath(std::path::PathBuf);

    impl Drop for TempPath {
        fn drop(&mut self) {
            let _ = std::fs::remove_file(&self.0);
        }
    }

    fn temp_hushed_path(tag: &str) -> TempPath {
        let p =
            std::env::temp_dir().join(format!("coucou-hushed-{}-{tag}.json", std::process::id()));
        let _ = std::fs::remove_file(&p);
        TempPath(p)
    }

    #[test]
    fn partial_restore_keeps_unrecovered_ids_and_clears_once_unmuted() {
        let tmp = temp_hushed_path("partial");
        let t0 = 1_000_000;
        save_entries_at(
            &tmp.0,
            vec![
                HushedEntry {
                    id: "session-a".into(),
                    muted_at_ms: t0,
                },
                HushedEntry {
                    id: "session-b".into(),
                    muted_at_ms: t0,
                },
            ],
            t0,
        );

        // First restore: only session-a is on an active endpoint; session-b moved.
        let (unmuted, remaining) = restore_with(&tmp.0, t0 + 5_000, |wanted| {
            assert!(wanted.contains("session-a"));
            assert!(wanted.contains("session-b"));
            HashSet::from(["session-a".to_string()])
        });
        assert_eq!((unmuted, remaining), (1, 1));
        assert!(
            tmp.0.exists(),
            "hushed.json must stay while unrecovered IDs remain"
        );
        let left = load_entries_at(&tmp.0, t0 + 5_000);
        assert_eq!(left.len(), 1);
        assert_eq!(left[0].id, "session-b");

        // Second restore: session-b is now found and unmuted; hushed.json is removed.
        let (unmuted, remaining) = restore_with(&tmp.0, t0 + 10_000, |wanted| {
            assert_eq!(wanted.len(), 1);
            assert!(wanted.contains("session-b"));
            HashSet::from(["session-b".to_string()])
        });
        assert_eq!((unmuted, remaining), (1, 0));
        assert!(
            !tmp.0.exists(),
            "hushed.json should be removed once all IDs are unmuted"
        );
    }

    #[test]
    fn restore_prunes_expired_entries_and_caps_count() {
        let tmp = temp_hushed_path("ttl-cap");
        let t0 = 10_000_000;

        // Exceed MAX_HUSHED_ENTRIES and verify cap keeps newest entries.
        let many: Vec<HushedEntry> = (0..(MAX_HUSHED_ENTRIES + 10))
            .map(|i| HushedEntry {
                id: format!("session-{i}"),
                muted_at_ms: t0 + i as u64,
            })
            .collect();
        save_entries_at(&tmp.0, many, t0 + 1_000);
        let loaded = load_entries_at(&tmp.0, t0 + 1_000);
        assert_eq!(loaded.len(), MAX_HUSHED_ENTRIES);
        assert!(loaded
            .iter()
            .any(|e| e.id == format!("session-{}", MAX_HUSHED_ENTRIES + 9)));
        assert!(!loaded.iter().any(|e| e.id == "session-0"));

        // After TTL expires, restore prunes everything and deletes the file.
        let expired_now = t0 + HUSHED_TTL_MS + 10_000;
        let (unmuted, remaining) = restore_with(&tmp.0, expired_now, |_| {
            panic!("expired entries must be pruned before invoking unmute callback");
        });
        assert_eq!((unmuted, remaining), (0, 0));
        assert!(!tmp.0.exists());
    }

    #[test]
    fn legacy_string_array_format_is_loaded_and_migrated() {
        let tmp = temp_hushed_path("legacy");
        let t0 = 5_000_000;
        std::fs::write(&tmp.0, r#"["legacy-1","legacy-2"]"#).unwrap();

        let (unmuted, remaining) = restore_with(&tmp.0, t0, |wanted| {
            assert!(wanted.contains("legacy-1"));
            assert!(wanted.contains("legacy-2"));
            HashSet::from(["legacy-1".to_string()])
        });
        assert_eq!((unmuted, remaining), (1, 1));
        let left = load_entries_at(&tmp.0, t0 + 1_000);
        assert_eq!(left.len(), 1);
        assert_eq!(left[0].id, "legacy-2");
    }
}
