// Broker unificado de entrega pró-ativa: compartilha um único `Doser` entre `proativo` e `vigia`,
// respeita `falaCaladas` (`settings.json`) em todas as superfícies, evita disparo simultâneo em
// ilha + Windows Toast + chat próprio e registra entregas de resumo do dia e de compromissos para
// que `Falas.checkBomDia` e `IlhaInfo` não repitam um aviso já entregue.
//
// Ordem dos travamentos (sem deadlock):
// `pessoal::with_store` → `proativo::RUNTIME` → `vigia::RUNTIME` → `BROKER`.
// Este módulo nunca trava `pessoal`, `proativo` nem `vigia`.
//
// CPU (D10): nenhum timer nem tarefa de fundo.
// Privacidade (D2, D24): em disco vão só a data do resumo e hashes opacos (`ev-…`) de eventos.

use std::collections::BTreeMap;
use std::path::Path;
use std::sync::atomic::Ordering;
use std::sync::{LazyLock, Mutex, MutexGuard, PoisonError};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

use super::dose::Doser;
use super::estado::{self, hash_id};
use super::motor::{day_string, Released};
use crate::tasks::model::TODO_TIME_ZONE;
use crate::vigia::estado::{Pend, What};

const ZONE: &str = TODO_TIME_ZONE;
const MAX_MEETING_KEYS: usize = 100;
const FILE_NAME: &str = "broker.json";

/// Superfície escolhida para entregar um aviso (no máximo uma por ciclo, sem duplicar).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Surface {
    Island,
    SelfChat,
    Toast,
}

/// Quais superfícies estão disponíveis neste momento.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct SurfaceAvailability {
    pub island_available: bool,
    pub toast_available: bool,
    pub self_chat_enabled: bool,
}

/// Origem do aviso na ilha: permite texto específico e abrir a página certa no Hub.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum IslandNoticeSource {
    Proativo,
    Vigia,
}

/// Carga do evento `proativo-aviso` na ilha (`{ waiting, others, source }`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IslandNotice {
    pub waiting: usize,
    pub others: usize,
    pub source: IslandNoticeSource,
}

/// Estado compartilhado do broker: um único `Doser` + registro opaco de resumo e compromissos.
#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct BrokerState {
    #[serde(skip)]
    pub doser: Doser,
    /// Último dia (`aaaa-mm-dd`) em que o resumo/bom-dia já foi entregue.
    pub briefing_day: String,
    /// Chaves opacas (`ev-…`) de compromissos já avisados (vigia 30 min ou ilha 10 min).
    pub meeting_keys: Vec<String>,
}

impl BrokerState {
    pub fn briefing_delivered(&self, day: &str) -> bool {
        !day.is_empty() && self.briefing_day == day
    }

    pub fn mark_briefing(&mut self, day: &str) -> bool {
        if day.is_empty() || self.briefing_day == day {
            return false;
        }
        self.briefing_day = day.to_string();
        true
    }

    pub fn meeting_delivered(&self, event_key: &str) -> bool {
        !event_key.is_empty() && self.meeting_keys.iter().any(|k| k == event_key)
    }

    pub fn mark_meeting_key(&mut self, event_key: &str) -> bool {
        if event_key.is_empty() || self.meeting_delivered(event_key) {
            return false;
        }
        self.meeting_keys.push(event_key.to_string());
        if self.meeting_keys.len() > MAX_MEETING_KEYS {
            let drop = self.meeting_keys.len() - MAX_MEETING_KEYS;
            self.meeting_keys.drain(..drop);
        }
        true
    }
}

/// Plano puro de entrega para avisos do `proativo`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ProativoPlan {
    pub surface: Option<Surface>,
    pub waiting: usize,
    pub others: usize,
}

impl ProativoPlan {
    pub fn is_empty(&self) -> bool {
        self.surface.is_none() || (self.waiting == 0 && self.others == 0)
    }
}

/// Plano puro de entrega para itens liberados pelo `vigia`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct VigiaPlan {
    pub surface: Option<Surface>,
    pub deliver_summary: bool,
    pub alerts: usize,
    pub disabled: usize,
    pub befores: Vec<Pend>,
}

impl VigiaPlan {
    pub fn total(&self) -> usize {
        usize::from(self.deliver_summary) + self.alerts + self.disabled + self.befores.len()
    }

    pub fn is_empty(&self) -> bool {
        self.surface.is_none() || self.total() == 0
    }
}

/// Uma categoria em `falaCaladas` está calada enquanto o prazo for estritamente maior que `now_ms`.
pub fn is_muted(caladas: &BTreeMap<String, i64>, category: &str, now_ms: i64) -> bool {
    caladas
        .get(category)
        .is_some_and(|&until_ms| until_ms > now_ms)
}

/// A ilha só está disponível como superfície de entrega quando a janela está visível,
/// não minimizada e não escondida por tela cheia ou perfil "Esconder a ilha".
pub fn island_is_available(
    window_visible: bool,
    window_minimized: bool,
    fullscreen_or_profile_hidden: bool,
) -> bool {
    window_visible && !window_minimized && !fullscreen_or_profile_hidden
}

/// Escolhe uma única superfície para alertas diretos (tarefas e cotas), respeitando pausa e
/// horário de silêncio e evitando disparo duplicado (Ilha + Toast ao mesmo tempo).
pub fn pick_direct_surface(
    avail: SurfaceAvailability,
    paused: bool,
    quiet: bool,
) -> Option<Surface> {
    if paused || quiet {
        return None;
    }
    if avail.island_available {
        Some(Surface::Island)
    } else if avail.toast_available {
        Some(Surface::Toast)
    } else {
        None
    }
}

/// Escolhe uma única superfície para `proativo`: ilha primeiro (cartão interativo), depois chat
/// próprio, por último Windows Toast.
pub fn pick_proativo_surface(avail: SurfaceAvailability) -> Option<Surface> {
    if avail.island_available {
        Some(Surface::Island)
    } else if avail.self_chat_enabled {
        Some(Surface::SelfChat)
    } else if avail.toast_available {
        Some(Surface::Toast)
    } else {
        None
    }
}

/// Escolhe uma única superfície para `vigia`: chat próprio primeiro (texto completo do resumo e dos
/// alertas), depois ilha, por último Windows Toast.
pub fn pick_vigia_surface(avail: SurfaceAvailability) -> Option<Surface> {
    if avail.self_chat_enabled {
        Some(Surface::SelfChat)
    } else if avail.island_available {
        Some(Surface::Island)
    } else if avail.toast_available {
        Some(Surface::Toast)
    } else {
        None
    }
}

/// Decide o que entregar de `proativo` respeitando `falaCaladas` e escolhendo uma única superfície.
pub fn plan_proativo(
    waiting: usize,
    others: usize,
    caladas: &BTreeMap<String, i64>,
    now_ms: i64,
    avail: SurfaceAvailability,
) -> ProativoPlan {
    let waiting = if waiting > 0 && is_muted(caladas, "conversa", now_ms) {
        0
    } else {
        waiting
    };
    if waiting == 0 && others == 0 {
        return ProativoPlan {
            surface: None,
            waiting: 0,
            others: 0,
        };
    }
    let surface = pick_proativo_surface(avail);
    ProativoPlan {
        surface,
        waiting,
        others,
    }
}

/// Decide o que entregar de `vigia` respeitando `falaCaladas`, deduplicando resumo do dia e
/// compromissos já entregues, e escolhendo uma única superfície. Não marca entrega no estado:
/// a confirmação só é gravada em `broker.json` após `commit_vigia_delivery`.
pub fn plan_vigia(
    broker: &BrokerState,
    released: &[Pend],
    caladas: &BTreeMap<String, i64>,
    now_ms: i64,
    zone: &str,
    avail: SurfaceAvailability,
) -> VigiaPlan {
    let day = day_string(now_ms, zone);
    let has_summary = released.iter().any(|p| p.what == What::Summary);
    let deliver_summary = has_summary && !broker.briefing_delivered(&day);

    let alerts = released.iter().filter(|p| p.what == What::Alert).count();
    let disabled = released.iter().filter(|p| p.what == What::Disabled).count();

    let meeting_muted = is_muted(caladas, "compromisso", now_ms);
    let befores: Vec<Pend> = if meeting_muted {
        Vec::new()
    } else {
        released
            .iter()
            .filter(|p| p.what == What::Before && !broker.meeting_delivered(&p.who))
            .cloned()
            .collect()
    };

    let total = usize::from(deliver_summary) + alerts + disabled + befores.len();
    if total == 0 {
        return VigiaPlan {
            surface: None,
            deliver_summary: false,
            alerts: 0,
            disabled: 0,
            befores: Vec::new(),
        };
    }

    let surface = pick_vigia_surface(avail);

    VigiaPlan {
        surface,
        deliver_summary,
        alerts,
        disabled,
        befores,
    }
}

/// Registra em `BrokerState` apenas o que foi realmente entregue com confirmação.
/// Retorna `true` se o estado mudou e precisa ser persistido em `broker.json`.
pub fn commit_vigia_delivery(
    broker: &mut BrokerState,
    day: &str,
    delivered_summary: bool,
    delivered_meetings: &[String],
) -> bool {
    let mut changed = false;
    if delivered_summary && broker.mark_briefing(day) {
        changed = true;
    }
    for key in delivered_meetings {
        if broker.mark_meeting_key(key) {
            changed = true;
        }
    }
    changed
}

// ── Persistência (só data e hashes opacos) ────────────────────────────────────

pub fn load_from(dir: &Path) -> BrokerState {
    std::fs::read(dir.join(FILE_NAME))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

pub fn save_to(dir: &Path, state: &BrokerState) -> bool {
    serde_json::to_vec(state)
        .map_err(|e| e.to_string())
        .and_then(|bytes| crate::tasks::store::write_atomic(&dir.join(FILE_NAME), &bytes))
        .is_ok()
}

static BROKER: LazyLock<Mutex<BrokerState>> =
    LazyLock::new(|| Mutex::new(load_from(&estado::dir())));

fn lock() -> MutexGuard<'static, BrokerState> {
    BROKER.lock().unwrap_or_else(PoisonError::into_inner)
}

fn persist(state: &BrokerState) {
    if !save_to(&estado::dir(), state) {
        crate::log::line("proativo: não foi possível gravar o estado do broker");
    }
}

/// Acesso ao `Doser` único compartilhado por `proativo` e `vigia`.
pub(crate) fn with_doser<R>(f: impl FnOnce(&mut Doser) -> R) -> R {
    let mut guard = lock();
    f(&mut guard.doser)
}

fn current_caladas(app: &AppHandle) -> BTreeMap<String, i64> {
    if let Some(shared) = app.try_state::<crate::Shared>() {
        shared
            .settings
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .fala_caladas
            .clone()
    } else {
        crate::settings::load().fala_caladas
    }
}

fn availability(app: &AppHandle) -> SurfaceAvailability {
    let (window_visible, window_minimized) = app
        .get_webview_window(crate::island::WINDOW_LABEL)
        .map(|win| {
            (
                win.is_visible().unwrap_or(false),
                win.is_minimized().unwrap_or(false),
            )
        })
        .unwrap_or((false, false));
    let fullscreen_hidden = app
        .try_state::<crate::fullscreen::FullscreenControl>()
        .is_some_and(|fc| fc.is_hidden());
    let island_available = island_is_available(window_visible, window_minimized, fullscreen_hidden);
    let self_chat_enabled = crate::chat_proprio::enabled();
    #[cfg(windows)]
    let toast_available = app
        .try_state::<crate::permission_notifications::PermissionToasts>()
        .is_some();
    #[cfg(not(windows))]
    let toast_available = false;
    SurfaceAvailability {
        island_available,
        toast_available,
        self_chat_enabled,
    }
}

/// Superfície única para alertas diretos (tarefas e cotas), aplicando pausa e horário de silêncio.
pub(crate) fn direct_surface_for_app(app: &AppHandle) -> Option<Surface> {
    let paused = crate::integrations::PAUSED.load(Ordering::Relaxed);
    let quiet = super::is_quiet_now();
    pick_direct_surface(availability(app), paused, quiet)
}

fn emit_island(app: &AppHandle, notice: IslandNotice) -> bool {
    app.emit_to(crate::island::WINDOW_LABEL, "proativo-aviso", notice)
        .is_ok()
}

#[cfg(windows)]
fn emit_toast(app: &AppHandle, title: String, msg: String) -> bool {
    if let Some(toasts) = app.try_state::<crate::permission_notifications::PermissionToasts>() {
        crate::permission_notifications::show_aviso(&toasts, title, msg);
        true
    } else {
        false
    }
}

#[cfg(windows)]
fn emit_toast_page(app: &AppHandle, title: String, msg: String, page: &'static str) -> bool {
    if let Some(toasts) = app.try_state::<crate::permission_notifications::PermissionToasts>() {
        crate::permission_notifications::show_aviso_page(&toasts, title, msg, page);
        true
    } else {
        false
    }
}

#[cfg(not(windows))]
fn emit_toast(_app: &AppHandle, _title: String, _msg: String) -> bool {
    false
}

#[cfg(not(windows))]
fn emit_toast_page(_app: &AppHandle, _title: String, _msg: String, _page: &'static str) -> bool {
    false
}

/// Entrega os avisos liberados por `proativo::after_cycle` em no máximo uma superfície.
pub(crate) fn deliver_proativo(app: &AppHandle, out: &Released, now_ms: i64) {
    let _ = app.emit("proativo-changed", ());
    if crate::integrations::PAUSED.load(Ordering::Relaxed) {
        return;
    }
    let caladas = current_caladas(app);
    let avail = availability(app);
    let plan = plan_proativo(out.urgent.len(), out.group.len(), &caladas, now_ms, avail);
    if plan.is_empty() {
        return;
    }
    crate::log::line(format!(
        "proativo: avisos urgentes={} grupo={}",
        plan.waiting, plan.others
    ));
    match plan.surface {
        Some(Surface::Island) => {
            let _ = emit_island(
                app,
                IslandNotice {
                    waiting: plan.waiting,
                    others: plan.others,
                    source: IslandNoticeSource::Proativo,
                },
            );
        }
        Some(Surface::SelfChat) => {
            crate::chat_proprio::notify_avisos(plan.waiting, plan.others);
        }
        Some(Surface::Toast) => {
            let (title, msg) = super::toast_text(plan.waiting, plan.others);
            let _ = emit_toast(app, title, msg);
        }
        None => {}
    }
}

/// Planeja a entrega do `vigia` sob o lock do broker (sem gravar em `broker.json` ainda) para que
/// `vigia::deliver` só monte os textos realmente necessários.
pub(crate) fn plan_vigia_for_app(app: &AppHandle, released: &[Pend], now_ms: i64) -> VigiaPlan {
    if crate::integrations::PAUSED.load(Ordering::Relaxed) {
        return VigiaPlan {
            surface: None,
            deliver_summary: false,
            alerts: 0,
            disabled: 0,
            befores: Vec::new(),
        };
    }
    let caladas = current_caladas(app);
    let avail = availability(app);
    let guard = lock();
    plan_vigia(&guard, released, &caladas, now_ms, ZONE, avail)
}

/// Executa a entrega planejada do `vigia` na única superfície selecionada e só grava em
/// `broker.json` os itens cuja entrega foi realmente confirmada.
pub(crate) async fn execute_vigia(
    app: &AppHandle,
    plan: &VigiaPlan,
    now_ms: i64,
    summary_msg: Option<&str>,
    alerts_msg: Option<&str>,
    before_msgs: &[String],
) -> bool {
    if plan.is_empty() {
        return false;
    }
    let mut summary_delivered = false;
    let mut delivered_meetings: Vec<String> = Vec::new();
    let mut any_delivered = false;

    match plan.surface {
        Some(Surface::SelfChat) => {
            if plan.deliver_summary {
                if let Some(msg) = summary_msg {
                    if crate::chat_proprio::notify_text(msg).await {
                        summary_delivered = true;
                        any_delivered = true;
                    }
                }
            }
            if let Some(msg) = alerts_msg {
                if crate::chat_proprio::notify_text(msg).await {
                    any_delivered = true;
                }
            }
            for (pend, msg) in plan.befores.iter().zip(before_msgs.iter()) {
                if crate::chat_proprio::notify_text(msg).await {
                    delivered_meetings.push(pend.who.clone());
                    any_delivered = true;
                }
            }
        }
        Some(Surface::Island) => {
            if emit_island(
                app,
                IslandNotice {
                    waiting: 0,
                    others: plan.total(),
                    source: IslandNoticeSource::Vigia,
                },
            ) {
                summary_delivered = plan.deliver_summary;
                delivered_meetings = plan.befores.iter().map(|p| p.who.clone()).collect();
                any_delivered = true;
            }
        }
        Some(Surface::Toast) => {
            let (title, msg) = crate::vigia::toast_text(
                plan.deliver_summary,
                plan.alerts,
                plan.disabled,
                plan.befores.len(),
            );
            if emit_toast_page(app, title, msg, "vigia") {
                summary_delivered = plan.deliver_summary;
                delivered_meetings = plan.befores.iter().map(|p| p.who.clone()).collect();
                any_delivered = true;
            }
        }
        None => {}
    }

    if summary_delivered || !delivered_meetings.is_empty() {
        let day = day_string(now_ms, ZONE);
        let mut guard = lock();
        if commit_vigia_delivery(&mut guard, &day, summary_delivered, &delivered_meetings) {
            persist(&guard);
        }
    }

    if any_delivered {
        crate::log::line(format!(
            "vigia: entregue resumo={} alertas={} desligados={} antes={}",
            u8::from(summary_delivered),
            plan.alerts,
            plan.disabled,
            delivered_meetings.len()
        ));
    } else {
        crate::log::line("vigia: entrega não confirmada");
    }
    any_delivered
}

/// Entrega do "Enviar o resumo agora" (clique manual do dono no Hub): escolhe uma única superfície,
/// sem marcar o dia automático como feito.
pub(crate) async fn deliver_vigia_summary_now(app: &AppHandle, summary_msg: &str) -> bool {
    let avail = availability(app);
    match pick_vigia_surface(avail) {
        Some(Surface::SelfChat) => crate::chat_proprio::notify_text(summary_msg).await,
        Some(Surface::Island) => emit_island(
            app,
            IslandNotice {
                waiting: 0,
                others: 1,
                source: IslandNoticeSource::Vigia,
            },
        ),
        Some(Surface::Toast) => {
            let (title, msg) = crate::vigia::toast_text(true, 0, 0, 0);
            emit_toast_page(app, title, msg, "vigia")
        }
        None => false,
    }
}

/// Notifica o dono quando uma rotina agendada falha, evitando que falhas fiquem silenciosas.
pub(crate) async fn deliver_routine_failure(app: &AppHandle, msg: &str) -> bool {
    if crate::integrations::PAUSED.load(Ordering::Relaxed) {
        return false;
    }
    let avail = availability(app);
    match pick_vigia_surface(avail) {
        Some(Surface::SelfChat) => {
            if crate::chat_proprio::notify_text(msg).await {
                return true;
            }
            if avail.toast_available {
                return emit_toast_page(
                    app,
                    crate::i18n::t("Lumen notice"),
                    msg.to_string(),
                    "rotinas",
                );
            }
            if avail.island_available {
                return emit_island(
                    app,
                    IslandNotice {
                        waiting: 0,
                        others: 1,
                        source: IslandNoticeSource::Proativo,
                    },
                );
            }
            false
        }
        Some(Surface::Island) => emit_island(
            app,
            IslandNotice {
                waiting: 0,
                others: 1,
                source: IslandNoticeSource::Proativo,
            },
        ),
        Some(Surface::Toast) => emit_toast_page(
            app,
            crate::i18n::t("Lumen notice"),
            msg.to_string(),
            "rotinas",
        ),
        None => false,
    }
}

// ── Comandos da ilha (deduplicação de bom-dia e compromissos) ─────────────────

fn only_island(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == crate::island::WINDOW_LABEL {
        Ok(())
    } else {
        Err("not from this window".into())
    }
}

/// A ilha pergunta se o resumo/bom-dia já foi entregue neste dia (`aaaa-mm-dd`).
#[tauri::command]
pub fn proativo_briefing_entregue(window: WebviewWindow, day: String) -> Result<bool, String> {
    only_island(&window)?;
    Ok(lock().briefing_delivered(day.trim()))
}

/// A ilha registra que mostrou o bom-dia neste dia (`aaaa-mm-dd`).
#[tauri::command]
pub fn proativo_marcar_briefing(window: WebviewWindow, day: String) -> Result<(), String> {
    only_island(&window)?;
    let mut guard = lock();
    if guard.mark_briefing(day.trim()) {
        persist(&guard);
    }
    Ok(())
}

/// A ilha pergunta se este compromisso já recebeu aviso (30 min no vigia ou 10 min na ilha).
#[tauri::command]
pub fn proativo_compromisso_entregue(
    window: WebviewWindow,
    event_id: String,
) -> Result<bool, String> {
    only_island(&window)?;
    let key = hash_id("ev", event_id.trim());
    Ok(lock().meeting_delivered(&key))
}

/// A ilha registra que avisou este compromisso (guarda apenas o hash opaco `ev-…`).
#[tauri::command]
pub fn proativo_marcar_compromisso(window: WebviewWindow, event_id: String) -> Result<(), String> {
    only_island(&window)?;
    let trimmed = event_id.trim();
    if trimmed.is_empty() {
        return Ok(());
    }
    let key = hash_id("ev", trimmed);
    let mut guard = lock();
    if guard.mark_meeting_key(&key) {
        persist(&guard);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agenda::plano::QUIET;
    use crate::proativo::dose::tests::{FakeClock, ZONE as TZ};
    use crate::proativo::dose::Clock;
    use crate::proativo::estado::State as ProativoState;
    use crate::proativo::motor::{self as proativo_motor, Env as ProativoEnv};
    use crate::vigia::estado::{Kind as VigiaKind, State as VigiaState, Vigia};
    use crate::vigia::motor::{self as vigia_motor, Env as VigiaEnv, Evento, Fontes, Reading};
    use crate::whatsapp::resposta::Status;
    use crate::whatsapp::store::{Store, StoredMessage};

    struct FakeFontes {
        readings: BTreeMap<String, Reading>,
        events: Vec<Evento>,
    }

    impl Fontes for FakeFontes {
        fn reading(&self, vigia: &Vigia) -> Reading {
            self.readings
                .get(&vigia.id)
                .cloned()
                .unwrap_or(Reading::Failed)
        }
        fn events(&self) -> Vec<Evento> {
            self.events.clone()
        }
    }

    fn temp_store(tag: &str) -> Store {
        let dir = std::env::temp_dir().join(format!("lumen-broker-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        Store::open(&dir.join("pessoal.lumen"), [7u8; 32]).unwrap()
    }

    fn msg(id: &str, from_me: bool, text: &str, ts: i64) -> StoredMessage {
        StoredMessage {
            id: id.into(),
            sender: String::new(),
            sender_name: String::new(),
            text: text.into(),
            ts,
            from_me,
            media: String::new(),
        }
    }

    fn pend(key: &str, what: What, who: &str, at_ms: i64, start_ms: i64) -> Pend {
        Pend {
            key: key.into(),
            what,
            who: who.into(),
            at_ms,
            start_ms,
        }
    }

    #[test]
    fn shared_doser_enforces_one_two_hour_window_and_quiet_hours_across_proativo_and_vigia() {
        let clock = FakeClock::at(2026, 12, 7, 9, 0);
        let mut broker = BrokerState::default();

        // 1) proativo releases a non-urgent promise at 09:00 -> opens & consumes the 2h group window.
        let mut store = temp_store("shared-doser");
        store.upsert(
            "5500000000001@s.whatsapp.net",
            "Ana Sintetica",
            vec![msg(
                "m1",
                true,
                "te envio o contrato hoje",
                clock.now_ms() - 60_000,
            )],
        );
        let mut p_state = ProativoState::default();
        let p_out = proativo_motor::tick(
            &store,
            &mut p_state,
            &mut broker.doser,
            &ProativoEnv {
                now_ms: clock.now_ms(),
                zone: TZ,
                quota: Status::Ok,
                proposals: None,
            },
        );
        assert_eq!(p_out.group.len(), 1, "proativo consumes the 09:00 window");

        // 2) 30 min later (09:30), vigia has a non-urgent watcher alert: held back by the SAME doser!
        clock.advance_min(30);
        let mut v_state = VigiaState::default();
        v_state.vigias.push(Vigia {
            id: "vg-1".into(),
            kind: VigiaKind::Quota,
            interval_min: 15,
            enabled: true,
            ..Vigia::default()
        });
        let mut readings = BTreeMap::new();
        readings.insert("vg-1".into(), Reading::Quota(Some(10.0)));
        let fontes = FakeFontes {
            readings,
            events: Vec::new(),
        };
        let v_held = vigia_motor::tick(
            &mut v_state,
            &mut broker.doser,
            &VigiaEnv {
                now_ms: clock.now_ms(),
                zone: TZ,
                quiet: QUIET,
            },
            &fontes,
        );
        assert!(
            v_held.released.is_empty(),
            "vigia non-urgent alert waits for the shared 2h window"
        );
        assert_eq!(v_state.pending.len(), 1);

        // 3) At 10:59 (1h59m after 09:00), still held.
        clock.advance_min(89);
        let v_still_held = vigia_motor::tick(
            &mut v_state,
            &mut broker.doser,
            &VigiaEnv {
                now_ms: clock.now_ms(),
                zone: TZ,
                quiet: QUIET,
            },
            &fontes,
        );
        assert!(v_still_held.released.is_empty());

        // 4) At 11:00 (2h after 09:00), vigia releases its queued alert.
        clock.advance_min(1);
        let v_released = vigia_motor::tick(
            &mut v_state,
            &mut broker.doser,
            &VigiaEnv {
                now_ms: clock.now_ms(),
                zone: TZ,
                quiet: QUIET,
            },
            &fontes,
        );
        assert_eq!(v_released.released.len(), 1);
        assert_eq!(v_released.released[0].what, What::Alert);

        // 5) Quiet hours (22:30): neither proativo nor vigia releases anything through the shared doser.
        let night = FakeClock::at(2026, 12, 7, 22, 30);
        let mut quiet_v_state = VigiaState {
            summary_on: true,
            ..VigiaState::default()
        };
        let v_night = vigia_motor::tick(
            &mut quiet_v_state,
            &mut broker.doser,
            &VigiaEnv {
                now_ms: night.now_ms(),
                zone: TZ,
                quiet: QUIET,
            },
            &FakeFontes {
                readings: BTreeMap::new(),
                events: Vec::new(),
            },
        );
        assert!(v_night.released.is_empty());
    }

    #[test]
    fn active_fala_caladas_blocks_island_toast_and_self_chat_for_muted_category() {
        let clock = FakeClock::at(2026, 12, 10, 10, 0);
        let now = clock.now_ms();
        let mut caladas = BTreeMap::new();
        caladas.insert("conversa".into(), now + 7 * 86_400_000);
        caladas.insert("compromisso".into(), now + 7 * 86_400_000);

        // Test across all surface availability combinations (Island, SelfChat, Toast).
        for avail in [
            SurfaceAvailability {
                island_available: true,
                toast_available: true,
                self_chat_enabled: true,
            },
            SurfaceAvailability {
                island_available: false,
                toast_available: true,
                self_chat_enabled: true,
            },
            SurfaceAvailability {
                island_available: false,
                toast_available: true,
                self_chat_enabled: false,
            },
        ] {
            // Muted "conversa" blocks waiting-only proativo alert on every surface.
            let p = plan_proativo(2, 0, &caladas, now, avail);
            assert!(p.is_empty(), "muted conversa must block {avail:?}");

            // Non-muted "others" still passes, with waiting stripped to 0.
            let p_mixed = plan_proativo(2, 1, &caladas, now, avail);
            assert_eq!(p_mixed.waiting, 0);
            assert_eq!(p_mixed.others, 1);
            assert!(p_mixed.surface.is_some());

            // Muted "compromisso" blocks Before meeting alert on every surface.
            let broker = BrokerState::default();
            let v = plan_vigia(
                &broker,
                &[pend("b1", What::Before, "ev-1", now, now + 1_800_000)],
                &caladas,
                now,
                TZ,
                avail,
            );
            assert!(v.is_empty(), "muted compromisso must block {avail:?}");
            assert!(!broker.meeting_delivered("ev-1"));
        }

        // Once the 7-day mute expires, alerts flow again.
        let after_mute = now + 7 * 86_400_000 + 1;
        let avail = SurfaceAvailability {
            island_available: true,
            toast_available: true,
            self_chat_enabled: false,
        };
        let p_after = plan_proativo(1, 0, &caladas, after_mute, avail);
        assert_eq!(p_after.surface, Some(Surface::Island));
        assert_eq!(p_after.waiting, 1);

        let broker = BrokerState::default();
        let v_after = plan_vigia(
            &broker,
            &[pend(
                "b1",
                What::Before,
                "ev-1",
                after_mute,
                after_mute + 1_800_000,
            )],
            &caladas,
            after_mute,
            TZ,
            avail,
        );
        assert_eq!(v_after.surface, Some(Surface::Island));
        assert_eq!(v_after.befores.len(), 1);
    }

    #[test]
    fn broker_deduplicates_multi_surface_fanout_to_a_single_surface() {
        let now = FakeClock::at(2026, 12, 10, 8, 0).now_ms();
        let empty = BTreeMap::new();

        // All 3 surfaces available: proativo picks Island only; vigia picks SelfChat only.
        let all = SurfaceAvailability {
            island_available: true,
            toast_available: true,
            self_chat_enabled: true,
        };
        assert_eq!(
            plan_proativo(1, 0, &empty, now, all).surface,
            Some(Surface::Island)
        );
        let broker = BrokerState::default();
        let v_all = plan_vigia(
            &broker,
            &[pend("s1", What::Summary, "resumo", now, 0)],
            &empty,
            now,
            TZ,
            all,
        );
        assert_eq!(v_all.surface, Some(Surface::SelfChat));

        // Self-chat off, Island + Toast on: vigia picks Island only (no Toast duplicate).
        let no_chat = SurfaceAvailability {
            island_available: true,
            toast_available: true,
            self_chat_enabled: false,
        };
        let broker2 = BrokerState::default();
        let v_island = plan_vigia(
            &broker2,
            &[pend("s1", What::Summary, "resumo", now, 0)],
            &empty,
            now,
            TZ,
            no_chat,
        );
        assert_eq!(v_island.surface, Some(Surface::Island));

        // Only Toast available: falls back cleanly to Toast.
        let only_toast = SurfaceAvailability {
            island_available: false,
            toast_available: true,
            self_chat_enabled: false,
        };
        assert_eq!(
            plan_proativo(1, 0, &empty, now, only_toast).surface,
            Some(Surface::Toast)
        );
        let broker3 = BrokerState::default();
        let v_toast = plan_vigia(
            &broker3,
            &[pend("s1", What::Summary, "resumo", now, 0)],
            &empty,
            now,
            TZ,
            only_toast,
        );
        assert_eq!(v_toast.surface, Some(Surface::Toast));
    }

    #[test]
    fn daily_briefing_and_meeting_deliveries_are_tracked_only_after_confirmation() {
        let now = FakeClock::at(2026, 12, 10, 8, 0).now_ms();
        let day = day_string(now, TZ);
        let empty = BTreeMap::new();
        let avail = SurfaceAvailability {
            island_available: true,
            toast_available: true,
            self_chat_enabled: true,
        };

        // 1) Planning alone NEVER marks briefing or meeting as delivered (e.g. Wi-Fi offline fails send).
        let mut broker = BrokerState::default();
        let first = plan_vigia(
            &broker,
            &[pend("s1", What::Summary, "resumo", now, 0)],
            &empty,
            now,
            TZ,
            avail,
        );
        assert!(first.deliver_summary);
        assert!(
            !broker.briefing_delivered(&day),
            "planejar sem confirmar envio não grava entrega"
        );

        // Retry still plans the summary while delivery was not confirmed.
        let retry = plan_vigia(
            &broker,
            &[pend("s1", What::Summary, "resumo", now + 60_000, 0)],
            &empty,
            now + 60_000,
            TZ,
            avail,
        );
        assert!(retry.deliver_summary);

        // 2) Confirming delivery records today so Falas.checkBomDia and subsequent ticks skip it.
        assert!(commit_vigia_delivery(&mut broker, &day, true, &[]));
        assert!(broker.briefing_delivered(&day));

        // Second summary on the same day is suppressed.
        let second = plan_vigia(
            &broker,
            &[pend("s2", What::Summary, "resumo", now + 120_000, 0)],
            &empty,
            now + 120_000,
            TZ,
            avail,
        );
        assert!(second.is_empty());

        // 3) Meeting delivered by vigia (30 min before) is marked only after confirmation.
        let ev_key = hash_id("ev", "google-evt-42");
        let m1 = plan_vigia(
            &broker,
            &[pend("b1", What::Before, &ev_key, now, now + 1_800_000)],
            &empty,
            now,
            TZ,
            avail,
        );
        assert_eq!(m1.befores.len(), 1);
        assert!(!broker.meeting_delivered(&ev_key));

        assert!(commit_vigia_delivery(
            &mut broker,
            &day,
            false,
            std::slice::from_ref(&ev_key),
        ));
        assert!(broker.meeting_delivered(&ev_key));

        // Repeating the same meeting key is suppressed.
        let m2 = plan_vigia(
            &broker,
            &[pend(
                "b2",
                What::Before,
                &ev_key,
                now + 60_000,
                now + 1_800_000,
            )],
            &empty,
            now + 60_000,
            TZ,
            avail,
        );
        assert!(m2.is_empty());

        // Persistence round-trip keeps only date and opaque hashes.
        let dir = std::env::temp_dir().join(format!("lumen-broker-io-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        assert!(save_to(&dir, &broker));
        let loaded = load_from(&dir);
        assert!(loaded.briefing_delivered(&day));
        assert!(loaded.meeting_delivered(&ev_key));
        let raw = std::fs::read_to_string(dir.join(FILE_NAME)).unwrap();
        assert!(!raw.contains("google-evt-42"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn hidden_or_fullscreen_island_falls_back_to_self_chat_and_toast() {
        assert!(island_is_available(true, false, false));
        assert!(!island_is_available(false, false, false));
        assert!(!island_is_available(true, true, false));
        assert!(!island_is_available(true, false, true));

        // Island hidden by fullscreen: proativo falls back to SelfChat, then Toast.
        let avail_fullscreen_with_chat = SurfaceAvailability {
            island_available: island_is_available(true, false, true),
            toast_available: true,
            self_chat_enabled: true,
        };
        assert_eq!(
            pick_proativo_surface(avail_fullscreen_with_chat),
            Some(Surface::SelfChat)
        );

        let avail_fullscreen_no_chat = SurfaceAvailability {
            island_available: island_is_available(true, false, true),
            toast_available: true,
            self_chat_enabled: false,
        };
        assert_eq!(
            pick_proativo_surface(avail_fullscreen_no_chat),
            Some(Surface::Toast)
        );
        assert_eq!(
            pick_vigia_surface(avail_fullscreen_no_chat),
            Some(Surface::Toast)
        );
    }

    #[test]
    fn direct_surface_enforces_pause_quiet_hours_and_single_surface() {
        let both = SurfaceAvailability {
            island_available: true,
            toast_available: true,
            self_chat_enabled: true,
        };
        // Normal: Island only (never Toast at the same time).
        assert_eq!(
            pick_direct_surface(both, false, false),
            Some(Surface::Island)
        );
        // Paused or quiet hours: suppressed completely.
        assert_eq!(pick_direct_surface(both, true, false), None);
        assert_eq!(pick_direct_surface(both, false, true), None);
        assert_eq!(pick_direct_surface(both, true, true), None);

        // Island hidden/fullscreen: falls back to Toast.
        let hidden = SurfaceAvailability {
            island_available: false,
            toast_available: true,
            self_chat_enabled: true,
        };
        assert_eq!(
            pick_direct_surface(hidden, false, false),
            Some(Surface::Toast)
        );
        assert_eq!(pick_direct_surface(hidden, false, true), None);
    }

    #[test]
    fn island_notice_serializes_source_in_camel_case_with_counts() {
        let proativo = IslandNotice {
            waiting: 2,
            others: 1,
            source: IslandNoticeSource::Proativo,
        };
        let proativo_json = serde_json::to_value(proativo).unwrap();
        assert_eq!(
            proativo_json,
            serde_json::json!({
                "waiting": 2,
                "others": 1,
                "source": "proativo",
            })
        );

        let vigia = IslandNotice {
            waiting: 0,
            others: 3,
            source: IslandNoticeSource::Vigia,
        };
        let vigia_json = serde_json::to_value(vigia).unwrap();
        assert_eq!(
            vigia_json,
            serde_json::json!({
                "waiting": 0,
                "others": 3,
                "source": "vigia",
            })
        );
    }
}
