// WhatsApp in the island (experimental), the Windows and Linux port of the Mac's WhatsAppController.swift.
//
// Talks to the local gateway the user runs (GOWA, which Coucou can install and start itself, or
// OpenWA), receives new messages on a webhook bound to 127.0.0.1, falls back to polling every 20 s
// when no webhook comes, and keeps the conversations in memory only: nothing of a message is ever
// written to disk or to a log, and everything is forgotten when Coucou quits or the integration is
// turned off. Runs only while the integration is on and its pill is active: otherwise there is no
// timer, no listener and no request at all.
//
// The rules (inbox, filters, signatures, limits) are in model.rs and gateway.rs, the HTTP calls in
// provider.rs, the listener in webhook.rs, GOWA's install and process in install.rs and process.rs.
// The island draws what `IslandView` says (src/views/whatsapp.ts), Settings what `SettingsView`
// says (src/settings/whatsapp.ts); both only ever see status codes, which they translate.

pub mod aprovar;
pub mod archive;
pub mod citacao;
pub mod documento;
pub mod gateway;
pub mod install;
pub mod kanban;
pub mod model;
pub mod pessoal;
pub mod prefs;
pub mod process;
pub mod provider;
pub mod rascunho_tool;
pub mod resposta;
pub mod store;
pub mod voz;
pub mod webhook;

use std::collections::HashSet;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, Mutex, MutexGuard, OnceLock, PoisonError};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

use gateway::{Kind, Link, WebhookEvent};
use install::Step;
use model::{Conversation, Filters, Inbox, Message, Outcome, RateLimit, Refusal};
use prefs::Prefs;
use provider::{AvatarFetch, Provider, WaError};
use webhook::Listener;

pub const PILL_ID: &str = "integration_whatsapp";
const WEBHOOK_PATH: &str = "/whatsapp";
/// Credential store entries, Rust-only (secrets.rs INTERNAL_KEYS): the webview never reads them.
pub const URL_KEY: &str = "whatsapp-url";
pub const CREDENTIAL_KEY: &str = "whatsapp-api-key";
pub const SECRET_KEY: &str = "whatsapp-webhook-secret";

const ISLAND_EVENT: &str = "whatsapp";
const PILL_EVENT: &str = "whatsapp-pill";
const SETTINGS_EVENT: &str = "whatsapp-settings";

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum LinkState {
    Off,
    /// The gateway's address can't be used.
    BadUrl,
    Connecting,
    /// The gateway runs, WhatsApp isn't linked: the QR is shown in Settings.
    NeedsQr,
    Connected,
    Unreachable,
    Unauthorized,
    /// The gateway's own error message.
    Failed {
        detail: String,
    },
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum WebhookState {
    Off,
    /// Listening on the port, not yet accepted by the gateway.
    Listening,
    /// The gateway accepted the address: messages come on their own.
    Registered,
    /// The gateway refused it (its message): polling instead.
    Refused {
        detail: String,
    },
    /// The port is taken.
    PortBusy {
        port: u16,
    },
}

/// Why the last reply didn't go (shown under the field until the next try).
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "code", rename_all = "camelCase")]
pub enum SendError {
    TooLong,
    TooFast,
    Unreachable,
    Unauthorized,
    NeedsQr,
    Refused { detail: String },
}

/// What happens to the pill (src/island/whatsapp.ts).
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum PillEvent {
    /// A new message reaches you: only the conversation's name, never the text.
    Message { name: String },
    /// Nothing unread is left: the badge goes.
    Read,
    /// Turned off: the pill goes back to idle.
    Reset,
}

/// What the island shows.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IslandView {
    pub on: bool,
    pub link: LinkState,
    /// Newest first, filters applied.
    pub conversations: Vec<Conversation>,
    pub unread: u32,
    pub sending: bool,
    pub send_error: Option<SendError>,
    /// The gateway failed twice in a row: a small red dot on the pill.
    pub down: bool,
    /// WhatsApp silenced until this moment (ms Unix): 0 when it isn't.
    pub silenced_until: i64,
    /// Não lidas para o "Precisa de você" do Meu dia: valem mesmo com o silêncio ligado (que só cala
    /// a ilha); ignoradas e grupos silenciados ficam de fora.
    pub pending: Vec<PendingChat>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingChat {
    pub id: String,
    pub name: String,
    pub is_group: bool,
    pub unread: u32,
    pub last_activity: i64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IgnoredChat {
    pub id: String,
    pub name: String,
}

/// What Settings shows.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsView {
    pub prefs: Prefs,
    /// The address typed in Settings, "" for the gateway's default.
    pub url: String,
    pub default_url: String,
    pub has_credential: bool,
    pub link: LinkState,
    pub webhook: WebhookState,
    /// A `data:image/png;base64,…` URL while WhatsApp waits for the scan.
    pub qr: Option<String>,
    /// This account's number once linked.
    pub me: Option<String>,
    pub install: Step,
    /// A GOWA binary Coucou can start (the one it installed, or one the user gave).
    pub installed: bool,
    /// Where GOWA keeps its WhatsApp session (and Coucou the binary it installed).
    pub gowa_dir: String,
    pub pill_active: bool,
    pub ignored: Vec<IgnoredChat>,
    /// The latest conversations (up to `RECENT_CHATS`) that aren't ignored, to pick from by name.
    pub recent: Vec<IgnoredChat>,
}

/// How many conversations Settings offers to silence by name.
const RECENT_CHATS: usize = 50;
/// Trailing messages included in `IslandView` for the currently open chat (matches `lastMessages`).
const ISLAND_OPEN_MESSAGES: usize = 10;

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "result", rename_all = "camelCase")]
pub enum TestResult {
    Connected { who: String },
    NeedsQr,
    Connecting,
    BadUrl,
    Unreachable,
    Unauthorized,
    Refused { detail: String },
}

struct Ctl {
    prefs: Prefs,
    url: String,
    has_credential: bool,
    pill_active: bool,
    provider: Option<Arc<Provider>>,
    /// Bumped at each start and stop: an answer from before a restart is dropped.
    generation: u64,
    link: LinkState,
    webhook: WebhookState,
    secret: String,
    qr: Option<String>,
    qr_expiry: Option<Instant>,
    me: Option<String>,
    inbox: Inbox,
    listener: Option<Listener>,
    tick: u64,
    refreshing: bool,
    polling: bool,
    backfilled: bool,
    last_webhook: Option<Instant>,
    last_poll_ms: i64,
    naming: HashSet<String>,
    /// The conversation open in the card: what arrives there is seen, so it isn't unread.
    open_chat: Option<String>,
    rate: RateLimit,
    /// Failed checks in a row (the gateway down, refusing, unreachable).
    failures: u32,
    down: bool,
    sending: bool,
    send_error: Option<SendError>,
    install: Step,
    /// Áudios recebidos à espera de transcrição; o texto fica só na caixa, em memória.
    voice: voz::Queue,
    /// A geração do trabalhador dos áudios, quando há um.
    voice_worker: Option<u64>,
}

static CTL: LazyLock<Mutex<Ctl>> = LazyLock::new(|| {
    Mutex::new(Ctl {
        prefs: Prefs::default(),
        url: String::new(),
        has_credential: false,
        pill_active: false,
        provider: None,
        generation: 0,
        link: LinkState::Off,
        webhook: WebhookState::Off,
        secret: String::new(),
        qr: None,
        qr_expiry: None,
        me: None,
        inbox: Inbox::default(),
        listener: None,
        tick: 0,
        refreshing: false,
        polling: false,
        backfilled: false,
        last_webhook: None,
        last_poll_ms: 0,
        naming: HashSet::new(),
        open_chat: None,
        rate: RateLimit::default(),
        failures: 0,
        down: false,
        sending: false,
        send_error: None,
        install: Step::Idle,
        voice: voz::Queue::default(),
        voice_worker: None,
    })
});

static APP: OnceLock<AppHandle> = OnceLock::new();

fn ctl() -> MutexGuard<'static, Ctl> {
    CTL.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Ctl {
    fn kind(&self) -> Kind {
        Kind::from_name(&self.prefs.gateway)
    }

    fn should_run(&self) -> bool {
        self.prefs.enabled && self.pill_active
    }

    fn filters(&self) -> Filters {
        Filters {
            mute_groups: self.prefs.mute_groups,
            ignored: self.prefs.ignored.iter().cloned().collect(),
            silenced: gateway::now_ms() < self.prefs.silenced_until,
        }
    }

    fn effective_url(&self) -> String {
        if self.url.is_empty() {
            self.kind().default_url().to_string()
        } else {
            self.url.clone()
        }
    }

    fn webhook_alive(&self) -> bool {
        self.last_webhook
            .is_some_and(|t| t.elapsed() < Duration::from_secs(300))
    }

    /// The latest visible conversation that still has unread messages, if any.
    fn first_unread_visible_name(&self) -> Option<String> {
        let filters = self.filters();
        self.inbox
            .visible(&filters)
            .into_iter()
            .find(|conv| conv.unread > 0)
            .map(|conv| conv.name.clone())
    }

    fn island_view(&self) -> IslandView {
        let sorted = self.inbox.sorted();
        self.island_view_from_sorted(&sorted)
    }

    fn island_view_from_sorted(&self, sorted: &[&Conversation]) -> IslandView {
        let filters = self.filters();
        let mut conversations = Vec::new();
        let mut unread = 0u32;
        if !filters.silenced {
            for c in sorted {
                if !Inbox::is_visible(c, &filters) {
                    continue;
                }
                unread += c.unread;
                let keep = if self.open_chat.as_deref() == Some(c.id.as_str()) {
                    ISLAND_OPEN_MESSAGES
                } else {
                    1
                };
                let start = c.messages.len().saturating_sub(keep);
                conversations.push(Conversation {
                    id: c.id.clone(),
                    name: c.name.clone(),
                    is_group: c.is_group,
                    messages: c.messages[start..].to_vec(),
                    unread: c.unread,
                    last_activity: c.last_activity,
                });
            }
        }
        let audible = Filters {
            silenced: false,
            ..filters.clone()
        };
        let pending = sorted
            .iter()
            .filter(|c| c.unread > 0 && Inbox::is_visible(c, &audible))
            .map(|c| PendingChat {
                id: c.id.clone(),
                name: c.name.clone(),
                is_group: c.is_group,
                unread: c.unread,
                last_activity: c.last_activity,
            })
            .collect();
        IslandView {
            pending,
            on: self.should_run() && self.provider.is_some(),
            link: self.link.clone(),
            conversations,
            unread,
            sending: self.sending,
            send_error: self.send_error.clone(),
            down: self.down,
            silenced_until: self.prefs.silenced_until,
        }
    }

    #[cfg(test)]
    fn settings_view(&self) -> SettingsView {
        let sorted = self.inbox.sorted();
        self.settings_view_from_sorted(&sorted, is_gowa_installed(&self.prefs.gowa_path))
    }

    fn settings_view_from_sorted(&self, sorted: &[&Conversation], installed: bool) -> SettingsView {
        let recent = sorted
            .iter()
            .copied()
            .filter(|c| !self.prefs.ignored.contains(&c.id))
            .take(RECENT_CHATS)
            .map(|c| IgnoredChat {
                id: c.id.clone(),
                name: c.name.clone(),
            })
            .collect();
        SettingsView {
            prefs: self.prefs.clone(),
            url: self.url.clone(),
            default_url: self.kind().default_url().to_string(),
            has_credential: self.has_credential,
            link: self.link.clone(),
            webhook: self.webhook.clone(),
            qr: self.qr.clone(),
            me: self.me.as_deref().map(model::display_number),
            install: self.install.clone(),
            installed,
            gowa_dir: process::working_dir().to_string_lossy().into_owned(),
            pill_active: self.pill_active,
            ignored: self
                .prefs
                .ignored
                .iter()
                .map(|id| IgnoredChat {
                    id: id.clone(),
                    name: self
                        .inbox
                        .conversations
                        .get(id)
                        .map(|c| c.name.clone())
                        .unwrap_or_else(|| model::display_number(id)),
                })
                .collect(),
            recent,
        }
    }
}

fn is_gowa_installed(gowa_path: &str) -> bool {
    let path = gowa_path.trim();
    !path.is_empty() && process::is_runnable(std::path::Path::new(path))
}

// ── Telling the pages ─────────────────────────────────────────────────────────

/// Both pages redraw from what changed. Never called with the lock held.
fn changed() {
    let Some(app) = APP.get() else { return };
    let need_settings = app.get_webview_window(crate::HUB_LABEL).is_some();
    let (island, settings_and_path) = {
        let c = ctl();
        let sorted = c.inbox.sorted();
        let island = c.island_view_from_sorted(&sorted);
        let settings_and_path = need_settings.then(|| {
            (
                c.settings_view_from_sorted(&sorted, false),
                c.prefs.gowa_path.clone(),
            )
        });
        (island, settings_and_path)
    };
    let _ = app.emit_to(crate::island::WINDOW_LABEL, ISLAND_EVENT, island);
    if let Some((mut settings, gowa_path)) = settings_and_path {
        settings.installed = is_gowa_installed(&gowa_path);
        let _ = app.emit_to(crate::HUB_LABEL, SETTINGS_EVENT, settings);
    }
}

fn pill(event: PillEvent) {
    if let Some(app) = APP.get() {
        let _ = app.emit_to(crate::island::WINDOW_LABEL, PILL_EVENT, event);
    }
}

/// Brings the pill back with the latest visible unread conversation, if there is one.
fn restore_unread_pill() {
    let name = ctl().first_unread_visible_name();
    if let Some(name) = name {
        pill(PillEvent::Message { name });
    }
}

/// Bumped at each change of the silence: a timer armed before it does nothing when it wakes up.
static SILENCE_GEN: AtomicU64 = AtomicU64::new(0);

/// One timer for the end of the silence (no polling). When it fires, the pill comes back with the
/// latest conversation still unread, if there is one.
fn arm_silence_timer(until: i64) {
    let gen = SILENCE_GEN.fetch_add(1, Ordering::SeqCst) + 1;
    let now = gateway::now_ms();
    if until <= now || until == prefs::SILENCE_FOREVER {
        return;
    }
    // A second past the moment, so the silence is really over when the timer wakes up.
    let wait = Duration::from_millis((until - now) as u64 + 1_000);
    std::thread::spawn(move || {
        std::thread::sleep(wait);
        if SILENCE_GEN.load(Ordering::SeqCst) != gen {
            return;
        }
        changed();
        restore_unread_pill();
    });
}

fn spawn<F: std::future::Future<Output = ()> + Send + 'static>(f: F) {
    tauri::async_runtime::spawn(f);
}

/// GOWA started or stopped to match Settings, off the async threads (stopping it waits a second).
fn sync_gowa(c: &Ctl) {
    let wanted = c.prefs.auto_start && c.kind() == Kind::Gowa;
    let (binary, url) = (c.prefs.gowa_path.clone(), c.effective_url());
    // The vault is read off the controller lock and off the async threads: a slow vault must not freeze the UI.
    tauri::async_runtime::spawn_blocking(move || {
        let credential = if wanted {
            crate::secrets::get_internal(CREDENTIAL_KEY).unwrap_or_default()
        } else {
            String::new()
        };
        process::sync(wanted, &binary, &url, &credential);
    });
}

/// The webhook's signing secret, made once (random, 64 hex characters), kept in the credential store.
fn webhook_secret() -> String {
    if let Some(s) = crate::secrets::get_internal(SECRET_KEY).filter(|s| s.len() >= 16) {
        return s;
    }
    use ring::rand::{SecureRandom, SystemRandom};
    let mut bytes = [0u8; 32];
    if SystemRandom::new().fill(&mut bytes).is_err() {
        return String::new(); // no secret, no webhook: polling only
    }
    let s = gateway::hex(&bytes);
    let _ = crate::secrets::set_internal(SECRET_KEY, &s);
    s
}

// ── Lifecycle ─────────────────────────────────────────────────────────────────

/// Called once at launch.
pub fn start(app: &AppHandle, active_integrations: &[String]) {
    // O WhatsApp pessoal (J1) é outro controlador: o do Orbit abaixo não muda.
    crate::chat_proprio::start(app);
    pessoal::start(app);
    let _ = APP.set(app.clone());
    let silenced_until = {
        let mut c = ctl();
        c.prefs = prefs::load();
        c.url = crate::secrets::get_internal(URL_KEY).unwrap_or_default();
        c.has_credential = crate::secrets::get_internal(CREDENTIAL_KEY).is_some();
        c.pill_active = active_integrations.iter().any(|x| x == PILL_ID);
        c.prefs.silenced_until
    };
    arm_silence_timer(silenced_until);
    update();
}

/// Settings were saved: the pill turned on or off from anywhere is followed.
pub fn sync(active_integrations: &[String]) {
    let active = active_integrations.iter().any(|x| x == PILL_ID);
    let moved = {
        let mut c = ctl();
        let moved = c.pill_active != active;
        c.pill_active = active;
        moved
    };
    if moved {
        update();
    }
}

/// Coucou quits: GOWA goes with it, and so does everything in memory.
pub fn shutdown() {
    pessoal::shutdown();
    {
        let mut c = ctl();
        c.generation += 1;
        if let Some(l) = c.listener.take() {
            l.stop();
        }
        c.provider = None;
        c.inbox.clear();
    }
    process::stop_now();
}

fn update() {
    let (run, running) = {
        let c = ctl();
        (c.should_run(), c.provider.is_some())
    };
    if run && !running {
        begin();
    } else if !run && running {
        stop(true);
        changed();
    } else {
        changed();
    }
}

/// Settings changed (on/off, gateway, URL, credentials, port): start over.
fn settings_changed() {
    let forget = !ctl().should_run();
    stop(forget);
    update();
}

fn begin() {
    let secret = webhook_secret();
    // Read before taking the controller lock: a slow credential vault must not freeze the WhatsApp UI.
    let credential = crate::secrets::get_internal(CREDENTIAL_KEY);
    let (gen, port, kind) = {
        let mut c = ctl();
        let kind = c.kind();
        let Some(base) = provider::parse_base(&c.effective_url()) else {
            c.link = LinkState::BadUrl;
            drop(c);
            changed();
            return;
        };
        let Ok(provider) = Provider::new(kind, base, credential) else {
            c.link = LinkState::Unreachable;
            drop(c);
            changed();
            return;
        };
        c.provider = Some(Arc::new(provider));
        c.generation += 1;
        c.link = LinkState::Connecting;
        c.secret = secret.clone();
        c.tick = 0;
        // GOWA started by Coucou when asked to, before the first check.
        sync_gowa(&c);
        (c.generation, c.prefs.port, kind)
    };
    // The Orbit bridge posts nothing: no port to open, Coucou polls it.
    if matches!(kind, Kind::Gowa | Kind::Openwa) {
        start_listener(gen, port, kind, secret);
    }
    spawn_ticker(gen);
    changed();
    refresh();
}

/// Stops talking to the gateway. `forget`: the conversations go too.
fn stop(forget: bool) {
    let mut c = ctl();
    c.generation += 1;
    c.refreshing = false;
    c.polling = false;
    if let Some(l) = c.listener.take() {
        l.stop();
    }
    c.provider = None;
    c.link = LinkState::Off;
    c.webhook = WebhookState::Off;
    c.qr = None;
    c.qr_expiry = None;
    c.me = None;
    c.backfilled = false;
    c.last_webhook = None;
    c.naming.clear();
    *panel_cache() = PanelCache::default();
    avatars().clear();
    c.failures = 0;
    c.down = false;
    c.sending = false;
    c.send_error = None;
    // Turned off: GOWA goes too. Otherwise begin() keeps it, or restarts it if its settings changed.
    if !c.should_run() {
        tauri::async_runtime::spawn_blocking(process::stop_now);
    }
    if forget {
        c.open_chat = None;
        c.inbox.clear();
        c.voice.clear();
        drop(c);
        pill(PillEvent::Reset);
    }
}

fn start_listener(gen: u64, port: u16, kind: Kind, secret: String) {
    let handler: webhook::Handler = Arc::new(move |request| {
        if request.method != "POST" || !request.path.starts_with(WEBHOOK_PATH) {
            return 404;
        }
        // Signed by the gateway with Coucou's secret, over the exact bytes received.
        if !gateway::verify(kind, &request.headers, &request.body, &secret) {
            return 401;
        }
        let body = request.body;
        spawn(async move { received(gen, kind, &body) });
        200
    });
    let listener = Listener::start(port, handler);
    let mut c = ctl();
    if c.generation != gen {
        if let Ok(l) = listener {
            l.stop();
        }
        return;
    }
    match listener {
        Ok(l) => {
            c.listener = Some(l);
            c.webhook = WebhookState::Listening;
        }
        Err(()) => c.webhook = WebhookState::PortBusy { port },
    }
}

/// Detecta salto de relógio de parede (sleep/hibernação): no Windows `Instant` pode pausar ou
/// divergir durante suspensão, enquanto `SystemTime` reflete o tempo real decorrido.
fn detect_sleep_gap(
    last: std::time::SystemTime,
    now: std::time::SystemTime,
    threshold: Duration,
) -> bool {
    now.duration_since(last)
        .map(|elapsed| elapsed > threshold)
        .unwrap_or(false)
}

fn reset_webhook_after_wake() -> bool {
    let mut c = ctl();
    if c.provider.is_none() {
        return false;
    }
    if c.webhook == WebhookState::Registered {
        c.webhook = WebhookState::Listening;
    }
    c.last_webhook = None;
    true
}

/// Retomada pós-sleep/hibernação (WM_POWERBROADCAST): revalida o webhook e o estado da ponte.
pub fn on_system_wake() {
    if reset_webhook_after_wake() && !crate::integrations::PAUSED.load(Ordering::Relaxed) {
        refresh();
    }
}

/// Retorno de conectividade de rede: força rechecagem se o WhatsApp estiver ligado.
pub fn on_network_online() {
    if crate::integrations::PAUSED.load(Ordering::Relaxed) {
        return;
    }
    if ctl().provider.is_some() {
        refresh();
    }
}

fn spawn_ticker(gen: u64) {
    spawn(async move {
        let mut last = std::time::SystemTime::now();
        loop {
            tokio::time::sleep(Duration::from_secs(5)).await;
            if ctl().generation != gen {
                break;
            }
            let now = std::time::SystemTime::now();
            // Back from sleep (wall clock jumped far past 5 s): nothing is trusted, the gateway
            // may have restarted without Coucou's webhook.
            if detect_sleep_gap(last, now, Duration::from_secs(30)) {
                reset_webhook_after_wake();
            }
            last = now;
            on_tick();
        }
    });
}

fn on_tick() {
    // Paused from the tray: nothing reaches the network.
    if crate::integrations::PAUSED.load(Ordering::Relaxed) {
        return;
    }
    let (refresh_now, poll_now) = {
        let mut c = ctl();
        c.tick += 1;
        if c.link != LinkState::Connected {
            // Every 5 s while linking (QR, gateway coming up); every 30 s once the gateway has
            // been down for a minute.
            (!(c.failures > 12 && !c.tick.is_multiple_of(6)), false)
        } else {
            // Every minute: still linked? Every 20 s: new messages, unless the webhook delivers.
            (c.tick.is_multiple_of(12), c.tick.is_multiple_of(4))
        }
    };
    if refresh_now {
        refresh();
    }
    if poll_now {
        poll();
    }
}

// ── Status and QR ─────────────────────────────────────────────────────────────

fn refresh() {
    let (provider, gen) = {
        let mut c = ctl();
        let Some(p) = c.provider.clone() else { return };
        if c.refreshing {
            return;
        }
        c.refreshing = true;
        (p, c.generation)
    };
    spawn(async move {
        let result = provider.status().await;
        let (mut register, mut backfill_now, mut ask_qr) = (false, false, false);
        {
            let mut c = ctl();
            if c.generation != gen {
                return;
            }
            match result {
                Ok(status) => {
                    if c.failures > 0 {
                        c.failures = 0;
                        c.down = false;
                    }
                    c.me = status.me;
                    match status.link {
                        Link::Connected => {
                            if c.link != LinkState::Connected {
                                c.qr = None;
                            }
                            c.link = LinkState::Connected;
                            register = c.webhook == WebhookState::Listening;
                            if !c.backfilled {
                                c.backfilled = true;
                                backfill_now = true;
                            }
                        }
                        Link::NeedsQr => {
                            c.link = LinkState::NeedsQr;
                            if c.qr.is_none() || c.qr_expiry.is_none_or(|t| Instant::now() > t) {
                                // Not asked again for 15 s even when nothing came: each GOWA login
                                // call restarts the pairing.
                                c.qr_expiry = Some(Instant::now() + Duration::from_secs(15));
                                ask_qr = true;
                            }
                        }
                        Link::Connecting => c.link = LinkState::Connecting,
                    }
                }
                Err(err) => apply(&mut c, err),
            }
        }
        changed();
        if register {
            register_webhook(&provider, gen).await;
        }
        if backfill_now {
            backfill(&provider, gen).await;
        }
        if ask_qr {
            let qr = provider.qr().await;
            let mut c = ctl();
            if c.generation == gen {
                match qr {
                    Ok(Some(qr)) => {
                        c.qr = Some(qr.data_url);
                        c.qr_expiry = Some(Instant::now() + Duration::from_secs(qr.seconds));
                    }
                    Ok(None) => {}
                    Err(err) => apply(&mut c, err),
                }
            }
            drop(c);
            changed();
        }
        let mut c = ctl();
        if c.generation == gen {
            c.refreshing = false;
        }
    });
}

fn apply(c: &mut Ctl, error: WaError) {
    c.link = match &error {
        WaError::Unreachable => LinkState::Unreachable,
        WaError::Unauthorized => LinkState::Unauthorized,
        WaError::NotLoggedIn => LinkState::NeedsQr,
        WaError::Refused(why) => LinkState::Failed {
            detail: why.clone(),
        },
    };
    if error == WaError::NotLoggedIn {
        return;
    }
    c.failures += 1;
    // Twice in a row (not a gateway still starting): a small red dot on the pill, nothing more.
    if c.failures == 2 {
        c.down = true;
    }
    // GOWA started by Coucou and gone (crash, killed): started again, once a minute at most.
    if error == WaError::Unreachable {
        sync_gowa(c);
    }
}

/// One check from Settings' "Test connection": what the gateway says.
async fn test_connection() -> TestResult {
    // The running connection when there is one (a second one could race it for OpenWA's session).
    let credential = crate::secrets::get_internal(CREDENTIAL_KEY);
    let provider = {
        let c = ctl();
        match c.provider.clone() {
            Some(p) => p,
            None => {
                let Some(base) = provider::parse_base(&c.effective_url()) else {
                    return TestResult::BadUrl;
                };
                match Provider::new(c.kind(), base, credential) {
                    Ok(p) => Arc::new(p),
                    Err(_) => return TestResult::Unreachable,
                }
            }
        }
    };
    let mut attempt = 0;
    let status = loop {
        match provider.status().await {
            // GOWA just started by Coucou: a few seconds to come up.
            Err(WaError::Unreachable) if process::is_running() && attempt < 8 => {
                attempt += 1;
                tokio::time::sleep(Duration::from_secs(1)).await;
            }
            other => break other,
        }
    };
    match status {
        Ok(s) => match s.link {
            Link::Connected => TestResult::Connected {
                who: s
                    .me
                    .as_deref()
                    .map(model::display_number)
                    .unwrap_or_default(),
            },
            Link::NeedsQr => TestResult::NeedsQr,
            Link::Connecting => TestResult::Connecting,
        },
        Err(WaError::Unreachable) => TestResult::Unreachable,
        Err(WaError::Unauthorized) => TestResult::Unauthorized,
        Err(WaError::NotLoggedIn) => TestResult::NeedsQr,
        Err(WaError::Refused(detail)) => TestResult::Refused { detail },
    }
}

// ── Webhook ───────────────────────────────────────────────────────────────────

async fn register_webhook(provider: &Provider, gen: u64) {
    let (url, secret) = {
        let c = ctl();
        (
            format!("http://127.0.0.1:{}{WEBHOOK_PATH}", c.prefs.port),
            c.secret.clone(),
        )
    };
    if secret.is_empty() {
        return;
    }
    let result = provider.register_webhook(&url, &secret).await;
    {
        let mut c = ctl();
        if c.generation != gen {
            return;
        }
        match result {
            Ok(()) => c.webhook = WebhookState::Registered,
            Err(WaError::Refused(why)) => {
                crate::log::line(format!("whatsapp: the gateway refused the webhook: {why}"));
                c.webhook = WebhookState::Refused { detail: why };
            }
            // Tried again on the next minute's check.
            Err(_) => {}
        }
    }
    changed();
}

fn received(gen: u64, kind: Kind, body: &[u8]) {
    let (fresh, groups) = {
        let mut c = ctl();
        if c.generation != gen || c.provider.is_none() {
            return;
        }
        c.last_webhook = Some(Instant::now());
        if c.webhook != WebhookState::Registered {
            c.webhook = WebhookState::Registered;
        }
        let me = c.me.clone();
        let Some(WebhookEvent::Message(message)) =
            gateway::parse_webhook(kind, body, me.as_deref())
        else {
            return;
        };
        ingest(&mut c, vec![message])
    };
    after_ingest(gen, fresh, groups);
}

// ── Messages ──────────────────────────────────────────────────────────────────

/// The last hours of history, once linked: kept, but nothing counts as new.
async fn backfill(provider: &Arc<Provider>, gen: u64) {
    let me = ctl().me.clone();
    let since = gateway::now_ms() - 12 * 3600 * 1000;
    let Ok(messages) = provider.recent_messages(since, me.as_deref()).await else {
        return;
    };
    let groups = {
        let mut c = ctl();
        if c.generation != gen {
            return;
        }
        let filters = c.filters();
        // History: kept, never counted as unread, never announced.
        let chats: Vec<String> = messages
            .iter()
            .map(|m| model::normalized(&m.chat))
            .collect();
        for message in messages {
            c.inbox.add(message, &filters, None, true);
        }
        let groups = chats
            .iter()
            .filter_map(|chat| needs_name(&mut c, chat))
            .collect::<Vec<_>>();
        c.last_poll_ms = gateway::now_ms();
        groups
    };
    name_groups(provider.clone(), gen, groups);
    changed();
}

fn poll() {
    let (provider, gen, since, me) = {
        let mut c = ctl();
        let Some(p) = c.provider.clone() else { return };
        if c.polling || c.webhook_alive() || !c.backfilled {
            return;
        }
        c.polling = true;
        // A little overlap; duplicates are dropped.
        (p, c.generation, c.last_poll_ms - 30_000, c.me.clone())
    };
    spawn(async move {
        let started = gateway::now_ms();
        let result = provider.recent_messages(since, me.as_deref()).await;
        let (fresh, groups) = {
            let mut c = ctl();
            if c.generation != gen {
                return;
            }
            c.polling = false;
            let Ok(messages) = result else { return };
            c.last_poll_ms = started;
            ingest(&mut c, messages)
        };
        after_ingest(gen, fresh, groups);
    });
}

/// Adds what arrived. Returns the conversation to announce (its name), and the groups to name.
fn ingest(c: &mut Ctl, messages: Vec<Message>) -> (Option<String>, Vec<String>) {
    let filters = c.filters();
    let mut fresh: Option<String> = None;
    let mut groups = Vec::new();
    for message in messages {
        let key = model::normalized(&message.chat);
        let from_me = message.from_me;
        let heard = message.clone();
        let outcome = c.inbox.add(message, &filters, None, false);
        if !matches!(outcome, Outcome::Duplicate | Outcome::Ignored) {
            queue_voice(c, &filters, &key, heard);
        }
        if let Some(g) = needs_name(c, &key) {
            groups.push(g);
        }
        if c.open_chat.as_deref() == Some(key.as_str()) {
            // Read on screen: no unread, no Mochi. The receipt waits for a reply (or the next
            // opening), as Settings says.
            c.inbox.mark_read(&key);
            continue;
        }
        if outcome == Outcome::Notify && !from_me {
            fresh = Some(key);
        }
    }
    let name = fresh.map(|key| {
        c.inbox
            .conversations
            .get(&key)
            .map(|conv| conv.name.clone())
            .unwrap_or_else(|| model::display_number(&key))
    });
    (name, groups)
}

fn after_ingest(gen: u64, fresh: Option<String>, groups: Vec<String>) {
    if let Some(name) = fresh {
        pill(PillEvent::Message { name });
    }
    if let Some(provider) = ctl().provider.clone() {
        name_groups(provider, gen, groups);
    }
    changed();
    kick_voice();
}

// ── Os áudios recebidos ───────────────────────────────────────────────────────

/// Enfileira o áudio recebido e sem texto (nunca o do dono, nem o de grupo silenciado). A fila
/// lembra o que já viu: o que falhou não é tentado de novo.
fn queue_voice(c: &mut Ctl, filters: &Filters, chat: &str, mut message: Message) {
    let muted = model::is_group(chat) && filters.mute_groups && !message.mentions_me;
    if message.from_me || muted || filters.ignored.contains(chat) {
        return;
    }
    message.chat = chat.to_string();
    for job in voz::jobs_from(std::slice::from_ref(&message)) {
        c.voice.push(job);
    }
}

/// Reserva uma geração do trabalhador de áudios só quando há fila e um modelo de ditado pronto.
fn reserve_voice_worker<F>(mut transcriber: F) -> Option<(u64, voz::Transcriber)>
where
    F: FnMut() -> Option<voz::Transcriber>,
{
    let has_work = {
        let c = ctl();
        !c.voice.is_empty() && c.voice_worker != Some(c.generation)
    };
    if !has_work {
        return None;
    }
    // Sem modelo de ditado nada é baixado nem retirado da fila: espera o modelo existir.
    let first = transcriber()?;
    let mut c = ctl();
    if c.voice.is_empty() || c.voice_worker == Some(c.generation) {
        return None;
    }
    c.voice_worker = Some(c.generation);
    Some((c.generation, first))
}

async fn run_voice_worker<F, C>(
    gen: u64,
    mut first_transcriber: Option<voz::Transcriber>,
    mut transcriber: F,
    mut on_change: C,
) where
    F: FnMut() -> Option<voz::Transcriber>,
    C: FnMut(),
{
    loop {
        let Some(transcribe) = first_transcriber.take().or_else(&mut transcriber) else {
            let mut c = ctl();
            if c.generation == gen {
                c.voice_worker = None;
            }
            break;
        };
        let (provider, job) = {
            let mut c = ctl();
            if c.generation != gen {
                break;
            }
            let provider = c.provider.clone();
            let next = provider.and_then(|p| c.voice.pop().map(|j| (p, j)));
            let Some(next) = next else {
                c.voice_worker = None;
                break;
            };
            next
        };
        let env = voz::Env {
            tmp_dir: crate::platform::local_dir().join("voz-tmp"),
            ffmpeg: "ffmpeg".into(),
            transcribe,
        };
        let result = {
            let _one = voz::ONE_AT_A_TIME.lock().await;
            voz::process(&provider, &job, &env).await
        };
        let Ok(text) = result else { continue };
        let applied = {
            let mut c = ctl();
            c.generation == gen && set_transcript(&mut c.inbox, &job.chat, &job.id, &text)
        };
        if applied {
            on_change();
        }
    }
}

/// Liga o trabalhador dos áudios, se há o que fazer, modelo de ditado pronto e nenhum desta geração.
fn kick_voice() {
    let get_transcriber = || voz::dictation_transcriber(voz::dictation_profile(APP.get()));
    let Some((gen, first)) = reserve_voice_worker(get_transcriber) else {
        return;
    };
    spawn(async move {
        run_voice_worker(gen, Some(first), get_transcriber, changed).await;
    });
}

/// O texto transcrito entra na própria mensagem da caixa (só em memória).
fn set_transcript(inbox: &mut Inbox, chat: &str, id: &str, text: &str) -> bool {
    let message = inbox
        .conversations
        .get_mut(chat)
        .and_then(|c| c.messages.iter_mut().find(|m| m.id == id));
    match message {
        Some(m) if m.text.trim().is_empty() => {
            m.text = voz::label(text);
            true
        }
        _ => false,
    }
}

/// Groups arrive under their id (GOWA's webhook carries no group name): asked once.
fn needs_name(c: &mut Ctl, chat: &str) -> Option<String> {
    if !model::is_group(chat) || c.naming.contains(chat) {
        return None;
    }
    let conv = c.inbox.conversations.get(chat)?;
    if conv.name != model::display_number(chat) {
        return None;
    }
    c.naming.insert(chat.to_string());
    Some(chat.to_string())
}

async fn resolve_group_names<F: FnMut()>(
    provider: &Provider,
    gen: u64,
    groups: Vec<String>,
    mut on_changed: F,
) {
    let mut renamed = false;
    for chat in groups {
        let Some(name) = provider.group_name(&chat).await else {
            continue;
        };
        let mut c = ctl();
        if c.generation != gen {
            return;
        }
        c.inbox.rename(&chat, &name);
        renamed = true;
    }
    if renamed {
        on_changed();
    }
}

fn name_groups(provider: Arc<Provider>, gen: u64, groups: Vec<String>) {
    if groups.is_empty() {
        return;
    }
    spawn(async move {
        resolve_group_names(&provider, gen, groups, changed).await;
    });
}

// ── The conversation ──────────────────────────────────────────────────────────

/// Marks the chat read here and, when it had something unread, on WhatsApp too (up to its newest
/// received message). Returns the receipt to send.
fn mark_read(c: &mut Ctl, chat: &str) -> Option<(String, Option<String>)> {
    let key = model::normalized(chat);
    let conv = c.inbox.conversations.get(&key)?;
    let had_unread = conv.unread > 0;
    let last = conv
        .messages
        .iter()
        .rev()
        .find(|m| !m.from_me)
        .map(|m| m.id.clone());
    c.inbox.mark_read(&key);
    if c.inbox.visible_unread(&c.filters()) == 0 {
        pill(PillEvent::Read);
    }
    // Nothing new: no receipt to send.
    had_unread.then_some((key, last))
}

/// A conversation opened in the card: its latest messages from the gateway, and the read receipt
/// when Settings says so.
fn open(chat: &str) {
    let (provider, gen, receipt, me) = {
        let mut c = ctl();
        c.send_error = None;
        c.open_chat = Some(model::normalized(chat));
        let Some(p) = c.provider.clone() else { return };
        let receipt = if c.prefs.mark_read_on_open {
            mark_read(&mut c, chat)
        } else {
            None
        };
        (p, c.generation, receipt, c.me.clone())
    };
    changed();
    let chat = chat.to_string();
    spawn(async move {
        if let Some((key, last)) = receipt {
            let _ = provider.mark_read(&key, last.as_deref()).await;
        }
        let Ok(history) = provider.messages(&chat, 10, me.as_deref()).await else {
            return;
        };
        {
            let mut c = ctl();
            if c.generation != gen {
                return;
            }
            let filters = c.filters();
            for message in history {
                c.inbox.add(message, &filters, None, true);
            }
        }
        changed();
    });
}

fn close(chat: &str) {
    let mut c = ctl();
    if c.open_chat.as_deref() == Some(model::normalized(chat).as_str()) {
        c.open_chat = None;
    }
}

/// Sends a reply: only to a conversation already in the inbox, one at a time, a few a minute, and
/// only from the user's own Enter or click in the card. True once the gateway took it.
async fn send(chat: &str, text: &str) -> bool {
    let key = model::normalized(chat);
    let (provider, gen, body, me) = {
        let mut c = ctl();
        let Some(p) = c.provider.clone() else {
            return false;
        };
        if c.sending {
            return false;
        }
        match model::check_reply(text, &key, &c.inbox) {
            Some(Refusal::TooLong) => {
                c.send_error = Some(SendError::TooLong);
                drop(c);
                changed();
                return false;
            }
            Some(_) => return false,
            None => {}
        }
        if !c.rate.allow(Instant::now()) {
            c.send_error = Some(SendError::TooFast);
            drop(c);
            changed();
            return false;
        }
        c.sending = true;
        c.send_error = None;
        (p, c.generation, text.trim().to_string(), c.me.clone())
    };
    changed();
    let result = provider.send(&body, &key).await;
    let receipt = {
        let mut c = ctl();
        // Turned off or restarted meanwhile: the inbox it belonged to is gone.
        if c.generation != gen {
            return result.is_ok();
        }
        c.sending = false;
        match result {
            Ok(id) => {
                let id = id.unwrap_or_else(|| {
                    format!(
                        "coucou-{}-{}",
                        gateway::now_ms(),
                        c.inbox.conversations.len()
                    )
                });
                let mut mine = Message::new(
                    &id,
                    &key,
                    me.as_deref().unwrap_or(""),
                    &body,
                    gateway::now_ms(),
                );
                mine.from_me = true;
                mine.chat_name = c
                    .inbox
                    .conversations
                    .get(&key)
                    .map(|conv| conv.name.clone());
                let filters = c.filters();
                c.inbox.add(mine, &filters, None, false);
                // Replying reads the conversation, whatever the setting.
                let last = c
                    .inbox
                    .conversations
                    .get(&key)
                    .and_then(|conv| conv.messages.iter().rev().find(|m| !m.from_me))
                    .map(|m| m.id.clone());
                if c.inbox.visible_unread(&filters) == 0 {
                    pill(PillEvent::Read);
                }
                Some(last)
            }
            Err(err) => {
                c.send_error = Some(match err {
                    WaError::Unreachable => SendError::Unreachable,
                    WaError::Unauthorized => SendError::Unauthorized,
                    WaError::NotLoggedIn => SendError::NeedsQr,
                    WaError::Refused(detail) => SendError::Refused { detail },
                });
                None
            }
        }
    };
    changed();
    match receipt {
        Some(last) => {
            let _ = provider.mark_read(&key, last.as_deref()).await;
            true
        }
        None => false,
    }
}

fn ignore(chat: &str) {
    let key = model::normalized(chat);
    {
        let mut c = ctl();
        c.prefs.ignored.push(key.clone());
        c.prefs = c.prefs.clone().cleaned();
        prefs::save(&c.prefs);
        c.inbox.remove(&key);
        if c.open_chat.as_deref() == Some(key.as_str()) {
            c.open_chat = None;
        }
    }
    changed();
}

/// What Settings' "Add" turns into a chat id: a phone number ("+33 6 12…") or a full id ("…@g.us").
pub fn chat_from_entry(raw: &str) -> Option<String> {
    let raw = raw.trim();
    if raw.contains('@') {
        return (raw.len() > 3 && !raw.chars().any(char::is_whitespace)).then(|| raw.to_string());
    }
    let digits: String = raw.chars().filter(char::is_ascii_digit).collect();
    (!digits.is_empty()).then(|| format!("{digits}@s.whatsapp.net"))
}

// ── WhatsApp itself ───────────────────────────────────────────────────────────

/// The card's ↗ when no app on this computer opens `whatsapp:` links.
const WEB_URL: &str = "https://web.whatsapp.com";

/// A person's number, for WhatsApp's `send?phone=` links. None for a group, a chat whose number
/// WhatsApp keeps hidden (`@lid`) or no chat at all: those open WhatsApp as it is.
fn phone_of(chat: Option<&str>) -> Option<String> {
    chat.map(model::normalized)
        .and_then(|jid| jid.strip_suffix("@s.whatsapp.net").map(str::to_string))
        .filter(|n| (6..=15).contains(&n.len()) && n.bytes().all(|b| b.is_ascii_digit()))
}

/// WhatsApp Desktop's own link: at a person's chat, or the app as it is.
pub fn app_link(chat: Option<&str>) -> String {
    match phone_of(chat) {
        Some(n) => format!("whatsapp://send?phone={n}"),
        None => "whatsapp://".into(),
    }
}

/// WhatsApp Web's, in the browser: at a person's chat, or its home page.
pub fn web_link(chat: Option<&str>) -> String {
    match phone_of(chat) {
        Some(n) => format!("{WEB_URL}/send?phone={n}"),
        None => WEB_URL.into(),
    }
}

/// WhatsApp Desktop when it is installed (the Microsoft Store app registers `whatsapp:`), at the
/// chat; WhatsApp Web in the browser otherwise. True when it went to the app.
fn open_in_whatsapp(chat: Option<&str>) -> bool {
    let app = crate::platform::handles_scheme("whatsapp");
    crate::platform::open_url(&if app { app_link(chat) } else { web_link(chat) });
    app
}

// ── GOWA install ──────────────────────────────────────────────────────────────

fn set_install(step: Step) {
    ctl().install = step;
    changed();
}

fn install() {
    {
        let mut c = ctl();
        if c.install.busy() {
            return;
        }
        c.install = Step::Checking;
    }
    changed();
    spawn(async move {
        match install::run(set_install).await {
            Ok(version) => {
                {
                    let mut c = ctl();
                    c.prefs.gowa_version = Some(version.clone());
                    c.prefs.gateway = "gowa".into();
                    c.prefs.gowa_path = process::installed_binary().to_string_lossy().into_owned();
                    c.prefs.auto_start = true;
                    prefs::save(&c.prefs);
                    // Back to http://127.0.0.1:3000.
                    let _ = crate::secrets::set_internal(URL_KEY, "");
                    c.url.clear();
                    c.install = Step::Done {
                        version: version.clone(),
                    };
                }
                crate::log::line(format!(
                    "whatsapp: GOWA {version} installed ({} {})",
                    gateway::release::this_os(),
                    gateway::release::this_arch()
                ));
                // Starts it; the QR follows.
                settings_changed();
            }
            Err(reason) => {
                crate::log::line(format!("whatsapp: GOWA install failed: {reason}"));
                set_install(Step::Failed { reason });
            }
        }
    });
}

// ── Commands ──────────────────────────────────────────────────────────────────

#[tauri::command]
pub fn whatsapp_island(window: WebviewWindow) -> Result<IslandView, String> {
    crate::window_guard::only_window(&window, crate::island::WINDOW_LABEL)?;
    Ok(ctl().island_view())
}

#[tauri::command]
pub fn whatsapp_open(window: WebviewWindow, chat: String) -> Result<(), String> {
    crate::window_guard::only_window(&window, crate::island::WINDOW_LABEL)?;
    open(&chat);
    Ok(())
}

#[tauri::command]
pub fn whatsapp_close(window: WebviewWindow, chat: String) -> Result<(), String> {
    crate::window_guard::only_window(&window, crate::island::WINDOW_LABEL)?;
    close(&chat);
    Ok(())
}

#[tauri::command]
pub fn whatsapp_mark_all_read(window: WebviewWindow) -> Result<(), String> {
    crate::window_guard::only_window(&window, crate::island::WINDOW_LABEL)?;
    ctl().inbox.mark_all_read();
    pill(PillEvent::Read);
    changed();
    Ok(())
}

/// The card's ↗: WhatsApp at the conversation open in the card (`open_in_whatsapp`). True when it
/// went to WhatsApp Desktop rather than WhatsApp Web.
#[tauri::command]
pub fn whatsapp_open_app(window: WebviewWindow) -> Result<bool, String> {
    crate::window_guard::only_window(&window, crate::island::WINDOW_LABEL)?;
    let chat = ctl().open_chat.clone();
    Ok(open_in_whatsapp(chat.as_deref()))
}

/// Enter or the send button in the island's card: the only way a message leaves Coucou.
#[tauri::command]
pub async fn whatsapp_send(
    window: WebviewWindow,
    chat: String,
    text: String,
) -> Result<bool, String> {
    crate::window_guard::only_window(&window, crate::island::WINDOW_LABEL)?;
    Ok(send(&chat, &text).await)
}

#[tauri::command]
pub fn whatsapp_ignore(window: WebviewWindow, chat: String) -> Result<(), String> {
    if window.label() != crate::island::WINDOW_LABEL {
        crate::window_guard::only_window(&window, crate::HUB_LABEL)?;
    }
    let chat = chat_from_entry(&chat).ok_or("not a chat")?;
    ignore(&chat);
    Ok(())
}

#[tauri::command]
pub fn whatsapp_unignore(window: WebviewWindow, chat: String) -> Result<(), String> {
    if window.label() != crate::island::WINDOW_LABEL {
        crate::window_guard::only_window(&window, crate::HUB_LABEL)?;
    }
    {
        let mut c = ctl();
        c.prefs.ignored.retain(|x| x != &chat);
        prefs::save(&c.prefs);
    }
    changed();
    Ok(())
}

/// The silenced chats, with a name to show: for the big panel's "Silenciadas" list and its
/// "Reativar" (the same list Settings shows). Only ids and names, nothing of the messages.
#[tauri::command]
pub fn whatsapp_ignored(window: WebviewWindow) -> Result<Vec<IgnoredChat>, String> {
    if window.label() != crate::island::WINDOW_LABEL {
        crate::window_guard::only_window(&window, crate::HUB_LABEL)?;
    }
    let ids = ctl().prefs.ignored.clone();
    let known: std::collections::HashMap<String, String> = {
        let c = ctl();
        c.inbox
            .conversations
            .iter()
            .map(|(id, conv)| (id.clone(), conv.name.clone()))
            .collect()
    };
    let cached: std::collections::HashMap<String, String> = panel_cache()
        .chats
        .iter()
        .map(|(jid, name, _)| (model::normalized(jid), name.clone()))
        .collect();
    Ok(ignored_rows(&ids, &known, &cached))
}

/// Each silenced id with the best name known: the inbox, then the panel's chat list, then the number.
fn ignored_rows(
    ids: &[String],
    known: &std::collections::HashMap<String, String>,
    cached: &std::collections::HashMap<String, String>,
) -> Vec<IgnoredChat> {
    ids.iter()
        .map(|id| {
            let name = [known.get(id), cached.get(id)]
                .into_iter()
                .flatten()
                .find(|n| !model::unnamed(id, n))
                .cloned()
                .unwrap_or_else(|| model::display_number(id));
            IgnoredChat {
                id: id.clone(),
                name,
            }
        })
        .collect()
}

#[tauri::command]
pub fn whatsapp_settings(window: WebviewWindow) -> Result<SettingsView, String> {
    crate::window_guard::only_window(&window, crate::HUB_LABEL)?;
    let (mut settings, gowa_path) = {
        let c = ctl();
        let sorted = c.inbox.sorted();
        (
            c.settings_view_from_sorted(&sorted, false),
            c.prefs.gowa_path.clone(),
        )
    };
    settings.installed = is_gowa_installed(&gowa_path);
    Ok(settings)
}

/// The silence: until a moment (ms Unix), `SILENCE_FOREVER` for "until I turn it back on", 0 to
/// turn it off. From the island's card and panel, or from Settings.
#[tauri::command]
pub fn whatsapp_set_silence(window: WebviewWindow, until: i64) -> Result<(), String> {
    if window.label() != crate::island::WINDOW_LABEL {
        crate::window_guard::only_window(&window, crate::HUB_LABEL)?;
    }
    let (silenced, until) = {
        let mut c = ctl();
        c.prefs.silenced_until = until;
        c.prefs = c.prefs.clone().cleaned();
        prefs::save(&c.prefs);
        (
            gateway::now_ms() < c.prefs.silenced_until,
            c.prefs.silenced_until,
        )
    };
    if silenced {
        // What is unread goes out of sight with the pill.
        pill(PillEvent::Read);
    }
    changed();
    if !silenced {
        restore_unread_pill();
    }
    arm_silence_timer(until);
    Ok(())
}

/// The switches: on/off, mute groups, read receipts on opening.
#[tauri::command]
pub fn whatsapp_set_options(
    window: WebviewWindow,
    enabled: bool,
    mute_groups: bool,
    mark_read_on_open: bool,
) -> Result<(), String> {
    crate::window_guard::only_window(&window, crate::HUB_LABEL)?;
    let restart = {
        let mut c = ctl();
        let restart = c.prefs.enabled != enabled;
        c.prefs.enabled = enabled;
        c.prefs.mute_groups = mute_groups;
        c.prefs.mark_read_on_open = mark_read_on_open;
        prefs::save(&c.prefs);
        restart
    };
    if restart {
        settings_changed()
    } else {
        changed()
    }
    Ok(())
}

/// Advanced → Save: the gateway, its address and credential (None keeps the stored one, "" removes
/// it), the webhook's port, and GOWA started by Coucou.
#[tauri::command]
pub fn whatsapp_save_gateway(
    window: WebviewWindow,
    gateway: String,
    url: String,
    credential: Option<String>,
    port: u16,
    auto_start: bool,
    gowa_path: String,
) -> Result<(), String> {
    crate::window_guard::only_window(&window, crate::HUB_LABEL)?;
    let url = url.trim().to_string();
    if url.len() > 512 || credential.as_ref().is_some_and(|c| c.len() > 1024) {
        return Err("too long".into());
    }
    crate::secrets::set_internal(URL_KEY, &url)?;
    if let Some(credential) = &credential {
        crate::secrets::set_internal(CREDENTIAL_KEY, credential.trim())?;
    }
    {
        let mut c = ctl();
        c.url = url;
        if let Some(credential) = credential {
            c.has_credential = !credential.trim().is_empty();
        }
        let mut next = c.prefs.clone();
        next.gateway = gateway;
        if (1024..=65535).contains(&port) {
            next.port = port;
        }
        next.auto_start = auto_start;
        next.gowa_path = gowa_path;
        c.prefs = next.cleaned();
        prefs::save(&c.prefs);
    }
    settings_changed();
    Ok(())
}

#[tauri::command]
pub async fn whatsapp_test(window: WebviewWindow) -> Result<TestResult, String> {
    crate::window_guard::only_window(&window, crate::HUB_LABEL)?;
    Ok(test_connection().await)
}

/// "Install WhatsApp" / "Update": the one network call to GitHub, on this click only.
#[tauri::command]
pub fn whatsapp_install(window: WebviewWindow) -> Result<(), String> {
    crate::window_guard::only_window(&window, crate::HUB_LABEL)?;
    install();
    Ok(())
}

// ── O painel grande: todas as conversas e a conversa aberta ───────────────────
//
// A lista vem do gateway (até 100 conversas, sem filtro de idade) e a conversa aberta é lida de
// novo a cada pedido do painel; nada roda sozinho aqui: quem pede é a página, com o painel aberto.
// Texto de mensagem só passa pela memória (nada em log nem em arquivo).

/// Quantas conversas a lista do painel mostra.
pub const PANEL_CHATS: usize = 100;
/// Quantas mensagens da conversa aberta o painel lê e mostra.
pub const PANEL_MESSAGES: usize = 50;
/// Quantas conversas sem prévia ganham a última mensagem por pedido da lista (uma chamada cada).
const PREVIEWS_PER_CALL: usize = 20;

/// Uma linha da lista de conversas do painel.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatRow {
    pub id: String,
    pub name: String,
    pub is_group: bool,
    /// Milissegundos desde 1970 da última atividade.
    pub last_activity: i64,
    pub unread: u32,
    /// A última mensagem conhecida (para a prévia); `None` quando ainda não foi lida.
    pub last: Option<Message>,
}

/// A conversa aberta no painel: as últimas mensagens, as mais antigas primeiro.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConversationView {
    pub id: String,
    pub name: String,
    pub is_group: bool,
    pub messages: Vec<Message>,
}

type Previews = std::collections::HashMap<String, Message>;

/// Limite de prévias mantidas em memória para evitar crescimento sem fim em sessões longas.
const MAX_PANEL_PREVIEWS: usize = 200;

/// O que a lista do gateway e as últimas mensagens lidas ficam guardando, só em memória.
#[derive(Default)]
struct PanelCache {
    chats: Vec<(String, String, i64)>,
    previews: Previews,
}

impl PanelCache {
    fn insert_preview(&mut self, key: String, message: Message) {
        self.insert_preview_capped(key, message, MAX_PANEL_PREVIEWS);
    }

    fn insert_preview_capped(&mut self, key: String, message: Message, max: usize) {
        if max == 0 {
            self.previews.clear();
            return;
        }
        self.previews.insert(key, message);
        if self.previews.len() > max {
            let excess = self.previews.len() - max;
            let mut order: Vec<(i64, String)> = self
                .previews
                .iter()
                .map(|(k, m)| (m.date, k.clone()))
                .collect();
            order.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
            for (_, evict_key) in order.into_iter().take(excess) {
                self.previews.remove(&evict_key);
            }
        }
    }
}

static PANEL_CACHE: LazyLock<Mutex<PanelCache>> =
    LazyLock::new(|| Mutex::new(PanelCache::default()));

fn panel_cache() -> MutexGuard<'static, PanelCache> {
    PANEL_CACHE.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Junta a lista do gateway com o que a caixa já sabe (não lidas, última mensagem, nomes): a mais
/// recente primeiro, sem as ignoradas nem o que não é conversa (Status, canais), no máximo `limit`.
pub fn merge_rows(
    list: &[(String, String, i64)],
    inbox: &Inbox,
    previews: &Previews,
    filters: &Filters,
    limit: usize,
) -> Vec<ChatRow> {
    let mut rows: std::collections::HashMap<String, ChatRow> = std::collections::HashMap::new();
    for (jid, name, last_ms) in list {
        let id = model::normalized(jid);
        if !model::is_conversation(&id) || filters.ignored.contains(&id) {
            continue;
        }
        let row = rows.entry(id.clone()).or_insert_with(|| ChatRow {
            is_group: model::is_group(&id),
            name: if model::unnamed(&id, name) {
                model::display_number(&id)
            } else {
                name.clone()
            },
            id,
            last_activity: 0,
            unread: 0,
            last: None,
        });
        row.last_activity = row.last_activity.max(*last_ms);
    }
    for conv in inbox.conversations.values() {
        if !model::is_conversation(&conv.id) || filters.ignored.contains(&conv.id) {
            continue;
        }
        let row = rows.entry(conv.id.clone()).or_insert_with(|| ChatRow {
            id: conv.id.clone(),
            name: conv.name.clone(),
            is_group: conv.is_group,
            last_activity: 0,
            unread: 0,
            last: None,
        });
        if model::unnamed(&conv.id, &row.name) && !model::unnamed(&conv.id, &conv.name) {
            row.name = conv.name.clone();
        }
        row.unread = conv.unread;
        row.last_activity = row.last_activity.max(conv.last_activity);
        row.last = conv.messages.last().cloned();
    }
    for row in rows.values_mut() {
        if let Some(p) = previews.get(&row.id) {
            if row.last.as_ref().is_none_or(|l| l.date < p.date) {
                row.last = Some(p.clone());
            }
            row.last_activity = row.last_activity.max(p.date);
        }
    }
    let mut out: Vec<ChatRow> = rows.into_values().collect();
    out.sort_by(|a, b| {
        b.last_activity
            .cmp(&a.last_activity)
            .then_with(|| a.id.cmp(&b.id))
    });
    out.truncate(limit);
    out
}

/// A lista das conversas para o painel: lida do gateway agora e juntada com a caixa. Se o gateway
/// não responde, vale a última lista lida e o que a caixa já tem.
pub async fn panel_chats() -> Result<Vec<ChatRow>, String> {
    let (provider, gen, me) = {
        let c = ctl();
        if !c.should_run() {
            return Err("O WhatsApp está desligado.".into());
        }
        (c.provider.clone(), c.generation, c.me.clone())
    };
    let Some(provider) = provider else {
        return Err("O WhatsApp não está ligado.".into());
    };
    let listed = provider.chat_list(PANEL_CHATS).await;
    // As últimas mensagens das conversas que ainda não têm prévia (só as do topo, poucas por vez).
    let wanted: Vec<String> = {
        let c = ctl();
        if c.generation != gen {
            return Err("O WhatsApp foi reiniciado. Tente de novo.".into());
        }
        let mut cache = panel_cache();
        if let Ok(list) = &listed {
            cache.chats = list.clone();
            merge_rows(
                &cache.chats,
                &c.inbox,
                &cache.previews,
                &c.filters(),
                PANEL_CHATS,
            )
            .into_iter()
            .filter(|r| {
                r.last
                    .as_ref()
                    .is_none_or(|l| l.date + 1000 < r.last_activity)
            })
            .take(PREVIEWS_PER_CALL)
            .map(|r| r.id)
            .collect()
        } else {
            vec![]
        }
    };
    let fetched_previews = provider::fetch_bounded(
        wanted,
        provider::BATCH_CONCURRENCY,
        |chat| {
            let provider = provider.clone();
            let me = me.clone();
            async move {
                let mut latest = provider.messages(&chat, 1, me.as_deref()).await?;
                Ok::<(String, Option<Message>), WaError>((chat, latest.pop()))
            }
        },
        |_| false,
    )
    .await
    .unwrap_or_default();
    let c = ctl();
    if c.generation != gen {
        return Err("O WhatsApp foi reiniciado. Tente de novo.".into());
    }
    let mut cache = panel_cache();
    for preview in fetched_previews {
        if let Ok((chat, Some(m))) = preview {
            cache.insert_preview(model::normalized(&chat), m);
        }
    }
    let rows = merge_rows(
        &cache.chats,
        &c.inbox,
        &cache.previews,
        &c.filters(),
        PANEL_CHATS,
    );
    if listed.is_err() && rows.is_empty() {
        return Err("Não consegui ler as conversas agora.".into());
    }
    Ok(rows)
}

/// Lê de novo as últimas mensagens da conversa (o que chegou e o que o dono mandou do celular) e as
/// guarda na caixa como histórico: não conta como não lida nem faz o personagem reagir.
pub async fn panel_conversation(chat: &str) -> Result<ConversationView, String> {
    let key = model::normalized(chat);
    let (provider, gen, me, name) = {
        let c = ctl();
        let Some(p) = c.provider.clone() else {
            return Err("O WhatsApp não está ligado.".into());
        };
        let listed = panel_cache()
            .chats
            .iter()
            .find(|(jid, _, _)| model::normalized(jid) == key)
            .map(|(_, n, _)| n.clone());
        (p, c.generation, c.me.clone(), listed)
    };
    let fetched = provider.messages(&key, PANEL_MESSAGES, me.as_deref()).await;
    let mut c = ctl();
    if c.generation != gen {
        return Err("O WhatsApp foi reiniciado. Tente de novo.".into());
    }
    let filters = c.filters();
    if let Ok(history) = fetched.as_ref() {
        for message in history.iter().cloned() {
            c.inbox.add(message, &filters, name.as_deref(), true);
        }
        if let Some(n) = name.as_deref().filter(|n| !model::unnamed(&key, n)) {
            c.inbox.rename(&key, n);
        }
    }
    // Os áudios recebidos da conversa aberta também viram texto (um por vez).
    let audios: Vec<Message> = c
        .inbox
        .conversations
        .get(&key)
        .map(|conv| conv.messages.clone())
        .unwrap_or_default();
    for message in audios {
        queue_voice(&mut c, &filters, &key, message);
    }
    let view = match c.inbox.conversations.get(&key) {
        Some(conv) => Ok(ConversationView {
            id: conv.id.clone(),
            name: conv.name.clone(),
            is_group: conv.is_group,
            messages: conv.messages.clone(),
        }),
        None if fetched.is_err() => Err("Não consegui ler esta conversa agora.".into()),
        None => Err("Conversa não encontrada.".into()),
    };
    drop(c);
    kick_voice();
    view
}

/// As fotos de perfil já pedidas (`None`: sem foto confirmada, não se pede de novo). Só em memória.
type Avatars = std::collections::HashMap<String, Option<Arc<Vec<u8>>>>;

static AVATARS: LazyLock<Mutex<Avatars>> = LazyLock::new(Mutex::default);
/// No máximo 2 fotos sendo buscadas ao mesmo tempo.
static AVATAR_SLOTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
const MAX_AVATARS: usize = 300;

fn avatars() -> MutexGuard<'static, Avatars> {
    AVATARS.lock().unwrap_or_else(PoisonError::into_inner)
}

/// A foto de perfil de uma conversa que o painel já lista (nunca um número qualquer da página).
pub async fn panel_avatar(chat: &str) -> Option<Arc<Vec<u8>>> {
    let key = model::normalized(chat);
    if let Some(known) = avatars().get(&key).cloned() {
        return known;
    }
    let _slot = AVATAR_SLOTS.acquire().await.ok()?;
    if let Some(known) = avatars().get(&key).cloned() {
        return known;
    }
    let provider = {
        let c = ctl();
        let listed = c.inbox.conversations.contains_key(&key)
            || panel_cache()
                .chats
                .iter()
                .any(|(jid, _, _)| model::normalized(jid) == key);
        // Desconectado não conta como falha: pede de novo quando voltar.
        if !listed || c.link != LinkState::Connected {
            return None;
        }
        c.provider.clone()?
    };
    let photo = match provider.avatar(&key).await {
        AvatarFetch::Found(bytes) => Some(Arc::new(bytes)),
        AvatarFetch::Missing => None,
        AvatarFetch::Transient => return None,
    };
    let mut cache = avatars();
    if cache.len() >= MAX_AVATARS {
        cache.clear();
    }
    cache.insert(key, photo.clone());
    photo
}

/// As últimas `last` mensagens da conversa na caixa, as mais antigas primeiro.
pub fn panel_thread(chat: &str, last: usize) -> Vec<Message> {
    let c = ctl();
    let Some(conv) = c.inbox.conversations.get(&model::normalized(chat)) else {
        return vec![];
    };
    let skip = conv.messages.len().saturating_sub(last);
    conv.messages[skip..].to_vec()
}

/// O tipo de mídia da página ("image", "sticker", "audio", "voice", "video", "document").
pub fn panel_media_kind(media: &model::Media) -> Option<&'static str> {
    match media {
        model::Media::Image => Some("image"),
        model::Media::Sticker => Some("sticker"),
        model::Media::Voice { .. } => Some("voice"),
        model::Media::Audio { .. } => Some("audio"),
        model::Media::Video => Some("video"),
        model::Media::Document { .. } => Some("document"),
        _ => None,
    }
}

/// O nome que o remetente deu ao documento de uma mensagem da caixa.
pub fn panel_document_name(chat: &str, message_id: &str) -> Option<String> {
    let c = ctl();
    let conv = c.inbox.conversations.get(&model::normalized(chat))?;
    match &conv.messages.iter().find(|m| m.id == message_id)?.media {
        model::Media::Document { name } => name.clone(),
        _ => None,
    }
}

/// Quem lê a mídia de uma mensagem da caixa: o gateway ligado. O chat e o tipo da mídia vêm da
/// caixa, nunca da página.
pub fn panel_media_target(
    chat: &str,
    message_id: &str,
) -> Option<(Arc<Provider>, String, &'static str)> {
    let key = model::normalized(chat);
    let c = ctl();
    let provider = c.provider.clone()?;
    let message = c
        .inbox
        .conversations
        .get(&key)?
        .messages
        .iter()
        .find(|m| m.id == message_id)?;
    Some((provider, key, panel_media_kind(&message.media)?))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn msg(id: &str, chat: &str, text: &str) -> Message {
        Message::new(id, chat, chat, text, gateway::now_ms())
    }

    fn live_msg(id: &str, chat: &str, text: &str, date: i64, from_me: bool) -> Message {
        let mut m = Message::new(id, chat, chat, text, date);
        m.from_me = from_me;
        m
    }

    #[test]
    fn the_panel_list_has_every_chat_newest_first_with_the_inbox_unread_and_previews() {
        const A: &str = "5500000000001@s.whatsapp.net";
        const B: &str = "5500000000003@s.whatsapp.net";
        const G: &str = "120363000000000001@g.us";
        let list = vec![
            (A.to_string(), "Ana Sintetica".to_string(), 3_000),
            (B.to_string(), "".to_string(), 1_000),
            (G.to_string(), "Grupo Teste".to_string(), 2_000),
            ("status@broadcast".to_string(), "Status".to_string(), 9_000),
            ("1203@newsletter".to_string(), "Canal".to_string(), 9_500),
            (
                "5500000000009@s.whatsapp.net".to_string(),
                "Ignorada".to_string(),
                8_000,
            ),
        ];
        let mut inbox = Inbox::default();
        let mut filters = Filters::default();
        filters
            .ignored
            .insert("5500000000009@s.whatsapp.net".to_string());
        inbox.add(
            live_msg("a1", A, "oi, tudo bem?", 3_000, false),
            &filters,
            None,
            false,
        );
        let mut previews = std::collections::HashMap::new();
        previews.insert(
            G.to_string(),
            live_msg("g1", G, "reuniao amanha", 2_000, false),
        );
        let rows = merge_rows(&list, &inbox, &previews, &filters, 100);
        assert_eq!(
            rows.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(),
            [A, G, B],
            "ordem pela última atividade; Status, canal e ignorada fora"
        );
        assert_eq!(
            (rows[0].name.as_str(), rows[0].unread),
            ("Ana Sintetica", 1)
        );
        assert_eq!(rows[0].last.as_ref().unwrap().text, "oi, tudo bem?");
        assert!(rows[1].is_group && rows[1].last.as_ref().unwrap().text == "reuniao amanha");
        assert_eq!(rows[2].name, "+5500000000003", "sem nome, o número");
        assert!(rows[2].last.is_none() && rows[2].unread == 0);
        // Sem teto de idade: todas as que o gateway lista entram, até o limite pedido.
        assert_eq!(merge_rows(&list, &inbox, &previews, &filters, 2).len(), 2);
        // Uma conversa só da caixa (chegou pelo webhook e o gateway ainda não listou) também aparece.
        let only_inbox = merge_rows(&[], &inbox, &previews, &filters, 100);
        assert_eq!(only_inbox.len(), 1);
        // O formato que a página recebe.
        let json = serde_json::to_value(&rows[0]).unwrap();
        assert_eq!(
            (json["lastActivity"].as_i64(), json["isGroup"].as_bool()),
            (Some(3_000), Some(false))
        );
        assert_eq!(json["last"]["fromMe"], false);
    }

    #[test]
    fn the_inbox_keeps_50_messages_for_the_open_conversation_and_what_the_phone_sent_arrives_as_mine(
    ) {
        const A: &str = "5500000000001@s.whatsapp.net";
        let mut inbox = Inbox::default();
        let filters = Filters::default();
        for n in 1..=60 {
            inbox.add(
                live_msg(&format!("m{n}"), A, &format!("t{n}"), n, n % 7 == 0),
                &filters,
                None,
                true,
            );
        }
        let conv = inbox.conversations.get(A).unwrap();
        assert_eq!(conv.messages.len(), 50);
        assert_eq!(conv.messages[0].id, "m11");
        assert!(
            conv.messages.iter().any(|m| m.from_me),
            "o que o dono respondeu pelo celular entra"
        );
        assert_eq!(conv.unread, 0, "histórico nunca conta como não lido");
    }

    fn fresh_ctl() -> Ctl {
        Ctl {
            prefs: Prefs::default(),
            url: String::new(),
            has_credential: false,
            pill_active: true,
            provider: None,
            generation: 0,
            link: LinkState::Off,
            webhook: WebhookState::Off,
            secret: String::new(),
            qr: None,
            qr_expiry: None,
            me: None,
            inbox: Inbox::default(),
            listener: None,
            tick: 0,
            refreshing: false,
            polling: false,
            backfilled: false,
            last_webhook: None,
            last_poll_ms: 0,
            naming: HashSet::new(),
            open_chat: None,
            rate: RateLimit::default(),
            failures: 0,
            down: false,
            sending: false,
            send_error: None,
            install: Step::Idle,
            voice: voz::Queue::default(),
            voice_worker: None,
        }
    }

    #[test]
    fn what_arrives_is_announced_by_name_only_and_never_in_the_open_chat() {
        let mut c = fresh_ctl();
        let mut m = msg("1", "33612345678@s.whatsapp.net", "secret text");
        m.sender_name = "Marie".into();
        let (fresh, groups) = ingest(&mut c, vec![m]);
        assert_eq!(fresh.as_deref(), Some("Marie"));
        assert!(groups.is_empty());
        // Open on screen: seen, not unread, not announced.
        c.open_chat = Some("33612345678@s.whatsapp.net".into());
        let (fresh, _) = ingest(&mut c, vec![msg("2", "33612345678@c.us", "again")]);
        assert_eq!(fresh, None);
        assert_eq!(
            c.inbox.conversations["33612345678@s.whatsapp.net"].unread, 0,
            "read on screen"
        );
        assert_eq!(
            c.inbox.conversations["33612345678@s.whatsapp.net"]
                .messages
                .len(),
            2
        );
        c.open_chat = None;
        let (fresh, _) = ingest(
            &mut c,
            vec![msg("2b", "33612345678@s.whatsapp.net", "and again")],
        );
        assert_eq!(
            fresh.as_deref(),
            Some("Marie"),
            "the person still names the chat"
        );
        // A muted group without a mention stays quiet, but is asked its name once.
        let (fresh, groups) = ingest(&mut c, vec![msg("3", "120363@g.us", "hi all")]);
        assert_eq!(fresh, None);
        assert_eq!(groups, ["120363@g.us"]);
        let (_, groups) = ingest(&mut c, vec![msg("4", "120363@g.us", "hi again")]);
        assert!(groups.is_empty(), "asked once");
        // The island only sees the visible conversations.
        let view = c.island_view();
        assert_eq!(view.conversations.len(), 1);
        assert_eq!(view.unread, 1);
        // Ignored: never shown again.
        c.prefs.ignored = vec!["33612345678@s.whatsapp.net".into()];
        let (fresh, _) = ingest(&mut c, vec![msg("5", "33612345678@s.whatsapp.net", "x")]);
        assert_eq!(fresh, None);
        assert!(c.island_view().conversations.is_empty());
    }

    #[test]
    fn received_voice_notes_are_queued_once_and_the_transcript_stays_on_the_message() {
        let mut c = fresh_ctl();
        let voice = |id: &str, chat: &str, from_me: bool| {
            let mut m = msg(id, chat, "");
            m.media = model::Media::Voice { seconds: None };
            m.from_me = from_me;
            m
        };
        let person = "5500000000001@s.whatsapp.net";
        let batch = vec![
            voice("v1", person, false),
            voice("v2", person, true),
            voice("v3", "120363000000000001@g.us", false),
        ];
        ingest(&mut c, batch);
        assert_eq!(c.voice.len(), 1, "nem o do dono nem o de grupo silenciado");
        let filters = c.filters();
        queue_voice(&mut c, &filters, person, voice("v1", person, false));
        assert_eq!(c.voice.len(), 1, "não entra duas vezes");
        assert!(set_transcript(&mut c.inbox, person, "v1", " oi "));
        assert_eq!(c.inbox.conversations[person].messages[0].text, "[áudio] oi");
        assert!(!set_transcript(&mut c.inbox, person, "v1", "outro"));
    }

    #[test]
    fn ignored_rows_take_the_best_known_name() {
        let mut known = std::collections::HashMap::new();
        let mut cached = std::collections::HashMap::new();
        known.insert(
            "5500000000001@s.whatsapp.net".to_string(),
            "Pessoa A".to_string(),
        );
        cached.insert("120363000000000001@g.us".to_string(), "Grupo B".to_string());
        let ids = vec![
            "5500000000001@s.whatsapp.net".to_string(),
            "120363000000000001@g.us".to_string(),
            "5500000000002@s.whatsapp.net".to_string(),
        ];
        let rows = ignored_rows(&ids, &known, &cached);
        assert_eq!(rows[0].name, "Pessoa A");
        assert_eq!(rows[1].name, "Grupo B");
        assert_eq!(
            rows[2].name,
            model::display_number("5500000000002@s.whatsapp.net")
        );
    }

    #[test]
    fn settings_recent_chats_leave_out_the_ignored_and_the_silence_hides_the_island_only() {
        let mut c = fresh_ctl();
        let mut batch: Vec<Message> = (0..55)
            .map(|n| {
                msg(
                    &format!("r{n}"),
                    &format!("5500000{n:05}@s.whatsapp.net"),
                    &format!("t{n}"),
                )
            })
            .collect();
        batch.push(msg("x", "5500000000003@s.whatsapp.net", "hi"));
        ingest(&mut c, batch);
        c.prefs.ignored = vec!["5500000000003@s.whatsapp.net".into()];
        let recent = c.settings_view().recent;
        assert_eq!(recent.len(), RECENT_CHATS, "at most fifty");
        assert!(
            recent
                .iter()
                .all(|chat| chat.id != "5500000000003@s.whatsapp.net"),
            "ignored chats are not offered"
        );

        c.prefs.ignored.clear();
        c.prefs.silenced_until = prefs::SILENCE_FOREVER;
        assert!(
            c.island_view().conversations.is_empty(),
            "silenced: the island shows nothing"
        );
        // O silêncio cala a ilha, não o "Precisa de você": a não lida continua contada.
        let pending = c.island_view().pending;
        assert!(!pending.is_empty() && pending.iter().all(|p| p.unread > 0));
        assert_eq!(c.island_view().silenced_until, prefs::SILENCE_FOREVER);
        assert_eq!(
            c.settings_view().recent.len(),
            RECENT_CHATS,
            "Settings still lists them"
        );
    }

    #[test]
    fn island_keeps_unread_available_to_clear_after_disconnect() {
        let mut c = fresh_ctl();
        c.prefs.enabled = true;
        c.provider = Some(Arc::new(
            Provider::new(Kind::Gowa, "http://127.0.0.1:47823".parse().unwrap(), None).unwrap(),
        ));
        c.link = LinkState::NeedsQr;
        ingest(
            &mut c,
            vec![
                msg("1", "5500000000001@s.whatsapp.net", "hello"),
                msg("2", "120363@g.us", "muted"),
            ],
        );
        let view = c.island_view();
        assert!(view.on);
        assert_eq!(view.link, LinkState::NeedsQr);
        assert_eq!(view.unread, 1);

        c.inbox.mark_all_read();
        c.prefs.mute_groups = false;
        let view = c.island_view();
        assert_eq!(view.unread, 0);
        assert_eq!(view.conversations.len(), 2);
        assert!(view
            .conversations
            .iter()
            .all(|chat| chat.messages.len() == 1));

        c.pill_active = false;
        assert!(!c.island_view().on);
    }

    #[test]
    fn errors_light_the_pill_on_the_second_failure_only() {
        let mut c = fresh_ctl();
        apply(&mut c, WaError::NotLoggedIn);
        assert_eq!(
            (c.link.clone(), c.failures, c.down),
            (LinkState::NeedsQr, 0, false)
        );
        apply(&mut c, WaError::Unauthorized);
        assert_eq!((c.failures, c.down), (1, false));
        apply(&mut c, WaError::Refused("NOPE".into()));
        assert_eq!(
            (c.link.clone(), c.failures, c.down),
            (
                LinkState::Failed {
                    detail: "NOPE".into()
                },
                2,
                true
            )
        );
    }

    #[test]
    fn mark_read_sends_a_receipt_only_for_something_unread() {
        let mut c = fresh_ctl();
        ingest(
            &mut c,
            vec![
                msg("a", "336@s.whatsapp.net", "1"),
                msg("b", "336@s.whatsapp.net", "2"),
            ],
        );
        assert_eq!(
            mark_read(&mut c, "336@s.whatsapp.net"),
            Some(("336@s.whatsapp.net".into(), Some("b".into())))
        );
        assert_eq!(c.inbox.conversations["336@s.whatsapp.net"].unread, 0);
        assert_eq!(
            mark_read(&mut c, "336@s.whatsapp.net"),
            None,
            "nothing new: no receipt"
        );
        assert_eq!(mark_read(&mut c, "999@s.whatsapp.net"), None);
    }

    #[test]
    fn the_gateways_secrets_never_reach_a_webview() {
        for key in [URL_KEY, CREDENTIAL_KEY, SECRET_KEY] {
            assert!(crate::secrets::is_internal(key), "{key}");
            assert!(!crate::secrets::KNOWN_KEYS.contains(&key), "{key}");
            assert!(
                crate::secrets::set(key, "x").is_err(),
                "{key}: secret_set must refuse it"
            );
            assert!(!crate::secrets::present(key), "{key}");
        }
        assert_eq!(
            crate::secrets::INTERNAL_KEYS
                .iter()
                .filter(|k| k.starts_with("whatsapp-"))
                .count(),
            3
        );
    }

    #[test]
    fn ignore_entries() {
        assert_eq!(
            chat_from_entry("+33 6 12 34 56 78").as_deref(),
            Some("33612345678@s.whatsapp.net")
        );
        assert_eq!(
            chat_from_entry(" 120363@g.us ").as_deref(),
            Some("120363@g.us")
        );
        assert_eq!(chat_from_entry("abc"), None);
        assert_eq!(chat_from_entry("a b@g.us"), None);
        assert_eq!(chat_from_entry(""), None);
    }

    #[test]
    fn the_arrow_opens_a_persons_chat_in_whatsapp_and_anything_else_as_it_is() {
        assert_eq!(
            app_link(Some("447700900123@s.whatsapp.net")),
            "whatsapp://send?phone=447700900123"
        );
        assert_eq!(
            app_link(Some("447700900123:3@s.whatsapp.net")),
            "whatsapp://send?phone=447700900123"
        );
        assert_eq!(
            app_link(Some("447700900123@c.us")),
            "whatsapp://send?phone=447700900123"
        );
        assert_eq!(
            app_link(Some("120363012345678901@g.us")),
            "whatsapp://",
            "a group has no number"
        );
        assert_eq!(
            app_link(Some("123456789012345@lid")),
            "whatsapp://",
            "a hidden number stays hidden"
        );
        assert_eq!(app_link(Some("12@s.whatsapp.net")), "whatsapp://");
        assert_eq!(app_link(None), "whatsapp://");
        // Without the app, WhatsApp Web at the same chat.
        assert_eq!(
            web_link(Some("447700900123@s.whatsapp.net")),
            "https://web.whatsapp.com/send?phone=447700900123"
        );
        assert_eq!(
            web_link(Some("120363012345678901@g.us")),
            "https://web.whatsapp.com"
        );
        assert_eq!(web_link(None), "https://web.whatsapp.com");
    }

    #[test]
    fn views_say_codes_never_sentences() {
        let c = fresh_ctl();
        let json = serde_json::to_value(c.island_view()).unwrap();
        assert_eq!(json["link"]["state"], "off");
        let json = serde_json::to_value(c.settings_view()).unwrap();
        assert_eq!(json["webhook"]["state"], "off");
        assert_eq!(json["install"]["step"], "idle");
        assert_eq!(json["defaultUrl"], "http://127.0.0.1:3000");
        assert_eq!(
            serde_json::to_value(SendError::Refused { detail: "x".into() }).unwrap()["code"],
            "refused"
        );
        assert_eq!(
            serde_json::to_value(WebhookState::PortBusy { port: 1 }).unwrap()["state"],
            "portBusy"
        );
        assert_eq!(
            serde_json::to_value(LinkState::NeedsQr).unwrap()["state"],
            "needsQr"
        );
        assert_eq!(
            serde_json::to_value(TestResult::Connected { who: "+1".into() }).unwrap()["result"],
            "connected"
        );
    }

    static PANEL_TEST_LOCK: LazyLock<Mutex<()>> = LazyLock::new(|| Mutex::new(()));

    fn block_on<T>(f: impl std::future::Future<Output = T>) -> T {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(f)
    }

    fn reset_panel_state(provider: Option<Arc<Provider>>) -> u64 {
        let mut c = ctl();
        *c = fresh_ctl();
        c.prefs.enabled = provider.is_some();
        c.pill_active = true;
        c.provider = provider;
        c.generation = 1;
        *panel_cache() = PanelCache::default();
        avatars().clear();
        c.generation
    }

    #[test]
    fn panel_chats_fetches_20_previews_concurrently_skips_errors_and_preserves_order() {
        use super::provider::test_support::{concurrent_fake_bridge, MockReply};
        let _guard = PANEL_TEST_LOCK
            .lock()
            .unwrap_or_else(PoisonError::into_inner);

        let chat_count = PREVIEWS_PER_CALL;
        let base_ts = 1_700_000_500i64;
        let chats_json: Vec<String> = (0..chat_count)
            .map(|i| format!(r#"{{"jid":"55000000000{i:02}@s.whatsapp.net","name":"Contato {i:02}","last_message_time":{}}}"#, base_ts + 100 - i as i64))
            .collect();
        let chats_body = format!(
            r#"{{"chats":[{}],"count":{chat_count}}}"#,
            chats_json.join(",")
        );

        let (base, stats) = concurrent_fake_bridge(move |_method, target| {
            if target.starts_with("/api/chats") {
                return MockReply::Json {
                    status: "200 OK",
                    body: chats_body.clone(),
                    delay: Duration::ZERO,
                };
            }
            if target.starts_with("/api/messages") {
                let jid = target
                    .split("chat_jid=")
                    .nth(1)
                    .and_then(|s| s.split('&').next())
                    .unwrap_or("")
                    .replace("%40", "@");
                let idx: usize = jid.get(11..13).and_then(|s| s.parse().ok()).unwrap_or(0);
                // Earlier chats are slower than later chats to verify deterministic row order.
                let delay = Duration::from_millis(20 + ((chat_count - 1 - idx) * 2) as u64);
                if idx == 5 {
                    return MockReply::Json {
                        status: "500 Internal Server Error",
                        body: r#"{"error":"failed preview"}"#.into(),
                        delay,
                    };
                }
                let ts = base_ts + 100 - idx as i64;
                let body = format!(
                    r#"{{"messages":[{{"id":"P{idx:02}","chat_jid":"{jid}","sender_jid":"{jid}","timestamp":{ts},"type":"text","content_text":"previa {idx:02}","is_from_me":false}}],"count":1}}"#
                );
                return MockReply::Json {
                    status: "200 OK",
                    body,
                    delay,
                };
            }
            MockReply::Json {
                status: "404 Not Found",
                body: r#"{"error":"not found"}"#.into(),
                delay: Duration::ZERO,
            }
        });

        let provider = Arc::new(Provider::new(Kind::Orbit, base, None).unwrap());
        reset_panel_state(Some(provider));

        let started = std::time::Instant::now();
        let rows = block_on(panel_chats()).unwrap();
        let elapsed = started.elapsed();

        let peak = stats.max_in_flight();
        assert!(
            peak > 1 && peak <= provider::BATCH_CONCURRENCY,
            "expected 1 < peak <= {}, got {peak}",
            provider::BATCH_CONCURRENCY
        );
        assert_eq!(stats.message_requests(), chat_count);
        // Sequential sum of delays is 20*(20+58)/2 = 780ms; bounded concurrent should finish well under 450ms.
        assert!(
            elapsed < Duration::from_millis(450),
            "expected concurrent speedup, elapsed={elapsed:?}"
        );
        assert_eq!(rows.len(), chat_count);
        for (idx, row) in rows.iter().enumerate() {
            assert_eq!(row.id, format!("55000000000{idx:02}@s.whatsapp.net"));
            if idx == 5 {
                assert!(row.last.is_none(), "failed preview must be skipped");
            } else {
                assert_eq!(
                    row.last.as_ref().map(|m| m.id.as_str()),
                    Some(format!("P{idx:02}").as_str())
                );
            }
        }
        reset_panel_state(None);
    }

    #[test]
    fn panel_chats_does_not_write_stale_previews_when_generation_changes_mid_batch() {
        use super::provider::test_support::{concurrent_fake_bridge, MockReply};
        let _guard = PANEL_TEST_LOCK
            .lock()
            .unwrap_or_else(PoisonError::into_inner);

        let chat_count = 8usize;
        let base_ts = 1_700_000_500i64;
        let chats_json: Vec<String> = (0..chat_count)
            .map(|i| format!(r#"{{"jid":"55000000000{i:02}@s.whatsapp.net","name":"Contato {i:02}","last_message_time":{}}}"#, base_ts + 100 - i as i64))
            .collect();
        let chats_body = format!(
            r#"{{"chats":[{}],"count":{chat_count}}}"#,
            chats_json.join(",")
        );

        let restarted = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let restarted_srv = restarted.clone();
        let (base, _stats) = concurrent_fake_bridge(move |_method, target| {
            if target.starts_with("/api/chats") {
                return MockReply::Json {
                    status: "200 OK",
                    body: chats_body.clone(),
                    delay: Duration::ZERO,
                };
            }
            if target.starts_with("/api/messages") {
                // Simulate a WhatsApp stop/restart while preview requests are in flight.
                if !restarted_srv.swap(true, std::sync::atomic::Ordering::SeqCst) {
                    let mut c = ctl();
                    c.generation = c.generation.wrapping_add(1);
                    *panel_cache() = PanelCache::default();
                }
                let jid = target
                    .split("chat_jid=")
                    .nth(1)
                    .and_then(|s| s.split('&').next())
                    .unwrap_or("")
                    .replace("%40", "@");
                let body = format!(
                    r#"{{"messages":[{{"id":"STALE","chat_jid":"{jid}","sender_jid":"{jid}","timestamp":{base_ts},"type":"text","content_text":"stale","is_from_me":false}}],"count":1}}"#
                );
                return MockReply::Json {
                    status: "200 OK",
                    body,
                    delay: Duration::from_millis(20),
                };
            }
            MockReply::Json {
                status: "404 Not Found",
                body: r#"{"error":"not found"}"#.into(),
                delay: Duration::ZERO,
            }
        });

        let provider = Arc::new(Provider::new(Kind::Orbit, base, None).unwrap());
        reset_panel_state(Some(provider));

        let err = block_on(panel_chats()).unwrap_err();
        assert_eq!(err, "O WhatsApp foi reiniciado. Tente de novo.");
        assert!(restarted.load(std::sync::atomic::Ordering::SeqCst));
        let cache = panel_cache();
        assert!(
            cache.previews.is_empty(),
            "stale previews must never populate reset cache"
        );
        assert!(cache.chats.is_empty(), "reset cache chats must stay empty");
        drop(cache);
        reset_panel_state(None);
    }

    #[test]
    fn benchmark_all_three_workflows_against_fixed_latency_mock_bridge() {
        use super::provider::test_support::{concurrent_fake_bridge, MockReply};
        let _guard = PANEL_TEST_LOCK
            .lock()
            .unwrap_or_else(PoisonError::into_inner);

        let per_req = Duration::from_millis(20);
        let base_ts = 1_700_000_500i64;
        let make_bridge = |count: usize| {
            let chats_json: Vec<String> = (0..count)
                .map(|i| format!(r#"{{"jid":"5500000000{i:03}@s.whatsapp.net","name":"Contato {i:03}","last_message_time":{}}}"#, base_ts + 100 - i as i64))
                .collect();
            let chats_body = format!(r#"{{"chats":[{}],"count":{count}}}"#, chats_json.join(","));
            concurrent_fake_bridge(move |_method, target| {
                if target.starts_with("/api/chats") {
                    return MockReply::Json {
                        status: "200 OK",
                        body: chats_body.clone(),
                        delay: Duration::ZERO,
                    };
                }
                if target.starts_with("/api/messages") {
                    let jid = target
                        .split("chat_jid=")
                        .nth(1)
                        .and_then(|s| s.split('&').next())
                        .unwrap_or("")
                        .replace("%40", "@");
                    let body = format!(
                        r#"{{"messages":[{{"id":"BM","chat_jid":"{jid}","sender_jid":"{jid}","timestamp":{base_ts},"type":"text","content_text":"bench","is_from_me":false}}],"count":1}}"#
                    );
                    return MockReply::Json {
                        status: "200 OK",
                        body,
                        delay: per_req,
                    };
                }
                MockReply::Json {
                    status: "404 Not Found",
                    body: r#"{"error":"not found"}"#.into(),
                    delay: Duration::ZERO,
                }
            })
        };

        // 1. Fallback polling: 8 active chats (recent_messages)
        let (base8, stats8) = make_bridge(8);
        let p8 = Provider::new(Kind::Orbit, base8, None).unwrap();
        let p8_ref = &p8;
        let seq8 = std::time::Instant::now();
        let jids8: Vec<String> = (0..8)
            .map(|i| format!("5500000000{i:03}@s.whatsapp.net"))
            .collect();
        block_on(provider::fetch_bounded(
            jids8,
            1,
            |j| async move { p8_ref.messages(&j, 10, None).await },
            |_| true,
        ))
        .unwrap();
        let seq8_ms = seq8.elapsed().as_millis();
        let conc8 = std::time::Instant::now();
        let msgs8 = block_on(p8.recent_messages((base_ts - 10) * 1000, None)).unwrap();
        let conc8_ms = conc8.elapsed().as_millis();
        assert_eq!(msgs8.len(), 8);
        assert!(
            conc8_ms * 2 < seq8_ms,
            "8-chat poll speedup too small: seq={seq8_ms}ms conc={conc8_ms}ms"
        );

        // 2. Panel previews: 20 chats (panel_chats)
        let (base20, stats20) = make_bridge(PREVIEWS_PER_CALL);
        let p20 = Arc::new(Provider::new(Kind::Orbit, base20, None).unwrap());
        let p20_ref = &p20;
        let seq20 = std::time::Instant::now();
        let jids20: Vec<String> = (0..PREVIEWS_PER_CALL)
            .map(|i| format!("5500000000{i:03}@s.whatsapp.net"))
            .collect();
        block_on(provider::fetch_bounded(
            jids20,
            1,
            |j| async move { p20_ref.messages(&j, 1, None).await },
            |_| false,
        ))
        .unwrap();
        let seq20_ms = seq20.elapsed().as_millis();
        reset_panel_state(Some(p20));
        let conc20 = std::time::Instant::now();
        let rows20 = block_on(panel_chats()).unwrap();
        let conc20_ms = conc20.elapsed().as_millis();
        reset_panel_state(None);
        assert_eq!(rows20.len(), PREVIEWS_PER_CALL);
        assert!(
            conc20_ms * 2 < seq20_ms,
            "20-chat panel speedup too small: seq={seq20_ms}ms conc={conc20_ms}ms"
        );

        // 3. Personal bridge sync: 40 chats (pessoal::fetch)
        let (base40, stats40) = make_bridge(40);
        let p40 = Provider::new(Kind::Pessoal, base40, None).unwrap();
        let p40_ref = &p40;
        let seq40 = std::time::Instant::now();
        let jids40: Vec<String> = (0..40)
            .map(|i| format!("5500000000{i:03}@s.whatsapp.net"))
            .collect();
        block_on(provider::fetch_bounded(
            jids40,
            1,
            |j| async move { p40_ref.bridge_messages(&j, 200, None, None).await },
            |_| true,
        ))
        .unwrap();
        let seq40_ms = seq40.elapsed().as_millis();
        let conc40 = std::time::Instant::now();
        let fetched40 = block_on(pessoal::fetch(
            &p40,
            &pessoal::PessoalPrefs::default(),
            &std::collections::HashMap::new(),
            &std::collections::HashMap::new(),
            None,
            base_ts * 1000,
        ))
        .unwrap();
        let conc40_ms = conc40.elapsed().as_millis();
        assert_eq!(fetched40.fetched.len(), 40);
        assert!(
            conc40_ms * 2 < seq40_ms,
            "40-chat pessoal speedup too small: seq={seq40_ms}ms conc={conc40_ms}ms"
        );

        println!(
            "BENCHMARK (20ms/req, cap={}):\n  recent_messages (8 chats):  seq={}ms -> conc={}ms (peak_in_flight={})\n  panel_chats    (20 chats):  seq={}ms -> conc={}ms (peak_in_flight={})\n  pessoal::fetch (40 chats):  seq={}ms -> conc={}ms (peak_in_flight={})",
            provider::BATCH_CONCURRENCY,
            seq8_ms, conc8_ms, stats8.max_in_flight(),
            seq20_ms, conc20_ms, stats20.max_in_flight(),
            seq40_ms, conc40_ms, stats40.max_in_flight(),
        );
    }

    #[test]
    fn detect_sleep_gap_uses_wall_clock_and_handles_backwards_clock() {
        let base = std::time::SystemTime::UNIX_EPOCH + Duration::from_secs(1_000_000);
        assert!(!detect_sleep_gap(
            base,
            base + Duration::from_secs(5),
            Duration::from_secs(30),
        ));
        assert!(!detect_sleep_gap(
            base,
            base + Duration::from_secs(30),
            Duration::from_secs(30),
        ));
        assert!(detect_sleep_gap(
            base,
            base + Duration::from_secs(31),
            Duration::from_secs(30),
        ));
        // Relógio ajustado para trás não dispara falso positivo.
        assert!(!detect_sleep_gap(
            base + Duration::from_secs(60),
            base,
            Duration::from_secs(30),
        ));
    }

    #[test]
    fn panel_cache_previews_evicts_oldest_entries_beyond_cap() {
        let mut cache = PanelCache::default();
        for i in 0..10i64 {
            let key = format!("55000000000{i:02}@s.whatsapp.net");
            let m = Message::new(&format!("m{i}"), &key, &key, "hi", 1000 + i * 10);
            cache.insert_preview_capped(key, m, 5);
        }
        assert_eq!(cache.previews.len(), 5);
        for evicted in 0..5 {
            let key = format!("55000000000{evicted:02}@s.whatsapp.net");
            assert!(
                !cache.previews.contains_key(&key),
                "oldest preview {key} should have been evicted"
            );
        }
        for kept in 5..10 {
            let key = format!("55000000000{kept:02}@s.whatsapp.net");
            assert!(
                cache.previews.contains_key(&key),
                "newest preview {key} should be retained"
            );
        }
    }

    #[test]
    fn island_view_trims_messages_preserves_inbox_keep_and_handles_edge_cases() {
        let mut c = fresh_ctl();
        let closed_chat = "5500000000001@s.whatsapp.net";
        let open_chat = "5500000000002@s.whatsapp.net";
        let mentioned_group = "120363000000000001@g.us";
        let quiet_group = "120363000000000002@g.us";
        let empty_chat = "5500000000003@s.whatsapp.net";

        let mut batch = Vec::new();
        for i in 0..60i64 {
            let mut m1 = Message::new(
                &format!("c{i}"),
                closed_chat,
                closed_chat,
                &format!("closed {i}"),
                1_700_000_000_000 + i * 1000,
            );
            m1.sender_name = "Alice".into();
            batch.push(m1);

            let mut m2 = Message::new(
                &format!("o{i}"),
                open_chat,
                open_chat,
                &format!("open {i}"),
                1_700_000_100_000 + i * 1000,
            );
            m2.sender_name = "Bob".into();
            batch.push(m2);
        }

        // Muted group kept visible only by its oldest message in the 50-message buffer.
        let mut mention = Message::new(
            "g0",
            mentioned_group,
            "5500000000099@s.whatsapp.net",
            "ping @me",
            1_700_000_200_000,
        );
        mention.mentions_me = true;
        batch.push(mention);
        for i in 1..Inbox::KEEP as i64 {
            batch.push(Message::new(
                &format!("g{i}"),
                mentioned_group,
                "5500000000099@s.whatsapp.net",
                &format!("chatter {i}"),
                1_700_000_200_000 + i * 1000,
            ));
        }

        // Muted group without mention stays hidden.
        batch.push(Message::new(
            "q0",
            quiet_group,
            "5500000000088@s.whatsapp.net",
            "quiet",
            1_700_000_300_000,
        ));

        ingest(&mut c, batch);
        // Zero-message conversation must project cleanly without panicking.
        c.inbox.conversations.insert(
            empty_chat.into(),
            Conversation {
                id: empty_chat.into(),
                name: "Vazio".into(),
                is_group: false,
                messages: Vec::new(),
                unread: 0,
                last_activity: 1_700_000_000_000,
            },
        );
        c.open_chat = Some(open_chat.into());

        // Inbox still retains full 50-message history for every active chat.
        assert_eq!(
            c.inbox.conversations[closed_chat].messages.len(),
            Inbox::KEEP
        );
        assert_eq!(c.inbox.conversations[open_chat].messages.len(), Inbox::KEEP);
        assert_eq!(
            c.inbox.conversations[mentioned_group].messages.len(),
            Inbox::KEEP
        );

        let view = c.island_view();
        assert_eq!(view.conversations.len(), 4);
        assert_eq!(view.unread, c.inbox.visible_unread(&c.filters()));

        let by_id: std::collections::HashMap<&str, &Conversation> = view
            .conversations
            .iter()
            .map(|conv| (conv.id.as_str(), conv))
            .collect();

        // Closed chat has only its trailing message.
        assert_eq!(by_id[closed_chat].messages.len(), 1);
        assert_eq!(by_id[closed_chat].messages[0].id, "c59");

        // Open chat has trailing ISLAND_OPEN_MESSAGES (10) messages, oldest first.
        assert_eq!(by_id[open_chat].messages.len(), ISLAND_OPEN_MESSAGES);
        assert_eq!(by_id[open_chat].messages[0].id, "o50");
        assert_eq!(
            by_id[open_chat].messages[ISLAND_OPEN_MESSAGES - 1].id,
            "o59"
        );

        // Muted group with older mention stays visible, trimmed to its last message.
        assert_eq!(by_id[mentioned_group].messages.len(), 1);
        assert_eq!(
            by_id[mentioned_group].messages[0].id,
            format!("g{}", Inbox::KEEP - 1)
        );

        // Zero-message conversation has empty messages.
        assert!(by_id[empty_chat].messages.is_empty());
        assert!(!by_id.contains_key(quiet_group));
    }

    #[test]
    fn name_groups_batches_broadcasts_skips_unresolved_and_respects_generation() {
        use super::provider::test_support::{concurrent_fake_bridge, MockReply};
        let _guard = PANEL_TEST_LOCK
            .lock()
            .unwrap_or_else(PoisonError::into_inner);

        let (base, _stats) = concurrent_fake_bridge(move |_method, target| {
            if target.starts_with("/devices") {
                return MockReply::Json {
                    status: "200 OK",
                    body: r#"{"results":[{"id":"coucou","state":"logged_in"}]}"#.into(),
                    delay: Duration::ZERO,
                };
            }
            if target.starts_with("/group/info") {
                let group_id = target
                    .split("group_id=")
                    .nth(1)
                    .and_then(|s| s.split('&').next())
                    .unwrap_or("")
                    .replace("%40", "@");
                if group_id.contains("missing") {
                    return MockReply::Json {
                        status: "404 Not Found",
                        body: r#"{"code":"NOT_FOUND"}"#.into(),
                        delay: Duration::ZERO,
                    };
                }
                let suffix = group_id.split('@').next().unwrap_or("x");
                return MockReply::Json {
                    status: "200 OK",
                    body: format!(r#"{{"results":{{"Name":"Grupo {suffix}"}}}}"#),
                    delay: Duration::ZERO,
                };
            }
            MockReply::Json {
                status: "404 Not Found",
                body: r#"{"error":"not found"}"#.into(),
                delay: Duration::ZERO,
            }
        });

        let provider = Arc::new(Provider::new(Kind::Gowa, base, None).unwrap());

        // 1. Batch of 5 resolved groups emits exactly once.
        let gen = reset_panel_state(Some(provider.clone()));
        let groups: Vec<String> = (0..5)
            .map(|i| format!("12036300000000000{i}@g.us"))
            .collect();
        {
            let mut c = ctl();
            c.prefs.mute_groups = false;
            let filters = c.filters();
            for (i, g) in groups.iter().enumerate() {
                c.inbox.add(
                    Message::new(
                        &format!("gm{i}"),
                        g,
                        "5500000000001@s.whatsapp.net",
                        "oi",
                        1_700_000_000_000 + i as i64,
                    ),
                    &filters,
                    None,
                    false,
                );
            }
        }
        let mut emits = 0usize;
        block_on(resolve_group_names(&provider, gen, groups.clone(), || {
            emits += 1;
        }));
        assert_eq!(emits, 1, "batch rename must emit once");
        {
            let c = ctl();
            for g in &groups {
                let suffix = g.split('@').next().unwrap();
                assert_eq!(c.inbox.conversations[g].name, format!("Grupo {suffix}"));
            }
        }

        // 2. Unresolved groups skip emit completely.
        let missing = vec![
            "missing1@g.us".to_string(),
            "missing2@g.us".to_string(),
            "missing3@g.us".to_string(),
        ];
        let mut missing_emits = 0usize;
        block_on(resolve_group_names(&provider, gen, missing, || {
            missing_emits += 1;
        }));
        assert_eq!(missing_emits, 0, "unresolved groups must not emit");

        // 3. Stale generation aborts early without emitting.
        let stale_gen = gen + 99;
        let mut stale_emits = 0usize;
        block_on(resolve_group_names(&provider, stale_gen, groups, || {
            stale_emits += 1;
        }));
        assert_eq!(stale_emits, 0, "stale generation must abort without emit");

        reset_panel_state(None);
    }

    #[test]
    fn benchmark_island_view_trimming_and_group_rename_batching() {
        use super::provider::test_support::{concurrent_fake_bridge, MockReply};
        let _guard = PANEL_TEST_LOCK
            .lock()
            .unwrap_or_else(PoisonError::into_inner);

        let (base, _stats) = concurrent_fake_bridge(move |_method, target| {
            if target.starts_with("/devices") {
                return MockReply::Json {
                    status: "200 OK",
                    body: r#"{"results":[{"id":"coucou","state":"logged_in"}]}"#.into(),
                    delay: Duration::ZERO,
                };
            }
            if target.starts_with("/group/info") {
                let group_id = target
                    .split("group_id=")
                    .nth(1)
                    .and_then(|s| s.split('&').next())
                    .unwrap_or("")
                    .replace("%40", "@");
                let suffix = group_id.split('@').next().unwrap_or("x");
                return MockReply::Json {
                    status: "200 OK",
                    body: format!(r#"{{"results":{{"Name":"Equipe {suffix}"}}}}"#),
                    delay: Duration::ZERO,
                };
            }
            MockReply::Json {
                status: "404 Not Found",
                body: r#"{"error":"not found"}"#.into(),
                delay: Duration::ZERO,
            }
        });

        let provider = Arc::new(Provider::new(Kind::Gowa, base, None).unwrap());
        let gen = reset_panel_state(Some(provider.clone()));

        let total_chats = 40usize;
        let unnamed_groups_count = 15usize;
        let mut unnamed_groups = Vec::with_capacity(unnamed_groups_count);

        {
            let mut c = ctl();
            c.prefs.mute_groups = false;
            let filters = c.filters();
            for chat_idx in 0..total_chats {
                let jid = if chat_idx < unnamed_groups_count {
                    let g = format!("120363000000000{chat_idx:03}@g.us");
                    unnamed_groups.push(g.clone());
                    g
                } else {
                    format!("5500000000{chat_idx:03}@s.whatsapp.net")
                };
                for m_idx in 0..Inbox::KEEP {
                    let mut m = Message::new(
                        &format!("b_{chat_idx}_{m_idx}"),
                        &jid,
                        "5500000000999@s.whatsapp.net",
                        "Mensagem de teste com payload representativo para benchmark do IslandView.",
                        1_700_000_000_000 + (chat_idx as i64 * 100 + m_idx as i64) * 1000,
                    );
                    if chat_idx >= unnamed_groups_count {
                        m.sender_name = format!("Contato {chat_idx:02}");
                    }
                    c.inbox.add(m, &filters, None, false);
                }
            }
            // One open chat (10 messages), 39 closed chats (1 message each).
            c.open_chat = Some(format!(
                "5500000000{:03}@s.whatsapp.net",
                unnamed_groups_count
            ));
        }

        let (baseline_bytes, postfix_bytes, baseline_build_us, postfix_build_us) = {
            let c = ctl();
            let build_baseline = || {
                let filters = c.filters();
                IslandView {
                    on: c.should_run() && c.provider.is_some(),
                    link: c.link.clone(),
                    conversations: c.inbox.visible(&filters).into_iter().cloned().collect(),
                    unread: c.inbox.visible_unread(&filters),
                    sending: c.sending,
                    send_error: c.send_error.clone(),
                    down: c.down,
                    silenced_until: c.prefs.silenced_until,
                    pending: vec![],
                }
            };

            let baseline_view = build_baseline();
            let postfix_view = c.island_view();
            assert_eq!(baseline_view.conversations.len(), total_chats);
            assert_eq!(postfix_view.conversations.len(), total_chats);
            assert_eq!(baseline_view.unread, postfix_view.unread);

            let baseline_bytes = serde_json::to_vec(&baseline_view).unwrap().len();
            let postfix_bytes = serde_json::to_vec(&postfix_view).unwrap().len();

            let iterations = 100usize;
            let t0 = Instant::now();
            for _ in 0..iterations {
                std::hint::black_box(build_baseline());
            }
            let baseline_build_us = t0.elapsed().as_micros();

            let t1 = Instant::now();
            for _ in 0..iterations {
                std::hint::black_box(c.island_view());
            }
            let postfix_build_us = t1.elapsed().as_micros();

            (
                baseline_bytes,
                postfix_bytes,
                baseline_build_us,
                postfix_build_us,
            )
        };

        let baseline_broadcasts = unnamed_groups_count;
        let mut postfix_broadcasts = 0usize;
        block_on(resolve_group_names(
            &provider,
            gen,
            unnamed_groups.clone(),
            || {
                postfix_broadcasts += 1;
            },
        ));

        assert_eq!(postfix_broadcasts, 1);
        assert!(
            postfix_bytes * 10 < baseline_bytes,
            "expected >10x payload reduction: baseline={baseline_bytes}B postfix={postfix_bytes}B"
        );
        {
            let c = ctl();
            for g in &unnamed_groups {
                let suffix = g.split('@').next().unwrap();
                assert_eq!(c.inbox.conversations[g].name, format!("Equipe {suffix}"));
            }
        }

        println!(
            "BENCHMARK (40 chats x 50 msgs, 15 unnamed groups):\n  IslandView JSON bytes: {} B -> {} B ({:.1}x smaller)\n  name_groups broadcasts: {} -> {}\n  island_view build (100x): {} us -> {} us",
            baseline_bytes,
            postfix_bytes,
            baseline_bytes as f64 / postfix_bytes as f64,
            baseline_broadcasts,
            postfix_broadcasts,
            baseline_build_us,
            postfix_build_us,
        );

        reset_panel_state(None);
    }

    #[test]
    fn unsilencing_restores_first_unread_visible_conversation_and_skips_filtered_ones() {
        let mut c = fresh_ctl();
        c.prefs.mute_groups = true;
        ingest(
            &mut c,
            vec![
                msg("1", "5500000000001@s.whatsapp.net", "oi"),
                msg("2", "5500000000002@s.whatsapp.net", "ignorado"),
                msg("3", "120363@g.us", "grupo silenciado"),
            ],
        );
        c.prefs.ignored = vec!["5500000000002@s.whatsapp.net".into()];

        // Silenciado: nenhuma conversa visível para restaurar a pílula.
        c.prefs.silenced_until = prefs::SILENCE_FOREVER;
        assert_eq!(c.first_unread_visible_name(), None);

        // "Reativar agora" (silenced_until = 0): volta a primeira conversa visível não lida.
        c.prefs.silenced_until = 0;
        let expected = c.inbox.conversations["5500000000001@s.whatsapp.net"]
            .name
            .clone();
        assert_eq!(c.first_unread_visible_name(), Some(expected));

        // Sem mensagens não lidas visíveis: nada a restaurar.
        c.inbox.mark_all_read();
        assert_eq!(c.first_unread_visible_name(), None);

        // Garante que tanto `whatsapp_set_silence` quanto `arm_silence_timer` usam o mesmo helper.
        let prod = include_str!("mod.rs").split("mod tests {").next().unwrap();
        assert_eq!(prod.matches("restore_unread_pill();").count(), 2);
    }

    fn tiny_wav_16k_mono() -> Vec<u8> {
        let samples = 160u32; // 10 ms de silêncio em 16 kHz mono 16-bit PCM
        let data_bytes = samples * 2;
        let mut wav = Vec::with_capacity(44 + data_bytes as usize);
        wav.extend_from_slice(b"RIFF");
        wav.extend_from_slice(&(36 + data_bytes).to_le_bytes());
        wav.extend_from_slice(b"WAVE");
        wav.extend_from_slice(b"fmt ");
        wav.extend_from_slice(&16u32.to_le_bytes());
        wav.extend_from_slice(&1u16.to_le_bytes()); // PCM
        wav.extend_from_slice(&1u16.to_le_bytes()); // mono
        wav.extend_from_slice(&16_000u32.to_le_bytes());
        wav.extend_from_slice(&32_000u32.to_le_bytes());
        wav.extend_from_slice(&2u16.to_le_bytes());
        wav.extend_from_slice(&16u16.to_le_bytes());
        wav.extend_from_slice(b"data");
        wav.extend_from_slice(&data_bytes.to_le_bytes());
        wav.resize(44 + data_bytes as usize, 0);
        wav
    }

    #[test]
    fn kick_voice_preserves_queue_without_model_and_transcribes_when_ready() {
        use std::io::{Read, Write};
        use std::sync::atomic::AtomicUsize;

        let _guard = PANEL_TEST_LOCK
            .lock()
            .unwrap_or_else(PoisonError::into_inner);

        let wav = Arc::new(tiny_wav_16k_mono());
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base =
            provider::parse_base(&format!("http://{}", listener.local_addr().unwrap())).unwrap();
        let wav_bg = wav.clone();
        std::thread::spawn(move || {
            for mut conn in listener.incoming().flatten() {
                let mut buf = [0u8; 4096];
                let n = conn.read(&mut buf).unwrap_or(0);
                if n == 0 {
                    continue;
                }
                let hdr = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: audio/wav\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    wav_bg.len()
                );
                let _ = conn.write_all(hdr.as_bytes());
                let _ = conn.write_all(&wav_bg);
            }
        });

        let provider = Arc::new(Provider::new(Kind::Pessoal, base, None).unwrap());
        let _gen = reset_panel_state(Some(provider));

        let chat = "5500000000001@s.whatsapp.net";
        {
            let mut c = ctl();
            let filters = c.filters();
            for (idx, id) in ["v1", "v2"].iter().enumerate() {
                let mut m = Message::new(id, chat, chat, "", 1_700_000_000_000 + idx as i64);
                m.media = model::Media::Voice { seconds: Some(5) };
                c.inbox.add(m.clone(), &filters, None, false);
                queue_voice(&mut c, &filters, chat, m);
            }
            assert_eq!(c.voice.len(), 2);
        }

        // 1. Sem modelo instalado: não reserva worker nem retira áudios da fila.
        assert!(reserve_voice_worker(|| None).is_none());
        {
            let c = ctl();
            assert_eq!(c.voice.len(), 2);
            assert_eq!(c.voice_worker, None);
        }

        // 2. Modelo aparece para o primeiro áudio e some antes do segundo: o segundo fica na fila.
        let calls = Arc::new(AtomicUsize::new(0));
        let calls_ref = calls.clone();
        let make_transcriber = move |label: &'static str| -> voz::Transcriber {
            let c = calls_ref.clone();
            Arc::new(move |_samples: &[f32]| {
                c.fetch_add(1, Ordering::Relaxed);
                Some(label.to_string())
            })
        };
        let (gen, first) =
            reserve_voice_worker(|| Some(make_transcriber("primeira fala"))).unwrap();
        let mut emits = 0usize;
        block_on(run_voice_worker(
            gen,
            Some(first),
            || None,
            || {
                emits += 1;
            },
        ));
        assert_eq!(emits, 1);
        assert_eq!(calls.load(Ordering::Relaxed), 1);
        {
            let c = ctl();
            assert_eq!(c.voice.len(), 1, "segundo áudio deve continuar enfileirado");
            assert_eq!(c.voice_worker, None, "worker deve ser limpo sem modelo");
        }

        // 3. Modelo volta a ficar pronto: o áudio restante é transcrito na mesma sessão.
        let (gen, next) = reserve_voice_worker(|| Some(make_transcriber("segunda fala"))).unwrap();
        block_on(run_voice_worker(
            gen,
            Some(next),
            || Some(make_transcriber("segunda fala")),
            || emits += 1,
        ));
        assert_eq!(emits, 2);
        assert_eq!(calls.load(Ordering::Relaxed), 2);
        {
            let c = ctl();
            assert!(c.voice.is_empty());
            assert_eq!(c.voice_worker, None);
            let msgs = &c.inbox.conversations[chat].messages;
            assert_eq!(msgs[0].text, "[áudio] segunda fala");
            assert_eq!(msgs[1].text, "[áudio] primeira fala");
        }

        reset_panel_state(None);
    }

    #[test]
    fn panel_avatar_returns_cached_entries_while_slots_are_exhausted() {
        let _guard = PANEL_TEST_LOCK
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        reset_panel_state(None);

        let hit_chat = "5500000000010@s.whatsapp.net";
        let miss_chat = "5500000000011@s.whatsapp.net";
        let bytes = Arc::new(vec![0x89, 0x50, 0x4E, 0x47]);
        {
            let mut cache = avatars();
            cache.insert(model::normalized(hit_chat), Some(bytes.clone()));
            cache.insert(model::normalized(miss_chat), None);
        }

        // Ocupa os 2 slots do semáforo para simular 2 downloads ativos no CDN.
        let _slot_a = AVATAR_SLOTS.try_acquire().unwrap();
        let _slot_b = AVATAR_SLOTS.try_acquire().unwrap();
        assert_eq!(AVATAR_SLOTS.available_permits(), 0);

        let got_hit = block_on(async {
            tokio::time::timeout(Duration::from_millis(200), panel_avatar(hit_chat))
                .await
                .expect("cache hit não deve esperar AVATAR_SLOTS")
        });
        assert_eq!(got_hit, Some(bytes));

        let got_miss = block_on(async {
            tokio::time::timeout(Duration::from_millis(200), panel_avatar(miss_chat))
                .await
                .expect("ausência em cache não deve esperar AVATAR_SLOTS")
        });
        assert_eq!(got_miss, None);

        reset_panel_state(None);
    }

    #[test]
    fn panel_avatar_skips_caching_transient_errors_and_caches_missing() {
        use super::provider::test_support::{concurrent_fake_bridge, MockReply};
        use std::sync::atomic::AtomicUsize;

        let _guard = PANEL_TEST_LOCK
            .lock()
            .unwrap_or_else(PoisonError::into_inner);

        let avatar_hits = Arc::new(AtomicUsize::new(0));
        let hits_bg = avatar_hits.clone();
        let (base, _stats) = concurrent_fake_bridge(move |_method, target| {
            if target.starts_with("/devices") {
                return MockReply::Json {
                    status: "200 OK",
                    body: r#"{"results":[{"id":"coucou","state":"logged_in"}]}"#.into(),
                    delay: Duration::ZERO,
                };
            }
            if target.starts_with("/user/avatar") {
                let n = hits_bg.fetch_add(1, Ordering::SeqCst);
                if n == 0 {
                    return MockReply::Json {
                        status: "500 Internal Server Error",
                        body: r#"{"code":"INTERNAL_SERVER_ERROR"}"#.into(),
                        delay: Duration::ZERO,
                    };
                }
                return MockReply::Json {
                    status: "200 OK",
                    body: r#"{"code":"SUCCESS","results":{"url":""}}"#.into(),
                    delay: Duration::ZERO,
                };
            }
            MockReply::Json {
                status: "404 Not Found",
                body: r#"{"code":"NOT_FOUND"}"#.into(),
                delay: Duration::ZERO,
            }
        });

        let provider = Arc::new(Provider::new(Kind::Gowa, base, None).unwrap());
        reset_panel_state(Some(provider));

        let chat = "5500000000022@s.whatsapp.net";
        {
            let mut c = ctl();
            c.link = LinkState::Connected;
            let filters = c.filters();
            c.inbox.add(msg("m1", chat, "oi"), &filters, None, false);
        }

        // 1ª tentativa: erro 500 transitório → não entra no cache.
        assert_eq!(block_on(panel_avatar(chat)), None);
        assert_eq!(avatar_hits.load(Ordering::SeqCst), 1);
        assert!(!avatars().contains_key(&model::normalized(chat)));

        // 2ª tentativa: nova ida ao gateway, agora ausência definitiva → entra no cache como None.
        assert_eq!(block_on(panel_avatar(chat)), None);
        assert_eq!(avatar_hits.load(Ordering::SeqCst), 2);
        assert_eq!(avatars().get(&model::normalized(chat)), Some(&None));

        // 3ª tentativa: atendida direto do cache sem bater no gateway.
        assert_eq!(block_on(panel_avatar(chat)), None);
        assert_eq!(avatar_hits.load(Ordering::SeqCst), 2);

        reset_panel_state(None);
    }
}
