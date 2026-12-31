// Island window: placement on the chosen display, the two window sizes
// (full panel / invisible wake strip), click-through and the cursor poll.
//
// There is no notch on a PC, so the island is a black shape drawn at the top
// centre of the main display inside a borderless, transparent, always-on-top
// window that never takes focus.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, Monitor, PhysicalPosition, PhysicalSize, WebviewWindow};

use crate::platform::{self, cursor_physical, left_button_down};

/// Logical size of the full window — the largest island view, like the macOS panel.
pub const PANEL_W: f64 = 720.0;
pub const PANEL_H: f64 = 320.0;
/// Logical size of the invisible strip that wakes the island when it is hidden
/// and the closed island is set to show nothing.
pub const STRIP_W: f64 = 240.0;
pub const STRIP_H: f64 = 6.0;

pub const WINDOW_LABEL: &str = "island";

/// The big panel: the island itself grows to this share of the display, glued to the top edge.
pub const BIG_W_SHARE: f64 = 0.70;
pub const BIG_H_SHARE: f64 = 0.63;
/// Room kept around the grown island inside its window (width split on both sides, height below),
/// so the overshoot of the opening spring and the island's shadow are not cut (logical px).
pub const BIG_MARGIN: (f64, f64) = (80.0, 40.0);
/// The grown island never gets smaller than this on a small display (logical px).
const BIG_MIN: (f64, f64) = (640.0, 360.0);

/// Sizes of the grown island, in logical px of the display it grows on.
#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BigSize {
    /// The black shape.
    pub width: f64,
    pub height: f64,
    /// The window that holds it: the shape plus `BIG_MARGIN`.
    pub window_width: f64,
    pub window_height: f64,
}

/// The grown island for a work area (the display without its taskbar) of `area` physical px at
/// `scale`: 70 % of its width and 63 % of its height, never past the area (margin included) and
/// never below `BIG_MIN`.
pub fn big_size(area: (u32, u32), scale: f64) -> BigSize {
    let scale = if scale.is_finite() && scale > 0.0 {
        scale
    } else {
        1.0
    };
    let (mw, mh) = (area.0 as f64 / scale, area.1 as f64 / scale);
    let width = (mw * BIG_W_SHARE)
        .max(BIG_MIN.0)
        .min((mw - BIG_MARGIN.0).max(1.0));
    let height = (mh * BIG_H_SHARE)
        .max(BIG_MIN.1)
        .min((mh - BIG_MARGIN.1).max(1.0));
    BigSize {
        width: width.round(),
        height: height.round(),
        window_width: width.round() + BIG_MARGIN.0,
        window_height: height.round() + BIG_MARGIN.1,
    }
}

/// Most the window grows for the island's "⋯" menu, in logical px.
const MENU_ROOM_MAX: f64 = 480.0;

/// Extra height (logical px, `f64::to_bits`) the open "⋯" menu needs under the island. The window
/// grows by it while the menu is open, so every item sits inside the window and takes clicks.
static MENU_ROOM: AtomicU64 = AtomicU64::new(0);

/// Asks for `room` px more window height (0 closes the menu's room). Clamped to `0..=MENU_ROOM_MAX`.
pub fn set_menu_room(room: f64) {
    let room = if room.is_finite() {
        room.clamp(0.0, MENU_ROOM_MAX)
    } else {
        0.0
    };
    MENU_ROOM.store(room.to_bits(), Ordering::Release);
}

pub fn menu_room() -> f64 {
    f64::from_bits(MENU_ROOM.load(Ordering::Acquire))
}

/// Set while the big panel is open: the window is the grown island's, not the usual panel's.
static BIG: AtomicBool = AtomicBool::new(false);

pub fn set_big(on: bool) {
    BIG.store(on, Ordering::Release);
}

pub fn is_big() -> bool {
    BIG.load(Ordering::Acquire)
}

/// Reads the active `island_zoom` multiplier from app state, clamped to `1.0..=2.0`.
fn active_zoom(app: &AppHandle) -> f64 {
    app.try_state::<crate::Shared>()
        .map(|s| crate::settings::clamp_island_zoom(s.settings.lock().unwrap().island_zoom))
        .unwrap_or(crate::settings::ISLAND_ZOOM_MIN)
}

/// The grown island's size on the display the island lives on, in CSS px for the active zoom.
pub fn big_size_for(app: &AppHandle, pref: &str) -> BigSize {
    let zoom = active_zoom(app);
    match target_monitor(app, pref) {
        Some(m) => {
            let wa = m.work_area();
            big_size((wa.size.width, wa.size.height), m.scale_factor() * zoom)
        }
        None => big_size((1920, 1032), zoom),
    }
}

/// Around the window, how far the cursor is still worth telling the page
/// about (Mochi's eyes follow it), in logical px. Past it the page hears once
/// that the cursor left, then nothing until it comes back: a cursor working in
/// another app costs neither messages nor island frames.
const NEAR_ZONE: f64 = 420.0;
/// The poll's period while the cursor is far from the island, in ms.
const FAR_PERIOD_MS: u64 = 50;

/// Whether a cursor at window-logical (x, y) is near a window of `size`.
fn is_near(x: f64, y: f64, size: (f64, f64)) -> bool {
    x >= -NEAR_ZONE && x <= size.0 + NEAR_ZONE && y >= -NEAR_ZONE && y <= size.1 + NEAR_ZONE
}

/// Margin around the island that still counts as "on the island", in logical px.
/// Wider than the macOS 6 pt because a click must never be swallowed.
const HIT_MARGIN: f64 = 14.0;

/// Evaluates whether the island window should accept mouse input at `(x, y)` (returning
/// `(accept, dragging)`), independent of whether the cursor moved since the previous tick.
fn should_accept_cursor(
    x: f64,
    y: f64,
    size: (f64, f64),
    r: IslandRect,
    zoom: f64,
    down: bool,
    click_through_hold: bool,
) -> (bool, bool) {
    let hit_margin = HIT_MARGIN * zoom;
    let on_island = r.w > 0.0
        && x >= r.x - hit_margin
        && x <= r.x + r.w + hit_margin
        && y >= r.y - hit_margin
        && y <= r.y + r.h + hit_margin;
    let dragging = down && x >= 0.0 && x <= size.0 && y >= 0.0 && y <= size.1;
    let accept = (on_island || dragging) && !click_through_hold;
    (accept, dragging)
}

/// Pure decision for a single cursor poll tick: always re-evaluates click-through even when
/// the cursor is stationary, while emitting the `"cursor"` event only when the cursor moved.
#[derive(Debug, PartialEq)]
struct CursorTickDecision {
    accept: bool,
    moved: bool,
    emit_cursor: bool,
    next_far: bool,
}

#[allow(clippy::too_many_arguments)]
fn evaluate_cursor_tick(
    x: f64,
    y: f64,
    last: (f64, f64),
    size: (f64, f64),
    r: IslandRect,
    zoom: f64,
    down: bool,
    click_through_hold: bool,
    far: bool,
) -> CursorTickDecision {
    let moved = (x - last.0).abs() >= 1.0 || (y - last.1).abs() >= 1.0;
    let (accept, dragging) = should_accept_cursor(x, y, size, r, zoom, down, click_through_hold);
    if !moved {
        return CursorTickDecision {
            accept,
            moved: false,
            emit_cursor: false,
            next_far: far,
        };
    }
    let near = dragging || is_near(x, y, size);
    let emit_cursor = near || !far;
    CursorTickDecision {
        accept,
        moved: true,
        emit_cursor,
        next_far: !near,
    }
}

#[derive(Serialize, Clone)]
pub struct CursorPayload {
    pub x: f64,
    pub y: f64,
}

#[derive(Serialize, Clone)]
pub struct ScreenInfo {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub scale: f64,
}

/// The island shape in window-logical coordinates, pushed by the front end.
/// The poll thread owns the click-through decision so it lands in the same 16 ms
/// tick as the cursor read — an IPC round trip here loses clicks.
#[derive(Clone, Copy, Default)]
pub struct IslandRect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

/// Wakes / parks the cursor poll thread so a hidden island costs literally nothing.
pub struct PollGate {
    active: Mutex<bool>,
    cv: Condvar,
    pub collapsed: AtomicBool,
    /// The window's logical size while collapsed: the closed island the page
    /// draws, or the wake strip.
    pub collapsed_size: Mutex<(f64, f64)>,
    pub rect: Mutex<IslandRect>,
    /// Mirrors the window flag so we only call into the OS when it changes.
    ignoring: AtomicBool,
    /// Ctrl+Alt held ("clicar através da ilha", click_hold.rs): the window lets every click through.
    pub click_through_hold: AtomicBool,
    /// Active WebView2 zoom multiplier (`f64::to_bits`), used to keep cursor coordinates and
    /// click-through hit margins synchronized with the zoomed webview.
    zoom: AtomicU64,
}

impl PollGate {
    pub fn new() -> Self {
        Self {
            active: Mutex::new(false),
            cv: Condvar::new(),
            collapsed: AtomicBool::new(true),
            collapsed_size: Mutex::new((STRIP_W, STRIP_H)),
            rect: Mutex::new(IslandRect::default()),
            ignoring: AtomicBool::new(false),
            click_through_hold: AtomicBool::new(false),
            zoom: AtomicU64::new(crate::settings::ISLAND_ZOOM_MIN.to_bits()),
        }
    }

    pub fn set_zoom(&self, zoom: f64) {
        self.zoom.store(
            crate::settings::clamp_island_zoom(zoom).to_bits(),
            Ordering::Relaxed,
        );
    }

    pub fn zoom(&self) -> f64 {
        crate::settings::clamp_island_zoom(f64::from_bits(self.zoom.load(Ordering::Relaxed)))
    }

    pub fn set_rect(&self, rect: IslandRect) {
        *self.rect.lock().unwrap() = rect;
    }

    /// Forces the next poll tick to re-apply the flag (after a window resize).
    pub fn forget_ignore_state(&self) {
        self.ignoring.store(false, Ordering::Relaxed);
    }

    pub fn set_active(&self, on: bool) {
        let mut guard = self.active.lock().unwrap();
        *guard = on;
        self.cv.notify_all();
    }

    #[allow(dead_code)]
    pub(crate) fn wait_until_active(&self) {
        let mut guard = self.active.lock().unwrap();
        while !*guard {
            guard = self.cv.wait(guard).unwrap();
        }
    }

    /// Parked wait of the cursor poll. While folded (the closed island has to
    /// notice a hover) it wakes every `glance`; otherwise nothing needs the
    /// thread until someone changes the gate, so it sleeps with no timeout at
    /// all. `collapsed` is read under the same lock `set_active` notifies
    /// through, so a fold that follows is never missed. True when active.
    pub(crate) fn wait_parked(&self, glance: Duration) -> bool {
        let guard = self.active.lock().unwrap();
        if *guard {
            return true;
        }
        if self.collapsed.load(Ordering::Relaxed) {
            let (guard, _) = self.cv.wait_timeout(guard, glance).unwrap();
            *guard
        } else {
            *self.cv.wait(guard).unwrap()
        }
    }

    pub(crate) fn is_active(&self) -> bool {
        *self.active.lock().unwrap()
    }
}

pub fn window(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window(WINDOW_LABEL)
}

fn monitor_contains(m: &Monitor, x: f64, y: f64) -> bool {
    let p = m.position();
    let s = m.size();
    x >= p.x as f64
        && x < (p.x + s.width as i32) as f64
        && y >= p.y as f64
        && y < (p.y + s.height as i32) as f64
}

/// A display's logical origin, the key `at:<x>,<y>` preferences are matched on.
/// Names are no good for that: two monitors of the same model share one.
fn logical_origin(m: &Monitor) -> (i32, i32) {
    let scale = m.scale_factor();
    let p = m.position();
    (
        (p.x as f64 / scale).round() as i32,
        (p.y as f64 / scale).round() as i32,
    )
}

/// One entry of the "Island lives on" list in Settings.
#[derive(Serialize, Clone)]
pub struct MonitorChoice {
    pub key: String,
    pub label: String,
}

pub fn monitor_choices(app: &AppHandle) -> Vec<MonitorChoice> {
    let Ok(monitors) = app.available_monitors() else {
        return Vec::new();
    };
    monitors
        .iter()
        .map(|m| {
            let d = describe(m);
            MonitorChoice {
                key: d.key(),
                label: crate::i18n::tf(
                    "{name} — {width}×{height} at {x},{y}",
                    &[
                        ("name", &d.name),
                        ("width", &d.w.to_string()),
                        ("height", &d.h.to_string()),
                        ("x", &d.x.to_string()),
                        ("y", &d.y.to_string()),
                    ],
                ),
            }
        })
        .collect()
}

/// What a display is remembered by: its logical origin, plus its name and
/// logical size, so it is still found after the layout is rearranged or the
/// resolution changes (the Mac keeps the display's UUID for the same reason;
/// Tauri has no stable ID).
#[derive(Debug, Clone, PartialEq)]
struct DisplayId {
    name: String,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
}

impl DisplayId {
    /// `at:<x>,<y>` stays first, so a preference saved before still matches.
    fn key(&self) -> String {
        format!(
            "at:{},{}|{}|{}x{}",
            self.x,
            self.y,
            self.name.replace('|', " "),
            self.w,
            self.h
        )
    }
}

fn describe(m: &Monitor) -> DisplayId {
    let (x, y) = logical_origin(m);
    let scale = m.scale_factor();
    let s = m.size();
    DisplayId {
        name: m.name().cloned().unwrap_or_else(|| "Display".into()),
        x,
        y,
        w: (s.width as f64 / scale).round() as i32,
        h: (s.height as f64 / scale).round() as i32,
    }
}

/// Which display a saved `at:` preference points at, best match first: same
/// place and name; the same name and size elsewhere (layout rearranged); the
/// same name alone when unique (resolution changed); the same place. None
/// means unplugged, and the caller falls back to the primary display.
fn pick_display(pref: &str, displays: &[DisplayId]) -> Option<usize> {
    let rest = pref.strip_prefix("at:")?;
    let mut parts = rest.split('|');
    let (x, y) = parts.next()?.split_once(',')?;
    let (x, y) = (x.trim().parse::<i32>().ok()?, y.trim().parse::<i32>().ok()?);
    let name = parts.next();
    let size = parts.next().and_then(|s| {
        let (w, h) = s.split_once('x')?;
        Some((w.parse::<i32>().ok()?, h.parse::<i32>().ok()?))
    });
    let at = |d: &DisplayId| d.x == x && d.y == y;
    if let Some(name) = name {
        if let Some(i) = displays.iter().position(|d| at(d) && d.name == name) {
            return Some(i);
        }
        if let Some((w, h)) = size {
            if let Some(i) = displays
                .iter()
                .position(|d| d.name == name && d.w == w && d.h == h)
            {
                return Some(i);
            }
        }
        let mut same_name = displays.iter().enumerate().filter(|(_, d)| d.name == name);
        if let (Some((i, _)), None) = (same_name.next(), same_name.next()) {
            return Some(i);
        }
    }
    displays.iter().position(at)
}

/// The display the island lives on: a chosen one, the primary one, or the one
/// under the cursor.
fn target_monitor(app: &AppHandle, pref: &str) -> Option<Monitor> {
    let monitors = app.available_monitors().ok()?;
    let ids: Vec<DisplayId> = monitors.iter().map(describe).collect();
    if let Some(i) = pick_display(pref, &ids) {
        return Some(monitors[i].clone());
    }
    if pref == "cursor" {
        if let Some((cx, cy)) = cursor_physical() {
            if let Some(m) = monitors.iter().find(|m| monitor_contains(m, cx, cy)) {
                return Some(m.clone());
            }
        }
    }
    app.primary_monitor()
        .ok()
        .flatten()
        .or_else(|| monitors.into_iter().next())
}

#[cfg(test)]
mod display_tests {
    use super::*;

    fn d(name: &str, x: i32, y: i32, w: i32, h: i32) -> DisplayId {
        DisplayId {
            name: name.into(),
            x,
            y,
            w,
            h,
        }
    }

    #[test]
    fn a_display_is_found_again_after_changes() {
        let dell = d("DELL U2720Q", 1920, 0, 2560, 1440);
        let lap = d("eDP-1", 0, 0, 1920, 1200);
        let key = dell.key();
        assert_eq!(pick_display(&key, &[lap.clone(), dell.clone()]), Some(1));
        // Rearranged: the Dell moved to the left of the laptop.
        let moved = [
            d("eDP-1", 2560, 0, 1920, 1200),
            d("DELL U2720Q", 0, 0, 2560, 1440),
        ];
        assert_eq!(pick_display(&key, &moved), Some(1));
        // Resolution changed, still the only Dell.
        let rescaled = [lap.clone(), d("DELL U2720Q", 1920, 0, 1920, 1080)];
        assert_eq!(pick_display(&key, &rescaled), Some(1));
        // Unplugged: nothing, so the caller falls back to the primary display.
        assert_eq!(pick_display(&key, std::slice::from_ref(&lap)), None);
    }

    #[test]
    fn two_identical_monitors_are_told_apart_by_place() {
        let a = d("LG 27UL500", 0, 0, 1920, 1080);
        let b = d("LG 27UL500", 1920, 0, 1920, 1080);
        assert_eq!(pick_display(&b.key(), &[a.clone(), b.clone()]), Some(1));
        assert_eq!(pick_display(&a.key(), &[a, b]), Some(0));
    }

    #[test]
    fn preferences_saved_before_still_match() {
        let lap = d("eDP-1", 0, 0, 1920, 1200);
        let ext = d("HDMI-1", 1920, 0, 1920, 1080);
        assert_eq!(
            pick_display("at:1920,0", &[lap.clone(), ext.clone()]),
            Some(1)
        );
        assert_eq!(pick_display("primary", &[lap, ext]), None);
        assert_eq!(pick_display("at:nonsense", &[]), None);
    }
}

/// Calculates the zoom correction factor so that WebView2's `devicePixelRatio` matches
/// `scale * island_zoom`. This preserves multi-monitor DPI mismatch correction while applying
/// the user's persisted zoom multiplier (`1.0..=2.0`), guarded by a 2% tolerance to avoid
/// feedback loops when `watchRatio` fires after `set_zoom`.
pub fn calculate_zoom_correction(
    current_zoom: f64,
    scale: f64,
    dpr: f64,
    island_zoom: f64,
) -> Option<f64> {
    if dpr <= 0.0 || !dpr.is_finite() || scale <= 0.0 || !scale.is_finite() {
        return None;
    }
    let target = scale * crate::settings::clamp_island_zoom(island_zoom);
    if (dpr - target).abs() / target < 0.02 {
        return None;
    }
    let new_zoom = (current_zoom * (target / dpr)).clamp(0.25, 4.0);
    Some(new_zoom)
}

/// Computes the physical window size for a base CSS size `(lw, lh)` scaled by `island_zoom`,
/// clamped to the active monitor's physical work area so zoomed windows never overflow off-screen.
pub fn zoomed_window_size(
    base: (f64, f64),
    work_area: (u32, u32),
    scale: f64,
    island_zoom: f64,
) -> (u32, u32) {
    let scale = if scale.is_finite() && scale > 0.0 {
        scale
    } else {
        1.0
    };
    let zoom = crate::settings::clamp_island_zoom(island_zoom);
    let max_w = work_area.0.max(1);
    let max_h = work_area.1.max(1);
    let pw = ((base.0 * zoom * scale).round().max(1.0) as u32).min(max_w);
    let ph = ((base.1 * zoom * scale).round().max(1.0) as u32).min(max_h);
    (pw, ph)
}

#[cfg(test)]
mod parked_tests {
    use super::*;
    use std::time::Instant;

    #[test]
    fn a_folded_island_glances_on_the_period() {
        let gate = PollGate::new(); // folded by default
        let start = Instant::now();
        assert!(!gate.wait_parked(Duration::from_millis(40)));
        assert!(start.elapsed() >= Duration::from_millis(30));
    }

    #[test]
    fn an_unfolded_parked_island_sleeps_until_the_gate_changes() {
        let gate = Arc::new(PollGate::new());
        gate.collapsed.store(false, Ordering::Relaxed);
        let waiter = {
            let gate = gate.clone();
            std::thread::spawn(move || {
                let start = Instant::now();
                (gate.wait_parked(Duration::from_millis(20)), start.elapsed())
            })
        };
        std::thread::sleep(Duration::from_millis(150));
        gate.set_active(true);
        let (active, waited) = waiter.join().unwrap();
        assert!(active, "woken by the gate");
        assert!(
            waited >= Duration::from_millis(100),
            "no timeout wake-ups while unfolded"
        );
    }
}

#[cfg(test)]
mod menu_room_tests {
    use super::*;

    #[test]
    fn the_menu_room_is_clamped_and_never_negative() {
        set_menu_room(-5.0);
        assert_eq!(menu_room(), 0.0);
        set_menu_room(f64::NAN);
        assert_eq!(menu_room(), 0.0);
        set_menu_room(10_000.0);
        assert_eq!(menu_room(), MENU_ROOM_MAX);
        set_menu_room(120.0);
        assert_eq!(menu_room(), 120.0);
        set_menu_room(0.0);
    }
}

#[cfg(test)]
mod zoom_tests {
    use super::*;

    #[test]
    fn zoom_correction_is_none_when_dpr_matches_window_scale() {
        assert_eq!(calculate_zoom_correction(1.0, 1.0, 1.0, 1.0), None);
        assert_eq!(calculate_zoom_correction(1.0, 1.25, 1.25, 1.0), None);
        // Within 2% threshold
        assert_eq!(calculate_zoom_correction(1.0, 1.0, 1.01, 1.0), None);
        // Zoomed to 150% on 125% display: target dpr = 1.875, within 2% -> no-op
        assert_eq!(calculate_zoom_correction(1.5, 1.25, 1.875, 1.5), None);
        assert_eq!(calculate_zoom_correction(1.5, 1.25, 1.89, 1.5), None);
    }

    #[test]
    fn zoom_correction_adjusts_for_dpi_mismatch() {
        // Issue #346: 100% scale display (scale 1.0) but WebView2 dpr = 1.25
        let zoom = calculate_zoom_correction(1.0, 1.0, 1.25, 1.0);
        assert_eq!(zoom, Some(0.8));

        // 125% display with 125% text scale (dpr 1.5625 vs scale 1.25)
        let zoom = calculate_zoom_correction(1.0, 1.25, 1.5625, 1.0);
        assert_eq!(zoom, Some(0.8));

        // 150% display with 100% webview dpr
        let zoom = calculate_zoom_correction(1.0, 1.5, 1.0, 1.0);
        assert_eq!(zoom, Some(1.5));
    }

    #[test]
    fn zoom_correction_applies_user_zoom_multiplier_across_dpi_changes() {
        // User sets 150% zoom on a 100% display
        let zoom = calculate_zoom_correction(1.0, 1.0, 1.0, 1.5).unwrap();
        assert!((zoom - 1.5).abs() < 1e-6);

        // User sets 200% zoom on a 125% display with 125% system text scale (base dpr 1.5625)
        let zoom = calculate_zoom_correction(1.0, 1.25, 1.5625, 2.0).unwrap();
        assert!((zoom - 1.6).abs() < 1e-6);

        // Moving to a 150% monitor while zoomed to 150% (target 2.25): if dpr already updated to 2.25, no loop
        assert_eq!(calculate_zoom_correction(1.5, 1.5, 2.25, 1.5), None);
        // If dpr lagged at 1.5 on the 150% monitor, corrects to 2.25
        let zoom = calculate_zoom_correction(1.5, 1.5, 1.5, 1.5).unwrap();
        assert!((zoom - 2.25).abs() < 1e-6);
    }

    #[test]
    fn zoomed_window_size_scales_and_clamps_to_work_area() {
        // Unzoomed 100%: exact 720x320
        assert_eq!(
            zoomed_window_size((PANEL_W, PANEL_H), (1920, 1040), 1.0, 1.0),
            (720, 320)
        );
        // 200% on 1920x1040: full 1440x640 fits without clipping
        assert_eq!(
            zoomed_window_size((PANEL_W, PANEL_H), (1920, 1040), 1.0, 2.0),
            (1440, 640)
        );
        // 200% on 1366x728: width clamped to 1366, height 640 fits
        assert_eq!(
            zoomed_window_size((PANEL_W, PANEL_H), (1366, 728), 1.0, 2.0),
            (1366, 640)
        );
    }

    #[test]
    fn the_corner_picks_the_window_origin() {
        let (mon, edges, win) = ((100, 0, 1920), (1040, 30), (720, 400));
        assert_eq!(corner_origin("top", mon, edges, win), (700, 30));
        assert_eq!(corner_origin("", mon, edges, win), (700, 30));
        assert_eq!(corner_origin("sparkles", mon, edges, win), (700, 30));
        assert_eq!(corner_origin("topLeft", mon, edges, win), (100, 30));
        assert_eq!(corner_origin("topRight", mon, edges, win), (1300, 30));
        assert_eq!(corner_origin("bottomLeft", mon, edges, win), (100, 640));
        assert_eq!(corner_origin("bottomRight", mon, edges, win), (1300, 640));
    }

    #[test]
    fn a_dragged_island_sits_against_its_edge() {
        // Work area 1920×1040 at (0, 0), window 720×100.
        let (wa, win) = ((0, 0, 1920, 1040), (720, 100));
        let at = |spec| dragged_origin(spec, wa, win).map(|(o, _)| o);
        assert_eq!(at("top@0.5"), Some((600, 0)));
        assert_eq!(at("bottom@0.25"), Some((120, 940)));
        // Sides: the offset is the island's middle, down the work area.
        assert_eq!(at("left@0.5"), Some((0, 470)));
        assert_eq!(at("right@0.0"), Some((1200, 0)));
        // Never past a corner, whatever the offset.
        assert_eq!(at("top@0.0"), Some((0, 0)));
        assert_eq!(at("left@1.0"), Some((0, 940)));
        assert_eq!(at("top@9"), Some((1200, 0)));
        // The fixed corners and anything unreadable go to corner_origin.
        assert_eq!(at("topLeft"), None);
        assert_eq!(at("top@abc"), None);
        assert_eq!(at("middle@0.5"), None);
    }

    #[test]
    fn the_page_learns_which_edges_the_island_touches() {
        let (wa, win) = ((0, 0, 1920, 1040), (720, 100));
        let dock = |spec| dragged_origin(spec, wa, win).map(|(_, d)| (d.edge, d.along));
        assert_eq!(dock("top@0.5"), Some(("top", "center")));
        assert_eq!(dock("bottom@0.5"), Some(("bottom", "center")));
        assert_eq!(dock("left@0.5"), Some(("left", "center")));
        assert_eq!(dock("right@0.5"), Some(("right", "center")));
        // Dragged to the end of an edge, it touches the next one too.
        assert_eq!(dock("top@0.0"), Some(("top", "start")));
        assert_eq!(dock("bottom@1.0"), Some(("bottom", "end")));
        assert_eq!(dock("left@0.0"), Some(("left", "start")));
        assert_eq!(dock("right@1.0"), Some(("right", "end")));
        let corner = |c| {
            let d = corner_dock(c);
            (d.edge, d.along)
        };
        assert_eq!(corner("top"), ("top", "center"));
        assert_eq!(corner(""), ("top", "center"));
        assert_eq!(corner("topLeft"), ("top", "start"));
        assert_eq!(corner("topRight"), ("top", "end"));
        assert_eq!(corner("bottomLeft"), ("bottom", "start"));
        assert_eq!(corner("bottomRight"), ("bottom", "end"));
    }

    #[test]
    fn the_grown_island_stays_against_its_edge_on_a_small_work_area() {
        // The big panel (1344×655 here) dragged near a corner: clamped, touching both edges.
        let (wa, win) = ((0, 0, 1920, 1040), (1344, 655));
        let got = dragged_origin("left@0.95", wa, win).unwrap();
        assert_eq!(got.0, (0, 385));
        assert_eq!((got.1.edge, got.1.along), ("left", "end"));
        let got = dragged_origin("bottom@0.5", wa, win).unwrap();
        assert_eq!(got.0, (288, 385));
        assert_eq!((got.1.edge, got.1.along), ("bottom", "center"));
    }

    #[test]
    fn only_a_cursor_near_the_island_is_followed() {
        let size = (PANEL_W, PANEL_H);
        assert!(is_near(360.0, 10.0, size));
        assert!(is_near(-400.0, PANEL_H + 400.0, size));
        assert!(!is_near(-500.0, 10.0, size));
        assert!(!is_near(360.0, PANEL_H + 900.0, size));
    }

    #[test]
    fn a_closed_island_stays_inside_the_panel() {
        assert_eq!(clamp_collapsed((160.0, 26.0)), (160.0, 26.0));
        assert_eq!(clamp_collapsed((5000.0, 900.0)), (PANEL_W, PANEL_H));
        assert_eq!(clamp_collapsed((0.0, -3.0)), (1.0, 1.0));
        assert_eq!(clamp_collapsed((f64::NAN, 26.0)), (PANEL_W, 26.0));
    }

    #[test]
    fn the_grown_island_is_70_by_63_percent_of_the_work_area_in_logical_px() {
        // 1920x1080 with a 48 px taskbar: the work area is 1920x1032.
        let b = big_size((1920, 1032), 1.0);
        assert_eq!((b.width, b.height), (1344.0, 650.0));
        assert_eq!(
            (b.window_width, b.window_height),
            (1344.0 + BIG_MARGIN.0, 650.0 + BIG_MARGIN.1)
        );
        // Within the 60-70 % x 55-65 % of the work area the owner asked for.
        assert!(
            (0.60..=0.70).contains(&(b.width / 1920.0))
                && (0.55..=0.65).contains(&(b.height / 1032.0))
        );
        // A 4K display at 150 % with a 72 px (48 logical) taskbar: the logical area is 2560x1408.
        let b = big_size((3840, 2112), 1.5);
        assert_eq!((b.width, b.height), (1792.0, 887.0));
        // A laptop at 125 % with a 60 px (48 logical) taskbar: the logical area is 1536x816.
        let b = big_size((1920, 1020), 1.25);
        assert_eq!((b.width, b.height), (1075.0, 514.0));
    }

    #[test]
    fn the_grown_island_never_leaves_a_small_display_nor_shrinks_to_nothing() {
        // The minimum, but never past the display itself.
        let b = big_size((800, 600), 1.0);
        assert_eq!((b.width, b.height), (640.0, 378.0));
        assert!(b.window_width <= 800.0 + 1e-9 && b.window_height <= 600.0 + 40.0);
        let b = big_size((500, 300), 1.0);
        assert_eq!((b.width, b.height), (420.0, 260.0));
        // A scale the system reports wrongly counts as 1.
        assert_eq!(big_size((1920, 1080), 0.0), big_size((1920, 1080), 1.0));
        assert_eq!(
            big_size((1920, 1080), f64::NAN),
            big_size((1920, 1080), 1.0)
        );
    }

    #[test]
    fn the_grown_island_hangs_from_the_top_centre_of_its_display() {
        let b = big_size((1920, 1032), 1.0);
        let win = (b.window_width as i32, b.window_height as i32);
        // Display at (1920, 0), a 48 px taskbar on top: under the taskbar, centred on this display.
        assert_eq!(
            corner_origin("top", (1920, 0, 1920), (1080, 48), win),
            (1920 + (1920 - win.0) / 2, 48)
        );
        // The display left of the main one has a negative origin.
        assert_eq!(
            corner_origin("top", (-1920, 0, 1920), (1040, 0), win),
            (-1920 + (1920 - win.0) / 2, 0)
        );
    }

    #[test]
    fn zoom_correction_handles_invalid_inputs() {
        assert_eq!(calculate_zoom_correction(1.0, 0.0, 1.0, 1.0), None);
        assert_eq!(calculate_zoom_correction(1.0, 1.0, -1.0, 1.0), None);
        assert_eq!(calculate_zoom_correction(1.0, f64::NAN, 1.0, 1.0), None);
        assert_eq!(
            calculate_zoom_correction(1.0, 1.0, f64::INFINITY, 1.0),
            None
        );
        assert_eq!(calculate_zoom_correction(1.0, 1.0, 1.0, f64::NAN), None);
    }

    #[test]
    fn a_top_taskbar_moves_the_island_down_and_nothing_else_does() {
        // Taskbar at the bottom (or none): the work area starts at the top.
        assert_eq!(top_inset_from(0, 0), 0);
        // A 48 px taskbar at the top of a display placed at y = -1080.
        assert_eq!(top_inset_from(-1080, -1032), 48);
        // Nonsense from the system never pushes the island off the display.
        assert_eq!(top_inset_from(0, -20), 0);
        assert_eq!(top_inset_from(0, 900), 0);
    }

    #[test]
    fn stationary_cursor_reevaluates_click_through_without_emitting_cursor_event() {
        let size = (PANEL_W, PANEL_H);
        let pos = (360.0, 50.0);
        let big_rect = IslandRect {
            x: 200.0,
            y: 0.0,
            w: 320.0,
            h: 120.0,
        };
        let small_rect = IslandRect {
            x: 300.0,
            y: 0.0,
            w: 120.0,
            h: 24.0,
        };

        // Cursor stationary over the expanded island -> accepts mouse, does not emit "cursor".
        let t1 = evaluate_cursor_tick(pos.0, pos.1, pos, size, big_rect, 1.0, false, false, false);
        assert!(t1.accept);
        assert!(!t1.moved);
        assert!(!t1.emit_cursor);

        // Island shrinks away from the stationary cursor -> click-through turns on, still no "cursor".
        let t2 = evaluate_cursor_tick(
            pos.0, pos.1, pos, size, small_rect, 1.0, false, false, false,
        );
        assert!(!t2.accept);
        assert!(!t2.moved);
        assert!(!t2.emit_cursor);

        // Click-through hold engaged while stationary over the island -> click-through turns on.
        let t3 = evaluate_cursor_tick(pos.0, pos.1, pos, size, big_rect, 1.0, false, true, false);
        assert!(!t3.accept);
        assert!(!t3.emit_cursor);

        // Left button pressed inside panel while stationary outside small rect -> accepts for drop.
        let t4 = evaluate_cursor_tick(pos.0, pos.1, pos, size, small_rect, 1.0, true, false, false);
        assert!(t4.accept);
        assert!(!t4.emit_cursor);

        // Moving the cursor emits the "cursor" event.
        let t5 = evaluate_cursor_tick(
            pos.0 + 2.0,
            pos.1,
            pos,
            size,
            big_rect,
            1.0,
            false,
            false,
            false,
        );
        assert!(t5.accept);
        assert!(t5.moved);
        assert!(t5.emit_cursor);
    }
}

pub fn screen_info(app: &AppHandle, pref: &str) -> ScreenInfo {
    match target_monitor(app, pref) {
        Some(m) => {
            let scale = m.scale_factor();
            let p = m.position();
            let s = m.size();
            ScreenInfo {
                x: p.x as f64 / scale,
                y: p.y as f64 / scale,
                width: s.width as f64 / scale,
                height: s.height as f64 / scale,
                scale,
            }
        }
        None => ScreenInfo {
            x: 0.0,
            y: 0.0,
            width: 1920.0,
            height: 1080.0,
            scale: 1.0,
        },
    }
}

/// Places and sizes the window: the full panel, or `collapsed` to the size the
/// closed island needs (the wake strip when it shows nothing).
/// Windows: how far a taskbar docked at the top of this display (or another
/// app bar there) pushes the island down, read from the display's work area,
/// so the island sits under it (#956). An auto-hidden taskbar takes no work
/// area and moves nothing. Linux anchors the island to the screen edge: 0.
fn top_inset(m: &tauri::Monitor) -> i32 {
    if cfg!(windows) {
        top_inset_from(m.position().y, m.work_area().position.y)
    } else {
        0
    }
}

fn top_inset_from(monitor_y: i32, work_y: i32) -> i32 {
    let inset = work_y - monitor_y;
    if (0..200).contains(&inset) {
        inset
    } else {
        0
    }
}

/// Where the window goes: centred at the top (the notch), or against one of the
/// screen's corners ("topLeft", "topRight", "bottomLeft", "bottomRight"; the
/// bottom ones sit on the work area, above the taskbar). `monitor` is (x, y,
/// width), `edges` is (work-area bottom, top inset), `win` is (w, h), all physical.
fn corner_origin(
    corner: &str,
    monitor: (i32, i32, i32),
    edges: (i32, i32),
    win: (i32, i32),
) -> (i32, i32) {
    let (mx, my, mw) = monitor;
    let left = mx;
    let right = mx + mw - win.0;
    let x = match corner {
        "topLeft" | "bottomLeft" => left,
        "topRight" | "bottomRight" => right,
        _ => mx + (mw - win.0) / 2,
    };
    let y = match corner {
        "bottomLeft" | "bottomRight" => edges.0 - win.1,
        _ => my + edges.1,
    };
    (x, y)
}

/// Where the island touches the screen, told to the page (`island-dock`) so it draws
/// the island as a tab coming out of that edge. `edge`: "top", "bottom", "left" or
/// "right". `along`: where along that edge, "start" (left, or top), "center" or "end"
/// (right, or bottom); at "start" and "end" the window also touches the next edge.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct Dock {
    pub edge: &'static str,
    pub along: &'static str,
}

impl Dock {
    pub const TOP: Dock = Dock {
        edge: "top",
        along: "center",
    };
}

static DOCK: Mutex<Dock> = Mutex::new(Dock::TOP);

/// Where the island touches the screen now (the page asks once when it loads).
pub fn current_dock() -> Dock {
    *DOCK.lock().unwrap()
}

/// How a fixed place touches the screen: the notch at the top, or a corner.
fn corner_dock(corner: &str) -> Dock {
    let (edge, along) = match corner {
        "topLeft" => ("top", "start"),
        "topRight" => ("top", "end"),
        "bottomLeft" => ("bottom", "start"),
        "bottomRight" => ("bottom", "end"),
        _ => ("top", "center"),
    };
    Dock { edge, along }
}

/// `ideal` kept within `lo..=hi`, and which end it touches, if any.
fn clamp_along(ideal: i32, lo: i32, hi: i32) -> (i32, &'static str) {
    let hi = hi.max(lo);
    if ideal <= lo {
        (lo, "start")
    } else if ideal >= hi {
        (hi, "end")
    } else {
        (ideal, "center")
    }
}

/// A spot the user dragged the island to: "top@0.3", "bottom@0.8", "left@0.4", "right@0.1".
/// `offset` (0..1) is where the island's middle is along the edge, across the work area
/// for top and bottom, down it for left and right. Always against an edge, never past one.
/// `wa` is the work area (x, y, w, h), `win` the window (w, h), all physical.
fn dragged_origin(
    spec: &str,
    wa: (i32, i32, i32, i32),
    win: (i32, i32),
) -> Option<((i32, i32), Dock)> {
    let (edge, offset) = spec.split_once('@')?;
    let offset = offset
        .parse::<f64>()
        .ok()
        .filter(|o| o.is_finite())?
        .clamp(0.0, 1.0);
    let (ax, ay, aw, ah) = wa;
    let (x, across) = clamp_along(
        ax + (offset * aw as f64).round() as i32 - win.0 / 2,
        ax,
        ax + aw - win.0,
    );
    let (y, down) = clamp_along(
        ay + (offset * ah as f64).round() as i32 - win.1 / 2,
        ay,
        ay + ah - win.1,
    );
    let (origin, edge, along) = match edge {
        "top" => ((x, ay), "top", across),
        "bottom" => ((x, ay + ah - win.1), "bottom", across),
        "left" => ((ax, y), "left", down),
        "right" => ((ax + aw - win.0, y), "right", down),
        _ => return None,
    };
    Some((origin, Dock { edge, along }))
}

static DRAGGING: AtomicBool = AtomicBool::new(false);

/// The island follows the pointer, held where it was grabbed (window-logical px).
pub fn drag_start(app: &AppHandle, grab_x: f64, grab_y: f64) {
    // Linux anchors the island to the screen edge (no global cursor on Wayland).
    if !platform::CURSOR_POLL || DRAGGING.swap(true, Ordering::AcqRel) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        while DRAGGING.load(Ordering::Acquire) {
            if let (Some(win), Some((cx, cy))) = (window(&app), cursor_physical()) {
                let scale = win.scale_factor().unwrap_or(1.0);
                let _ = win.set_position(PhysicalPosition::new(
                    (cx - grab_x * scale) as i32,
                    (cy - grab_y * scale) as i32,
                ));
            }
            std::thread::sleep(Duration::from_millis(12));
        }
    });
}

/// The island is let go: the spot ("edge@offset") on the edge nearest the pointer.
pub fn drag_end(app: &AppHandle, pref: &str) -> Option<String> {
    if !DRAGGING.swap(false, Ordering::AcqRel) {
        return None;
    }
    let m = target_monitor(app, pref)?;
    let (cx, cy) = cursor_physical()?;
    let wa = m.work_area();
    let (ax, ay, aw, ah) = (
        wa.position.x as f64,
        wa.position.y as f64,
        wa.size.width as f64,
        wa.size.height as f64,
    );
    let (edge, along) = crate::flow::pill::snap(cx, cy, ax, ay, aw, ah);
    let spec = match edge {
        crate::flow::store::Edge::Left | crate::flow::store::Edge::Right => {
            // Sides: keep the island's middle where it was let go.
            let middle = window(app)
                .and_then(|w| Some((w.outer_position().ok()?, w.outer_size().ok()?)))
                .map(|(p, s)| p.y as f64 + s.height as f64 / 2.0)
                .unwrap_or(cy);
            let offset = ((middle - ay) / ah.max(1.0)).clamp(0.0, 1.0);
            format!(
                "{}@{offset:.4}",
                if edge == crate::flow::store::Edge::Left {
                    "left"
                } else {
                    "right"
                }
            )
        }
        crate::flow::store::Edge::Top => format!("top@{along:.4}"),
        _ => format!("bottom@{along:.4}"),
    };
    Some(spec)
}

pub fn apply_geometry(app: &AppHandle, pref: &str, collapsed: Option<(f64, f64)>) {
    let Some(win) = window(app) else { return };
    let Some(m) = target_monitor(app, pref) else {
        return;
    };

    let scale = m.scale_factor();
    let mp = *m.position();
    let ms = *m.size();
    let wa = m.work_area();
    let zoom = active_zoom(app);

    // The big panel is only ever the unfolded window; a folded island never keeps it.
    let big = is_big() && collapsed.is_none();
    let (lw, lh) = if big {
        let area = wa.size;
        let b = big_size((area.width, area.height), scale * zoom);
        (b.window_width, b.window_height)
    } else if let Some(size) = collapsed {
        clamp_collapsed(size)
    } else {
        // The open "⋯" menu hangs below the island: the window grows by the room it asks for.
        (PANEL_W, PANEL_H + menu_room())
    };
    let (pw, ph) = zoomed_window_size((lw, lh), (wa.size.width, wa.size.height), scale, zoom);
    // Mid-drag the pointer places the island (it is placed again when let go): only the size changes.
    if DRAGGING.load(Ordering::Acquire) {
        let _ = win.set_size(PhysicalSize::new(pw, ph));
        return;
    }
    // Wherever it is, the island grows from its own edge or corner (the big panel too),
    // never past the work area.
    let corner = app
        .try_state::<crate::Shared>()
        .map(|s| s.settings.lock().unwrap().island_corner.clone())
        .unwrap_or_default();
    let ((x, y), dock) = dragged_origin(
        &corner,
        (
            wa.position.x,
            wa.position.y,
            wa.size.width as i32,
            wa.size.height as i32,
        ),
        (pw as i32, ph as i32),
    )
    .unwrap_or_else(|| {
        let origin = corner_origin(
            &corner,
            (mp.x, mp.y, ms.width as i32),
            (wa.position.y + wa.size.height as i32, top_inset(&m)),
            (pw as i32, ph as i32),
        );
        (origin, corner_dock(&corner))
    });
    // The page draws the island against the edge it touches; told before the window moves.
    let changed = {
        let mut last = DOCK.lock().unwrap();
        std::mem::replace(&mut *last, dock) != dock
    };
    if changed {
        let _ = win.emit("island-dock", dock);
    }

    let _ = win.set_size(PhysicalSize::new(pw, ph));
    let _ = win.set_position(PhysicalPosition::new(x, y));
    let (lx, ly) = logical_origin(&m);
    platform::pin_to_monitor(&win, lx, ly);
    // Moving across displays can rescale the window: re-assert the physical size.
    let _ = win.set_size(PhysicalSize::new(pw, ph));
    let _ = win.set_always_on_top(true);

    // On Windows, moving across displays or waking from the strip can clamp or lag
    // the resize or position. If the physical inner size or outer position differs
    // from what was requested, retry once.
    let size_mismatch = win
        .inner_size()
        .is_ok_and(|got| got.width != pw || got.height != ph);
    let pos_mismatch = win
        .outer_position()
        .is_ok_and(|got| got.x != x || got.y != y);
    if size_mismatch || pos_mismatch {
        if let Ok(got) = win.inner_size() {
            crate::log::line(format!(
                "window geometry mismatch: wanted {pw}x{ph}@{x},{y}, got {}x{} (scale {scale}, monitor {}x{})",
                got.width, got.height, ms.width, ms.height
            ));
        }
        let _ = win.set_size(PhysicalSize::new(pw, ph));
        let _ = win.set_position(PhysicalPosition::new(x, y));
    }
}

/// A closed island never grows past the panel, and never shrinks below one
/// pixel (a zero-sized window can't be placed).
pub fn clamp_collapsed((w, h): (f64, f64)) -> (f64, f64) {
    let ok = |v: f64, max: f64| {
        if v.is_finite() {
            v.clamp(1.0, max)
        } else {
            max
        }
    };
    (ok(w, PANEL_W), ok(h, PANEL_H))
}

type ScreenKey = (i32, i32, u32, u32, i32, i32, u32, u32, u64);

static LAST_SCREEN: Mutex<Option<ScreenKey>> = Mutex::new(None);

/// Position, size, work area and scale of the monitor the island lives on. Any
/// change here means the island has to be placed again (even while collapsed).
fn current_screen_key(app: &AppHandle) -> Option<ScreenKey> {
    let pref = app
        .try_state::<crate::Shared>()
        .map(|s| s.settings.lock().unwrap().screen.clone())
        .unwrap_or_else(|| "primary".into());
    let m = target_monitor(app, &pref)?;
    let p = m.position();
    let size = m.size();
    let wa = m.work_area();
    Some((
        p.x,
        p.y + top_inset(&m),
        size.width,
        size.height,
        wa.position.x,
        wa.position.y,
        wa.size.width,
        wa.size.height,
        m.scale_factor().to_bits(),
    ))
}

/// Reposiciona a ilha para o monitor/DPI atual (inclusive recolhida) e avisa a página.
pub fn on_display_change(app: &AppHandle) {
    if let Some(key) = current_screen_key(app) {
        *LAST_SCREEN.lock().unwrap() = Some(key);
    }
    if let Some(shared) = app.try_state::<crate::Shared>() {
        let pref = shared.settings.lock().unwrap().screen.clone();
        let collapsed = shared.gate.collapsed.load(Ordering::Relaxed);
        let size = *shared.gate.collapsed_size.lock().unwrap();
        apply_geometry(app, &pref, collapsed.then_some(size));
        refresh_click_through(app, &shared.gate);
    }
    let _ = app.emit_to(WINDOW_LABEL, "screen-changed", ());
}

/// Compara o monitor atual com o último observado; devolve `true` quando houve mudança real.
fn sync_screen_key_changed(app: &AppHandle) -> bool {
    let Some(now) = current_screen_key(app) else {
        return false;
    };
    let mut last = LAST_SCREEN.lock().unwrap();
    if *last == Some(now) {
        return false;
    }
    let first = last.is_none();
    *last = Some(now);
    !first
}

/// Emits `cursor` (window-logical coordinates) at ~60 Hz while the island is
/// visible. Parked on a condvar the rest of the time.
pub fn spawn_cursor_poll(app: AppHandle, gate: Arc<PollGate>) {
    std::thread::spawn(move || {
        let mut was_down = false;
        let _ = sync_screen_key_changed(&app);
        // Without a cursor to read (Linux) the loop only watches the display
        // layout, and twice a second is plenty for that: waking at 60 Hz just to
        // find no cursor costs CPU for nothing.
        let (period, screen_every) = if platform::CURSOR_POLL {
            (16, 30)
        } else {
            (500, 1)
        };
        let mut parked_ticks: u32 = 0;
        loop {
            // Parked. Folded on Windows, a glance at the cursor four times a
            // second: on the closed island, it is told to wake up, whether or
            // not the webview delivers the pointer to such a small window.
            loop {
                if gate.wait_parked(Duration::from_millis(250)) {
                    break;
                }
                if platform::CURSOR_POLL && gate.collapsed.load(Ordering::Relaxed) {
                    parked_ticks = parked_ticks.wrapping_add(1);
                    if parked_ticks.is_multiple_of(4) && sync_screen_key_changed(&app) {
                        crate::log::line("display layout changed while collapsed — repositioning");
                        on_display_change(&app);
                    }
                    wake_if_hovered(&app, &gate);
                }
            }
            let mut last = (f64::MIN, f64::MIN);
            let mut ticks: u32 = 0;
            // The cursor was far at the last tick, and the page has been told.
            let mut far = false;
            while gate.is_active() {
                std::thread::sleep(Duration::from_millis(if far {
                    FAR_PERIOD_MS
                } else {
                    period
                }));
                if !gate.is_active() {
                    break;
                }

                // Monitors get plugged in, unplugged, rearranged and rescaled, and
                // an island pinned to coordinates that no longer exist is an island
                // nobody can reach. Checked about twice a second — the cursor poll
                // is already running, so this costs one monitor query.
                ticks = ticks.wrapping_add(1);
                if ticks.is_multiple_of(screen_every) && sync_screen_key_changed(&app) {
                    crate::log::line("display layout changed — repositioning");
                    on_display_change(&app);
                }

                let Some(win) = window(&app) else { continue };
                let Ok(origin) = win.outer_position() else {
                    continue;
                };
                let scale = win.scale_factor().unwrap_or(1.0);
                let Some((cx, cy)) = cursor_physical() else {
                    continue;
                };
                let x = (cx - origin.x as f64) / scale;
                let y = (cy - origin.y as f64) / scale;
                let size = match win.inner_size() {
                    Ok(s) => (s.width as f64 / scale, s.height as f64 / scale),
                    Err(_) => (PANEL_W, PANEL_H),
                };

                // Click-through: the window only takes the mouse over the island
                // shape. A small entry margin means the flag is already off by the
                // time a moving cursor reaches a button. Re-evaluated even when the
                // cursor is stationary so rect, click_through_hold and button state
                // changes take effect immediately.
                let zoom = gate.zoom();
                let r = *gate.rect.lock().unwrap();

                // A file being dragged has to be able to find us. WS_EX_TRANSPARENT
                // — what click-through is on Windows — hides the window from
                // WindowFromPoint, so OLE finds no drop target and shows the "no
                // drop" cursor. macOS has no such problem: AppKit delivers drags to
                // registered destinations whatever ignoresMouseEvents says. So while
                // a button is held anywhere over the panel, the whole panel takes
                // the mouse, which also makes the drop zone as forgiving as the Mac's.
                // A press may be the start of a drag: make sure the drop target is
                // ours before the file arrives.
                let down = left_button_down();
                if down && !was_down {
                    let handle = app.clone();
                    let _ =
                        app.run_on_main_thread(move || platform::unblock_webview_drops(&handle));
                }
                was_down = down;

                let tick = evaluate_cursor_tick(
                    x,
                    y,
                    last,
                    size,
                    r,
                    zoom,
                    down,
                    gate.click_through_hold.load(Ordering::Relaxed),
                    far,
                );
                if gate.ignoring.load(Ordering::Relaxed) == tick.accept {
                    // Under the gate's lock, and only while it is open: a tick
                    // still running as the island folds must not make the
                    // closed island click-through after set_collapsed made it
                    // take the mouse — nothing would ever wake it again.
                    let active = gate.active.lock().unwrap();
                    if !*active {
                        break;
                    }
                    gate.ignoring.store(!tick.accept, Ordering::Relaxed);
                    platform::set_click_through(&win, !tick.accept);
                }

                if !tick.moved {
                    continue;
                }
                last = (x, y);
                far = tick.next_far;
                if !tick.emit_cursor {
                    continue;
                }
                let _ = win.emit(
                    "cursor",
                    CursorPayload {
                        x: x / zoom,
                        y: y / zoom,
                    },
                );
            }
        }
    });
}

/// The cursor is on the folded window: it takes the mouse, and the page hears
/// `closed-hover` (it opens the compact island).
fn wake_if_hovered(app: &AppHandle, gate: &PollGate) {
    if gate.click_through_hold.load(Ordering::Relaxed) {
        return;
    }
    let Some(win) = window(app) else { return };
    let (Ok(origin), Ok(size), Some((cx, cy))) =
        (win.outer_position(), win.inner_size(), cursor_physical())
    else {
        return;
    };
    let x = cx - origin.x as f64;
    let y = cy - origin.y as f64;
    if x >= 0.0 && y >= 0.0 && x <= size.width as f64 && y <= size.height as f64 + 2.0 {
        gate.ignoring.store(false, Ordering::Relaxed);
        platform::set_click_through(&win, false);
        let _ = win.emit("closed-hover", ());
    }
}

/// Re-applies click-through after the window or the island changed shape.
///
/// With the cursor poll (Windows) the window takes the mouse again and the next
/// tick decides from the cursor. Without it (Linux) the input region is set to
/// the island itself, or to the whole wake strip while collapsed.
pub fn refresh_click_through(app: &AppHandle, gate: &PollGate) {
    if platform::CURSOR_POLL {
        set_ignore_cursor(app, false);
        gate.forget_ignore_state();
        return;
    }
    let Some(win) = window(app) else { return };
    let zoom = gate.zoom();
    let region = if gate.collapsed.load(Ordering::Relaxed) {
        // The closed island (or the wake strip) itself, never "the whole
        // window": if the window ever fails to shrink, the rest of it must not
        // swallow clicks meant for whatever sits under the top of the screen.
        let (w, h) = clamp_collapsed(*gate.collapsed_size.lock().unwrap());
        Some((0.0, 0.0, w * zoom, h * zoom))
    } else {
        let r = *gate.rect.lock().unwrap();
        if r.w <= 0.0 {
            // Nothing drawn yet: nothing takes the mouse.
            Some((0.0, 0.0, 0.0, 0.0))
        } else {
            let hit_margin = HIT_MARGIN * zoom;
            let x0 = (r.x - hit_margin).max(0.0);
            let y0 = (r.y - hit_margin).max(0.0);
            let x1 = r.x + r.w + hit_margin;
            let y1 = r.y + r.h + hit_margin;
            Some((x0, y0, x1 - x0, y1 - y0))
        }
    };
    platform::set_input_region(&win, region);
}

pub fn set_ignore_cursor(app: &AppHandle, ignore: bool) {
    if let Some(win) = window(app) {
        platform::set_click_through(&win, ignore);
    }
}
