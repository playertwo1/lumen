// GitHub writes are separate from the read-only poller and model tools.
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use reqwest::{Client, Response, StatusCode, Url};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Manager, WebviewWindow};

use crate::mochi::{
    approval_bridge::request_mochi_approval,
    permissions::{ApprovalPromptRequest, UserApprovalReply},
    registry::RiskLevel,
};
use crate::mochi::{AuditDecision, AuditResult};

const API: &str = "https://api.github.com";
pub(crate) const KEY: &str = "github-pr-token";
const TOOL_ID: &str = "github_create_draft";
const AUDIT_SUMMARY: &str = "PR em rascunho no GitHub";
static WRITING: AtomicBool = AtomicBool::new(false);

struct WriteGuard;
impl Drop for WriteGuard {
    fn drop(&mut self) {
        WRITING.store(false, Ordering::SeqCst);
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DraftRepo {
    name: String,
    base: String,
    private: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoPage {
    repos: Vec<DraftRepo>,
    has_next: bool,
}

#[derive(Deserialize)]
pub struct DraftInput {
    pub(crate) repo: String,
    pub(crate) head: String,
    pub(crate) base: String,
    pub(crate) title: String,
    pub(crate) body: String,
}

#[derive(Serialize, Debug)]
pub struct DraftReceipt {
    pub(crate) url: String,
    pub(crate) same_head: bool,
}

pub(crate) fn repo_name(raw: &str) -> bool {
    let Some((owner, name)) = raw.split_once('/') else {
        return false;
    };
    !owner.is_empty()
        && owner.len() <= 39
        && !name.is_empty()
        && name.len() <= 100
        && !matches!(name, "." | "..")
        && owner
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-')
        && name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_' | b'.'))
}

pub(crate) fn branch(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 150
        && !name.contains("..")
        && name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_' | b'.' | b'/'))
        && !name.starts_with('-')
        && name.split('/').all(|p| {
            !p.is_empty() && !p.starts_with('.') && !p.ends_with('.') && !p.ends_with(".lock")
        })
}

pub(crate) fn validate(d: &DraftInput) -> bool {
    repo_name(&d.repo)
        && branch(&d.base)
        && branch(&d.head)
        && d.head != d.base
        && !d.title.trim().is_empty()
        && d.title.chars().count() <= 150
        && !d.title.chars().any(char::is_control)
        && d.body.len() <= 16_000
        && !d
            .body
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\t' | '\r' | '\n'))
}

pub(crate) fn api_url(parts: &[&str]) -> Url {
    let mut url = Url::parse(API).expect("fixed GitHub URL");
    url.path_segments_mut()
        .expect("hierarchical GitHub URL")
        .extend(parts);
    url
}

pub(crate) fn eligible(repo: &Value) -> bool {
    repo["permissions"]["push"].as_bool() == Some(true)
        && repo["archived"].as_bool() == Some(false)
        && repo["disabled"].as_bool() != Some(true)
}

/// Resposta de um POST: o status e, se vier JSON legível, o corpo.
struct Posted {
    status: StatusCode,
    body: Option<Value>,
}

/// Tudo o que toca o mundo fora da lógica do rascunho (rede, clique, estado do app e registro).
/// Em produção é `Live`; nos testes, um fake sem rede.
#[allow(async_fn_in_trait)]
trait Ports {
    async fn get(&self, url: Url, max: usize) -> Result<Value, String>;
    async fn post(&self, url: Url, body: Value) -> Result<Posted, String>;
    async fn approve(&self, summary: String) -> UserApprovalReply;
    fn active(&self) -> Result<(), String>;
    fn token_unchanged(&self) -> bool;
    fn audit(&self, decision: AuditDecision, result: AuditResult);
}

struct Live<'a> {
    app: &'a AppHandle,
    window: &'a WebviewWindow,
    http: Client,
    token: String,
}

pub(crate) async fn credentials() -> Result<(Client, String), String> {
    let token = crate::github_conta::token_escrita_async().await?;
    let client = Client::builder()
        .timeout(Duration::from_secs(20))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "Não foi possível configurar a conexão com o GitHub.")?;
    Ok((client, token))
}

pub(crate) fn auth(request: reqwest::RequestBuilder, token: &str) -> reqwest::RequestBuilder {
    request
        .bearer_auth(token)
        .header("User-Agent", "Lumen-GitHub-Drafts")
        .header("Accept", "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28")
}

pub(crate) async fn read(response: Response, limit: usize) -> Result<Value, String> {
    if !response.status().is_success() {
        return Err(match response.status() {
            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => {
                "Verifique o token e as permissões do repositório."
            }
            StatusCode::NOT_FOUND => "O repositório ou a branch não foi encontrado com este token.",
            _ => "O GitHub não retornou os dados esperados.",
        }
        .into());
    }
    let bytes = crate::net::read_capped(response, limit)
        .await
        .map_err(|_| "Resposta do GitHub indisponível ou grande demais.")?;
    serde_json::from_slice(&bytes).map_err(|_| "Resposta inválida do GitHub.".into())
}

impl Ports for Live<'_> {
    async fn get(&self, url: Url, max: usize) -> Result<Value, String> {
        let res = auth(self.http.get(url), &self.token)
            .send()
            .await
            .map_err(|_| "Não foi possível consultar o GitHub.")?;
        read(res, max).await
    }

    async fn post(&self, url: Url, body: Value) -> Result<Posted, String> {
        // One POST only. A timeout must not blindly retry a remote write.
        let res = auth(self.http.post(url), &self.token).json(&body).send().await
            .map_err(|_| "Não foi possível confirmar o envio. Confira as PRs no GitHub antes de tentar de novo.")?;
        let status = res.status();
        let body = if status.is_success() {
            match crate::net::read_capped(res, 200_000).await {
                Ok(bytes) => serde_json::from_slice(&bytes).ok(),
                Err(_) => None,
            }
        } else {
            None
        };
        Ok(Posted { status, body })
    }

    async fn approve(&self, summary: String) -> UserApprovalReply {
        request_mochi_approval(
            self.app,
            ApprovalPromptRequest {
                tool_id: TOOL_ID.into(),
                summary,
                risk: RiskLevel::High,
                allow_always: false,
            },
        )
        .await
    }

    fn active(&self) -> Result<(), String> {
        if self.window.label() != crate::island::WINDOW_LABEL
            || crate::integrations::PAUSED.load(Ordering::SeqCst)
        {
            return Err("Abra a ilha do Lúmen e desative a pausa para usar esta ação.".into());
        }
        Ok(())
    }

    fn token_unchanged(&self) -> bool {
        crate::github_conta::escrita_mantida(&self.token)
    }

    fn audit(&self, decision: AuditDecision, result: AuditResult) {
        // Registro fixo: ferramenta, risco, decisão e resultado. Sem token, repositório nem texto do usuário.
        if let Some(runtime) = self.app.try_state::<crate::mochi::MochiRuntime>() {
            if let Err(err) =
                runtime
                    .audit()
                    .record(TOOL_ID, RiskLevel::High, decision, result, AUDIT_SUMMARY)
            {
                crate::log::line(format!("github draft audit write failed: {err}"));
            }
        }
    }
}

#[tauri::command]
pub async fn github_draft_repositories(
    window: WebviewWindow,
    page: u32,
) -> Result<RepoPage, String> {
    if window.label() != crate::island::WINDOW_LABEL
        || crate::integrations::PAUSED.load(Ordering::SeqCst)
    {
        return Err("Abra a ilha do Lúmen e desative a pausa para usar esta ação.".into());
    }
    if !(1..=1000).contains(&page) {
        return Err("Página inválida.".into());
    }
    let (http, token) = credentials().await?;
    let mut url = api_url(&["user", "repos"]);
    url.query_pairs_mut()
        .append_pair("affiliation", "owner,collaborator,organization_member")
        .append_pair("per_page", "100")
        .append_pair("page", &page.to_string())
        .append_pair("sort", "full_name");
    let res = auth(http.get(url), &token)
        .send()
        .await
        .map_err(|_| "Não foi possível consultar o GitHub.")?;
    let data = read(res, 4_000_000).await?;
    let rows = data.as_array().ok_or("Lista inválida do GitHub.")?;
    let repos = rows
        .iter()
        .filter(|row| eligible(row))
        .filter_map(|row| {
            let name = row["full_name"].as_str()?.to_owned();
            let base = row["default_branch"].as_str()?.to_owned();
            (repo_name(&name) && branch(&base)).then_some(DraftRepo {
                name,
                base,
                private: row["private"].as_bool().unwrap_or(true),
            })
        })
        .collect();
    Ok(RepoPage {
        repos,
        has_next: rows.len() == 100,
    })
}

async fn inspect_repo<P: Ports>(p: &P, d: &DraftInput) -> Result<(u64, String), String> {
    let (owner, name) = d.repo.split_once('/').ok_or("Repositório inválido.")?;
    let repo = p.get(api_url(&["repos", owner, name]), 100_000).await?;
    if !eligible(&repo)
        || repo["full_name"].as_str() != Some(d.repo.as_str())
        || repo["default_branch"].as_str() != Some(d.base.as_str())
    {
        return Err("O destino mudou ou o token não pode escrever neste repositório.".into());
    }
    let repo_id = repo["id"]
        .as_u64()
        .filter(|id| *id > 0)
        .ok_or("Repositório sem identificador.")?;
    let branch = p
        .get(
            api_url(&["repos", owner, name, "branches", &d.head]),
            100_000,
        )
        .await?;
    let sha = branch["commit"]["sha"]
        .as_str()
        .filter(|s| s.len() == 40 && s.bytes().all(|b| b.is_ascii_hexdigit()))
        .ok_or("Não foi possível identificar o commit da branch.")?;
    if branch["name"].as_str() != Some(d.head.as_str()) {
        return Err("O GitHub não retornou a branch selecionada.".into());
    }
    Ok((repo_id, sha.to_owned()))
}

pub(crate) fn pr_payload(d: &DraftInput) -> Value {
    json!({"head": d.head, "base": d.base, "title": d.title.trim(), "body": d.body, "draft": true})
}

const UNCERTAIN: &str =
    "O GitHub pode ter criado a PR. Confira no navegador antes de tentar novamente.";

/// Só devolve o recibo se a PR lida de volta do GitHub for um rascunho aberto, deste repositório e destas branches.
pub(crate) fn receipt(
    data: &Value,
    d: &DraftInput,
    number: u64,
    sha: &str,
) -> Result<DraftReceipt, String> {
    let repo = d.repo.as_str();
    if data["number"].as_u64() != Some(number)
        || data["draft"].as_bool() != Some(true)
        || data["state"].as_str() != Some("open")
        || data["merged"].as_bool() == Some(true)
        || data["base"]["repo"]["full_name"].as_str() != Some(repo)
        || data["head"]["repo"]["full_name"].as_str() != Some(repo)
        || data["head"]["ref"].as_str() != Some(d.head.as_str())
        || data["base"]["ref"].as_str() != Some(d.base.as_str())
    {
        return Err("O GitHub aceitou a solicitação, mas a PR lida de volta não confere. Confira na lista de PRs.".into());
    }
    Ok(DraftReceipt {
        url: format!("https://github.com/{repo}/pull/{number}"),
        same_head: data["head"]["sha"].as_str() == Some(sha),
    })
}

async fn run_draft<P: Ports>(p: &P, input: &DraftInput) -> Result<DraftReceipt, String> {
    p.active()?;
    let (repo_id, sha) = inspect_repo(p, input).await?;
    let summary = format!(
        "Abrir PR em rascunho em {}: {} → {} ({}). Título: {}",
        input.repo,
        input.head,
        input.base,
        &sha[..8],
        input.title.trim()
    );
    p.active()?;
    // Only a single "allow once" counts; "always", denial, timeout or silence never post.
    let reply = p.approve(summary).await;
    if reply != UserApprovalReply::AllowOnce {
        let decision = if matches!(
            reply,
            UserApprovalReply::Timeout | UserApprovalReply::NoResponse
        ) {
            AuditDecision::TimedOut
        } else {
            AuditDecision::Denied
        };
        p.audit(decision, AuditResult::Blocked);
        return Err("PR não enviada: confirmação ausente ou recusada.".into());
    }
    if let Err(err) = p.active() {
        p.audit(AuditDecision::AllowedOnce, AuditResult::Blocked);
        return Err(err);
    }
    let unchanged = p.token_unchanged()
        && matches!(inspect_repo(p, input).await, Ok(now) if now == (repo_id, sha.clone()))
        && p.token_unchanged();
    if !unchanged {
        p.audit(AuditDecision::AllowedOnce, AuditResult::Blocked);
        return Err("A conta ou a branch mudou. Revise a proposta novamente.".into());
    }
    if let Err(err) = p.active() {
        p.audit(AuditDecision::AllowedOnce, AuditResult::Blocked);
        return Err(err);
    }
    let (owner, name) = input.repo.split_once('/').ok_or("Repositório inválido.")?;
    let posted = match p
        .post(api_url(&["repos", owner, name, "pulls"]), pr_payload(input))
        .await
    {
        Ok(posted) => posted,
        Err(err) => {
            p.audit(AuditDecision::AllowedOnce, AuditResult::Failed);
            return Err(err);
        }
    };
    let fail = |msg: &str| {
        p.audit(AuditDecision::AllowedOnce, AuditResult::Failed);
        Err(msg.to_owned())
    };
    if posted.status == StatusCode::UNPROCESSABLE_ENTITY {
        return fail("O GitHub não abriu a PR: já pode existir uma PR para a branch, ou não há diferenças com a base.");
    }
    if !posted.status.is_success() {
        return fail("O GitHub não confirmou o rascunho. Confira as PRs e as permissões antes de tentar de novo.");
    }
    let Some(number) = posted
        .body
        .as_ref()
        .and_then(|b| b["number"].as_u64())
        .filter(|n| *n > 0)
    else {
        return fail(UNCERTAIN);
    };
    // The link is only given after reading the PR back from GitHub.
    let Ok(data) = p
        .get(
            api_url(&["repos", owner, name, "pulls", &number.to_string()]),
            400_000,
        )
        .await
    else {
        return fail(UNCERTAIN);
    };
    match receipt(&data, input, number, &sha) {
        Ok(r) => {
            p.audit(AuditDecision::AllowedOnce, AuditResult::Success);
            Ok(r)
        }
        Err(err) => fail(&err),
    }
}

#[tauri::command]
pub async fn github_create_draft(
    app: AppHandle,
    window: WebviewWindow,
    input: DraftInput,
) -> Result<DraftReceipt, String> {
    if window.label() != crate::island::WINDOW_LABEL
        || crate::integrations::PAUSED.load(Ordering::SeqCst)
    {
        return Err("Abra a ilha do Lúmen e desative a pausa para usar esta ação.".into());
    }
    if !validate(&input) {
        return Err("Revise o repositório, a branch, o título e a descrição.".into());
    }
    WRITING
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .map_err(|_| "Já há uma abertura de PR em andamento.")?;
    let _guard = WriteGuard;
    let (http, token) = credentials().await?;
    run_draft(
        &Live {
            app: &app,
            window: &window,
            http,
            token,
        },
        &input,
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use std::sync::Mutex;

    const SHA: &str = "0123456789abcdef0123456789abcdef01234567";
    const OTHER_SHA: &str = "fedcba9876543210fedcba9876543210fedcba98";

    fn proposal() -> DraftInput {
        DraftInput {
            repo: "owner/Project".into(),
            head: "fix/ci".into(),
            base: "main".into(),
            title: " Ajustar timeout do CI ".into(),
            body: "Uma alteração".into(),
        }
    }

    /// Fake sem rede: respostas de GET por caminho (fila; a última se repete), POSTs gravados.
    struct Fake {
        gets: Mutex<HashMap<String, Vec<Result<Value, String>>>>,
        get_log: Mutex<Vec<String>>,
        posts: Mutex<Vec<(String, Value)>>,
        post_reply: Mutex<Option<Result<Posted, String>>>,
        reply: UserApprovalReply,
        approvals: Mutex<Vec<String>>,
        audits: Mutex<Vec<(AuditDecision, AuditResult)>>,
        paused: bool,
        token_ok: Mutex<Vec<bool>>,
    }

    impl Fake {
        fn new(reply: UserApprovalReply) -> Self {
            let f = Fake {
                gets: Mutex::default(),
                get_log: Mutex::default(),
                posts: Mutex::default(),
                post_reply: Mutex::new(Some(Ok(Posted {
                    status: StatusCode::CREATED,
                    body: Some(json!({"number": 9})),
                }))),
                reply,
                approvals: Mutex::default(),
                audits: Mutex::default(),
                paused: false,
                token_ok: Mutex::default(),
            };
            f.script("/repos/owner/Project", Ok(repo_json("main")));
            f.script(
                "/repos/owner/Project/branches/fix%2Fci",
                Ok(branch_json(SHA)),
            );
            f.script("/repos/owner/Project/pulls/9", Ok(pr_json(true, SHA)));
            f
        }
        fn script(&self, path: &str, v: Result<Value, String>) {
            self.gets
                .lock()
                .unwrap()
                .entry(path.into())
                .or_default()
                .push(v);
        }
        fn posts(&self) -> usize {
            self.posts.lock().unwrap().len()
        }
    }

    impl Ports for Fake {
        async fn get(&self, url: Url, _max: usize) -> Result<Value, String> {
            let path = url.path().to_owned();
            assert_eq!(url.host_str(), Some("api.github.com"));
            self.get_log.lock().unwrap().push(path.clone());
            let mut g = self.gets.lock().unwrap();
            let q = g
                .get_mut(&path)
                .unwrap_or_else(|| panic!("GET inesperado {path}"));
            if q.len() > 1 {
                q.remove(0)
            } else {
                q[0].clone()
            }
        }
        async fn post(&self, url: Url, body: Value) -> Result<Posted, String> {
            assert_eq!(url.host_str(), Some("api.github.com"));
            self.posts
                .lock()
                .unwrap()
                .push((url.path().to_owned(), body));
            self.post_reply
                .lock()
                .unwrap()
                .take()
                .expect("só um POST por autorização")
        }
        async fn approve(&self, summary: String) -> UserApprovalReply {
            self.approvals.lock().unwrap().push(summary);
            self.reply
        }
        fn active(&self) -> Result<(), String> {
            if self.paused {
                Err("pausado".into())
            } else {
                Ok(())
            }
        }
        fn token_unchanged(&self) -> bool {
            let mut q = self.token_ok.lock().unwrap();
            if q.is_empty() {
                true
            } else {
                q.remove(0)
            }
        }
        fn audit(&self, d: AuditDecision, r: AuditResult) {
            self.audits.lock().unwrap().push((d, r));
        }
    }

    fn repo_json(base: &str) -> Value {
        json!({"id": 7, "full_name": "owner/Project", "default_branch": base,
               "archived": false, "disabled": false, "permissions": {"push": true}})
    }
    fn branch_json(sha: &str) -> Value {
        json!({"name": "fix/ci", "commit": {"sha": sha}})
    }
    fn pr_json(draft: bool, sha: &str) -> Value {
        json!({"number": 9, "draft": draft, "state": "open", "html_url": "https://other.invalid",
            "base": {"repo": {"full_name": "owner/Project"}, "ref": "main"},
            "head": {"repo": {"full_name": "owner/Project"}, "ref": "fix/ci", "sha": sha}})
    }

    #[test]
    fn only_drafts_and_same_repository_refs() {
        let d = proposal();
        assert!(validate(&d));
        assert_eq!(pr_payload(&d)["draft"], true);
        assert_eq!(pr_payload(&d)["title"], "Ajustar timeout do CI");
        for s in [
            "../main",
            "owner:branch",
            "x?j=x",
            "x y",
            "x/.hidden",
            "x.lock",
            "/x",
        ] {
            assert!(!branch(s), "{s}");
        }
        for s in [
            "malicious.invalid/user/repo",
            "owner/..",
            "owner/name?state=x",
        ] {
            assert!(!repo_name(s));
        }
        assert!(repo_name("another-user/.github"));
    }

    #[test]
    fn receipt_needs_a_matching_open_draft() {
        let ok = receipt(&pr_json(true, "before"), &proposal(), 9, "after").unwrap();
        assert!(!ok.same_head);
        assert_eq!(ok.url, "https://github.com/owner/Project/pull/9");
        assert!(
            receipt(&pr_json(true, "x"), &proposal(), 9, "x")
                .unwrap()
                .same_head
        );
        assert!(receipt(&pr_json(false, "x"), &proposal(), 9, "x").is_err());
        assert!(receipt(&pr_json(true, "x"), &proposal(), 10, "x").is_err());
        let mut other = proposal();
        other.repo = "other/Project".into();
        assert!(receipt(&pr_json(true, "x"), &other, 9, "x").is_err());
        let mut closed = pr_json(true, "x");
        closed["state"] = json!("closed");
        assert!(receipt(&closed, &proposal(), 9, "x").is_err());
    }

    #[tokio::test]
    async fn happy_path_posts_one_draft_and_reads_the_pr_back() {
        let f = Fake::new(UserApprovalReply::AllowOnce);
        let r = run_draft(&f, &proposal()).await.unwrap();
        assert_eq!(r.url, "https://github.com/owner/Project/pull/9");
        assert!(r.same_head);
        let posts = f.posts.lock().unwrap();
        assert_eq!(posts.len(), 1);
        assert_eq!(posts[0].0, "/repos/owner/Project/pulls");
        assert_eq!(posts[0].1["draft"], true);
        assert_eq!(
            f.get_log.lock().unwrap().last().unwrap(),
            "/repos/owner/Project/pulls/9"
        );
        assert_eq!(f.approvals.lock().unwrap().len(), 1);
        assert_eq!(
            *f.audits.lock().unwrap(),
            vec![(AuditDecision::AllowedOnce, AuditResult::Success)]
        );
    }

    #[tokio::test]
    async fn no_click_means_no_post() {
        for reply in [
            UserApprovalReply::Deny,
            UserApprovalReply::Declined,
            UserApprovalReply::Timeout,
            UserApprovalReply::NoResponse,
            UserApprovalReply::AllowAlways,
        ] {
            let f = Fake::new(reply);
            assert!(run_draft(&f, &proposal()).await.is_err(), "{reply:?}");
            assert_eq!(f.posts(), 0, "{reply:?}");
            assert_eq!(f.audits.lock().unwrap()[0].1, AuditResult::Blocked);
        }
    }

    #[tokio::test]
    async fn paused_island_does_not_even_read() {
        let mut f = Fake::new(UserApprovalReply::AllowOnce);
        f.paused = true;
        assert!(run_draft(&f, &proposal()).await.is_err());
        assert!(f.get_log.lock().unwrap().is_empty());
        assert!(f.approvals.lock().unwrap().is_empty());
        assert_eq!(f.posts(), 0);
    }

    #[tokio::test]
    async fn repo_without_write_never_asks_or_posts() {
        let f = Fake::new(UserApprovalReply::AllowOnce);
        f.gets.lock().unwrap().insert(
            "/repos/owner/Project".into(),
            vec![Ok(json!({
            "id": 7, "full_name": "owner/Project", "default_branch": "main",
            "archived": false, "permissions": {"push": false}}))],
        );
        assert!(run_draft(&f, &proposal()).await.is_err());
        assert!(f.approvals.lock().unwrap().is_empty());
        assert_eq!(f.posts(), 0);
    }

    #[tokio::test]
    async fn branch_or_token_changed_while_waiting_blocks_the_post() {
        let f = Fake::new(UserApprovalReply::AllowOnce);
        f.script(
            "/repos/owner/Project/branches/fix%2Fci",
            Ok(branch_json(OTHER_SHA)),
        );
        assert!(run_draft(&f, &proposal()).await.is_err());
        assert_eq!(f.posts(), 0);
        assert_eq!(
            *f.audits.lock().unwrap(),
            vec![(AuditDecision::AllowedOnce, AuditResult::Blocked)]
        );

        let g = Fake::new(UserApprovalReply::AllowOnce);
        *g.token_ok.lock().unwrap() = vec![false];
        assert!(run_draft(&g, &proposal()).await.is_err());
        assert_eq!(g.posts(), 0);
    }

    #[tokio::test]
    async fn failures_post_once_and_give_no_link() {
        // 422: duplicate PR or nothing to compare.
        let f = Fake::new(UserApprovalReply::AllowOnce);
        *f.post_reply.lock().unwrap() = Some(Ok(Posted {
            status: StatusCode::UNPROCESSABLE_ENTITY,
            body: None,
        }));
        assert!(run_draft(&f, &proposal()).await.is_err());
        assert_eq!(f.posts(), 1);
        // Timeout on the POST: no retry, uncertain.
        let f = Fake::new(UserApprovalReply::AllowOnce);
        *f.post_reply.lock().unwrap() = Some(Err("tempo esgotado".into()));
        assert!(run_draft(&f, &proposal()).await.is_err());
        assert_eq!(f.posts(), 1);
        // Created but the body is unreadable.
        let f = Fake::new(UserApprovalReply::AllowOnce);
        *f.post_reply.lock().unwrap() = Some(Ok(Posted {
            status: StatusCode::CREATED,
            body: None,
        }));
        assert_eq!(run_draft(&f, &proposal()).await.unwrap_err(), UNCERTAIN);
        // Created but the read-back says it is not a draft: no link.
        let f = Fake::new(UserApprovalReply::AllowOnce);
        f.gets.lock().unwrap().insert(
            "/repos/owner/Project/pulls/9".into(),
            vec![Ok(pr_json(false, SHA))],
        );
        assert!(run_draft(&f, &proposal()).await.is_err());
        // Created but the read-back fails: no link.
        let f = Fake::new(UserApprovalReply::AllowOnce);
        f.gets.lock().unwrap().insert(
            "/repos/owner/Project/pulls/9".into(),
            vec![Err("falhou".into())],
        );
        assert_eq!(run_draft(&f, &proposal()).await.unwrap_err(), UNCERTAIN);
        assert_eq!(f.posts(), 1);
        assert_eq!(f.audits.lock().unwrap()[0].1, AuditResult::Failed);
    }

    #[test]
    fn audit_summary_is_fixed_and_carries_no_user_text() {
        assert!(!AUDIT_SUMMARY.contains("github_pat_"));
        assert!(crate::mochi::registry::is_valid_tool_id(TOOL_ID));
        assert!(AUDIT_SUMMARY.len() < 80);
    }
}
