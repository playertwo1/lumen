//! Shared Windows System Media Transport Controls (SMTC) helpers used by `music` and `spotify`.

// On non-Windows targets, the cross-platform helpers here are exercised by unit tests
// while `music::win` and `spotify::win` are compiled out.
#![cfg_attr(not(windows), allow(dead_code))]

use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::Mutex;

/// Maximum thumbnail payload size read from an SMTC media session (3 MiB).
pub(crate) const THUMBNAIL_LIMIT: u64 = 3 * 1024 * 1024;

/// Windows SMTC timeline ticks per second (100 ns units).
pub(crate) const TICKS_PER_SEC: f64 = 10_000_000.0;

/// Current wall-clock timestamp in Unix milliseconds.
pub(crate) fn now_ms() -> f64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs_f64() * 1000.0)
        .unwrap_or(0.0)
}

/// Returns `true` when an SMTC thumbnail stream size is non-empty and within `THUMBNAIL_LIMIT`.
pub(crate) fn thumbnail_size_valid(size: u64) -> bool {
    size > 0 && size <= THUMBNAIL_LIMIT
}

/// Clamps a requested seek position (seconds) into `[0.0, max(duration - 1.0, 0.0)]`.
pub(crate) fn clamp_seek_target(seconds: f64, duration: f64) -> f64 {
    seconds.clamp(0.0, (duration - 1.0).max(0.0))
}

/// Converts a timeline start (100 ns ticks) plus a relative seek target (seconds)
/// into the absolute Windows SMTC position in 100 ns ticks.
pub(crate) fn seek_position_ticks(start_ticks: i64, target_secs: f64) -> i64 {
    start_ticks + (target_secs * TICKS_PER_SEC) as i64
}

/// Detects the image MIME type from its leading magic bytes.
pub(crate) fn sniff_image(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        Some("image/jpeg")
    } else if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("image/png")
    } else if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Some("image/webp")
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some("image/gif")
    } else {
        None
    }
}

/// Encodes raw image bytes as a `data:<mime>;base64,...` URL if the image type is recognized.
pub(crate) fn data_url(bytes: &[u8]) -> Option<String> {
    let mime = sniff_image(bytes)?;
    Some(format!(
        "data:{mime};base64,{}",
        crate::claude::base64_for(bytes)
    ))
}

/// Windows durations and timeline positions: 100 ns ticks → seconds.
pub(crate) fn ticks_to_secs(ticks: i64) -> f64 {
    ticks.max(0) as f64 / TICKS_PER_SEC
}

/// A Windows DateTime (100 ns ticks since 1601) → Unix milliseconds. Zero means "never updated".
pub(crate) fn windows_time_to_unix_ms(universal: i64) -> Option<f64> {
    const UNIX_EPOCH_TICKS: i64 = 116_444_736_000_000_000;
    (universal > 0).then(|| (universal - UNIX_EPOCH_TICKS) as f64 / 10_000.0)
}

/// Returns `updated_at` when present and not in the future relative to `now_ms`,
/// otherwise falls back to `now_ms`.
pub(crate) fn anchor_position_at(updated_at: Option<f64>, now_ms: f64) -> f64 {
    updated_at.filter(|&t| t <= now_ms).unwrap_or(now_ms)
}

/// Snapshot of SMTC media, timeline, and playback properties read from a Windows session.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct SessionSnapshot {
    pub(crate) app_id: Option<String>,
    pub(crate) title: String,
    pub(crate) artist: String,
    pub(crate) album: String,
    pub(crate) duration: f64,
    pub(crate) playing: bool,
    pub(crate) position: f64,
    pub(crate) updated_at: Option<f64>,
    pub(crate) shuffle: bool,
    pub(crate) repeat: bool,
}

/// Signals that wake an SMTC listener thread.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Wake {
    /// The bound session's track, playback info, or timeline changed.
    Changed,
    /// A session appeared, disappeared, or the current session changed: rebind.
    Sessions,
    /// Stop the listener loop.
    Stop,
}

/// Coalesced result of draining a burst of `Wake` events.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct WakeBatch {
    pub(crate) rebind: bool,
    pub(crate) stop: bool,
}

impl WakeBatch {
    pub(crate) fn apply(&mut self, wake: Wake) {
        match wake {
            Wake::Changed => {}
            Wake::Sessions => self.rebind = true,
            Wake::Stop => self.stop = true,
        }
    }
}

/// Blocks for the next `Wake` event, then drains any already-queued burst events
/// into a single `WakeBatch`. Sets `stop = true` if the channel is disconnected.
pub(crate) fn drain_wake_burst(rx: &Receiver<Wake>) -> WakeBatch {
    let mut batch = WakeBatch {
        rebind: false,
        stop: false,
    };
    match rx.recv() {
        Ok(first) => batch.apply(first),
        Err(_) => {
            batch.stop = true;
            return batch;
        }
    }
    while let Ok(more) = rx.try_recv() {
        batch.apply(more);
    }
    batch
}

struct ListenerInner<S> {
    /// Bumped on every start and stop so listeners from older generations exit cleanly.
    generation: u64,
    active: bool,
    wake: Option<Sender<Wake>>,
    state: S,
}

/// Generation-tracked listener lifecycle controller shared by SMTC media consumers.
pub(crate) struct ListenerController<S> {
    inner: Mutex<ListenerInner<S>>,
}

impl<S> ListenerController<S> {
    pub(crate) fn new(state: S) -> Self {
        Self {
            inner: Mutex::new(ListenerInner {
                generation: 0,
                active: false,
                wake: None,
                state,
            }),
        }
    }

    /// Returns `true` when the listener is currently active.
    pub(crate) fn is_active(&self) -> bool {
        self.inner.lock().unwrap().active
    }

    /// Returns `true` when the listener is active and still on `generation`.
    pub(crate) fn is_current(&self, generation: u64) -> bool {
        let s = self.inner.lock().unwrap();
        s.active && s.generation == generation
    }

    /// Runs `f` with mutable access to the stored player state.
    pub(crate) fn with_state<R>(&self, f: impl FnOnce(&mut S) -> R) -> R {
        let mut s = self.inner.lock().unwrap();
        f(&mut s.state)
    }

    /// Runs `f` with mutable access to the stored player state only when active.
    pub(crate) fn with_active_state<R>(&self, f: impl FnOnce(&mut S) -> R) -> Option<R> {
        let mut s = self.inner.lock().unwrap();
        s.active.then(|| f(&mut s.state))
    }

    /// Runs `f` with mutable access to the stored player state only when `generation`
    /// is still active and current. Returns `None` for stale generations.
    pub(crate) fn update_if_current<R>(
        &self,
        generation: u64,
        f: impl FnOnce(&mut S) -> R,
    ) -> Option<R> {
        let mut s = self.inner.lock().unwrap();
        (s.active && s.generation == generation).then(|| f(&mut s.state))
    }

    /// Transitions the listener between inactive and active states.
    ///
    /// No-op when `active == on`. Otherwise bumps `generation`, resets state via `reset`,
    /// signals `Wake::Stop` to any previous listener outside the lock, and either spawns
    /// a named listener thread (`on == true`) or invokes `on_stop` (`on == false`).
    pub(crate) fn sync<T, Reset, Spawn, OnStop, OnSpawnErr>(
        &self,
        on: bool,
        thread_name: &str,
        reset: Reset,
        spawn_fn: Spawn,
        on_stop: OnStop,
        on_spawn_err: OnSpawnErr,
    ) where
        Reset: FnOnce(&mut S) -> T,
        Spawn: FnOnce(u64, Sender<Wake>, Receiver<Wake>) + Send + 'static,
        OnStop: FnOnce(T),
        OnSpawnErr: FnOnce(std::io::Error),
    {
        let (tx, rx) = mpsc::channel();
        let (old, generation, snapshot) = {
            let mut s = self.inner.lock().unwrap();
            if s.active == on {
                return;
            }
            s.active = on;
            s.generation += 1;
            let snapshot = reset(&mut s.state);
            let old = s.wake.take();
            if on {
                s.wake = Some(tx.clone());
            }
            (old, s.generation, snapshot)
        };
        if let Some(old) = old {
            let _ = old.send(Wake::Stop);
        }
        if on {
            let spawned = std::thread::Builder::new()
                .name(thread_name.into())
                .spawn(move || spawn_fn(generation, tx, rx));
            if let Err(err) = spawned {
                on_spawn_err(err);
            }
        } else {
            on_stop(snapshot);
        }
    }

    /// Runs a generation-checked refresh outside the lock and returns `extract(&S)`
    /// only if the generation is still active and current afterward.
    pub(crate) fn refresh<R>(
        &self,
        run_refresh: impl FnOnce(u64),
        extract: impl FnOnce(&S) -> R,
    ) -> Option<R> {
        let generation = {
            let s = self.inner.lock().unwrap();
            if !s.active {
                return None;
            }
            s.generation
        };
        run_refresh(generation);
        let s = self.inner.lock().unwrap();
        (s.active && s.generation == generation).then(|| extract(&s.state))
    }
}

#[cfg(windows)]
mod win {
    use std::sync::mpsc::{Receiver, Sender};

    use windows::Foundation::TypedEventHandler;
    use windows::Media::Control::{
        GlobalSystemMediaTransportControlsSession as Session,
        GlobalSystemMediaTransportControlsSessionManager as Manager,
        GlobalSystemMediaTransportControlsSessionMediaProperties as MediaProperties,
        GlobalSystemMediaTransportControlsSessionPlaybackStatus as Status,
    };
    use windows::Media::MediaPlaybackAutoRepeatMode;
    use windows::Storage::Streams::DataReader;
    use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};

    use super::{
        data_url, drain_wake_burst, seek_position_ticks, thumbnail_size_valid, ticks_to_secs,
        windows_time_to_unix_ms, SessionSnapshot, Wake,
    };

    /// Evaluates a WinRT async `bool` control request, returning `false` on any error.
    macro_rules! asked {
        ($op:expr) => {
            $op.and_then(|op| op.get()).unwrap_or(false)
        };
    }

    pub(crate) use asked;

    /// Initializes multithreaded COM on the calling thread. A thread that already
    /// initialized COM in either apartment model keeps it.
    pub(crate) fn com() {
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        }
    }

    /// Ensures COM is initialized and requests the Windows SMTC session manager.
    pub(crate) fn request_manager() -> windows::core::Result<Manager> {
        com();
        Manager::RequestAsync().and_then(|op| op.get())
    }

    /// A media session with its registered WinRT event tokens.
    struct Bound {
        session: Session,
        tokens: [Option<i64>; 3],
    }

    impl Bound {
        fn bind(session: Session, tx: &Sender<Wake>) -> Self {
            let tokens = [
                session.MediaPropertiesChanged(&wake_on(tx)).ok(),
                session.PlaybackInfoChanged(&wake_on(tx)).ok(),
                session.TimelinePropertiesChanged(&wake_on(tx)).ok(),
            ];
            Self { session, tokens }
        }

        fn unbind(self) {
            let [media, playback, timeline] = self.tokens;
            if let Some(t) = media {
                let _ = self.session.RemoveMediaPropertiesChanged(t);
            }
            if let Some(t) = playback {
                let _ = self.session.RemovePlaybackInfoChanged(t);
            }
            if let Some(t) = timeline {
                let _ = self.session.RemoveTimelinePropertiesChanged(t);
            }
        }
    }

    /// Creates a WinRT event handler that sends `Wake::Changed` on the listener channel.
    fn wake_on<A: windows::core::RuntimeType + 'static>(
        tx: &Sender<Wake>,
    ) -> TypedEventHandler<Session, A> {
        let tx = tx.clone();
        TypedEventHandler::new(move |_, _| {
            let _ = tx.send(Wake::Changed);
            Ok(())
        })
    }

    /// Runs the shared SMTC event loop until `is_current()` returns `false` or a `Wake::Stop`
    /// (or channel disconnect) arrives. Preserves exact WinRT teardown order on exit:
    /// unbind session tokens, remove `SessionsChanged`, then remove `CurrentSessionChanged`.
    pub(crate) fn run_listener<IsCurrent, Find, OnSnapshot>(
        log_prefix: &str,
        watch_current_session: bool,
        channel: (Sender<Wake>, Receiver<Wake>),
        mut is_current: IsCurrent,
        mut find_session: Find,
        mut on_snapshot: OnSnapshot,
    ) where
        IsCurrent: FnMut() -> bool,
        Find: FnMut(&Manager) -> Option<Session>,
        OnSnapshot: FnMut(Option<&Session>),
    {
        let (tx, rx) = channel;
        let manager = match request_manager() {
            Ok(m) => m,
            Err(err) => {
                crate::log::line(format!("{log_prefix}: {err}"));
                return;
            }
        };
        let sessions_token = {
            let tx = tx.clone();
            manager
                .SessionsChanged(&TypedEventHandler::new(move |_, _| {
                    let _ = tx.send(Wake::Sessions);
                    Ok(())
                }))
                .ok()
        };
        let current_token = if watch_current_session {
            let tx = tx.clone();
            manager
                .CurrentSessionChanged(&TypedEventHandler::new(move |_, _| {
                    let _ = tx.send(Wake::Sessions);
                    Ok(())
                }))
                .ok()
        } else {
            None
        };

        let mut bound: Option<Bound> = None;
        let mut rebind = true;
        while is_current() {
            if rebind {
                if let Some(b) = bound.take() {
                    b.unbind();
                }
                bound = find_session(&manager).map(|s| Bound::bind(s, &tx));
                rebind = false;
            }
            on_snapshot(bound.as_ref().map(|b| &b.session));

            let batch = drain_wake_burst(&rx);
            if batch.rebind {
                rebind = true;
            }
            if batch.stop {
                break;
            }
        }

        if let Some(b) = bound {
            b.unbind();
        }
        if let Some(t) = sessions_token {
            let _ = manager.RemoveSessionsChanged(t);
        }
        if let Some(t) = current_token {
            let _ = manager.RemoveCurrentSessionChanged(t);
        }
    }

    /// Reads media, timeline, and playback properties from an SMTC session.
    /// Optional fields (`SourceAppUserModelId`, `IsShuffleActive`, `AutoRepeatMode`)
    /// never fail the snapshot read.
    pub(crate) fn read_snapshot(
        session: &Session,
    ) -> windows::core::Result<(SessionSnapshot, MediaProperties)> {
        let props = session.TryGetMediaPropertiesAsync()?.get()?;
        let timeline = session.GetTimelineProperties()?;
        let start = timeline.StartTime()?.Duration;
        let duration = ticks_to_secs(timeline.EndTime()?.Duration - start);
        let title = props.Title()?.to_string_lossy();
        let artist = props.Artist()?.to_string_lossy();
        let album = props.AlbumTitle()?.to_string_lossy();
        let info = session.GetPlaybackInfo()?;
        let snapshot = SessionSnapshot {
            app_id: session
                .SourceAppUserModelId()
                .ok()
                .map(|id| id.to_string_lossy()),
            title,
            artist,
            album,
            duration,
            playing: info.PlaybackStatus()? == Status::Playing,
            position: ticks_to_secs(timeline.Position()?.Duration - start),
            updated_at: windows_time_to_unix_ms(timeline.LastUpdatedTime()?.UniversalTime),
            shuffle: info
                .IsShuffleActive()
                .and_then(|r| r.Value())
                .unwrap_or(false),
            repeat: info
                .AutoRepeatMode()
                .and_then(|r| r.Value())
                .is_ok_and(|mode| mode != MediaPlaybackAutoRepeatMode::None),
        };
        Ok((snapshot, props))
    }

    /// Reads the raw thumbnail bytes from SMTC media properties if non-empty and within limits.
    fn thumbnail(props: &MediaProperties) -> Option<Vec<u8>> {
        let stream = props.Thumbnail().ok()?.OpenReadAsync().ok()?.get().ok()?;
        let size = stream.Size().ok()?;
        if !thumbnail_size_valid(size) {
            return None;
        }
        let reader = DataReader::CreateDataReader(&stream).ok()?;
        let loaded = reader.LoadAsync(size as u32).ok()?.get().ok()?;
        let mut bytes = vec![0u8; loaded as usize];
        reader.ReadBytes(&mut bytes).ok()?;
        Some(bytes)
    }

    /// Reads the SMTC thumbnail from media properties and encodes it as a data URL.
    pub(crate) fn thumbnail_data_url(props: &MediaProperties) -> Option<String> {
        thumbnail(props).as_deref().and_then(data_url)
    }

    /// Dispatches the core SMTC transport actions (`playPause`, `next`, `previous`, `seek`).
    /// Returns `Some(ok)` when handled, or `None` for actions not handled by the core layer.
    /// For `seek` with `seek_target == None`, returns `Some(false)` without invoking
    /// `TryChangePlaybackPositionAsync`.
    pub(crate) fn dispatch_transport(
        session: &Session,
        action: &str,
        seek_target: Option<f64>,
    ) -> Option<bool> {
        match action {
            "playPause" => Some(asked!(session.TryTogglePlayPauseAsync())),
            "next" => Some(asked!(session.TrySkipNextAsync())),
            "previous" => Some(asked!(session.TrySkipPreviousAsync())),
            "seek" => Some(match seek_target {
                Some(target) => match session.GetTimelineProperties().and_then(|t| t.StartTime()) {
                    Ok(start) => asked!(session.TryChangePlaybackPositionAsync(
                        seek_position_ticks(start.Duration, target)
                    )),
                    Err(_) => false,
                },
                None => false,
            }),
            _ => None,
        }
    }
}

#[cfg(windows)]
pub(crate) use win::{
    asked, com, dispatch_transport, read_snapshot, request_manager, run_listener,
    thumbnail_data_url,
};

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;

    #[test]
    fn clamp_seek_target_bounds_to_track_duration_minus_one() {
        assert_eq!(clamp_seek_target(30.0, 180.0), 30.0);
        assert_eq!(clamp_seek_target(-10.0, 180.0), 0.0);
        assert_eq!(clamp_seek_target(180.0, 180.0), 179.0);
        assert_eq!(clamp_seek_target(500.0, 180.0), 179.0);
        assert_eq!(clamp_seek_target(5.0, 0.5), 0.0);
        assert_eq!(clamp_seek_target(5.0, 0.0), 0.0);
        assert_eq!(clamp_seek_target(-2.0, -5.0), 0.0);
    }

    #[test]
    fn seek_position_ticks_adds_offset_to_timeline_start() {
        assert_eq!(seek_position_ticks(0, 0.0), 0);
        assert_eq!(seek_position_ticks(0, 12.5), 125_000_000);
        assert_eq!(seek_position_ticks(50_000_000, 3.25), 82_500_000);
    }

    #[test]
    fn thumbnail_size_valid_checks_zero_and_upper_limit() {
        assert!(!thumbnail_size_valid(0));
        assert!(thumbnail_size_valid(1));
        assert!(thumbnail_size_valid(THUMBNAIL_LIMIT));
        assert!(!thumbnail_size_valid(THUMBNAIL_LIMIT + 1));
    }

    #[test]
    fn drain_wake_burst_coalesces_changed_sessions_and_stop() {
        let (tx, rx) = mpsc::channel();
        tx.send(Wake::Changed).unwrap();
        tx.send(Wake::Changed).unwrap();
        assert_eq!(
            drain_wake_burst(&rx),
            WakeBatch {
                rebind: false,
                stop: false,
            }
        );

        tx.send(Wake::Changed).unwrap();
        tx.send(Wake::Sessions).unwrap();
        tx.send(Wake::Changed).unwrap();
        assert_eq!(
            drain_wake_burst(&rx),
            WakeBatch {
                rebind: true,
                stop: false,
            }
        );

        tx.send(Wake::Sessions).unwrap();
        tx.send(Wake::Stop).unwrap();
        tx.send(Wake::Changed).unwrap();
        assert_eq!(
            drain_wake_burst(&rx),
            WakeBatch {
                rebind: true,
                stop: true,
            }
        );
    }

    #[test]
    fn drain_wake_burst_stops_when_channel_is_disconnected() {
        let (tx, rx) = mpsc::channel::<Wake>();
        drop(tx);
        assert_eq!(
            drain_wake_burst(&rx),
            WakeBatch {
                rebind: false,
                stop: true,
            }
        );
    }

    #[test]
    fn images_are_typed_by_their_bytes() {
        assert_eq!(sniff_image(&[0xFF, 0xD8, 0xFF, 0xE0]), Some("image/jpeg"));
        assert_eq!(sniff_image(b"\x89PNG\r\n\x1a\nrest"), Some("image/png"));
        assert_eq!(sniff_image(b"RIFF\0\0\0\0WEBPVP8 "), Some("image/webp"));
        assert_eq!(sniff_image(b"GIF89a.."), Some("image/gif"));
        assert_eq!(sniff_image(b"<svg xmlns="), None);
        assert_eq!(
            data_url(&[0xFF, 0xD8, 0xFF]).as_deref(),
            Some("data:image/jpeg;base64,/9j/")
        );
    }

    #[test]
    fn windows_times_become_seconds_and_unix_ms() {
        assert_eq!(ticks_to_secs(2_150_000_000), 215.0);
        assert_eq!(ticks_to_secs(-5), 0.0);
        // 2023-11-14T22:13:20Z, as Windows and as Unix counts it.
        assert_eq!(
            windows_time_to_unix_ms(133_444_736_000_000_000),
            Some(1_700_000_000_000.0)
        );
        assert_eq!(windows_time_to_unix_ms(0), None);
    }

    #[test]
    fn anchor_position_at_clamps_future_and_missing_timestamps() {
        assert_eq!(anchor_position_at(Some(950.0), 1000.0), 950.0);
        assert_eq!(anchor_position_at(Some(1000.0), 1000.0), 1000.0);
        assert_eq!(anchor_position_at(Some(1250.0), 1000.0), 1000.0);
        assert_eq!(anchor_position_at(None, 1000.0), 1000.0);
        assert_eq!(anchor_position_at(Some(f64::NAN), 1000.0), 1000.0);
    }

    #[test]
    fn listener_controller_tracks_generations_and_signals_stop() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use std::sync::Arc;

        let ctrl = ListenerController::new(0u32);
        assert!(!ctrl.is_active());
        assert!(!ctrl.is_current(0));
        assert!(ctrl.update_if_current(0, |s| *s = 1).is_none());

        // Stopping when already inactive is a no-op.
        let stop_calls = Arc::new(AtomicUsize::new(0));
        {
            let stop_calls = Arc::clone(&stop_calls);
            ctrl.sync(
                false,
                "test-noop",
                |s| *s,
                |_, _, _| panic!("should not spawn"),
                move |_| {
                    stop_calls.fetch_add(1, Ordering::SeqCst);
                },
                |err| panic!("unexpected spawn error: {err}"),
            );
        }
        assert_eq!(stop_calls.load(Ordering::SeqCst), 0);
        assert!(!ctrl.is_active());

        // Starting bumps generation to 1 and spawns the listener thread.
        let (started_tx, started_rx) = mpsc::channel();
        let (stopped_tx, stopped_rx) = mpsc::channel();
        ctrl.sync(
            true,
            "test-smtc-listener",
            |s| {
                *s = 10;
                *s
            },
            move |gen, _tx, rx| {
                started_tx.send(gen).unwrap();
                let batch = drain_wake_burst(&rx);
                stopped_tx.send(batch.stop).unwrap();
            },
            |_| panic!("should not call on_stop when starting"),
            |err| panic!("unexpected spawn error: {err}"),
        );

        let gen1 = started_rx.recv().unwrap();
        assert_eq!(gen1, 1);
        assert!(ctrl.is_active());
        assert!(ctrl.is_current(1));
        assert!(!ctrl.is_current(0));
        assert!(!ctrl.is_current(2));

        // Duplicate start while already active is a no-op.
        ctrl.sync(
            true,
            "test-smtc-dup",
            |s| *s,
            |_, _, _| panic!("should not spawn when already active"),
            |_| panic!("should not call on_stop"),
            |err| panic!("unexpected spawn error: {err}"),
        );
        assert!(ctrl.is_current(1));

        // Generation-checked updates succeed for current and fail for stale generations.
        assert_eq!(
            ctrl.update_if_current(1, |s| {
                *s = 42;
                *s
            }),
            Some(42)
        );
        assert_eq!(ctrl.update_if_current(0, |s| *s), None);

        // Stopping bumps generation, sends Wake::Stop to the spawned thread, and calls on_stop.
        let mut observed_stop_state = None;
        ctrl.sync(
            false,
            "test-smtc-listener",
            |s| {
                *s = 0;
                *s
            },
            |_, _, _| panic!("should not spawn when stopping"),
            |state| observed_stop_state = Some(state),
            |err| panic!("unexpected spawn error: {err}"),
        );
        assert_eq!(observed_stop_state, Some(0));
        assert!(stopped_rx.recv().unwrap());
        assert!(!ctrl.is_active());
        assert!(!ctrl.is_current(1));
        assert!(!ctrl.is_current(2));
        assert_eq!(ctrl.update_if_current(1, |s| *s), None);
    }

    #[test]
    fn listener_controller_refresh_rejects_inactive_and_stale_generations() {
        let ctrl = ListenerController::new(0u32);

        // Inactive controller returns None without invoking run_refresh.
        let mut ran = false;
        assert_eq!(
            ctrl.refresh(
                |_| {
                    ran = true;
                },
                |s| *s,
            ),
            None
        );
        assert!(!ran);

        // Start controller and verify normal refresh.
        let (started_tx, started_rx) = mpsc::channel();
        ctrl.sync(
            true,
            "test-smtc-refresh",
            |s| {
                *s = 1;
                *s
            },
            move |gen, _tx, rx| {
                started_tx.send(gen).unwrap();
                let _ = drain_wake_burst(&rx);
            },
            |_| {},
            |err| panic!("unexpected spawn error: {err}"),
        );
        let gen = started_rx.recv().unwrap();
        assert_eq!(gen, 1);

        let refreshed = ctrl.refresh(
            |g| {
                assert_eq!(g, 1);
                ctrl.update_if_current(g, |s| *s = 99);
            },
            |s| *s,
        );
        assert_eq!(refreshed, Some(99));

        // If the controller stops mid-refresh, refresh returns None.
        let stale = ctrl.refresh(
            |g| {
                assert_eq!(g, 1);
                ctrl.sync(
                    false,
                    "test-smtc-refresh",
                    |s| {
                        *s = 0;
                        *s
                    },
                    |_, _, _| {},
                    |_| {},
                    |_| {},
                );
            },
            |s| *s,
        );
        assert_eq!(stale, None);
    }
}
