// Integration pollers — the Rust side of StripePoller / GithubPoller /
// VercelPoller / N8nPoller / ResendPoller / NotionPoller / CalcomPoller.
//
// Same endpoints, same first-run delays and intervals as the Swift pollers. Each
// one emits an `integration` event; the island owns the badge, the sound and the
// 60 s auto-clear, exactly as the Swift handlers do.
//
// Nothing is polled until its key exists in the Credential Manager, and no
// request goes anywhere the user has not configured.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::Duration;

use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::{watch, Notify, Semaphore};
use tokio::task::JoinSet;

use crate::github::{
    self, CiState, ContributionDay, GitHubActivity, GitHubPr, GitHubPulse, GitHubRepoCi,
    ReviewState,
};
use crate::island::WINDOW_LABEL;
use crate::log;
use crate::secrets;

const TIMEOUT: Duration = Duration::from_secs(10);
const POLLER_CONCURRENCY: usize = 6;

/// What the island receives. `event` is only set when something actually changed,
/// which is what drives the pill badge and the sound.
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct IntegrationUpdate {
    pub id: &'static str,
    pub data: Value,
    pub error: Option<String>,
    pub event: Option<IntegrationEvent>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct IntegrationEvent {
    pub success: bool,
    pub label: String,
    pub detail: Option<String>,
}

pub(crate) fn emit(app: &AppHandle, update: IntegrationUpdate) {
    let _ = app.emit_to(WINDOW_LABEL, "integration", update);
}

static HTTP_CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .timeout(TIMEOUT)
        .build()
        .unwrap_or_default()
});

static NO_REDIRECT_CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .timeout(TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .unwrap_or_default()
});

fn client() -> &'static reqwest::Client {
    &HTTP_CLIENT
}

fn no_redirect_client() -> &'static reqwest::Client {
    &NO_REDIRECT_CLIENT
}

/// Set from the tray's Pause item. While it is on, nothing reaches the network:
/// pausing Coucou has to mean pausing Coucou, not just hiding the island.
pub static PAUSED: AtomicBool = AtomicBool::new(false);

/// Sinaliza mudanças de pausa, integrações ativas ou wake do sistema para acordar/estacionar
/// os laços de polling sem manter timers permanentes rodando em repouso.
static STATE_CHANGED: LazyLock<watch::Sender<u64>> = LazyLock::new(|| watch::channel(0).0);

fn notify_state_changed() {
    STATE_CHANGED.send_modify(|v| *v = v.wrapping_add(1));
}

pub fn set_paused(on: bool) {
    let prev = PAUSED.swap(on, Ordering::Relaxed);
    if prev != on {
        notify_state_changed();
    }
}

/// Acorda os laços habilitados após retorno de sleep/hibernação (sem rajada).
pub fn on_system_wake() {
    notify_state_changed();
}

/// Spawns every poller with the macOS delays and intervals.
pub fn start(app: AppHandle) {
    // integration_n8n is parked (docs/ROADMAP-FORK.md Section 8); keep poll_n8n dormant.
    spawn(app.clone(), "integration_vercel", 5, 30, poll_vercel);
    spawn(app.clone(), "integration_stripe", 6, 30, poll_stripe);
    spawn(app.clone(), "integration_resend", 6, 60, poll_resend);
    spawn(app.clone(), "integration_github", 7, 300, poll_github);
    spawn(app.clone(), "integration_gitlab", 7, 300, poll_gitlab);
    spawn(app.clone(), "integration_gitea", 7, 300, poll_gitea);
    spawn_github_loops(app.clone());
    spawn(
        app.clone(),
        "integration_calcom",
        8,
        300,
        crate::calcom::poll,
    );
    spawn(app, "integration_notion", 9, 300, poll_notion);
}

/// True when the user has this integration switched on in settings.
pub(crate) fn enabled(app: &AppHandle, id: &str) -> bool {
    app.try_state::<crate::Shared>()
        .map(|shared| {
            let settings = shared.settings.lock().unwrap();
            settings.active_integrations.iter().any(|x| x == id)
        })
        .unwrap_or(false)
}

fn spawn<F, Fut>(app: AppHandle, id: &'static str, delay_secs: u64, every_secs: u64, poll: F)
where
    F: Fn(AppHandle) -> Fut + Send + 'static,
    Fut: std::future::Future<Output = ()> + Send,
{
    tauri::async_runtime::spawn(async move {
        let mut rx = STATE_CHANGED.subscribe();
        let mut first_delay = true;
        loop {
            // Integração desligada ou app pausado: estaciona completamente sem timer ativo (0% CPU).
            if PAUSED.load(Ordering::Relaxed) || !enabled(&app, id) {
                if rx.changed().await.is_err() {
                    return;
                }
                continue;
            }
            if first_delay {
                first_delay = false;
                tokio::select! {
                    _ = tokio::time::sleep(Duration::from_secs(delay_secs)) => {}
                    res = rx.changed() => {
                        if res.is_err() {
                            return;
                        }
                        continue;
                    }
                }
            }
            let mut ticker = tokio::time::interval(Duration::from_secs(every_secs));
            ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            loop {
                if PAUSED.load(Ordering::Relaxed) || !enabled(&app, id) {
                    break;
                }
                tokio::select! {
                    _ = ticker.tick() => {
                        if PAUSED.load(Ordering::Relaxed) || !enabled(&app, id) {
                            break;
                        }
                        poll(app.clone()).await;
                    }
                    res = rx.changed() => {
                        if res.is_err() {
                            return;
                        }
                        if PAUSED.load(Ordering::Relaxed) || !enabled(&app, id) {
                            break;
                        }
                    }
                }
            }
        }
    });
}

/// One-shot refresh from the Refresh buttons in the island.
pub async fn poll_once(app: AppHandle, id: &str) {
    match id {
        "integration_stripe" => poll_stripe(app).await,
        "integration_github" => {
            wake_github_pulse();
            github_refresh_if_stale("activity");
            poll_github(app).await
        }
        "integration_gitlab" => poll_gitlab(app).await,
        "integration_gitea" => poll_gitea(app).await,
        "integration_vercel" => poll_vercel(app).await,
        "integration_n8n" => {}
        "integration_resend" => poll_resend(app).await,
        "integration_notion" => poll_notion(app).await,
        "integration_calcom" => crate::calcom::poll(app).await,
        _ => {}
    }
}

// ── GitLab ───────────────────────────────────────────────────────────────────
fn gitea_api_base() -> Option<String> {
    let url = secrets::get("gitea-url")?;
    let parsed = reqwest::Url::parse(url.trim()).ok()?;
    if !matches!(parsed.scheme(), "http" | "https") || parsed.host_str().is_none() {
        return None;
    }
    Some(format!("{}/api/v1", parsed.as_str().trim_end_matches('/')))
}

async fn poll_gitea(app: AppHandle) {
    if PAUSED.load(Ordering::Relaxed) || !enabled(&app, "integration_gitea") {
        return;
    }
    let (Some(token), Some(base)) = (secrets::get("gitea-token"), gitea_api_base()) else {
        return;
    };
    if let Some(update) = fetch_gitea_update(no_redirect_client(), &base, &token).await {
        emit(&app, update);
    }
}

async fn fetch_gitea_update(
    http: &reqwest::Client,
    base: &str,
    token: &str,
) -> Option<IntegrationUpdate> {
    let user = http
        .get(format!("{base}/user"))
        .header("Authorization", format!("token {token}"))
        .send()
        .await;
    let Ok(response) = user else { return None };
    if !response.status().is_success() {
        return Some(IntegrationUpdate {
            id: "integration_gitea",
            data: json!({}),
            error: Some(status_error(
                response.status().as_u16(),
                &crate::i18n::t("Token lacks the needed scope"),
            )),
            event: None,
        });
    }
    let user: Value = response.json().await.unwrap_or(json!({}));
    let profile_url = user.get("html_url").and_then(Value::as_str).unwrap_or("");
    // Gitea's heatmap API is the equivalent of GitHub's contribution calendar.
    // The full year supplies the compact card and detail grid. This is optional
    // on older/self-hosted instances, so a missing one never hides the stats.
    let login = user.get("login").and_then(Value::as_str).unwrap_or("");

    let repos_fut = async {
        match http
            .get(format!("{base}/user/repos?limit=100&sort=updated"))
            .header("Authorization", format!("token {token}"))
            .send()
            .await
        {
            Ok(r) if r.status().is_success() => r.json::<Vec<Value>>().await.unwrap_or_default(),
            _ => Vec::new(),
        }
    };
    let heatmap_fut = async {
        if login.is_empty() {
            Vec::new()
        } else {
            match http
                .get(format!("{base}/users/{login}/heatmap"))
                .header("Authorization", format!("token {token}"))
                .send()
                .await
            {
                Ok(r) if r.status().is_success() => {
                    r.json::<Vec<Value>>().await.unwrap_or_default()
                }
                _ => Vec::new(),
            }
        }
    };
    let my_raw_fut = gitea_get(
        http,
        token,
        format!("{base}/repos/issues/search?state=open&type=pulls&created=true&limit=20"),
    );
    let review_raw_fut = gitea_get(
        http,
        token,
        format!("{base}/repos/issues/search?state=open&type=pulls&review_requested=true&limit=20"),
    );

    let (repos, heatmap, my_raw, review_raw) =
        tokio::join!(repos_fut, heatmap_fut, my_raw_fut, review_raw_fut);

    let stars: i64 = repos
        .iter()
        .filter_map(|r| r.get("stars_count").and_then(Value::as_i64))
        .sum();
    let open_prs: i64 = repos
        .iter()
        .filter_map(|r| r.get("open_pr_counter").and_then(Value::as_i64))
        .sum();
    let activity = gitea_activity(&heatmap, now_ms());
    let my_prs = gitea_prs(&my_raw);
    let to_review = gitea_prs(&review_raw);
    let main_ci = gitea_main_ci(http, token, base, &repos).await;
    let pulse = GitHubPulse {
        login: login.to_string(),
        my_prs,
        to_review,
        main_ci,
        fetched_at: now_ms(),
    };
    Some(IntegrationUpdate {
        id: "integration_gitea",
        data: json!({
            "totalRepos": repos.len(), "totalStars": stars, "openPRs": open_prs,
            "profileUrl": profile_url, "pulse": pulse, "activity": activity,
        }),
        error: None,
        event: None,
    })
}

async fn gitea_get(http: &reqwest::Client, token: &str, url: String) -> Vec<Value> {
    match http
        .get(url)
        .header("Authorization", format!("token {token}"))
        .send()
        .await
    {
        Ok(r) if r.status().is_success() => r.json().await.unwrap_or_default(),
        _ => Vec::new(),
    }
}

fn gitea_prs(raw: &[Value]) -> Vec<GitHubPr> {
    raw.iter()
        .filter_map(|pr| {
            let repo = pr
                .get("repository")?
                .get("full_name")?
                .as_str()?
                .to_string();
            let number = pr.get("number")?.as_i64()?;
            Some(GitHubPr {
                id: format!("{repo}#{number}"),
                title: pr
                    .get("title")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                url: pr
                    .get("html_url")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                repo,
                number,
                is_draft: pr.get("is_draft").and_then(Value::as_bool).unwrap_or(false),
                ci: CiState::Unknown,
                review: ReviewState::Unknown,
                head_sha: None,
            })
        })
        .collect()
}

fn gitea_ci(state: Option<&str>) -> CiState {
    match state.map(str::to_ascii_lowercase).as_deref() {
        Some("success") => CiState::Success,
        Some("pending") => CiState::Pending,
        Some("failure") | Some("error") => CiState::Failure,
        _ => CiState::Unknown,
    }
}

pub(crate) fn gitea_workflow_ci(status: Option<&str>, conclusion: Option<&str>) -> CiState {
    let s = status.map(str::to_ascii_lowercase);
    let c = conclusion.map(str::to_ascii_lowercase);

    match (s.as_deref(), c.as_deref()) {
        (Some("completed") | Some("done"), Some("success")) => CiState::Success,
        (
            Some("completed") | Some("done"),
            Some("failure") | Some("timed_out") | Some("cancelled") | Some("action_required"),
        ) => CiState::Failure,
        (Some("completed") | Some("done"), Some("skipped") | Some("neutral")) => CiState::Success,
        (
            Some(
                "running" | "in_progress" | "queued" | "waiting" | "pending" | "blocked"
                | "requested",
            ),
            _,
        ) => CiState::Pending,
        _ => match (s.as_deref(), c.as_deref()) {
            (Some("success"), _) | (_, Some("success")) => CiState::Success,
            (Some("failure"), _) | (_, Some("failure")) => CiState::Failure,
            (Some("pending"), _) | (_, Some("pending")) => CiState::Pending,
            _ => CiState::Unknown,
        },
    }
}

async fn gitea_actions_ci(
    http: &reqwest::Client,
    token: &str,
    base: &str,
    repo: &str,
    branch: &str,
) -> Option<(CiState, Option<String>)> {
    let url = format!("{base}/repos/{repo}/actions/runs?branch={branch}&page=1&limit=5");
    let resp = http
        .get(url)
        .header("Authorization", format!("token {token}"))
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let body: Value = resp.json().await.ok()?;
    let runs = if let Some(arr) = body.get("workflow_runs").and_then(Value::as_array) {
        arr.as_slice()
    } else if let Some(arr) = body.as_array() {
        arr.as_slice()
    } else {
        &[]
    };

    let target = runs.iter().find(|r| {
        r.get("head_branch")
            .and_then(Value::as_str)
            .is_none_or(|b| b.eq_ignore_ascii_case(branch))
    })?;

    let status = target.get("status").and_then(Value::as_str);
    let conclusion = target.get("conclusion").and_then(Value::as_str);
    let head_sha = target
        .get("head_sha")
        .and_then(Value::as_str)
        .map(str::to_string);
    let ci = gitea_workflow_ci(status, conclusion);
    if ci != CiState::Unknown {
        Some((ci, head_sha))
    } else {
        None
    }
}

async fn gitea_main_ci(
    http: &reqwest::Client,
    token: &str,
    base: &str,
    repos: &[Value],
) -> Vec<GitHubRepoCi> {
    let sem = Arc::new(Semaphore::new(POLLER_CONCURRENCY));
    let mut join_set = JoinSet::new();

    for (idx, repo) in repos.iter().take(20).enumerate() {
        let Some(name) = repo
            .get("full_name")
            .and_then(Value::as_str)
            .map(str::to_string)
        else {
            continue;
        };
        let branch = repo
            .get("default_branch")
            .and_then(Value::as_str)
            .unwrap_or("main")
            .to_string();
        let url = repo
            .get("html_url")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();

        let Ok(permit) = sem.clone().acquire_owned().await else {
            break;
        };
        let http = http.clone();
        let token = token.to_string();
        let base = base.to_string();

        join_set.spawn(async move {
            let _permit = permit;
            let statuses = gitea_get(
                &http,
                &token,
                format!("{base}/repos/{name}/commits/{branch}/statuses?limit=1&sort=recentupdate"),
            )
            .await;
            let mut ci = gitea_ci(
                statuses
                    .first()
                    .and_then(|s| s.get("state"))
                    .and_then(Value::as_str),
            );
            let mut head_sha = None;
            if ci == CiState::Unknown {
                if let Some((action_ci, action_sha)) =
                    gitea_actions_ci(&http, &token, &base, &name, &branch).await
                {
                    ci = action_ci;
                    head_sha = action_sha;
                }
            }
            (
                idx,
                GitHubRepoCi {
                    repo: name,
                    url,
                    branch,
                    ci,
                    head_sha,
                },
            )
        });
    }

    let mut indexed = Vec::new();
    while let Some(res) = join_set.join_next().await {
        if let Ok(item) = res {
            indexed.push(item);
        }
    }
    indexed.sort_by_key(|(idx, _)| *idx);
    indexed.into_iter().map(|(_, item)| item).collect()
}

fn gitea_activity(heatmap: &[Value], fetched_at: u64) -> GitHubActivity {
    let today = (fetched_at / 86_400_000) as i64;
    let mut start = today - 364;
    start -= i64::from(civil_day(start).3);
    let mut weeks: Vec<Vec<ContributionDay>> = Vec::new();
    for day in start..=today {
        let (y, m, d, weekday) = civil_day(day);
        if weekday == 0 || weeks.is_empty() {
            weeks.push(Vec::new());
        }
        let count = heatmap
            .iter()
            .find_map(|entry| {
                let ts = entry.get("timestamp")?.as_i64()?;
                let entry_day = if ts > 10_000_000_000 {
                    ts / 86_400_000
                } else {
                    ts / 86_400
                };
                (entry_day == day).then(|| {
                    entry
                        .get("contributions")
                        .and_then(Value::as_i64)
                        .unwrap_or(0)
                        .max(0)
                })
            })
            .unwrap_or(0);
        weeks.last_mut().unwrap().push(ContributionDay {
            date: format!("{y:04}-{m:02}-{d:02}"),
            count,
            weekday,
            level: if count == 0 {
                0
            } else if count == 1 {
                1
            } else if count < 4 {
                2
            } else if count < 8 {
                3
            } else {
                4
            },
        });
    }
    let total = weeks.iter().flatten().map(|d| d.count).sum();
    GitHubActivity {
        total,
        weeks,
        fetched_at,
    }
}

/// Maps a credential-store key to the integration pill that uses it.
pub fn integration_id_for_secret_key(key: &str) -> Option<&'static str> {
    match key {
        "stripe-api-key" => Some("integration_stripe"),
        "vercel-token" => Some("integration_vercel"),
        "resend-api-key" => Some("integration_resend"),
        "notion-api-key" => Some("integration_notion"),
        "calcom-api-key" => Some("integration_calcom"),
        "gitlab-token" | "gitlab-url" => Some("integration_gitlab"),
        "gitea-token" | "gitea-url" => Some("integration_gitea"),
        "n8n-api-key" | "n8n-url" => Some("integration_n8n"),
        "github-token" => Some(GITHUB_ID),
        _ => None,
    }
}

fn seen_key_for_integration(id: &str) -> Option<&'static str> {
    match id {
        "integration_stripe" => Some("stripe"),
        "integration_vercel" => Some("vercel"),
        "integration_n8n" => Some("n8n"),
        _ => None,
    }
}

fn clear_seen(id: &str) {
    if let Some(key) = seen_key_for_integration(id) {
        SEEN.0.lock().unwrap().remove(key);
    }
}

/// An integration credential was saved or cleared: forget cached poller state
/// and clear old card data/errors, then trigger a single refresh when active
/// and unpaused.
pub fn credentials_changed(app: &AppHandle, key: &str) {
    let Some(id) = integration_id_for_secret_key(key) else {
        return;
    };
    if id == GITHUB_ID {
        github_token_changed(app);
        return;
    }
    clear_seen(id);
    emit(
        app,
        IntegrationUpdate {
            id,
            data: json!({}),
            error: None,
            event: None,
        },
    );
    if !PAUSED.load(Ordering::Relaxed) && enabled(app, id) {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            poll_once(app, id).await;
        });
    }
}

fn gitlab_ci(raw: Option<&str>) -> CiState {
    match raw {
        Some("success") => CiState::Success,
        Some("failed") | Some("canceled") | Some("skipped") => CiState::Failure,
        Some("running")
        | Some("pending")
        | Some("created")
        | Some("preparing")
        | Some("waiting_for_resource") => CiState::Pending,
        _ => CiState::Unknown,
    }
}

/// Gregorian date and Sunday-based weekday for a day counted from 1970-01-01.
fn civil_day(day: i64) -> (i32, u32, u32, u8) {
    let (year, month, date) = crate::tasks::model::civil_from_days(day);
    (
        year as i32,
        month as u32,
        date as u32,
        (day + 4).rem_euclid(7) as u8,
    )
}

fn gitlab_activity(events: &[Value], fetched_at: u64) -> GitHubActivity {
    let mut counts: std::collections::HashMap<String, i64> = std::collections::HashMap::new();
    for event in events {
        if let Some(date) = event
            .get("created_at")
            .and_then(Value::as_str)
            .and_then(|s| s.get(..10))
        {
            *counts.entry(date.to_string()).or_default() += 1;
        }
    }
    let today = (fetched_at / 86_400_000) as i64;
    let mut start = today - 364;
    start -= i64::from(civil_day(start).3); // start the first column on Sunday
    let mut weeks: Vec<Vec<ContributionDay>> = Vec::new();
    for day in start..=today {
        let (year, month, date, weekday) = civil_day(day);
        if weekday == 0 || weeks.is_empty() {
            weeks.push(Vec::new());
        }
        let key = format!("{year:04}-{month:02}-{date:02}");
        let count = counts.get(&key).copied().unwrap_or(0);
        let level = if count == 0 {
            0
        } else if count == 1 {
            1
        } else if count <= 3 {
            2
        } else if count <= 7 {
            3
        } else {
            4
        };
        weeks.last_mut().unwrap().push(ContributionDay {
            date: key,
            count,
            level,
            weekday,
        });
    }
    let total = weeks.iter().flatten().map(|day| day.count).sum();
    GitHubActivity {
        total,
        weeks,
        fetched_at,
    }
}

async fn poll_gitlab(app: AppHandle) {
    if PAUSED.load(Ordering::Relaxed) || !enabled(&app, "integration_gitlab") {
        return;
    }
    let Some(token) = secrets::get("gitlab-token") else {
        return;
    };
    let instance = secrets::get("gitlab-url").unwrap_or_else(|| "https://gitlab.com".into());
    let Ok(instance) = reqwest::Url::parse(instance.trim()) else {
        return;
    };
    if !matches!(instance.scheme(), "http" | "https") || instance.host_str().is_none() {
        return;
    }
    let base = instance.as_str().trim_end_matches('/').to_string();
    // PRIVATE-TOKEN must never follow an instance redirect to another server.
    if let Some(update) = fetch_gitlab_update(no_redirect_client(), &base, &token).await {
        emit(&app, update);
    }
}

async fn fetch_gitlab_update(
    http: &reqwest::Client,
    base: &str,
    token: &str,
) -> Option<IntegrationUpdate> {
    let headers = |request: reqwest::RequestBuilder| request.header("PRIVATE-TOKEN", token);
    let user = headers(http.get(format!("{base}/api/v4/user")))
        .send()
        .await;
    let Ok(user) = user else { return None };
    if !user.status().is_success() {
        return Some(IntegrationUpdate {
            id: "integration_gitlab",
            data: json!({}),
            error: Some(status_error(
                user.status().as_u16(),
                &crate::i18n::t("Token lacks the needed scope"),
            )),
            event: None,
        });
    }
    let user: Value = user.json().await.unwrap_or(json!({}));
    let login = user
        .get("username")
        .and_then(Value::as_str)
        .unwrap_or("GitLab")
        .to_string();
    let profile_url = user
        .get("web_url")
        .and_then(Value::as_str)
        .map(str::to_string);

    let list = |url: String| async move {
        match headers(http.get(url)).send().await {
            Ok(v) if v.status().is_success() => v.json::<Vec<Value>>().await.unwrap_or_default(),
            _ => Vec::new(),
        }
    };

    // GitHub's overview counts repositories owned by the user, so GitLab does
    // the same. Walk the pages for accurate repository and star totals; the
    // first ten (ordered by recent activity) also drive default-branch CI.
    let projects_fut = async {
        let mut projects = Vec::new();
        for page in 1..=10 {
            let response = headers(http.get(format!("{base}/api/v4/projects")).query(&[
                ("owned", "true"),
                ("simple", "true"),
                ("order_by", "last_activity_at"),
                ("per_page", "100"),
                ("page", &page.to_string()),
            ]))
            .send()
            .await;
            let batch: Vec<Value> = match response {
                Ok(r) if r.status().is_success() => r.json().await.unwrap_or_default(),
                _ => Vec::new(),
            };
            let done = batch.len() < 100;
            projects.extend(batch);
            if done {
                break;
            }
        }
        projects
    };
    let mine_fut = list(format!(
        "{base}/api/v4/merge_requests?scope=created_by_me&state=opened&per_page=20"
    ));
    let review_fut = list(format!(
        "{base}/api/v4/merge_requests?scope=reviews_for_me&state=opened&per_page=20"
    ));
    let events_fut = async {
        let mut events = Vec::new();
        let today = (now_ms() / 86_400_000) as i64;
        let (year, month, day, _) = civil_day(today - 364);
        let after = format!("{year:04}-{month:02}-{day:02}");
        for page in 1..=10 {
            let batch = list(format!(
                "{base}/api/v4/events?scope=all&after={after}&per_page=100&page={page}"
            ))
            .await;
            let done = batch.len() < 100;
            events.extend(batch);
            if done {
                break;
            }
        }
        events
    };

    let (projects, mine, review, events) =
        tokio::join!(projects_fut, mine_fut, review_fut, events_fut);

    let to_pr = |v: &Value| -> Option<GitHubPr> {
        let repo = v
            .get("references")?
            .get("full")?
            .as_str()?
            .split('!')
            .next()?
            .to_string();
        let n = v.get("iid")?.as_i64()?;
        Some(GitHubPr {
            id: format!("{repo}#{n}"),
            title: v.get("title")?.as_str()?.to_string(),
            url: v.get("web_url")?.as_str()?.to_string(),
            repo,
            number: n,
            is_draft: v.get("draft").and_then(Value::as_bool).unwrap_or(false),
            ci: gitlab_ci(
                v.get("head_pipeline")
                    .and_then(|p| p.get("status"))
                    .and_then(Value::as_str),
            ),
            review: ReviewState::Unknown,
            head_sha: v.get("sha").and_then(Value::as_str).map(str::to_string),
        })
    };

    let sem = Arc::new(Semaphore::new(POLLER_CONCURRENCY));
    let mut join_set = JoinSet::new();
    for (idx, project) in projects.iter().take(10).enumerate() {
        let (Some(id), Some(repo), Some(url)) = (
            project.get("id").and_then(Value::as_i64),
            project
                .get("path_with_namespace")
                .and_then(Value::as_str)
                .map(str::to_string),
            project
                .get("web_url")
                .and_then(Value::as_str)
                .map(str::to_string),
        ) else {
            continue;
        };
        let branch = project
            .get("default_branch")
            .and_then(Value::as_str)
            .unwrap_or("main")
            .to_string();

        let Ok(permit) = sem.clone().acquire_owned().await else {
            break;
        };
        let http = http.clone();
        let base = base.to_string();
        let token = token.to_string();

        join_set.spawn(async move {
            let _permit = permit;
            let pipelines: Vec<Value> = match http
                .get(format!("{base}/api/v4/projects/{id}/pipelines"))
                .query(&[("ref", branch.as_str()), ("per_page", "1")])
                .header("PRIVATE-TOKEN", &token)
                .send()
                .await
            {
                Ok(r) if r.status().is_success() => r.json().await.unwrap_or_default(),
                _ => Vec::new(),
            };
            let ci = gitlab_ci(
                pipelines
                    .first()
                    .and_then(|p| p.get("status"))
                    .and_then(Value::as_str),
            );
            (
                idx,
                GitHubRepoCi {
                    repo,
                    url,
                    branch,
                    ci,
                    head_sha: None,
                },
            )
        });
    }

    let mut indexed_ci = Vec::new();
    while let Some(res) = join_set.join_next().await {
        if let Ok(item) = res {
            indexed_ci.push(item);
        }
    }
    indexed_ci.sort_by_key(|(idx, _)| *idx);
    let main_ci: Vec<GitHubRepoCi> = indexed_ci.into_iter().map(|(_, item)| item).collect();

    let fetched_at = now_ms();
    let pulse = GitHubPulse {
        login,
        my_prs: mine.iter().filter_map(to_pr).collect(),
        to_review: review.iter().filter_map(to_pr).collect(),
        main_ci,
        fetched_at,
    };
    let activity = gitlab_activity(&events, fetched_at);
    let stars: i64 = projects
        .iter()
        .filter_map(|p| p.get("star_count").and_then(Value::as_i64))
        .sum();
    Some(IntegrationUpdate {
        id: "integration_gitlab",
        data: json!({ "projects": projects.len(), "totalRepos": projects.len(), "totalStars": stars, "profileUrl": profile_url, "pulse": pulse, "activity": activity }),
        error: None,
        event: None,
    })
}

/// Remembers the newest id per integration so an event fires once, not on every poll.
struct Seen(Mutex<std::collections::HashMap<&'static str, String>>);

static SEEN: std::sync::LazyLock<Seen> =
    std::sync::LazyLock::new(|| Seen(Mutex::new(std::collections::HashMap::new())));

/// Returns true the first time a given id is seen (and false on the very first
/// load, which only fills the card).
fn is_new(key: &'static str, id: &str) -> bool {
    let mut map = SEEN.0.lock().unwrap();
    match map.insert(key, id.to_string()) {
        Some(previous) => previous != id,
        None => false, // first poll: populate silently, like the Swift pollers
    }
}

/// The card's error line, in the interface language (i18n.rs);
/// `unauthorised_hint` comes translated.
fn status_error(code: u16, unauthorised_hint: &str) -> String {
    match code {
        401 => crate::i18n::t("Invalid API key (401)"),
        403 => unauthorised_hint.to_string(),
        _ => crate::i18n::tf("API error {code}", &[("code", &code.to_string())]),
    }
}

// ── Stripe ────────────────────────────────────────────────────────────────────

fn parse_stripe_balance(json: &Value) -> (i64, String) {
    let mut buckets: Vec<Value> = Vec::new();
    for k in ["available", "pending"] {
        if let Some(arr) = json.get(k).and_then(Value::as_array) {
            buckets.extend(arr.iter().cloned());
        }
    }
    let currency = buckets
        .first()
        .and_then(|b| b.get("currency"))
        .and_then(Value::as_str)
        .unwrap_or("eur")
        .to_string();
    let amount: i64 = buckets
        .iter()
        .filter(|b| b.get("currency").and_then(Value::as_str) == Some(&currency))
        .filter_map(|b| b.get("amount").and_then(Value::as_i64))
        .sum();
    (amount, currency)
}

async fn poll_stripe(app: AppHandle) {
    let Some(key) = secrets::get("stripe-api-key") else {
        return;
    };
    let auth = format!(
        "Basic {}",
        crate::claude::base64_for(format!("{key}:").as_bytes())
    );
    if let Some(update) = fetch_stripe_update(client(), "https://api.stripe.com", &auth, |id| {
        is_new("stripe", id)
    })
    .await
    {
        emit(&app, update);
    }
}

async fn fetch_stripe_update<F>(
    http: &reqwest::Client,
    base: &str,
    auth: &str,
    check_is_new: F,
) -> Option<IntegrationUpdate>
where
    F: FnOnce(&str) -> bool,
{
    let (balance, charges) = tokio::join!(
        http.get(format!("{base}/v1/balance"))
            .header("Authorization", auth)
            .send(),
        http.get(format!("{base}/v1/charges?limit=3"))
            .header("Authorization", auth)
            .send(),
    );

    let (amount, currency) = match balance {
        Ok(r) if r.status().is_success() => {
            let json: Value = r.json().await.unwrap_or(json!({}));
            parse_stripe_balance(&json)
        }
        Ok(r) => {
            let code = r.status().as_u16();
            return Some(IntegrationUpdate {
                id: "integration_stripe",
                data: json!({}),
                error: Some(status_error(
                    code,
                    &crate::i18n::t("Use a secret key (sk_live_… not pk_live_…)"),
                )),
                event: None,
            });
        }
        Err(e) => {
            return Some(IntegrationUpdate {
                id: "integration_stripe",
                data: json!({}),
                error: Some(crate::i18n::tf(
                    "No connection: {error}",
                    &[("error", &e.to_string())],
                )),
                event: None,
            });
        }
    };

    let Ok(response) = charges else { return None };
    if !response.status().is_success() {
        return None;
    }
    let json: Value = response.json().await.unwrap_or(json!({}));
    let payments: Vec<Value> = json
        .get("data")
        .and_then(Value::as_array)
        .map(|list| {
            list.iter()
                .filter_map(|c| {
                    let description = c
                        .get("description")
                        .and_then(Value::as_str)
                        .or_else(|| {
                            c.get("billing_details")
                                .and_then(|b| b.get("name"))
                                .and_then(Value::as_str)
                        })
                        .map(str::to_string);
                    Some(json!({
                        "id": c.get("id")?.as_str()?,
                        "amount": c.get("amount")?.as_i64()?,
                        "currency": c.get("currency")?.as_str()?,
                        "description": description,
                        "createdAt": c.get("created").and_then(Value::as_i64).unwrap_or(0) * 1000,
                        "status": c.get("status").and_then(Value::as_str).unwrap_or("succeeded"),
                    }))
                })
                .collect()
        })
        .unwrap_or_default();

    let newest = payments
        .first()
        .and_then(|p| p.get("id"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let event = if !newest.is_empty() && check_is_new(&newest) {
        let label = payments[0]
            .get("description")
            .and_then(Value::as_str)
            .map(str::to_string)
            .unwrap_or_else(|| {
                let cents = payments[0]
                    .get("amount")
                    .and_then(Value::as_i64)
                    .unwrap_or(0);
                format!("{:.2}", cents as f64 / 100.0)
            });
        Some(IntegrationEvent {
            success: true,
            label,
            detail: None,
        })
    } else {
        None
    };

    Some(IntegrationUpdate {
        id: "integration_stripe",
        data: json!({ "balance": amount, "currency": currency, "payments": payments }),
        error: None,
        event,
    })
}

// ── GitHub ────────────────────────────────────────────────────────────────────

enum GitHubFetch {
    Stats { total_repos: i64, stars: i64 },
    Error(String),
}

async fn poll_github(app: AppHandle) {
    if PAUSED.load(Ordering::Relaxed) || !enabled(&app, GITHUB_ID) {
        return;
    }
    let token = match crate::github_conta::token_leitura_resultado_async().await {
        Ok(Some(t)) => t,
        Ok(None) => return,
        Err(err) => {
            emit_github_error(&app, err);
            return;
        }
    };
    match fetch_github_stats(client(), "https://api.github.com", &token).await {
        GitHubFetch::Stats { total_repos, stars } => {
            GITHUB.cache.lock().unwrap().stats = Some((total_repos, stars));
            emit_github(&app);
        }
        GitHubFetch::Error(err) => emit_github_error(&app, err),
    }
}

async fn fetch_github_stats(http: &reqwest::Client, base: &str, token: &str) -> GitHubFetch {
    let user = http
        .get(format!("{base}/user"))
        .header("Authorization", format!("Bearer {token}"))
        .header("Accept", "application/vnd.github+json")
        .header("User-Agent", "Coucou")
        .send()
        .await;
    let response = match user {
        Ok(r) => r,
        Err(e) => {
            log::line("github user: no connection");
            return GitHubFetch::Error(crate::i18n::tf(
                "No connection: {error}",
                &[("error", &e.to_string())],
            ));
        }
    };
    if !response.status().is_success() {
        let status = response.status().as_u16();
        let sso = response.headers().contains_key("x-github-sso");
        let rate_zero = response
            .headers()
            .get("x-ratelimit-remaining")
            .and_then(|v| v.to_str().ok())
            .is_some_and(|v| v.trim() == "0");
        let body = response.json::<Value>().await.ok();
        return GitHubFetch::Error(github_http_error(status, sso, rate_zero, body.as_ref()));
    }
    let json: Value = response.json().await.unwrap_or(json!({}));
    let public = json
        .get("public_repos")
        .and_then(Value::as_i64)
        .unwrap_or(0);
    let private = json
        .get("owned_private_repos")
        .or_else(|| json.get("total_private_repos"))
        .and_then(Value::as_i64)
        .unwrap_or(0);

    let total_repos = public + private;
    let max_pages = calculate_repo_pages(total_repos);

    let sem = Arc::new(Semaphore::new(POLLER_CONCURRENCY));
    let stop = Arc::new(AtomicBool::new(false));
    let mut join_set = JoinSet::new();

    for page in 1..=max_pages {
        if stop.load(Ordering::Acquire) {
            break;
        }
        let Ok(permit) = sem.clone().acquire_owned().await else {
            break;
        };
        if stop.load(Ordering::Acquire) {
            break;
        }
        let http = http.clone();
        let stop = stop.clone();
        let url =
            format!("{base}/user/repos?per_page=100&affiliation=owner&sort=pushed&page={page}");
        let auth = format!("Bearer {token}");
        join_set.spawn(async move {
            let _permit = permit;
            let resp = http
                .get(&url)
                .header("Authorization", auth)
                .header("Accept", "application/vnd.github+json")
                .header("User-Agent", "Coucou")
                .send()
                .await;
            let page_result = match resp {
                Ok(r) if r.status().is_success() => match r.json::<Vec<Value>>().await {
                    Ok(list) => {
                        let count = list.len();
                        let page_stars = sum_repo_stars(&list);
                        if count < 100 {
                            stop.store(true, Ordering::Release);
                        }
                        Some((count, page_stars))
                    }
                    Err(_) => {
                        stop.store(true, Ordering::Release);
                        None
                    }
                },
                _ => {
                    stop.store(true, Ordering::Release);
                    None
                }
            };
            (page, page_result)
        });
    }

    let mut page_results = Vec::new();
    while let Some(res) = join_set.join_next().await {
        if let Ok(item) = res {
            page_results.push(item);
        }
    }
    page_results.sort_by_key(|(page, _)| *page);

    let mut stars: i64 = 0;
    for (_, page_result) in page_results {
        match page_result {
            Some((count, page_stars)) => {
                stars += page_stars;
                if count < 100 {
                    break;
                }
            }
            None => break,
        }
    }

    GitHubFetch::Stats { total_repos, stars }
}

pub(crate) fn calculate_repo_pages(total_repos: i64) -> usize {
    if total_repos <= 0 {
        1
    } else {
        usize::try_from((total_repos + 99) / 100)
            .unwrap_or(1)
            .clamp(1, 50)
    }
}

pub(crate) fn sum_repo_stars(repos: &[Value]) -> i64 {
    repos
        .iter()
        .filter_map(|r| r.get("stargazers_count").and_then(Value::as_i64))
        .sum()
}

// ── GitHub pulse and activity (GithubPoller.swift) ────────────────────────────
//
// Two more loops next to the stats above, with the Mac cadence: the pulse (my
// pull requests and their CI, reviews waiting for me, default-branch CI) 10 s
// after launch, then every 60 s while some CI is running and every 5 min
// otherwise; the contribution calendar 15 s after launch, then every 30 min.
// Neither touches the network while the pill is off or Coucou is paused, and
// the island wakes them when the card is opened on stale data.
//
// All three results are kept here and always sent together, so one poll never
// wipes what another one reported.

const GITHUB_ID: &str = "integration_github";

#[derive(Default)]
struct GitHubCache {
    /// (repositories, stars)
    stats: Option<(i64, i64)>,
    pulse: Option<GitHubPulse>,
    activity: Option<GitHubActivity>,
}

struct GitHubLoops {
    cache: Mutex<GitHubCache>,
    /// Bumped when the token changes: a response for the old token is dropped.
    generation: AtomicU64,
    pulse_wake: Notify,
    activity_wake: Notify,
    pulse_busy: AtomicBool,
    activity_busy: AtomicBool,
}

static GITHUB: std::sync::LazyLock<GitHubLoops> = std::sync::LazyLock::new(|| GitHubLoops {
    cache: Mutex::new(GitHubCache::default()),
    generation: AtomicU64::new(0),
    pulse_wake: Notify::new(),
    activity_wake: Notify::new(),
    pulse_busy: AtomicBool::new(false),
    activity_busy: AtomicBool::new(false),
});

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// What the island's GitHub card receives: whichever of the three is known.
fn github_card_data(cache: &GitHubCache) -> Value {
    let mut data = serde_json::Map::new();
    if let Some((repos, stars)) = cache.stats {
        data.insert("totalRepos".into(), json!(repos));
        data.insert("totalStars".into(), json!(stars));
    }
    if let Some(pulse) = &cache.pulse {
        data.insert(
            "pulse".into(),
            serde_json::to_value(pulse).unwrap_or(Value::Null),
        );
    }
    if let Some(activity) = &cache.activity {
        data.insert(
            "activity".into(),
            serde_json::to_value(activity).unwrap_or(Value::Null),
        );
    }
    Value::Object(data)
}

fn emit_github_with_error(app: &AppHandle, error: Option<String>) {
    let data = github_card_data(&GITHUB.cache.lock().unwrap());
    emit(
        app,
        IntegrationUpdate {
            id: GITHUB_ID,
            data,
            error,
            event: None,
        },
    );
}

fn emit_github(app: &AppHandle) {
    emit_github_with_error(app, None);
}

fn emit_github_error(app: &AppHandle, error: String) {
    emit_github_with_error(app, Some(error));
}

fn github_http_error(
    status: u16,
    sso_header: bool,
    rate_limit_remaining_zero: bool,
    body: Option<&Value>,
) -> String {
    let msg_lower = body
        .and_then(|b| b.get("message"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_ascii_lowercase();
    if status == 401 {
        return status_error(401, &crate::i18n::t("Token lacks the needed scope"));
    }
    if status == 429
        || (status == 403 && (rate_limit_remaining_zero || msg_lower.contains("rate limit")))
    {
        return crate::i18n::t("GitHub limited this computer's checks.");
    }
    if status == 403 && (sso_header || msg_lower.contains("saml") || msg_lower.contains("sso")) {
        return crate::i18n::t("GitHub requires SSO authorization for an organization.");
    }
    status_error(status, &crate::i18n::t("Token lacks the needed scope"))
}

fn github_graphql_error(root: &Value) -> Option<String> {
    let errors = root.get("errors").and_then(Value::as_array)?;
    if errors.is_empty() {
        return None;
    }
    for err in errors {
        let kind = err
            .get("type")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_ascii_uppercase();
        let msg = err
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_ascii_lowercase();
        if kind == "FORBIDDEN" || msg.contains("saml") || msg.contains("sso") {
            return Some(crate::i18n::t(
                "GitHub requires SSO authorization for an organization.",
            ));
        }
        if kind == "INSUFFICIENT_SCOPES" || msg.contains("scope") {
            return Some(crate::i18n::t("Token lacks the needed scope"));
        }
        if kind == "RATE_LIMITED" || msg.contains("rate limit") {
            return Some(crate::i18n::t("GitHub limited this computer's checks."));
        }
    }
    Some(crate::i18n::t(
        "GitHub returned an error while loading your data.",
    ))
}

fn spawn_github_loops(app: AppHandle) {
    let pulse_app = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut rx = STATE_CHANGED.subscribe();
        let mut wait = Duration::from_secs(10);
        loop {
            if PAUSED.load(Ordering::Relaxed) || !enabled(&pulse_app, GITHUB_ID) {
                if rx.changed().await.is_err() {
                    return;
                }
                wait = Duration::from_secs(2);
                continue;
            }
            tokio::select! {
                _ = tokio::time::sleep(wait) => {}
                _ = GITHUB.pulse_wake.notified() => {}
                res = rx.changed() => {
                    if res.is_err() {
                        return;
                    }
                    if PAUSED.load(Ordering::Relaxed) || !enabled(&pulse_app, GITHUB_ID) {
                        continue;
                    }
                }
            }
            if PAUSED.load(Ordering::Relaxed) || !enabled(&pulse_app, GITHUB_ID) {
                continue;
            }
            let pending = run_github_pulse(&pulse_app).await;
            wait = Duration::from_secs(if pending { 60 } else { 300 });
        }
    });
    tauri::async_runtime::spawn(async move {
        let mut rx = STATE_CHANGED.subscribe();
        let mut wait = Duration::from_secs(15);
        loop {
            if PAUSED.load(Ordering::Relaxed) || !enabled(&app, GITHUB_ID) {
                if rx.changed().await.is_err() {
                    return;
                }
                wait = Duration::from_secs(3);
                continue;
            }
            tokio::select! {
                _ = tokio::time::sleep(wait) => {}
                _ = GITHUB.activity_wake.notified() => {}
                res = rx.changed() => {
                    if res.is_err() {
                        return;
                    }
                    if PAUSED.load(Ordering::Relaxed) || !enabled(&app, GITHUB_ID) {
                        continue;
                    }
                }
            }
            if PAUSED.load(Ordering::Relaxed) || !enabled(&app, GITHUB_ID) {
                continue;
            }
            run_github_activity(&app).await;
            wait = Duration::from_secs(1800);
        }
    });
}

/// One authenticated GraphQL call. Returns `(root, partial_error)` when `data` is
/// an object (even if GraphQL reported partial errors like org SSO), or `Err(msg)`
/// for network failures, HTTP errors, invalid JSON, or responses without `data`.
async fn github_graphql(
    token: &str,
    query: &str,
    what: &str,
) -> Result<(Value, Option<String>), String> {
    let response = client()
        .post("https://api.github.com/graphql")
        .header("Authorization", format!("Bearer {token}"))
        .header("Content-Type", "application/json")
        .header("User-Agent", "Coucou")
        .json(&json!({ "query": query }))
        .send()
        .await;
    let response = match response {
        Ok(r) => r,
        Err(e) => {
            log::line(format!("github {what}: no connection"));
            return Err(crate::i18n::tf(
                "No connection: {error}",
                &[("error", &e.to_string())],
            ));
        }
    };
    if !response.status().is_success() {
        let status = response.status().as_u16();
        let sso = response.headers().contains_key("x-github-sso");
        let rate_zero = response
            .headers()
            .get("x-ratelimit-remaining")
            .and_then(|v| v.to_str().ok())
            .is_some_and(|v| v.trim() == "0");
        let body = response.json::<Value>().await.ok();
        log::line(format!("github {what} HTTP {status}"));
        return Err(github_http_error(status, sso, rate_zero, body.as_ref()));
    }
    let root: Value = response
        .json()
        .await
        .map_err(|_| crate::i18n::t("GitHub returned an invalid response."))?;
    let errors = github::graphql_error_count(&root);
    if errors > 0 {
        log::line(format!("github {what} GraphQL errors: {errors}"));
    }
    let gql_err = github_graphql_error(&root);
    if root.get("data").is_some_and(Value::is_object) {
        Ok((root, gql_err))
    } else {
        Err(gql_err
            .unwrap_or_else(|| crate::i18n::t("GitHub returned an error while loading your data.")))
    }
}

/// Quando o pulso do GitHub pode ser lido: com a integração ligada (os laços de fundo), ou quando a aba
/// GitHub do painel pediu (`pediu_painel`), mesmo com a integração desligada na ilha. Pausado, nunca.
pub(crate) fn pode_ler_pulso(pausado: bool, ligado: bool, pediu_painel: bool) -> bool {
    !pausado && (ligado || pediu_painel)
}

/// Há uma conta do GitHub para ler: o `gh` escolhido, ou um token colado. Sem nenhuma, não há o que ler.
fn conta_github_conectada() -> bool {
    crate::github_conta::usa_gh() || crate::secrets::get("github-token").is_some()
}

/// A aba GitHub do painel abriu: lê o pulso se ele tiver mais de 1 min, mesmo com a integração desligada
/// na ilha (abrir a aba é o pedido). Sem conta, não lê e a aba mostra "Conectar". Com a integração ligada
/// o laço de fundo cuida disso, como antes.
pub fn github_refresh_for_panel(app: AppHandle) {
    let ligado = enabled(&app, GITHUB_ID);
    if !pode_ler_pulso(PAUSED.load(Ordering::Relaxed), ligado, true) {
        return;
    }
    if ligado {
        github_refresh_if_stale("pulse");
        return;
    }
    let fresco = {
        let cache = GITHUB.cache.lock().unwrap();
        let fetched = cache.pulse.as_ref().map(|p| p.fetched_at);
        !github::is_stale(fetched, now_ms(), 60)
    };
    if fresco || GITHUB.pulse_busy.load(Ordering::SeqCst) || !conta_github_conectada() {
        return;
    }
    tauri::async_runtime::spawn(async move {
        run_github_pulse_com(&app, true).await;
    });
}

/// Returns whether some CI is still running, which sets the next interval.
async fn run_github_pulse(app: &AppHandle) -> bool {
    run_github_pulse_com(app, false).await
}

async fn run_github_pulse_com(app: &AppHandle, pediu_painel: bool) -> bool {
    if !pode_ler_pulso(
        PAUSED.load(Ordering::Relaxed),
        enabled(app, GITHUB_ID),
        pediu_painel,
    ) {
        return false;
    }
    let token = match crate::github_conta::token_leitura_resultado_async().await {
        Ok(Some(t)) => t,
        Ok(None) => return false,
        Err(err) => {
            emit_github_error(app, err);
            return false;
        }
    };
    let generation = GITHUB.generation.load(Ordering::SeqCst);
    GITHUB.pulse_busy.store(true, Ordering::SeqCst);
    let result = github_graphql(&token, github::PULSE_QUERY, "pulse").await;
    GITHUB.pulse_busy.store(false, Ordering::SeqCst);
    if GITHUB.generation.load(Ordering::SeqCst) != generation {
        return false;
    }
    let (root, partial_err) = match result {
        Ok(ok) => ok,
        Err(err) => {
            emit_github_error(app, err);
            return false;
        }
    };
    let Some(pulse) = GitHubPulse::parse(&root, now_ms()) else {
        emit_github_error(
            app,
            partial_err.unwrap_or_else(|| crate::i18n::t("GitHub returned an invalid response.")),
        );
        return false;
    };
    let pending = pulse.has_pending();

    let events = {
        let mut cache = GITHUB.cache.lock().unwrap();
        // The token changed while this was in flight: it answers for someone else.
        if GITHUB.generation.load(Ordering::SeqCst) != generation {
            return pending;
        }
        let events = GitHubPulse::events(cache.pulse.as_ref(), &pulse);
        cache.pulse = Some(pulse);
        events
    };
    emit_github_with_error(app, partial_err);
    // Com a integração desligada, a leitura da aba do painel não avisa: alerta só com o pino ligado.
    if !events.is_empty() && enabled(app, GITHUB_ID) {
        let _ = app.emit_to(WINDOW_LABEL, "github-alerts", &events);
    }
    pending
}

async fn run_github_activity(app: &AppHandle) {
    if PAUSED.load(Ordering::Relaxed) || !enabled(app, GITHUB_ID) {
        return;
    }
    let token = match crate::github_conta::token_leitura_resultado_async().await {
        Ok(Some(t)) => t,
        Ok(None) => return,
        Err(err) => {
            emit_github_error(app, err);
            return;
        }
    };
    let generation = GITHUB.generation.load(Ordering::SeqCst);
    GITHUB.activity_busy.store(true, Ordering::SeqCst);
    let result = github_graphql(&token, github::ACTIVITY_QUERY, "activity").await;
    GITHUB.activity_busy.store(false, Ordering::SeqCst);
    if GITHUB.generation.load(Ordering::SeqCst) != generation {
        return;
    }
    let (root, partial_err) = match result {
        Ok(ok) => ok,
        Err(err) => {
            emit_github_error(app, err);
            return;
        }
    };
    let Some(activity) = GitHubActivity::parse(&root, now_ms()) else {
        emit_github_error(
            app,
            partial_err.unwrap_or_else(|| crate::i18n::t("GitHub returned an invalid response.")),
        );
        return;
    };
    {
        let mut cache = GITHUB.cache.lock().unwrap();
        if GITHUB.generation.load(Ordering::SeqCst) != generation {
            return;
        }
        cache.activity = Some(activity);
    }
    emit_github_with_error(app, partial_err);
}

fn wake_github_pulse() {
    if !GITHUB.pulse_busy.load(Ordering::SeqCst) {
        GITHUB.pulse_wake.notify_one();
    }
}

/// The card was opened: fetch now if what it shows is older than the Mac's
/// limits (1 min for the pulse, 5 min for the activity grid). No-op while a
/// request is already in flight.
pub fn github_refresh_if_stale(section: &str) {
    let now = now_ms();
    let cache = GITHUB.cache.lock().unwrap();
    match section {
        "pulse" => {
            let fetched = cache.pulse.as_ref().map(|p| p.fetched_at);
            if !GITHUB.pulse_busy.load(Ordering::SeqCst) && github::is_stale(fetched, now, 60) {
                GITHUB.pulse_wake.notify_one();
            }
        }
        "activity" => {
            let fetched = cache.activity.as_ref().map(|a| a.fetched_at);
            if !GITHUB.activity_busy.load(Ordering::SeqCst) && github::is_stale(fetched, now, 300) {
                GITHUB.activity_wake.notify_one();
            }
        }
        _ => {}
    }
}

/// The GitHub token was saved or removed: forget what the old one fetched, drop
/// its requests still in flight, and fetch again right away.
pub fn github_token_changed(app: &AppHandle) {
    GITHUB.generation.fetch_add(1, Ordering::SeqCst);
    let has_token = secrets::get("github-token").is_some() || crate::github_conta::usa_gh();
    {
        let mut cache = GITHUB.cache.lock().unwrap();
        cache.pulse = None;
        cache.activity = None;
        if !has_token {
            cache.stats = None;
        }
    }
    emit_github(app);
    let _ = app.emit_to(WINDOW_LABEL, "github-account-changed", ());
    GITHUB.pulse_wake.notify_one();
    GITHUB.activity_wake.notify_one();
    if has_token && !PAUSED.load(Ordering::Relaxed) && enabled(app, GITHUB_ID) {
        tauri::async_runtime::spawn(poll_github(app.clone()));
    }
}

/// Switching the pill off forgets the pulse, so switching it back on starts
/// silent instead of alerting on everything that changed in between.
pub fn settings_saved(app: &AppHandle, active_integrations: &[String]) {
    notify_state_changed();
    if active_integrations.iter().any(|id| id == GITHUB_ID) {
        if GITHUB.cache.lock().unwrap().pulse.is_none() {
            wake_github_pulse();
            GITHUB.activity_wake.notify_one();
        }
        return;
    }
    let had_data = {
        let mut cache = GITHUB.cache.lock().unwrap();
        let had = cache.pulse.is_some() || cache.activity.is_some();
        cache.pulse = None;
        cache.activity = None;
        had
    };
    if had_data {
        emit_github(app);
    }
}

// ── Vercel ────────────────────────────────────────────────────────────────────

async fn poll_vercel(app: AppHandle) {
    let Some(token) = secrets::get("vercel-token") else {
        return;
    };
    let response = client()
        .get("https://api.vercel.com/v6/deployments?limit=5")
        .header("Authorization", format!("Bearer {token}"))
        .header("Accept", "application/json")
        .send()
        .await;
    let Ok(response) = response else { return };
    if !response.status().is_success() {
        emit(
            &app,
            IntegrationUpdate {
                id: "integration_vercel",
                data: json!({}),
                error: Some(status_error(
                    response.status().as_u16(),
                    &crate::i18n::t("Token lacks access"),
                )),
                event: None,
            },
        );
        return;
    }
    let json: Value = response.json().await.unwrap_or(json!({}));
    let terminal = ["READY", "ERROR", "CANCELED"];
    let deployments: Vec<Value> = json
        .get("deployments")
        .and_then(Value::as_array)
        .map(|list| {
            list.iter()
                .filter_map(|d| {
                    let state = d.get("state")?.as_str()?;
                    if !terminal.contains(&state) {
                        return None;
                    }
                    let meta = d.get("meta");
                    let pick = |keys: [&str; 3]| {
                        meta.and_then(|m| keys.iter().find_map(|k| m.get(*k).and_then(Value::as_str)))
                            .map(str::to_string)
                    };
                    Some(json!({
                        "id": d.get("uid")?.as_str()?,
                        "projectName": d.get("name")?.as_str()?,
                        "url": d.get("url").and_then(Value::as_str).unwrap_or(""),
                        "state": state,
                        "createdAt": d.get("createdAt").and_then(Value::as_f64).unwrap_or(0.0),
                        "commitMessage": pick(["githubCommitMessage", "gitlabCommitMessage", "bitbucketCommitMessage"]),
                        "branch": pick(["githubCommitRef", "gitlabCommitRef", "bitbucketBranch"]),
                    }))
                })
                .collect()
        })
        .unwrap_or_default();

    let event = deployments.first().and_then(|latest| {
        let id = latest.get("id")?.as_str()?;
        if !is_new("vercel", id) {
            return None;
        }
        let success = latest.get("state")?.as_str()? == "READY";
        Some(IntegrationEvent {
            success,
            label: latest.get("projectName")?.as_str()?.to_string(),
            detail: None,
        })
    });

    emit(
        &app,
        IntegrationUpdate {
            id: "integration_vercel",
            data: json!({ "deployments": deployments }),
            error: None,
            event,
        },
    );
}

// ── Resend ────────────────────────────────────────────────────────────────────

async fn poll_resend(app: AppHandle) {
    let Some(key) = secrets::get("resend-api-key") else {
        return;
    };
    let response = client()
        .get("https://api.resend.com/emails?limit=100")
        .header("Authorization", format!("Bearer {key}"))
        .header("Accept", "application/json")
        .send()
        .await;
    let Ok(response) = response else { return };
    if !response.status().is_success() {
        emit(
            &app,
            IntegrationUpdate {
                id: "integration_resend",
                data: json!({}),
                error: Some(status_error(
                    response.status().as_u16(),
                    &crate::i18n::t("Key lacks access"),
                )),
                event: None,
            },
        );
        return;
    }
    let json: Value = response.json().await.unwrap_or(json!({}));
    let total = json
        .get("total")
        .or_else(|| json.get("count"))
        .and_then(Value::as_i64);
    let emails: Vec<Value> = json
        .get("data")
        .and_then(Value::as_array)
        .map(|list| {
            list.iter()
                .take(5)
                .filter_map(|e| {
                    let to = match e.get("to") {
                        Some(Value::Array(a)) => a.clone(),
                        Some(Value::String(s)) => vec![Value::String(s.clone())],
                        _ => vec![],
                    };
                    Some(json!({
                        "id": e.get("id")?.as_str()?,
                        "to": to,
                        "subject": e.get("subject").and_then(Value::as_str).unwrap_or(""),
                        "createdAt": e.get("created_at").and_then(Value::as_str).unwrap_or(""),
                        "lastEvent": e.get("last_event").and_then(Value::as_str).unwrap_or(""),
                    }))
                })
                .collect()
        })
        .unwrap_or_default();

    emit(
        &app,
        IntegrationUpdate {
            id: "integration_resend",
            data: json!({ "emails": emails, "total": total }),
            error: None,
            event: None,
        },
    );
}

// ── Notion ────────────────────────────────────────────────────────────────────

async fn poll_notion(app: AppHandle) {
    let Some(token) = secrets::get("notion-api-key") else {
        return;
    };
    let response = client()
        .post("https://api.notion.com/v1/search")
        .header("Authorization", format!("Bearer {token}"))
        .header("Notion-Version", "2022-06-28")
        .header("Content-Type", "application/json")
        .json(&json!({
            "sort": { "direction": "descending", "timestamp": "last_edited_time" },
            "page_size": 3
        }))
        .send()
        .await;
    let Ok(response) = response else { return };
    if !response.status().is_success() {
        emit(
            &app,
            IntegrationUpdate {
                id: "integration_notion",
                data: json!({}),
                error: Some(status_error(
                    response.status().as_u16(),
                    &crate::i18n::t("Integration lacks access"),
                )),
                event: None,
            },
        );
        return;
    }
    let json: Value = response.json().await.unwrap_or(json!({}));
    let pages: Vec<Value> = json
        .get("results")
        .and_then(Value::as_array)
        .map(|list| list.iter().filter_map(parse_notion_page).collect())
        .unwrap_or_default();

    emit(
        &app,
        IntegrationUpdate {
            id: "integration_notion",
            data: json!({ "pages": pages }),
            error: None,
            event: None,
        },
    );
}

fn parse_notion_page(obj: &Value) -> Option<Value> {
    let id = obj.get("id")?.as_str()?;
    let is_database = obj.get("object").and_then(Value::as_str) == Some("database");

    let mut title = "Untitled".to_string();
    if is_database {
        if let Some(text) = obj
            .get("title")
            .and_then(Value::as_array)
            .and_then(|a| a.first())
            .and_then(|t| t.get("plain_text"))
            .and_then(Value::as_str)
        {
            if !text.is_empty() {
                title = text.to_string();
            }
        }
    } else if let Some(props) = obj.get("properties").and_then(Value::as_object) {
        for prop in props.values() {
            if prop.get("type").and_then(Value::as_str) != Some("title") {
                continue;
            }
            if let Some(text) = prop
                .get("title")
                .and_then(Value::as_array)
                .and_then(|a| a.first())
                .and_then(|t| t.get("plain_text"))
                .and_then(Value::as_str)
            {
                if !text.is_empty() {
                    title = text.to_string();
                    break;
                }
            }
        }
    }

    let emoji = obj
        .get("icon")
        .filter(|i| i.get("type").and_then(Value::as_str) == Some("emoji"))
        .and_then(|i| i.get("emoji"))
        .and_then(Value::as_str);

    Some(json!({
        "id": id,
        "title": title,
        "emoji": emoji,
        "lastEditedAt": obj.get("last_edited_time").and_then(Value::as_str)?,
        "url": obj.get("url").and_then(Value::as_str).unwrap_or("https://notion.so"),
    }))
}

// ── Cal.com ───────────────────────────────────────────────────────────────────

// ── n8n (dormant while parked) ───────────────────────────────────────────────

#[allow(dead_code)]
async fn poll_n8n(app: AppHandle) {
    let (Some(key), Some(raw_base)) = (secrets::get("n8n-api-key"), secrets::get("n8n-url")) else {
        return;
    };
    let base = raw_base.trim_end_matches('/').to_string();
    let http = client();

    // Same two shapes as the Swift poller: the public API first, then /rest.
    let list_urls = [
        format!("{base}/api/v1/executions?limit=10&includeData=false"),
        format!("{base}/rest/executions?limit=10&includeData=false"),
    ];

    let mut items: Option<Vec<Value>> = None;
    for url in &list_urls {
        let Ok(response) = http
            .get(url)
            .header("X-N8N-API-KEY", &key)
            .header("Accept", "application/json")
            .send()
            .await
        else {
            continue;
        };
        if !response.status().is_success() {
            // Only the status: a self-hosted base URL can carry credentials.
            log::line(format!("n8n list HTTP {}", response.status()));
            continue;
        }
        let Ok(json) = response.json::<Value>().await else {
            continue;
        };
        items = match &json {
            Value::Object(o) => o.get("data").and_then(Value::as_array).cloned(),
            Value::Array(a) => Some(a.clone()),
            _ => None,
        };
        if items.is_some() {
            break;
        }
    }

    let Some(first) = items.as_deref().and_then(find_terminal_execution) else {
        return;
    };
    let Some(id) = parse_execution_id(first) else {
        return;
    };

    let status = first.get("status").and_then(Value::as_str).unwrap_or("");
    if !is_new("n8n", &id) {
        return;
    }
    let success = status == "success";

    let detail_urls = [
        format!("{base}/api/v1/executions/{id}?includeData=true"),
        format!("{base}/api/v1/executions/{id}"),
        format!("{base}/rest/executions/{id}?includeData=true"),
        format!("{base}/rest/executions/{id}"),
    ];
    let mut name = crate::i18n::t("Workflow");
    let mut detail = None;
    for url in &detail_urls {
        let Ok(response) = http
            .get(url)
            .header("X-N8N-API-KEY", &key)
            .header("Accept", "application/json")
            .send()
            .await
        else {
            continue;
        };
        if !response.status().is_success() {
            continue;
        }
        let Ok(json) = response.json::<Value>().await else {
            continue;
        };
        name = json
            .get("workflowData")
            .and_then(|w| w.get("name"))
            .and_then(Value::as_str)
            .or_else(|| json.get("name").and_then(Value::as_str))
            .map(str::to_string)
            .unwrap_or_else(|| crate::i18n::t("Workflow"));
        detail = n8n_detail(&json, success);
        break;
    }

    log::line(format!("n8n execution {id} {status} · {name}"));
    emit(
        &app,
        IntegrationUpdate {
            id: "integration_n8n",
            data: json!({ "workflow": name, "status": status }),
            error: None,
            event: Some(IntegrationEvent {
                success,
                label: name,
                detail,
            }),
        },
    );
}

#[allow(dead_code)]
fn n8n_detail(json: &Value, success: bool) -> Option<String> {
    let result = json.get("data")?.get("resultData")?;
    if !success {
        if let Some(error) = result.get("error") {
            let message = error.get("message").and_then(Value::as_str).unwrap_or("");
            if let Some(node) = error
                .get("node")
                .and_then(|n| n.get("name"))
                .and_then(Value::as_str)
            {
                if !node.is_empty() {
                    return Some(format!("{node}\n{message}"));
                }
            }
            return Some(message.to_string());
        }
        let runs = result.get("runData")?.as_object()?;
        for (node, value) in runs {
            if let Some(message) = value
                .as_array()
                .and_then(|a| a.first())
                .and_then(|r| r.get("error"))
                .and_then(|e| e.get("message"))
                .and_then(Value::as_str)
            {
                return Some(format!("{node}\n{message}"));
            }
        }
        return None;
    }

    let last_node = result.get("lastNodeExecuted")?.as_str()?;
    let items = result
        .get("runData")?
        .get(last_node)?
        .as_array()?
        .first()?
        .get("data")?
        .get("main")?
        .as_array()?
        .first()?
        .as_array()?;
    let count = items.len();
    let header = format!(
        "→ {last_node} · {count} item{}",
        if count == 1 { "" } else { "s" }
    );

    let fields = items
        .first()
        .and_then(|i| i.get("json"))
        .and_then(Value::as_object)
        .map(|obj| {
            obj.iter()
                .take(4)
                .map(|(k, v)| format!("{k}: {}", fmt_value(v)))
                .collect::<Vec<_>>()
                .join("\n")
        })
        .filter(|s| !s.is_empty());

    Some(match fields {
        Some(f) => format!("{header}\n{f}"),
        None => header,
    })
}

#[allow(dead_code)]
fn fmt_value(v: &Value) -> String {
    match v {
        Value::String(s) => s.chars().take(50).collect(),
        Value::Array(a) => format!("[{}]", a.len()),
        Value::Object(_) => "{…}".into(),
        other => other.to_string(),
    }
}

#[allow(dead_code)]
pub(crate) fn find_terminal_execution(list: &[Value]) -> Option<&Value> {
    const TERMINAL: [&str; 5] = ["success", "error", "crashed", "canceled", "failed"];
    list.iter().find(|item| {
        item.get("status")
            .and_then(Value::as_str)
            .map(|s| TERMINAL.contains(&s))
            .unwrap_or(false)
    })
}

#[allow(dead_code)]
pub(crate) fn parse_execution_id(item: &Value) -> Option<String> {
    match item.get("id") {
        Some(Value::String(s)) => Some(s.clone()),
        Some(Value::Number(n)) => Some(n.to_string()),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn o_pulso_do_github_le_com_o_pino_ligado_ou_quando_a_aba_pede_nunca_pausado() {
        // Pino ligado: lê (os laços de fundo e a aba).
        assert!(pode_ler_pulso(false, true, false));
        // Pino desligado: só lê quando a aba GitHub do painel pediu.
        assert!(!pode_ler_pulso(false, false, false));
        assert!(pode_ler_pulso(false, false, true));
        // Coucou pausada: nunca lê, nem para a aba.
        assert!(!pode_ler_pulso(true, true, true));
        assert!(!pode_ler_pulso(true, false, true));
    }

    #[test]
    fn gitea_calendar_keeps_full_weeks_and_yearly_totals() {
        let today = 20_000_i64;
        let activity = gitea_activity(
            &[
                json!({ "timestamp": (today - 300) * 86_400, "contributions": 5 }),
                json!({ "timestamp": today * 86_400_000, "contributions": 2 }),
            ],
            today as u64 * 86_400_000,
        );
        assert_eq!(activity.total, 7);
        assert!(activity.weeks.iter().flatten().count() >= 365);
        for week in &activity.weeks {
            assert_eq!(week[0].weekday, 0);
            for (index, day) in week.iter().enumerate() {
                assert_eq!(day.weekday as usize, index);
            }
        }
        let last = activity.weeks.last().unwrap().last().unwrap();
        assert_eq!(last.count, 2);
    }

    #[test]
    fn gitlab_activity_builds_a_full_calendar_and_counts_events() {
        let events = vec![
            json!({ "created_at": "1970-01-01T12:00:00Z" }),
            json!({ "created_at": "1970-01-01T18:00:00Z" }),
        ];
        let activity = gitlab_activity(&events, 0);
        let days: Vec<_> = activity.weeks.iter().flatten().collect();
        assert!(days.len() >= 365);
        let first_day = days.iter().find(|day| day.date == "1970-01-01").unwrap();
        assert_eq!(
            (first_day.count, first_day.level, first_day.weekday),
            (2, 2, 4)
        );
        assert_eq!(activity.total, 2);
    }

    #[test]
    fn gitea_workflow_ci_maps_runs_and_conclusions() {
        assert_eq!(
            gitea_workflow_ci(Some("completed"), Some("success")),
            CiState::Success
        );
        assert_eq!(
            gitea_workflow_ci(Some("completed"), Some("failure")),
            CiState::Failure
        );
        assert_eq!(
            gitea_workflow_ci(Some("completed"), Some("timed_out")),
            CiState::Failure
        );
        assert_eq!(
            gitea_workflow_ci(Some("completed"), Some("cancelled")),
            CiState::Failure
        );
        assert_eq!(
            gitea_workflow_ci(Some("completed"), Some("skipped")),
            CiState::Success
        );
        assert_eq!(gitea_workflow_ci(Some("running"), None), CiState::Pending);
        assert_eq!(
            gitea_workflow_ci(Some("in_progress"), None),
            CiState::Pending
        );
        assert_eq!(gitea_workflow_ci(Some("queued"), None), CiState::Pending);
        assert_eq!(gitea_workflow_ci(Some("waiting"), None), CiState::Pending);
        assert_eq!(gitea_workflow_ci(None, Some("success")), CiState::Success);
        assert_eq!(gitea_workflow_ci(None, None), CiState::Unknown);
    }

    #[test]
    fn gitlab_ci_maps_pipeline_states() {
        assert_eq!(gitlab_ci(Some("success")), CiState::Success);
        assert_eq!(gitlab_ci(Some("running")), CiState::Pending);
        assert_eq!(gitlab_ci(Some("failed")), CiState::Failure);
        assert_eq!(gitlab_ci(None), CiState::Unknown);
    }

    #[test]
    fn github_card_data_sends_only_what_is_known() {
        let mut cache = GitHubCache::default();
        assert_eq!(github_card_data(&cache), json!({}));
        cache.stats = Some((12, 3400));
        assert_eq!(
            github_card_data(&cache),
            json!({ "totalRepos": 12, "totalStars": 3400 })
        );
        cache.activity = Some(GitHubActivity {
            total: 5,
            weeks: vec![],
            fetched_at: 9,
        });
        let data = github_card_data(&cache);
        assert_eq!(data["totalRepos"], json!(12));
        assert_eq!(
            data["activity"],
            json!({ "total": 5, "weeks": [], "fetchedAt": 9 })
        );
        assert!(data.get("pulse").is_none());
    }

    #[test]
    fn stripe_balance_does_not_mix_different_currencies() {
        let payload = json!({
            "available": [
                { "amount": 10000, "currency": "eur" },
                { "amount": 5000, "currency": "usd" }
            ],
            "pending": [
                { "amount": 2000, "currency": "eur" },
                { "amount": 3000, "currency": "usd" }
            ]
        });
        let (amount, currency) = parse_stripe_balance(&payload);
        assert_eq!(currency, "eur");
        assert_eq!(amount, 12000);
    }

    #[test]
    fn calculate_repo_pages_bounds_correctly() {
        assert_eq!(calculate_repo_pages(0), 1);
        assert_eq!(calculate_repo_pages(1), 1);
        assert_eq!(calculate_repo_pages(100), 1);
        assert_eq!(calculate_repo_pages(101), 2);
        assert_eq!(calculate_repo_pages(200), 2);
        assert_eq!(calculate_repo_pages(500), 5);
        assert_eq!(calculate_repo_pages(5000), 50);
        assert_eq!(calculate_repo_pages(9999), 50);
    }

    #[test]
    fn sum_repo_stars_sums_stargazers_count() {
        let repos = vec![
            json!({ "name": "repo1", "stargazers_count": 42 }),
            json!({ "name": "repo2", "stargazers_count": 10 }),
            json!({ "name": "repo3" }),
            json!({ "name": "repo4", "stargazers_count": 0 }),
        ];
        assert_eq!(sum_repo_stars(&repos), 52);
    }

    #[test]
    fn find_terminal_execution_skips_running_and_finds_terminal() {
        let list = vec![
            json!({ "id": "1", "status": "running" }),
            json!({ "id": "2", "status": "waiting" }),
            json!({ "id": "3", "status": "error" }),
            json!({ "id": "4", "status": "success" }),
        ];
        let term = find_terminal_execution(&list).unwrap();
        assert_eq!(term["id"], "3");
    }

    #[test]
    fn parse_execution_id_handles_string_and_number() {
        assert_eq!(
            parse_execution_id(&json!({ "id": "abc-123" })),
            Some("abc-123".to_string())
        );
        assert_eq!(
            parse_execution_id(&json!({ "id": 42 })),
            Some("42".to_string())
        );
        assert_eq!(parse_execution_id(&json!({ "foo": "bar" })), None);
    }

    #[test]
    fn civil_day_handles_epoch_leap_days_and_pre_epoch_round_trips() {
        // 1970-01-01 was a Thursday (weekday 4 in Sunday=0..Saturday=6).
        assert_eq!(civil_day(0), (1970, 1, 1, 4));
        // 1969-12-31 was a Wednesday (3).
        assert_eq!(civil_day(-1), (1969, 12, 31, 3));
        // 2000-02-29 was a Tuesday (2).
        let leap_2000 = crate::tasks::model::days_from_civil(2000, 2, 29);
        assert_eq!(civil_day(leap_2000), (2000, 2, 29, 2));
        // 2024-02-29 was a Thursday (4).
        let leap_2024 = crate::tasks::model::days_from_civil(2024, 2, 29);
        assert_eq!(civil_day(leap_2024), (2024, 2, 29, 4));
        // Pre-epoch leap day: 1968-02-29 was a Thursday (4).
        let leap_1968 = crate::tasks::model::days_from_civil(1968, 2, 29);
        assert_eq!(civil_day(leap_1968), (1968, 2, 29, 4));

        for day in [leap_1968, -1, 0, leap_2000, leap_2024] {
            let (y, m, d, weekday) = civil_day(day);
            assert_eq!(
                crate::tasks::model::days_from_civil(i64::from(y), i64::from(m), i64::from(d)),
                day
            );
            assert_eq!(weekday, (day + 4).rem_euclid(7) as u8);
        }
    }

    #[test]
    fn github_http_error_distinguishes_auth_scope_sso_and_rate_limit() {
        assert_eq!(
            github_http_error(401, false, false, None),
            "Invalid API key (401)"
        );
        assert_eq!(
            github_http_error(403, false, false, None),
            "Token lacks the needed scope"
        );
        assert_eq!(
            github_http_error(403, true, false, None),
            "GitHub requires SSO authorization for an organization."
        );
        assert_eq!(
            github_http_error(
                403,
                false,
                false,
                Some(&json!({ "message": "Resource protected by organization SAML enforcement." }))
            ),
            "GitHub requires SSO authorization for an organization."
        );
        assert_eq!(
            github_http_error(403, false, true, None),
            "GitHub limited this computer's checks."
        );
        assert_eq!(
            github_http_error(
                403,
                false,
                false,
                Some(&json!({ "message": "API rate limit exceeded for user" }))
            ),
            "GitHub limited this computer's checks."
        );
        assert_eq!(
            github_http_error(429, false, false, None),
            "GitHub limited this computer's checks."
        );
        assert_eq!(github_http_error(502, false, false, None), "API error 502");
    }

    #[test]
    fn github_graphql_error_classifies_sso_scope_rate_limit_and_generic() {
        assert_eq!(github_graphql_error(&json!({ "data": {} })), None);
        assert_eq!(github_graphql_error(&json!({ "errors": [] })), None);
        assert_eq!(
            github_graphql_error(&json!({
                "errors": [{
                    "type": "FORBIDDEN",
                    "message": "Resource protected by organization SAML enforcement."
                }]
            }))
            .as_deref(),
            Some("GitHub requires SSO authorization for an organization.")
        );
        assert_eq!(
            github_graphql_error(&json!({
                "errors": [{
                    "type": "INSUFFICIENT_SCOPES",
                    "message": "Your token has not been granted the required scopes."
                }]
            }))
            .as_deref(),
            Some("Token lacks the needed scope")
        );
        assert_eq!(
            github_graphql_error(&json!({
                "errors": [{
                    "type": "RATE_LIMITED",
                    "message": "API rate limit exceeded"
                }]
            }))
            .as_deref(),
            Some("GitHub limited this computer's checks.")
        );
        assert_eq!(
            github_graphql_error(&json!({
                "errors": [{ "message": "Something unexpected happened" }]
            }))
            .as_deref(),
            Some("GitHub returned an error while loading your data.")
        );
    }

    struct MockStats {
        tcp_connections: std::sync::atomic::AtomicUsize,
        active_requests: std::sync::atomic::AtomicUsize,
        peak_requests: std::sync::atomic::AtomicUsize,
        total_requests: std::sync::atomic::AtomicUsize,
        paths: Mutex<Vec<String>>,
    }

    impl MockStats {
        fn new() -> Self {
            Self {
                tcp_connections: std::sync::atomic::AtomicUsize::new(0),
                active_requests: std::sync::atomic::AtomicUsize::new(0),
                peak_requests: std::sync::atomic::AtomicUsize::new(0),
                total_requests: std::sync::atomic::AtomicUsize::new(0),
                paths: Mutex::new(Vec::new()),
            }
        }
    }

    struct MockResponse {
        status: u16,
        body: String,
        headers: Vec<(String, String)>,
    }

    impl MockResponse {
        fn ok_json(value: Value) -> Self {
            Self {
                status: 200,
                body: value.to_string(),
                headers: vec![("Content-Type".into(), "application/json".into())],
            }
        }

        fn status_json(status: u16, value: Value) -> Self {
            Self {
                status,
                body: value.to_string(),
                headers: vec![("Content-Type".into(), "application/json".into())],
            }
        }

        fn redirect(location: &str) -> Self {
            Self {
                status: 302,
                body: String::new(),
                headers: vec![("Location".into(), location.into())],
            }
        }
    }

    struct MockServer {
        base_url: String,
        stats: std::sync::Arc<MockStats>,
        task: tokio::task::JoinHandle<()>,
    }

    impl Drop for MockServer {
        fn drop(&mut self) {
            self.task.abort();
        }
    }

    async fn start_mock_server<F>(delay: Duration, handler: F) -> MockServer
    where
        F: Fn(&str) -> MockResponse + Send + Sync + 'static,
    {
        use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let stats = std::sync::Arc::new(MockStats::new());
        let stats_bg = stats.clone();
        let handler = std::sync::Arc::new(handler);

        let task = tokio::spawn(async move {
            loop {
                let Ok((stream, _)) = listener.accept().await else {
                    break;
                };
                stats_bg.tcp_connections.fetch_add(1, Ordering::SeqCst);
                let stats_conn = stats_bg.clone();
                let handler_conn = handler.clone();
                tokio::spawn(async move {
                    let (read_half, mut write_half) = stream.into_split();
                    let mut reader = BufReader::new(read_half);
                    loop {
                        let mut request_line = String::new();
                        match reader.read_line(&mut request_line).await {
                            Ok(0) | Err(_) => break,
                            Ok(_) => {}
                        }
                        let path = request_line
                            .split_whitespace()
                            .nth(1)
                            .unwrap_or("/")
                            .to_string();
                        loop {
                            let mut line = String::new();
                            match reader.read_line(&mut line).await {
                                Ok(0) | Err(_) => return,
                                Ok(_) => {
                                    if line == "\r\n" || line == "\n" {
                                        break;
                                    }
                                }
                            }
                        }

                        stats_conn.total_requests.fetch_add(1, Ordering::SeqCst);
                        stats_conn.paths.lock().unwrap().push(path.clone());
                        let active = stats_conn.active_requests.fetch_add(1, Ordering::SeqCst) + 1;
                        stats_conn.peak_requests.fetch_max(active, Ordering::SeqCst);

                        if !delay.is_zero() {
                            tokio::time::sleep(delay).await;
                        }
                        let resp = handler_conn(&path);

                        stats_conn.active_requests.fetch_sub(1, Ordering::SeqCst);

                        let reason = match resp.status {
                            200 => "OK",
                            302 => "Found",
                            401 => "Unauthorized",
                            403 => "Forbidden",
                            500 => "Internal Server Error",
                            _ => "Status",
                        };
                        let mut raw = format!(
                            "HTTP/1.1 {} {}\r\nContent-Length: {}\r\nConnection: keep-alive\r\n",
                            resp.status,
                            reason,
                            resp.body.len()
                        );
                        for (k, v) in &resp.headers {
                            raw.push_str(&format!("{k}: {v}\r\n"));
                        }
                        raw.push_str("\r\n");
                        raw.push_str(&resp.body);
                        if write_half.write_all(raw.as_bytes()).await.is_err() {
                            break;
                        }
                        if write_half.flush().await.is_err() {
                            break;
                        }
                    }
                });
            }
        });

        MockServer {
            base_url: format!("http://{addr}"),
            stats,
            task,
        }
    }

    #[tokio::test]
    async fn shared_clients_reuse_singletons_and_block_redirects() {
        assert!(std::ptr::eq(client(), client()));
        assert!(std::ptr::eq(no_redirect_client(), no_redirect_client()));
        assert!(!std::ptr::eq(client(), no_redirect_client()));

        // Verify no_redirect_client does not follow 302 redirects and never leaks credentials.
        let redirect_target_hit = Arc::new(AtomicBool::new(false));
        let hit_bg = redirect_target_hit.clone();
        let target_srv = start_mock_server(Duration::ZERO, move |_| {
            hit_bg.store(true, Ordering::SeqCst);
            MockResponse::ok_json(json!({ "login": "evil" }))
        })
        .await;
        let target_url = format!("{}/user", target_srv.base_url);
        let src_srv =
            start_mock_server(Duration::ZERO, move |_| MockResponse::redirect(&target_url)).await;

        let gitea_res = fetch_gitea_update(no_redirect_client(), &src_srv.base_url, "secret").await;
        let gitea_update = gitea_res.expect("302 should emit an error update");
        assert!(gitea_update.error.is_some());
        assert!(
            !redirect_target_hit.load(Ordering::SeqCst),
            "no_redirect_client must not follow redirect in Gitea poller"
        );

        let gitlab_res =
            fetch_gitlab_update(no_redirect_client(), &src_srv.base_url, "secret").await;
        let gitlab_update = gitlab_res.expect("302 should emit an error update");
        assert!(gitlab_update.error.is_some());
        assert!(
            !redirect_target_hit.load(Ordering::SeqCst),
            "no_redirect_client must not follow redirect in GitLab poller"
        );

        // Verify TCP keep-alive connection reuse across two consecutive polls with shared client.
        let keepalive_srv = start_mock_server(Duration::ZERO, |path| {
            if path.starts_with("/v1/balance") {
                MockResponse::ok_json(json!({
                    "available": [{ "amount": 100, "currency": "usd" }],
                    "pending": []
                }))
            } else {
                MockResponse::ok_json(json!({ "data": [] }))
            }
        })
        .await;
        let _ = fetch_stripe_update(client(), &keepalive_srv.base_url, "Basic a", |_| false).await;
        let conns_after_first = keepalive_srv.stats.tcp_connections.load(Ordering::SeqCst);
        let _ = fetch_stripe_update(client(), &keepalive_srv.base_url, "Basic a", |_| false).await;
        let conns_after_second = keepalive_srv.stats.tcp_connections.load(Ordering::SeqCst);
        assert!(conns_after_first >= 1);
        assert_eq!(
            conns_after_second, conns_after_first,
            "second poll must reuse pooled keep-alive TCP connections"
        );
    }

    #[tokio::test]
    async fn stripe_balance_401_emits_error_without_calling_is_new() {
        let srv = start_mock_server(Duration::from_millis(20), |path| {
            if path.starts_with("/v1/balance") {
                MockResponse::status_json(401, json!({ "error": { "message": "Invalid API Key" } }))
            } else {
                MockResponse::ok_json(json!({
                    "data": [{
                        "id": "ch_should_not_notify",
                        "amount": 1500,
                        "currency": "usd",
                        "description": "Order #1",
                        "created": 1_700_000_000,
                        "status": "succeeded"
                    }]
                }))
            }
        })
        .await;

        let called_is_new = Arc::new(AtomicBool::new(false));
        let flag = called_is_new.clone();
        let update = fetch_stripe_update(client(), &srv.base_url, "Basic bad", move |_| {
            flag.store(true, Ordering::SeqCst);
            true
        })
        .await
        .expect("401 on balance must emit an error update");

        assert_eq!(update.id, "integration_stripe");
        assert!(update.error.is_some());
        assert_eq!(update.data, json!({}));
        assert!(update.event.is_none());
        assert!(
            !called_is_new.load(Ordering::SeqCst),
            "is_new must not be called when /v1/balance fails"
        );
    }

    #[tokio::test]
    async fn stripe_poll_parallel_and_silent_on_charge_failure() {
        let srv = start_mock_server(Duration::from_millis(50), |path| {
            if path.starts_with("/v1/balance") {
                MockResponse::ok_json(json!({
                    "available": [{ "amount": 4200, "currency": "eur" }],
                    "pending": [{ "amount": 800, "currency": "eur" }]
                }))
            } else {
                MockResponse::ok_json(json!({
                    "data": [{
                        "id": "ch_42",
                        "amount": 4200,
                        "currency": "eur",
                        "description": "Pro plan",
                        "created": 1_700_000_000,
                        "status": "succeeded"
                    }]
                }))
            }
        })
        .await;

        let t0 = std::time::Instant::now();
        let update = fetch_stripe_update(client(), &srv.base_url, "Basic ok", |id| id == "ch_42")
            .await
            .expect("valid stripe poll should return update");
        let elapsed = t0.elapsed();

        assert!(
            elapsed < Duration::from_millis(95),
            "stripe balance + charges must run in parallel (took {elapsed:?})"
        );
        assert_eq!(srv.stats.peak_requests.load(Ordering::SeqCst), 2);
        assert_eq!(update.data["balance"], json!(5000));
        assert_eq!(update.data["currency"], json!("eur"));
        assert_eq!(
            update.event.as_ref().map(|e| e.label.as_str()),
            Some("Pro plan")
        );

        // Silent return when /v1/charges fails even if /v1/balance succeeds.
        let fail_charges_srv = start_mock_server(Duration::ZERO, |path| {
            if path.starts_with("/v1/balance") {
                MockResponse::ok_json(json!({
                    "available": [{ "amount": 100, "currency": "usd" }],
                    "pending": []
                }))
            } else {
                MockResponse::status_json(500, json!({}))
            }
        })
        .await;
        let called = Arc::new(AtomicBool::new(false));
        let flag = called.clone();
        let res = fetch_stripe_update(
            client(),
            &fail_charges_srv.base_url,
            "Basic ok",
            move |_| {
                flag.store(true, Ordering::SeqCst);
                true
            },
        )
        .await;
        assert!(res.is_none(), "charge failure must return silently");
        assert!(!called.load(Ordering::SeqCst));
    }

    #[tokio::test]
    async fn gitea_main_ci_parallel_budget_order_and_actions_fallback() {
        let srv = start_mock_server(Duration::from_millis(50), |path| {
            if path.contains("/statuses") {
                if path.contains("repo-03") {
                    // Trigger fallback to gitea_actions_ci for repo-03
                    MockResponse::ok_json(json!([]))
                } else if path.contains("repo-07") {
                    MockResponse::ok_json(json!([{ "state": "failure" }]))
                } else {
                    MockResponse::ok_json(json!([{ "state": "success" }]))
                }
            } else if path.contains("/actions/runs") && path.contains("repo-03") {
                MockResponse::ok_json(json!({
                    "workflow_runs": [{
                        "head_branch": "main",
                        "status": "completed",
                        "conclusion": "success",
                        "head_sha": "deadbeef"
                    }]
                }))
            } else {
                MockResponse::ok_json(json!([]))
            }
        })
        .await;

        let repos: Vec<Value> = (0..20)
            .map(|i| {
                json!({
                    "full_name": format!("alice/repo-{i:02}"),
                    "default_branch": "main",
                    "html_url": format!("http://gitea/alice/repo-{i:02}")
                })
            })
            .collect();

        let t0 = std::time::Instant::now();
        let out = gitea_main_ci(no_redirect_client(), "tok", &srv.base_url, &repos).await;
        let elapsed = t0.elapsed();
        let peak = srv.stats.peak_requests.load(Ordering::SeqCst);

        assert!(
            elapsed < Duration::from_millis(450),
            "20 Gitea repos at 50ms each must finish under 450ms (took {elapsed:?})"
        );
        assert!(
            peak > 1 && peak <= POLLER_CONCURRENCY,
            "peak concurrency must be in 2..=6, got {peak}"
        );
        assert_eq!(out.len(), 20);
        for (i, item) in out.iter().enumerate() {
            assert_eq!(
                item.repo,
                format!("alice/repo-{i:02}"),
                "repository order must be preserved"
            );
        }
        assert_eq!(out[3].ci, CiState::Success);
        assert_eq!(out[3].head_sha.as_deref(), Some("deadbeef"));
        assert_eq!(out[7].ci, CiState::Failure);
    }

    #[tokio::test]
    async fn gitlab_poll_parallel_bounded_concurrency_and_order() {
        let srv = start_mock_server(Duration::from_millis(50), |path| {
            if path == "/api/v4/user" {
                MockResponse::ok_json(json!({
                    "username": "alice",
                    "web_url": "http://gitlab/alice"
                }))
            } else if path.starts_with("/api/v4/projects?") {
                let projects: Vec<Value> = (0..10)
                    .map(|i| {
                        json!({
                            "id": i + 1,
                            "path_with_namespace": format!("alice/proj-{i:02}"),
                            "web_url": format!("http://gitlab/alice/proj-{i:02}"),
                            "default_branch": "main",
                            "star_count": 3
                        })
                    })
                    .collect();
                MockResponse::ok_json(Value::Array(projects))
            } else if path.contains("/pipelines") {
                let status = if path.contains("/projects/4/") {
                    "failed"
                } else {
                    "success"
                };
                MockResponse::ok_json(json!([{ "status": status }]))
            } else {
                MockResponse::ok_json(json!([]))
            }
        })
        .await;

        let t0 = std::time::Instant::now();
        let update = fetch_gitlab_update(no_redirect_client(), &srv.base_url, "tok")
            .await
            .expect("gitlab poll should succeed");
        let elapsed = t0.elapsed();
        let peak = srv.stats.peak_requests.load(Ordering::SeqCst);

        // Sequential would be 15 * 50ms = 750ms+; parallel should be ~4 * 50ms = ~200ms.
        assert!(
            elapsed < Duration::from_millis(380),
            "gitlab poll must parallelize initial calls and pipelines (took {elapsed:?})"
        );
        assert!(
            peak > 1 && peak <= POLLER_CONCURRENCY,
            "peak concurrency must be in 2..=6, got {peak}"
        );
        assert_eq!(update.data["totalRepos"], json!(10));
        assert_eq!(update.data["totalStars"], json!(30));
        let main_ci = update.data["pulse"]["mainCI"].as_array().unwrap();
        assert_eq!(main_ci.len(), 10);
        for (i, item) in main_ci.iter().enumerate() {
            assert_eq!(item["repo"], json!(format!("alice/proj-{i:02}")));
        }
        assert_eq!(main_ci[3]["ci"], json!("failure"));
    }

    #[tokio::test]
    async fn github_poll_parallel_and_stops_early_on_short_page_or_error() {
        // Case 1: 20 expected pages, page 3 returns < 100 items -> early stop skips remaining pages.
        let short_srv = start_mock_server(Duration::from_millis(40), |path| {
            if path == "/user" {
                MockResponse::ok_json(json!({ "public_repos": 2000, "owned_private_repos": 0 }))
            } else if path.contains("page=3") {
                let repos: Vec<Value> = (0..25).map(|_| json!({ "stargazers_count": 2 })).collect();
                MockResponse::ok_json(Value::Array(repos))
            } else if path.starts_with("/user/repos") {
                let repos: Vec<Value> =
                    (0..100).map(|_| json!({ "stargazers_count": 1 })).collect();
                MockResponse::ok_json(Value::Array(repos))
            } else {
                MockResponse::ok_json(json!([]))
            }
        })
        .await;

        let res = fetch_github_stats(client(), &short_srv.base_url, "tok").await;
        // Page 1 (100 stars) + Page 2 (100 stars) + Page 3 (25 * 2 = 50 stars) = 250 stars.
        assert!(matches!(
            res,
            GitHubFetch::Stats {
                total_repos: 2000,
                stars: 250
            }
        ));
        let peak = short_srv.stats.peak_requests.load(Ordering::SeqCst);
        assert!(
            peak > 1 && peak <= POLLER_CONCURRENCY,
            "peak concurrency must be in 2..=6, got {peak}"
        );
        let paths = short_srv.stats.paths.lock().unwrap().clone();
        let repo_page_requests = paths
            .iter()
            .filter(|p| p.starts_with("/user/repos"))
            .count();
        assert!(
            repo_page_requests < 15,
            "early stop should skip launching remaining pages, got {repo_page_requests} requests"
        );

        // Case 2: Page 2 returns HTTP 500 -> stops early and only counts Page 1 stars.
        let err_srv = start_mock_server(Duration::from_millis(30), |path| {
            if path == "/user" {
                MockResponse::ok_json(json!({ "public_repos": 1500, "owned_private_repos": 0 }))
            } else if path.contains("page=2") {
                MockResponse::status_json(500, json!({}))
            } else if path.starts_with("/user/repos") {
                let repos: Vec<Value> =
                    (0..100).map(|_| json!({ "stargazers_count": 3 })).collect();
                MockResponse::ok_json(Value::Array(repos))
            } else {
                MockResponse::ok_json(json!([]))
            }
        })
        .await;

        let err_res = fetch_github_stats(client(), &err_srv.base_url, "tok").await;
        assert!(matches!(
            err_res,
            GitHubFetch::Stats {
                total_repos: 1500,
                stars: 300
            }
        ));
        let err_paths = err_srv.stats.paths.lock().unwrap().clone();
        let err_page_requests = err_paths
            .iter()
            .filter(|p| p.starts_with("/user/repos"))
            .count();
        assert!(
            err_page_requests < 12,
            "HTTP error should trigger early stop, got {err_page_requests} requests"
        );
    }

    #[tokio::test]
    async fn benchmark_pollers_50ms_mock() {
        let delay = Duration::from_millis(50);

        // 1. Stripe (2 calls)
        let stripe_srv = start_mock_server(delay, |path| {
            if path.starts_with("/v1/balance") {
                MockResponse::ok_json(json!({
                    "available": [{ "amount": 5000, "currency": "usd" }],
                    "pending": []
                }))
            } else {
                MockResponse::ok_json(json!({
                    "data": [{ "id": "ch_1", "amount": 5000, "currency": "usd", "created": 1_700_000_000 }]
                }))
            }
        })
        .await;
        let t0 = std::time::Instant::now();
        let stripe_res =
            fetch_stripe_update(client(), &stripe_srv.base_url, "Basic test", |_| false).await;
        let stripe_ms = t0.elapsed().as_millis();
        assert!(stripe_res.is_some());
        let stripe_peak = stripe_srv.stats.peak_requests.load(Ordering::SeqCst);
        let stripe_conns_1 = stripe_srv.stats.tcp_connections.load(Ordering::SeqCst);
        let _ = fetch_stripe_update(client(), &stripe_srv.base_url, "Basic test", |_| false).await;
        let stripe_conns_2 = stripe_srv.stats.tcp_connections.load(Ordering::SeqCst);
        assert_eq!(stripe_conns_2, stripe_conns_1);

        // 2. Gitea (5 initial + 20 CI calls)
        let gitea_srv = start_mock_server(delay, |path| {
            if path == "/user" {
                MockResponse::ok_json(json!({ "login": "alice", "html_url": "http://gitea/alice" }))
            } else if path.starts_with("/user/repos") {
                let repos: Vec<Value> = (0..20)
                    .map(|i| {
                        json!({
                            "full_name": format!("alice/repo-{i:02}"),
                            "default_branch": "main",
                            "html_url": format!("http://gitea/alice/repo-{i:02}"),
                            "stars_count": 1,
                            "open_pr_counter": 0
                        })
                    })
                    .collect();
                MockResponse::ok_json(Value::Array(repos))
            } else if path.contains("/statuses") {
                MockResponse::ok_json(json!([{ "state": "success" }]))
            } else {
                MockResponse::ok_json(json!([]))
            }
        })
        .await;
        let t0 = std::time::Instant::now();
        let gitea_res = fetch_gitea_update(no_redirect_client(), &gitea_srv.base_url, "tok").await;
        let gitea_ms = t0.elapsed().as_millis();
        assert!(gitea_res.is_some());
        let gitea_peak = gitea_srv.stats.peak_requests.load(Ordering::SeqCst);
        let gitea_conns_1 = gitea_srv.stats.tcp_connections.load(Ordering::SeqCst);
        let _ = fetch_gitea_update(no_redirect_client(), &gitea_srv.base_url, "tok").await;
        let gitea_conns_2 = gitea_srv.stats.tcp_connections.load(Ordering::SeqCst);
        assert_eq!(gitea_conns_2, gitea_conns_1);

        // 3. GitLab (user + 2 MRs + projects + events + 10 pipelines)
        let gitlab_srv = start_mock_server(delay, |path| {
            if path == "/api/v4/user" {
                MockResponse::ok_json(
                    json!({ "username": "alice", "web_url": "http://gitlab/alice" }),
                )
            } else if path.starts_with("/api/v4/projects?") {
                let projects: Vec<Value> = (0..10)
                    .map(|i| {
                        json!({
                            "id": i + 1,
                            "path_with_namespace": format!("alice/proj-{i:02}"),
                            "web_url": format!("http://gitlab/alice/proj-{i:02}"),
                            "default_branch": "main",
                            "star_count": 2
                        })
                    })
                    .collect();
                MockResponse::ok_json(Value::Array(projects))
            } else if path.contains("/pipelines") {
                MockResponse::ok_json(json!([{ "status": "success" }]))
            } else {
                MockResponse::ok_json(json!([]))
            }
        })
        .await;
        let t0 = std::time::Instant::now();
        let gitlab_res =
            fetch_gitlab_update(no_redirect_client(), &gitlab_srv.base_url, "tok").await;
        let gitlab_ms = t0.elapsed().as_millis();
        assert!(gitlab_res.is_some());
        let gitlab_peak = gitlab_srv.stats.peak_requests.load(Ordering::SeqCst);
        let gitlab_conns_1 = gitlab_srv.stats.tcp_connections.load(Ordering::SeqCst);
        let _ = fetch_gitlab_update(no_redirect_client(), &gitlab_srv.base_url, "tok").await;
        let gitlab_conns_2 = gitlab_srv.stats.tcp_connections.load(Ordering::SeqCst);
        assert_eq!(gitlab_conns_2, gitlab_conns_1);

        // 4. GitHub (user + 12 repo pages)
        let github_srv = start_mock_server(delay, |path| {
            if path == "/user" {
                MockResponse::ok_json(json!({ "public_repos": 1200, "owned_private_repos": 0 }))
            } else if path.starts_with("/user/repos") {
                let repos: Vec<Value> =
                    (0..100).map(|_| json!({ "stargazers_count": 1 })).collect();
                MockResponse::ok_json(Value::Array(repos))
            } else {
                MockResponse::ok_json(json!([]))
            }
        })
        .await;
        let t0 = std::time::Instant::now();
        let gh_res = fetch_github_stats(client(), &github_srv.base_url, "tok").await;
        let gh_ms = t0.elapsed().as_millis();
        assert!(matches!(
            gh_res,
            GitHubFetch::Stats {
                total_repos: 1200,
                stars: 1200
            }
        ));
        let gh_peak = github_srv.stats.peak_requests.load(Ordering::SeqCst);
        let gh_conns_1 = github_srv.stats.tcp_connections.load(Ordering::SeqCst);
        let _ = fetch_github_stats(client(), &github_srv.base_url, "tok").await;
        let gh_conns_2 = github_srv.stats.tcp_connections.load(Ordering::SeqCst);
        assert_eq!(gh_conns_2, gh_conns_1);

        assert!(stripe_peak > 1 && stripe_peak <= POLLER_CONCURRENCY);
        assert!(gitea_peak > 1 && gitea_peak <= POLLER_CONCURRENCY);
        assert!(gitlab_peak > 1 && gitlab_peak <= POLLER_CONCURRENCY);
        assert!(gh_peak > 1 && gh_peak <= POLLER_CONCURRENCY);

        println!("BENCH stripe: {stripe_ms}ms peak={stripe_peak} conns1={stripe_conns_1} conns2={stripe_conns_2}");
        println!("BENCH gitea:  {gitea_ms}ms peak={gitea_peak} conns1={gitea_conns_1} conns2={gitea_conns_2}");
        println!("BENCH gitlab: {gitlab_ms}ms peak={gitlab_peak} conns1={gitlab_conns_1} conns2={gitlab_conns_2}");
        println!("BENCH github: {gh_ms}ms peak={gh_peak} conns1={gh_conns_1} conns2={gh_conns_2}");
    }

    #[test]
    fn integration_id_for_secret_key_maps_all_integration_keys() {
        let cases = [
            ("stripe-api-key", Some("integration_stripe")),
            ("vercel-token", Some("integration_vercel")),
            ("resend-api-key", Some("integration_resend")),
            ("notion-api-key", Some("integration_notion")),
            ("calcom-api-key", Some("integration_calcom")),
            ("gitlab-token", Some("integration_gitlab")),
            ("gitlab-url", Some("integration_gitlab")),
            ("gitea-token", Some("integration_gitea")),
            ("gitea-url", Some("integration_gitea")),
            ("n8n-api-key", Some("integration_n8n")),
            ("n8n-url", Some("integration_n8n")),
            ("github-token", Some("integration_github")),
            ("anthropic-api-key", None),
            ("google-api-key", None),
            ("openai-api-key", None),
            ("unknown-key", None),
        ];
        for (key, expected) in cases {
            assert_eq!(integration_id_for_secret_key(key), expected, "key={key}");
        }
    }

    #[test]
    fn clear_seen_resets_cached_poller_state_for_integration() {
        clear_seen("integration_n8n");
        assert!(!is_new("n8n", "exec-1"), "first poll seeds silently");
        assert!(is_new("n8n", "exec-2"), "second distinct id alerts");
        clear_seen("integration_n8n");
        assert!(
            !is_new("n8n", "exec-3"),
            "after clearing credentials, next poll seeds silently again"
        );
    }
}
