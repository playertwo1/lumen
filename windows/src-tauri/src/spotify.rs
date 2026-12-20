// The Spotify pill — port of SpotifyController.swift.
//
// The Mac listens to Spotify's distributed notification and drives it over
// AppleScript. Windows reads the system media controls instead (see "Windows"
// below): while the pill is declared, one thread waits on SMTC session events
// rather than polling on a timer. Position is not signalled, so it is read when
// the status or the track changes and when the card comes on screen; the page
// runs it on from a timestamp while playing, as the Mac's `position(at:)` does.
// Turning the pill off ends the thread.

use serde::Serialize;
use tauri::AppHandle;

pub const PILL_ID: &str = "integration_spotify";
/// YouTube Music (Windows): the same card and controls, fed by its own media session.
pub const YTM_PILL_ID: &str = "integration_youtubemusic";
/// Where "Get Spotify" leads when it isn't installed.
pub const DOWNLOAD_URL: &str = "https://www.spotify.com/download/windows/";
/// Island events: the player's state, and a track's cover as a data URL.
const STATE_EVENT: &str = "spotify";
const ARTWORK_EVENT: &str = "spotify-artwork";

// ── State ─────────────────────────────────────────────────────────────────────

/// The track Spotify has loaded (SpotifyTrack on macOS).
#[derive(Serialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct Track {
    /// spotify:track:…, spotify:episode:…, spotify:ad:… — the Mac's ids.
    pub id: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    /// Seconds.
    pub duration: f64,
    pub art_url: Option<String>,
}

/// What the island is told, whenever it changes.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PlayerState {
    /// Spotify owns its name on the bus.
    pub running: bool,
    /// A `spotify` (or the Flatpak / Snap) is there to launch.
    pub installed: bool,
    pub track: Option<Track>,
    pub playing: bool,
    /// Seconds at `position_at`; while playing, the real position runs on from there.
    pub position: f64,
    /// Unix milliseconds.
    pub position_at: f64,
    pub shuffle: bool,
    /// LoopStatus is not "None" (the Mac's `repeating`).
    pub repeat: bool,
    /// 0…100.
    pub volume: i32,
}

impl Default for PlayerState {
    fn default() -> Self {
        PlayerState {
            running: false,
            installed: false,
            track: None,
            playing: false,
            position: 0.0,
            position_at: 0.0,
            shuffle: false,
            repeat: false,
            volume: 50,
        }
    }
}

impl PlayerState {
    fn anchor(&mut self, position: f64, now_ms: f64) {
        self.position = position.max(0.0);
        self.position_at = now_ms;
    }

    /// Spotify is gone, or the pill is off: nothing is playing.
    pub fn clear(&mut self, now_ms: f64) {
        self.track = None;
        self.playing = false;
        self.anchor(0.0, now_ms);
    }
}

/// "Song - Remastered 2011 (Live) [Mono]" → "Song" (SpotifyController.shortTitle).
pub fn short_title(raw: &str) -> String {
    if raw.is_empty() {
        return String::new();
    }
    let mut s: &str = raw;
    if let Some(i) = s.find(" - ") {
        s = &s[..i];
    }
    loop {
        let t = s.trim();
        let Some(last) = t.chars().last() else { break };
        if last != ')' && last != ']' {
            break;
        }
        let open = if last == ')' { '(' } else { '[' };
        let Some(idx) = t.rfind(open) else { break };
        let candidate = t[..idx].trim();
        if candidate.is_empty() {
            break;
        }
        s = candidate;
    }
    let result = s.trim();
    if result.is_empty() {
        raw.to_string()
    } else {
        result.to_string()
    }
}

/// "Artist feat. Someone" → "Artist" (SpotifyController.shortArtist).
pub fn short_artist(raw: &str) -> String {
    if raw.is_empty() {
        return String::new();
    }
    let lower = raw.to_lowercase();
    for tag in [" feat.", " ft."] {
        if let Some(i) = lower.find(tag) {
            // Lowercasing can move byte offsets; only cut where it lines up.
            if lower.len() == raw.len() && raw.is_char_boundary(i) {
                let result = raw[..i].trim();
                return if result.is_empty() {
                    raw.to_string()
                } else {
                    result.to_string()
                };
            }
        }
    }
    raw.to_string()
}

// ── Artwork ───────────────────────────────────────────────────────────────────

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Artwork {
    art_url: String,
    data_url: String,
}

fn emit_state(app: &AppHandle, state: &PlayerState) {
    use tauri::Emitter;
    let _ = app.emit_to(crate::island::WINDOW_LABEL, STATE_EVENT, state);
}

// ── Commands ──────────────────────────────────────────────────────────────────

/// The player as it is now, read again from Spotify (the card coming on
/// screen: seeks made in Spotify's own window are never signalled).
#[tauri::command]
pub async fn spotify_refresh(app: AppHandle) -> Option<PlayerState> {
    tauri::async_runtime::spawn_blocking(move || win::refresh(&app))
        .await
        .ok()
        .flatten()
}

/// A control from the card or the pill: `playPause`, `next`, `previous`,
/// `seek` (seconds), `shuffle` / `repeat` (1 on, 0 off), `volume` (0…100).
#[tauri::command]
pub async fn spotify_control(app: AppHandle, action: String, value: Option<f64>) -> bool {
    tauri::async_runtime::spawn_blocking(move || win::control(&app, &action, value))
        .await
        .unwrap_or(false)
}

/// "Open Spotify": brings it forward, or starts it. Without Spotify, its
/// download page. True when Spotify was reached or started.
#[tauri::command]
pub async fn spotify_open() -> bool {
    tauri::async_runtime::spawn_blocking(win::open)
        .await
        .unwrap_or(false)
}

/// For Settings: whether there is a Spotify to launch.
#[tauri::command]
pub fn spotify_installed() -> bool {
    win::installed()
}

/// Starts the listener when the pill is declared, stops it when it is not.
/// Called at launch and after every settings save.
pub fn sync(app: &AppHandle, active_integrations: &[String]) {
    let spotify = active_integrations.iter().any(|id| id == PILL_ID);
    let ytm = active_integrations.iter().any(|id| id == YTM_PILL_ID);
    // One player at a time: YouTube Music, when both pills are declared.
    win::sync(app, spotify || ytm, ytm);
}

// ── Windows: the system media controls ────────────────────────────────────────
//
// Spotify for Windows publishes what it plays to the system media transport
// controls (the overlay the media keys show). Windows hands that session to
// any app through GlobalSystemMediaTransportControlsSessionManager: track,
// thumbnail, status, timeline, shuffle and repeat as properties with change
// events, and play/pause, skip, seek, shuffle and repeat as requests. The
// volume isn't part of it; it is Spotify's own volume in the Windows mixer
// (Core Audio), read whenever the rest is.

/// The media session ids Spotify registers: "Spotify.exe" (the installer from
/// spotify.com) or "SpotifyAB.SpotifyMusic_…!Spotify" (the Microsoft Store).
pub fn is_spotify_app(app_id: &str) -> bool {
    app_id.to_ascii_lowercase().contains("spotify")
}

/// The media session ids of YouTube Music as an app: the web app Chrome or Edge
/// installs ("…_crx_cinhimbnkkaeohfgghhklpknlkffjgod") or a desktop client
/// ("youtube-music", "YouTube Music"). A plain browser tab says only "Chrome",
/// the same as any video, so it is not taken for YouTube Music.
// shortcut: Chrome web app id only, not other Chromium forks' ids; add them when someone needs one.
pub fn is_youtube_music_app(app_id: &str) -> bool {
    let id = app_id.to_ascii_lowercase();
    id.contains("cinhimbnkk")
        || id
            .replace([' ', '-', '_', '.'], "")
            .contains("youtubemusic")
}

/// What the media session says about the track → the track, or None when
/// nothing is loaded. Windows gives no Spotify URI, so the id is made from the
/// tags; an ad comes with a title and nothing else, and gets an ad id so the
/// page treats it as the Mac does.
pub fn windows_track(title: &str, artist: &str, album: &str, duration: f64) -> Option<Track> {
    let title = title.trim();
    if title.is_empty() {
        return None;
    }
    let artist = artist.trim();
    let album = album.trim();
    let kind = if artist.is_empty() && album.is_empty() {
        "ad"
    } else {
        "track"
    };
    // FNV-1a: a short, stable id for the same tags.
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in [artist, album, title].join("\u{1f}").bytes() {
        hash ^= byte as u64;
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    Some(Track {
        id: format!("spotify:{kind}:{hash:016x}"),
        title: short_title(title),
        artist: short_artist(artist),
        album: album.to_string(),
        duration: duration.max(0.0),
        // Not a URL: the thumbnail is read from the session itself. The page
        // only uses it to match a cover to its track.
        art_url: Some(format!("smtc:{hash:016x}")),
    })
}

mod win {
    use super::*;
    use std::collections::VecDeque;
    use std::path::PathBuf;
    use std::sync::mpsc::{Receiver, Sender};
    use std::sync::{LazyLock, Mutex};

    use windows::core::Interface;
    use windows::Media::Control::{
        GlobalSystemMediaTransportControlsSession as Session,
        GlobalSystemMediaTransportControlsSessionManager as Manager,
        GlobalSystemMediaTransportControlsSessionMediaProperties as MediaProperties,
    };
    use windows::Media::MediaPlaybackAutoRepeatMode;
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::Media::Audio::{
        eMultimedia, eRender, IAudioSessionControl2, IAudioSessionManager2, IMMDeviceEnumerator,
        ISimpleAudioVolume, MMDeviceEnumerator,
    };
    use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_ALL};
    use windows::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
        PROCESS_QUERY_LIMITED_INFORMATION,
    };

    use crate::smtc::{self, ListenerController, Wake};

    /// The player followed: false Spotify, true YouTube Music.
    static YTM: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

    fn ytm() -> bool {
        YTM.load(std::sync::atomic::Ordering::Relaxed)
    }

    static CONTROLLER: LazyLock<ListenerController<PlayerState>> =
        LazyLock::new(|| ListenerController::new(PlayerState::default()));

    /// Covers already read, by the track's art key; the newest last.
    static ART: LazyLock<Mutex<VecDeque<(String, String)>>> =
        LazyLock::new(|| Mutex::new(VecDeque::new()));

    // ── Start / stop ──────────────────────────────────────────────────────────

    pub fn sync(app: &AppHandle, on: bool, wants_ytm: bool) {
        // Another player asked for: stop the listener, then start it for that one.
        if on && CONTROLLER.is_active() && ytm() != wants_ytm {
            sync(app, false, wants_ytm);
        }
        YTM.store(wants_ytm, std::sync::atomic::Ordering::Relaxed);
        let app_for_thread = app.clone();
        CONTROLLER.sync(
            on,
            "coucou-spotify",
            |s| {
                *s = PlayerState {
                    installed: installed(),
                    ..PlayerState::default()
                };
                s.clone()
            },
            move |generation, tx, rx| listen(app_for_thread, generation, tx, rx),
            |state| emit_state(app, &state),
            |err| crate::log::line(format!("spotify: no listener thread: {err}")),
        );
    }

    /// Waits on the session's events and tells the island what changed. Nothing
    /// runs between events.
    fn listen(app: AppHandle, generation: u64, tx: Sender<Wake>, rx: Receiver<Wake>) {
        smtc::run_listener(
            "spotify: no media sessions",
            false,
            (tx, rx),
            || CONTROLLER.is_current(generation),
            find_session,
            |session| read_and_emit(&app, generation, session),
        );
    }

    fn find_session(manager: &Manager) -> Option<Session> {
        let sessions = manager.GetSessions().ok()?;
        (0..sessions.Size().ok()?)
            .filter_map(|i| sessions.GetAt(i).ok())
            .find(|s| {
                s.SourceAppUserModelId().is_ok_and(|id| {
                    let id = id.to_string_lossy();
                    if ytm() {
                        is_youtube_music_app(&id)
                    } else {
                        is_spotify_app(&id)
                    }
                })
            })
    }

    // ── Reading ───────────────────────────────────────────────────────────────

    fn read_and_emit(app: &AppHandle, generation: u64, session: Option<&Session>) {
        let read = session.and_then(|s| smtc::read_snapshot(s).ok());
        let volume = read.as_ref().and_then(|_| spotify_volume());
        let now = smtc::now_ms();
        let Some((state, props)) = CONTROLLER.update_if_current(generation, |s| {
            let props = match read {
                Some((snap, props)) => {
                    let track =
                        windows_track(&snap.title, &snap.artist, &snap.album, snap.duration);
                    s.running = true;
                    s.installed = true;
                    s.playing = snap.playing && track.is_some();
                    s.track = track;
                    // The position was true when Windows last updated it; while
                    // playing, the page runs it on from there.
                    let at = smtc::anchor_position_at(snap.updated_at, now);
                    s.anchor(snap.position, at);
                    s.shuffle = snap.shuffle;
                    s.repeat = snap.repeat;
                    if let Some(v) = volume {
                        s.volume = v;
                    }
                    Some(props)
                }
                None => {
                    s.running = false;
                    s.installed = installed();
                    s.clear(now);
                    None
                }
            };
            (s.clone(), props)
        }) else {
            return;
        };
        emit_state(app, &state);
        if let (Some(props), Some(track)) = (props, state.track.as_ref()) {
            artwork(app, track, &props);
        }
    }

    // ── Artwork ───────────────────────────────────────────────────────────────

    /// The track's cover, as a data URL (the page may not load anything
    /// remote). Read once per track; Spotify sometimes adds the thumbnail a
    /// moment after the title, and the next event brings it then.
    fn artwork(app: &AppHandle, track: &Track, props: &MediaProperties) {
        use tauri::Emitter;
        let Some(key) = track.art_url.clone() else {
            return;
        };
        let cached = ART
            .lock()
            .unwrap()
            .iter()
            .find(|(k, _)| *k == key)
            .map(|(_, d)| d.clone());
        let data = match cached {
            Some(data) => data,
            None => {
                let Some(data) = smtc::thumbnail_data_url(props) else {
                    return;
                };
                let mut art = ART.lock().unwrap();
                art.push_back((key.clone(), data.clone()));
                while art.len() > 12 {
                    art.pop_front();
                }
                data
            }
        };
        let _ = app.emit_to(
            crate::island::WINDOW_LABEL,
            ARTWORK_EVENT,
            Artwork {
                art_url: key,
                data_url: data,
            },
        );
    }

    // ── Volume: Spotify in the Windows mixer ──────────────────────────────────

    /// Spotify's audio sessions on the default output.
    fn spotify_audio() -> Vec<ISimpleAudioVolume> {
        smtc::com();
        let mut out = Vec::new();
        unsafe {
            let Ok(devices) =
                CoCreateInstance::<_, IMMDeviceEnumerator>(&MMDeviceEnumerator, None, CLSCTX_ALL)
            else {
                return out;
            };
            let Ok(device) = devices.GetDefaultAudioEndpoint(eRender, eMultimedia) else {
                return out;
            };
            let Ok(manager) = device.Activate::<IAudioSessionManager2>(CLSCTX_ALL, None) else {
                return out;
            };
            let Ok(sessions) = manager.GetSessionEnumerator() else {
                return out;
            };
            for i in 0..sessions.GetCount().unwrap_or(0) {
                let Ok(control) = sessions.GetSession(i) else {
                    continue;
                };
                let Ok(control) = control.cast::<IAudioSessionControl2>() else {
                    continue;
                };
                let pid = control.GetProcessId().unwrap_or(0);
                if pid != 0 && is_spotify_process(pid) {
                    if let Ok(volume) = control.cast::<ISimpleAudioVolume>() {
                        out.push(volume);
                    }
                }
            }
        }
        out
    }

    fn is_spotify_process(pid: u32) -> bool {
        unsafe {
            let Ok(process) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else {
                return false;
            };
            let mut buf = [0u16; 1024];
            let mut len = buf.len() as u32;
            let named = QueryFullProcessImageNameW(
                process,
                PROCESS_NAME_WIN32,
                windows::core::PWSTR(buf.as_mut_ptr()),
                &mut len,
            );
            let _ = CloseHandle(process);
            if named.is_err() {
                return false;
            }
            let path = String::from_utf16_lossy(&buf[..len as usize]);
            path.rsplit(['\\', '/'])
                .next()
                .is_some_and(|name| name.eq_ignore_ascii_case("spotify.exe"))
        }
    }

    /// 0…100, or None while Spotify has no audio session (nothing played yet).
    fn spotify_volume() -> Option<i32> {
        let level = unsafe { spotify_audio().first()?.GetMasterVolume().ok()? };
        Some((level * 100.0).round().clamp(0.0, 100.0) as i32)
    }

    fn set_spotify_volume(percent: f64) -> bool {
        let level = (percent / 100.0).clamp(0.0, 1.0) as f32;
        let sessions = spotify_audio();
        let mut done = false;
        for volume in &sessions {
            done |= unsafe { volume.SetMasterVolume(level, std::ptr::null()).is_ok() };
        }
        done
    }

    // ── Commands ──────────────────────────────────────────────────────────────

    pub fn refresh(app: &AppHandle) -> Option<PlayerState> {
        CONTROLLER.refresh(
            |generation| {
                let manager = smtc::request_manager().ok();
                let session = manager.as_ref().and_then(find_session);
                read_and_emit(app, generation, session.as_ref());
            },
            Clone::clone,
        )
    }

    pub fn control(app: &AppHandle, action: &str, value: Option<f64>) -> bool {
        let Some(state) = CONTROLLER
            .with_active_state(|s| s.running.then(|| s.clone()))
            .flatten()
        else {
            return false;
        };
        let Some(session) = smtc::request_manager().ok().and_then(|m| find_session(&m)) else {
            return false;
        };
        let v = value.unwrap_or(0.0);
        let seek_to = state
            .track
            .as_ref()
            .map(|t| smtc::clamp_seek_target(v, t.duration));
        let done = match smtc::dispatch_transport(&session, action, seek_to) {
            Some(done) => done,
            None => match action {
                "shuffle" => smtc::asked!(session.TryChangeShuffleActiveAsync(v != 0.0)),
                "repeat" => smtc::asked!(session.TryChangeAutoRepeatModeAsync(if v != 0.0 {
                    MediaPlaybackAutoRepeatMode::List
                } else {
                    MediaPlaybackAutoRepeatMode::None
                })),
                "volume" => set_spotify_volume(v),
                _ => false,
            },
        };
        if !done {
            return false;
        }
        // Show these at once, as the Mac does; the session's events confirm them.
        let optimistic = matches!(action, "seek" | "shuffle" | "repeat" | "volume");
        if optimistic {
            let state = CONTROLLER.with_state(|s| {
                match action {
                    "seek" => {
                        if let Some(target) = seek_to {
                            s.anchor(target, smtc::now_ms());
                        }
                    }
                    "shuffle" => s.shuffle = v != 0.0,
                    "repeat" => s.repeat = v != 0.0,
                    _ => s.volume = v.round().clamp(0.0, 100.0) as i32,
                }
                s.clone()
            });
            emit_state(app, &state);
        }
        true
    }

    // ── Launching ─────────────────────────────────────────────────────────────

    /// The installer's copy, or the Microsoft Store's (its app alias).
    pub fn installed() -> bool {
        // YouTube Music is a web site: nothing to install.
        if ytm() {
            return true;
        }
        let under = |var: &str, rest: &str| {
            std::env::var_os(var).map(|base| PathBuf::from(base).join(rest))
        };
        let desktop = under("APPDATA", r"Spotify\Spotify.exe").is_some_and(|p| p.is_file());
        // An app execution alias is a reparse point that is_file() can't open.
        let store = under("LOCALAPPDATA", r"Microsoft\WindowsApps\Spotify.exe")
            .is_some_and(|p| std::fs::symlink_metadata(p).is_ok());
        desktop || store
    }

    /// Spotify's URI scheme brings it forward, or starts it. Without Spotify,
    /// its download page.
    pub fn open() -> bool {
        if ytm() {
            crate::platform::open_url("https://music.youtube.com");
            return true;
        }
        let running = CONTROLLER.with_state(|s| s.running);
        if running || installed() {
            crate::platform::open_url("spotify:");
            return true;
        }
        crate::platform::open_url(DOWNLOAD_URL);
        false
    }
}

// ── Tests (the pure parts) ────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn titles_and_artists_are_cut_like_the_mac() {
        assert_eq!(short_title("Song - Remastered 2011"), "Song");
        assert_eq!(short_title("Song (Live) [Mono]"), "Song");
        assert_eq!(short_title("(Intro)"), "(Intro)");
        assert_eq!(short_title(""), "");
        assert_eq!(short_title("Plain"), "Plain");
        assert_eq!(short_artist("Artist feat. Someone"), "Artist");
        assert_eq!(short_artist("Artist FT. Someone"), "Artist");
        assert_eq!(short_artist("Solo"), "Solo");
    }

    #[test]
    fn youtube_music_sessions() {
        assert!(is_youtube_music_app(
            "Chrome._crx_cinhimbnkkaeohfgghhklpknlkffjgod"
        ));
        assert!(is_youtube_music_app(
            "Chrome._crx_cinhimbnkkghhklpknlkffjgod"
        ));
        assert!(is_youtube_music_app("com.github.th-ch.youtube-music"));
        assert!(is_youtube_music_app("YouTube Music"));
        assert!(!is_youtube_music_app("Chrome"));
        assert!(!is_youtube_music_app("MSEdge"));
        assert!(!is_youtube_music_app("Spotify.exe"));
    }

    #[test]
    fn the_state_reaches_the_page_in_camel_case() {
        let state = PlayerState {
            running: true,
            installed: true,
            position_at: 7.0,
            track: Some(Track {
                id: "spotify:track:ID1".into(),
                title: "One".into(),
                artist: "Daft Punk, Pharrell Williams".into(),
                album: "Random Access Memories".into(),
                duration: 369.0,
                art_url: Some("https://i.scdn.co/image/abc".into()),
            }),
            ..PlayerState::default()
        };
        let json = serde_json::to_value(&state).unwrap();
        assert_eq!(json["positionAt"], 7.0);
        assert_eq!(json["track"]["artUrl"], "https://i.scdn.co/image/abc");
        assert_eq!(json["track"]["id"], "spotify:track:ID1");
        assert!(json["track"].get("objectPath").is_none());
    }

    #[test]
    fn windows_media_sessions_of_spotify_are_recognised() {
        assert!(is_spotify_app("Spotify.exe"));
        assert!(is_spotify_app(
            "SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify"
        ));
        assert!(!is_spotify_app(
            "Microsoft.ZuneMusic_8wekyb3d8bbwe!Microsoft.ZuneMusic"
        ));
        assert!(!is_spotify_app("chrome.exe"));
    }

    #[test]
    fn windows_tags_become_the_track() {
        let t = windows_track(
            "Song - Remastered 2011",
            "Artist feat. Someone",
            "Album",
            215.0,
        )
        .unwrap();
        assert_eq!(t.title, "Song");
        assert_eq!(t.artist, "Artist");
        assert_eq!(t.album, "Album");
        assert_eq!(t.duration, 215.0);
        assert!(t.id.starts_with("spotify:track:"));
        // The same tags give the same track, and the cover key follows it.
        let again = windows_track(
            "Song - Remastered 2011",
            "Artist feat. Someone",
            "Album",
            215.0,
        )
        .unwrap();
        assert_eq!(t.id, again.id);
        assert_eq!(t.art_url, again.art_url);
        assert_ne!(
            t.id,
            windows_track("Other", "Artist", "Album", 1.0).unwrap().id
        );
        // An ad is a title and nothing else.
        assert!(windows_track("Spotify", "", "", 30.0)
            .unwrap()
            .id
            .starts_with("spotify:ad:"));
        assert_eq!(windows_track("  ", "Artist", "Album", 1.0), None);
    }
}
