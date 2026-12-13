//! Shared Windows System Media Transport Controls (SMTC) helpers used by `music` and `spotify`.

// On non-Windows targets, the cross-platform helpers here are exercised by unit tests
// while `music::win` and `spotify::win` are compiled out.
#![cfg_attr(not(windows), allow(dead_code))]

use std::sync::mpsc::Receiver;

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

#[cfg(windows)]
mod win {
    use std::sync::mpsc::{Receiver, Sender};

    use windows::Foundation::TypedEventHandler;
    use windows::Media::Control::{
        GlobalSystemMediaTransportControlsSession as Session,
        GlobalSystemMediaTransportControlsSessionManager as Manager,
        GlobalSystemMediaTransportControlsSessionMediaProperties as MediaProperties,
    };
    use windows::Storage::Streams::DataReader;
    use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};

    use super::{drain_wake_burst, seek_position_ticks, thumbnail_size_valid, Wake};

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
    pub(crate) struct Bound {
        pub(crate) session: Session,
        tokens: [Option<i64>; 3],
    }

    impl Bound {
        pub(crate) fn bind(session: Session, tx: &Sender<Wake>) -> Self {
            let tokens = [
                session.MediaPropertiesChanged(&wake_on(tx)).ok(),
                session.PlaybackInfoChanged(&wake_on(tx)).ok(),
                session.TimelinePropertiesChanged(&wake_on(tx)).ok(),
            ];
            Self { session, tokens }
        }

        pub(crate) fn unbind(self) {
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
    pub(crate) fn wake_on<A: windows::core::RuntimeType + 'static>(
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

    /// Reads the raw thumbnail bytes from SMTC media properties if non-empty and within limits.
    pub(crate) fn thumbnail(props: &MediaProperties) -> Option<Vec<u8>> {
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
    asked, com, dispatch_transport, request_manager, run_listener, thumbnail, wake_on, Bound,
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
}
