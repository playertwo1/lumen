use std::collections::HashMap;
use std::ffi::c_void;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use tauri::{AppHandle, Emitter};
use windows::core::{implement, w, IUnknown, Interface, Ref, BOOL, GUID, HSTRING, PCWSTR};
use windows::Data::Xml::Dom::XmlDocument;
use windows::Foundation::{DateTime, IReference, PropertyValue, TypedEventHandler};
use windows::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_SUCCESS};
use windows::Win32::Storage::EnhancedStorage::{
    PKEY_AppUserModel_ID, PKEY_AppUserModel_ToastActivatorCLSID,
};
use windows::Win32::System::Com::StructuredStorage::InitPropVariantFromCLSID;
use windows::Win32::System::Com::{
    CoCreateInstance, CoRegisterClassObject, CoRevokeClassObject, IClassFactory,
    IClassFactory_Impl, IPersistFile, CLSCTX_INPROC_SERVER, CLSCTX_LOCAL_SERVER,
    REGCLS_MULTIPLEUSE, STGM_READWRITE,
};
use windows::Win32::System::Registry::*;
use windows::Win32::System::WinRT::{RoInitialize, RoUninitialize, RO_INIT_MULTITHREADED};
use windows::Win32::UI::Notifications::{
    INotificationActivationCallback, INotificationActivationCallback_Impl,
    NOTIFICATION_USER_INPUT_DATA,
};
use windows::Win32::UI::Shell::{
    IShellLinkW, PropertiesSystem::IPropertyStore, SetCurrentProcessExplicitAppUserModelID,
    ShellLink,
};
use windows::UI::Notifications::{
    ToastDismissalReason, ToastDismissedEventArgs, ToastNotification, ToastNotificationManager,
    ToastNotifier,
};

use crate::proativo::politica::{AlertType, Outcome};

// Keep these IDs stable so Windows retains the user's toast permission.
const AUMID: &str = "fr.louisraille.coucou";
const AUMID_KEY: &str = "Software\\Classes\\AppUserModelId\\fr.louisraille.coucou";
const GROUP: &str = "permission";
const TASK_GROUP: &str = "task";
const PLAN_GROUP: &str = "plan_quota";
const AVISO_GROUP: &str = "aviso";
const TOAST_LIFETIME: Duration = Duration::from_secs(30);
const TASK_TOAST_LIFETIME: Duration = Duration::from_secs(60 * 60 * 12);
const PLAN_TOAST_LIFETIME: Duration = Duration::from_secs(60 * 60 * 6);
const AVISO_TOAST_LIFETIME: Duration = Duration::from_secs(60 * 60 * 6);
const CLSID: GUID = GUID::from_u128(0x5a0c5efa_c98f_4fa4_a337_012f9685bed3);
const CLSID_TEXT: &str = "{5A0C5EFA-C98F-4FA4-A337-012F9685BED3}";

static NEXT_TOKEN: AtomicU32 = AtomicU32::new(1);

#[derive(Clone)]
struct Action {
    request_id: String,
    session_id: String,
    agent_id: String,
    expires_at: Instant,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum ActionKind {
    Review,
    Deny,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum TaskToastAction {
    Snooze,
    Complete,
    Open,
}

#[derive(Clone)]
struct TaskActionEntry {
    task_id: String,
    expires_at: Instant,
}

#[derive(Clone)]
struct PlanAlertEntry {
    provider: String,
    window_key: String,
    expires_at: Instant,
}

#[derive(Clone)]
struct AvisoEntry {
    page: &'static str,
    policy_targets: Vec<(AlertType, Option<String>)>,
    expires_at: Instant,
}

enum Command {
    ShowAviso {
        title: String,
        body: String,
        page: &'static str,
        policy_targets: Vec<(AlertType, Option<String>)>,
    },
    DismissAviso {
        token: String,
    },
    Show {
        request_id: String,
        session_id: String,
        agent_id: String,
        lifetime: Duration,
    },
    Clear(String),
    ShowTask {
        task_id: String,
        title: String,
        subtitle: String,
    },
    ClearTask(String),
    ShowPlanAlert {
        provider: String,
        window_key: String,
        title: String,
        body: String,
    },
    Activate {
        app_id: String,
        args: String,
    },
    Stop(Sender<()>),
}

#[derive(Clone)]
pub struct PermissionToasts {
    tx: Sender<Command>,
    available: Arc<AtomicBool>,
}

impl PermissionToasts {
    pub fn is_available(&self) -> bool {
        self.available.load(Ordering::Relaxed)
    }
}

pub fn start(app: AppHandle) -> PermissionToasts {
    let (tx, rx) = mpsc::channel();
    let worker_tx = tx.clone();
    let available = Arc::new(AtomicBool::new(false));
    let worker_avail = available.clone();
    if let Err(err) = thread::Builder::new()
        .name("coucou-permission-toasts".into())
        .spawn(move || {
            if let Err(err) = run(app, rx, worker_tx, worker_avail) {
                crate::log::line(format!("permission notifications unavailable: {err}"));
            }
        })
    {
        crate::log::line(format!(
            "permission notifications worker could not start: {err}"
        ));
    }
    PermissionToasts { tx, available }
}

pub fn show(
    app: &AppHandle,
    toasts: &PermissionToasts,
    request_id: String,
    session_id: String,
    agent_id: String,
    was_hidden: bool,
) -> bool {
    if !was_hidden || request_id.is_empty() || session_id.is_empty() || agent_id.is_empty() {
        return false;
    }
    let Some(lifetime) = crate::pipe::remaining(app, &request_id) else {
        return false;
    };
    toasts
        .tx
        .send(Command::Show {
            request_id,
            session_id,
            agent_id,
            lifetime,
        })
        .is_ok()
}

pub fn show_task_reminder(
    toasts: &PermissionToasts,
    task_id: String,
    title: String,
    subtitle: String,
) -> bool {
    if !toasts.is_available() || task_id.trim().is_empty() || title.trim().is_empty() {
        return false;
    }
    toasts
        .tx
        .send(Command::ShowTask {
            task_id,
            title,
            subtitle,
        })
        .is_ok()
}

pub fn clear_task_reminder(toasts: &PermissionToasts, task_id: &str) {
    let _ = toasts.tx.send(Command::ClearTask(task_id.to_owned()));
}

pub fn show_plan_alert(
    toasts: &PermissionToasts,
    provider: String,
    window_key: String,
    title: String,
    body: String,
) -> bool {
    if !toasts.is_available()
        || provider.trim().is_empty()
        || window_key.trim().is_empty()
        || title.trim().is_empty()
    {
        return false;
    }
    toasts
        .tx
        .send(Command::ShowPlanAlert {
            provider,
            window_key,
            title,
            body,
        })
        .is_ok()
}

/// J6.6: o aviso pró-ativo do Lumen. O texto é sempre genérico (nunca nome nem texto de conversa);
/// o clique abre a página "Avisos" do Hub. Um aviso novo troca o anterior na Central de Ações.
#[allow(dead_code)]
pub fn show_aviso(toasts: &PermissionToasts, title: String, body: String) -> bool {
    show_aviso_page_with_targets(toasts, title, body, "avisos", Vec::new())
}

/// Variante de `show_aviso` que associa alvos opacos de `PolicyState` para registrar cliques e
/// dispensas do Toast no registro local.
pub fn show_aviso_with_targets(
    toasts: &PermissionToasts,
    title: String,
    body: String,
    policy_targets: Vec<(AlertType, Option<String>)>,
) -> bool {
    show_aviso_page_with_targets(toasts, title, body, "avisos", policy_targets)
}

/// Aviso genérico que abre uma página específica do Hub (ex.: `"vigia"` para resumo e vigias).
#[allow(dead_code)]
pub fn show_aviso_page(
    toasts: &PermissionToasts,
    title: String,
    body: String,
    page: &'static str,
) -> bool {
    show_aviso_page_with_targets(toasts, title, body, page, Vec::new())
}

/// Aviso genérico que abre uma página específica do Hub e associa alvos opacos de `PolicyState`
/// para registrar cliques (`Clicou`) e dispensas pelo usuário (`Dispensou`).
pub fn show_aviso_page_with_targets(
    toasts: &PermissionToasts,
    title: String,
    body: String,
    page: &'static str,
    policy_targets: Vec<(AlertType, Option<String>)>,
) -> bool {
    if !toasts.is_available() || title.trim().is_empty() || body.trim().is_empty() {
        return false;
    }
    toasts
        .tx
        .send(Command::ShowAviso {
            title,
            body,
            page,
            policy_targets,
        })
        .is_ok()
}

pub fn clear(toasts: &PermissionToasts, request_id: &str) {
    let _ = toasts.tx.send(Command::Clear(request_id.to_owned()));
}

pub fn clear_all(toasts: &PermissionToasts) {
    let _ = toasts.tx.send(Command::Clear(String::new()));
}

pub fn shutdown(toasts: &PermissionToasts) {
    let (tx, rx) = mpsc::channel();
    if toasts.tx.send(Command::Stop(tx)).is_ok() && rx.recv_timeout(Duration::from_secs(2)).is_err()
    {
        crate::log::line("permission notifications did not stop within two seconds");
    }
}

pub fn set_process_app_id() -> windows::core::Result<()> {
    unsafe { SetCurrentProcessExplicitAppUserModelID(w!("fr.louisraille.coucou")) }
}

fn run(
    app: AppHandle,
    rx: Receiver<Command>,
    tx: Sender<Command>,
    available: Arc<AtomicBool>,
) -> windows::core::Result<()> {
    unsafe { RoInitialize(RO_INIT_MULTITHREADED)? };
    let _apartment = Apartment;
    register_identity()?;
    let dismiss_tx = tx.clone();
    let registration = Registration::new(tx)?;
    let notifier = ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(AUMID))?;
    available.store(true, Ordering::Relaxed);
    let mut active: HashMap<String, Action> = HashMap::new();
    let mut active_tasks: HashMap<String, TaskActionEntry> = HashMap::new();
    let mut active_plans: HashMap<String, PlanAlertEntry> = HashMap::new();
    let mut active_avisos: HashMap<String, AvisoEntry> = HashMap::new();

    let stopped = loop {
        match rx.recv_timeout(Duration::from_secs(1)) {
            Ok(Command::ShowAviso {
                title,
                body,
                page,
                policy_targets,
            }) => {
                let stale: Vec<_> = active_avisos.keys().cloned().collect();
                for token in stale {
                    remove_aviso_toast(&mut active_avisos, &token);
                }
                if let Err(err) = show_aviso_toast(
                    &notifier,
                    &dismiss_tx,
                    &mut active_avisos,
                    &title,
                    &body,
                    page,
                    policy_targets,
                ) {
                    crate::log::line(format!("aviso toast could not be shown: {err}"));
                }
            }
            Ok(Command::DismissAviso { token }) => {
                if let Some(entry) = take_aviso_entry(&mut active_avisos, &token, Instant::now()) {
                    remove_aviso_history(&token);
                    crate::proativo::broker::record_toast_outcome(
                        &entry.policy_targets,
                        Outcome::Dispensou,
                    );
                }
            }
            Ok(Command::Show {
                request_id,
                session_id,
                agent_id,
                lifetime,
            }) => {
                if let Err(err) = show_toast(
                    &app,
                    &notifier,
                    &mut active,
                    request_id,
                    session_id,
                    agent_id,
                    lifetime,
                ) {
                    crate::log::line(format!("permission toast could not be shown: {err}"));
                }
            }
            Ok(Command::Clear(request_id)) => {
                let tokens: Vec<_> = active
                    .iter()
                    .filter(|(_, action)| request_id.is_empty() || action.request_id == request_id)
                    .map(|(token, _)| token.clone())
                    .collect();
                for token in tokens {
                    remove_toast(&mut active, &token);
                }
            }
            Ok(Command::ShowTask {
                task_id,
                title,
                subtitle,
            }) => {
                // Substitui qualquer toast pendente da mesma tarefa para não empilhar na Central de Ações.
                let stale: Vec<_> = active_tasks
                    .iter()
                    .filter(|(_, entry)| entry.task_id == task_id)
                    .map(|(token, _)| token.clone())
                    .collect();
                for token in stale {
                    remove_task_toast(&mut active_tasks, &token);
                }
                if let Err(err) =
                    show_task_toast(&notifier, &mut active_tasks, task_id, &title, &subtitle)
                {
                    crate::log::line(format!("task reminder toast could not be shown: {err}"));
                }
            }
            Ok(Command::ClearTask(task_id)) => {
                let tokens: Vec<_> = active_tasks
                    .iter()
                    .filter(|(_, entry)| task_id.is_empty() || entry.task_id == task_id)
                    .map(|(token, _)| token.clone())
                    .collect();
                for token in tokens {
                    remove_task_toast(&mut active_tasks, &token);
                }
            }
            Ok(Command::ShowPlanAlert {
                provider,
                window_key,
                title,
                body,
            }) => {
                // Substitui qualquer toast anterior da mesma janela/provedor na Central de Ações.
                let stale: Vec<_> = active_plans
                    .iter()
                    .filter(|(_, entry)| {
                        entry.provider == provider && entry.window_key == window_key
                    })
                    .map(|(token, _)| token.clone())
                    .collect();
                for token in stale {
                    remove_plan_toast(&mut active_plans, &token);
                }
                if let Err(err) = show_plan_toast(
                    &notifier,
                    &mut active_plans,
                    provider,
                    window_key,
                    &title,
                    &body,
                ) {
                    crate::log::line(format!("plan alert toast could not be shown: {err}"));
                }
            }
            Ok(Command::Activate { app_id, args }) => {
                activate(
                    &app,
                    &mut active,
                    &mut active_tasks,
                    &mut active_plans,
                    &mut active_avisos,
                    &app_id,
                    &args,
                );
            }
            Ok(Command::Stop(done)) => break Some(done),
            Err(RecvTimeoutError::Disconnected) => break None,
            Err(RecvTimeoutError::Timeout) => {}
        }

        let expired: Vec<_> = active
            .iter()
            .filter(|(_, action)| action.expires_at <= Instant::now())
            .map(|(token, _)| token.clone())
            .collect();
        for token in expired {
            remove_toast(&mut active, &token);
        }
        let expired_tasks: Vec<_> = active_tasks
            .iter()
            .filter(|(_, entry)| entry.expires_at <= Instant::now())
            .map(|(token, _)| token.clone())
            .collect();
        for token in expired_tasks {
            remove_task_toast(&mut active_tasks, &token);
        }
        let expired_plans: Vec<_> = active_plans
            .iter()
            .filter(|(_, entry)| entry.expires_at <= Instant::now())
            .map(|(token, _)| token.clone())
            .collect();
        for token in expired_plans {
            remove_plan_toast(&mut active_plans, &token);
        }
        let expired_avisos: Vec<_> = active_avisos
            .iter()
            .filter(|(_, entry)| entry.expires_at <= Instant::now())
            .map(|(token, _)| token.clone())
            .collect();
        for token in expired_avisos {
            remove_aviso_toast(&mut active_avisos, &token);
        }
    };

    available.store(false, Ordering::Relaxed);
    for token in active.keys().cloned().collect::<Vec<_>>() {
        remove_toast(&mut active, &token);
    }
    for token in active_tasks.keys().cloned().collect::<Vec<_>>() {
        remove_task_toast(&mut active_tasks, &token);
    }
    for token in active_plans.keys().cloned().collect::<Vec<_>>() {
        remove_plan_toast(&mut active_plans, &token);
    }
    for token in active_avisos.keys().cloned().collect::<Vec<_>>() {
        remove_aviso_toast(&mut active_avisos, &token);
    }
    drop(registration);
    if let Some(done) = stopped {
        let _ = done.send(());
    }
    Ok(())
}

fn show_toast(
    app: &AppHandle,
    notifier: &ToastNotifier,
    active: &mut HashMap<String, Action>,
    request_id: String,
    session_id: String,
    agent_id: String,
    remaining: Duration,
) -> windows::core::Result<()> {
    let Some(actual_remaining) = crate::pipe::remaining(app, &request_id) else {
        return Ok(());
    };
    let lifetime = remaining.min(actual_remaining).min(TOAST_LIFETIME);
    if lifetime.is_zero() {
        return Ok(());
    }
    let token = format!(
        "{:08x}{:08x}",
        std::process::id(),
        NEXT_TOKEN.fetch_add(1, Ordering::Relaxed)
    );
    let title = xml_escape(&crate::i18n::t("Permission request"));
    let body = xml_escape(&crate::i18n::t("Review this permission in Coucou."));
    let allow = xml_escape(&crate::i18n::t("Allow"));
    let deny = xml_escape(&crate::i18n::t("Deny"));
    let xml = format!(
        r#"<toast launch="{token}:open"><visual><binding template="ToastGeneric"><text>{title}</text><text>{body}</text></binding></visual><actions><action content="{allow}" arguments="{token}:allow" activationType="foreground"/><action content="{deny}" arguments="{token}:deny" activationType="foreground"/></actions><audio silent="true"/></toast>"#
    );
    let document = XmlDocument::new()?;
    document.LoadXml(&HSTRING::from(xml))?;
    let toast = ToastNotification::CreateToastNotification(&document)?;
    toast.SetTag(&HSTRING::from(&token))?;
    toast.SetGroup(&HSTRING::from(GROUP))?;
    let expiry = SystemTime::now() + lifetime;
    let date = DateTime {
        UniversalTime: (expiry
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos()
            / 100) as i64
            + 116_444_736_000_000_000,
    };
    toast
        .SetExpirationTime(&PropertyValue::CreateDateTime(date)?.cast::<IReference<DateTime>>()?)?;
    notifier.Show(&toast)?;
    active.insert(
        token,
        Action {
            request_id,
            session_id,
            agent_id,
            expires_at: Instant::now() + lifetime,
        },
    );
    Ok(())
}

fn build_task_toast_xml(token: &str, title: &str, subtitle: &str) -> String {
    let title = xml_escape(title);
    let body = xml_escape(subtitle);
    format!(
        r#"<toast launch="task:{token}:open"><visual><binding template="ToastGeneric"><text>{title}</text><text>{body}</text></binding></visual><actions><action content="Adiar" arguments="task:{token}:snooze" activationType="foreground"/><action content="Concluir" arguments="task:{token}:complete" activationType="foreground"/><action content="Abrir" arguments="task:{token}:open" activationType="foreground"/></actions></toast>"#
    )
}

fn show_task_toast(
    notifier: &ToastNotifier,
    active_tasks: &mut HashMap<String, TaskActionEntry>,
    task_id: String,
    title: &str,
    subtitle: &str,
) -> windows::core::Result<()> {
    let token = format!(
        "{:08x}{:08x}",
        std::process::id(),
        NEXT_TOKEN.fetch_add(1, Ordering::Relaxed)
    );
    let xml = build_task_toast_xml(&token, title, subtitle);
    let document = XmlDocument::new()?;
    document.LoadXml(&HSTRING::from(xml))?;
    let toast = ToastNotification::CreateToastNotification(&document)?;
    toast.SetTag(&HSTRING::from(&token))?;
    toast.SetGroup(&HSTRING::from(TASK_GROUP))?;
    let expiry = SystemTime::now() + TASK_TOAST_LIFETIME;
    let date = DateTime {
        UniversalTime: (expiry
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos()
            / 100) as i64
            + 116_444_736_000_000_000,
    };
    toast
        .SetExpirationTime(&PropertyValue::CreateDateTime(date)?.cast::<IReference<DateTime>>()?)?;
    notifier.Show(&toast)?;
    active_tasks.insert(
        token,
        TaskActionEntry {
            task_id,
            expires_at: Instant::now() + TASK_TOAST_LIFETIME,
        },
    );
    Ok(())
}

fn build_plan_toast_xml(token: &str, title: &str, body: &str) -> String {
    let title = xml_escape(title);
    let body = xml_escape(body);
    format!(
        r#"<toast launch="plan:{token}:open"><visual><binding template="ToastGeneric"><text>{title}</text><text>{body}</text></binding></visual><audio silent="true"/></toast>"#
    )
}

fn show_plan_toast(
    notifier: &ToastNotifier,
    active_plans: &mut HashMap<String, PlanAlertEntry>,
    provider: String,
    window_key: String,
    title: &str,
    body: &str,
) -> windows::core::Result<()> {
    let token = format!(
        "{:08x}{:08x}",
        std::process::id(),
        NEXT_TOKEN.fetch_add(1, Ordering::Relaxed)
    );
    let xml = build_plan_toast_xml(&token, title, body);
    let document = XmlDocument::new()?;
    document.LoadXml(&HSTRING::from(xml))?;
    let toast = ToastNotification::CreateToastNotification(&document)?;
    toast.SetTag(&HSTRING::from(&token))?;
    toast.SetGroup(&HSTRING::from(PLAN_GROUP))?;
    let expiry = SystemTime::now() + PLAN_TOAST_LIFETIME;
    let date = DateTime {
        UniversalTime: (expiry
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos()
            / 100) as i64
            + 116_444_736_000_000_000,
    };
    toast
        .SetExpirationTime(&PropertyValue::CreateDateTime(date)?.cast::<IReference<DateTime>>()?)?;
    notifier.Show(&toast)?;
    active_plans.insert(
        token,
        PlanAlertEntry {
            provider,
            window_key,
            expires_at: Instant::now() + PLAN_TOAST_LIFETIME,
        },
    );
    Ok(())
}

fn build_aviso_toast_xml(token: &str, title: &str, body: &str) -> String {
    let title = xml_escape(title);
    let body = xml_escape(body);
    format!(
        r#"<toast launch="aviso:{token}:open"><visual><binding template="ToastGeneric"><text>{title}</text><text>{body}</text></binding></visual><audio silent="true"/></toast>"#
    )
}

fn show_aviso_toast(
    notifier: &ToastNotifier,
    dismiss_tx: &Sender<Command>,
    active_avisos: &mut HashMap<String, AvisoEntry>,
    title: &str,
    body: &str,
    page: &'static str,
    policy_targets: Vec<(AlertType, Option<String>)>,
) -> windows::core::Result<()> {
    let token = format!(
        "{:08x}{:08x}",
        std::process::id(),
        NEXT_TOKEN.fetch_add(1, Ordering::Relaxed)
    );
    let xml = build_aviso_toast_xml(&token, title, body);
    let document = XmlDocument::new()?;
    document.LoadXml(&HSTRING::from(xml))?;
    let toast = ToastNotification::CreateToastNotification(&document)?;
    toast.SetTag(&HSTRING::from(&token))?;
    toast.SetGroup(&HSTRING::from(AVISO_GROUP))?;
    let expiry = SystemTime::now() + AVISO_TOAST_LIFETIME;
    let date = DateTime {
        UniversalTime: (expiry
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos()
            / 100) as i64
            + 116_444_736_000_000_000,
    };
    toast
        .SetExpirationTime(&PropertyValue::CreateDateTime(date)?.cast::<IReference<DateTime>>()?)?;
    let dismiss_token = token.clone();
    let dismiss_sender = dismiss_tx.clone();
    let _ = toast.Dismissed(&TypedEventHandler::<
        ToastNotification,
        ToastDismissedEventArgs,
    >::new(
        move |_, args: Ref<'_, ToastDismissedEventArgs>| {
            if let Some(args) = args.as_ref() {
                if matches!(args.Reason(), Ok(ToastDismissalReason::UserCanceled)) {
                    let _ = dismiss_sender.send(Command::DismissAviso {
                        token: dismiss_token.clone(),
                    });
                }
            }
            Ok(())
        },
    ));
    notifier.Show(&toast)?;
    active_avisos.insert(
        token,
        AvisoEntry {
            page,
            policy_targets,
            expires_at: Instant::now() + AVISO_TOAST_LIFETIME,
        },
    );
    Ok(())
}

fn remove_aviso_toast(active_avisos: &mut HashMap<String, AvisoEntry>, token: &str) {
    active_avisos.remove(token);
    remove_aviso_history(token);
}

fn remove_aviso_history(token: &str) {
    if let Ok(history) = ToastNotificationManager::History() {
        let _ = history.RemoveGroupedTagWithId(
            &HSTRING::from(token),
            &HSTRING::from(AVISO_GROUP),
            &HSTRING::from(AUMID),
        );
    }
}

/// O clique ou dispensa no toast de aviso vale uma vez, só com o token atual e dentro da validade.
fn take_aviso_entry(
    active_avisos: &mut HashMap<String, AvisoEntry>,
    token: &str,
    now: Instant,
) -> Option<AvisoEntry> {
    active_avisos
        .remove(token)
        .filter(|entry| entry.expires_at > now)
}

#[cfg(test)]
fn take_aviso(
    active_avisos: &mut HashMap<String, AvisoEntry>,
    token: &str,
    now: Instant,
) -> Option<&'static str> {
    take_aviso_entry(active_avisos, token, now).map(|entry| entry.page)
}

fn activate(
    app: &AppHandle,
    active: &mut HashMap<String, Action>,
    active_tasks: &mut HashMap<String, TaskActionEntry>,
    active_plans: &mut HashMap<String, PlanAlertEntry>,
    active_avisos: &mut HashMap<String, AvisoEntry>,
    app_id: &str,
    args: &str,
) {
    if let Some(token) = parse_aviso_activation(app_id, args) {
        let entry = take_aviso_entry(active_avisos, token, Instant::now());
        remove_aviso_history(token);
        if let Some(entry) = entry {
            crate::proativo::broker::record_toast_outcome(&entry.policy_targets, Outcome::Clicou);
            crate::show_hub(app, Some(entry.page));
        }
        return;
    }

    if let Some((token, task_action)) = parse_task_activation(app_id, args) {
        let Some(entry) = active_tasks.remove(token) else {
            remove_task_history(token);
            return;
        };
        remove_task_history(token);
        if entry.expires_at > Instant::now() {
            crate::tasks::handle_toast_action(app, &entry.task_id, task_action);
        }
        return;
    }

    if let Some(token) = parse_plan_activation(app_id, args) {
        let Some(entry) = active_plans.remove(token) else {
            remove_plan_history(token);
            return;
        };
        remove_plan_history(token);
        if entry.expires_at > Instant::now() {
            let _ = app.emit_to("island", "plan-toast-open", &entry.provider);
        }
        return;
    }

    let Some((token, action)) = parse_activation(app_id, args) else {
        return;
    };
    let decision = decide_permission(active, token, action, Instant::now(), &|id| {
        crate::pipe::remaining(app, id).is_some()
    });
    remove_history(token);
    match decision {
        Some(PermissionDecision::Open(request_id)) => {
            // The summary is intentionally generic; an Allow click opens the full card for review.
            let _ = app.emit_to("island", "permission-toast-open", &request_id);
        }
        Some(PermissionDecision::Deny(request_id)) => {
            crate::resolve_approval(app, &request_id, "deny");
        }
        None => {}
    }
}

/// O que um clique no toast de permissão decide (J6.7). Só `Deny` decide o pedido, e só aquele; um
/// clique em Permitir apenas abre o cartão completo dele para revisão. Fechar o toast ou deixá-lo
/// expirar não chega aqui (não há ativação) e não decide nada.
#[derive(Debug, PartialEq, Eq)]
enum PermissionDecision {
    Open(String),
    Deny(String),
}

/// A decisão de uma ativação: o token precisa ser o de um toast vivo (e vale uma vez), e o pedido
/// ainda precisa estar pendente (`pending`). Outro pedido aberto ao mesmo tempo não é tocado.
fn decide_permission(
    active: &mut HashMap<String, Action>,
    token: &str,
    action: ActionKind,
    now: Instant,
    pending: &dyn Fn(&str) -> bool,
) -> Option<PermissionDecision> {
    let entry = take_action(active, token, now)?;
    if !pending(&entry.request_id) {
        return None;
    }
    let _request_context = (&entry.session_id, &entry.agent_id);
    Some(match action {
        ActionKind::Review => PermissionDecision::Open(entry.request_id),
        ActionKind::Deny => PermissionDecision::Deny(entry.request_id),
    })
}

fn take_action(active: &mut HashMap<String, Action>, token: &str, now: Instant) -> Option<Action> {
    let action = active.remove(token)?;
    (action.expires_at > now).then_some(action)
}

fn parse_activation<'a>(app_id: &str, args: &'a str) -> Option<(&'a str, ActionKind)> {
    if app_id != AUMID {
        return None;
    }
    let (token, action) = args.split_once(':')?;
    if token.len() != 16 || !token.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let kind = match action {
        "allow" | "open" => ActionKind::Review,
        "deny" => ActionKind::Deny,
        _ => return None,
    };
    Some((token, kind))
}

fn parse_task_activation<'a>(app_id: &str, args: &'a str) -> Option<(&'a str, TaskToastAction)> {
    if app_id != AUMID {
        return None;
    }
    let rest = args.strip_prefix("task:")?;
    let (token, action) = rest.split_once(':')?;
    if token.len() != 16 || !token.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let kind = match action {
        "snooze" => TaskToastAction::Snooze,
        "complete" => TaskToastAction::Complete,
        "open" => TaskToastAction::Open,
        _ => return None,
    };
    Some((token, kind))
}

fn parse_aviso_activation<'a>(app_id: &str, args: &'a str) -> Option<&'a str> {
    if app_id != AUMID {
        return None;
    }
    let rest = args.strip_prefix("aviso:")?;
    let (token, action) = rest.split_once(':')?;
    if action != "open" || token.len() != 16 || !token.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    Some(token)
}

fn parse_plan_activation<'a>(app_id: &str, args: &'a str) -> Option<&'a str> {
    if app_id != AUMID {
        return None;
    }
    let rest = args.strip_prefix("plan:")?;
    let (token, action) = rest.split_once(':')?;
    if action != "open" || token.len() != 16 || !token.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    Some(token)
}

fn remove_toast(active: &mut HashMap<String, Action>, token: &str) {
    active.remove(token);
    remove_history(token);
}

fn remove_task_toast(active_tasks: &mut HashMap<String, TaskActionEntry>, token: &str) {
    active_tasks.remove(token);
    remove_task_history(token);
}

fn remove_plan_toast(active_plans: &mut HashMap<String, PlanAlertEntry>, token: &str) {
    active_plans.remove(token);
    remove_plan_history(token);
}

fn remove_history(token: &str) {
    let _ = ToastNotificationManager::History().and_then(|history| {
        history.RemoveGroupedTagWithId(
            &HSTRING::from(token),
            &HSTRING::from(GROUP),
            &HSTRING::from(AUMID),
        )
    });
}

fn remove_task_history(token: &str) {
    let _ = ToastNotificationManager::History().and_then(|history| {
        history.RemoveGroupedTagWithId(
            &HSTRING::from(token),
            &HSTRING::from(TASK_GROUP),
            &HSTRING::from(AUMID),
        )
    });
}

fn remove_plan_history(token: &str) {
    let _ = ToastNotificationManager::History().and_then(|history| {
        history.RemoveGroupedTagWithId(
            &HSTRING::from(token),
            &HSTRING::from(PLAN_GROUP),
            &HSTRING::from(AUMID),
        )
    });
}

fn xml_escape(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

fn register_identity() -> windows::core::Result<()> {
    let path = std::env::var_os("APPDATA").ok_or_else(windows::core::Error::from_win32)?;
    let shortcut =
        std::path::PathBuf::from(path).join("Microsoft/Windows/Start Menu/Programs/Lumen.lnk");
    let exe = std::fs::canonicalize(
        std::env::current_exe().map_err(|_| windows::core::Error::from_win32())?,
    )
    .map_err(|_| windows::core::Error::from_win32())?;

    unsafe {
        let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
        let persist: IPersistFile = link.cast()?;
        persist.Load(&HSTRING::from(shortcut.as_os_str()), STGM_READWRITE)?;
        let mut target = [0u16; 32768];
        link.GetPath(&mut target, std::ptr::null_mut(), 0)?;
        let target_end = target.iter().position(|c| *c == 0).unwrap_or(target.len());
        let target = String::from_utf16_lossy(&target[..target_end]);
        let target =
            std::fs::canonicalize(target).map_err(|_| windows::core::Error::from_win32())?;
        if target != exe {
            return Err(windows::core::Error::from_win32());
        }
        let properties: IPropertyStore = link.cast()?;
        properties.SetValue(
            &PKEY_AppUserModel_ID,
            &windows::Win32::System::Com::StructuredStorage::PROPVARIANT::from(AUMID),
        )?;
        properties.SetValue(
            &PKEY_AppUserModel_ToastActivatorCLSID,
            &InitPropVariantFromCLSID(&CLSID)?,
        )?;
        properties.Commit()?;
    }
    let key = RegistryKey::create(AUMID_KEY)?;
    key.set_string(w!("DisplayName"), "Lumen")?;
    key.set_string(w!("CustomActivator"), CLSID_TEXT)?;
    Ok(())
}

struct RegistryKey {
    key: HKEY,
}
impl RegistryKey {
    fn create(path: &str) -> windows::core::Result<Self> {
        let path = HSTRING::from(path);
        let mut key = HKEY::default();
        let mut disposition = REG_CREATE_KEY_DISPOSITION::default();
        unsafe {
            RegCreateKeyExW(
                HKEY_CURRENT_USER,
                &path,
                None,
                PCWSTR::null(),
                REG_OPTION_NON_VOLATILE,
                KEY_READ | KEY_WRITE,
                None,
                &mut key,
                Some(&mut disposition),
            )
            .ok()?;
        }
        Ok(Self { key })
    }
    fn set_string(&self, name: PCWSTR, value: &str) -> windows::core::Result<()> {
        let mut existing = vec![0u8; 8192];
        let mut size = existing.len() as u32;
        let mut kind = REG_VALUE_TYPE::default();
        let query = unsafe {
            RegQueryValueExW(
                self.key,
                name,
                None,
                Some(&mut kind),
                Some(existing.as_mut_ptr()),
                Some(&mut size),
            )
        };
        if query.0 == ERROR_SUCCESS.0 {
            existing.truncate(size as usize);
            if kind != REG_SZ {
                return Err(windows::core::Error::from_win32());
            }
            match decode_reg_string(&existing).as_deref() {
                Some(existing) if existing == value => return Ok(()),
                Some("Coucou") if value == "Lumen" => {}
                _ => return Err(windows::core::Error::from_win32()),
            }
        } else if query.0 != ERROR_FILE_NOT_FOUND.0 {
            return Err(windows::core::Error::from_win32());
        }
        let data: Vec<u8> = value
            .encode_utf16()
            .chain(Some(0))
            .flat_map(u16::to_le_bytes)
            .collect();
        unsafe { RegSetValueExW(self.key, name, None, REG_SZ, Some(&data)).ok() }
    }
}
impl Drop for RegistryKey {
    fn drop(&mut self) {
        unsafe {
            let _ = RegCloseKey(self.key);
        }
    }
}

struct Apartment;
impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe {
            RoUninitialize();
        }
    }
}

fn decode_reg_string(bytes: &[u8]) -> Option<String> {
    let units: Vec<_> = bytes
        .as_chunks::<2>()
        .0
        .iter()
        .map(|b| u16::from_le_bytes([b[0], b[1]]))
        .collect();
    let end = units.iter().position(|u| *u == 0).unwrap_or(units.len());
    String::from_utf16(&units[..end]).ok()
}

#[implement(INotificationActivationCallback)]
struct Callback {
    tx: Sender<Command>,
}
impl INotificationActivationCallback_Impl for Callback_Impl {
    fn Activate(
        &self,
        app: &PCWSTR,
        args: &PCWSTR,
        _: *const NOTIFICATION_USER_INPUT_DATA,
        count: u32,
    ) -> windows::core::Result<()> {
        if app.is_null() || args.is_null() || count != 0 {
            return Err(windows::core::Error::from_win32());
        }
        let app_id = unsafe { app.to_string()? };
        let args = unsafe { args.to_string()? };
        self.tx
            .send(Command::Activate { app_id, args })
            .map_err(|_| windows::core::Error::from_win32())
    }
}

#[implement(IClassFactory)]
struct Factory {
    tx: Sender<Command>,
}
impl IClassFactory_Impl for Factory_Impl {
    fn CreateInstance(
        &self,
        outer: Ref<'_, IUnknown>,
        iid: *const GUID,
        out: *mut *mut c_void,
    ) -> windows::core::Result<()> {
        if out.is_null() || iid.is_null() {
            return Err(windows::core::Error::from_win32());
        }
        unsafe {
            *out = std::ptr::null_mut();
        }
        if outer.is_some() {
            return Err(windows::core::Error::from_win32());
        }
        let callback: INotificationActivationCallback = Callback {
            tx: self.tx.clone(),
        }
        .into();
        unsafe { callback.query(iid, out).ok() }
    }
    fn LockServer(&self, _: BOOL) -> windows::core::Result<()> {
        Ok(())
    }
}

struct Registration {
    cookie: u32,
}
impl Registration {
    fn new(tx: Sender<Command>) -> windows::core::Result<Self> {
        let factory: IClassFactory = Factory { tx }.into();
        let cookie = unsafe {
            CoRegisterClassObject(&CLSID, &factory, CLSCTX_LOCAL_SERVER, REGCLS_MULTIPLEUSE)?
        };
        Ok(Self { cookie })
    }
}
impl Drop for Registration {
    fn drop(&mut self) {
        unsafe {
            let _ = CoRevokeClassObject(self.cookie);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_current_opaque_actions_are_accepted_once() {
        let token = "1234abcd00000001";
        let mut active = HashMap::from([(
            token.to_owned(),
            Action {
                request_id: "synthetic-request-2".into(),
                session_id: "synthetic-session-b".into(),
                agent_id: "synthetic-agent".into(),
                expires_at: Instant::now() + Duration::from_secs(5),
            },
        )]);
        assert_eq!(
            parse_activation(AUMID, &format!("{token}:deny")),
            Some((token, ActionKind::Deny))
        );
        assert_eq!(
            parse_activation("another.app", &format!("{token}:deny")),
            None
        );
        assert_eq!(parse_activation(AUMID, "old-token:deny"), None);
        assert_eq!(parse_activation(AUMID, &format!("{token}:always")), None);
        let action = take_action(&mut active, token, Instant::now()).unwrap();
        assert_eq!(action.request_id, "synthetic-request-2");
        assert_eq!(action.session_id, "synthetic-session-b");
        assert_eq!(action.agent_id, "synthetic-agent");
        assert!(active.remove(token).is_none());
    }

    #[test]
    fn allow_and_open_only_request_the_full_card_review() {
        let token = "1234abcd00000001";
        assert_eq!(
            parse_activation(AUMID, &format!("{token}:allow")),
            Some((token, ActionKind::Review))
        );
        assert_eq!(
            parse_activation(AUMID, &format!("{token}:open")),
            Some((token, ActionKind::Review))
        );
    }

    #[test]
    fn expired_actions_are_not_live() {
        let action = Action {
            request_id: "synthetic-request-1".into(),
            session_id: "synthetic-session".into(),
            agent_id: "synthetic-agent".into(),
            expires_at: Instant::now() - Duration::from_millis(1),
        };
        let mut active = HashMap::from([("expired".into(), action)]);
        assert!(take_action(&mut active, "expired", Instant::now()).is_none());
        assert!(active.is_empty());
    }

    fn live(request: &str, secs: u64) -> Action {
        Action {
            request_id: request.into(),
            session_id: "synthetic-session".into(),
            agent_id: "synthetic-agent".into(),
            expires_at: Instant::now() + Duration::from_secs(secs),
        }
    }

    /// Dois pedidos abertos ao mesmo tempo, cada um com o seu toast.
    fn two_requests() -> HashMap<String, Action> {
        HashMap::from([
            (
                "1111aaaa00000001".to_owned(),
                live("synthetic-request-1", 30),
            ),
            (
                "2222bbbb00000002".to_owned(),
                live("synthetic-request-2", 30),
            ),
        ])
    }

    #[test]
    fn deny_decides_only_its_own_request_and_the_other_toast_stays_live() {
        let mut active = two_requests();
        let decision = decide_permission(
            &mut active,
            "2222bbbb00000002",
            ActionKind::Deny,
            Instant::now(),
            &|_| true,
        );
        assert_eq!(
            decision,
            Some(PermissionDecision::Deny("synthetic-request-2".into()))
        );
        assert!(
            active.contains_key("1111aaaa00000001"),
            "o outro pedido não foi tocado"
        );
        assert!(!active.contains_key("2222bbbb00000002"));
    }

    #[test]
    fn allow_opens_the_right_card_and_decides_nothing() {
        let mut active = two_requests();
        let decision = decide_permission(
            &mut active,
            "1111aaaa00000001",
            ActionKind::Review,
            Instant::now(),
            &|_| true,
        );
        assert_eq!(
            decision,
            Some(PermissionDecision::Open("synthetic-request-1".into()))
        );
        assert!(
            !matches!(decision, Some(PermissionDecision::Deny(_))),
            "Permitir nunca nega nem aprova sozinho"
        );
        assert!(active.contains_key("2222bbbb00000002"));
    }

    #[test]
    fn closing_expiring_a_reused_or_a_foreign_token_decide_nothing() {
        // Fechar o toast: não há ativação, então nada chama a decisão e o pedido segue pendente.
        let mut active = two_requests();
        assert_eq!(active.len(), 2);
        // Expirar: o clique depois da validade não decide.
        active.insert(
            "3333cccc00000003".to_owned(),
            live("synthetic-request-3", 0),
        );
        std::thread::sleep(Duration::from_millis(5));
        assert_eq!(
            decide_permission(
                &mut active,
                "3333cccc00000003",
                ActionKind::Deny,
                Instant::now(),
                &|_| true
            ),
            None
        );
        // O mesmo token duas vezes: só a primeira vale.
        assert!(decide_permission(
            &mut active,
            "1111aaaa00000001",
            ActionKind::Deny,
            Instant::now(),
            &|_| true
        )
        .is_some());
        assert_eq!(
            decide_permission(
                &mut active,
                "1111aaaa00000001",
                ActionKind::Deny,
                Instant::now(),
                &|_| true
            ),
            None
        );
        // Token que o Lumen não emitiu.
        assert_eq!(
            decide_permission(
                &mut active,
                "ffffffff0000ffff",
                ActionKind::Deny,
                Instant::now(),
                &|_| true
            ),
            None
        );
        // Pedido que já foi decidido em outro lugar (a ilha, o celular): o clique atrasado não faz nada.
        assert_eq!(
            decide_permission(
                &mut active,
                "2222bbbb00000002",
                ActionKind::Deny,
                Instant::now(),
                &|_| false
            ),
            None
        );
    }

    #[test]
    fn aviso_toast_xml_and_activation_parse_open_only() {
        let token = "abcdef120000000b";
        let xml = build_aviso_toast_xml(token, "Aviso do <Lumen>", "2 avisos & mais");
        assert!(xml.contains(r#"launch="aviso:abcdef120000000b:open""#));
        assert!(xml.contains("Aviso do &lt;Lumen&gt;") && xml.contains("2 avisos &amp; mais"));
        assert_eq!(
            parse_aviso_activation(AUMID, &format!("aviso:{token}:open")),
            Some(token)
        );
        assert_eq!(
            parse_aviso_activation(AUMID, &format!("aviso:{token}:deny")),
            None
        );
        assert_eq!(
            parse_aviso_activation("other.app", &format!("aviso:{token}:open")),
            None
        );
        assert_eq!(parse_aviso_activation(AUMID, "aviso:curto:open"), None);
        // O aviso não se confunde com o de plano nem com o de permissão.
        assert_eq!(
            parse_plan_activation(AUMID, &format!("aviso:{token}:open")),
            None
        );
        assert_eq!(
            parse_activation(AUMID, &format!("aviso:{token}:open")),
            None
        );
    }

    #[test]
    fn an_aviso_click_is_taken_once_and_only_while_valid() {
        let now = Instant::now();
        let mut active = HashMap::from([
            (
                "abcdef120000000b".to_owned(),
                AvisoEntry {
                    page: "vigia",
                    policy_targets: Vec::new(),
                    expires_at: now + Duration::from_secs(60),
                },
            ),
            (
                "abcdef120000000c".to_owned(),
                AvisoEntry {
                    page: "avisos",
                    policy_targets: Vec::new(),
                    expires_at: now,
                },
            ),
        ]);
        assert_eq!(
            take_aviso(&mut active, "abcdef120000000b", now),
            Some("vigia")
        );
        assert_eq!(
            take_aviso(&mut active, "abcdef120000000b", now),
            None,
            "uma vez só"
        );
        assert_eq!(
            take_aviso(&mut active, "abcdef120000000c", now),
            None,
            "expirado"
        );
        assert_eq!(take_aviso(&mut active, "naoexiste00000000", now), None);
    }

    #[test]
    fn toast_text_is_xml_escaped() {
        assert_eq!(xml_escape("& < > \" '"), "&amp; &lt; &gt; &quot; &apos;");
    }

    #[test]
    fn task_toast_xml_and_activation_parse_snooze_complete_open() {
        let token = "abcdef1200000007";
        let xml = build_task_toast_xml(token, "Tomar <remédio>", "Às 14:00 & alerta");
        assert!(xml.contains(r#"arguments="task:abcdef1200000007:snooze""#));
        assert!(xml.contains(r#"arguments="task:abcdef1200000007:complete""#));
        assert!(xml.contains(r#"arguments="task:abcdef1200000007:open""#));
        assert!(xml.contains("Tomar &lt;remédio&gt;"));
        assert!(xml.contains("Às 14:00 &amp; alerta"));
        assert_eq!(
            parse_task_activation(AUMID, &format!("task:{token}:snooze")),
            Some((token, TaskToastAction::Snooze))
        );
        assert_eq!(
            parse_task_activation(AUMID, &format!("task:{token}:complete")),
            Some((token, TaskToastAction::Complete))
        );
        assert_eq!(
            parse_task_activation(AUMID, &format!("task:{token}:open")),
            Some((token, TaskToastAction::Open))
        );
        assert_eq!(
            parse_task_activation("other.app", &format!("task:{token}:open")),
            None
        );
    }

    #[test]
    fn plan_toast_xml_and_activation_parse_open() {
        let token = "abcdef1200000009";
        let xml = build_plan_toast_xml(token, "Lumen · Cota em <20%>", "Codex 5h & Semana");
        assert!(xml.contains(r#"launch="plan:abcdef1200000009:open""#));
        assert!(xml.contains("Lumen · Cota em &lt;20%&gt;"));
        assert!(xml.contains("Codex 5h &amp; Semana"));
        assert_eq!(
            parse_plan_activation(AUMID, &format!("plan:{token}:open")),
            Some(token)
        );
        assert_eq!(
            parse_plan_activation(AUMID, &format!("plan:{token}:deny")),
            None
        );
        assert_eq!(
            parse_plan_activation("other.app", &format!("plan:{token}:open")),
            None
        );
    }
}
