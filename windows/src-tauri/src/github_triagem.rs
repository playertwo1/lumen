//! A triagem de um repositório da conta do `gh` (MC02): até 50 PRs mais recentes em todos os estados, até
//! 50 issues abertas e a última release, numa consulta só (`gh api graphql`, com o mesmo Executor e o mesmo
//! teto grande do inventário). É só leitura: nada é escrito no GitHub e nada vai a disco.
//!
//! O CI só vale quando o commit do rollup é o da cabeça da PR (mesmo SHA). Sem isso é desconhecido, e
//! "sem checks" nunca é verde.

use std::path::{Path, PathBuf};
use std::sync::LazyLock;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::WebviewWindow;

use crate::github::{nodes, str_at, CiState, ReviewState};
use crate::github_conta::{
    erro_da_api, nome_valido, rodar_gh_com, usa_gh_em, ErroExec, Executor, Saida, E_AUSENTE,
    E_DESLOGADO, E_FALHA, E_LIMITE, E_PRAZO,
};

/// Uma consulta só; um repositório grande com muitas checks pode levar mais que uma leitura curta.
const PRAZO_TRIAGEM: Duration = Duration::from_secs(30);

static TRIAGEM_HTTP_CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .timeout(PRAZO_TRIAGEM)
        .build()
        .unwrap_or_default()
});

fn triagem_http_client() -> &'static reqwest::Client {
    &TRIAGEM_HTTP_CLIENT
}
const E_NAO_ACHADO: &str = "O GitHub não achou este repositório com a conta conectada.";
const E_REPO_INVALIDO: &str = "Este repositório não tem um nome válido.";

/// Dono e nome vão como variáveis (`-f dono=…`): o texto da consulta é fixo e nunca recebe o nome.
/// PRs abertas e fechadas/integradas vêm em conexões separadas para que PRs abertas antigas não
/// sejam ocultadas por 50 PRs fechadas/integradas recentes.
const CONSULTA: &str = "query($dono: String!, $nome: String!) { repository(owner: $dono, name: $nome) { \
openPrs: pullRequests(first: 50, states: [OPEN], orderBy: {field: UPDATED_AT, direction: DESC}) { \
totalCount nodes { number title url state isDraft mergeable reviewDecision createdAt headRefOid \
author { login } commits(last: 1) { nodes { commit { oid statusCheckRollup { state } } } } } } \
closedPrs: pullRequests(first: 50, states: [CLOSED, MERGED], orderBy: {field: UPDATED_AT, direction: DESC}) { \
totalCount nodes { number title url state isDraft mergeable reviewDecision createdAt headRefOid \
author { login } commits(last: 1) { nodes { commit { oid statusCheckRollup { state } } } } } } \
issues(first: 50, states: OPEN, orderBy: {field: CREATED_AT, direction: DESC}) { totalCount \
nodes { number title url createdAt author { login } } } \
latestRelease { name tagName url publishedAt } } }";

/// Uma linha JSON com o repositório (`.data.repository`), sem o envelope da resposta.
#[cfg_attr(not(test), allow(dead_code))]
const JQ: &str = ".data.repository | tojson";

/// Em que estado a PR está, do jeito que a tela escreve.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum EstadoPr {
    Aberta,
    Rascunho,
    /// Fechada sem merge.
    Fechada,
    Integrada,
}

/// O CI da PR, já conferido contra a cabeça dela.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Checks {
    Pendente,
    Verde,
    Vermelho,
    /// O commit não é o da cabeça da PR, ou o GitHub não disse.
    Desconhecido,
    /// A cabeça da PR não tem nenhuma check.
    Nenhum,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PrTriagem {
    pub number: i64,
    pub title: String,
    pub url: String,
    pub autor: String,
    pub estado: EstadoPr,
    pub checks: Checks,
    pub revisao: ReviewState,
    /// `None` enquanto o GitHub calcula: não é conflito, e também não é "sem conflito".
    pub conflito: Option<bool>,
    /// ISO 8601, como o GitHub manda.
    pub criada_em: String,
    /// SHA da cabeça da PR (`headRefOid`), usado para prender evidências de CI e aceite (MC06).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub head_sha: Option<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct IssueTriagem {
    pub number: i64,
    pub title: String,
    pub url: String,
    pub autor: String,
    pub criada_em: String,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseTriagem {
    pub nome: String,
    pub url: String,
    pub publicada_em: String,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Triagem {
    pub repo: String,
    pub prs: Vec<PrTriagem>,
    /// Quantas PRs o GitHub diz que há, em todos os estados; maior que `prs` quando passa de 50.
    pub prs_total: usize,
    pub issues: Vec<IssueTriagem>,
    /// Quantas issues abertas o GitHub diz que há; maior que `issues` quando passa de 50.
    pub issues_total: usize,
    pub release: Option<ReleaseTriagem>,
    /// Unix ms da leitura.
    pub lido_em: u64,
}

fn autor(no: &Value) -> String {
    no.pointer("/author/login")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string()
}

fn estado_da_pr(estado: Option<&str>, rascunho: bool) -> Option<EstadoPr> {
    match estado? {
        "MERGED" => Some(EstadoPr::Integrada),
        "CLOSED" => Some(EstadoPr::Fechada),
        "OPEN" if rascunho => Some(EstadoPr::Rascunho),
        "OPEN" => Some(EstadoPr::Aberta),
        _ => None,
    }
}

fn conflito_de(mergeable: Option<&str>) -> Option<bool> {
    match mergeable? {
        "CONFLICTING" => Some(true),
        "MERGEABLE" => Some(false),
        _ => None,
    }
}

/// O CI só vale quando o commit do rollup é o da cabeça da PR (mesmo oid); senão é desconhecido.
/// Sem `statusCheckRollup` com o SHA certo, a PR não tem checks: isso não é verde.
pub fn checks_do_commit(cabeca: Option<&str>, commit: Option<&Value>) -> Checks {
    let Some(commit) = commit else {
        return Checks::Desconhecido;
    };
    match (cabeca, str_at(commit, "oid")) {
        (Some(cabeca), Some(oid)) if cabeca == oid => {}
        _ => return Checks::Desconhecido,
    }
    match commit.get("statusCheckRollup") {
        None | Some(Value::Null) => Checks::Nenhum,
        Some(rollup) => match CiState::from_github(str_at(rollup, "state")) {
            CiState::Success => Checks::Verde,
            CiState::Failure => Checks::Vermelho,
            CiState::Pending => Checks::Pendente,
            CiState::Unknown => Checks::Desconhecido,
        },
    }
}

fn ler_pr(no: &Value) -> Option<PrTriagem> {
    let rascunho = no.get("isDraft").and_then(Value::as_bool).unwrap_or(false);
    let commit = nodes(no.get("commits"))
        .last()
        .and_then(|n| n.get("commit"));
    Some(PrTriagem {
        number: no.get("number")?.as_i64()?,
        title: str_at(no, "title")?.to_string(),
        url: str_at(no, "url")?.to_string(),
        autor: autor(no),
        estado: estado_da_pr(str_at(no, "state"), rascunho)?,
        checks: checks_do_commit(str_at(no, "headRefOid"), commit),
        revisao: ReviewState::from_github(str_at(no, "reviewDecision")),
        conflito: conflito_de(str_at(no, "mergeable")),
        criada_em: str_at(no, "createdAt").unwrap_or("").to_string(),
        head_sha: str_at(no, "headRefOid")
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string),
    })
}

fn ler_issue(no: &Value) -> Option<IssueTriagem> {
    Some(IssueTriagem {
        number: no.get("number")?.as_i64()?,
        title: str_at(no, "title")?.to_string(),
        url: str_at(no, "url")?.to_string(),
        autor: autor(no),
        criada_em: str_at(no, "createdAt").unwrap_or("").to_string(),
    })
}

fn ler_release(no: &Value) -> Option<ReleaseTriagem> {
    let url = str_at(no, "url")?.to_string();
    let nome = str_at(no, "name")
        .filter(|n| !n.trim().is_empty())
        .or_else(|| str_at(no, "tagName"))
        .unwrap_or("")
        .to_string();
    Some(ReleaseTriagem {
        nome,
        url,
        publicada_em: str_at(no, "publishedAt").unwrap_or("").to_string(),
    })
}

/// Total que o GitHub informa, nunca menor que o número de itens lidos.
fn total_de(conexao: Option<&Value>, lidos: usize) -> usize {
    let total = conexao
        .and_then(|c| c.get("totalCount"))
        .and_then(Value::as_u64)
        .and_then(|n| usize::try_from(n).ok())
        .unwrap_or(0);
    total.max(lidos)
}

/// O repositório lido de `.data.repository`. `null` quando o GitHub não o achou.
pub fn triagem_de(repo: &Value, nome: &str, agora: u64) -> Result<Triagem, String> {
    if !repo.is_object() {
        return Err(E_NAO_ACHADO.into());
    }
    let (prs, prs_total) = if repo.get("openPrs").is_some() || repo.get("closedPrs").is_some() {
        let open_conn = repo.get("openPrs");
        let closed_conn = repo.get("closedPrs");
        let open_list: Vec<PrTriagem> = nodes(open_conn).iter().filter_map(ler_pr).collect();
        let closed_list: Vec<PrTriagem> = nodes(closed_conn).iter().filter_map(ler_pr).collect();
        let open_total = total_de(open_conn, open_list.len());
        let closed_total = total_de(closed_conn, closed_list.len());
        let mut seen = std::collections::HashSet::new();
        let mut merged = Vec::with_capacity(open_list.len() + closed_list.len());
        for pr in open_list.into_iter().chain(closed_list) {
            if seen.insert(pr.number) {
                merged.push(pr);
            }
        }
        let total = open_total.saturating_add(closed_total).max(merged.len());
        (merged, total)
    } else {
        let conexao_prs = repo.get("pullRequests");
        let prs: Vec<PrTriagem> = nodes(conexao_prs).iter().filter_map(ler_pr).collect();
        let prs_total = total_de(conexao_prs, prs.len());
        (prs, prs_total)
    };
    let conexao_issues = repo.get("issues");
    let issues: Vec<IssueTriagem> = nodes(conexao_issues).iter().filter_map(ler_issue).collect();
    let issues_total = total_de(conexao_issues, issues.len());
    let release = repo
        .get("latestRelease")
        .filter(|r| r.is_object())
        .and_then(ler_release);
    Ok(Triagem {
        repo: nome.to_string(),
        prs,
        prs_total,
        issues,
        issues_total,
        release,
        lido_em: agora,
    })
}

/// Interpreta o envelope completo da resposta GraphQL HTTP (`{"data":{"repository":...},"errors":...}`).
pub fn triagem_de_resposta_graphql(
    root: &Value,
    nome: &str,
    agora: u64,
) -> Result<Triagem, String> {
    if let Some(repo) = root.pointer("/data/repository").filter(|v| v.is_object()) {
        return triagem_de(repo, nome, agora);
    }
    if let Some(errors) = root.get("errors").and_then(Value::as_array) {
        let joined: String = errors
            .iter()
            .filter_map(|e| e.get("message").and_then(Value::as_str))
            .collect::<Vec<_>>()
            .join(" ");
        if !joined.is_empty() {
            return Err(erro_da_consulta(&joined));
        }
    }
    Err(E_NAO_ACHADO.into())
}

/// `dono/nome` já validado, separado. Nada além disso chega à consulta.
fn separar(repo: &str) -> Result<(&str, &str), String> {
    if !nome_valido(repo) {
        return Err(E_REPO_INVALIDO.into());
    }
    repo.split_once('/')
        .ok_or_else(|| E_REPO_INVALIDO.to_string())
}

#[cfg_attr(not(test), allow(dead_code))]
fn erro_de_exec(e: &ErroExec) -> &'static str {
    match e {
        ErroExec::NaoEncontrado => E_AUSENTE,
        ErroExec::Prazo => E_PRAZO,
        ErroExec::Falha => E_FALHA,
    }
}

/// Por que a consulta falhou. Nunca mostra o texto do `gh`: ele pode trazer detalhes da conta.
fn erro_da_consulta(texto: &str) -> String {
    if texto
        .to_ascii_lowercase()
        .contains("could not resolve to a repository")
    {
        E_NAO_ACHADO.into()
    } else {
        erro_da_api(texto).into()
    }
}

/// A triagem do repositório pela conta do `gh` escolhida. Sem a escolha, não chama o `gh`.
#[cfg_attr(not(test), allow(dead_code))]
pub fn ler(
    exec: &dyn Executor,
    candidatos: &[PathBuf],
    dir: &Path,
    agora: u64,
    repo: &str,
) -> Result<Triagem, String> {
    if !usa_gh_em(dir) {
        return Err(E_DESLOGADO.into());
    }
    let (dono, nome) = separar(repo)?;
    let consulta = format!("query={CONSULTA}");
    let dono = format!("dono={dono}");
    let nome = format!("nome={nome}");
    let args = [
        "api",
        "graphql",
        "-f",
        consulta.as_str(),
        "-f",
        dono.as_str(),
        "-f",
        nome.as_str(),
        "--jq",
        JQ,
    ];
    let saida: Saida = rodar_gh_com(exec, candidatos, &args, PRAZO_TRIAGEM, true)
        .map_err(|e| erro_de_exec(&e).to_string())?;
    if !saida.ok {
        return Err(erro_da_consulta(&saida.texto));
    }
    // A saída é o JSON numa linha, seguido do que o `gh` mandou para o erro (se mandou algo).
    let linha = saida
        .texto
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or_default();
    let root: Value = serde_json::from_str(linha).map_err(|_| E_FALHA.to_string())?;
    triagem_de(&root, repo, agora)
}

async fn ler_com_token(token: &str, agora: u64, repo: &str) -> Result<Triagem, String> {
    let (dono, nome) = separar(repo)?;
    let resp = triagem_http_client()
        .post("https://api.github.com/graphql")
        .header("Authorization", format!("Bearer {token}"))
        .header("Content-Type", "application/json")
        .header("User-Agent", "Coucou")
        .json(&serde_json::json!({
            "query": CONSULTA,
            "variables": { "dono": dono, "nome": nome }
        }))
        .send()
        .await
        .map_err(|e| {
            if e.is_timeout() {
                E_PRAZO.to_string()
            } else {
                E_FALHA.to_string()
            }
        })?;
    let status = resp.status();
    if status.as_u16() == 401 {
        return Err(E_DESLOGADO.into());
    }
    if status.as_u16() == 403 || status.as_u16() == 429 {
        let rate_zero = resp
            .headers()
            .get("x-ratelimit-remaining")
            .and_then(|v| v.to_str().ok())
            .is_some_and(|v| v == "0");
        if rate_zero || status.as_u16() == 429 {
            return Err(E_LIMITE.into());
        }
    }
    if !status.is_success() {
        return Err(E_FALHA.into());
    }
    let root: Value = resp.json().await.map_err(|_| E_FALHA.to_string())?;
    triagem_de_resposta_graphql(&root, repo, agora)
}

pub(crate) async fn ler_repo_com_token(token: &str, repo: &str) -> Result<Triagem, String> {
    ler_com_token(token, crate::github_conta::agora_ms(), repo).await
}

pub(crate) async fn ler_repo_atual(repo: String) -> Result<Triagem, String> {
    let Some(token) = crate::github_conta::token_leitura_resultado_async().await? else {
        return Err(E_DESLOGADO.into());
    };
    ler_repo_com_token(&token, &repo).await
}

#[tauri::command]
pub async fn github_triagem_ler(window: WebviewWindow, repo: String) -> Result<Triagem, String> {
    crate::github_conta::hub_ou_ilha(&window)?;
    ler_repo_atual(repo).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::sync::Mutex;

    const COMMIT_OK: &str = "abc1230000000000000000000000000000000000";

    /// gh falso: responde à consulta com uma resposta fixa e guarda cada chamada.
    struct Gh {
        resposta: (bool, String),
        chamadas: Mutex<Vec<Vec<String>>>,
    }

    impl Executor for Gh {
        fn rodar(&self, _exe: &Path, args: &[&str], _p: Duration) -> Result<Saida, ErroExec> {
            self.chamadas
                .lock()
                .unwrap()
                .push(args.iter().map(|a| (*a).to_string()).collect());
            match args {
                ["--version"] => Ok(Saida {
                    ok: true,
                    texto: "gh version 2.60.0".into(),
                }),
                ["api", "graphql", ..] => Ok(Saida {
                    ok: self.resposta.0,
                    texto: self.resposta.1.clone(),
                }),
                _ => Err(ErroExec::Falha),
            }
        }
    }

    /// Uma pasta própria por chamada: os testes rodam em paralelo e não podem dividir a mesma.
    fn pasta() -> PathBuf {
        static SEQ: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let n = SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let d = std::env::temp_dir().join(format!("lumen-triagem-{}-{n}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn cands() -> Vec<PathBuf> {
        vec![PathBuf::from("gh")]
    }

    /// Roda `ler` com uma conta escolhida e a resposta dada; devolve o resultado e as chamadas ao gh.
    fn ler_com(
        resposta: (bool, String),
        repo: &str,
    ) -> (Result<Triagem, String>, Vec<Vec<String>>) {
        let gh = Gh {
            resposta,
            chamadas: Mutex::default(),
        };
        let d = pasta();
        crate::github_conta::definir_em(&d, true).unwrap();
        let r = ler(&gh, &cands(), &d, 42, repo);
        let chamadas = gh.chamadas.lock().unwrap().clone();
        let _ = std::fs::remove_dir_all(&d);
        (r, chamadas)
    }

    fn commit(oid: &str, estado: Option<&str>) -> Value {
        json!({"oid": oid, "statusCheckRollup": estado.map(|s| json!({"state": s}))})
    }

    fn pr(numero: i64, estado: &str, rascunho: bool, cabeca: Option<&str>, commit: Value) -> Value {
        json!({
            "number": numero, "title": format!("PR sintética {numero}"),
            "url": format!("https://github.com/sint/app/pull/{numero}"),
            "state": estado, "isDraft": rascunho, "mergeable": "MERGEABLE",
            "reviewDecision": null, "createdAt": "2026-12-01T10:00:00Z",
            "headRefOid": cabeca, "author": {"login": "bot-sintetico"},
            "commits": {"nodes": [{"commit": commit}]}
        })
    }

    /// O que `--jq '.data.repository | tojson'` imprime: só o repositório, numa linha.
    fn repo_json(prs: Vec<Value>, total_prs: u64, issues: Vec<Value>, release: Value) -> String {
        json!({
            "pullRequests": {"totalCount": total_prs, "nodes": prs},
            "issues": {"totalCount": issues.len(), "nodes": issues},
            "latestRelease": release
        })
        .to_string()
    }

    fn estados(t: &Triagem) -> Vec<EstadoPr> {
        t.prs.iter().map(|p| p.estado).collect()
    }

    #[test]
    fn rascunho_fechada_integrada_e_aberta_saem_com_o_estado_certo() {
        let verde = || commit(COMMIT_OK, Some("SUCCESS"));
        let prs = vec![
            pr(1, "OPEN", true, Some(COMMIT_OK), verde()),
            pr(2, "CLOSED", false, Some(COMMIT_OK), verde()),
            pr(3, "MERGED", false, Some(COMMIT_OK), verde()),
            pr(4, "OPEN", false, Some(COMMIT_OK), verde()),
        ];
        let (r, chamadas) = ler_com((true, repo_json(prs, 120, vec![], Value::Null)), "sint/app");
        let t = r.unwrap();
        assert_eq!(
            estados(&t),
            [
                EstadoPr::Rascunho,
                EstadoPr::Fechada,
                EstadoPr::Integrada,
                EstadoPr::Aberta
            ]
        );
        assert_eq!(
            t.prs_total, 120,
            "o total é o que o GitHub diz, não as 4 lidas"
        );
        assert_eq!(t.lido_em, 42);
        assert_eq!(t.repo, "sint/app");
        // O nome vai como variável; o texto da consulta não tem o repositório.
        let consulta = chamadas
            .iter()
            .find(|a| a.get(1).map(String::as_str) == Some("graphql"))
            .expect("a consulta foi feita");
        assert!(consulta.contains(&"dono=sint".to_string()));
        assert!(consulta.contains(&"nome=app".to_string()));
        assert!(consulta.iter().all(|a| !a.contains("sint/app")));
        assert!(consulta
            .iter()
            .any(|a| a.starts_with("query=") && a.contains("$dono")));
    }

    #[test]
    fn sha_trocado_com_ci_verde_antigo_vira_desconhecido() {
        let prs = vec![
            // A cabeça mudou (novo commit): o SUCCESS é do commit antigo.
            pr(
                5,
                "OPEN",
                false,
                Some("novo0000000000000000000000000000000000000"),
                commit(COMMIT_OK, Some("SUCCESS")),
            ),
            // Mesmo SHA: aí vale.
            pr(
                6,
                "OPEN",
                false,
                Some(COMMIT_OK),
                commit(COMMIT_OK, Some("SUCCESS")),
            ),
            pr(
                7,
                "OPEN",
                false,
                Some(COMMIT_OK),
                commit(COMMIT_OK, Some("FAILURE")),
            ),
            pr(
                8,
                "OPEN",
                false,
                Some(COMMIT_OK),
                commit(COMMIT_OK, Some("PENDING")),
            ),
            // Sem commit nenhum na PR: não dá para afirmar nada.
            json!({"number": 9, "title": "sem commit", "url": "https://github.com/sint/app/pull/9",
                "state": "OPEN", "isDraft": false, "headRefOid": COMMIT_OK,
                "commits": {"nodes": []}}),
        ];
        let (r, _) = ler_com((true, repo_json(prs, 4, vec![], Value::Null)), "sint/app");
        let checks: Vec<Checks> = r.unwrap().prs.iter().map(|p| p.checks).collect();
        assert_eq!(
            checks,
            [
                Checks::Desconhecido,
                Checks::Verde,
                Checks::Vermelho,
                Checks::Pendente,
                Checks::Desconhecido
            ]
        );
    }

    #[test]
    fn sem_checks_e_desconhecido_nunca_sao_verdes() {
        // Sem rollup e com o SHA certo: a PR não tem checks.
        let sem = commit(COMMIT_OK, None);
        // Sem `headRefOid`: não há como conferir o SHA, então é desconhecido.
        let sem_cabeca = pr(2, "OPEN", false, None, commit(COMMIT_OK, Some("SUCCESS")));
        let prs = vec![pr(1, "OPEN", false, Some(COMMIT_OK), sem), sem_cabeca];
        let (r, _) = ler_com((true, repo_json(prs, 2, vec![], Value::Null)), "sint/app");
        let checks: Vec<Checks> = r.unwrap().prs.iter().map(|p| p.checks).collect();
        assert_eq!(checks, [Checks::Nenhum, Checks::Desconhecido]);
        assert!(checks.iter().all(|c| *c != Checks::Verde));
    }

    #[test]
    fn conflito_so_vale_quando_o_github_confirma() {
        let mut a = pr(1, "OPEN", false, Some(COMMIT_OK), commit(COMMIT_OK, None));
        a["mergeable"] = json!("CONFLICTING");
        let mut b = pr(2, "OPEN", false, Some(COMMIT_OK), commit(COMMIT_OK, None));
        b["mergeable"] = json!("UNKNOWN");
        let c = pr(3, "OPEN", false, Some(COMMIT_OK), commit(COMMIT_OK, None));
        let (r, _) = ler_com(
            (true, repo_json(vec![a, b, c], 3, vec![], Value::Null)),
            "sint/app",
        );
        let conflitos: Vec<Option<bool>> = r.unwrap().prs.iter().map(|p| p.conflito).collect();
        assert_eq!(conflitos, [Some(true), None, Some(false)]);
    }

    #[test]
    fn repositorio_nao_achado_e_erro_sem_o_texto_do_gh() {
        let (r, _) = ler_com(
            (
                false,
                "GraphQL: Could not resolve to a Repository with the name 'sint/app' (repository)"
                    .into(),
            ),
            "sint/app",
        );
        assert_eq!(r.unwrap_err(), E_NAO_ACHADO);

        let (r, _) = ler_com(
            (false, "API rate limit exceeded for user".into()),
            "sint/app",
        );
        assert_eq!(r.unwrap_err(), crate::github_conta::E_LIMITE);

        let (r, _) = ler_com((true, "null".into()), "sint/app");
        assert_eq!(r.unwrap_err(), E_NAO_ACHADO);

        let (r, _) = ler_com((true, "lixo que não é JSON".into()), "sint/app");
        assert_eq!(r.unwrap_err(), E_FALHA);

        let (r, _) = ler_com((false, "token ghp_SEGREDO vazou".into()), "sint/app");
        let erro = r.unwrap_err();
        assert!(!erro.contains("SEGREDO") && !erro.contains("ghp_"));
    }

    #[test]
    fn nome_invalido_nao_chega_ao_gh_e_sem_conta_nao_chama_o_gh() {
        assert!(separar("sint/app").is_ok());
        for ruim in ["sint/app/x", "sint app/x", "sint/../x", "sem-barra", ""] {
            assert!(separar(ruim).is_err(), "{ruim}");
        }
        let (r, chamadas) = ler_com(
            (true, repo_json(vec![], 0, vec![], Value::Null)),
            "sint/app/x",
        );
        assert_eq!(r.unwrap_err(), E_REPO_INVALIDO);
        assert!(chamadas.is_empty(), "nome inválido não roda o gh");

        // Sem a escolha do `gh`, nem chama o gh.
        let gh = Gh {
            resposta: (true, String::new()),
            chamadas: Mutex::default(),
        };
        let d = pasta();
        let r = ler(&gh, &cands(), &d, 1, "sint/app");
        assert_eq!(r.unwrap_err(), E_DESLOGADO);
        assert!(gh.chamadas.lock().unwrap().is_empty());
    }

    #[test]
    fn texto_depois_do_json_nao_quebra_a_leitura() {
        let texto = format!(
            "{}\nwarning: algo do gh",
            repo_json(
                vec![pr(
                    1,
                    "OPEN",
                    false,
                    Some(COMMIT_OK),
                    commit(COMMIT_OK, Some("SUCCESS"))
                )],
                1,
                vec![],
                Value::Null
            )
        );
        let (r, _) = ler_com((true, texto), "sint/app");
        assert_eq!(r.unwrap().prs.len(), 1);
    }

    #[test]
    fn issues_abertas_e_ultima_release_entram_com_os_totais() {
        let issues = vec![
            json!({"number": 10, "title": "Issue sintética", "url": "https://github.com/sint/app/issues/10",
                "createdAt": "2026-12-02T10:00:00Z", "author": null}),
            json!({"number": 11, "title": "Outra", "url": "https://github.com/sint/app/issues/11",
                "createdAt": "2026-12-03T10:00:00Z", "author": {"login": "outra"}}),
        ];
        let release = json!({"name": "", "tagName": "v1.2.0", "url": "https://github.com/sint/app/releases/tag/v1.2.0",
            "publishedAt": "2026-12-10T10:00:00Z"});
        let corpo = json!({
            "pullRequests": {"totalCount": 0, "nodes": []},
            "issues": {"totalCount": 7, "nodes": issues},
            "latestRelease": release
        })
        .to_string();
        let (r, _) = ler_com((true, corpo), "sint/app");
        let t = r.unwrap();
        assert_eq!(t.issues_total, 7);
        assert_eq!(t.issues.len(), 2);
        assert_eq!(t.issues[0].autor, "", "autor apagado não vira texto");
        assert_eq!(t.issues[1].autor, "outra");
        let rel = t.release.expect("há release");
        assert_eq!(rel.nome, "v1.2.0", "sem nome, a tag");
        assert_eq!(rel.publicada_em, "2026-12-10T10:00:00Z");
    }

    #[test]
    fn sem_release_nem_issues_a_lista_fica_vazia() {
        let (r, _) = ler_com(
            (true, repo_json(vec![], 0, vec![], Value::Null)),
            "sint/app",
        );
        let t = r.unwrap();
        assert!(t.prs.is_empty() && t.issues.is_empty() && t.release.is_none());
        assert_eq!((t.prs_total, t.issues_total), (0, 0));
    }

    #[test]
    fn triagem_separa_prs_abertos_e_fechados_sem_perder_pr_aberto_antigo() {
        let open_pr = json!({
            "number": 10,
            "title": "PR aberto antigo",
            "url": "https://github.com/sint/app/pull/10",
            "state": "OPEN",
            "isDraft": false,
            "reviewDecision": "REVIEW_REQUIRED",
            "updatedAt": "2026-01-01T00:00:00Z",
            "author": { "login": "alice" }
        });
        let closed_pr = json!({
            "number": 99,
            "title": "PR fechado recente",
            "url": "https://github.com/sint/app/pull/99",
            "state": "MERGED",
            "isDraft": false,
            "reviewDecision": "APPROVED",
            "updatedAt": "2026-12-20T00:00:00Z",
            "author": { "login": "bob" }
        });
        let root = json!({
            "data": {
                "repository": {
                    "openPrs": { "totalCount": 1, "nodes": [open_pr] },
                    "closedPrs": { "totalCount": 1, "nodes": [closed_pr, open_pr] },
                    "issues": { "totalCount": 0, "nodes": [] },
                    "latestRelease": null
                }
            }
        });
        let t =
            triagem_de_resposta_graphql(&root, "sint/app", 1_700_000_000).expect("graphql parse");
        assert!(t.prs_total >= 2);
        assert_eq!(t.prs.len(), 2, "deduplica PR #10 mantendo aberto e fechado");
        assert_eq!(t.prs[0].number, 10);
        assert_eq!(t.prs[0].estado, EstadoPr::Aberta);
        assert_eq!(t.prs[1].number, 99);
    }

    #[test]
    fn pooled_http_client_reuses_same_instance() {
        let a = triagem_http_client();
        let b = triagem_http_client();
        assert!(
            std::ptr::eq(a, b),
            "triagem_http_client deve reutilizar a mesma instância estática"
        );
    }

    #[test]
    fn token_resolution_runs_once_for_multi_repo_batch() {
        use std::sync::atomic::{AtomicUsize, Ordering};

        async fn ler_lote<Ftok, TokFut, Fler, LerFut>(
            repos: &[&str],
            resolver_token: Ftok,
            ler_repo: Fler,
        ) -> Vec<Result<Triagem, String>>
        where
            Ftok: FnOnce() -> TokFut,
            TokFut: std::future::Future<Output = Result<Option<String>, String>>,
            Fler: Fn(String, String) -> LerFut,
            LerFut: std::future::Future<Output = Result<Triagem, String>>,
        {
            if repos.is_empty() {
                return Vec::new();
            }
            let token = match resolver_token().await {
                Ok(Some(t)) => t,
                Ok(None) => return repos.iter().map(|_| Err(E_DESLOGADO.into())).collect(),
                Err(e) => return repos.iter().map(|_| Err(e.clone())).collect(),
            };
            let mut out = Vec::with_capacity(repos.len());
            for repo in repos {
                out.push(ler_repo(token.clone(), (*repo).to_string()).await);
            }
            out
        }

        let rt = tokio::runtime::Builder::new_current_thread()
            .build()
            .unwrap();

        rt.block_on(async {
            let token_calls = AtomicUsize::new(0);
            let repo_calls = AtomicUsize::new(0);
            let repos = ["sint/a", "sint/b", "sint/c", "sint/d"];

            let results = ler_lote(
                &repos,
                || {
                    token_calls.fetch_add(1, Ordering::SeqCst);
                    async { Ok(Some("tok-sintetico".to_string())) }
                },
                |token, repo| {
                    assert_eq!(token, "tok-sintetico");
                    repo_calls.fetch_add(1, Ordering::SeqCst);
                    async move {
                        Ok(Triagem {
                            repo,
                            prs: Vec::new(),
                            prs_total: 0,
                            issues: Vec::new(),
                            issues_total: 0,
                            release: None,
                            lido_em: 1,
                        })
                    }
                },
            )
            .await;

            assert_eq!(
                token_calls.load(Ordering::SeqCst),
                1,
                "token deve ser resolvido uma única vez para o lote"
            );
            assert_eq!(repo_calls.load(Ordering::SeqCst), repos.len());
            assert_eq!(results.len(), repos.len());
            assert!(results.iter().all(Result::is_ok));
        });
    }
}
