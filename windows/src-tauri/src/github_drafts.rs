// GitHub writes are separate from the read-only poller and model tools.
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use reqwest::{Client, Response, StatusCode, Url};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, WebviewWindow};

use crate::mochi::{
    approval_bridge::request_mochi_approval,
    permissions::{ApprovalPromptRequest, UserApprovalReply},
    registry::RiskLevel,
};

const API: &str = "https://api.github.com";
const KEY: &str = "github-pr-token";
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
    repo: String,
    head: String,
    base: String,
    title: String,
    body: String,
}

#[derive(Serialize)]
pub struct DraftReceipt {
    url: String,
    same_head: bool,
}

fn repo_name(raw: &str) -> bool {
    let Some((owner, name)) = raw.split_once('/') else { return false };
    !owner.is_empty() && owner.len() <= 39 && !name.is_empty() && name.len() <= 100
        && !matches!(name, "." | "..")
        && owner.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
        && name.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_' | b'.'))
}

fn branch(name: &str) -> bool {
    !name.is_empty() && name.len() <= 150 && !name.contains("..")
        && name.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_' | b'.' | b'/'))
        && !name.starts_with('-')
        && name.split('/').all(|p| !p.is_empty() && !p.starts_with('.') && !p.ends_with('.') && !p.ends_with(".lock"))
}

fn validate(d: &DraftInput) -> bool {
    repo_name(&d.repo) && branch(&d.base) && branch(&d.head) && d.head != d.base
        && !d.title.trim().is_empty() && d.title.chars().count() <= 150
        && !d.title.chars().any(char::is_control) && d.body.len() <= 16_000
        && !d.body.chars().any(|c| c.is_control() && !matches!(c, '\t' | '\r' | '\n'))
}

fn api_url(parts: &[&str]) -> Url {
    let mut url = Url::parse(API).expect("fixed GitHub URL");
    url.path_segments_mut().expect("hierarchical GitHub URL").extend(parts);
    url
}

fn active(window: &WebviewWindow) -> Result<(), String> {
    if window.label() != crate::island::WINDOW_LABEL || crate::integrations::PAUSED.load(Ordering::SeqCst) {
        return Err("Abra a ilha do Lúmen e desative a pausa para usar esta ação.".into());
    }
    Ok(())
}

fn credentials() -> Result<(Client, String), String> {
    let token = crate::secrets::get(KEY).filter(|t| t.starts_with("github_pat_"))
        .ok_or("Configure o token dedicado para PRs em Ajustes → Integrações → GitHub.")?;
    let client = Client::builder().timeout(Duration::from_secs(20))
        .redirect(reqwest::redirect::Policy::none()).build()
        .map_err(|_| "Não foi possível configurar a conexão com o GitHub.")?;
    Ok((client, token))
}

fn auth(request: reqwest::RequestBuilder, token: &str) -> reqwest::RequestBuilder {
    request.bearer_auth(token).header("User-Agent", "Lumen-GitHub-Drafts")
        .header("Accept", "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28")
}

async fn read(response: Response, limit: usize) -> Result<Value, String> {
    if !response.status().is_success() {
        return Err(match response.status() {
            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => "Verifique o token e as permissões do repositório.",
            StatusCode::NOT_FOUND => "O repositório ou a branch não foi encontrado com este token.",
            _ => "O GitHub não retornou os dados esperados.",
        }.into());
    }
    let bytes = crate::net::read_capped(response, limit).await
        .map_err(|_| "Resposta do GitHub indisponível ou grande demais.")?;
    serde_json::from_slice(&bytes).map_err(|_| "Resposta inválida do GitHub.".into())
}

async fn get(client: &Client, token: &str, url: Url, max: usize) -> Result<Value, String> {
    let res = auth(client.get(url), token).send().await
        .map_err(|_| "Não foi possível consultar o GitHub.")?;
    read(res, max).await
}

fn eligible(repo: &Value) -> bool {
    repo["permissions"]["push"].as_bool() == Some(true)
        && repo["archived"].as_bool() == Some(false)
        && repo["disabled"].as_bool() != Some(true)
}

#[tauri::command]
pub async fn github_draft_repositories(window: WebviewWindow, page: u32) -> Result<RepoPage, String> {
    active(&window)?;
    if !(1..=1000).contains(&page) { return Err("Página inválida.".into()); }
    let (http, token) = credentials()?;
    let mut url = api_url(&["user", "repos"]);
    url.query_pairs_mut()
        .append_pair("affiliation", "owner,collaborator,organization_member")
        .append_pair("per_page", "100").append_pair("page", &page.to_string())
        .append_pair("sort", "full_name");
    let data = get(&http, &token, url, 4_000_000).await?;
    let rows = data.as_array().ok_or("Lista inválida do GitHub.")?;
    let repos = rows.iter().filter(|row| eligible(row)).filter_map(|row| {
        let name = row["full_name"].as_str()?.to_owned();
        let base = row["default_branch"].as_str()?.to_owned();
        (repo_name(&name) && branch(&base)).then_some(DraftRepo {
            name, base, private: row["private"].as_bool().unwrap_or(true),
        })
    }).collect();
    Ok(RepoPage { repos, has_next: rows.len() == 100 })
}

async fn inspect_repo(http: &Client, token: &str, d: &DraftInput) -> Result<(u64, String), String> {
    let (owner, name) = d.repo.split_once('/').ok_or("Repositório inválido.")?;
    let repo = get(http, token, api_url(&["repos", owner, name]), 100_000).await?;
    if !eligible(&repo) || repo["full_name"].as_str() != Some(d.repo.as_str())
        || repo["default_branch"].as_str() != Some(d.base.as_str()) {
        return Err("O destino mudou ou o token não pode escrever neste repositório.".into());
    }
    let repo_id = repo["id"].as_u64().filter(|id| *id > 0).ok_or("Repositório sem identificador.")?;
    let branch = get(http, token, api_url(&["repos", owner, name, "branches", &d.head]), 100_000).await?;
    let sha = branch["commit"]["sha"].as_str()
        .filter(|s| s.len() == 40 && s.bytes().all(|b| b.is_ascii_hexdigit()))
        .ok_or("Não foi possível identificar o commit da branch.")?;
    if branch["name"].as_str() != Some(d.head.as_str()) {
        return Err("O GitHub não retornou a branch selecionada.".into());
    }
    Ok((repo_id, sha.to_owned()))
}

fn pr_payload(d: &DraftInput) -> Value {
    json!({"head": d.head, "base": d.base, "title": d.title.trim(), "body": d.body, "draft": true})
}

fn receipt(data: &Value, d: &DraftInput, sha: &str) -> Result<DraftReceipt, String> {
    let repo = d.repo.as_str();
    let number = data["number"].as_u64().filter(|n| *n > 0)
        .ok_or("O GitHub pode ter criado a PR. Confira no navegador antes de tentar novamente.")?;
    if data["draft"].as_bool() != Some(true)
        || data["base"]["repo"]["full_name"].as_str() != Some(repo)
        || data["head"]["repo"]["full_name"].as_str() != Some(repo)
        || data["head"]["ref"].as_str() != Some(d.head.as_str())
        || data["base"]["ref"].as_str() != Some(d.base.as_str()) {
        return Err("O GitHub aceitou a solicitação, mas não confirmou os dados esperados. Confira na lista de PRs.".into());
    }
    Ok(DraftReceipt {
        url: format!("https://github.com/{repo}/pull/{number}"),
        same_head: data["head"]["sha"].as_str() == Some(sha),
    })
}

#[tauri::command]
pub async fn github_create_draft(
    app: AppHandle, window: WebviewWindow, input: DraftInput,
) -> Result<DraftReceipt, String> {
    active(&window)?;
    if !validate(&input) { return Err("Revise o repositório, a branch, o título e a descrição.".into()); }
    WRITING.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .map_err(|_| "Já há uma abertura de PR em andamento.")?;
    let _guard = WriteGuard;
    let (http, token) = credentials()?;
    let (repo_id, sha) = inspect_repo(&http, &token, &input).await?;
    let summary = format!(
        "Abrir PR em rascunho em {}: {} → {} ({}). Título: {}",
        input.repo, input.head, input.base, &sha[..8], input.title.trim()
    );
    active(&window)?;
    let decision = request_mochi_approval(&app, ApprovalPromptRequest {
        tool_id: "github.create_draft".into(), summary, risk: RiskLevel::High, allow_always: false,
    }).await;
    if decision != UserApprovalReply::AllowOnce { return Err("PR não enviada: confirmação ausente ou recusada.".into()); }
    active(&window)?;
    if crate::secrets::get(KEY).as_deref() != Some(token.as_str())
        || inspect_repo(&http, &token, &input).await? != (repo_id, sha.clone())
        || crate::secrets::get(KEY).as_deref() != Some(token.as_str()) {
        return Err("A conta ou a branch mudou. Revise a proposta novamente.".into());
    }
    active(&window)?;
    let (owner, name) = input.repo.split_once('/').ok_or("Repositório inválido.")?;
    // One POST only. A timeout must not blindly retry a remote write.
    let response = auth(http.post(api_url(&["repos", owner, name, "pulls"])), &token)
        .json(&pr_payload(&input)).send().await
        .map_err(|_| "Não foi possível confirmar o envio. Confira as PRs no GitHub antes de tentar de novo.")?;
    if response.status() == StatusCode::UNPROCESSABLE_ENTITY {
        return Err("O GitHub não abriu a PR: já pode existir uma PR para a branch, ou não há diferenças com a base.".into());
    }
    let data = read(response, 200_000).await
        .map_err(|_| "O GitHub não confirmou o rascunho. Confira as PRs e as permissões antes de tentar de novo.")?;
    receipt(&data, &input, &sha)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn proposal() -> DraftInput {
        DraftInput {
            repo: "owner/Project".into(), head: "fix/ci".into(), base: "main".into(),
            title: " Ajustar timeout do CI ".into(), body: "Uma alteração".into(),
        }
    }
    #[test]
    fn only_drafts_and_same_repository_refs() {
        let d = proposal();
        assert!(validate(&d));
        assert_eq!(pr_payload(&d)["draft"], true);
        assert_eq!(pr_payload(&d)["title"], "Ajustar timeout do CI");
        for s in ["../main", "owner:branch", "x?j=x", "x y", "x/.hidden", "x.lock", "/x"] {
            assert!(!branch(s), "{s}");
        }
        for s in ["malicious.invalid/user/repo", "owner/..", "owner/name?state=x"] {
            assert!(!repo_name(s));
        }
        assert!(repo_name("another-user/.github"));
    }

    #[test]
    fn only_verified_draft_gives_a_receipt() {
        let data = json!({"number": 9, "draft": true, "html_url": "https://other.invalid",
            "base": {"repo": {"full_name": "owner/Project"}, "ref": "main"},
            "head": {"repo": {"full_name": "owner/Project"}, "ref": "fix/ci", "sha": "before"} });
        let result = receipt(&data, &proposal(), "after").unwrap();
        assert!(!result.same_head);
        assert_eq!(result.url, "https://github.com/owner/Project/pull/9");
        let mut other = proposal();
        other.repo = "other/Project".into();
        assert!(receipt(&data, &other, "before").is_err());
    }
}
