// Integração Google pessoal no Lumen (L7):
// - L7.1: Login OAuth 2.0 PKCE com credenciais próprias fora do repositório (D-055)
//   e tokens isolados no Windows Credential Manager.
// - L7.2: Backup semanal em `Segunda Mente/Lumen-PC` no Google Drive (D-054, D21)
//   e restauração segura validada por SHA-256 + snapshot pré-restauração.
// - L7.3: Leitura e criação explícita no Google Calendar (somente após confirmação,
//   sem convidados de terceiros e sem edição/remoção automática).

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::Duration;

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use reqwest::Url;
use ring::digest::{self, SHA256};
use ring::rand::{SecureRandom, SystemRandom};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use subtle::ConstantTimeEq;
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::Mutex as AsyncMutex;
use tokio::time::{timeout_at, Instant};

use crate::net;
use crate::secrets::{clear_internal, read_internal, set_internal};
use crate::tasks::model::{
    civil_from_days, days_from_civil, effective_offset_minutes, format_date, is_valid_date,
    is_valid_time, now_utc_ms, parse_date, parse_time, TodoItem, TODO_TIME_ZONE,
};
use crate::tasks::store::write_atomic;
use crate::whatsapp::gateway::iso_utc;

pub const DRIVE_ROOT_FOLDER: &str = "Segunda Mente";
pub const DRIVE_DEVICE_FOLDER: &str = "Lumen-PC";
pub const DRIVE_FOLDER_DISPLAY: &str = "Segunda Mente/Lumen-PC";
pub const DRIVE_BACKUP_FILENAME: &str = "lumen-backup-latest.json";
pub const BACKUP_SCHEMA_VERSION: u32 = 1;

const KEY_CLIENT_ID: &str = "google-oauth-client-id";
const KEY_CLIENT_SECRET: &str = "google-oauth-client-secret";
const KEY_ACCESS_TOKEN: &str = "google-oauth-access-token";
const KEY_REFRESH_TOKEN: &str = "google-oauth-refresh-token";
const KEY_ACCOUNT_META: &str = "google-oauth-account-meta";
const KEY_BACKUP_META: &str = "google-drive-backup-meta";

const AUTHORIZE_URL: &str = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
const REVOKE_URL: &str = "https://oauth2.googleapis.com/revoke";
const USERINFO_URL: &str = "https://openidconnect.googleapis.com/v1/userinfo";
const DRIVE_FILES_URL: &str = "https://www.googleapis.com/drive/v3/files";
const DRIVE_UPLOAD_URL: &str = "https://www.googleapis.com/upload/drive/v3/files";
const CALENDAR_EVENTS_URL: &str = "https://www.googleapis.com/calendar/v3/calendars/primary/events";

const OAUTH_SCOPES: &str = "openid email profile https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/calendar.events";
/// Gmail (e-mail nativo, spec 2026-12-12): pedido só quando o dono liga o Gmail, somado aos
/// escopos de cima pelo login incremental (`include_granted_scopes`).
pub const GMAIL_SCOPE: &str = "https://www.googleapis.com/auth/gmail.modify";
const CALLBACK_PATH: &str = "/oauth2callback";
const AUTH_TIMEOUT: Duration = Duration::from_secs(300);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(20);
const MAX_HTTP_REQUEST: usize = 16 * 1024;
const MAX_OAUTH_RESPONSE: usize = 64 * 1024;
const MAX_BACKUP_BYTES: usize = 16 * 1024 * 1024;
const TOKEN_REFRESH_SKEW_MS: i64 = 60_000;
const WEEKLY_INTERVAL_MS: i64 = 7 * 24 * 60 * 60 * 1000;
const SCHEDULER_POLL_SECS: u64 = 60 * 60;

static REFRESH_LOCK: LazyLock<AsyncMutex<()>> = LazyLock::new(|| AsyncMutex::new(()));
static BACKUP_LOCK: LazyLock<AsyncMutex<()>> = LazyLock::new(|| AsyncMutex::new(()));
static BACKUP_IN_FLIGHT: AtomicBool = AtomicBool::new(false);
static AGENDA_CACHE: LazyLock<Mutex<Option<AgendaCacheEntry>>> = LazyLock::new(|| Mutex::new(None));

struct BackupInFlightGuard {
    flag: &'static AtomicBool,
}

impl BackupInFlightGuard {
    fn try_acquire(flag: &'static AtomicBool) -> Option<Self> {
        flag.compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .ok()
            .map(|_| Self { flag })
    }
}

impl Drop for BackupInFlightGuard {
    fn drop(&mut self) {
        self.flag.store(false, Ordering::Release);
    }
}

trait CredentialStore: Clone + Send + Sync + 'static {
    fn get(&self, key: &str) -> Result<Option<String>, String>;
    fn set(&self, key: &str, value: &str) -> Result<(), String>;
    fn clear(&self, key: &str) -> Result<(), String>;
}

#[derive(Clone)]
struct SystemCredentialStore;

impl CredentialStore for SystemCredentialStore {
    fn get(&self, key: &str) -> Result<Option<String>, String> {
        read_internal(key)
    }

    fn set(&self, key: &str, value: &str) -> Result<(), String> {
        set_internal(key, value)
    }

    fn clear(&self, key: &str) -> Result<(), String> {
        clear_internal(key)
    }
}

async fn with_store_blocking<S, T, F>(store: &S, op: F) -> Result<T, String>
where
    S: CredentialStore,
    T: Send + 'static,
    F: FnOnce(&S) -> Result<T, String> + Send + 'static,
{
    let store = store.clone();
    tokio::task::spawn_blocking(move || op(&store))
        .await
        .map_err(|e| format!("Falha ao acessar o cofre de credenciais: {e}"))?
}

#[derive(Debug, Clone)]
struct GoogleEndpoints {
    authorize_url: String,
    token_url: String,
    revoke_url: String,
    userinfo_url: String,
    drive_files_url: String,
    drive_upload_url: String,
    calendar_events_url: String,
}

impl Default for GoogleEndpoints {
    fn default() -> Self {
        Self {
            authorize_url: AUTHORIZE_URL.into(),
            token_url: TOKEN_URL.into(),
            revoke_url: REVOKE_URL.into(),
            userinfo_url: USERINFO_URL.into(),
            drive_files_url: DRIVE_FILES_URL.into(),
            drive_upload_url: DRIVE_UPLOAD_URL.into(),
            calendar_events_url: CALENDAR_EVENTS_URL.into(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct ClientConfig {
    client_id: String,
    client_secret: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct GoogleAccountMeta {
    email: Option<String>,
    display_name: Option<String>,
    subject: Option<String>,
    expires_at_ms: i64,
    #[serde(default)]
    scopes: Vec<String>,
    connected_at_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct GoogleBackupMeta {
    weekly_enabled: bool,
    last_backup_at_ms: Option<i64>,
    last_backup_file_id: Option<String>,
    last_backup_sha256: Option<String>,
    last_restore_at_ms: Option<i64>,
    last_error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GoogleStatus {
    pub configured: bool,
    pub client_id_preview: Option<String>,
    pub has_client_secret: bool,
    pub connected: bool,
    pub email: Option<String>,
    pub display_name: Option<String>,
    pub scopes: Vec<String>,
    pub drive_folder: String,
    pub weekly_backup_enabled: bool,
    pub last_backup_at: Option<String>,
    pub last_backup_at_ms: Option<i64>,
    pub last_restore_at: Option<String>,
    pub last_backup_error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GoogleBackupStatus {
    pub drive_folder: String,
    pub file_id: String,
    pub created_at: String,
    pub created_at_ms: i64,
    pub sha256: String,
    pub notes_count: usize,
    pub tasks_included: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GoogleRestoreSummary {
    pub backup_created_at: String,
    pub sha256: String,
    pub tasks_restored: bool,
    pub notes_restored: usize,
    pub personas_restored: bool,
    pub settings_restored: bool,
    pub safety_snapshot: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GoogleCalendarEvent {
    pub id: String,
    pub summary: String,
    pub description: Option<String>,
    pub location: Option<String>,
    pub start: String,
    pub end: String,
    pub all_day: bool,
    pub html_link: Option<String>,
    pub status: Option<String>,
    /// Fuso do próprio evento, quando o Calendar informa. A hora em `start` permanece a do evento.
    #[serde(default)]
    pub time_zone: Option<String>,
    /// Link de videochamada (Meet, Zoom ou Teams) do evento, se houver.
    #[serde(default)]
    pub meeting_link: Option<String>,
    /// Participantes do evento (somente em memória; nunca gravados em disco ou log).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub attendees: Vec<GoogleCalendarAttendee>,
    /// Organizador do evento, quando informado pela API.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub organizer: Option<GoogleCalendarAttendee>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GoogleCalendarAttendee {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub email: Option<String>,
}

/// Leitura da agenda principal. Não carrega token, e os estados não se misturam com o Cal.com.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GoogleAgendaSnapshot {
    pub state: String,
    pub account_email: Option<String>,
    pub calendar_id: String,
    pub calendar_name: String,
    pub stale: bool,
    pub events: Vec<GoogleCalendarEvent>,
    pub message: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GoogleCreateEventInput {
    pub task_id: String,
    pub confirmed: bool,
    pub override_date: Option<String>,
    pub override_time: Option<String>,
    pub duration_minutes: Option<i32>,
    pub description: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct BackupNoteEntry {
    id: String,
    note: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
struct BackupPayload {
    tasks_todo: Option<Value>,
    tasks_shortcuts: Option<Value>,
    tasks_sync: Option<Value>,
    #[serde(default)]
    notes: Vec<BackupNoteEntry>,
    personas: Option<Value>,
    persona_comment_settings: Option<Value>,
    app_settings: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct LumenBackupPackage {
    schema_version: u32,
    app: String,
    device: String,
    created_at_ms: i64,
    created_at: String,
    payload: BackupPayload,
    sha256: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct CalendarDateTimePayload {
    #[serde(skip_serializing_if = "Option::is_none")]
    date_time: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    time_zone: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    date: Option<String>,
}

/// Payload enviado ao Google Calendar ao confirmar uma tarefa.
/// Propositalmente NÃO inclui campo `attendees`: o Lumen nunca envia convites a terceiros.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
struct CalendarCreateEventPayload {
    summary: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    description: Option<String>,
    start: CalendarDateTimePayload,
    end: CalendarDateTimePayload,
}

pub struct GoogleRuntime {
    stop_flag: Arc<AtomicBool>,
    running: Arc<AtomicBool>,
    wake: Arc<tokio::sync::Notify>,
}

pub fn setup(app: &AppHandle) {
    let stop_flag = Arc::new(AtomicBool::new(false));
    let running = Arc::new(AtomicBool::new(false));
    let wake = Arc::new(tokio::sync::Notify::new());
    app.manage(GoogleRuntime {
        stop_flag,
        running,
        wake,
    });
    // Só sobe a tarefa no runtime async do Tauri se já houver conta Google com backup semanal.
    ensure_scheduler(app);
}

pub fn shutdown(app: &AppHandle) {
    if let Some(rt) = app.try_state::<GoogleRuntime>() {
        rt.stop_flag.store(true, Ordering::Relaxed);
        rt.wake.notify_one();
    }
}

pub fn wake_scheduler(app: &AppHandle) {
    if let Some(rt) = app.try_state::<GoogleRuntime>() {
        rt.wake.notify_one();
    }
    ensure_scheduler(app);
}

fn has_connected_weekly_backup(store: &impl CredentialStore) -> bool {
    if resolve_client_config(store).is_none() || read_account_meta(store).is_none() {
        return false;
    }
    let has_refresh = store
        .get(KEY_REFRESH_TOKEN)
        .ok()
        .flatten()
        .is_some_and(|v| !v.is_empty());
    let has_access = store
        .get(KEY_ACCESS_TOKEN)
        .ok()
        .flatten()
        .is_some_and(|v| !v.is_empty());
    if !has_refresh && !has_access {
        return false;
    }
    read_backup_meta(store).weekly_enabled
}

fn ensure_scheduler(app: &AppHandle) {
    let Some(rt) = app.try_state::<GoogleRuntime>() else {
        return;
    };
    if rt.stop_flag.load(Ordering::Relaxed) || rt.running.swap(true, Ordering::AcqRel) {
        return;
    }
    let app_handle = app.clone();
    let stop_flag = rt.stop_flag.clone();
    let running = rt.running.clone();
    let wake = rt.wake.clone();
    tauri::async_runtime::spawn(async move {
        weekly_backup_loop(app_handle, wake, stop_flag, running).await;
    });
}

async fn weekly_backup_loop(
    app: AppHandle,
    wake: Arc<tokio::sync::Notify>,
    stop_flag: Arc<AtomicBool>,
    running: Arc<AtomicBool>,
) {
    while !stop_flag.load(Ordering::Relaxed) {
        let connected =
            tokio::task::spawn_blocking(|| has_connected_weekly_backup(&SystemCredentialStore))
                .await
                .unwrap_or(false);
        if !connected {
            // Sem conta Google conectada ou backup semanal desligado: encerra a tarefa (0% CPU).
            running.store(false, Ordering::Release);
            return;
        }
        if crate::integrations::PAUSED.load(Ordering::Relaxed) {
            wake.notified().await;
            continue;
        }
        let due = tokio::task::spawn_blocking(|| {
            should_run_weekly_backup(&SystemCredentialStore, now_utc_ms())
        })
        .await
        .unwrap_or(false);
        if due {
            if let Some(_in_flight) = BackupInFlightGuard::try_acquire(&BACKUP_IN_FLIGHT) {
                let outcome = run_backup_now(
                    &SystemCredentialStore,
                    &GoogleEndpoints::default(),
                    &crate::tasks::folder(),
                    &crate::notes::folder(),
                    &crate::notes::personas::store_dir(),
                    &crate::settings::config_dir(),
                    now_utc_ms(),
                )
                .await;
                match outcome {
                    Ok(summary) => emit_backup_completed(&app, &summary),
                    Err(err) => {
                        let msg = err.clone();
                        let _ = tokio::task::spawn_blocking(move || {
                            let mut meta = read_backup_meta(&SystemCredentialStore);
                            meta.last_error = Some(msg);
                            let _ = write_backup_meta(&SystemCredentialStore, &meta);
                        })
                        .await;
                        emit_backup_failed(&app, &err);
                    }
                }
            }
        }
        tokio::select! {
            _ = tokio::time::sleep(Duration::from_secs(SCHEDULER_POLL_SECS)) => {}
            _ = wake.notified() => {}
        }
    }
    running.store(false, Ordering::Release);
}

fn should_run_weekly_backup(store: &impl CredentialStore, now_ms: i64) -> bool {
    if resolve_client_config(store).is_none() {
        return false;
    }
    if read_account_meta(store).is_none() {
        return false;
    }
    let has_refresh = store
        .get(KEY_REFRESH_TOKEN)
        .ok()
        .flatten()
        .is_some_and(|v| !v.is_empty());
    let has_access = store
        .get(KEY_ACCESS_TOKEN)
        .ok()
        .flatten()
        .is_some_and(|v| !v.is_empty());
    if !has_refresh && !has_access {
        return false;
    }
    let meta = read_backup_meta(store);
    if !meta.weekly_enabled {
        return false;
    }
    match meta.last_backup_at_ms {
        None => true,
        Some(last_ms) => now_ms.saturating_sub(last_ms) >= WEEKLY_INTERVAL_MS,
    }
}

fn emit_backup_completed(app: &AppHandle, summary: &GoogleBackupStatus) {
    let _ = app.emit_to(
        crate::island::WINDOW_LABEL,
        "google-backup-completed",
        summary,
    );
    let _ = app.emit_to(crate::HUB_LABEL, "google-backup-completed", summary);
}

fn emit_backup_failed(app: &AppHandle, error: &str) {
    let _ = app.emit_to(crate::island::WINDOW_LABEL, "google-backup-failed", error);
    let _ = app.emit_to(crate::HUB_LABEL, "google-backup-failed", error);
}

pub const AGENDA_CHANGED_EVENT: &str = "agenda-changed";

/// Limpa o cache da agenda e avisa a janela da ilha para reler compromissos imediatamente.
pub(crate) fn notify_agenda_changed(app: &AppHandle) {
    clear_agenda_cache(&AGENDA_CACHE);
    let _ = app.emit_to(crate::island::WINDOW_LABEL, AGENDA_CHANGED_EVENT, ());
}

#[tauri::command]
pub fn google_status() -> Result<GoogleStatus, String> {
    build_status(&SystemCredentialStore)
}

#[tauri::command]
pub fn google_save_client_config(
    raw_input: String,
    client_secret: Option<String>,
) -> Result<GoogleStatus, String> {
    let parsed = parse_client_config_input(&raw_input, client_secret.as_deref())?;
    save_client_config(&SystemCredentialStore, &parsed)?;
    build_status(&SystemCredentialStore)
}

/// "Escolher o arquivo baixado (.json)": o seletor do sistema, e o arquivo é lido e guardado aqui no
/// Rust. O conteúdo (o segredo do cliente) nunca volta para a tela. `None` quando o dono cancela.
#[tauri::command]
pub async fn google_pick_client_file(app: AppHandle) -> Result<Option<GoogleStatus>, String> {
    let title = "Escolher o arquivo do Google".to_string();
    let start = downloads_dir().to_string_lossy().into_owned();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        crate::platform::pick_json_file(&app, Some(&start), &title)
    })
    .await
    .map_err(|_| "Não foi possível abrir o seletor de arquivos.".to_string())?;
    let Some(path) = picked else { return Ok(None) };
    import_client_file(&SystemCredentialStore, Path::new(&path)).map(Some)
}

/// "Procurar em Downloads": o `client_secret_*.json` mais recente, só o caminho (a tela pergunta
/// "Usar este?" antes de importar).
#[tauri::command]
pub fn google_find_client_download() -> Option<String> {
    newest_client_download(&downloads_dir()).map(|p| p.to_string_lossy().into_owned())
}

/// Importa o arquivo que o dono confirmou (o achado em Downloads).
#[tauri::command]
pub fn google_import_client_file(path: String) -> Result<GoogleStatus, String> {
    import_client_file(&SystemCredentialStore, Path::new(&path))
}

#[tauri::command]
pub fn google_clear_client_config(app: AppHandle) -> Result<GoogleStatus, String> {
    clear_auth_secrets(&SystemCredentialStore)?;
    SystemCredentialStore.clear(KEY_CLIENT_ID)?;
    SystemCredentialStore.clear(KEY_CLIENT_SECRET)?;
    notify_agenda_changed(&app);
    build_status(&SystemCredentialStore)
}

#[tauri::command]
pub async fn google_sign_in(app: AppHandle) -> Result<GoogleStatus, String> {
    clear_agenda_cache(&AGENDA_CACHE);
    let status = sign_in_with(
        &SystemCredentialStore,
        &GoogleEndpoints::default(),
        open_browser_url,
    )
    .await?;
    wake_scheduler(&app);
    notify_agenda_changed(&app);
    Ok(status)
}

/// Liga o Gmail: o mesmo login Google, pedindo também `gmail.modify`. Devolve o e-mail da conta.
pub async fn sign_in_gmail() -> Result<String, String> {
    sign_in_gmail_with(
        &SystemCredentialStore,
        &GoogleEndpoints::default(),
        open_browser_url,
    )
    .await
}

/// Com uma conta Google já conectada (Agenda e backup usam as mesmas credenciais), o login só vale se
/// for a mesma conta: outra é recusada antes de gravar qualquer coisa.
async fn sign_in_gmail_with<F>(
    store: &impl CredentialStore,
    endpoints: &GoogleEndpoints,
    open_url: F,
) -> Result<String, String>
where
    F: FnOnce(&str) -> Result<(), String>,
{
    clear_agenda_cache(&AGENDA_CACHE);
    let scopes = format!("{OAUTH_SCOPES} {GMAIL_SCOPE}");
    let login = fazer_login(store, endpoints, &scopes, open_url).await?;
    if let Some(conectada) = read_account_meta(store).and_then(|m| m.email) {
        let mesma = login
            .meta
            .email
            .as_deref()
            .is_some_and(|nova| nova.eq_ignore_ascii_case(&conectada));
        if !mesma {
            return Err(format!(
                "Escolha a mesma conta Google que já está conectada ({conectada}). Para trocar de conta, desconecte o Google em Ajustes primeiro."
            ));
        }
    }
    let status = gravar_login(store, &login)?;
    if !status.scopes.iter().any(|s| s == GMAIL_SCOPE) {
        return Err("O Google não liberou o Gmail. Na tela do Google, marque a permissão do Gmail; no Google Cloud, confira se a Gmail API está ativada e o escopo gmail.modify adicionado.".into());
    }
    status
        .email
        .ok_or_else(|| "O Google não informou o e-mail da conta.".to_string())
}

/// Token de acesso do login Google com o Gmail liberado (renovado quando preciso).
pub async fn gmail_access_token() -> Result<String, String> {
    gmail_access_token_with_force(false).await
}

/// Invalida o access_token em cache e força renovação do login Google com o Gmail liberado.
pub async fn gmail_refresh_access_token() -> Result<String, String> {
    gmail_access_token_with_force(true).await
}

async fn gmail_access_token_with_force(force_refresh: bool) -> Result<String, String> {
    let meta = read_account_meta(&SystemCredentialStore).ok_or_else(|| {
        "A conta Google foi desconectada. Ligue o Gmail de novo em E-mail → Contas conectadas."
            .to_string()
    })?;
    if !meta.scopes.iter().any(|s| s == GMAIL_SCOPE) {
        return Err("O login Google não tem mais a permissão do Gmail. Ligue o Gmail de novo em E-mail → Contas conectadas.".into());
    }
    ensure_valid_access_token_with_force(
        &SystemCredentialStore,
        &GoogleEndpoints::default(),
        force_refresh,
    )
    .await
}

#[tauri::command]
pub async fn google_sign_out(app: AppHandle) -> Result<GoogleStatus, String> {
    let status = disconnect_google(
        &SystemCredentialStore,
        &GoogleEndpoints::default(),
        &AGENDA_CACHE,
    )
    .await?;
    wake_scheduler(&app);
    notify_agenda_changed(&app);
    Ok(status)
}

#[tauri::command]
pub fn google_set_weekly_backup(app: AppHandle, enabled: bool) -> Result<GoogleStatus, String> {
    set_weekly_backup_pref(&SystemCredentialStore, enabled)?;
    wake_scheduler(&app);
    build_status(&SystemCredentialStore)
}

#[tauri::command]
pub async fn google_backup_now(app: AppHandle) -> Result<GoogleBackupStatus, String> {
    let summary = run_backup_now(
        &SystemCredentialStore,
        &GoogleEndpoints::default(),
        &crate::tasks::folder(),
        &crate::notes::folder(),
        &crate::notes::personas::store_dir(),
        &crate::settings::config_dir(),
        now_utc_ms(),
    )
    .await?;
    emit_backup_completed(&app, &summary);
    Ok(summary)
}

/// Encerra o pareamento do celular apenas quando a restauração conclui com sucesso (§9.3).
async fn finish_restore_with_unpair<F, Fut>(
    restore_result: Result<GoogleRestoreSummary, String>,
    unpair: F,
) -> Result<GoogleRestoreSummary, String>
where
    F: FnOnce() -> Fut,
    Fut: std::future::Future<Output = ()>,
{
    let summary = restore_result?;
    unpair().await;
    Ok(summary)
}

#[tauri::command]
pub async fn google_restore_backup(app: AppHandle) -> Result<GoogleRestoreSummary, String> {
    crate::notes::ensure_idle_for_restore(&app)?;
    // Até a recarga, a memória ainda tem os dados de antes: o sync não pode gravá-los nem enviá-los.
    let _sync_pause = crate::tasks::pause_sync_for_restore(&app).await;
    let restore_result = restore_backup_at(
        &SystemCredentialStore,
        &GoogleEndpoints::default(),
        &crate::tasks::folder(),
        &crate::notes::folder(),
        &crate::notes::personas::store_dir(),
        &crate::settings::config_dir(),
        &crate::settings::local_dir().join("BackupRestoreSafety"),
        now_utc_ms(),
    )
    .await;
    // Pareamento encerrado antes de devolver o controle, mesmo se a recarga abaixo falhar (§9.3).
    let summary = finish_restore_with_unpair(restore_result, || {
        crate::phone_link::unpair_after_restore(&app)
    })
    .await?;
    let personas_restored = summary.personas_restored;
    let reload_app = app.clone();
    tokio::task::spawn_blocking(move || -> Result<(), String> {
        crate::notes::ensure_idle_for_restore(&reload_app)?;
        crate::tasks::reload_from_disk(&reload_app);
        crate::notes::reload_from_disk(&reload_app)?;
        if personas_restored {
            let _ = reload_app.emit_to(crate::HUB_LABEL, "personas-changed", ());
        }
        crate::reload_settings_from_disk(&reload_app);
        Ok(())
    })
    .await
    .map_err(|e| format!("Falha ao recarregar dados restaurados do disco: {e}"))??;
    Ok(summary)
}

#[tauri::command]
pub async fn google_agenda_snapshot(
    time_min: Option<String>,
    time_max: Option<String>,
) -> Result<GoogleAgendaSnapshot, String> {
    Ok(agenda_snapshot_with(
        &SystemCredentialStore,
        &GoogleEndpoints::default(),
        &AGENDA_CACHE,
        time_min.as_deref(),
        time_max.as_deref(),
        now_utc_ms(),
    )
    .await)
}

#[tauri::command]
pub async fn google_calendar_create_from_task(
    app: AppHandle,
    input: GoogleCreateEventInput,
) -> Result<GoogleCalendarEvent, String> {
    if !input.confirmed {
        return Err("A criação de evento no Google Calendar exige confirmação explícita.".into());
    }
    let task = crate::tasks::get_item(&app, &input.task_id)
        .ok_or_else(|| "Tarefa não encontrada.".to_string())?;
    let created = create_event_from_task_with(
        &SystemCredentialStore,
        &GoogleEndpoints::default(),
        &task,
        &input,
    )
    .await?;
    notify_agenda_changed(&app);
    Ok(created)
}

fn open_browser_url(url: &str) -> Result<(), String> {
    crate::platform::open_url(url);
    Ok(())
}

// ---------- L7.1: Credenciais & OAuth PKCE ----------

fn clean_opt(s: Option<&str>) -> Option<String> {
    s.map(str::trim)
        .filter(|v| !v.is_empty())
        .map(ToOwned::to_owned)
}

fn validate_client_id(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Informe o Client ID OAuth do seu projeto no Google Cloud.".into());
    }
    if trimmed.len() > 512 || trimmed.bytes().any(|b| !b.is_ascii_graphic()) {
        return Err("Client ID Google inválido.".into());
    }
    Ok(trimmed.to_string())
}

fn parse_client_config_input(
    raw_input: &str,
    explicit_secret: Option<&str>,
) -> Result<ClientConfig, String> {
    let trimmed = raw_input.trim();
    if trimmed.is_empty() {
        return Err("Informe o Client ID ou cole o JSON OAuth do Google Cloud.".into());
    }
    let secret_override = clean_opt(explicit_secret);
    if trimmed.starts_with('{') {
        let root: Value = serde_json::from_str(trimmed)
            .map_err(|_| "JSON de credenciais OAuth do Google inválido.".to_string())?;
        let node = root
            .get("installed")
            .or_else(|| root.get("web"))
            .unwrap_or(&root);
        let client_id = node
            .get("client_id")
            .and_then(|v| v.as_str())
            .ok_or_else(|| "O JSON não contém o campo client_id.".to_string())?;
        let client_id = validate_client_id(client_id)?;
        let json_secret = node.get("client_secret").and_then(|v| v.as_str());
        return Ok(ClientConfig {
            client_id,
            client_secret: secret_override.or_else(|| clean_opt(json_secret)),
        });
    }
    Ok(ClientConfig {
        client_id: validate_client_id(trimmed)?,
        client_secret: secret_override,
    })
}

/// O arquivo do Google é pequeno; mais que isto não é um `client_secret_*.json`.
const MAX_CLIENT_FILE_BYTES: u64 = 64 * 1024;

fn downloads_dir() -> PathBuf {
    crate::platform::home_dir().join("Downloads")
}

/// O texto de um `client_secret_*.json` baixado do Google: precisa ser de "App para computador"
/// (`installed`). Nenhuma mensagem de erro leva o conteúdo.
fn parse_client_file_text(text: &str) -> Result<ClientConfig, String> {
    let root: Value = serde_json::from_str(text.trim_start_matches('\u{feff}')).map_err(|_| {
        "Esse arquivo não é o JSON do Google. Escolha o client_secret_….json que você baixou."
            .to_string()
    })?;
    let Some(node) = root.get("installed") else {
        return Err(if root.get("web").is_some() {
            "Esse arquivo é de um app da web. Crie o ID do cliente do tipo \"App para computador\" e baixe o JSON de novo.".to_string()
        } else {
            "Esse arquivo não parece ser do Google (falta o ID do cliente). Escolha o client_secret_….json.".to_string()
        });
    };
    let client_id = node
        .get("client_id")
        .and_then(Value::as_str)
        .ok_or_else(|| "Esse arquivo não parece ser do Google (falta o ID do cliente). Escolha o client_secret_….json.".to_string())?;
    let client_id = validate_client_id(client_id)?;
    Ok(ClientConfig {
        client_id,
        client_secret: clean_opt(node.get("client_secret").and_then(Value::as_str)),
    })
}

/// Lê o arquivo, valida e guarda pelo mesmo caminho do campo colado (Credential Manager).
fn import_client_file(store: &impl CredentialStore, path: &Path) -> Result<GoogleStatus, String> {
    let is_json = path
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("json"));
    if !is_json || !path.is_file() {
        return Err("Escolha o arquivo .json que o Google deixou na sua pasta Downloads.".into());
    }
    let size = fs::metadata(path)
        .map_err(|_| "Não consegui abrir esse arquivo.".to_string())?
        .len();
    if size > MAX_CLIENT_FILE_BYTES {
        return Err(
            "Esse arquivo é grande demais para ser o do Google. Escolha o client_secret_….json."
                .into(),
        );
    }
    let text =
        fs::read_to_string(path).map_err(|_| "Não consegui ler esse arquivo.".to_string())?;
    let parsed = parse_client_file_text(&text)?;
    save_client_config(store, &parsed)?;
    build_status(store)
}

/// O `client_secret*.json` mais recente da pasta (por data de modificação).
fn newest_client_download(dir: &Path) -> Option<PathBuf> {
    fs::read_dir(dir)
        .ok()?
        .filter_map(Result::ok)
        .filter(|e| {
            let name = e.file_name().to_string_lossy().to_ascii_lowercase();
            name.starts_with("client_secret") && name.ends_with(".json")
        })
        .filter_map(|e| Some((e.metadata().ok()?.modified().ok()?, e.path())))
        .filter(|(_, p)| p.is_file())
        .max_by_key(|(t, _)| *t)
        .map(|(_, p)| p)
}

fn save_client_config(store: &impl CredentialStore, cfg: &ClientConfig) -> Result<(), String> {
    store.set(KEY_CLIENT_ID, &cfg.client_id)?;
    match cfg.client_secret.as_deref() {
        Some(secret) if !secret.is_empty() => store.set(KEY_CLIENT_SECRET, secret)?,
        _ => store.clear(KEY_CLIENT_SECRET)?,
    }
    Ok(())
}

fn resolve_client_config(store: &impl CredentialStore) -> Option<ClientConfig> {
    if let Ok(Some(client_id)) = store.get(KEY_CLIENT_ID) {
        let trimmed = client_id.trim();
        if !trimmed.is_empty() {
            let client_secret = store
                .get(KEY_CLIENT_SECRET)
                .ok()
                .flatten()
                .and_then(|v| clean_opt(Some(&v)));
            return Some(ClientConfig {
                client_id: trimmed.to_string(),
                client_secret,
            });
        }
    }
    if let Ok(env_id) = std::env::var("LUMEN_GOOGLE_CLIENT_ID") {
        let trimmed = env_id.trim();
        if !trimmed.is_empty() {
            let client_secret = std::env::var("LUMEN_GOOGLE_CLIENT_SECRET")
                .ok()
                .and_then(|v| clean_opt(Some(&v)));
            return Some(ClientConfig {
                client_id: trimmed.to_string(),
                client_secret,
            });
        }
    }
    None
}

fn client_id_preview(client_id: &str) -> String {
    let chars: Vec<char> = client_id.chars().collect();
    if chars.len() <= 18 {
        return client_id.to_string();
    }
    let head: String = chars.iter().take(8).collect();
    let tail: String = chars.iter().skip(chars.len() - 8).collect();
    format!("{head}...{tail}")
}

fn read_account_meta(store: &impl CredentialStore) -> Option<GoogleAccountMeta> {
    let raw = store.get(KEY_ACCOUNT_META).ok().flatten()?;
    serde_json::from_str::<GoogleAccountMeta>(&raw).ok()
}

fn read_backup_meta(store: &impl CredentialStore) -> GoogleBackupMeta {
    store
        .get(KEY_BACKUP_META)
        .ok()
        .flatten()
        .and_then(|raw| serde_json::from_str::<GoogleBackupMeta>(&raw).ok())
        .unwrap_or_default()
}

fn write_backup_meta(store: &impl CredentialStore, meta: &GoogleBackupMeta) -> Result<(), String> {
    let json = serde_json::to_string(meta).map_err(|e| e.to_string())?;
    store.set(KEY_BACKUP_META, &json)
}

fn set_weekly_backup_pref(store: &impl CredentialStore, enabled: bool) -> Result<(), String> {
    let mut meta = read_backup_meta(store);
    meta.weekly_enabled = enabled;
    write_backup_meta(store, &meta)
}

fn clear_auth_secrets(store: &impl CredentialStore) -> Result<(), String> {
    store.clear(KEY_ACCESS_TOKEN)?;
    store.clear(KEY_REFRESH_TOKEN)?;
    store.clear(KEY_ACCOUNT_META)?;
    Ok(())
}

fn build_status(store: &impl CredentialStore) -> Result<GoogleStatus, String> {
    let cfg = resolve_client_config(store);
    let meta = read_account_meta(store);
    let has_token = store.get(KEY_ACCESS_TOKEN)?.is_some_and(|v| !v.is_empty())
        || store.get(KEY_REFRESH_TOKEN)?.is_some_and(|v| !v.is_empty());
    let connected = cfg.is_some() && meta.is_some() && has_token;
    let backup = read_backup_meta(store);

    Ok(GoogleStatus {
        configured: cfg.is_some(),
        client_id_preview: cfg.as_ref().map(|c| client_id_preview(&c.client_id)),
        has_client_secret: cfg.as_ref().is_some_and(|c| c.client_secret.is_some()),
        connected,
        email: if connected {
            meta.as_ref().and_then(|m| m.email.clone())
        } else {
            None
        },
        display_name: if connected {
            meta.as_ref().and_then(|m| m.display_name.clone())
        } else {
            None
        },
        scopes: if connected {
            meta.map(|m| m.scopes).unwrap_or_default()
        } else {
            Vec::new()
        },
        drive_folder: DRIVE_FOLDER_DISPLAY.into(),
        weekly_backup_enabled: backup.weekly_enabled,
        last_backup_at: backup.last_backup_at_ms.map(iso_utc),
        last_backup_at_ms: backup.last_backup_at_ms,
        last_restore_at: backup.last_restore_at_ms.map(iso_utc),
        last_backup_error: backup.last_error,
    })
}

fn random_base64url(len_bytes: usize) -> Result<String, String> {
    let mut buf = vec![0u8; len_bytes];
    SystemRandom::new()
        .fill(&mut buf)
        .map_err(|_| "Não foi possível gerar entropy segura para o login Google.".to_string())?;
    Ok(URL_SAFE_NO_PAD.encode(&buf))
}

fn pkce_challenge(verifier: &str) -> String {
    let hash = digest::digest(&SHA256, verifier.as_bytes());
    URL_SAFE_NO_PAD.encode(hash.as_ref())
}

fn sha256_hex(bytes: &[u8]) -> String {
    let hash = digest::digest(&SHA256, bytes);
    hash.as_ref()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect::<String>()
}

fn build_authorize_url(
    endpoints: &GoogleEndpoints,
    client_id: &str,
    redirect_uri: &str,
    state: &str,
    challenge: &str,
    scopes: &str,
) -> Result<String, String> {
    let mut url = Url::parse(&endpoints.authorize_url)
        .map_err(|_| "URL de autorização Google inválida.".to_string())?;
    {
        let mut q = url.query_pairs_mut();
        q.append_pair("client_id", client_id)
            .append_pair("redirect_uri", redirect_uri)
            .append_pair("response_type", "code")
            .append_pair("scope", scopes)
            .append_pair("state", state)
            .append_pair("code_challenge", challenge)
            .append_pair("code_challenge_method", "S256")
            .append_pair("access_type", "offline")
            .append_pair("prompt", "consent select_account")
            .append_pair("include_granted_scopes", "true");
    }
    Ok(url.into())
}

async fn read_callback_code(
    listener: TcpListener,
    expected_state: String,
    deadline: Instant,
) -> Result<String, String> {
    loop {
        let accept = timeout_at(deadline, listener.accept()).await.map_err(|_| {
            "Tempo esgotado aguardando confirmação do login Google no navegador.".to_string()
        })?;
        let (mut stream, _) =
            accept.map_err(|_| "Falha ao receber retorno local do login Google.".to_string())?;
        let Some(target) = read_http_request_target(&mut stream).await else {
            let _ = write_http_html(
                &mut stream,
                "400 Bad Request",
                "Requisição inválida no retorno OAuth.",
            )
            .await;
            continue;
        };
        let path_only = target.split('?').next().unwrap_or("");
        if path_only != CALLBACK_PATH {
            let _ = write_http_html(&mut stream, "404 Not Found", "Não encontrado.").await;
            continue;
        }
        let parsed = Url::parse(&format!("http://127.0.0.1{target}"))
            .map_err(|_| "Retorno OAuth do Google malformado.".to_string())?;
        let params: HashMap<String, String> = parsed
            .query_pairs()
            .map(|(k, v)| (k.into_owned(), v.into_owned()))
            .collect();

        if let Some(err) = params.get("error") {
            let desc = params
                .get("error_description")
                .map(String::as_str)
                .unwrap_or("autorização cancelada");
            let _ = write_http_html(
                &mut stream,
                "400 Bad Request",
                "Autorização Google não concluída. Você pode fechar esta aba e voltar ao Lumen.",
            )
            .await;
            return Err(format!("Login Google recusado ({err}: {desc})."));
        }

        let got_state = params.get("state").map(String::as_str).unwrap_or("");
        let state_ok = got_state.len() == expected_state.len()
            && got_state
                .as_bytes()
                .ct_eq(expected_state.as_bytes())
                .unwrap_u8()
                == 1;
        if !state_ok {
            let _ = write_http_html(
                &mut stream,
                "400 Bad Request",
                "Estado OAuth inválido. Tente iniciar o login novamente pelo Lumen.",
            )
            .await;
            return Err("Parâmetro state OAuth inválido na resposta do Google.".into());
        }

        let code = params
            .get("code")
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "O Google não retornou o código de autorização.".to_string())?;

        let _ = write_http_html(
            &mut stream,
            "200 OK",
            "Conta Google conectada ao Lumen. Você pode fechar esta aba e voltar ao aplicativo.",
        )
        .await;
        return Ok(code);
    }
}

async fn read_http_request_target(stream: &mut TcpStream) -> Option<String> {
    let mut buf = Vec::with_capacity(2048);
    let mut chunk = [0u8; 1024];
    loop {
        let n = tokio::time::timeout(Duration::from_secs(5), stream.read(&mut chunk))
            .await
            .ok()?
            .ok()?;
        if n == 0 {
            break;
        }
        if buf.len() + n > MAX_HTTP_REQUEST {
            return None;
        }
        buf.extend_from_slice(&chunk[..n]);
        if buf.windows(4).any(|w| w == b"\r\n\r\n") {
            break;
        }
    }
    let text = String::from_utf8_lossy(&buf);
    let first_line = text.lines().next()?;
    let mut parts = first_line.split_ascii_whitespace();
    let method = parts.next()?;
    if method != "GET" {
        return None;
    }
    let target = parts.next()?;
    if !target.starts_with('/') {
        return None;
    }
    Some(target.to_string())
}

async fn write_http_html(
    stream: &mut TcpStream,
    status: &str,
    message: &str,
) -> Result<(), String> {
    let escaped = html_escape(message);
    let body = format!(
        "<!DOCTYPE html><html lang=\"pt-BR\"><head><meta charset=\"utf-8\"><title>Lumen — Google</title><style>body{{font-family:system-ui,sans-serif;background:#111214;color:#F3F4F6;display:grid;place-items:center;min-height:100vh;margin:0}}main{{max-width:440px;padding:28px;border:1px solid #2A2C32;border-radius:14px;background:#181A1F;text-align:center}}h1{{font-size:18px;margin:0 0 10px}}p{{font-size:14px;color:#A1A1AA;line-height:1.5;margin:0}}</style></head><body><main><h1>Lumen</h1><p>{escaped}</p></main></body></html>"
    );
    let reply = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(reply.as_bytes()).await;
    let _ = stream.shutdown().await;
    Ok(())
}

fn html_escape(input: &str) -> String {
    input
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

#[derive(Deserialize)]
struct OAuthTokenResponse {
    access_token: String,
    refresh_token: Option<String>,
    expires_in: Option<i64>,
    id_token: Option<String>,
    scope: Option<String>,
}

#[derive(Deserialize, Default)]
struct UserInfoResponse {
    sub: Option<String>,
    email: Option<String>,
    name: Option<String>,
}

fn decode_jwt_claims_unverified(jwt: &str) -> Option<UserInfoResponse> {
    let mut parts = jwt.split('.');
    let _header = parts.next()?;
    let payload = parts.next()?;
    let decoded = URL_SAFE_NO_PAD.decode(payload).ok()?;
    serde_json::from_slice::<UserInfoResponse>(&decoded).ok()
}

async fn exchange_code_for_tokens(
    endpoints: &GoogleEndpoints,
    cfg: &ClientConfig,
    code: &str,
    verifier: &str,
    redirect_uri: &str,
) -> Result<OAuthTokenResponse, String> {
    let token_url = Url::parse(&endpoints.token_url)
        .map_err(|_| "URL de token Google inválida.".to_string())?;
    let http = net::client(&token_url, REQUEST_TIMEOUT)?;
    let mut form: Vec<(&str, &str)> = vec![
        ("grant_type", "authorization_code"),
        ("code", code),
        ("client_id", &cfg.client_id),
        ("code_verifier", verifier),
        ("redirect_uri", redirect_uri),
    ];
    if let Some(secret) = cfg.client_secret.as_deref() {
        form.push(("client_secret", secret));
    }
    let resp = http
        .post(token_url)
        .form(&form)
        .send()
        .await
        .map_err(|e| format!("Falha ao trocar código OAuth com o Google: {e}"))?;
    let status = resp.status();
    let body = net::read_capped(resp, MAX_OAUTH_RESPONSE).await?;
    if !status.is_success() {
        let detail = net::error_detail(&body);
        return Err(format!(
            "Google rejeitou a troca de código OAuth ({status}): {detail}"
        ));
    }
    serde_json::from_slice::<OAuthTokenResponse>(&body)
        .map_err(|_| "Resposta de token OAuth do Google inválida.".to_string())
}

async fn fetch_userinfo(
    endpoints: &GoogleEndpoints,
    access_token: &str,
) -> Option<UserInfoResponse> {
    let url = Url::parse(&endpoints.userinfo_url).ok()?;
    let http = net::client(&url, REQUEST_TIMEOUT).ok()?;
    let resp = http.get(url).bearer_auth(access_token).send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let body = net::read_capped(resp, MAX_OAUTH_RESPONSE).await.ok()?;
    serde_json::from_slice::<UserInfoResponse>(&body).ok()
}

async fn sign_in_with<F>(
    store: &impl CredentialStore,
    endpoints: &GoogleEndpoints,
    open_url: F,
) -> Result<GoogleStatus, String>
where
    F: FnOnce(&str) -> Result<(), String>,
{
    sign_in_with_scopes(store, endpoints, OAUTH_SCOPES, open_url).await
}

async fn sign_in_with_scopes<F>(
    store: &impl CredentialStore,
    endpoints: &GoogleEndpoints,
    scopes: &str,
    open_url: F,
) -> Result<GoogleStatus, String>
where
    F: FnOnce(&str) -> Result<(), String>,
{
    let login = fazer_login(store, endpoints, scopes, open_url).await?;
    gravar_login(store, &login)
}

/// Login feito no Google, ainda sem nada gravado no cofre.
struct LoginFeito {
    access_token: String,
    refresh_token: Option<String>,
    meta: GoogleAccountMeta,
}

/// Abre o navegador, recebe o código, troca por tokens e lê a conta. Não grava nada.
async fn fazer_login<F>(
    store: &impl CredentialStore,
    endpoints: &GoogleEndpoints,
    scopes: &str,
    open_url: F,
) -> Result<LoginFeito, String>
where
    F: FnOnce(&str) -> Result<(), String>,
{
    let cfg = resolve_client_config(store).ok_or_else(|| {
        "Configure primeiro o Client ID OAuth do seu projeto no Google Cloud (D-055).".to_string()
    })?;
    let state = random_base64url(24)?;
    let verifier = random_base64url(48)?;
    let challenge = pkce_challenge(&verifier);

    let listener = TcpListener::bind(("127.0.0.1", 0))
        .await
        .map_err(|_| "Não foi possível abrir o retorno local do login Google.".to_string())?;
    let port = listener
        .local_addr()
        .map_err(|_| "Não foi possível obter a porta local do retorno OAuth.".to_string())?
        .port();
    let redirect_uri = format!("http://127.0.0.1:{port}{CALLBACK_PATH}");
    let auth_url = build_authorize_url(
        endpoints,
        &cfg.client_id,
        &redirect_uri,
        &state,
        &challenge,
        scopes,
    )?;

    open_url(&auth_url)?;

    let code = read_callback_code(listener, state, Instant::now() + AUTH_TIMEOUT).await?;
    let tokens = exchange_code_for_tokens(endpoints, &cfg, &code, &verifier, &redirect_uri).await?;
    if tokens.access_token.trim().is_empty() {
        return Err("O Google retornou access_token vazio.".into());
    }

    let now_ms = now_utc_ms();
    let expires_in_ms = tokens.expires_in.unwrap_or(3600).max(60) * 1000;
    let expires_at_ms = now_ms.saturating_add(expires_in_ms);

    let jwt_claims = tokens
        .id_token
        .as_deref()
        .and_then(decode_jwt_claims_unverified);
    let user_info = fetch_userinfo(endpoints, &tokens.access_token).await;

    let email = user_info
        .as_ref()
        .and_then(|u| u.email.clone())
        .or_else(|| jwt_claims.as_ref().and_then(|c| c.email.clone()));
    let display_name = user_info
        .as_ref()
        .and_then(|u| u.name.clone())
        .or_else(|| jwt_claims.as_ref().and_then(|c| c.name.clone()));
    let subject = user_info
        .as_ref()
        .and_then(|u| u.sub.clone())
        .or_else(|| jwt_claims.as_ref().and_then(|c| c.sub.clone()));
    let scopes: Vec<String> = tokens
        .scope
        .as_deref()
        .unwrap_or(scopes)
        .split_ascii_whitespace()
        .map(ToOwned::to_owned)
        .collect();

    let meta = GoogleAccountMeta {
        email,
        display_name,
        subject,
        expires_at_ms,
        scopes,
        connected_at_ms: now_ms,
    };
    Ok(LoginFeito {
        access_token: tokens.access_token,
        refresh_token: tokens.refresh_token.filter(|s| !s.is_empty()),
        meta,
    })
}

/// Grava o login feito (tokens e dados da conta) e devolve o estado.
fn gravar_login(store: &impl CredentialStore, login: &LoginFeito) -> Result<GoogleStatus, String> {
    let meta_json = serde_json::to_string(&login.meta).map_err(|e| e.to_string())?;
    store.set(KEY_ACCESS_TOKEN, &login.access_token)?;
    if let Some(refresh) = login.refresh_token.as_deref() {
        store.set(KEY_REFRESH_TOKEN, refresh)?;
    }
    store.set(KEY_ACCOUNT_META, &meta_json)?;
    build_status(store)
}

async fn sign_out_with(
    store: &impl CredentialStore,
    endpoints: &GoogleEndpoints,
) -> Result<GoogleStatus, String> {
    let token = store
        .get(KEY_REFRESH_TOKEN)?
        .filter(|v| !v.is_empty())
        .or_else(|| store.get(KEY_ACCESS_TOKEN).ok().flatten());
    if let Some(tok) = token {
        if let Ok(url) = Url::parse(&endpoints.revoke_url) {
            if let Ok(http) = net::client(&url, Duration::from_secs(5)) {
                let _ = http.post(url).form(&[("token", tok.as_str())]).send().await;
            }
        }
    }
    clear_auth_secrets(store)?;
    build_status(store)
}

async fn ensure_valid_access_token(
    store: &impl CredentialStore,
    endpoints: &GoogleEndpoints,
) -> Result<String, String> {
    ensure_valid_access_token_with_force(store, endpoints, false).await
}

async fn ensure_valid_access_token_with_force(
    store: &impl CredentialStore,
    endpoints: &GoogleEndpoints,
    force_refresh: bool,
) -> Result<String, String> {
    enum TokenCheck {
        Valid(String),
        NeedsRefresh {
            cfg: ClientConfig,
            meta: GoogleAccountMeta,
            refresh_token: String,
        },
    }

    let _guard = REFRESH_LOCK.lock().await;
    let check = with_store_blocking(store, move |s| {
        let cfg = resolve_client_config(s).ok_or_else(|| {
            "Conta Google não configurada. Informe seu Client ID primeiro.".to_string()
        })?;
        let meta = read_account_meta(s)
            .ok_or_else(|| "Conta Google desconectada. Faça login novamente.".to_string())?;
        if force_refresh {
            let _ = s.clear(KEY_ACCESS_TOKEN);
        } else {
            let current_access = s.get(KEY_ACCESS_TOKEN)?.filter(|v| !v.is_empty());
            let now_ms = now_utc_ms();

            if let Some(access) = current_access {
                if meta.expires_at_ms.saturating_sub(now_ms) > TOKEN_REFRESH_SKEW_MS {
                    return Ok(TokenCheck::Valid(access));
                }
            }
        }

        let refresh_token = s
            .get(KEY_REFRESH_TOKEN)?
            .filter(|v| !v.is_empty())
            .ok_or_else(|| {
                "Sessão Google expirada sem refresh token. Entre novamente.".to_string()
            })?;
        Ok(TokenCheck::NeedsRefresh {
            cfg,
            meta,
            refresh_token,
        })
    })
    .await?;

    let (cfg, mut meta, refresh_token) = match check {
        TokenCheck::Valid(access) => return Ok(access),
        TokenCheck::NeedsRefresh {
            cfg,
            meta,
            refresh_token,
        } => (cfg, meta, refresh_token),
    };

    let token_url = Url::parse(&endpoints.token_url)
        .map_err(|_| "URL de token Google inválida.".to_string())?;
    let http = net::client(&token_url, REQUEST_TIMEOUT)?;
    let mut form: Vec<(&str, &str)> = vec![
        ("grant_type", "refresh_token"),
        ("refresh_token", &refresh_token),
        ("client_id", &cfg.client_id),
    ];
    if let Some(secret) = cfg.client_secret.as_deref() {
        form.push(("client_secret", secret));
    }

    let resp = http
        .post(token_url)
        .form(&form)
        .send()
        .await
        .map_err(|e| format!("Falha ao renovar acesso Google: {e}"))?;
    let status = resp.status();
    let body = net::read_capped(resp, MAX_OAUTH_RESPONSE).await?;
    if !status.is_success() {
        let detail = net::error_detail(&body);
        if status.as_u16() == 400 || status.as_u16() == 401 {
            let _ = with_store_blocking(store, |s| s.clear(KEY_ACCESS_TOKEN)).await;
            return Err(format!(
                "Sua sessão Google expirou ou foi revogada ({detail}). Faça login novamente."
            ));
        }
        return Err(format!(
            "Erro ao renovar sessão Google ({status}): {detail}"
        ));
    }

    let refreshed: OAuthTokenResponse = serde_json::from_slice(&body)
        .map_err(|_| "Resposta de renovação de token Google inválida.".to_string())?;
    if refreshed.access_token.trim().is_empty() {
        return Err("O Google retornou access_token vazio ao renovar.".into());
    }
    let access_token = refreshed.access_token;
    let new_refresh = refreshed.refresh_token.filter(|s| !s.is_empty());
    meta.expires_at_ms =
        now_utc_ms().saturating_add(refreshed.expires_in.unwrap_or(3600).max(60) * 1000);
    let access_to_store = access_token.clone();
    with_store_blocking(store, move |s| {
        s.set(KEY_ACCESS_TOKEN, &access_to_store)?;
        if let Some(ref refresh) = new_refresh {
            s.set(KEY_REFRESH_TOKEN, refresh)?;
        }
        if let Ok(meta_json) = serde_json::to_string(&meta) {
            let _ = s.set(KEY_ACCOUNT_META, &meta_json);
        }
        Ok(())
    })
    .await?;
    Ok(access_token)
}

// ---------- L7.2: Empacotamento, Google Drive e Restauração ----------

fn read_json_value(path: &Path) -> Option<Value> {
    let bytes = fs::read(path).ok()?;
    let clean = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(&bytes);
    if clean.iter().all(u8::is_ascii_whitespace) {
        return None;
    }
    serde_json::from_slice::<Value>(clean).ok()
}

fn is_safe_entry_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && !id.contains('/')
        && !id.contains('\\')
        && !id.contains("..")
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
}

fn build_backup_package_at(
    tasks_dir: &Path,
    notes_dir: &Path,
    personas_dir: &Path,
    config_dir: &Path,
    now_ms: i64,
) -> Result<LumenBackupPackage, String> {
    let mut notes = Vec::new();
    if let Ok(entries) = fs::read_dir(notes_dir) {
        let mut dirs: Vec<(String, PathBuf)> = entries
            .flatten()
            .filter_map(|e| {
                let id = e.file_name().to_string_lossy().into_owned();
                if is_safe_entry_id(&id) {
                    Some((id, e.path()))
                } else {
                    None
                }
            })
            .collect();
        dirs.sort_by(|a, b| a.0.cmp(&b.0));
        for (id, path) in dirs {
            if let Some(note_json) = read_json_value(&path.join("note.json")) {
                notes.push(BackupNoteEntry {
                    id,
                    note: note_json,
                });
            }
        }
    }

    let payload = BackupPayload {
        tasks_todo: read_json_value(&tasks_dir.join("todo.json")),
        tasks_shortcuts: read_json_value(&tasks_dir.join("shortcut_settings.json")),
        tasks_sync: read_json_value(&tasks_dir.join("sync.json")),
        notes,
        personas: read_json_value(&personas_dir.join("personas.json")),
        persona_comment_settings: read_json_value(&personas_dir.join("comment_settings.json")),
        app_settings: read_json_value(&config_dir.join("settings.json")),
    };
    let canonical = serde_json::to_vec(&payload).map_err(|e| e.to_string())?;
    let sha256 = sha256_hex(&canonical);

    Ok(LumenBackupPackage {
        schema_version: BACKUP_SCHEMA_VERSION,
        app: DRIVE_DEVICE_FOLDER.into(),
        device: DRIVE_DEVICE_FOLDER.into(),
        created_at_ms: now_ms,
        created_at: iso_utc(now_ms),
        payload,
        sha256,
    })
}

fn escape_drive_query_literal(value: &str) -> String {
    value.replace('\\', "\\\\").replace('\'', "\\'")
}

#[derive(Deserialize)]
struct DriveFilesListResponse {
    #[serde(default)]
    files: Vec<DriveFileEntry>,
}

#[derive(Deserialize)]
struct DriveFileEntry {
    id: String,
}

async fn drive_find_item(
    http: &reqwest::Client,
    endpoints: &GoogleEndpoints,
    token: &str,
    name: &str,
    parent_id: Option<&str>,
    is_folder: bool,
) -> Result<Option<String>, String> {
    let mut url = Url::parse(&endpoints.drive_files_url)
        .map_err(|_| "URL da API do Google Drive inválida.".to_string())?;
    let escaped_name = escape_drive_query_literal(name);
    let mime_clause = if is_folder {
        "mimeType = 'application/vnd.google-apps.folder'"
    } else {
        "mimeType != 'application/vnd.google-apps.folder'"
    };
    let parent_clause = match parent_id {
        Some(pid) => format!("'{}' in parents", escape_drive_query_literal(pid)),
        None => "'root' in parents".to_string(),
    };
    let q = format!(
        "name = '{escaped_name}' and {mime_clause} and {parent_clause} and trashed = false"
    );
    url.query_pairs_mut()
        .append_pair("q", &q)
        .append_pair("spaces", "drive")
        .append_pair("fields", "files(id,name)")
        .append_pair("pageSize", "10");

    let resp = http
        .get(url)
        .bearer_auth(token)
        .send()
        .await
        .map_err(|e| format!("Falha ao consultar o Google Drive: {e}"))?;
    let status = resp.status();
    let body = net::read_capped(resp, net::MAX_BODY).await?;
    if !status.is_success() {
        return Err(format!(
            "Erro ao consultar Google Drive ({status}): {}",
            net::error_detail(&body)
        ));
    }
    let list: DriveFilesListResponse = serde_json::from_slice(&body)
        .map_err(|_| "Resposta inválida ao listar arquivos no Google Drive.".to_string())?;
    Ok(list.files.into_iter().next().map(|f| f.id))
}

async fn drive_create_folder(
    http: &reqwest::Client,
    endpoints: &GoogleEndpoints,
    token: &str,
    name: &str,
    parent_id: Option<&str>,
) -> Result<String, String> {
    let mut url = Url::parse(&endpoints.drive_files_url)
        .map_err(|_| "URL da API do Google Drive inválida.".to_string())?;
    url.query_pairs_mut().append_pair("fields", "id");

    let mut meta = Map::new();
    meta.insert("name".into(), Value::String(name.into()));
    meta.insert(
        "mimeType".into(),
        Value::String("application/vnd.google-apps.folder".into()),
    );
    if let Some(pid) = parent_id {
        meta.insert(
            "parents".into(),
            Value::Array(vec![Value::String(pid.into())]),
        );
    }

    let resp = http
        .post(url)
        .bearer_auth(token)
        .json(&meta)
        .send()
        .await
        .map_err(|e| format!("Falha ao criar pasta no Google Drive: {e}"))?;
    let status = resp.status();
    let body = net::read_capped(resp, net::MAX_BODY).await?;
    if !status.is_success() {
        return Err(format!(
            "Erro ao criar pasta '{name}' no Google Drive ({status}): {}",
            net::error_detail(&body)
        ));
    }
    let created: DriveFileEntry = serde_json::from_slice(&body)
        .map_err(|_| "Resposta inválida ao criar pasta no Google Drive.".to_string())?;
    Ok(created.id)
}

async fn ensure_device_folder(
    http: &reqwest::Client,
    endpoints: &GoogleEndpoints,
    token: &str,
    create_if_missing: bool,
) -> Result<String, String> {
    let root_id =
        match drive_find_item(http, endpoints, token, DRIVE_ROOT_FOLDER, None, true).await? {
            Some(id) => id,
            None if create_if_missing => {
                drive_create_folder(http, endpoints, token, DRIVE_ROOT_FOLDER, None).await?
            }
            None => {
                return Err(format!(
                    "Pasta '{DRIVE_ROOT_FOLDER}' ainda não existe no Google Drive."
                ))
            }
        };
    let device_id = match drive_find_item(
        http,
        endpoints,
        token,
        DRIVE_DEVICE_FOLDER,
        Some(&root_id),
        true,
    )
    .await?
    {
        Some(id) => id,
        None if create_if_missing => {
            drive_create_folder(http, endpoints, token, DRIVE_DEVICE_FOLDER, Some(&root_id)).await?
        }
        None => {
            return Err(format!(
                "Subpasta '{DRIVE_FOLDER_DISPLAY}' ainda não existe no Google Drive."
            ))
        }
    };
    Ok(device_id)
}

fn build_multipart_related(boundary: &str, metadata_json: &[u8], content_json: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(metadata_json.len() + content_json.len() + 256);
    out.extend_from_slice(
        format!("--{boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n").as_bytes(),
    );
    out.extend_from_slice(metadata_json);
    out.extend_from_slice(
        format!("\r\n--{boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n")
            .as_bytes(),
    );
    out.extend_from_slice(content_json);
    out.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
    out
}

struct BuiltBackupPackage {
    bytes: Vec<u8>,
    created_at: String,
    sha256: String,
    notes_count: usize,
    tasks_included: bool,
}

async fn run_backup_now(
    store: &impl CredentialStore,
    endpoints: &GoogleEndpoints,
    tasks_dir: &Path,
    notes_dir: &Path,
    personas_dir: &Path,
    config_dir: &Path,
    now_ms: i64,
) -> Result<GoogleBackupStatus, String> {
    let _in_flight = BackupInFlightGuard::try_acquire(&BACKUP_IN_FLIGHT);
    let res = run_backup_inner(
        store,
        endpoints,
        tasks_dir,
        notes_dir,
        personas_dir,
        config_dir,
        now_ms,
    )
    .await;
    if let Err(err) = &res {
        let err_msg = err.clone();
        let _guard = BACKUP_LOCK.lock().await;
        let _ = with_store_blocking(store, move |s| {
            let mut meta = read_backup_meta(s);
            meta.last_error = Some(err_msg);
            write_backup_meta(s, &meta)
        })
        .await;
    }
    res
}

async fn run_backup_inner(
    store: &impl CredentialStore,
    endpoints: &GoogleEndpoints,
    tasks_dir: &Path,
    notes_dir: &Path,
    personas_dir: &Path,
    config_dir: &Path,
    now_ms: i64,
) -> Result<GoogleBackupStatus, String> {
    let token = ensure_valid_access_token(store, endpoints).await?;
    let drive_base = Url::parse(&endpoints.drive_files_url)
        .map_err(|_| "URL do Google Drive inválida.".to_string())?;
    let http = net::client(&drive_base, Duration::from_secs(60))?;

    let built = {
        let _guard = BACKUP_LOCK.lock().await;
        let tasks_dir = tasks_dir.to_path_buf();
        let notes_dir = notes_dir.to_path_buf();
        let personas_dir = personas_dir.to_path_buf();
        let config_dir = config_dir.to_path_buf();
        tokio::task::spawn_blocking(move || -> Result<BuiltBackupPackage, String> {
            let package = build_backup_package_at(
                &tasks_dir,
                &notes_dir,
                &personas_dir,
                &config_dir,
                now_ms,
            )?;
            let bytes = serde_json::to_vec(&package).map_err(|e| e.to_string())?;
            Ok(BuiltBackupPackage {
                bytes,
                created_at: package.created_at,
                sha256: package.sha256,
                notes_count: package.payload.notes.len(),
                tasks_included: package.payload.tasks_todo.is_some(),
            })
        })
        .await
        .map_err(|e| format!("Falha ao empacotar backup local: {e}"))??
    };
    let BuiltBackupPackage {
        bytes: package_bytes,
        created_at,
        sha256,
        notes_count,
        tasks_included,
    } = built;

    let device_folder_id = ensure_device_folder(&http, endpoints, &token, true).await?;
    let existing_file_id = drive_find_item(
        &http,
        endpoints,
        &token,
        DRIVE_BACKUP_FILENAME,
        Some(&device_folder_id),
        false,
    )
    .await?;

    let mut meta = Map::new();
    meta.insert("name".into(), Value::String(DRIVE_BACKUP_FILENAME.into()));
    meta.insert("mimeType".into(), Value::String("application/json".into()));
    let (method, upload_url) = if let Some(file_id) = existing_file_id.as_deref() {
        let base = endpoints.drive_upload_url.trim_end_matches('/');
        (
            reqwest::Method::PATCH,
            Url::parse(&format!("{base}/{file_id}?uploadType=multipart&fields=id"))
                .map_err(|_| "URL de upload do Drive inválida.".to_string())?,
        )
    } else {
        meta.insert(
            "parents".into(),
            Value::Array(vec![Value::String(device_folder_id)]),
        );
        let base = endpoints.drive_upload_url.trim_end_matches('/');
        (
            reqwest::Method::POST,
            Url::parse(&format!("{base}?uploadType=multipart&fields=id"))
                .map_err(|_| "URL de upload do Drive inválida.".to_string())?,
        )
    };
    let meta_bytes = serde_json::to_vec(&meta).map_err(|e| e.to_string())?;
    let boundary = format!("lumen_backup_{}", random_base64url(12)?);
    let boundary_for_body = boundary.clone();
    let multipart_body = tokio::task::spawn_blocking(move || {
        build_multipart_related(&boundary_for_body, &meta_bytes, &package_bytes)
    })
    .await
    .map_err(|e| format!("Falha ao montar corpo multipart do backup: {e}"))?;

    let resp = http
        .request(method, upload_url)
        .bearer_auth(&token)
        .header(
            reqwest::header::CONTENT_TYPE,
            format!("multipart/related; boundary={boundary}"),
        )
        .body(multipart_body)
        .send()
        .await
        .map_err(|e| format!("Falha ao enviar backup ao Google Drive: {e}"))?;
    let status = resp.status();
    let body = net::read_capped(resp, net::MAX_BODY).await?;
    if !status.is_success() {
        return Err(format!(
            "Google Drive rejeitou o envio do backup ({status}): {}",
            net::error_detail(&body)
        ));
    }
    let uploaded: DriveFileEntry = serde_json::from_slice(&body)
        .map_err(|_| "Resposta inválida após enviar backup ao Google Drive.".to_string())?;

    let uploaded_id = uploaded.id.clone();
    let sha256_for_meta = sha256.clone();
    {
        let _guard = BACKUP_LOCK.lock().await;
        with_store_blocking(store, move |s| {
            let mut backup_meta = read_backup_meta(s);
            backup_meta.last_backup_at_ms = Some(now_ms);
            backup_meta.last_backup_file_id = Some(uploaded_id);
            backup_meta.last_backup_sha256 = Some(sha256_for_meta);
            backup_meta.last_error = None;
            write_backup_meta(s, &backup_meta)
        })
        .await?;
    }

    Ok(GoogleBackupStatus {
        drive_folder: DRIVE_FOLDER_DISPLAY.into(),
        file_id: uploaded.id,
        created_at,
        created_at_ms: now_ms,
        sha256,
        notes_count,
        tasks_included,
    })
}

fn write_json_atomic(path: &Path, val: &Value) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(val).map_err(|e| e.to_string())?;
    write_atomic(path, &bytes)
}

#[allow(clippy::too_many_arguments)]
async fn restore_backup_at(
    store: &impl CredentialStore,
    endpoints: &GoogleEndpoints,
    tasks_dir: &Path,
    notes_dir: &Path,
    personas_dir: &Path,
    config_dir: &Path,
    safety_dir: &Path,
    now_ms: i64,
) -> Result<GoogleRestoreSummary, String> {
    let token = ensure_valid_access_token(store, endpoints).await?;
    let drive_base = Url::parse(&endpoints.drive_files_url)
        .map_err(|_| "URL do Google Drive inválida.".to_string())?;
    let http = net::client(&drive_base, Duration::from_secs(60))?;

    let device_folder_id = ensure_device_folder(&http, endpoints, &token, false).await?;
    let file_id = drive_find_item(
        &http,
        endpoints,
        &token,
        DRIVE_BACKUP_FILENAME,
        Some(&device_folder_id),
        false,
    )
    .await?
    .ok_or_else(|| {
        format!("Nenhum backup encontrado em '{DRIVE_FOLDER_DISPLAY}/{DRIVE_BACKUP_FILENAME}'.")
    })?;

    let download_url = Url::parse(&format!(
        "{}/{}?alt=media",
        endpoints.drive_files_url.trim_end_matches('/'),
        file_id
    ))
    .map_err(|_| "URL de download do Drive inválida.".to_string())?;
    let resp = http
        .get(download_url)
        .bearer_auth(&token)
        .send()
        .await
        .map_err(|e| format!("Falha ao baixar backup do Google Drive: {e}"))?;
    let status = resp.status();
    let bytes = net::read_capped(resp, MAX_BACKUP_BYTES).await?;
    if !status.is_success() {
        return Err(format!(
            "Erro ao baixar backup do Google Drive ({status}): {}",
            net::error_detail(&bytes)
        ));
    }

    let _guard = BACKUP_LOCK.lock().await;
    let tasks_dir = tasks_dir.to_path_buf();
    let notes_dir = notes_dir.to_path_buf();
    let personas_dir = personas_dir.to_path_buf();
    let config_dir = config_dir.to_path_buf();
    let safety_dir = safety_dir.to_path_buf();
    let summary = tokio::task::spawn_blocking(move || -> Result<GoogleRestoreSummary, String> {
        let pkg: LumenBackupPackage = serde_json::from_slice(&bytes)
            .map_err(|_| "Arquivo de backup no Google Drive tem formato inválido.".to_string())?;
        if pkg.schema_version != BACKUP_SCHEMA_VERSION {
            return Err(format!(
                "Versão de backup não suportada: v{} (esperada v{}).",
                pkg.schema_version, BACKUP_SCHEMA_VERSION
            ));
        }
        let expected_sha =
            sha256_hex(&serde_json::to_vec(&pkg.payload).map_err(|e| e.to_string())?);
        if !expected_sha.eq_ignore_ascii_case(&pkg.sha256) {
            return Err(
                "O backup no Google Drive falhou na verificação de integridade (SHA-256).".into(),
            );
        }
        for entry in &pkg.payload.notes {
            if !is_safe_entry_id(&entry.id) {
                return Err("Backup contém identificador de nota inválido.".into());
            }
        }

        let safety =
            build_backup_package_at(&tasks_dir, &notes_dir, &personas_dir, &config_dir, now_ms)?;
        let safety_bytes = serde_json::to_vec_pretty(&safety).map_err(|e| e.to_string())?;
        write_atomic(&safety_dir.join("pre-restore.json"), &safety_bytes).map_err(|e| {
            format!("Não foi possível gravar o snapshot de segurança antes da restauração: {e}")
        })?;

        let mut tasks_restored = false;
        if let Some(ref todo) = pkg.payload.tasks_todo {
            write_json_atomic(&tasks_dir.join("todo.json"), todo)?;
            tasks_restored = true;
        }
        if let Some(ref shortcuts) = pkg.payload.tasks_shortcuts {
            write_json_atomic(&tasks_dir.join("shortcut_settings.json"), shortcuts)?;
        }
        if let Some(ref sync) = pkg.payload.tasks_sync {
            write_json_atomic(&tasks_dir.join("sync.json"), sync)?;
        }

        let mut notes_restored = 0usize;
        for entry in &pkg.payload.notes {
            write_json_atomic(&notes_dir.join(&entry.id).join("note.json"), &entry.note)?;
            notes_restored += 1;
        }

        let mut personas_restored = false;
        if let Some(ref personas) = pkg.payload.personas {
            write_json_atomic(&personas_dir.join("personas.json"), personas)?;
            personas_restored = true;
        }
        if let Some(ref comment_cfg) = pkg.payload.persona_comment_settings {
            write_json_atomic(&personas_dir.join("comment_settings.json"), comment_cfg)?;
        }

        let mut settings_restored = false;
        if let Some(ref app_cfg) = pkg.payload.app_settings {
            if app_cfg.is_object() {
                let settings_path = config_dir.join("settings.json");
                let current_cfg = read_json_value(&settings_path);
                let merged = crate::backup::merged_settings(current_cfg.as_ref(), app_cfg);
                write_json_atomic(&settings_path, &merged)?;
                settings_restored = true;
            }
        }

        Ok(GoogleRestoreSummary {
            backup_created_at: pkg.created_at,
            sha256: pkg.sha256,
            tasks_restored,
            notes_restored,
            personas_restored,
            settings_restored,
            safety_snapshot: "BackupRestoreSafety/pre-restore.json".into(),
        })
    })
    .await
    .map_err(|e| format!("Falha ao verificar e gravar backup restaurado: {e}"))??;

    with_store_blocking(store, move |s| {
        let mut meta = read_backup_meta(s);
        meta.last_restore_at_ms = Some(now_ms);
        meta.last_error = None;
        write_backup_meta(s, &meta)
    })
    .await?;

    Ok(summary)
}

// ---------- L7.3: Google Calendar ----------

#[derive(Deserialize)]
struct CalendarEventDateTime {
    #[serde(rename = "dateTime")]
    date_time: Option<String>,
    date: Option<String>,
    #[serde(rename = "timeZone")]
    time_zone: Option<String>,
}

#[derive(Deserialize)]
struct CalendarAttendeeRaw {
    email: Option<String>,
    #[serde(rename = "displayName")]
    display_name: Option<String>,
    #[serde(rename = "self")]
    is_self: Option<bool>,
}

#[derive(Deserialize)]
struct CalendarOrganizerRaw {
    email: Option<String>,
    #[serde(rename = "displayName")]
    display_name: Option<String>,
}

#[derive(Deserialize)]
struct CalendarEventRaw {
    id: Option<String>,
    summary: Option<String>,
    description: Option<String>,
    location: Option<String>,
    status: Option<String>,
    #[serde(rename = "htmlLink")]
    html_link: Option<String>,
    start: Option<CalendarEventDateTime>,
    end: Option<CalendarEventDateTime>,
    #[serde(rename = "hangoutLink")]
    hangout_link: Option<String>,
    #[serde(rename = "conferenceData")]
    conference_data: Option<CalendarConferenceData>,
    #[serde(default)]
    attendees: Vec<CalendarAttendeeRaw>,
    organizer: Option<CalendarOrganizerRaw>,
}

#[derive(Deserialize)]
struct CalendarConferenceData {
    #[serde(default, rename = "entryPoints")]
    entry_points: Vec<CalendarEntryPoint>,
}

#[derive(Deserialize)]
struct CalendarEntryPoint {
    #[serde(rename = "entryPointType")]
    kind: Option<String>,
    uri: Option<String>,
}

#[derive(Deserialize)]
struct CalendarListRaw {
    #[serde(default)]
    items: Vec<CalendarEventRaw>,
    #[serde(default, rename = "nextPageToken")]
    next_page_token: Option<String>,
}

fn map_calendar_event(raw: CalendarEventRaw) -> Option<GoogleCalendarEvent> {
    if raw.status.as_deref() == Some("cancelled") {
        return None;
    }
    let id = raw.id.filter(|s| !s.trim().is_empty())?;
    let start_obj = raw.start?;
    let (start, all_day) = match (&start_obj.date_time, &start_obj.date) {
        (Some(dt), _) => (dt.clone(), false),
        (None, Some(d)) => (d.clone(), true),
        (None, None) => return None,
    };
    let time_zone = start_obj
        .time_zone
        .clone()
        .or_else(|| raw.end.as_ref().and_then(|e| e.time_zone.clone()))
        .filter(|s| !s.trim().is_empty());
    let end = raw
        .end
        .and_then(|e| e.date_time.or(e.date))
        .unwrap_or_else(|| start.clone());
    let meeting_link = crate::agenda::reuniao::first_meeting_link(
        std::iter::once(raw.hangout_link.as_deref())
            .chain(raw.conference_data.iter().flat_map(|c| {
                c.entry_points
                    .iter()
                    .filter(|e| e.kind.as_deref() == Some("video"))
                    .map(|e| e.uri.as_deref())
            }))
            .chain([raw.location.as_deref(), raw.description.as_deref()]),
    );
    let attendees: Vec<GoogleCalendarAttendee> = raw
        .attendees
        .into_iter()
        .filter(|a| a.is_self != Some(true))
        .filter_map(|a| {
            let name = a
                .display_name
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            let email = a
                .email
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            if name.is_none() && email.is_none() {
                None
            } else {
                Some(GoogleCalendarAttendee { name, email })
            }
        })
        .collect();
    let organizer = raw.organizer.and_then(|o| {
        let name = o
            .display_name
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let email = o
            .email
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        if name.is_none() && email.is_none() {
            None
        } else {
            Some(GoogleCalendarAttendee { name, email })
        }
    });
    Some(GoogleCalendarEvent {
        id,
        summary: raw
            .summary
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "(Sem título)".into()),
        description: raw.description,
        location: raw.location,
        start,
        end,
        all_day,
        html_link: raw.html_link,
        status: raw.status,
        time_zone,
        meeting_link,
        attendees,
        organizer,
    })
}

const AGENDA_EVENT_CAP: usize = 100;
// shortcut: 8 páginas de 50, aumentar se a agenda principal passar de 400 eventos na janela.
const CALENDAR_PAGE_CAP: usize = 8;

#[derive(Clone)]
struct AgendaCacheEntry {
    email: Option<String>,
    events: Vec<GoogleCalendarEvent>,
}

fn clear_agenda_cache(cache: &Mutex<Option<AgendaCacheEntry>>) {
    if let Ok(mut slot) = cache.lock() {
        *slot = None;
    }
}

fn cached_agenda(
    cache: &Mutex<Option<AgendaCacheEntry>>,
    email: &Option<String>,
) -> Option<Vec<GoogleCalendarEvent>> {
    let slot = cache.lock().ok()?;
    let entry = slot.as_ref()?;
    if entry.email != *email {
        return None;
    }
    Some(entry.events.clone())
}

fn remember_agenda(
    cache: &Mutex<Option<AgendaCacheEntry>>,
    email: Option<String>,
    events: Vec<GoogleCalendarEvent>,
) {
    if let Ok(mut slot) = cache.lock() {
        *slot = Some(AgendaCacheEntry { email, events });
    }
}

/// Próxima reunião conhecida no cache em memória da agenda Google (sem rede nem timer):
/// devolve `(chave_opaca, inicio_ms, pauta_disponivel)`.
#[allow(dead_code)]
pub(crate) fn proxima_reuniao_em_cache(agora_ms: i64) -> Option<(String, i64, bool)> {
    let slot = AGENDA_CACHE.lock().ok()?;
    let entry = slot.as_ref()?;
    entry
        .events
        .iter()
        .filter(|e| !e.all_day)
        .filter_map(|e| {
            let (start_ms, _) = crate::agenda::fontes::parse_rfc3339(&e.start)?;
            (start_ms >= agora_ms).then(|| {
                let chave = crate::sealed_store::hash_id("ev", &format!("google:{}", e.id));
                (chave, start_ms, true)
            })
        })
        .min_by_key(|(_, start_ms, _)| *start_ms)
}

/// Confirma em memória (sem rede) se a reunião identificada por `chave` ainda está por começar no cache.
#[allow(dead_code)]
pub(crate) fn reuniao_em_cache_disponivel(chave: &str, agora_ms: i64) -> bool {
    let Ok(slot) = AGENDA_CACHE.lock() else {
        return false;
    };
    let Some(entry) = slot.as_ref() else {
        return false;
    };
    entry.events.iter().filter(|e| !e.all_day).any(|e| {
        crate::agenda::fontes::parse_rfc3339(&e.start).is_some_and(|(start_ms, _)| {
            start_ms >= agora_ms
                && crate::sealed_store::hash_id("ev", &format!("google:{}", e.id)) == chave
        })
    })
}

fn agenda_view(
    state: &str,
    email: Option<String>,
    stale: bool,
    events: Vec<GoogleCalendarEvent>,
) -> GoogleAgendaSnapshot {
    let message = match state {
        "not_connected" => Some("Não conectado.".into()),
        "reconnect" => Some("Reconecte o Google Agenda.".into()),
        "offline" => Some("Sem conexão com o Google Agenda.".into()),
        "empty" => Some("Sem eventos.".into()),
        _ => None,
    };
    GoogleAgendaSnapshot {
        state: state.into(),
        account_email: email,
        calendar_id: "primary".into(),
        calendar_name: "principal".into(),
        stale,
        events,
        message,
    }
}

fn classify_agenda_error(err: &str) -> &'static str {
    if err.contains("não configurada") || err.contains("desconectada") {
        "not_connected"
    } else if err.contains("revogada")
        || err.contains("Entre novamente")
        || err.contains("Faça login novamente")
        || err.contains("(401")
        || err.contains("(403")
    {
        "reconnect"
    } else {
        "offline"
    }
}

async fn list_primary_events(
    store: &impl CredentialStore,
    endpoints: &GoogleEndpoints,
    time_min: Option<&str>,
    time_max: Option<&str>,
    limit: usize,
    now_ms: i64,
) -> Result<Vec<GoogleCalendarEvent>, String> {
    let token = ensure_valid_access_token(store, endpoints).await?;
    let min_str =
        clean_opt(time_min).unwrap_or_else(|| iso_utc(now_ms.saturating_sub(6 * 60 * 60 * 1000)));
    let max_str = clean_opt(time_max)
        .unwrap_or_else(|| iso_utc(now_ms.saturating_add(14 * 24 * 60 * 60 * 1000)));
    let page_size = limit.clamp(1, 50).to_string();
    let mut page_token: Option<String> = None;
    let mut out = Vec::new();

    for _ in 0..CALENDAR_PAGE_CAP {
        if out.len() >= limit {
            break;
        }
        let mut url = Url::parse(&endpoints.calendar_events_url)
            .map_err(|_| "URL do Google Calendar inválida.".to_string())?;
        {
            let mut query = url.query_pairs_mut();
            query
                .append_pair("singleEvents", "true")
                .append_pair("orderBy", "startTime")
                .append_pair("timeMin", &min_str)
                .append_pair("timeMax", &max_str)
                .append_pair("maxResults", &page_size);
            if let Some(token) = page_token.as_deref() {
                query.append_pair("pageToken", token);
            }
        }

        let http = net::client(&url, REQUEST_TIMEOUT)?;
        let resp = http
            .get(url)
            .bearer_auth(&token)
            .send()
            .await
            .map_err(|e| format!("Falha ao consultar Google Calendar: {e}"))?;
        let status = resp.status();
        let body = net::read_capped(resp, net::MAX_BODY).await?;
        if !status.is_success() {
            return Err(format!(
                "Google Calendar retornou erro ({status}): {}",
                net::error_detail(&body)
            ));
        }
        let parsed: CalendarListRaw = serde_json::from_slice(&body)
            .map_err(|_| "Resposta inválida do Google Calendar.".to_string())?;
        for item in parsed.items {
            if let Some(event) = map_calendar_event(item) {
                out.push(event);
                if out.len() >= limit {
                    break;
                }
            }
        }
        let Some(next) = parsed.next_page_token.filter(|s| !s.trim().is_empty()) else {
            break;
        };
        if out.len() >= limit || page_token.as_deref() == Some(next.as_str()) {
            break;
        }
        page_token = Some(next);
    }
    Ok(out)
}

async fn disconnect_google(
    store: &impl CredentialStore,
    endpoints: &GoogleEndpoints,
    cache: &Mutex<Option<AgendaCacheEntry>>,
) -> Result<GoogleStatus, String> {
    let status = sign_out_with(store, endpoints).await?;
    clear_agenda_cache(cache);
    Ok(status)
}

async fn agenda_snapshot_with(
    store: &impl CredentialStore,
    endpoints: &GoogleEndpoints,
    cache: &Mutex<Option<AgendaCacheEntry>>,
    time_min: Option<&str>,
    time_max: Option<&str>,
    now_ms: i64,
) -> GoogleAgendaSnapshot {
    let status = match build_status(store) {
        Ok(status) => status,
        Err(_) => return agenda_view("offline", None, false, Vec::new()),
    };
    if !status.configured || read_account_meta(store).is_none() {
        clear_agenda_cache(cache);
        return agenda_view("not_connected", None, false, Vec::new());
    }
    if !status.connected {
        clear_agenda_cache(cache);
        return agenda_view("reconnect", status.email, false, Vec::new());
    }

    let email = status.email.clone();
    match list_primary_events(
        store,
        endpoints,
        time_min,
        time_max,
        AGENDA_EVENT_CAP,
        now_ms,
    )
    .await
    {
        Ok(events) => {
            let state = if events.is_empty() { "empty" } else { "ready" };
            remember_agenda(cache, email.clone(), events.clone());
            agenda_view(state, email, false, events)
        }
        Err(err) => {
            let kind = classify_agenda_error(&err);
            if kind == "offline" {
                if let Some(events) = cached_agenda(cache, &email) {
                    return agenda_view("offline", email, true, events);
                }
                return agenda_view("offline", email, false, Vec::new());
            }
            clear_agenda_cache(cache);
            let shown_email = if kind == "not_connected" { None } else { email };
            agenda_view(kind, shown_email, false, Vec::new())
        }
    }
}

fn format_offset_rfc3339(offset_minutes: i64) -> String {
    let sign = if offset_minutes < 0 { '-' } else { '+' };
    let abs = offset_minutes.abs();
    format!("{sign}{:02}:{:02}", abs / 60, abs % 60)
}

/// O campo `timeZone` do Calendar: só os nomes IANA; um deslocamento fixo ("+01:00") já vai no `dateTime`.
fn tz_field(tz: &str) -> Option<String> {
    if tz.starts_with('+') || tz.starts_with('-') {
        None
    } else {
        Some(tz.to_string())
    }
}

/// Início e fim do evento a partir da data (`aaaa-mm-dd`), da hora opcional e do fuso. Sem hora, o
/// evento é de dia inteiro. Compartilhado entre a tarefa (L7) e a proposta de evento (J4).
fn start_end_payloads(
    date_raw: &str,
    time_opt: Option<&str>,
    duration_minutes: Option<i32>,
    tz: &str,
) -> Result<(CalendarDateTimePayload, CalendarDateTimePayload), String> {
    let (y, m, d) = parse_date(date_raw).ok_or_else(|| "Data inválida.".to_string())?;
    let (start, end) = if let Some(time_str) = time_opt {
        let (hh, mm) = parse_time(time_str).ok_or_else(|| "Horário inválido.".to_string())?;
        let duration = duration_minutes.unwrap_or(30).clamp(5, 480) as i64;
        let tz = if tz.trim().is_empty() {
            TODO_TIME_ZONE
        } else {
            tz.trim()
        };
        let offset = effective_offset_minutes(tz);
        let offset_str = format_offset_rfc3339(offset);

        let start_day = days_from_civil(y, m, d);
        let start_total_min = hh * 60 + mm;
        let end_total_min = start_total_min + duration;
        let extra_days = end_total_min.div_euclid(1440);
        let end_tod_min = end_total_min.rem_euclid(1440);
        let (ey, em, ed) = civil_from_days(start_day + extra_days);
        let end_date_str = format_date(ey, em, ed);

        let start_iso = format!("{date_raw}T{hh:02}:{mm:02}:00{offset_str}");
        let end_iso = format!(
            "{end_date_str}T{:02}:{:02}:00{offset_str}",
            end_tod_min / 60,
            end_tod_min % 60
        );
        (
            CalendarDateTimePayload {
                date_time: Some(start_iso),
                time_zone: tz_field(tz),
                date: None,
            },
            CalendarDateTimePayload {
                date_time: Some(end_iso),
                time_zone: tz_field(tz),
                date: None,
            },
        )
    } else {
        let next_day = civil_from_days(days_from_civil(y, m, d) + 1);
        let end_date = format_date(next_day.0, next_day.1, next_day.2);
        (
            CalendarDateTimePayload {
                date_time: None,
                time_zone: None,
                date: Some(date_raw.to_string()),
            },
            CalendarDateTimePayload {
                date_time: None,
                time_zone: None,
                date: Some(end_date),
            },
        )
    };
    Ok((start, end))
}

fn build_calendar_event_payload(
    task: &TodoItem,
    input: &GoogleCreateEventInput,
) -> Result<CalendarCreateEventPayload, String> {
    if !input.confirmed {
        return Err("A criação de evento no Google Calendar exige confirmação explícita.".into());
    }
    let summary = task.text.trim();
    if summary.is_empty() {
        return Err("A tarefa precisa ter título antes de criar um evento.".into());
    }

    let date_raw = input
        .override_date
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or(task.due_date.as_deref())
        .ok_or_else(|| {
            "Defina uma data na tarefa antes de criar o evento no Google Calendar.".to_string()
        })?;
    if !is_valid_date(date_raw) {
        return Err(format!("Data inválida para evento do Calendar: {date_raw}"));
    }
    parse_date(date_raw).ok_or_else(|| "Data inválida.".to_string())?;

    let time_opt = match input
        .override_time
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or(task.due_time.as_deref())
    {
        Some(t) => {
            if !is_valid_time(t) {
                return Err(format!("Horário inválido para evento do Calendar: {t}"));
            }
            Some(t)
        }
        None => None,
    };

    let tz = task.time_zone.clone();
    let (start, end) = start_end_payloads(date_raw, time_opt, input.duration_minutes, &tz)?;

    let description = clean_opt(input.description.as_deref()).or_else(|| {
        if task.subtasks.is_empty() {
            Some("Criado pelo Lumen a partir de tarefa confirmada.".into())
        } else {
            let lines: Vec<String> = task
                .subtasks
                .iter()
                .map(|s| format!("- [{}] {}", if s.done { "x" } else { " " }, s.text))
                .collect();
            Some(lines.join("\n"))
        }
    });

    Ok(CalendarCreateEventPayload {
        summary: summary.to_string(),
        description,
        start,
        end,
    })
}

async fn create_event_from_task_with(
    store: &impl CredentialStore,
    endpoints: &GoogleEndpoints,
    task: &TodoItem,
    input: &GoogleCreateEventInput,
) -> Result<GoogleCalendarEvent, String> {
    let payload = build_calendar_event_payload(task, input)?;
    let token = ensure_valid_access_token(store, endpoints).await?;
    let mut url = Url::parse(&endpoints.calendar_events_url)
        .map_err(|_| "URL do Google Calendar inválida.".to_string())?;
    // Garante que nenhuma notificação ou convite seja disparado a terceiros.
    url.query_pairs_mut().append_pair("sendUpdates", "none");

    let http = net::client(&url, REQUEST_TIMEOUT)?;
    let resp = http
        .post(url)
        .bearer_auth(&token)
        .json(&payload)
        .send()
        .await
        .map_err(|e| format!("Falha ao criar evento no Google Calendar: {e}"))?;
    let status = resp.status();
    let body = net::read_capped(resp, net::MAX_BODY).await?;
    if !status.is_success() {
        return Err(format!(
            "Google Calendar recusou criar o evento ({status}): {}",
            net::error_detail(&body)
        ));
    }
    let created: CalendarEventRaw = serde_json::from_slice(&body)
        .map_err(|_| "Resposta inválida ao criar evento no Google Calendar.".to_string())?;
    map_calendar_event(created)
        .ok_or_else(|| "Evento criado no Calendar veio sem identificador válido.".into())
}

// ---------- J4: evento proposto e leitura da agenda para a visão unificada ----------

/// Um evento que o dono aceitou criar (J4.2, J4.4, J4.6): a proposta já foi conferida em
/// `agenda::proposta`; aqui só se monta o pedido e se fala com o Calendar.
#[derive(Debug, Clone)]
pub struct ProposalEvent {
    pub summary: String,
    pub description: Option<String>,
    /// `aaaa-mm-dd`.
    pub date: String,
    /// `hh:mm`; sem hora, evento de dia inteiro.
    pub time: Option<String>,
    pub duration_minutes: i32,
    /// "America/Sao_Paulo", "UTC" ou um deslocamento fixo ("+01:00").
    pub time_zone: String,
    /// Convidados: com eles o Calendar avisa as pessoas, então o clique é pedido toda vez (J4.3).
    pub guests: Vec<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
struct CalendarAttendeePayload {
    email: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
struct ProposalEventPayload {
    summary: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    description: Option<String>,
    start: CalendarDateTimePayload,
    end: CalendarDateTimePayload,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    attendees: Vec<CalendarAttendeePayload>,
}

fn build_proposal_payload(ev: &ProposalEvent) -> Result<ProposalEventPayload, String> {
    let summary = ev.summary.trim();
    if summary.is_empty() {
        return Err("O evento precisa de um título.".into());
    }
    if !is_valid_date(&ev.date) {
        return Err("Data inválida para o evento.".into());
    }
    if let Some(t) = ev.time.as_deref() {
        if !is_valid_time(t) {
            return Err("Horário inválido para o evento.".into());
        }
    }
    let (start, end) = start_end_payloads(
        &ev.date,
        ev.time.as_deref(),
        Some(ev.duration_minutes),
        &ev.time_zone,
    )?;
    Ok(ProposalEventPayload {
        summary: summary.to_string(),
        description: clean_opt(ev.description.as_deref()),
        start,
        end,
        attendees: ev
            .guests
            .iter()
            .map(|email| CalendarAttendeePayload {
                email: email.clone(),
            })
            .collect(),
    })
}

async fn create_proposed_event_with(
    store: &impl CredentialStore,
    endpoints: &GoogleEndpoints,
    ev: &ProposalEvent,
) -> Result<GoogleCalendarEvent, String> {
    let payload = build_proposal_payload(ev)?;
    let token = ensure_valid_access_token(store, endpoints).await?;
    let mut url = Url::parse(&endpoints.calendar_events_url)
        .map_err(|_| "URL do Google Calendar inválida.".to_string())?;
    // Sem convidados, ninguém é avisado; com convidados, o Calendar manda o convite (o dono clicou).
    url.query_pairs_mut().append_pair(
        "sendUpdates",
        if ev.guests.is_empty() { "none" } else { "all" },
    );
    let http = net::client(&url, REQUEST_TIMEOUT)?;
    let resp = http
        .post(url)
        .bearer_auth(&token)
        .json(&payload)
        .send()
        .await
        .map_err(|e| format!("Falha ao criar evento no Google Calendar: {e}"))?;
    let status = resp.status();
    let body = net::read_capped(resp, net::MAX_BODY).await?;
    if !status.is_success() {
        return Err(format!(
            "Google Calendar recusou criar o evento ({status}): {}",
            net::error_detail(&body)
        ));
    }
    let created: CalendarEventRaw = serde_json::from_slice(&body)
        .map_err(|_| "Resposta inválida ao criar evento no Google Calendar.".to_string())?;
    map_calendar_event(created)
        .ok_or_else(|| "Evento criado no Calendar veio sem identificador válido.".into())
}

/// Cria o evento já aceito pelo dono. Só `agenda::proposta` chama, depois do clique e do token.
pub async fn create_proposed_event(ev: &ProposalEvent) -> Result<GoogleCalendarEvent, String> {
    create_proposed_event_with(&SystemCredentialStore, &GoogleEndpoints::default(), ev).await
}

/// A leitura da agenda principal numa janela, a mesma de `google_agenda_snapshot` (estados "não
/// conectado", "reconectar" e "sem conexão" incluídos). Usada pela visão unificada (J4.1).
pub async fn agenda_in_range(time_min: &str, time_max: &str) -> GoogleAgendaSnapshot {
    agenda_snapshot_with(
        &SystemCredentialStore,
        &GoogleEndpoints::default(),
        &AGENDA_CACHE,
        Some(time_min),
        Some(time_max),
        now_utc_ms(),
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tasks::model::TodoPriority;
    use std::sync::atomic::AtomicUsize;

    #[derive(Clone, Default)]
    struct MemoryStore {
        map: Arc<Mutex<HashMap<String, String>>>,
    }

    impl CredentialStore for MemoryStore {
        fn get(&self, key: &str) -> Result<Option<String>, String> {
            Ok(self.map.lock().unwrap().get(key).cloned())
        }

        fn set(&self, key: &str, value: &str) -> Result<(), String> {
            self.map
                .lock()
                .unwrap()
                .insert(key.to_string(), value.to_string());
            Ok(())
        }

        fn clear(&self, key: &str) -> Result<(), String> {
            self.map.lock().unwrap().remove(key);
            Ok(())
        }
    }

    fn temp_workspace(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "lumen-google-test-{}-{}-{}",
            tag,
            std::process::id(),
            random_base64url(6).unwrap()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn make_jwt_with_claims(email: &str, name: &str, sub: &str) -> String {
        let header = URL_SAFE_NO_PAD.encode(br#"{"alg":"RS256"}"#);
        let payload = URL_SAFE_NO_PAD
            .encode(format!(r#"{{"email":"{email}","name":"{name}","sub":"{sub}"}}"#).as_bytes());
        format!("{header}.{payload}.sig")
    }

    fn sample_task(id: &str, date: Option<&str>, time: Option<&str>) -> TodoItem {
        TodoItem {
            id: id.into(),
            text: "Enviar relatório mensal".into(),
            due: "".into(),
            due_date: date.map(ToOwned::to_owned),
            due_time: time.map(ToOwned::to_owned),
            time_zone: TODO_TIME_ZONE.into(),
            alert_minutes: 15,
            priority: TodoPriority::Normal,
            tags: Vec::new(),
            subtasks: Vec::new(),
            recurrence: None,
            series_id: None,
            done: false,
            created_at: "2026-11-15T10:00:00Z".into(),
            done_at: None,
            snoozed_until: None,
            source: None,
            source_stale: false,
            original_due_date: None,
            rollover_count: 0,
            last_rollover_at: None,
            version: 1,
            deleted_at: None,
        }
    }

    #[test]
    fn parse_client_config_accepts_installed_json_web_json_or_raw_id() {
        let installed = r#"{"installed":{"client_id":"cid-123.apps.googleusercontent.com","client_secret":"sec-abc","redirect_uris":["http://localhost"]}}"#;
        let parsed = parse_client_config_input(installed, None).unwrap();
        assert_eq!(parsed.client_id, "cid-123.apps.googleusercontent.com");
        assert_eq!(parsed.client_secret.as_deref(), Some("sec-abc"));

        let web = r#"{"web":{"client_id":"cid-web.apps.googleusercontent.com"}}"#;
        let parsed_web = parse_client_config_input(web, Some("override-sec")).unwrap();
        assert_eq!(parsed_web.client_id, "cid-web.apps.googleusercontent.com");
        assert_eq!(parsed_web.client_secret.as_deref(), Some("override-sec"));

        let plain =
            parse_client_config_input("cid-plain.apps.googleusercontent.com", None).unwrap();
        assert_eq!(plain.client_id, "cid-plain.apps.googleusercontent.com");
        assert_eq!(plain.client_secret, None);

        assert!(parse_client_config_input("  ", None).is_err());
        assert!(parse_client_config_input("cid com espaco", None).is_err());
    }

    const DESKTOP_JSON: &str = r#"{"installed":{"client_id":"cid-file.apps.googleusercontent.com","client_secret":"sec-file","redirect_uris":["http://localhost"]}}"#;

    #[test]
    fn client_file_text_needs_a_desktop_client() {
        let ok = parse_client_file_text(DESKTOP_JSON).unwrap();
        assert_eq!(ok.client_id, "cid-file.apps.googleusercontent.com");
        assert_eq!(ok.client_secret.as_deref(), Some("sec-file"));
        let bom = format!("\u{feff}{DESKTOP_JSON}");
        assert!(parse_client_file_text(&bom).is_ok());

        let web = parse_client_file_text(r#"{"web":{"client_id":"w.apps.googleusercontent.com"}}"#)
            .unwrap_err();
        assert!(web.contains("App para computador"), "{web}");
        assert!(parse_client_file_text("não é json").is_err());
        assert!(parse_client_file_text(r#"{"installed":{}}"#).is_err());
        assert!(parse_client_file_text(r#"{"outro":1}"#).is_err());
        // O erro nunca repete o conteúdo do arquivo.
        let leak = parse_client_file_text(
            r#"{"installed":{"client_id":"com espaco","client_secret":"segredo-x"}}"#,
        )
        .unwrap_err();
        assert!(!leak.contains("segredo-x"));
    }

    #[test]
    fn import_client_file_saves_through_the_store_and_rejects_bad_files() {
        let dir = temp_workspace("client-file");
        let store = MemoryStore::default();
        let good = dir.join("client_secret_exemplo.test.json");
        fs::write(&good, DESKTOP_JSON).unwrap();
        let status = import_client_file(&store, &good).unwrap();
        assert!(status.configured && status.has_client_secret);
        assert_eq!(
            store.get(KEY_CLIENT_ID).unwrap().as_deref(),
            Some("cid-file.apps.googleusercontent.com")
        );
        assert_eq!(
            store.get(KEY_CLIENT_SECRET).unwrap().as_deref(),
            Some("sec-file")
        );

        let wrong_ext = dir.join("client_secret.txt");
        fs::write(&wrong_ext, DESKTOP_JSON).unwrap();
        assert!(import_client_file(&store, &wrong_ext).is_err());
        let big = dir.join("grande.json");
        fs::write(&big, vec![b' '; (MAX_CLIENT_FILE_BYTES + 1) as usize]).unwrap();
        assert!(import_client_file(&store, &big)
            .unwrap_err()
            .contains("grande"));
        assert!(import_client_file(&store, &dir.join("nao-existe.json")).is_err());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn newest_client_download_picks_the_latest_matching_file() {
        let dir = temp_workspace("downloads");
        assert_eq!(newest_client_download(&dir), None);
        fs::write(dir.join("foto.json"), "{}").unwrap();
        fs::write(dir.join("client_secret_antigo.json"), DESKTOP_JSON).unwrap();
        std::thread::sleep(Duration::from_millis(30));
        fs::write(dir.join("Client_Secret_novo.json"), DESKTOP_JSON).unwrap();
        let found = newest_client_download(&dir).unwrap();
        assert_eq!(
            found.file_name().unwrap().to_string_lossy(),
            "Client_Secret_novo.json"
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn pkce_oauth_flow_succeeds_and_rejects_mismatched_state() {
        let store = MemoryStore::default();
        save_client_config(
            &store,
            &ClientConfig {
                client_id: "synthetic-cid.apps.googleusercontent.com".into(),
                client_secret: None,
            },
        )
        .unwrap();

        let mock_server = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = mock_server.local_addr().unwrap().port();
        let token_requests = Arc::new(Mutex::new(Vec::<String>::new()));
        let tr = token_requests.clone();
        let id_jwt = make_jwt_with_claims("usuario@exemplo.test", "Usuário Teste", "sub-123");

        let server_task = tokio::spawn(async move {
            for _ in 0..2 {
                let (mut stream, _) = mock_server.accept().await.unwrap();
                let tr = tr.clone();
                let id_jwt = id_jwt.clone();
                tokio::spawn(async move {
                    let mut buf = vec![0u8; 8192];
                    let n = stream.read(&mut buf).await.unwrap();
                    let req = String::from_utf8_lossy(&buf[..n]).into_owned();
                    let path = req.split_ascii_whitespace().nth(1).unwrap_or("");
                    let (status, body) = if path == "/token" {
                        tr.lock().unwrap().push(req.clone());
                        (
                            "200 OK",
                            format!(
                                r#"{{"access_token":"acc-1","refresh_token":"ref-1","expires_in":3600,"id_token":"{id_jwt}","scope":"openid email profile https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/calendar.events"}}"#
                            ),
                        )
                    } else if path == "/userinfo" {
                        (
                            "200 OK",
                            r#"{"sub":"sub-123","email":"usuario@exemplo.test","name":"Usuário Teste"}"#.to_string(),
                        )
                    } else {
                        ("404 Not Found", r#"{"error":"not_found"}"#.to_string())
                    };
                    let reply = format!(
                        "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    );
                    let _ = stream.write_all(reply.as_bytes()).await;
                });
            }
        });

        let endpoints = GoogleEndpoints {
            authorize_url: "https://accounts.google.com/o/oauth2/v2/auth".into(),
            token_url: format!("http://127.0.0.1:{port}/token"),
            revoke_url: format!("http://127.0.0.1:{port}/revoke"),
            userinfo_url: format!("http://127.0.0.1:{port}/userinfo"),
            ..Default::default()
        };

        // 1) Teste state inválido rejeitado antes de trocar código.
        let bad_listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let bad_port = bad_listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let client = reqwest::Client::builder().no_proxy().build().unwrap();
            let _ = client
                .get(format!(
                    "http://127.0.0.1:{bad_port}{CALLBACK_PATH}?state=wrong-state&code=c1"
                ))
                .send()
                .await;
        });
        let err = read_callback_code(
            bad_listener,
            "expected-state".into(),
            Instant::now() + Duration::from_secs(5),
        )
        .await
        .unwrap_err();
        assert!(err.contains("state"), "{err}");

        // 2) Fluxo completo PKCE válido.
        let status = sign_in_with(&store, &endpoints, |auth_url| {
            let parsed = Url::parse(auth_url).unwrap();
            let params: HashMap<String, String> = parsed
                .query_pairs()
                .map(|(k, v)| (k.into_owned(), v.into_owned()))
                .collect();
            assert_eq!(
                params.get("code_challenge_method").map(String::as_str),
                Some("S256")
            );
            let redirect = params.get("redirect_uri").unwrap().clone();
            let state = params.get("state").unwrap().clone();
            tokio::spawn(async move {
                let client = reqwest::Client::builder().no_proxy().build().unwrap();
                let mut cb = Url::parse(&redirect).unwrap();
                cb.query_pairs_mut()
                    .append_pair("code", "auth-code-999")
                    .append_pair("state", &state);
                let _ = client.get(cb).send().await;
            });
            Ok(())
        })
        .await
        .unwrap();

        let _ = server_task.await;
        assert!(status.connected);
        assert_eq!(status.email.as_deref(), Some("usuario@exemplo.test"));
        assert_eq!(status.display_name.as_deref(), Some("Usuário Teste"));
        let token_body = token_requests.lock().unwrap().pop().unwrap();
        assert!(token_body.contains("code_verifier="));
        assert!(token_body.contains("code=auth-code-999"));
        assert_eq!(
            store.get(KEY_ACCESS_TOKEN).unwrap().as_deref(),
            Some("acc-1")
        );
        assert_eq!(
            store.get(KEY_REFRESH_TOKEN).unwrap().as_deref(),
            Some("ref-1")
        );
    }

    #[tokio::test]
    async fn refresh_token_is_serialized_on_single_network_call() {
        let store = MemoryStore::default();
        save_client_config(
            &store,
            &ClientConfig {
                client_id: "cid".into(),
                client_secret: None,
            },
        )
        .unwrap();
        store.set(KEY_ACCESS_TOKEN, "expired-acc").unwrap();
        store.set(KEY_REFRESH_TOKEN, "ref-keep").unwrap();
        let meta = GoogleAccountMeta {
            email: Some("a@b.test".into()),
            expires_at_ms: now_utc_ms() - 10_000,
            ..Default::default()
        };
        store
            .set(KEY_ACCOUNT_META, &serde_json::to_string(&meta).unwrap())
            .unwrap();

        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let hits = Arc::new(AtomicUsize::new(0));
        let hits_srv = hits.clone();

        tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                hits_srv.fetch_add(1, Ordering::SeqCst);
                let mut buf = vec![0u8; 4096];
                let _ = stream.read(&mut buf).await;
                let body = r#"{"access_token":"fresh-tok","expires_in":3600}"#;
                let reply = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = stream.write_all(reply.as_bytes()).await;
            }
        });

        let endpoints = GoogleEndpoints {
            token_url: format!("http://127.0.0.1:{port}/token"),
            ..Default::default()
        };
        let (a, b) = tokio::join!(
            ensure_valid_access_token(&store, &endpoints),
            ensure_valid_access_token(&store, &endpoints),
        );
        assert_eq!(a.unwrap(), "fresh-tok");
        assert_eq!(b.unwrap(), "fresh-tok");
        assert_eq!(hits.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn backup_package_excludes_wav_and_secrets_and_roundtrips_sha256() {
        let root = temp_workspace("pkg");
        let tasks = root.join("Todo");
        let notes = root.join("Notes");
        let personas = root.join("Personas");
        let cfg = root.join("Config");
        fs::create_dir_all(&tasks).unwrap();
        fs::create_dir_all(notes.join("n1")).unwrap();
        fs::create_dir_all(&personas).unwrap();
        fs::create_dir_all(&cfg).unwrap();

        fs::write(
            tasks.join("todo.json"),
            br#"{"schemaVersion":1,"items":[{"id":"t1"}]}"#,
        )
        .unwrap();
        fs::write(
            notes.join("n1").join("note.json"),
            br#"{"id":"n1","title":"Nota 1"}"#,
        )
        .unwrap();
        fs::write(
            notes.join("n1").join("mic.wav"),
            b"RIFF_AUDIO_SHOULD_NOT_ENTER",
        )
        .unwrap();
        fs::write(personas.join("personas.json"), br#"[{"id":"p1"}]"#).unwrap();
        fs::write(cfg.join("settings.json"), br#"{"language":"pt-BR"}"#).unwrap();

        let pkg =
            build_backup_package_at(&tasks, &notes, &personas, &cfg, 1_763_200_000_000).unwrap();
        let json_str = serde_json::to_string(&pkg).unwrap();
        assert!(!json_str.contains("RIFF_AUDIO_SHOULD_NOT_ENTER"));
        assert!(!json_str.contains("google-oauth"));
        assert_eq!(pkg.device, DRIVE_DEVICE_FOLDER);
        assert_eq!(pkg.payload.notes.len(), 1);

        let parsed: LumenBackupPackage = serde_json::from_str(&json_str).unwrap();
        let recomputed = sha256_hex(&serde_json::to_vec(&parsed.payload).unwrap());
        assert_eq!(recomputed, parsed.sha256);

        let _ = fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn drive_backup_uses_segunda_mente_lumen_pc_and_restore_checks_sha256() {
        let _serial = BACKUP_TEST_MUTEX.lock().await;
        let store = MemoryStore::default();
        save_client_config(
            &store,
            &ClientConfig {
                client_id: "cid".into(),
                client_secret: None,
            },
        )
        .unwrap();
        store.set(KEY_ACCESS_TOKEN, "valid-tok").unwrap();
        store
            .set(
                KEY_ACCOUNT_META,
                &serde_json::to_string(&GoogleAccountMeta {
                    email: Some("u@exemplo.test".into()),
                    expires_at_ms: now_utc_ms() + 3_600_000,
                    ..Default::default()
                })
                .unwrap(),
            )
            .unwrap();

        let root_src = temp_workspace("drive-src");
        let tasks_src = root_src.join("Todo");
        let notes_src = root_src.join("Notes");
        let personas_src = root_src.join("Personas");
        let cfg_src = root_src.join("Config");
        fs::create_dir_all(&tasks_src).unwrap();
        fs::create_dir_all(notes_src.join("nota-a")).unwrap();
        fs::create_dir_all(&personas_src).unwrap();
        fs::create_dir_all(&cfg_src).unwrap();
        fs::write(
            tasks_src.join("todo.json"),
            r#"{"schemaVersion":1,"items":[{"id":"x1","text":"Comprar café"}]}"#.as_bytes(),
        )
        .unwrap();
        fs::write(
            notes_src.join("nota-a").join("note.json"),
            r#"{"id":"nota-a","title":"Reunião"}"#.as_bytes(),
        )
        .unwrap();
        fs::write(
            personas_src.join("personas.json"),
            br#"[{"id":"socio_tecnico"}]"#,
        )
        .unwrap();
        fs::write(cfg_src.join("settings.json"), br#"{"language":"pt-BR"}"#).unwrap();

        #[derive(Default)]
        struct DriveMockState {
            root_id: Option<String>,
            device_id: Option<String>,
            uploaded_json: Option<Vec<u8>>,
            corrupt_on_download: bool,
        }
        let drive_state = Arc::new(Mutex::new(DriveMockState::default()));
        let ds = drive_state.clone();

        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                let ds = ds.clone();
                tokio::spawn(async move {
                    let mut raw = Vec::new();
                    let mut tmp = [0u8; 4096];
                    let mut header_end = None;
                    let mut content_len = 0usize;
                    loop {
                        let Ok(n) = stream.read(&mut tmp).await else {
                            return;
                        };
                        if n == 0 {
                            break;
                        }
                        raw.extend_from_slice(&tmp[..n]);
                        if header_end.is_none() {
                            if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
                                let he = pos + 4;
                                header_end = Some(he);
                                let hdr = String::from_utf8_lossy(&raw[..pos]);
                                for line in hdr.lines() {
                                    if let Some((k, v)) = line.split_once(':') {
                                        if k.trim().eq_ignore_ascii_case("content-length") {
                                            content_len = v.trim().parse().unwrap_or(0);
                                        }
                                    }
                                }
                            }
                        }
                        if let Some(he) = header_end {
                            if raw.len() >= he + content_len {
                                break;
                            }
                        }
                    }
                    let he = header_end.unwrap_or(raw.len());
                    let hdr_str = String::from_utf8_lossy(&raw[..he]).into_owned();
                    let body_bytes = &raw[he..];
                    let first = hdr_str.lines().next().unwrap_or("");
                    let mut parts = first.split_ascii_whitespace();
                    let method = parts.next().unwrap_or("");
                    let target = parts.next().unwrap_or("");

                    let (status, ctype, resp_body): (&str, &str, Vec<u8>) = {
                        let mut st = ds.lock().unwrap();
                        if method == "GET" && target.starts_with("/drive/v3/files?") {
                            let parsed = Url::parse(&format!("http://127.0.0.1{target}")).unwrap();
                            let q = parsed
                                .query_pairs()
                                .find(|(k, _)| k == "q")
                                .map(|(_, v)| v.into_owned())
                                .unwrap_or_default();
                            if q.contains(DRIVE_ROOT_FOLDER) {
                                if let Some(id) = st.root_id.clone() {
                                    ("200 OK", "application/json", format!(r#"{{"files":[{{"id":"{id}","name":"{DRIVE_ROOT_FOLDER}"}}]}}"#).into_bytes())
                                } else {
                                    ("200 OK", "application/json", br#"{"files":[]}"#.to_vec())
                                }
                            } else if q.contains(DRIVE_DEVICE_FOLDER) {
                                assert!(st.root_id.is_some());
                                if let Some(id) = st.device_id.clone() {
                                    ("200 OK", "application/json", format!(r#"{{"files":[{{"id":"{id}","name":"{DRIVE_DEVICE_FOLDER}"}}]}}"#).into_bytes())
                                } else {
                                    ("200 OK", "application/json", br#"{"files":[]}"#.to_vec())
                                }
                            } else if q.contains(DRIVE_BACKUP_FILENAME) {
                                if st.uploaded_json.is_some() {
                                    ("200 OK", "application/json", format!(r#"{{"files":[{{"id":"bak-1","name":"{DRIVE_BACKUP_FILENAME}"}}]}}"#).into_bytes())
                                } else {
                                    ("200 OK", "application/json", br#"{"files":[]}"#.to_vec())
                                }
                            } else {
                                ("200 OK", "application/json", br#"{"files":[]}"#.to_vec())
                            }
                        } else if method == "POST" && target.starts_with("/drive/v3/files?") {
                            let v: Value = serde_json::from_slice(body_bytes).unwrap();
                            let name = v.get("name").and_then(|x| x.as_str()).unwrap_or("");
                            if name == DRIVE_ROOT_FOLDER {
                                st.root_id = Some("folder-root".into());
                                (
                                    "200 OK",
                                    "application/json",
                                    br#"{"id":"folder-root"}"#.to_vec(),
                                )
                            } else if name == DRIVE_DEVICE_FOLDER {
                                let parent = v["parents"][0].as_str().unwrap_or("");
                                assert_eq!(parent, "folder-root");
                                st.device_id = Some("folder-lumen-pc".into());
                                (
                                    "200 OK",
                                    "application/json",
                                    br#"{"id":"folder-lumen-pc"}"#.to_vec(),
                                )
                            } else {
                                (
                                    "400 Bad Request",
                                    "application/json",
                                    br#"{"error":"unexpected folder"}"#.to_vec(),
                                )
                            }
                        } else if (method == "POST" || method == "PATCH")
                            && target.starts_with("/upload/drive/v3/files")
                        {
                            // Extrai a 2ª parte JSON do multipart/related.
                            let body_text = String::from_utf8_lossy(body_bytes);
                            let json_part = body_text.split("\r\n\r\n").nth(2).unwrap_or("");
                            let trimmed = json_part.split("\r\n--").next().unwrap_or(json_part);
                            st.uploaded_json = Some(trimmed.as_bytes().to_vec());
                            ("200 OK", "application/json", br#"{"id":"bak-1"}"#.to_vec())
                        } else if method == "GET"
                            && target.starts_with("/drive/v3/files/bak-1?alt=media")
                        {
                            let mut payload = st.uploaded_json.clone().unwrap();
                            if st.corrupt_on_download {
                                let txt = String::from_utf8(payload)
                                    .unwrap()
                                    .replace("Comprar café", "Texto adulterado");
                                payload = txt.into_bytes();
                            }
                            ("200 OK", "application/json", payload)
                        } else {
                            (
                                "404 Not Found",
                                "application/json",
                                br#"{"error":"unknown"}"#.to_vec(),
                            )
                        }
                    };
                    let hdr = format!(
                        "HTTP/1.1 {status}\r\nContent-Type: {ctype}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        resp_body.len()
                    );
                    let _ = stream.write_all(hdr.as_bytes()).await;
                    let _ = stream.write_all(&resp_body).await;
                });
            }
        });

        let endpoints = GoogleEndpoints {
            drive_files_url: format!("http://127.0.0.1:{port}/drive/v3/files"),
            drive_upload_url: format!("http://127.0.0.1:{port}/upload/drive/v3/files"),
            ..Default::default()
        };

        let uploaded = run_backup_now(
            &store,
            &endpoints,
            &tasks_src,
            &notes_src,
            &personas_src,
            &cfg_src,
            1_763_200_000_000,
        )
        .await
        .unwrap();
        assert_eq!(uploaded.drive_folder, DRIVE_FOLDER_DISPLAY);
        assert_eq!(uploaded.notes_count, 1);
        assert!(uploaded.tasks_included);

        // Restaura em outro diretório e valida conteúdo.
        let root_dst = temp_workspace("drive-dst");
        let tasks_dst = root_dst.join("Todo");
        let notes_dst = root_dst.join("Notes");
        let personas_dst = root_dst.join("Personas");
        let cfg_dst = root_dst.join("Config");
        fs::create_dir_all(&tasks_dst).unwrap();
        fs::write(
            tasks_dst.join("todo.json"),
            br#"{"schemaVersion":1,"items":[{"id":"old"}]}"#,
        )
        .unwrap();

        let restored = restore_backup_at(
            &store,
            &endpoints,
            &tasks_dst,
            &notes_dst,
            &personas_dst,
            &cfg_dst,
            &cfg_dst.with_file_name("Safety"),
            1_763_200_100_000,
        )
        .await
        .unwrap();
        assert!(restored.tasks_restored);
        assert_eq!(restored.notes_restored, 1);
        assert!(restored.personas_restored);
        assert!(restored.settings_restored);
        let todo_after = fs::read_to_string(tasks_dst.join("todo.json")).unwrap();
        assert!(todo_after.contains("Comprar café"));
        let note_after = fs::read_to_string(notes_dst.join("nota-a").join("note.json")).unwrap();
        assert!(note_after.contains("Reunião"));

        // Simula corrupção no Drive -> SHA-256 precisa bloquear sem sobrescrever!
        drive_state.lock().unwrap().corrupt_on_download = true;
        fs::write(tasks_dst.join("todo.json"), br#"{"keep":"local"}"#).unwrap();
        let err = restore_backup_at(
            &store,
            &endpoints,
            &tasks_dst,
            &notes_dst,
            &personas_dst,
            &cfg_dst,
            &cfg_dst.with_file_name("Safety"),
            1_763_200_200_000,
        )
        .await
        .unwrap_err();
        assert!(err.contains("SHA-256"), "{err}");
        let kept = fs::read_to_string(tasks_dst.join("todo.json")).unwrap();
        assert!(kept.contains("local"));

        let _ = fs::remove_dir_all(&root_src);
        let _ = fs::remove_dir_all(&root_dst);
    }

    #[test]
    fn proposal_payload_has_attendees_only_when_the_owner_listed_guests() {
        let mut ev = ProposalEvent {
            summary: "Reunião".into(),
            description: None,
            date: "2026-12-08".into(),
            time: Some("15:00".into()),
            duration_minutes: 60,
            time_zone: "America/Sao_Paulo".into(),
            guests: vec![],
        };
        let json = serde_json::to_value(build_proposal_payload(&ev).unwrap()).unwrap();
        assert!(json.get("attendees").is_none());
        assert_eq!(json["start"]["dateTime"], "2026-12-08T15:00:00-03:00");
        assert_eq!(json["start"]["timeZone"], "America/Sao_Paulo");
        assert_eq!(json["end"]["dateTime"], "2026-12-08T16:00:00-03:00");
        ev.guests = vec!["convidado@example.com".into()];
        let json = serde_json::to_value(build_proposal_payload(&ev).unwrap()).unwrap();
        assert_eq!(json["attendees"][0]["email"], "convidado@example.com");
        // Deslocamento fixo: vai só no dateTime, sem timeZone.
        ev.time_zone = "+01:00".into();
        let json = serde_json::to_value(build_proposal_payload(&ev).unwrap()).unwrap();
        assert_eq!(json["start"]["dateTime"], "2026-12-08T15:00:00+01:00");
        assert!(json["start"].get("timeZone").is_none());
        ev.date = "2026-13-40".into();
        assert!(build_proposal_payload(&ev).is_err());
    }

    #[tokio::test]
    async fn calendar_requires_confirmation_and_date_and_never_sends_attendees() {
        let store = MemoryStore::default();
        save_client_config(
            &store,
            &ClientConfig {
                client_id: "cid".into(),
                client_secret: None,
            },
        )
        .unwrap();
        store.set(KEY_ACCESS_TOKEN, "valid-tok").unwrap();
        store
            .set(
                KEY_ACCOUNT_META,
                &serde_json::to_string(&GoogleAccountMeta {
                    email: Some("u@exemplo.test".into()),
                    expires_at_ms: now_utc_ms() + 3_600_000,
                    ..Default::default()
                })
                .unwrap(),
            )
            .unwrap();

        let task_ok = sample_task("t1", Some("2026-11-20"), Some("23:45"));
        let task_no_date = sample_task("t2", None, None);

        // 1) Sem confirmed=true deve falhar localmente antes de qualquer HTTP.
        let err_unconfirmed = build_calendar_event_payload(
            &task_ok,
            &GoogleCreateEventInput {
                task_id: "t1".into(),
                confirmed: false,
                override_date: None,
                override_time: None,
                duration_minutes: Some(30),
                description: None,
            },
        )
        .unwrap_err();
        assert!(err_unconfirmed.contains("confirmação"));

        // 2) Sem data deve falhar localmente.
        let err_nodate = build_calendar_event_payload(
            &task_no_date,
            &GoogleCreateEventInput {
                task_id: "t2".into(),
                confirmed: true,
                override_date: None,
                override_time: None,
                duration_minutes: Some(30),
                description: None,
            },
        )
        .unwrap_err();
        assert!(err_nodate.contains("data"));

        // 3) Com confirmação + virada de meia-noite valida payload + sendUpdates=none + sem attendees.
        let captured_post = Arc::new(Mutex::new((String::new(), String::new())));
        let cp = captured_post.clone();
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            for _ in 0..2 {
                let (mut stream, _) = listener.accept().await.unwrap();
                let cp = cp.clone();
                tokio::spawn(async move {
                    let mut buf = vec![0u8; 8192];
                    let n = stream.read(&mut buf).await.unwrap();
                    let req = String::from_utf8_lossy(&buf[..n]).into_owned();
                    let first = req.lines().next().unwrap_or("");
                    let mut parts = first.split_ascii_whitespace();
                    let method = parts.next().unwrap_or("");
                    let target = parts.next().unwrap_or("");
                    let body_in = req.split("\r\n\r\n").nth(1).unwrap_or("");
                    let (status, resp) = if method == "GET" {
                        (
                            "200 OK",
                            r#"{"items":[{"id":"ev-1","summary":"Call trimestral","start":{"dateTime":"2026-11-16T10:00:00-03:00"},"end":{"dateTime":"2026-11-16T10:30:00-03:00"},"status":"confirmed"}]}"#,
                        )
                    } else {
                        *cp.lock().unwrap() = (target.to_string(), body_in.to_string());
                        (
                            "200 OK",
                            r#"{"id":"ev-created","summary":"Enviar relatório mensal","start":{"dateTime":"2026-11-20T23:45:00-03:00"},"end":{"dateTime":"2026-11-21T00:15:00-03:00"},"status":"confirmed"}"#,
                        )
                    };
                    let reply = format!(
                        "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{resp}",
                        resp.len()
                    );
                    let _ = stream.write_all(reply.as_bytes()).await;
                });
            }
        });

        let endpoints = GoogleEndpoints {
            calendar_events_url: format!(
                "http://127.0.0.1:{port}/calendar/v3/calendars/primary/events"
            ),
            ..Default::default()
        };

        let events = list_primary_events(&store, &endpoints, None, None, 20, 1_763_200_000_000)
            .await
            .unwrap();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].summary, "Call trimestral");

        let created = create_event_from_task_with(
            &store,
            &endpoints,
            &task_ok,
            &GoogleCreateEventInput {
                task_id: "t1".into(),
                confirmed: true,
                override_date: None,
                override_time: None,
                duration_minutes: Some(30),
                description: None,
            },
        )
        .await
        .unwrap();
        assert_eq!(created.id, "ev-created");

        let (post_target, post_body) = captured_post.lock().unwrap().clone();
        assert!(post_target.contains("sendUpdates=none"), "{post_target}");
        assert!(!post_body.contains("attendees"), "{post_body}");
        assert!(post_body.contains("2026-11-21T00:15:00"), "{post_body}");
    }

    #[test]
    fn no_secrets_logged_and_payload_struct_has_no_attendees() {
        let src = include_str!("google.rs");
        let prod = src.split("#[cfg(test)]").next().unwrap_or(src);
        assert!(!prod.contains("crate::log::line"));
        assert!(!prod.contains("println!"));
        assert!(!prod.contains("eprintln!"));
        let payload = CalendarCreateEventPayload {
            summary: "Teste".into(),
            description: None,
            start: CalendarDateTimePayload {
                date_time: None,
                time_zone: None,
                date: Some("2026-11-20".into()),
            },
            end: CalendarDateTimePayload {
                date_time: None,
                time_zone: None,
                date: Some("2026-11-21".into()),
            },
        };
        let encoded = serde_json::to_string(&payload).unwrap();
        assert!(!encoded.contains("attendees"));
    }

    fn agenda_store(email: &str, access: &str, refresh: &str, expires_at_ms: i64) -> MemoryStore {
        let store = MemoryStore::default();
        save_client_config(
            &store,
            &ClientConfig {
                client_id: "cid".into(),
                client_secret: None,
            },
        )
        .unwrap();
        store.set(KEY_ACCESS_TOKEN, access).unwrap();
        store.set(KEY_REFRESH_TOKEN, refresh).unwrap();
        store
            .set(
                KEY_ACCOUNT_META,
                &serde_json::to_string(&GoogleAccountMeta {
                    email: Some(email.into()),
                    expires_at_ms,
                    ..Default::default()
                })
                .unwrap(),
            )
            .unwrap();
        store
    }

    /// Retorno do navegador ao callback local, com o código e o `state` do pedido.
    fn simular_retorno_google(auth_url: &str) -> Result<(), String> {
        let parsed = Url::parse(auth_url).unwrap();
        let params: HashMap<String, String> = parsed
            .query_pairs()
            .map(|(k, v)| (k.into_owned(), v.into_owned()))
            .collect();
        let redirect = params.get("redirect_uri").unwrap().clone();
        let state = params.get("state").unwrap().clone();
        tokio::spawn(async move {
            let client = reqwest::Client::builder().no_proxy().build().unwrap();
            let mut cb = Url::parse(&redirect).unwrap();
            cb.query_pairs_mut()
                .append_pair("code", "auth-code-999")
                .append_pair("state", &state);
            let _ = client.get(cb).send().await;
        });
        Ok(())
    }

    /// Mock do Google para o login: /token e /userinfo devolvem a conta `email`, com o escopo do Gmail.
    async fn servidor_google_mock(email: &str) -> GoogleEndpoints {
        let mock_server = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = mock_server.local_addr().unwrap().port();
        let id_jwt = make_jwt_with_claims(email, "Conta Nova", "sub-nova");
        let userinfo =
            serde_json::json!({ "sub": "sub-nova", "email": email, "name": "Conta Nova" })
                .to_string();
        let token = serde_json::json!({
            "access_token": "acc-novo",
            "refresh_token": "ref-novo",
            "expires_in": 3600,
            "id_token": id_jwt,
            "scope": format!("{OAUTH_SCOPES} {GMAIL_SCOPE}"),
        })
        .to_string();
        tokio::spawn(async move {
            for _ in 0..2 {
                let (mut stream, _) = mock_server.accept().await.unwrap();
                let (token, userinfo) = (token.clone(), userinfo.clone());
                tokio::spawn(async move {
                    let mut buf = vec![0u8; 8192];
                    let n = stream.read(&mut buf).await.unwrap();
                    let req = String::from_utf8_lossy(&buf[..n]).into_owned();
                    let path = req.split_ascii_whitespace().nth(1).unwrap_or("");
                    let (status, body) = match path {
                        "/token" => ("200 OK", token),
                        "/userinfo" => ("200 OK", userinfo),
                        _ => ("404 Not Found", r#"{"error":"not_found"}"#.to_string()),
                    };
                    let reply = format!(
                        "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    );
                    let _ = stream.write_all(reply.as_bytes()).await;
                });
            }
        });
        GoogleEndpoints {
            token_url: format!("http://127.0.0.1:{port}/token"),
            revoke_url: format!("http://127.0.0.1:{port}/revoke"),
            userinfo_url: format!("http://127.0.0.1:{port}/userinfo"),
            ..Default::default()
        }
    }

    #[tokio::test]
    async fn gmail_recusa_outra_conta_sem_mexer_nas_credenciais() {
        let store = agenda_store(
            "dono@exemplo.test",
            "acc-antigo",
            "ref-antigo",
            9_999_999_999_999,
        );
        let antes = store.map.lock().unwrap().clone();
        let endpoints = servidor_google_mock("outra@exemplo.test").await;

        let err = sign_in_gmail_with(&store, &endpoints, simular_retorno_google)
            .await
            .unwrap_err();
        assert_eq!(
            err,
            "Escolha a mesma conta Google que já está conectada (dono@exemplo.test). Para trocar de conta, desconecte o Google em Ajustes primeiro."
        );
        assert_eq!(*store.map.lock().unwrap(), antes);
        assert_eq!(
            store.get(KEY_ACCESS_TOKEN).unwrap().as_deref(),
            Some("acc-antigo")
        );
        assert_eq!(
            store.get(KEY_REFRESH_TOKEN).unwrap().as_deref(),
            Some("ref-antigo")
        );
    }

    #[tokio::test]
    async fn gmail_aceita_a_mesma_conta_sem_diferenca_de_maiusculas() {
        let store = agenda_store(
            "dono@exemplo.test",
            "acc-antigo",
            "ref-antigo",
            9_999_999_999_999,
        );
        let endpoints = servidor_google_mock("Dono@Exemplo.test").await;

        let email = sign_in_gmail_with(&store, &endpoints, simular_retorno_google)
            .await
            .unwrap();
        assert_eq!(email, "Dono@Exemplo.test");
        assert_eq!(
            store.get(KEY_ACCESS_TOKEN).unwrap().as_deref(),
            Some("acc-novo")
        );
        assert_eq!(
            store.get(KEY_REFRESH_TOKEN).unwrap().as_deref(),
            Some("ref-novo")
        );
    }

    #[tokio::test]
    async fn google_callback_rejects_denied_consent() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let client = reqwest::Client::builder().no_proxy().build().unwrap();
            let _ = client
                .get(format!(
                    "http://127.0.0.1:{port}{CALLBACK_PATH}?error=access_denied&state=expected-state"
                ))
                .send()
                .await;
        });
        let err = read_callback_code(
            listener,
            "expected-state".into(),
            Instant::now() + Duration::from_secs(5),
        )
        .await
        .unwrap_err();
        assert!(err.contains("access_denied"), "{err}");
    }

    #[tokio::test]
    async fn agenda_paginates_reads_only_and_keeps_accounts_apart() {
        let store = agenda_store(
            "ana@exemplo.test",
            "super-secret-access",
            "super-secret-refresh",
            now_utc_ms() + 3_600_000,
        );
        let queries = Arc::new(Mutex::new(Vec::<String>::new()));
        let methods = Arc::new(Mutex::new(Vec::<String>::new()));
        let queries_srv = queries.clone();
        let methods_srv = methods.clone();
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            for _ in 0..2 {
                let (mut stream, _) = listener.accept().await.unwrap();
                let queries_srv = queries_srv.clone();
                let methods_srv = methods_srv.clone();
                tokio::spawn(async move {
                    let mut buf = vec![0u8; 8192];
                    let n = stream.read(&mut buf).await.unwrap_or(0);
                    let req = String::from_utf8_lossy(&buf[..n]).into_owned();
                    let first = req.lines().next().unwrap_or("");
                    let mut parts = first.split_ascii_whitespace();
                    let method = parts.next().unwrap_or("").to_string();
                    let target = parts.next().unwrap_or("").to_string();
                    methods_srv.lock().unwrap().push(method);
                    queries_srv.lock().unwrap().push(target.clone());
                    let body = if target.contains("pageToken=p2") {
                        r#"{"items":[{"id":"dia-1","summary":"Folga","start":{"date":"2026-11-20","timeZone":"America/Sao_Paulo"},"end":{"date":"2026-11-21"},"status":"confirmed"},{"id":"cancelado","summary":"Ignorar","status":"cancelled","start":{"date":"2026-11-21"}}]}"#
                    } else {
                        r#"{"nextPageToken":"p2","items":[{"id":"serie_20261116T130000Z","summary":"Standup","start":{"dateTime":"2026-11-16T10:00:00-03:00","timeZone":"America/Sao_Paulo"},"end":{"dateTime":"2026-11-16T10:15:00-03:00","timeZone":"America/Sao_Paulo"},"status":"confirmed"}]}"#
                    };
                    let reply = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    );
                    let _ = stream.write_all(reply.as_bytes()).await;
                });
            }
        });

        let endpoints = GoogleEndpoints {
            calendar_events_url: format!(
                "http://127.0.0.1:{port}/calendar/v3/calendars/primary/events"
            ),
            token_url: format!("http://127.0.0.1:{port}/token"),
            revoke_url: format!("http://127.0.0.1:{port}/revoke"),
            ..Default::default()
        };
        let cache = Mutex::new(None);
        let snap = agenda_snapshot_with(
            &store,
            &endpoints,
            &cache,
            Some("2026-11-01T00:00:00Z"),
            Some("2026-11-30T00:00:00Z"),
            1_763_200_000_000,
        )
        .await;
        assert_eq!(snap.state, "ready");
        assert_eq!(snap.account_email.as_deref(), Some("ana@exemplo.test"));
        assert_eq!(snap.calendar_id, "primary");
        assert_eq!(snap.calendar_name, "principal");
        assert!(!snap.stale);
        assert_eq!(snap.events.len(), 2);
        assert_eq!(snap.events[0].id, "serie_20261116T130000Z");
        assert_eq!(
            snap.events[0].time_zone.as_deref(),
            Some("America/Sao_Paulo")
        );
        assert!(!snap.events[0].all_day);
        assert!(snap.events[1].all_day);
        assert_eq!(snap.events[1].start, "2026-11-20");
        let got = queries.lock().unwrap().clone();
        assert_eq!(got.len(), 2, "{got:?}");
        assert!(
            got.iter().all(|url| url.contains("singleEvents=true")),
            "{got:?}"
        );
        assert!(got[1].contains("pageToken=p2"), "{got:?}");
        assert!(methods.lock().unwrap().iter().all(|method| method == "GET"));
        let encoded = serde_json::to_string(&snap).unwrap();
        assert!(!encoded.contains("super-secret-access"), "{encoded}");
        assert!(!encoded.contains("super-secret-refresh"), "{encoded}");

        let dead = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let dead_port = dead.local_addr().unwrap().port();
        drop(dead);
        let offline_eps = GoogleEndpoints {
            calendar_events_url: format!("http://127.0.0.1:{dead_port}/calendar"),
            token_url: format!("http://127.0.0.1:{dead_port}/token"),
            revoke_url: format!("http://127.0.0.1:{dead_port}/revoke"),
            ..Default::default()
        };
        let offline =
            agenda_snapshot_with(&store, &offline_eps, &cache, None, None, 1_763_200_000_000).await;
        assert_eq!(offline.state, "offline");
        assert!(offline.stale);
        assert_eq!(offline.events.len(), 2);
        let offline_text = serde_json::to_string(&offline).unwrap();
        assert!(!offline_text.contains("super-secret-access"));

        store
            .set(
                KEY_ACCOUNT_META,
                &serde_json::to_string(&GoogleAccountMeta {
                    email: Some("bia@exemplo.test".into()),
                    expires_at_ms: now_utc_ms() + 3_600_000,
                    ..Default::default()
                })
                .unwrap(),
            )
            .unwrap();
        let switched =
            agenda_snapshot_with(&store, &offline_eps, &cache, None, None, 1_763_200_000_000).await;
        assert_eq!(switched.state, "offline");
        assert!(switched.events.is_empty(), "{:?}", switched.events);
        assert_eq!(switched.account_email.as_deref(), Some("bia@exemplo.test"));
        assert!(!switched.stale);

        let status = disconnect_google(&store, &offline_eps, &cache)
            .await
            .unwrap();
        assert!(!status.connected);
        assert!(store.get(KEY_ACCESS_TOKEN).unwrap().is_none());
        assert!(store.get(KEY_REFRESH_TOKEN).unwrap().is_none());
        assert!(store.get(KEY_ACCOUNT_META).unwrap().is_none());
        assert!(cache.lock().unwrap().is_none());
        let gone =
            agenda_snapshot_with(&store, &offline_eps, &cache, None, None, 1_763_200_000_000).await;
        assert_eq!(gone.state, "not_connected");
        assert!(gone.events.is_empty());
    }

    #[tokio::test]
    async fn agenda_refreshes_expired_access_and_reconnects_when_revoked() {
        let store = agenda_store(
            "ana@exemplo.test",
            "expired-access",
            "super-secret-refresh",
            now_utc_ms() - 120_000,
        );
        let phase = Arc::new(Mutex::new("refresh"));
        let phase_srv = phase.clone();
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            loop {
                let Ok((mut stream, _)) = listener.accept().await else {
                    break;
                };
                let phase_srv = phase_srv.clone();
                tokio::spawn(async move {
                    let mut buf = vec![0u8; 8192];
                    let n = stream.read(&mut buf).await.unwrap_or(0);
                    let req = String::from_utf8_lossy(&buf[..n]).into_owned();
                    let target = req
                        .lines()
                        .next()
                        .unwrap_or("")
                        .split_ascii_whitespace()
                        .nth(1)
                        .unwrap_or("");
                    let phase = *phase_srv.lock().unwrap();
                    let (status, body) = if target.starts_with("/token") {
                        if phase == "revoke" {
                            (
                                "400 Bad Request",
                                r#"{"error":"invalid_grant"}"#.to_string(),
                            )
                        } else {
                            (
                                "200 OK",
                                r#"{"access_token":"fresh-access","expires_in":3600}"#.to_string(),
                            )
                        }
                    } else if phase == "empty" {
                        ("200 OK", r#"{"items":[]}"#.to_string())
                    } else {
                        (
                            "200 OK",
                            r#"{"items":[{"id":"ev-1","summary":"Depois do refresh","start":{"dateTime":"2026-11-16T10:00:00-03:00"},"end":{"dateTime":"2026-11-16T10:30:00-03:00"},"status":"confirmed"}]}"#.to_string(),
                        )
                    };
                    let reply = format!(
                        "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    );
                    let _ = stream.write_all(reply.as_bytes()).await;
                });
            }
        });
        let endpoints = GoogleEndpoints {
            calendar_events_url: format!(
                "http://127.0.0.1:{port}/calendar/v3/calendars/primary/events"
            ),
            token_url: format!("http://127.0.0.1:{port}/token"),
            revoke_url: format!("http://127.0.0.1:{port}/revoke"),
            ..Default::default()
        };
        let cache = Mutex::new(None);
        let fresh =
            agenda_snapshot_with(&store, &endpoints, &cache, None, None, now_utc_ms()).await;
        assert_eq!(fresh.state, "ready");
        assert_eq!(fresh.events[0].summary, "Depois do refresh");
        assert_eq!(
            store.get(KEY_ACCESS_TOKEN).unwrap().as_deref(),
            Some("fresh-access")
        );
        assert_eq!(
            store.get(KEY_REFRESH_TOKEN).unwrap().as_deref(),
            Some("super-secret-refresh")
        );
        let encoded = serde_json::to_string(&fresh).unwrap();
        assert!(!encoded.contains("fresh-access"));
        assert!(!encoded.contains("super-secret-refresh"));

        store
            .set(
                KEY_ACCOUNT_META,
                &serde_json::to_string(&GoogleAccountMeta {
                    email: Some("ana@exemplo.test".into()),
                    expires_at_ms: now_utc_ms() - 120_000,
                    ..Default::default()
                })
                .unwrap(),
            )
            .unwrap();
        *phase.lock().unwrap() = "revoke";
        let revoked =
            agenda_snapshot_with(&store, &endpoints, &cache, None, None, now_utc_ms()).await;
        assert_eq!(revoked.state, "reconnect");
        assert!(revoked.events.is_empty());
        assert!(!revoked.stale);
        assert!(cache.lock().unwrap().is_none());
        assert!(store.get(KEY_ACCESS_TOKEN).unwrap().is_none());

        store.set(KEY_ACCESS_TOKEN, "fresh-access").unwrap();
        store
            .set(
                KEY_ACCOUNT_META,
                &serde_json::to_string(&GoogleAccountMeta {
                    email: Some("ana@exemplo.test".into()),
                    expires_at_ms: now_utc_ms() + 3_600_000,
                    ..Default::default()
                })
                .unwrap(),
            )
            .unwrap();
        *phase.lock().unwrap() = "empty";
        let empty =
            agenda_snapshot_with(&store, &endpoints, &cache, None, None, now_utc_ms()).await;
        assert_eq!(empty.state, "empty");
        assert!(empty.events.is_empty());
        assert!(!empty.stale);
        assert_eq!(empty.calendar_name, "principal");
    }

    static BACKUP_TEST_MUTEX: LazyLock<AsyncMutex<()>> = LazyLock::new(|| AsyncMutex::new(()));

    async fn read_http_request(stream: &mut TcpStream) -> Option<(String, String, Vec<u8>)> {
        let mut raw = Vec::new();
        let mut tmp = [0u8; 8192];
        let mut header_end = None;
        let mut content_len = 0usize;
        loop {
            let n = stream.read(&mut tmp).await.ok()?;
            if n == 0 {
                break;
            }
            raw.extend_from_slice(&tmp[..n]);
            if header_end.is_none() {
                if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
                    let he = pos + 4;
                    header_end = Some(he);
                    let hdr = String::from_utf8_lossy(&raw[..pos]);
                    for line in hdr.lines() {
                        if let Some((k, v)) = line.split_once(':') {
                            if k.trim().eq_ignore_ascii_case("content-length") {
                                content_len = v.trim().parse().unwrap_or(0);
                            }
                        }
                    }
                }
            }
            if let Some(he) = header_end {
                if raw.len() >= he + content_len {
                    break;
                }
            }
        }
        let he = header_end.unwrap_or(raw.len());
        let hdr_str = String::from_utf8_lossy(&raw[..he]).into_owned();
        let body_bytes = raw[he..].to_vec();
        let first = hdr_str.lines().next().unwrap_or("");
        let mut parts = first.split_ascii_whitespace();
        let method = parts.next().unwrap_or("").to_string();
        let target = parts.next().unwrap_or("").to_string();
        Some((method, target, body_bytes))
    }

    async fn measure_worker_ticks<F, T>(fut: F) -> (T, usize, Duration)
    where
        F: std::future::Future<Output = T>,
    {
        let stop = Arc::new(AtomicBool::new(false));
        let stop_ticker = stop.clone();
        let ticker = tokio::spawn(async move {
            let mut interval = tokio::time::interval(Duration::from_millis(5));
            interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
            interval.tick().await;
            let mut last = Instant::now();
            let mut ticks = 0usize;
            let mut max_gap = Duration::ZERO;
            while !stop_ticker.load(Ordering::Acquire) {
                interval.tick().await;
                let now = Instant::now();
                let gap = now.saturating_duration_since(last);
                if gap > max_gap {
                    max_gap = gap;
                }
                last = now;
                ticks += 1;
            }
            (ticks, max_gap)
        });
        let result = fut.await;
        stop.store(true, Ordering::Release);
        let (ticks, max_gap) = ticker.await.unwrap();
        (result, ticks, max_gap)
    }

    #[tokio::test]
    async fn backup_and_restore_100_notes_keep_tokio_worker_responsive_and_verify_integrity() {
        let _serial = BACKUP_TEST_MUTEX.lock().await;
        let store = agenda_store(
            "u@exemplo.test",
            "valid-tok",
            "valid-refresh",
            now_utc_ms() + 3_600_000,
        );

        let root_src = temp_workspace("resp-src");
        let tasks_src = root_src.join("Todo");
        let notes_src = root_src.join("Notes");
        let personas_src = root_src.join("Personas");
        let cfg_src = root_src.join("Config");
        fs::create_dir_all(&tasks_src).unwrap();
        fs::create_dir_all(&notes_src).unwrap();
        fs::create_dir_all(&personas_src).unwrap();
        fs::create_dir_all(&cfg_src).unwrap();
        fs::write(
            tasks_src.join("todo.json"),
            r#"{"schemaVersion":1,"items":[{"id":"t1","text":"Revisar backup"}]}"#,
        )
        .unwrap();
        fs::write(personas_src.join("personas.json"), br#"[{"id":"p1"}]"#).unwrap();
        fs::write(cfg_src.join("settings.json"), br#"{"language":"pt-BR"}"#).unwrap();

        let body_padding =
            "linha de transcrição sintética para teste de responsividade ".repeat(250);
        for i in 0..100 {
            let id = format!("nota-{i:03}");
            let dir = notes_src.join(&id);
            fs::create_dir_all(&dir).unwrap();
            let note_json = serde_json::json!({
                "id": id,
                "title": format!("Reunião {i}"),
                "transcript": body_padding,
            });
            fs::write(
                dir.join("note.json"),
                serde_json::to_vec(&note_json).unwrap(),
            )
            .unwrap();
        }

        #[derive(Default)]
        struct DriveState {
            uploaded_json: Option<Vec<u8>>,
            corrupt_on_download: bool,
        }
        let drive_state = Arc::new(Mutex::new(DriveState::default()));
        let ds = drive_state.clone();
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                let ds = ds.clone();
                tokio::spawn(async move {
                    let Some((method, target, body_bytes)) = read_http_request(&mut stream).await
                    else {
                        return;
                    };
                    let (status, resp_body): (&str, Vec<u8>) = {
                        let mut st = ds.lock().unwrap();
                        if method == "GET" && target.starts_with("/drive/v3/files?") {
                            let parsed = Url::parse(&format!("http://127.0.0.1{target}")).unwrap();
                            let q = parsed
                                .query_pairs()
                                .find(|(k, _)| k == "q")
                                .map(|(_, v)| v.into_owned())
                                .unwrap_or_default();
                            if q.contains(DRIVE_ROOT_FOLDER) {
                                ("200 OK", format!(r#"{{"files":[{{"id":"folder-root","name":"{DRIVE_ROOT_FOLDER}"}}]}}"#).into_bytes())
                            } else if q.contains(DRIVE_DEVICE_FOLDER) {
                                ("200 OK", format!(r#"{{"files":[{{"id":"folder-dev","name":"{DRIVE_DEVICE_FOLDER}"}}]}}"#).into_bytes())
                            } else if q.contains(DRIVE_BACKUP_FILENAME)
                                && st.uploaded_json.is_some()
                            {
                                ("200 OK", format!(r#"{{"files":[{{"id":"bak-100","name":"{DRIVE_BACKUP_FILENAME}"}}]}}"#).into_bytes())
                            } else {
                                ("200 OK", br#"{"files":[]}"#.to_vec())
                            }
                        } else if (method == "POST" || method == "PATCH")
                            && target.starts_with("/upload/drive/v3/files")
                        {
                            let body_text = String::from_utf8_lossy(&body_bytes);
                            let json_part = body_text.split("\r\n\r\n").nth(2).unwrap_or("");
                            let trimmed = json_part.split("\r\n--").next().unwrap_or(json_part);
                            st.uploaded_json = Some(trimmed.as_bytes().to_vec());
                            ("200 OK", br#"{"id":"bak-100"}"#.to_vec())
                        } else if method == "GET"
                            && target.starts_with("/drive/v3/files/bak-100?alt=media")
                        {
                            let mut payload = st.uploaded_json.clone().unwrap();
                            if st.corrupt_on_download {
                                let txt = String::from_utf8(payload)
                                    .unwrap()
                                    .replace("Revisar backup", "Payload adulterado");
                                payload = txt.into_bytes();
                            }
                            ("200 OK", payload)
                        } else {
                            ("404 Not Found", br#"{"error":"unknown"}"#.to_vec())
                        }
                    };
                    let hdr = format!(
                        "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        resp_body.len()
                    );
                    let _ = stream.write_all(hdr.as_bytes()).await;
                    let _ = stream.write_all(&resp_body).await;
                });
            }
        });

        let endpoints = GoogleEndpoints {
            drive_files_url: format!("http://127.0.0.1:{port}/drive/v3/files"),
            drive_upload_url: format!("http://127.0.0.1:{port}/upload/drive/v3/files"),
            ..Default::default()
        };

        let (backup_res, backup_ticks, backup_max_gap) = measure_worker_ticks(run_backup_now(
            &store,
            &endpoints,
            &tasks_src,
            &notes_src,
            &personas_src,
            &cfg_src,
            1_763_200_000_000,
        ))
        .await;
        let uploaded = backup_res.unwrap();
        assert_eq!(uploaded.notes_count, 100);
        assert!(uploaded.tasks_included);
        assert!(
            backup_ticks >= 1,
            "expected concurrent Tokio timer ticks during 100-note backup, got {backup_ticks}"
        );
        assert!(
            backup_max_gap < Duration::from_millis(250),
            "Tokio worker stalled during 100-note backup: max tick gap {:?}",
            backup_max_gap
        );

        let root_dst = temp_workspace("resp-dst");
        let tasks_dst = root_dst.join("Todo");
        let notes_dst = root_dst.join("Notes");
        let personas_dst = root_dst.join("Personas");
        let cfg_dst = root_dst.join("Config");
        fs::create_dir_all(&tasks_dst).unwrap();
        fs::write(
            tasks_dst.join("todo.json"),
            r#"{"schemaVersion":1,"items":[{"id":"pre-restore-marker"}]}"#,
        )
        .unwrap();

        let (restore_res, restore_ticks, restore_max_gap) =
            measure_worker_ticks(restore_backup_at(
                &store,
                &endpoints,
                &tasks_dst,
                &notes_dst,
                &personas_dst,
                &cfg_dst,
                &cfg_dst.with_file_name("Safety"),
                1_763_200_100_000,
            ))
            .await;
        let restored = restore_res.unwrap();
        assert!(restored.tasks_restored);
        assert_eq!(restored.notes_restored, 100);
        assert!(restored.personas_restored);
        assert!(restored.settings_restored);
        assert!(
            restore_ticks >= 1,
            "expected concurrent Tokio timer ticks during 100-note restore, got {restore_ticks}"
        );
        assert!(
            restore_max_gap < Duration::from_millis(250),
            "Tokio worker stalled during 100-note restore: max tick gap {:?}",
            restore_max_gap
        );

        let safety_path = cfg_dst.with_file_name("Safety").join("pre-restore.json");
        let safety_text = fs::read_to_string(&safety_path).unwrap();
        assert!(safety_text.contains("pre-restore-marker"));

        drive_state.lock().unwrap().corrupt_on_download = true;
        fs::write(tasks_dst.join("todo.json"), br#"{"keep":"local-intact"}"#).unwrap();
        let err = restore_backup_at(
            &store,
            &endpoints,
            &tasks_dst,
            &notes_dst,
            &personas_dst,
            &cfg_dst,
            &cfg_dst.with_file_name("Safety"),
            1_763_200_200_000,
        )
        .await
        .unwrap_err();
        assert!(err.contains("SHA-256"), "{err}");
        let kept = fs::read_to_string(tasks_dst.join("todo.json")).unwrap();
        assert!(kept.contains("local-intact"));

        let _ = fs::remove_dir_all(&root_src);
        let _ = fs::remove_dir_all(&root_dst);
    }

    #[tokio::test]
    async fn backup_lock_released_across_drive_network_io_and_in_flight_guard_skips_weekly() {
        let _serial = BACKUP_TEST_MUTEX.lock().await;

        // 1) RAII guard resets on drop and prevents concurrent acquisition.
        static TEST_FLAG: AtomicBool = AtomicBool::new(false);
        {
            let _g1 = BackupInFlightGuard::try_acquire(&TEST_FLAG).expect("first acquire");
            assert!(BackupInFlightGuard::try_acquire(&TEST_FLAG).is_none());
        }
        assert!(!TEST_FLAG.load(Ordering::Acquire));

        // 2) Slow upload holds network open; BACKUP_LOCK must be free and manual backup must not block.
        let store = agenda_store(
            "u@exemplo.test",
            "valid-tok",
            "valid-refresh",
            now_utc_ms() + 3_600_000,
        );
        let root = temp_workspace("lock-narrow");
        let tasks = root.join("Todo");
        let notes = root.join("Notes");
        let personas = root.join("Personas");
        let cfg = root.join("Config");
        fs::create_dir_all(&tasks).unwrap();
        fs::create_dir_all(&notes).unwrap();
        fs::create_dir_all(&personas).unwrap();
        fs::create_dir_all(&cfg).unwrap();
        fs::write(
            tasks.join("todo.json"),
            br#"{"schemaVersion":1,"items":[]}"#,
        )
        .unwrap();

        let upload_started = Arc::new(tokio::sync::Notify::new());
        let release_upload = Arc::new(tokio::sync::Notify::new());
        let pause_first = Arc::new(AtomicBool::new(true));

        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let us = upload_started.clone();
        let ru = release_upload.clone();
        let pf = pause_first.clone();
        tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                let us = us.clone();
                let ru = ru.clone();
                let pf = pf.clone();
                tokio::spawn(async move {
                    let Some((method, target, _)) = read_http_request(&mut stream).await else {
                        return;
                    };
                    let resp_body = if method == "GET" && target.starts_with("/drive/v3/files?") {
                        let parsed = Url::parse(&format!("http://127.0.0.1{target}")).unwrap();
                        let q = parsed
                            .query_pairs()
                            .find(|(k, _)| k == "q")
                            .map(|(_, v)| v.into_owned())
                            .unwrap_or_default();
                        if q.contains(DRIVE_ROOT_FOLDER) {
                            format!(r#"{{"files":[{{"id":"folder-root","name":"{DRIVE_ROOT_FOLDER}"}}]}}"#).into_bytes()
                        } else if q.contains(DRIVE_DEVICE_FOLDER) {
                            format!(r#"{{"files":[{{"id":"folder-dev","name":"{DRIVE_DEVICE_FOLDER}"}}]}}"#).into_bytes()
                        } else {
                            br#"{"files":[]}"#.to_vec()
                        }
                    } else if target.starts_with("/upload/drive/v3/files") {
                        if pf.swap(false, Ordering::AcqRel) {
                            us.notify_one();
                            ru.notified().await;
                        }
                        br#"{"id":"bak-concurrent"}"#.to_vec()
                    } else {
                        br#"{"error":"unknown"}"#.to_vec()
                    };
                    let hdr = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        resp_body.len()
                    );
                    let _ = stream.write_all(hdr.as_bytes()).await;
                    let _ = stream.write_all(&resp_body).await;
                });
            }
        });

        let endpoints = GoogleEndpoints {
            drive_files_url: format!("http://127.0.0.1:{port}/drive/v3/files"),
            drive_upload_url: format!("http://127.0.0.1:{port}/upload/drive/v3/files"),
            ..Default::default()
        };

        let store1 = store.clone();
        let ep1 = endpoints.clone();
        let (t1, n1, p1, c1) = (tasks.clone(), notes.clone(), personas.clone(), cfg.clone());
        let slow_backup = tokio::spawn(async move {
            run_backup_now(&store1, &ep1, &t1, &n1, &p1, &c1, 1_763_200_000_000).await
        });

        upload_started.notified().await;

        // BACKUP_LOCK must NOT be held across the network await.
        assert!(
            BACKUP_LOCK.try_lock().is_ok(),
            "BACKUP_LOCK should be released before Drive HTTP upload"
        );
        // Weekly backup guard must report in-flight so scheduled runs skip immediately.
        assert!(
            BackupInFlightGuard::try_acquire(&BACKUP_IN_FLIGHT).is_none(),
            "BACKUP_IN_FLIGHT should be set while upload is active"
        );

        // A concurrent manual backup completes immediately without waiting for slow_backup.
        let manual = tokio::time::timeout(
            Duration::from_secs(5),
            run_backup_now(
                &store,
                &endpoints,
                &tasks,
                &notes,
                &personas,
                &cfg,
                1_763_200_050_000,
            ),
        )
        .await
        .expect("manual backup must not block behind active upload")
        .unwrap();
        assert_eq!(manual.file_id, "bak-concurrent");

        release_upload.notify_one();
        let first = slow_backup.await.unwrap().unwrap();
        assert_eq!(first.file_id, "bak-concurrent");
        assert!(
            !BACKUP_IN_FLIGHT.load(Ordering::Acquire),
            "BACKUP_IN_FLIGHT must reset after backup completes"
        );

        // Error path must also reset BACKUP_IN_FLIGHT via RAII Drop.
        let dead_endpoints = GoogleEndpoints {
            drive_files_url: "http://127.0.0.1:1/drive/v3/files".into(),
            drive_upload_url: "http://127.0.0.1:1/upload/drive/v3/files".into(),
            ..Default::default()
        };
        assert!(run_backup_now(
            &store,
            &dead_endpoints,
            &tasks,
            &notes,
            &personas,
            &cfg,
            1_763_200_060_000,
        )
        .await
        .is_err());
        assert!(
            !BACKUP_IN_FLIGHT.load(Ordering::Acquire),
            "BACKUP_IN_FLIGHT must reset on error"
        );

        let _ = fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn blocking_credential_store_does_not_stall_tokio_worker() {
        #[derive(Clone)]
        struct SlowStore {
            inner: MemoryStore,
            delay: Duration,
        }

        impl CredentialStore for SlowStore {
            fn get(&self, key: &str) -> Result<Option<String>, String> {
                std::thread::sleep(self.delay);
                self.inner.get(key)
            }

            fn set(&self, key: &str, value: &str) -> Result<(), String> {
                std::thread::sleep(self.delay);
                self.inner.set(key, value)
            }

            fn clear(&self, key: &str) -> Result<(), String> {
                std::thread::sleep(self.delay);
                self.inner.clear(key)
            }
        }

        let inner = agenda_store(
            "u@exemplo.test",
            "expired-acc",
            "valid-ref",
            now_utc_ms() - 60_000,
        );
        let slow = SlowStore {
            inner,
            delay: Duration::from_millis(35),
        };

        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            if let Ok((mut stream, _)) = listener.accept().await {
                let mut buf = vec![0u8; 4096];
                let _ = stream.read(&mut buf).await;
                let body = r#"{"access_token":"refreshed-tok","expires_in":3600}"#;
                let reply = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = stream.write_all(reply.as_bytes()).await;
            }
        });
        let endpoints = GoogleEndpoints {
            token_url: format!("http://127.0.0.1:{port}/token"),
            ..Default::default()
        };

        let (tok_res, ticks, max_gap) =
            measure_worker_ticks(ensure_valid_access_token(&slow, &endpoints)).await;
        assert_eq!(tok_res.unwrap(), "refreshed-tok");
        assert!(
            ticks >= 5,
            "expected Tokio timer ticks while slow CredentialStore ran in spawn_blocking, got {ticks}"
        );
        assert!(
            max_gap < Duration::from_millis(100),
            "slow CredentialStore stalled Tokio worker: max tick gap {:?}",
            max_gap
        );
    }

    #[test]
    fn google_mutations_invalidate_cache_and_emit_agenda_changed() {
        assert_eq!(AGENDA_CHANGED_EVENT, "agenda-changed");
        let prod = include_str!("google.rs")
            .split("#[cfg(test)]")
            .next()
            .unwrap();
        assert!(prod.contains("app.emit_to(crate::island::WINDOW_LABEL, AGENDA_CHANGED_EVENT, ())"));
        assert!(prod.contains("clear_agenda_cache(&AGENDA_CACHE);"));
        assert_eq!(prod.matches("notify_agenda_changed(&app);").count(), 4);
    }

    async fn start_mock_drive_download_server(backup_bytes: Vec<u8>) -> GoogleEndpoints {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let payload = Arc::new(backup_bytes);
        tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                let payload = payload.clone();
                tokio::spawn(async move {
                    let mut buf = [0u8; 4096];
                    let n = stream.read(&mut buf).await.unwrap_or(0);
                    let req = String::from_utf8_lossy(&buf[..n]);
                    let line = req.lines().next().unwrap_or("");
                    let body: Vec<u8> = if line.contains("alt=media") {
                        (*payload).clone()
                    } else if line.contains("Segunda") {
                        br#"{"files":[{"id":"root-1"}]}"#.to_vec()
                    } else if line.contains("Lumen-PC") {
                        br#"{"files":[{"id":"dev-1"}]}"#.to_vec()
                    } else {
                        br#"{"files":[{"id":"file-1"}]}"#.to_vec()
                    };
                    let reply = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        body.len()
                    );
                    let _ = stream.write_all(reply.as_bytes()).await;
                    let _ = stream.write_all(&body).await;
                });
            }
        });
        GoogleEndpoints {
            drive_files_url: format!("http://127.0.0.1:{port}/drive/v3/files"),
            drive_upload_url: format!("http://127.0.0.1:{port}/upload/drive/v3/files"),
            ..Default::default()
        }
    }

    #[tokio::test]
    async fn restore_aborts_before_overwriting_when_safety_snapshot_cannot_be_written() {
        let _serial = BACKUP_TEST_MUTEX.lock().await;
        let store = agenda_store(
            "dono@example.com",
            "valid-tok",
            "valid-refresh",
            now_utc_ms() + 3_600_000,
        );

        let root_src = temp_workspace("safety-abort-src");
        let tasks_src = root_src.join("Todo");
        let notes_src = root_src.join("Notes");
        let personas_src = root_src.join("Personas");
        let cfg_src = root_src.join("Config");
        fs::create_dir_all(&tasks_src).unwrap();
        fs::create_dir_all(&cfg_src).unwrap();
        fs::write(
            tasks_src.join("todo.json"),
            br#"{"schemaVersion":1,"items":[{"id":"from-backup"}]}"#,
        )
        .unwrap();
        fs::write(cfg_src.join("settings.json"), br#"{"language":"en"}"#).unwrap();
        let pkg = build_backup_package_at(
            &tasks_src,
            &notes_src,
            &personas_src,
            &cfg_src,
            1_763_200_000_000,
        )
        .unwrap();
        let endpoints = start_mock_drive_download_server(serde_json::to_vec(&pkg).unwrap()).await;

        let root_dst = temp_workspace("safety-abort-dst");
        let tasks_dst = root_dst.join("Todo");
        let notes_dst = root_dst.join("Notes");
        let personas_dst = root_dst.join("Personas");
        let cfg_dst = root_dst.join("Config");
        fs::create_dir_all(&tasks_dst).unwrap();
        fs::create_dir_all(&cfg_dst).unwrap();
        fs::write(
            tasks_dst.join("todo.json"),
            br#"{"schemaVersion":1,"items":[{"id":"keep-me"}]}"#,
        )
        .unwrap();
        fs::write(cfg_dst.join("settings.json"), br#"{"language":"pt-BR"}"#).unwrap();

        // safety_dir points to a regular file, so writing `safety_dir/pre-restore.json` must fail.
        let blocked_safety_dir = root_dst.join("SafetyBlockedFile");
        fs::write(&blocked_safety_dir, b"not a directory").unwrap();

        let err = restore_backup_at(
            &store,
            &endpoints,
            &tasks_dst,
            &notes_dst,
            &personas_dst,
            &cfg_dst,
            &blocked_safety_dir,
            1_763_200_100_000,
        )
        .await
        .unwrap_err();
        assert!(err.contains("snapshot de segurança"), "{err}");

        // Existing user data must remain untouched.
        let todo_after = fs::read_to_string(tasks_dst.join("todo.json")).unwrap();
        assert!(todo_after.contains("keep-me"), "{todo_after}");
        let cfg_after = fs::read_to_string(cfg_dst.join("settings.json")).unwrap();
        assert!(cfg_after.contains("pt-BR"), "{cfg_after}");

        let _ = fs::remove_dir_all(&root_src);
        let _ = fs::remove_dir_all(&root_dst);
    }

    #[tokio::test]
    async fn restore_merges_settings_preserving_local_machine_fields_and_filtering_credentials() {
        let _serial = BACKUP_TEST_MUTEX.lock().await;
        let store = agenda_store(
            "dono@example.com",
            "valid-tok",
            "valid-refresh",
            now_utc_ms() + 3_600_000,
        );

        let root_src = temp_workspace("settings-merge-src");
        let tasks_src = root_src.join("Todo");
        let notes_src = root_src.join("Notes");
        let personas_src = root_src.join("Personas");
        let cfg_src = root_src.join("Config");
        fs::create_dir_all(&cfg_src).unwrap();
        fs::write(
            cfg_src.join("settings.json"),
            serde_json::to_vec(&serde_json::json!({
                "language": "fr",
                "soundVolume": 0.42,
                "autostart": true,
                "hooksInstalled": false,
                "phoneLink": false,
                "phoneRelayUrl": "wss://other.example/relay",
                "agyApprovalsEnabled": true,
                "customUrl": "https://user:secret@private.example/v1"
            }))
            .unwrap(),
        )
        .unwrap();
        let pkg = build_backup_package_at(
            &tasks_src,
            &notes_src,
            &personas_src,
            &cfg_src,
            1_763_200_000_000,
        )
        .unwrap();
        let endpoints = start_mock_drive_download_server(serde_json::to_vec(&pkg).unwrap()).await;

        let root_dst = temp_workspace("settings-merge-dst");
        let tasks_dst = root_dst.join("Todo");
        let notes_dst = root_dst.join("Notes");
        let personas_dst = root_dst.join("Personas");
        let cfg_dst = root_dst.join("Config");
        fs::create_dir_all(&cfg_dst).unwrap();
        fs::write(
            cfg_dst.join("settings.json"),
            serde_json::to_vec(&serde_json::json!({
                "language": "pt-BR",
                "autostart": false,
                "hooksInstalled": true,
                "phoneLink": true,
                "phoneRelayUrl": "wss://local.example/relay",
                "agyApprovalsEnabled": false
            }))
            .unwrap(),
        )
        .unwrap();

        restore_backup_at(
            &store,
            &endpoints,
            &tasks_dst,
            &notes_dst,
            &personas_dst,
            &cfg_dst,
            &root_dst.join("Safety"),
            1_763_200_100_000,
        )
        .await
        .unwrap();

        let restored_cfg: Value =
            serde_json::from_str(&fs::read_to_string(cfg_dst.join("settings.json")).unwrap())
                .unwrap();
        // Portable keys come from the backup.
        assert_eq!(restored_cfg["language"], "fr");
        assert_eq!(restored_cfg["soundVolume"], 0.42);
        // Machine-specific keys keep this computer's local values.
        assert_eq!(restored_cfg["autostart"], false);
        assert_eq!(restored_cfg["hooksInstalled"], true);
        assert_eq!(restored_cfg["phoneLink"], true);
        assert_eq!(restored_cfg["phoneRelayUrl"], "wss://local.example/relay");
        assert_eq!(restored_cfg["agyApprovalsEnabled"], false);
        // URLs with embedded credentials are stripped.
        assert!(restored_cfg.get("customUrl").is_none());

        let _ = fs::remove_dir_all(&root_src);
        let _ = fs::remove_dir_all(&root_dst);
    }

    #[tokio::test]
    async fn finish_restore_unpairs_only_on_success() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        let calls = AtomicUsize::new(0);
        let err = super::finish_restore_with_unpair(Err("falha simulada".into()), || async {
            calls.fetch_add(1, Ordering::SeqCst);
        })
        .await;
        assert!(err.is_err());
        assert_eq!(calls.load(Ordering::SeqCst), 0);

        let summary = GoogleRestoreSummary {
            backup_created_at: "2026-12-25T10:00:00Z".into(),
            sha256: "abc".into(),
            tasks_restored: false,
            notes_restored: 0,
            personas_restored: false,
            settings_restored: false,
            safety_snapshot: String::new(),
        };
        let ok = super::finish_restore_with_unpair(Ok(summary), || async {
            calls.fetch_add(1, Ordering::SeqCst);
        })
        .await;
        assert!(ok.is_ok());
        assert_eq!(calls.load(Ordering::SeqCst), 1);
    }
}
