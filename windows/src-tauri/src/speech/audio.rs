// Sound in: the microphone (or what the computer plays, for the Notetaker)
// turned into 16 kHz mono for the models, the nine bands the pill draws, and
// the WAV files a call is kept in until its transcript is written.
//
// cpal opens the device. On Windows, opening the speakers as an input is
// WASAPI's loopback: what the computer plays. On Linux, PulseAudio (or
// PipeWire's PulseAudio server) lists a "monitor" source for every output.

use std::fs::File;
use std::io::{BufWriter, Read, Seek, SeekFrom, Write};
use std::path::Path;
use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use serde::Serialize;

use super::SAMPLE_RATE;
use crate::flow::logic::bands;

// ── Resampling ────────────────────────────────────────────────────────────────

/// Any rate → 16 kHz, with a windowed-sinc filter (32 taps): clean enough for
/// speech, and a few hundred thousand multiplications a second.
pub struct Resampler {
    /// Input samples per output sample.
    step: f64,
    /// Position of the next output sample, in input samples from `buf[0]`.
    pos: f64,
    buf: Vec<f32>,
    cutoff: f64,
}

const HALF_TAPS: isize = 16;

impl Resampler {
    pub fn new(input_rate: u32) -> Self {
        let step = input_rate as f64 / SAMPLE_RATE as f64;
        Self {
            step,
            pos: HALF_TAPS as f64,
            buf: vec![0.0; HALF_TAPS as usize],
            cutoff: (1.0 / step).min(1.0) * 0.92,
        }
    }

    pub fn process(&mut self, input: &[f32], out: &mut Vec<f32>) {
        if (self.step - 1.0).abs() < 1e-9 {
            out.extend_from_slice(input);
            return;
        }
        self.buf.extend_from_slice(input);
        let fc = self.cutoff;
        while self.pos + (HALF_TAPS as f64) < self.buf.len() as f64 {
            let centre = self.pos.floor() as isize;
            let frac = self.pos - centre as f64;
            let mut acc = 0.0f64;
            let mut norm = 0.0f64;
            for k in (-HALF_TAPS + 1)..=HALF_TAPS {
                let idx = centre + k;
                if idx < 0 || idx as usize >= self.buf.len() {
                    continue;
                }
                let x = k as f64 - frac;
                let sinc = if x.abs() < 1e-9 {
                    1.0
                } else {
                    (std::f64::consts::PI * x * fc).sin() / (std::f64::consts::PI * x * fc)
                };
                // Blackman window over the 32 taps.
                let n = (x + HALF_TAPS as f64) / (2.0 * HALF_TAPS as f64);
                let w = 0.42 - 0.5 * (2.0 * std::f64::consts::PI * n).cos()
                    + 0.08 * (4.0 * std::f64::consts::PI * n).cos();
                let c = sinc * w;
                acc += self.buf[idx as usize] as f64 * c;
                norm += c;
            }
            out.push(if norm.abs() > 1e-9 {
                (acc / norm) as f32
            } else {
                0.0
            });
            self.pos += self.step;
        }
        // Keep what the next samples still need.
        let keep_from = (self.pos.floor() as isize - HALF_TAPS).max(0) as usize;
        if keep_from > 0 {
            self.buf.drain(..keep_from);
            self.pos -= keep_from as f64;
        }
    }

    /// Drains the remaining buffered samples (up to `HALF_TAPS`) with zero padding.
    pub fn flush(&mut self, out: &mut Vec<f32>) {
        if (self.step - 1.0).abs() < 1e-9 || self.buf.len() <= HALF_TAPS as usize {
            return;
        }
        self.process(&[0.0; HALF_TAPS as usize], out);
        self.buf.clear();
        self.buf.resize(HALF_TAPS as usize, 0.0);
        self.pos = HALF_TAPS as f64;
    }
}

// ── The nine bands ────────────────────────────────────────────────────────────

const FFT: usize = 512;

/// The pill's nine dots, from 16 kHz audio: a Hann-windowed FFT every 512
/// samples, each band's power in dB, smoothed a little.
pub struct BandMeter {
    pending: Vec<f32>,
    ranges: Vec<(usize, usize)>,
    pub levels: [f32; bands::COUNT],
}

impl Default for BandMeter {
    fn default() -> Self {
        Self {
            pending: Vec::with_capacity(FFT),
            ranges: bands::bin_ranges(FFT, SAMPLE_RATE as f64, bands::COUNT),
            levels: [0.0; bands::COUNT],
        }
    }
}

impl BandMeter {
    /// Feeds 16 kHz samples; true when the levels changed.
    pub fn feed(&mut self, samples: &[f32]) -> bool {
        let mut changed = false;
        for &s in samples {
            self.pending.push(s);
            if self.pending.len() == FFT {
                self.measure();
                self.pending.clear();
                changed = true;
            }
        }
        changed
    }

    fn measure(&mut self) {
        let mut re = vec![0.0f64; FFT];
        let mut im = vec![0.0f64; FFT];
        for (i, &s) in self.pending.iter().enumerate() {
            let w = 0.5 - 0.5 * (2.0 * std::f64::consts::PI * i as f64 / (FFT - 1) as f64).cos();
            re[i] = s as f64 * w;
        }
        fft(&mut re, &mut im);
        for (b, &(from, to)) in self.ranges.iter().enumerate() {
            let mut power = 0.0;
            for k in from..to {
                power += re[k] * re[k] + im[k] * im[k];
            }
            power /= ((to - from).max(1) * FFT) as f64;
            let db = 10.0 * (power + 1e-12).log10();
            let target = bands::level(db) as f32;
            // Rise fast, fall slower: the dots follow the voice without flickering.
            let k = if target > self.levels[b] { 0.6 } else { 0.25 };
            self.levels[b] += (target - self.levels[b]) * k;
        }
    }
}

/// In-place radix-2 FFT (the length is a power of two).
pub fn fft(re: &mut [f64], im: &mut [f64]) {
    let n = re.len();
    let mut j = 0;
    for i in 1..n {
        let mut bit = n >> 1;
        while j & bit != 0 {
            j ^= bit;
            bit >>= 1;
        }
        j |= bit;
        if i < j {
            re.swap(i, j);
            im.swap(i, j);
        }
    }
    let mut len = 2;
    while len <= n {
        let angle = -2.0 * std::f64::consts::PI / len as f64;
        for start in (0..n).step_by(len) {
            for k in 0..len / 2 {
                let (s, c) = (angle * k as f64).sin_cos();
                let a = start + k;
                let b = a + len / 2;
                let tr = re[b] * c - im[b] * s;
                let ti = re[b] * s + im[b] * c;
                re[b] = re[a] - tr;
                im[b] = im[a] - ti;
                re[a] += tr;
                im[a] += ti;
            }
        }
        len <<= 1;
    }
}

// ── Capture ───────────────────────────────────────────────────────────────────

/// Where the sound comes from.
#[derive(Debug, Clone, PartialEq)]
pub enum Source {
    /// A microphone by name, or the default one.
    Mic(Option<String>),
    /// What the computer plays (loopback / monitor).
    System,
}

/// A microphone the user can pick in Settings.
#[derive(Debug, Clone, Serialize)]
pub struct InputDevice {
    pub name: String,
    pub default: bool,
}

fn device_name(d: &cpal::Device) -> String {
    d.description()
        .map(|desc| desc.name().to_string())
        .unwrap_or_default()
}

fn device_id(d: &cpal::Device) -> String {
    d.id().map(|id| id.to_string()).unwrap_or_default()
}

/// The microphones, the default first. Monitors of outputs are left out.
pub fn input_devices() -> Vec<InputDevice> {
    let host = cpal::default_host();
    let default = host.default_input_device().map(|d| device_name(&d));
    let mut out = Vec::new();
    if let Ok(devices) = host.input_devices() {
        for d in devices {
            let name = device_name(&d);
            if name.is_empty() || is_monitor(&d) || out.iter().any(|x: &InputDevice| x.name == name)
            {
                continue;
            }
            out.push(InputDevice {
                default: Some(&name) == default.as_ref(),
                name,
            });
        }
    }
    out.sort_by_key(|d| !d.default);
    out
}

fn is_monitor(d: &cpal::Device) -> bool {
    let id = device_id(d).to_lowercase();
    let name = device_name(d).to_lowercase();
    id.ends_with(".monitor") || name.starts_with("monitor of")
}

fn open_device(source: &Source) -> Option<cpal::Device> {
    let host = cpal::default_host();
    match source {
        Source::Mic(Some(name)) => host
            .input_devices()
            .ok()
            .and_then(|mut it| it.find(|d| device_name(d) == *name))
            .or_else(|| host.default_input_device()),
        Source::Mic(None) => host.default_input_device(),
        Source::System => system_device(&host),
    }
}

fn system_device(host: &cpal::Host) -> Option<cpal::Device> {
    // WASAPI turns an output opened for input into its loopback.
    host.default_output_device()
}

/// Health of an active [`Capture`] stream, read lock-free by callers.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CaptureHealth {
    /// Stream is open and delivering samples.
    Healthy,
    /// A stream error occurred and the audio thread is attempting a bounded reopen.
    Recovering,
    /// All reopen attempts failed; capture will not deliver further samples.
    Failed,
}

impl CaptureHealth {
    const HEALTHY: u8 = 0;
    const RECOVERING: u8 = 1;
    const FAILED: u8 = 2;

    fn from_u8(v: u8) -> Self {
        match v {
            Self::RECOVERING => Self::Recovering,
            Self::FAILED => Self::Failed,
            _ => Self::Healthy,
        }
    }

    fn as_u8(self) -> u8 {
        match self {
            Self::Healthy => Self::HEALTHY,
            Self::Recovering => Self::RECOVERING,
            Self::Failed => Self::FAILED,
        }
    }
}

/// Internal events routed to the `coucou-audio` thread.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum AudioEvent {
    Stop,
    /// A `cpal` stream error on the given stream generation.
    StreamError(u64),
}

/// Bounded reopen backoff schedule after a stream error (3 attempts, <= 820 ms total).
const REOPEN_BACKOFFS: [Duration; 3] = [
    Duration::from_millis(120),
    Duration::from_millis(250),
    Duration::from_millis(450),
];

/// Maximum number of stream reopens allowed in a single capture session before
/// treating a flapping device as unrecoverably failed.
const MAX_SESSION_REOPENS: u64 = 3;

/// An open input. Dropping it (or `stop`) closes the device.
pub struct Capture {
    stop: Option<mpsc::Sender<AudioEvent>>,
    /// Disconnected once the stream's thread has ended.
    done: Option<mpsc::Receiver<()>>,
    thread: Option<std::thread::JoinHandle<()>>,
    /// Emptied by `stop`: past it, nothing more reaches the sink.
    sink: Arc<Mutex<Option<Sink>>>,
    /// Lock-free stream health state updated by `coucou-audio`.
    health: Arc<AtomicU8>,
}

type Sink = Box<dyn FnMut(&[f32]) + Send>;

/// How long `start` waits for the audio device to open before timing out.
const START_TIMEOUT: Duration = Duration::from_secs(5);

/// How long `stop` waits for the device to close. A driver in trouble (a
/// storm of underruns) can hold it for a minute or more; the caller (the
/// dictation key, the pill) must not hang with it.
const STOP_WAIT: Duration = Duration::from_secs(1);

impl Capture {
    /// Opens `source` and calls `sink` with 16 kHz mono samples from the audio
    /// thread. The stream lives on its own thread (cpal streams can't move).
    pub fn start(
        source: Source,
        sink: impl FnMut(&[f32]) + Send + 'static,
    ) -> Result<Capture, String> {
        Self::start_with_opener(sink, START_TIMEOUT, move |gate, event_tx, stream_gen| {
            open_and_play_stream(&source, gate, event_tx, stream_gen)
        })
    }

    fn start_with_opener<S, F>(
        sink: impl FnMut(&[f32]) + Send + 'static,
        start_timeout: Duration,
        mut open_stream: F,
    ) -> Result<Capture, String>
    where
        F: FnMut(&Arc<Mutex<Option<Sink>>>, &mpsc::Sender<AudioEvent>, u64) -> Result<S, String>
            + Send
            + 'static,
    {
        let (ready_tx, ready_rx) = mpsc::channel::<Result<(), String>>();
        let (event_tx, event_rx) = mpsc::channel::<AudioEvent>();
        let (done_tx, done_rx) = mpsc::channel::<()>();
        let sink: Arc<Mutex<Option<Sink>>> = Arc::new(Mutex::new(Some(Box::new(sink))));
        let health = Arc::new(AtomicU8::new(CaptureHealth::Healthy.as_u8()));
        let gate = sink.clone();
        let thread_health = health.clone();
        let thread_tx = event_tx.clone();
        let thread = std::thread::Builder::new()
            .name("coucou-audio".into())
            .spawn(move || {
                let _done = done_tx;
                let stream = match open_stream(&gate, &thread_tx, 0) {
                    Ok(s) => s,
                    Err(err) => {
                        let _ = ready_tx.send(Err(err));
                        return;
                    }
                };
                if ready_tx.send(Ok(())).is_err() || stop_requested(&event_rx) {
                    return;
                }
                run_capture_loop(
                    event_rx,
                    thread_tx,
                    thread_health,
                    &REOPEN_BACKOFFS,
                    MAX_SESSION_REOPENS,
                    stream,
                    |stream_gen, tx| open_stream(&gate, &tx, stream_gen),
                );
            })
            .map_err(|e| e.to_string())?;
        match ready_rx.recv_timeout(start_timeout) {
            Ok(Ok(())) => Ok(Capture {
                stop: Some(event_tx),
                done: Some(done_rx),
                thread: Some(thread),
                sink,
                health,
            }),
            Ok(Err(err)) => Err(err),
            Err(_) => {
                if let Ok(mut sink) = sink.lock() {
                    *sink = None;
                }
                drop(ready_rx);
                let _ = event_tx.send(AudioEvent::Stop);
                Err("the audio device did not answer".into())
            }
        }
    }

    /// Non-blocking snapshot of the capture stream's health.
    pub fn health(&self) -> CaptureHealth {
        CaptureHealth::from_u8(self.health.load(Ordering::Acquire))
    }

    /// True once a stream error could not be recovered after bounded reopen attempts.
    pub fn has_failed(&self) -> bool {
        self.health() == CaptureHealth::Failed
    }

    /// Signals the audio thread to close the device and flush buffered samples,
    /// giving it `STOP_WAIT` before detaching and clearing the sink.
    pub fn stop(&mut self) {
        if let Some(tx) = self.stop.take() {
            let _ = tx.send(AudioEvent::Stop);
        }
        if let (Some(done), Some(thread)) = (self.done.take(), self.thread.take()) {
            if !wait_or_leave(&done, thread, STOP_WAIT) {
                crate::log::line(
                    "audio: the device did not close within 1 s; left to close on its own",
                );
            }
        }
        if let Ok(mut sink) = self.sink.lock() {
            *sink = None;
        }
    }
}

/// Waits for `delay` while watching `event_rx` for `AudioEvent::Stop` or channel
/// disconnect. Returns `true` if the backoff elapsed normally, `false` if stop arrived.
fn wait_backoff(event_rx: &mpsc::Receiver<AudioEvent>, delay: Duration) -> bool {
    let deadline = Instant::now() + delay;
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return true;
        }
        match event_rx.recv_timeout(remaining) {
            Ok(AudioEvent::Stop) | Err(mpsc::RecvTimeoutError::Disconnected) => return false,
            Ok(AudioEvent::StreamError(_)) => continue,
            Err(mpsc::RecvTimeoutError::Timeout) => return true,
        }
    }
}

/// Checks non-blockingly whether `AudioEvent::Stop` (or disconnect) is already queued.
fn stop_requested(event_rx: &mpsc::Receiver<AudioEvent>) -> bool {
    loop {
        match event_rx.try_recv() {
            Ok(AudioEvent::Stop) | Err(mpsc::TryRecvError::Disconnected) => return true,
            Ok(AudioEvent::StreamError(_)) => continue,
            Err(mpsc::TryRecvError::Empty) => return false,
        }
    }
}

/// Event loop for `coucou-audio`: waits for stop or stream errors, dropping dead
/// streams and attempting bounded reopens with backoff up to `max_reopens` per session.
fn run_capture_loop<S, F>(
    event_rx: mpsc::Receiver<AudioEvent>,
    event_tx: mpsc::Sender<AudioEvent>,
    health: Arc<AtomicU8>,
    backoffs: &[Duration],
    max_reopens: u64,
    initial_stream: S,
    mut open_stream: F,
) where
    F: FnMut(u64, mpsc::Sender<AudioEvent>) -> Result<S, String>,
{
    let mut stream = Some(initial_stream);
    let mut generation: u64 = 0;
    let mut err_count: u64 = 0;

    while let Ok(event) = event_rx.recv() {
        match event {
            AudioEvent::Stop => break,
            AudioEvent::StreamError(stream_gen) => {
                if stream_gen != generation {
                    continue;
                }
                err_count += 1;
                // Drop the dead stream before attempting reopen (or failing) so WASAPI releases it.
                drop(stream.take());
                if err_count > max_reopens {
                    health.store(CaptureHealth::Failed.as_u8(), Ordering::Release);
                    crate::log::line(format!(
                        "audio: reopen_cap_exhausted gen={stream_gen} err_count={err_count} max_reopens={max_reopens}"
                    ));
                    return;
                }
                let started = Instant::now();
                health.store(CaptureHealth::Recovering.as_u8(), Ordering::Release);
                crate::log::line(format!(
                    "audio: stream_error gen={stream_gen} err_count={err_count}"
                ));

                let mut recovered = false;
                for (idx, &delay) in backoffs.iter().enumerate() {
                    let attempt = idx + 1;
                    if !wait_backoff(&event_rx, delay) || stop_requested(&event_rx) {
                        return;
                    }
                    let next_gen = generation + 1;
                    match open_stream(next_gen, event_tx.clone()) {
                        Ok(new_stream) => {
                            generation = next_gen;
                            stream = Some(new_stream);
                            health.store(CaptureHealth::Healthy.as_u8(), Ordering::Release);
                            crate::log::line(format!(
                                "audio: reopen_ok attempt={attempt} err_count={err_count} elapsed_ms={}",
                                started.elapsed().as_millis()
                            ));
                            recovered = true;
                            break;
                        }
                        Err(_) => {
                            crate::log::line(format!(
                                "audio: reopen_retry attempt={attempt}/{} err_count={err_count}",
                                backoffs.len()
                            ));
                        }
                    }
                }
                if !recovered {
                    health.store(CaptureHealth::Failed.as_u8(), Ordering::Release);
                    crate::log::line(format!(
                        "audio: reopen_failed attempts={} err_count={err_count} elapsed_ms={}",
                        backoffs.len(),
                        started.elapsed().as_millis()
                    ));
                    return;
                }
            }
        }
    }
    drop(stream);
}

/// Holds a playing `cpal::Stream` together with its resampler so that dropping
/// the stream (on stop or before a reopen) always stops the callback first and
/// flushes any buffered resampler tail into `gate`.
struct ActiveStream {
    stream: Option<cpal::Stream>,
    resampler: Arc<Mutex<Resampler>>,
    gate: Arc<Mutex<Option<Sink>>>,
}

impl Drop for ActiveStream {
    fn drop(&mut self) {
        drop(self.stream.take());
        let mut tail = Vec::new();
        if let Ok(mut resampler) = self.resampler.lock() {
            resampler.flush(&mut tail);
        }
        if !tail.is_empty() {
            if let Ok(mut sink) = self.gate.lock() {
                if let Some(sink) = sink.as_mut() {
                    sink(&tail);
                }
            }
        }
    }
}

fn open_and_play_stream(
    source: &Source,
    gate: &Arc<Mutex<Option<Sink>>>,
    event_tx: &mpsc::Sender<AudioEvent>,
    generation: u64,
) -> Result<ActiveStream, String> {
    let try_open = |src: &Source| -> Result<ActiveStream, String> {
        let gate_clone = gate.clone();
        let gated = move |samples: &[f32]| {
            if let Ok(mut sink) = gate_clone.lock() {
                if let Some(sink) = sink.as_mut() {
                    sink(samples);
                }
            }
        };
        let (stream, resampler) = build_stream(src, gated, event_tx.clone(), generation)?;
        stream.play().map_err(|e| e.to_string())?;
        Ok(ActiveStream {
            stream: Some(stream),
            resampler,
            gate: gate.clone(),
        })
    };
    match try_open(source) {
        Ok(stream) => Ok(stream),
        Err(err) if matches!(source, Source::Mic(Some(_))) => {
            crate::log::line("audio: named_mic_fallback_default");
            try_open(&Source::Mic(None)).map_err(|_| err)
        }
        Err(err) => Err(err),
    }
}

/// Joins `thread` once `done` disconnects (the thread ended), or leaves it
/// running after `wait`. True when it ended in time.
fn wait_or_leave(
    done: &mpsc::Receiver<()>,
    thread: std::thread::JoinHandle<()>,
    wait: Duration,
) -> bool {
    match done.recv_timeout(wait) {
        Err(mpsc::RecvTimeoutError::Timeout) => false,
        _ => {
            let _ = thread.join();
            true
        }
    }
}

impl Drop for Capture {
    fn drop(&mut self) {
        self.stop();
    }
}

fn build_stream(
    source: &Source,
    mut sink: impl FnMut(&[f32]) + Send + 'static,
    event_tx: mpsc::Sender<AudioEvent>,
    generation: u64,
) -> Result<(cpal::Stream, Arc<Mutex<Resampler>>), String> {
    let device = open_device(source).ok_or("no audio device")?;
    let supported = if *source == Source::System && cfg!(windows) {
        device.default_output_config().map_err(|e| e.to_string())?
    } else {
        device.default_input_config().map_err(|e| e.to_string())?
    };
    let channels = supported.channels().max(1) as usize;
    let rate = supported.sample_rate();
    let format = supported.sample_format();
    // Which device really opened (a chosen mic that vanished falls back to the default).
    crate::log::line(format!(
        "audio: open gen={generation} device={:?} rate={rate} channels={channels} format={format:?}",
        device_name(&device)
    ));
    let config: cpal::StreamConfig = supported.into();
    let resampler = Arc::new(Mutex::new(Resampler::new(rate)));
    let stream_resampler = Arc::clone(&resampler);
    let mut mono: Vec<f32> = Vec::with_capacity(4096);
    let mut out: Vec<f32> = Vec::with_capacity(4096);
    let mut push = move |frame_samples: &mut dyn Iterator<Item = f32>| {
        mono.clear();
        let mut acc = 0.0f32;
        let mut n = 0usize;
        for s in frame_samples {
            acc += s;
            n += 1;
            if n == channels {
                mono.push(acc / channels as f32);
                acc = 0.0;
                n = 0;
            }
        }
        out.clear();
        if let Ok(mut resampler) = stream_resampler.lock() {
            resampler.process(&mono, &mut out);
        }
        if !out.is_empty() {
            sink(&out);
        }
    };
    let err_fn = move |err: cpal::Error| {
        // What the driver said, so a dead microphone can be told apart from a busy one.
        crate::log::line(format!(
            "audio: stream_error_detail gen={generation} err={err}"
        ));
        // Xrun (um soluço de buffer) e DeviceChanged (rota trocada) deixam o fluxo vivo, segundo o
        // cpal. Tratar como fatal derrubava o microfone em toda abertura (SoundWire/CS42L45).
        if matches!(
            err.kind(),
            cpal::ErrorKind::Xrun | cpal::ErrorKind::DeviceChanged
        ) {
            return;
        }
        let _ = event_tx.send(AudioEvent::StreamError(generation));
    };
    let stream = match format {
        cpal::SampleFormat::F32 => device.build_input_stream::<f32, _, _>(
            config,
            move |data: &[f32], _| push(&mut data.iter().copied()),
            err_fn,
            None,
        ),
        cpal::SampleFormat::I16 => device.build_input_stream::<i16, _, _>(
            config,
            move |data: &[i16], _| push(&mut data.iter().map(|&s| s as f32 / 32768.0)),
            err_fn,
            None,
        ),
        cpal::SampleFormat::I32 => device.build_input_stream::<i32, _, _>(
            config,
            move |data: &[i32], _| push(&mut data.iter().map(|&s| s as f32 / 2_147_483_648.0)),
            err_fn,
            None,
        ),
        cpal::SampleFormat::I24 => device.build_input_stream::<cpal::I24, _, _>(
            config,
            move |data: &[cpal::I24], _| {
                push(&mut data.iter().map(|&s| s.inner() as f32 / 8_388_608.0))
            },
            err_fn,
            None,
        ),
        cpal::SampleFormat::U16 => device.build_input_stream::<u16, _, _>(
            config,
            move |data: &[u16], _| push(&mut data.iter().map(|&s| (s as f32 - 32768.0) / 32768.0)),
            err_fn,
            None,
        ),
        other => return Err(format!("unsupported sample format {other:?}")),
    };
    stream.map(|s| (s, resampler)).map_err(|e| e.to_string())
}

// ── A recording in memory ─────────────────────────────────────────────────────

/// What a dictation keeps while you speak: the samples, the pill's bands and
/// the loudest moment (silence is never sent to the model).
#[derive(Default)]
pub struct Take {
    pub samples: Vec<f32>,
    pub meter: BandMeter,
    pub peak: f32,
}

// ── Cutting long audio ────────────────────────────────────────────────────────

/// Long audio in stretches the model takes at once, each cut at the quietest
/// 100 ms near its end. Returns (offset in samples, samples).
pub fn split_for_model(samples: &[f32], rate: u32, max_seconds: f64) -> Vec<(usize, &[f32])> {
    let max = (max_seconds * rate as f64) as usize;
    let window = (rate as usize) / 10;
    let min_tail = (rate as usize) / 2;
    let mut out = Vec::new();
    let mut start = 0;
    while start < samples.len() {
        if samples.len() - start <= max {
            out.push((start, &samples[start..]));
            break;
        }
        // Look for the quietest window in the last 8 s of the stretch, keeping
        // at least 0.5 s in the remainder whenever the cut window allows it.
        let search_from = start + max.saturating_sub(8 * rate as usize);
        let max_cut = (start + max).min(samples.len().saturating_sub(min_tail));
        let use_min_tail = max_cut > start && max_cut >= search_from + window / 2;
        let search_limit = if use_min_tail {
            (max_cut + window / 2).min(start + max)
        } else {
            start + max
        };
        let mut best = if use_min_tail { max_cut } else { start + max };
        let mut best_energy = f64::MAX;
        let mut at = search_from;
        while at + window <= search_limit {
            let e: f64 = samples[at..at + window]
                .iter()
                .map(|&s| (s as f64) * (s as f64))
                .sum();
            if e < best_energy {
                best_energy = e;
                best = at + window / 2;
            }
            at += window / 2;
        }
        out.push((start, &samples[start..best]));
        start = best;
    }
    out
}

// ── WAV files ─────────────────────────────────────────────────────────────────

/// A 16 kHz mono 16-bit WAV written as the samples come in.
pub struct WavWriter {
    out: BufWriter<File>,
    samples: u32,
}

impl WavWriter {
    pub fn create(path: &Path) -> std::io::Result<WavWriter> {
        let mut out = BufWriter::new(File::create(path)?);
        write_header(&mut out, 0)?;
        Ok(WavWriter { out, samples: 0 })
    }

    pub fn write(&mut self, samples: &[f32]) -> std::io::Result<()> {
        for &s in samples {
            let v = (s.clamp(-1.0, 1.0) * 32767.0) as i16;
            self.out.write_all(&v.to_le_bytes())?;
        }
        self.samples = self.samples.saturating_add(samples.len() as u32);
        Ok(())
    }

    /// Writes the sizes into the header and closes the file.
    pub fn finish(mut self) -> std::io::Result<()> {
        self.out.flush()?;
        let mut file = self.out.into_inner().map_err(|e| e.into_error())?;
        file.seek(SeekFrom::Start(0))?;
        write_header(&mut file, self.samples)?;
        file.flush()
    }
}

fn write_header(out: &mut impl Write, samples: u32) -> std::io::Result<()> {
    let data = samples.saturating_mul(2);
    out.write_all(b"RIFF")?;
    out.write_all(&(36u32.saturating_add(data)).to_le_bytes())?;
    out.write_all(b"WAVEfmt ")?;
    out.write_all(&16u32.to_le_bytes())?;
    out.write_all(&1u16.to_le_bytes())?; // PCM
    out.write_all(&1u16.to_le_bytes())?; // mono
    out.write_all(&SAMPLE_RATE.to_le_bytes())?;
    out.write_all(&(SAMPLE_RATE * 2).to_le_bytes())?;
    out.write_all(&2u16.to_le_bytes())?;
    out.write_all(&16u16.to_le_bytes())?;
    out.write_all(b"data")?;
    out.write_all(&data.to_le_bytes())
}

/// Wraps raw 16 kHz mono 16-bit little-endian PCM bytes in a 44-byte WAV header.
pub fn pcm16_to_wav(pcm: &[u8]) -> Vec<u8> {
    let aligned_len = pcm.len() & !1;
    let samples = u32::try_from(aligned_len / 2).unwrap_or(u32::MAX);
    let mut wav = Vec::with_capacity(44 + aligned_len);
    let _ = write_header(&mut wav, samples);
    wav.extend_from_slice(&pcm[..aligned_len]);
    wav
}

/// Reads a WAV written by `WavWriter` (or cut short by a crash: the data runs
/// to the end of the file whatever the header says).
pub fn read_wav(path: &Path) -> std::io::Result<Vec<f32>> {
    let mut bytes = Vec::new();
    File::open(path)?.read_to_end(&mut bytes)?;
    if bytes.len() < 44 || &bytes[0..4] != b"RIFF" {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "not a WAV file",
        ));
    }
    Ok(bytes[44..]
        .as_chunks::<2>()
        .0
        .iter()
        .map(|b| i16::from_le_bytes([b[0], b[1]]) as f32 / 32768.0)
        .collect())
}

// ── Melhorar gravações baixas ─────────────────────────────────────────────
// Política local e pura, usada só pelo ditado (prévia e transcrição final) quando
// a preferência `boost_quiet` está ligada. Nunca toca o áudio de gravações,
// reuniões, voz de agente nem o medidor do microfone.

/// Ganho máximo: +20 dB.
pub const BOOST_MAX_GAIN: f32 = 10.0;
/// Teto de pico: -3 dBFS.
pub const BOOST_CEILING: f32 = 0.707_945_8;
/// Nível-alvo da voz (RMS, ~ -20 dBFS).
const BOOST_TARGET_RMS: f32 = 0.1;
/// Voz que já passa deste RMS (~ -26 dBFS) não é amplificada.
const BOOST_LOUD_RMS: f32 = 0.05;
/// Quadro abaixo deste RMS (~ -50 dBFS) é silêncio/ruído de fundo.
pub const BOOST_FLOOR_RMS: f32 = 0.003;
/// Quadros de 20 ms; é preciso ao menos 160 ms de voz para contar como fala.
const BOOST_FRAME: usize = (SAMPLE_RATE as usize) / 50;
const BOOST_MIN_VOICE_FRAMES: usize = 8;
/// Ganhos abaixo disto não valem a mudança.
const BOOST_MIN_GAIN: f32 = 1.12;

/// O ganho que eleva a voz baixa, ou `None` quando não há o que fazer:
/// entrada vazia, com NaN/infinito, silêncio, só um pico isolado ou voz que já é alta.
/// Usa o percentil 95 do RMS dos quadros com voz (não o pico), então um clique não conta.
pub fn quiet_voice_gain(samples: &[f32]) -> Option<f32> {
    if samples.len() < BOOST_FRAME || samples.iter().any(|s| !s.is_finite()) {
        return None;
    }
    let mut rms: Vec<f32> = Vec::new();
    let mut peaks: Vec<f32> = Vec::new();
    for frame in samples.as_chunks::<BOOST_FRAME>().0 {
        let level = (frame.iter().map(|s| s * s).sum::<f32>() / frame.len() as f32).sqrt();
        if level >= BOOST_FLOOR_RMS {
            rms.push(level);
            peaks.extend(frame.iter().map(|s| s.abs()));
        }
    }
    if rms.len() < BOOST_MIN_VOICE_FRAMES {
        return None;
    }
    let voice_idx = (rms.len() - 1) * 95 / 100;
    let voice = *rms.select_nth_unstable_by(voice_idx, f32::total_cmp).1;
    if voice >= BOOST_LOUD_RMS {
        return None;
    }
    // O pico robusto (percentil 99,9) da voz limita o ganho antes do limitador.
    let peak_idx = (peaks.len() - 1) * 999 / 1000;
    let peak = peaks
        .select_nth_unstable_by(peak_idx, f32::total_cmp)
        .1
        .max(1e-6);
    let gain = (BOOST_TARGET_RMS / voice)
        .min(BOOST_MAX_GAIN)
        .min(BOOST_CEILING / peak);
    (gain >= BOOST_MIN_GAIN).then_some(gain)
}

/// Aplica o ganho com um limitador suave: nenhuma amostra passa do teto e o tamanho não muda.
pub fn apply_gain(samples: &[f32], gain: f32) -> Vec<f32> {
    const KNEE: f32 = 0.5;
    let gain = gain.clamp(1.0, BOOST_MAX_GAIN);
    samples
        .iter()
        .map(|&s| {
            if !s.is_finite() {
                return 0.0;
            }
            let x = s * gain;
            let a = x.abs();
            if a <= KNEE {
                x
            } else {
                let span = BOOST_CEILING - KNEE;
                x.signum() * (KNEE + span * ((a - KNEE) / span).tanh()).min(BOOST_CEILING)
            }
        })
        .collect()
}

/// A política inteira para um trecho completo (transcrição final). Sem o que fazer, devolve cópia idêntica.
pub fn boost_quiet_voice(samples: &[f32]) -> Vec<f32> {
    match quiet_voice_gain(samples) {
        Some(gain) => apply_gain(samples, gain),
        None => samples.to_vec(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn quiet_tone(amp: f32, seconds: f32) -> Vec<f32> {
        let n = (SAMPLE_RATE as f32 * seconds) as usize;
        (0..n).map(|i| amp * (i as f32 * 0.17).sin()).collect()
    }
    fn peak(s: &[f32]) -> f32 {
        s.iter().fold(0.0, |m, x| m.max(x.abs()))
    }

    #[test]
    fn quiet_voice_is_raised_within_the_ceiling() {
        let input = quiet_tone(0.02, 1.0);
        let out = boost_quiet_voice(&input);
        assert_eq!(out.len(), input.len());
        assert!(peak(&out) > peak(&input) * 5.0);
        assert!(peak(&out) <= BOOST_CEILING);
        assert!(quiet_voice_gain(&input).unwrap() <= BOOST_MAX_GAIN);
    }

    #[test]
    fn normal_audio_is_left_alone() {
        let input = quiet_tone(0.5, 1.0);
        assert_eq!(quiet_voice_gain(&input), None);
        assert_eq!(boost_quiet_voice(&input), input);
    }

    #[test]
    fn silence_and_noise_floor_are_left_alone() {
        assert_eq!(boost_quiet_voice(&vec![0.0; 16_000]), vec![0.0; 16_000]);
        let hiss = quiet_tone(0.001, 1.0);
        assert_eq!(boost_quiet_voice(&hiss), hiss);
    }

    #[test]
    fn empty_and_invalid_input_pass_through() {
        assert!(boost_quiet_voice(&[]).is_empty());
        let mut bad = quiet_tone(0.02, 1.0);
        bad[100] = f32::NAN;
        assert_eq!(quiet_voice_gain(&bad), None);
        bad[100] = f32::INFINITY;
        assert_eq!(quiet_voice_gain(&bad), None);
    }

    #[test]
    fn an_isolated_spike_is_not_voice() {
        let mut input = vec![0.0005; 16_000];
        input[8_000] = 0.9;
        assert_eq!(quiet_voice_gain(&input), None);
        assert_eq!(boost_quiet_voice(&input), input);
    }

    #[test]
    fn boosting_never_clips_even_with_peaks_inside_quiet_speech() {
        let mut input = quiet_tone(0.02, 1.0);
        input[4_000] = 0.6;
        input[9_000] = -0.95;
        let out = boost_quiet_voice(&input);
        assert!(out.iter().all(|s| s.abs() <= BOOST_CEILING));
        let forced = apply_gain(&quiet_tone(0.9, 0.5), BOOST_MAX_GAIN);
        assert!(forced.iter().all(|s| s.abs() <= BOOST_CEILING));
    }

    #[test]
    fn the_gain_is_stable_for_the_same_voice() {
        let a = quiet_voice_gain(&quiet_tone(0.02, 1.0)).unwrap();
        let b = quiet_voice_gain(&quiet_tone(0.02, 2.0)).unwrap();
        assert!((a - b).abs() / a < 0.02);
    }

    #[test]
    fn select_nth_percentile_matches_full_sort_reference() {
        fn reference_gain(samples: &[f32]) -> Option<f32> {
            if samples.len() < BOOST_FRAME || samples.iter().any(|s| !s.is_finite()) {
                return None;
            }
            let mut rms = Vec::new();
            let mut peaks = Vec::new();
            for frame in samples.as_chunks::<BOOST_FRAME>().0 {
                let level = (frame.iter().map(|s| s * s).sum::<f32>() / frame.len() as f32).sqrt();
                if level >= BOOST_FLOOR_RMS {
                    rms.push(level);
                    peaks.extend(frame.iter().map(|s| s.abs()));
                }
            }
            if rms.len() < BOOST_MIN_VOICE_FRAMES {
                return None;
            }
            rms.sort_by(f32::total_cmp);
            peaks.sort_by(f32::total_cmp);
            let voice = rms[(rms.len() - 1) * 95 / 100];
            if voice >= BOOST_LOUD_RMS {
                return None;
            }
            let peak = peaks[(peaks.len() - 1) * 999 / 1000].max(1e-6);
            let gain = (BOOST_TARGET_RMS / voice)
                .min(BOOST_MAX_GAIN)
                .min(BOOST_CEILING / peak);
            (gain >= BOOST_MIN_GAIN).then_some(gain)
        }

        let mut spiky = quiet_tone(0.02, 1.5);
        spiky[4_000] = 0.45;
        spiky[9_000] = -0.82;
        spiky[15_000] = 0.61;

        let mut mixed = quiet_tone(0.015, 0.5);
        mixed.extend(vec![0.0; 4_000]);
        mixed.extend(quiet_tone(0.03, 0.5));

        for case in [
            quiet_tone(0.02, 1.0),
            quiet_tone(0.01, 2.0),
            quiet_tone(0.5, 1.0),
            spiky,
            mixed,
        ] {
            assert_eq!(quiet_voice_gain(&case), reference_gain(&case));
        }
    }

    #[test]
    fn a_device_that_hangs_on_close_does_not_hold_the_caller() {
        let (done_tx, done_rx) = mpsc::channel::<()>();
        let hung = std::thread::spawn(move || {
            let _done = done_tx;
            std::thread::sleep(Duration::from_secs(3));
        });
        let started = std::time::Instant::now();
        assert!(!wait_or_leave(&done_rx, hung, Duration::from_millis(100)));
        assert!(started.elapsed() < Duration::from_secs(1));

        let (done_tx, done_rx) = mpsc::channel::<()>();
        let quick = std::thread::spawn(move || drop(done_tx));
        assert!(wait_or_leave(&done_rx, quick, Duration::from_secs(1)));
    }

    /// A temporary file, removed when dropped.
    struct TempFile(std::path::PathBuf);

    impl Drop for TempFile {
        fn drop(&mut self) {
            let _ = std::fs::remove_file(&self.0);
        }
    }

    fn tone(freq: f64, rate: u32, seconds: f64) -> Vec<f32> {
        (0..(rate as f64 * seconds) as usize)
            .map(|i| {
                (2.0 * std::f64::consts::PI * freq * i as f64 / rate as f64).sin() as f32 * 0.5
            })
            .collect()
    }

    #[test]
    fn resampling_keeps_the_length_and_the_tone() {
        let input = tone(440.0, 48_000, 1.0);
        let mut r = Resampler::new(48_000);
        let mut out = Vec::new();
        for chunk in input.chunks(480) {
            r.process(chunk, &mut out);
        }
        assert!(
            (out.len() as i64 - 16_000).abs() < 40,
            "{} samples",
            out.len()
        );
        // Zero crossings of a 440 Hz tone over the middle half second.
        let mid = &out[4000..12000];
        let crossings = mid.windows(2).filter(|w| w[0] <= 0.0 && w[1] > 0.0).count();
        assert!((crossings as i64 - 220).abs() <= 2, "{crossings}");
        let peak = mid.iter().fold(0.0f32, |m, &s| m.max(s.abs()));
        assert!((peak - 0.5).abs() < 0.05, "{peak}");
    }

    #[test]
    fn a_low_note_and_a_high_note_light_different_dots() {
        let mut low = BandMeter::default();
        low.feed(&tone(150.0, 16_000, 0.5));
        let mut high = BandMeter::default();
        high.feed(&tone(5000.0, 16_000, 0.5));
        let argmax = |l: &[f32; 9]| {
            l.iter()
                .enumerate()
                .max_by(|a, b| a.1.partial_cmp(b.1).unwrap())
                .unwrap()
                .0
        };
        assert!(argmax(&low.levels) <= 1);
        assert!(argmax(&high.levels) >= 7);
        let mut silent = BandMeter::default();
        silent.feed(&vec![0.0; 8000]);
        assert!(silent.levels.iter().all(|&v| v < 0.01));
    }

    #[test]
    fn long_audio_is_cut_in_the_quiet() {
        let rate = 16_000;
        let mut samples = tone(300.0, rate, 25.0);
        samples.extend(vec![0.0; rate as usize]); // a pause from 25 s to 26 s
        samples.extend(tone(300.0, rate, 20.0));
        let parts = split_for_model(&samples, rate, 28.0);
        assert_eq!(parts.len(), 2);
        let cut = parts[1].0 as f64 / rate as f64;
        assert!((25.0..=26.0).contains(&cut), "cut at {cut}");
        assert_eq!(
            parts.iter().map(|p| p.1.len()).sum::<usize>(),
            samples.len()
        );
        assert_eq!(split_for_model(&samples[..1000], rate, 28.0).len(), 1);
    }

    #[test]
    fn resampler_flush_drains_buffered_tail_samples() {
        let mut input = vec![0.0f32; 480];
        input.extend(vec![0.5f32; 15]);
        let mut r = Resampler::new(48_000);
        let mut out = Vec::new();
        r.process(&input, &mut out);
        let before_flush = out.len();
        let before_tail_peak = out[before_flush.saturating_sub(8)..]
            .iter()
            .fold(0.0f32, |m, &s| m.max(s.abs()));
        r.flush(&mut out);
        assert!(
            out.len() > before_flush,
            "flush should emit buffered tail samples"
        );
        let flushed_peak = out[before_flush..]
            .iter()
            .fold(0.0f32, |m, &s| m.max(s.abs()));
        assert!(
            flushed_peak > 0.2 && flushed_peak > before_tail_peak,
            "flushed tail should preserve final signal (before={before_tail_peak}, flushed={flushed_peak})"
        );
        let after_first = out.len();
        r.flush(&mut out);
        assert_eq!(out.len(), after_first, "second flush should be a no-op");
    }

    #[test]
    fn split_for_model_keeps_at_least_half_second_tail_on_28_2s_audio() {
        let rate = 16_000;
        let mut samples = tone(300.0, rate, 27.9);
        samples.extend(vec![0.0; (rate as usize) / 10]); // quiet window right at 28.0 s
        samples.extend(tone(300.0, rate, 0.2)); // 28.2 s total
        let parts = split_for_model(&samples, rate, 28.0);
        assert_eq!(parts.len(), 2);
        assert!(
            parts[1].1.len() >= (rate as usize) / 2,
            "trailing chunk too short: {} samples",
            parts[1].1.len()
        );
        assert!(parts[0].1.len() <= (28.0 * rate as f64) as usize);
        assert_eq!(
            parts.iter().map(|p| p.1.len()).sum::<usize>(),
            samples.len()
        );
    }

    #[test]
    fn a_wav_reads_back_what_was_written() {
        let path = std::env::temp_dir().join(format!("coucou-wav-{}.wav", std::process::id()));
        let _cleanup = TempFile(path.clone());
        let mut w = WavWriter::create(&path).unwrap();
        w.write(&[0.0, 0.5, -0.5, 1.0]).unwrap();
        w.finish().unwrap();
        let back = read_wav(&path).unwrap();
        assert_eq!(back.len(), 4);
        assert!((back[1] - 0.5).abs() < 1e-3 && (back[2] + 0.5).abs() < 1e-3);
        let bytes = std::fs::read(&path).unwrap();
        assert_eq!(
            u32::from_le_bytes([bytes[40], bytes[41], bytes[42], bytes[43]]),
            8
        );
    }

    struct FakeStream {
        drops: Arc<std::sync::atomic::AtomicUsize>,
    }

    impl Drop for FakeStream {
        fn drop(&mut self) {
            self.drops.fetch_add(1, Ordering::SeqCst);
        }
    }

    #[test]
    fn stream_error_drops_dead_stream_and_reopens_to_same_sink() {
        use std::sync::atomic::AtomicUsize;

        let (event_tx, event_rx) = mpsc::channel::<AudioEvent>();
        let health = Arc::new(AtomicU8::new(CaptureHealth::Healthy.as_u8()));
        let drops = Arc::new(AtomicUsize::new(0));
        let sink = Arc::new(Mutex::new(Vec::<f32>::new()));
        let attempts = Arc::new(AtomicUsize::new(0));

        // Initial stream delivers pre-error samples.
        sink.lock().unwrap().extend_from_slice(&[0.1, 0.2]);
        let initial = FakeStream {
            drops: drops.clone(),
        };

        let thread_tx = event_tx.clone();
        let thread_health = health.clone();
        let thread_drops = drops.clone();
        let thread_sink = sink.clone();
        let thread_attempts = attempts.clone();
        let backoffs = [
            Duration::from_millis(5),
            Duration::from_millis(5),
            Duration::from_millis(5),
        ];

        let handle = std::thread::spawn(move || {
            run_capture_loop(
                event_rx,
                thread_tx,
                thread_health,
                &backoffs,
                MAX_SESSION_REOPENS,
                initial,
                move |_gen, _tx| {
                    let n = thread_attempts.fetch_add(1, Ordering::SeqCst) + 1;
                    // First reopen fails (device still switching), second succeeds.
                    if n == 1 {
                        return Err("device busy".into());
                    }
                    // New stream resumes writing to the same sink.
                    thread_sink.lock().unwrap().extend_from_slice(&[0.3, 0.4]);
                    Ok(FakeStream {
                        drops: thread_drops.clone(),
                    })
                },
            );
        });

        // Simulate a stream error on generation 0.
        event_tx.send(AudioEvent::StreamError(0)).unwrap();

        // Wait until the stream reopens, delivers new samples and is marked healthy again. The
        // fake writes its samples inside `open`, before the loop flips the health back, so
        // waiting on the samples alone races with that flip.
        let deadline = Instant::now() + Duration::from_secs(5);
        while (sink.lock().unwrap().len() < 4
            || CaptureHealth::from_u8(health.load(Ordering::Acquire)) != CaptureHealth::Healthy)
            && Instant::now() < deadline
        {
            std::thread::sleep(Duration::from_millis(5));
        }

        assert_eq!(
            drops.load(Ordering::SeqCst),
            1,
            "dead stream must be dropped before reopen"
        );
        assert_eq!(attempts.load(Ordering::SeqCst), 2);
        assert_eq!(
            CaptureHealth::from_u8(health.load(Ordering::Acquire)),
            CaptureHealth::Healthy
        );
        assert_eq!(*sink.lock().unwrap(), vec![0.1, 0.2, 0.3, 0.4]);

        event_tx.send(AudioEvent::Stop).unwrap();
        handle.join().unwrap();
        assert_eq!(
            drops.load(Ordering::SeqCst),
            2,
            "reopened stream dropped on stop"
        );
    }

    #[test]
    fn stream_error_marks_failed_after_bounded_reopen_exhaustion() {
        use std::sync::atomic::AtomicUsize;

        let (event_tx, event_rx) = mpsc::channel::<AudioEvent>();
        let health = Arc::new(AtomicU8::new(CaptureHealth::Healthy.as_u8()));
        let drops = Arc::new(AtomicUsize::new(0));
        let attempts = Arc::new(AtomicUsize::new(0));

        let initial = FakeStream {
            drops: drops.clone(),
        };
        let thread_tx = event_tx.clone();
        let thread_health = health.clone();
        let thread_attempts = attempts.clone();
        let backoffs = [
            Duration::from_millis(5),
            Duration::from_millis(5),
            Duration::from_millis(5),
        ];

        let handle = std::thread::spawn(move || {
            run_capture_loop(
                event_rx,
                thread_tx,
                thread_health,
                &backoffs,
                MAX_SESSION_REOPENS,
                initial,
                move |_gen, _tx| {
                    thread_attempts.fetch_add(1, Ordering::SeqCst);
                    Err("no audio device".into())
                },
            );
        });

        event_tx.send(AudioEvent::StreamError(0)).unwrap();
        handle.join().unwrap();

        assert_eq!(drops.load(Ordering::SeqCst), 1);
        assert_eq!(attempts.load(Ordering::SeqCst), 3);
        assert_eq!(
            CaptureHealth::from_u8(health.load(Ordering::Acquire)),
            CaptureHealth::Failed
        );
    }

    #[test]
    fn stale_stream_error_from_previous_generation_is_ignored() {
        use std::sync::atomic::AtomicUsize;

        let (event_tx, event_rx) = mpsc::channel::<AudioEvent>();
        let health = Arc::new(AtomicU8::new(CaptureHealth::Healthy.as_u8()));
        let drops = Arc::new(AtomicUsize::new(0));
        let attempts = Arc::new(AtomicUsize::new(0));

        let initial = FakeStream {
            drops: drops.clone(),
        };
        let thread_tx = event_tx.clone();
        let thread_health = health.clone();
        let thread_drops = drops.clone();
        let thread_attempts = attempts.clone();
        let backoffs = [Duration::from_millis(5)];

        let handle = std::thread::spawn(move || {
            run_capture_loop(
                event_rx,
                thread_tx,
                thread_health,
                &backoffs,
                MAX_SESSION_REOPENS,
                initial,
                move |_gen, _tx| {
                    thread_attempts.fetch_add(1, Ordering::SeqCst);
                    Ok(FakeStream {
                        drops: thread_drops.clone(),
                    })
                },
            );
        });

        // First error on gen 0 reopens to gen 1.
        event_tx.send(AudioEvent::StreamError(0)).unwrap();
        let deadline = Instant::now() + Duration::from_secs(5);
        while (attempts.load(Ordering::SeqCst) < 1
            || CaptureHealth::from_u8(health.load(Ordering::Acquire)) != CaptureHealth::Healthy)
            && Instant::now() < deadline
        {
            std::thread::sleep(Duration::from_millis(5));
        }
        // Stale error from gen 0 must be ignored; sending Stop right after ensures
        // the FIFO channel processes the stale error before the loop exits.
        event_tx.send(AudioEvent::StreamError(0)).unwrap();
        event_tx.send(AudioEvent::Stop).unwrap();
        handle.join().unwrap();

        assert_eq!(attempts.load(Ordering::SeqCst), 1);
        assert_eq!(
            CaptureHealth::from_u8(health.load(Ordering::Acquire)),
            CaptureHealth::Healthy
        );
    }

    #[test]
    fn stop_interrupts_reopen_backoff_immediately() {
        use std::sync::atomic::AtomicUsize;

        let (event_tx, event_rx) = mpsc::channel::<AudioEvent>();
        let health = Arc::new(AtomicU8::new(CaptureHealth::Healthy.as_u8()));
        let drops = Arc::new(AtomicUsize::new(0));
        let attempts = Arc::new(AtomicUsize::new(0));

        let initial = FakeStream {
            drops: drops.clone(),
        };
        let thread_tx = event_tx.clone();
        let thread_health = health.clone();
        let thread_attempts = attempts.clone();
        let backoffs = [Duration::from_secs(5), Duration::from_secs(5)];

        let handle = std::thread::spawn(move || {
            run_capture_loop(
                event_rx,
                thread_tx,
                thread_health,
                &backoffs,
                MAX_SESSION_REOPENS,
                initial,
                move |_gen, _tx| {
                    thread_attempts.fetch_add(1, Ordering::SeqCst);
                    Err("no audio device".into())
                },
            );
        });

        let started = Instant::now();
        event_tx.send(AudioEvent::StreamError(0)).unwrap();
        // Wait until the loop has entered recovery and dropped the dead stream before stopping.
        let deadline = Instant::now() + Duration::from_secs(5);
        while (drops.load(Ordering::SeqCst) < 1
            || CaptureHealth::from_u8(health.load(Ordering::Acquire)) != CaptureHealth::Recovering)
            && Instant::now() < deadline
        {
            std::thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(
            CaptureHealth::from_u8(health.load(Ordering::Acquire)),
            CaptureHealth::Recovering
        );
        event_tx.send(AudioEvent::Stop).unwrap();
        handle.join().unwrap();

        assert!(started.elapsed() < Duration::from_secs(2));
        assert_eq!(attempts.load(Ordering::SeqCst), 0);
        assert_ne!(
            CaptureHealth::from_u8(health.load(Ordering::Acquire)),
            CaptureHealth::Failed
        );
    }

    #[test]
    fn flapping_stream_fails_after_session_reopen_cap_is_exhausted() {
        use std::sync::atomic::AtomicUsize;

        let (event_tx, event_rx) = mpsc::channel::<AudioEvent>();
        let health = Arc::new(AtomicU8::new(CaptureHealth::Healthy.as_u8()));
        let drops = Arc::new(AtomicUsize::new(0));
        let attempts = Arc::new(AtomicUsize::new(0));

        let initial = FakeStream {
            drops: drops.clone(),
        };
        let thread_tx = event_tx.clone();
        let thread_health = health.clone();
        let thread_drops = drops.clone();
        let thread_attempts = attempts.clone();
        let backoffs = [Duration::from_millis(2)];

        let handle = std::thread::spawn(move || {
            run_capture_loop(
                event_rx,
                thread_tx,
                thread_health,
                &backoffs,
                MAX_SESSION_REOPENS,
                initial,
                move |_gen, _tx| {
                    thread_attempts.fetch_add(1, Ordering::SeqCst);
                    Ok(FakeStream {
                        drops: thread_drops.clone(),
                    })
                },
            );
        });

        // Reopen succeeds up to MAX_SESSION_REOPENS times across generations 0, 1, 2.
        for gen in 0..MAX_SESSION_REOPENS {
            event_tx.send(AudioEvent::StreamError(gen)).unwrap();
            let expected = (gen + 1) as usize;
            let deadline = Instant::now() + Duration::from_secs(1);
            // `open` counts the attempt before the loop flips the health back to Healthy, so
            // wait for both instead of racing that flip.
            while (attempts.load(Ordering::SeqCst) < expected
                || CaptureHealth::from_u8(health.load(Ordering::Acquire)) != CaptureHealth::Healthy)
                && Instant::now() < deadline
            {
                std::thread::sleep(Duration::from_millis(2));
            }
            assert_eq!(attempts.load(Ordering::SeqCst), expected);
            assert_eq!(
                CaptureHealth::from_u8(health.load(Ordering::Acquire)),
                CaptureHealth::Healthy
            );
        }

        // Next error exceeds the session cap: drop stream, mark Failed, and exit without reopening.
        event_tx
            .send(AudioEvent::StreamError(MAX_SESSION_REOPENS))
            .unwrap();
        handle.join().unwrap();

        assert_eq!(
            attempts.load(Ordering::SeqCst),
            MAX_SESSION_REOPENS as usize
        );
        assert_eq!(
            drops.load(Ordering::SeqCst),
            (MAX_SESSION_REOPENS + 1) as usize,
            "initial stream plus all reopened streams must be dropped"
        );
        assert_eq!(
            CaptureHealth::from_u8(health.load(Ordering::Acquire)),
            CaptureHealth::Failed
        );
    }

    #[test]
    fn zero_reopen_cap_fails_immediately_on_first_stream_error() {
        use std::sync::atomic::AtomicUsize;

        let (event_tx, event_rx) = mpsc::channel::<AudioEvent>();
        let health = Arc::new(AtomicU8::new(CaptureHealth::Healthy.as_u8()));
        let drops = Arc::new(AtomicUsize::new(0));
        let attempts = Arc::new(AtomicUsize::new(0));

        let initial = FakeStream {
            drops: drops.clone(),
        };
        let thread_tx = event_tx.clone();
        let thread_health = health.clone();
        let thread_drops = drops.clone();
        let thread_attempts = attempts.clone();
        let backoffs = [Duration::from_secs(5)];

        let handle = std::thread::spawn(move || {
            run_capture_loop(
                event_rx,
                thread_tx,
                thread_health,
                &backoffs,
                0,
                initial,
                move |_gen, _tx| {
                    thread_attempts.fetch_add(1, Ordering::SeqCst);
                    Ok(FakeStream {
                        drops: thread_drops.clone(),
                    })
                },
            );
        });

        let started = Instant::now();
        event_tx.send(AudioEvent::StreamError(0)).unwrap();
        handle.join().unwrap();

        assert!(started.elapsed() < Duration::from_millis(500));
        assert_eq!(attempts.load(Ordering::SeqCst), 0);
        assert_eq!(drops.load(Ordering::SeqCst), 1);
        assert_eq!(
            CaptureHealth::from_u8(health.load(Ordering::Acquire)),
            CaptureHealth::Failed
        );
    }

    #[test]
    fn start_timeout_clears_sink_drops_late_stream_and_exits_thread() {
        use std::sync::atomic::{AtomicBool, AtomicUsize};

        struct FlushingFakeStream {
            _inner: FakeStream,
            gate: Arc<Mutex<Option<Sink>>>,
        }

        impl Drop for FlushingFakeStream {
            fn drop(&mut self) {
                if let Ok(mut sink) = self.gate.lock() {
                    if let Some(sink) = sink.as_mut() {
                        sink(&[0.25, 0.5, 0.75]);
                    }
                }
            }
        }

        struct DropFlag(Arc<AtomicBool>);
        impl Drop for DropFlag {
            fn drop(&mut self) {
                self.0.store(true, Ordering::SeqCst);
            }
        }

        let (release_tx, release_rx) = mpsc::channel::<()>();
        let (thread_done_tx, thread_done_rx) = mpsc::channel::<()>();
        let drops = Arc::new(AtomicUsize::new(0));
        let sink_dropped = Arc::new(AtomicBool::new(false));
        let received = Arc::new(Mutex::new(Vec::<f32>::new()));

        let sink_flag = DropFlag(sink_dropped.clone());
        let received_clone = received.clone();
        let drops_clone = drops.clone();

        let result = Capture::start_with_opener(
            move |samples| {
                let _keep = &sink_flag;
                received_clone.lock().unwrap().extend_from_slice(samples);
            },
            Duration::from_millis(20),
            move |gate, _tx, _gen| {
                let _thread_done = &thread_done_tx;
                let _ = release_rx.recv();
                // Simulate a late callback after open completes past timeout.
                if let Ok(mut sink) = gate.lock() {
                    if let Some(sink) = sink.as_mut() {
                        sink(&[0.1, 0.2]);
                    }
                }
                Ok(FlushingFakeStream {
                    _inner: FakeStream {
                        drops: drops_clone.clone(),
                    },
                    gate: gate.clone(),
                })
            },
        );

        assert_eq!(
            result.err().as_deref(),
            Some("the audio device did not answer")
        );
        assert!(
            sink_dropped.load(Ordering::SeqCst),
            "caller sink must be cleared and dropped before start returns on timeout"
        );

        // Allow the slow device open to finish now that start has timed out.
        release_tx.send(()).unwrap();

        assert!(
            matches!(
                thread_done_rx.recv_timeout(Duration::from_secs(2)),
                Err(mpsc::RecvTimeoutError::Disconnected)
            ),
            "coucou-audio thread must exit after late open instead of entering capture loop"
        );
        assert_eq!(
            drops.load(Ordering::SeqCst),
            1,
            "late-opened stream must be dropped immediately"
        );
        assert!(
            received.lock().unwrap().is_empty(),
            "cleared sink must not receive late callback or drop-flush samples"
        );
    }

    #[test]
    fn start_aborts_before_capture_loop_when_stop_is_queued_during_handshake() {
        use std::sync::atomic::AtomicUsize;

        let (thread_done_tx, thread_done_rx) = mpsc::channel::<()>();
        let drops = Arc::new(AtomicUsize::new(0));
        let drops_clone = drops.clone();

        // Simulate the race where AudioEvent::Stop is already queued when ready_tx.send(Ok(()))
        // succeeds: coucou-audio must observe stop_requested(&event_rx), drop the stream, and exit
        // without entering run_capture_loop.
        let mut capture = Capture::start_with_opener(
            |_samples| {},
            Duration::from_secs(1),
            move |_gate, tx, _gen| {
                let _thread_done = &thread_done_tx;
                let _ = tx.send(AudioEvent::Stop);
                Ok(FakeStream {
                    drops: drops_clone.clone(),
                })
            },
        )
        .expect("handshake succeeded before stop check");

        assert!(
            matches!(
                thread_done_rx.recv_timeout(Duration::from_secs(2)),
                Err(mpsc::RecvTimeoutError::Disconnected)
            ),
            "coucou-audio thread must exit immediately when AudioEvent::Stop is already queued"
        );
        assert_eq!(
            drops.load(Ordering::SeqCst),
            1,
            "stream must be dropped when startup aborts on queued stop"
        );

        capture.stop();
    }
}
