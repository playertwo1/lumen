// A conta do GitHub pelo GitHub CLI (`gh`) já logado, sem colar token. O Lumen só guarda a escolha
// "usar o gh" (um arquivo de preferência, sem segredo). O token vem de `gh auth token` NA HORA de cada
// uso e nunca é gravado em disco, no Credential Manager nem no registro. O token colado à mão
// (`github-pr-token`, `github-token`) continua valendo como opção avançada.
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Mutex, PoisonError};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, WebviewWindow};

const ARQUIVO: &str = "github-conta.json";
const HOST: &str = "github.com";
const PRAZO_CURTO: Duration = Duration::from_secs(8);
/// O inventário pagina: várias páginas de 100 repositórios podem levar mais que uma leitura curta.
const PRAZO_INVENTARIO: Duration = Duration::from_secs(60);
/// Teto de saída do `gh` na leitura comum, e no inventário (muitas páginas de repositórios).
const TETO_PADRAO: usize = 64 * 1024;
const TETO_INVENTARIO: usize = 4 * 1024 * 1024;
const SO_HUB: &str = "Abra a página de Integrações do Lumen para usar esta ação.";

pub const E_AUSENTE: &str = "O GitHub CLI não está instalado. Instale em https://cli.github.com e clique em Verificar de novo.";
pub const E_DESLOGADO: &str =
    "O GitHub CLI não está logado. Clique em Entrar no GitHub e depois em Verificar de novo.";
pub const E_PRAZO: &str = "O GitHub CLI demorou demais para responder. Tente de novo.";
pub const E_FALHA: &str = "Não foi possível falar com o GitHub CLI.";
pub const E_LIMITE: &str =
    "O GitHub limitou as consultas por agora (limite de API). Tente de novo mais tarde.";

/// O que o processo devolveu. Nunca é registrado em log.
pub struct Saida {
    pub ok: bool,
    pub texto: String,
}

#[derive(Debug, PartialEq, Eq)]
pub enum ErroExec {
    NaoEncontrado,
    Prazo,
    Falha,
}

pub(crate) fn erro_de_exec(e: &ErroExec) -> &'static str {
    match e {
        ErroExec::NaoEncontrado => E_AUSENTE,
        ErroExec::Prazo => E_PRAZO,
        ErroExec::Falha => E_FALHA,
    }
}

/// Cache em memória do caminho resolvido do `gh` para evitar `gh --version` repetido.
static GH_PATH_CACHE: Mutex<Option<PathBuf>> = Mutex::new(None);

/// Roda um programa com prazo. Em produção é `Real`; nos testes, um fake sem processo.
pub trait Executor: Sync {
    fn rodar(&self, exe: &Path, args: &[&str], prazo: Duration) -> Result<Saida, ErroExec>;

    /// Como `rodar`, para a saída grande do inventário (várias páginas). Por padrão, o mesmo `rodar`.
    fn rodar_grande(&self, exe: &Path, args: &[&str], prazo: Duration) -> Result<Saida, ErroExec> {
        self.rodar(exe, args, prazo)
    }

    fn cached_gh(&self) -> Option<PathBuf> {
        None
    }

    fn store_gh(&self, _exe: &Path) {}

    fn invalidate_gh(&self) {}
}

pub struct Real;

impl Executor for Real {
    fn cached_gh(&self) -> Option<PathBuf> {
        GH_PATH_CACHE
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    fn store_gh(&self, exe: &Path) {
        *GH_PATH_CACHE.lock().unwrap_or_else(PoisonError::into_inner) = Some(exe.to_path_buf());
    }

    fn invalidate_gh(&self) {
        *GH_PATH_CACHE.lock().unwrap_or_else(PoisonError::into_inner) = None;
    }

    fn rodar(&self, exe: &Path, args: &[&str], prazo: Duration) -> Result<Saida, ErroExec> {
        self.rodar_com_teto(exe, args, prazo, TETO_PADRAO)
            .map(|(saida, _)| saida)
    }

    /// Saída cortada no teto não é lista completa: vira falha, para o inventário não mentir.
    fn rodar_grande(&self, exe: &Path, args: &[&str], prazo: Duration) -> Result<Saida, ErroExec> {
        let (saida, cortada) = self.rodar_com_teto(exe, args, prazo, TETO_INVENTARIO)?;
        if cortada {
            Err(ErroExec::Falha)
        } else {
            Ok(saida)
        }
    }
}

impl Real {
    /// Roda o `gh` com teto de saída; devolve também se a saída foi cortada.
    fn rodar_com_teto(
        &self,
        exe: &Path,
        args: &[&str],
        prazo: Duration,
        teto: usize,
    ) -> Result<(Saida, bool), ErroExec> {
        use crate::platform::subprocess::{RunOptions, SubprocessError};

        let mut cmd = Command::new(exe);
        cmd.args(args)
            .env("NO_COLOR", "1")
            .env("GH_PROMPT_DISABLED", "1")
            .env("GH_NO_UPDATE_NOTIFIER", "1");
        let out = crate::platform::subprocess::run(
            cmd,
            RunOptions {
                timeout: prazo,
                poll_interval: Duration::from_millis(25),
                stdin: None,
                capture_stderr: true,
                max_output_bytes: Some(teto),
                adopt_job: false,
            },
        )
        .map_err(|e| match e {
            SubprocessError::Spawn(err) if err.kind() == std::io::ErrorKind::NotFound => {
                ErroExec::NaoEncontrado
            }
            SubprocessError::Timeout => ErroExec::Prazo,
            SubprocessError::Spawn(_) | SubprocessError::Wait(_) => ErroExec::Falha,
        })?;
        let mut texto = String::from_utf8_lossy(&out.stdout).into_owned();
        texto.push('\n');
        texto.push_str(&String::from_utf8_lossy(&out.stderr));
        let cortada = out.stdout_truncated;
        Ok((
            Saida {
                ok: out.status.success(),
                texto,
            },
            cortada,
        ))
    }
}

/// Onde procurar o `gh`: o PATH e os lugares comuns do Windows.
pub fn candidatos() -> Vec<PathBuf> {
    let mut v = vec![PathBuf::from("gh")];
    for (base, resto) in [
        ("ProgramFiles", "GitHub CLI/gh.exe"),
        ("ProgramFiles(x86)", "GitHub CLI/gh.exe"),
        ("LOCALAPPDATA", "Programs/GitHub CLI/gh.exe"),
        ("USERPROFILE", "scoop/shims/gh.exe"),
        ("ChocolateyInstall", "bin/gh.exe"),
    ] {
        if let Some(b) = std::env::var_os(base) {
            v.push(PathBuf::from(b).join(resto));
        }
    }
    v
}

/// O primeiro candidato que responde a `gh --version` (reutilizando o cache do executor quando houver).
pub fn localizar(exec: &dyn Executor, candidatos: &[PathBuf]) -> Option<PathBuf> {
    if let Some(cached) = exec.cached_gh() {
        return Some(cached);
    }
    let found = candidatos
        .iter()
        .find(|c| matches!(exec.rodar(c, &["--version"], PRAZO_CURTO), Ok(s) if s.ok))
        .cloned();
    if let Some(ref exe) = found {
        exec.store_gh(exe);
    }
    found
}

fn rodar_gh(
    exec: &dyn Executor,
    candidatos: &[PathBuf],
    args: &[&str],
    prazo: Duration,
) -> Result<Saida, ErroExec> {
    rodar_gh_com(exec, candidatos, args, prazo, false)
}

/// `rodar_gh` com a escolha da saída: `grande` usa o teto do inventário.
pub(crate) fn rodar_gh_com(
    exec: &dyn Executor,
    candidatos: &[PathBuf],
    args: &[&str],
    prazo: Duration,
    grande: bool,
) -> Result<Saida, ErroExec> {
    let chamar = |exe: &Path| {
        if grande {
            exec.rodar_grande(exe, args, prazo)
        } else {
            exec.rodar(exe, args, prazo)
        }
    };
    let had_cache = exec.cached_gh().is_some();
    let exe = localizar(exec, candidatos).ok_or(ErroExec::NaoEncontrado)?;
    match chamar(&exe) {
        Err(ErroExec::NaoEncontrado) if had_cache => {
            exec.invalidate_gh();
            let exe = localizar(exec, candidatos).ok_or(ErroExec::NaoEncontrado)?;
            chamar(&exe)
        }
        other => other,
    }
}

#[derive(Debug, PartialEq, Eq, Clone)]
pub enum Gh {
    Ausente,
    Deslogado,
    Logado(String),
}

fn login_valido(l: &str) -> bool {
    !l.is_empty()
        && l.len() <= 39
        && l.bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
}

/// Tira o login de `gh auth status` (`... account <login> (...)` ou `... as <login> (...)`).
pub fn login_de(texto: &str) -> Option<String> {
    for linha in texto.lines().filter(|l| l.contains("Logged in to")) {
        let palavras: Vec<&str> = linha.split_whitespace().collect();
        for par in palavras.windows(2) {
            if matches!(par[0], "account" | "as") && login_valido(par[1]) {
                return Some(par[1].to_string());
            }
        }
    }
    None
}

pub fn estado_gh(exec: &dyn Executor, candidatos: &[PathBuf]) -> Result<Gh, &'static str> {
    match rodar_gh(
        exec,
        candidatos,
        &["auth", "status", "--hostname", HOST],
        PRAZO_CURTO,
    ) {
        Ok(s) if s.ok => Ok(login_de(&s.texto).map_or(Gh::Deslogado, Gh::Logado)),
        Ok(_) => Ok(Gh::Deslogado),
        Err(ErroExec::Prazo) => Err(E_PRAZO),
        Err(ErroExec::NaoEncontrado) => Ok(Gh::Ausente),
        Err(ErroExec::Falha) => Err(E_FALHA),
    }
}

/// Os formatos de token que o `gh` entrega (OAuth, clássico e fine-grained).
pub fn token_do_gh_valido(t: &str) -> bool {
    ["gho_", "ghp_", "ghu_", "github_pat_"]
        .iter()
        .any(|p| t.starts_with(p))
        && t.len() >= 20
        && t.len() <= 512
        && t.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_')
}

/// `gh auth token`, agora. O valor volta só para quem vai usá-lo e nunca passa por log.
pub fn token_do_gh(exec: &dyn Executor, candidatos: &[PathBuf]) -> Result<String, String> {
    match rodar_gh(
        exec,
        candidatos,
        &["auth", "token", "--hostname", HOST],
        PRAZO_CURTO,
    ) {
        Ok(s) if s.ok => {
            let t = s.texto.trim().to_string();
            if token_do_gh_valido(&t) {
                Ok(t)
            } else {
                Err(E_DESLOGADO.into())
            }
        }
        Ok(_) => Err(E_DESLOGADO.into()),
        Err(e) => Err(erro_de_exec(&e).into()),
    }
}

// ── A escolha (preferência, sem segredo) ──────────────────────────────────────

#[derive(Default, Serialize, Deserialize, PartialEq, Eq, Debug)]
#[serde(default, rename_all = "camelCase")]
struct Preferencia {
    usar_gh: bool,
}

pub(crate) fn dir() -> PathBuf {
    crate::platform::config_dir()
}

pub fn usa_gh_em(dir: &Path) -> bool {
    std::fs::read(dir.join(ARQUIVO))
        .ok()
        .and_then(|b| serde_json::from_slice::<Preferencia>(&b).ok())
        .is_some_and(|p| p.usar_gh)
}

pub fn definir_em(dir: &Path, usar: bool) -> Result<(), String> {
    if !usar {
        let _ = std::fs::remove_file(dir.join(ARQUIVO));
        limpar_caches(dir, None);
        return Ok(());
    }
    let bytes = serde_json::to_vec(&Preferencia { usar_gh: true }).map_err(|e| e.to_string())?;
    crate::tasks::store::write_atomic(&dir.join(ARQUIVO), &bytes)
}

pub fn usa_gh() -> bool {
    usa_gh_em(&dir())
}

/// O token para escrever (PR, comentário): o do `gh` se o dono escolheu o `gh`; senão o colado (`github_pat_`).
/// Síncrono e restrito a este módulo: chamadores assíncronos devem usar `token_escrita_async`.
fn token_escrita() -> Result<String, String> {
    if usa_gh() {
        return token_do_gh(&Real, &candidatos());
    }
    crate::secrets::get(crate::github_drafts::KEY)
        .filter(|t| t.starts_with("github_pat_"))
        .ok_or_else(|| {
            "Conecte o GitHub em Ajustes → Integrações → GitHub, com o botão Conectar com o GitHub."
                .into()
        })
}

async fn rodar_escrita_bloqueante<F>(f: F) -> Result<String, String>
where
    F: FnOnce() -> Result<String, String> + Send + 'static,
{
    tokio::task::spawn_blocking(f)
        .await
        .map_err(|_| E_FALHA.to_string())?
}

/// Versão assíncrona de `token_escrita`: roda o `gh` fora dos workers do Tokio.
pub async fn token_escrita_async() -> Result<String, String> {
    rodar_escrita_bloqueante(token_escrita).await
}

/// O token para ler (vigia, descoberta dos ajudantes, painel GitHub).
/// Quando o `gh` foi escolhido, devolve `Err(...)` se ele estiver ausente, deslogado ou falhar,
/// para que o erro real chegue ao painel. Sem `gh`, devolve `Ok(None)` quando não há token colado.
pub fn token_leitura_resultado_com(
    exec: &dyn Executor,
    candidatos: &[PathBuf],
    dir: &Path,
    colado: Option<String>,
) -> Result<Option<String>, String> {
    if usa_gh_em(dir) {
        return token_do_gh(exec, candidatos).map(Some);
    }
    match colado {
        Some(t) if !t.trim().is_empty() => Ok(Some(t)),
        Some(_) => Err(crate::i18n::t("Invalid API key (401)")),
        None => Ok(None),
    }
}

pub fn token_leitura_resultado() -> Result<Option<String>, String> {
    token_leitura_resultado_com(
        &Real,
        &candidatos(),
        &dir(),
        crate::secrets::get("github-token"),
    )
}

pub async fn token_leitura_resultado_async() -> Result<Option<String>, String> {
    tokio::task::spawn_blocking(token_leitura_resultado)
        .await
        .map_err(|_| E_FALHA.to_string())?
}

/// O token para ler (vigia, descoberta dos ajudantes). O `gh` escolhido vale primeiro; senão o colado.
/// Síncrono e restrito a este módulo: chamadores assíncronos devem usar `token_leitura_async`.
fn token_leitura() -> Option<String> {
    token_leitura_resultado().ok().flatten()
}

async fn rodar_leitura_bloqueante<F>(f: F) -> Option<String>
where
    F: FnOnce() -> Option<String> + Send + 'static,
{
    tokio::task::spawn_blocking(f).await.ok().flatten()
}

/// Versão assíncrona de `token_leitura`: roda o `gh` fora dos workers do Tokio.
pub async fn token_leitura_async() -> Option<String> {
    rodar_leitura_bloqueante(token_leitura).await
}

/// Depois da aprovação, o token continua o mesmo? Com o `gh`: enquanto a escolha continua de pé.
pub fn escrita_mantida(token: &str) -> bool {
    usa_gh() || crate::secrets::get(crate::github_drafts::KEY).as_deref() == Some(token)
}

// ── A tela ────────────────────────────────────────────────────────────────────

#[derive(Serialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Conta {
    /// "gh" (escolhido), "colado" (token digitado) ou "nenhuma".
    pub fonte: &'static str,
    /// "ausente", "deslogado" ou "logado".
    pub gh: &'static str,
    pub login: Option<String>,
    /// Aviso em português simples, se algo deu errado ao olhar o `gh`.
    pub erro: Option<String>,
}

pub fn conta(exec: &dyn Executor, candidatos: &[PathBuf], dir: &Path, colado: bool) -> Conta {
    let (gh, login, erro) = match estado_gh(exec, candidatos) {
        Ok(Gh::Ausente) => ("ausente", None, None),
        Ok(Gh::Deslogado) => ("deslogado", None, None),
        Ok(Gh::Logado(l)) => ("logado", Some(l), None),
        Err(e) => ("deslogado", None, Some(e.to_string())),
    };
    let fonte = if usa_gh_em(dir) {
        "gh"
    } else if colado {
        "colado"
    } else {
        "nenhuma"
    };
    Conta {
        fonte,
        gh,
        login,
        erro,
    }
}

/// "Usar esta conta": confere o login e a entrega do token (sem guardá-lo) e grava só a escolha.
pub fn ativar(
    exec: &dyn Executor,
    candidatos: &[PathBuf],
    dir: &Path,
    colado: bool,
) -> Result<Conta, String> {
    let login = match estado_gh(exec, candidatos)? {
        Gh::Ausente => return Err(E_AUSENTE.into()),
        Gh::Deslogado => return Err(E_DESLOGADO.into()),
        Gh::Logado(l) => l,
    };
    drop(token_do_gh(exec, candidatos)?);
    definir_em(dir, true)?;
    // A conta nova: o cache da conta anterior some já, sem esperar a próxima leitura.
    limpar_caches(dir, Some(&login));
    Ok(conta(exec, candidatos, dir, colado))
}

pub(crate) fn hub_ou_ilha(window: &WebviewWindow) -> Result<(), String> {
    crate::window_guard::only_any(window, &[crate::HUB_LABEL, crate::island::WINDOW_LABEL])
        .map_err(|_| SO_HUB.into())
}

fn colado() -> bool {
    crate::secrets::present(crate::github_drafts::KEY) || crate::secrets::present("github-token")
}

#[tauri::command]
pub async fn github_conta_estado(window: WebviewWindow) -> Result<Conta, String> {
    hub_ou_ilha(&window)?;
    let colado = colado();
    tokio::task::spawn_blocking(move || conta(&Real, &candidatos(), &dir(), colado))
        .await
        .map_err(|_| E_FALHA.to_string())
}

#[tauri::command]
pub async fn github_conta_usar_gh(app: AppHandle, window: WebviewWindow) -> Result<Conta, String> {
    crate::window_guard::only_hub_with_error(&window, SO_HUB)?;
    let colado = colado();
    let r = tokio::task::spawn_blocking(move || ativar(&Real, &candidatos(), &dir(), colado))
        .await
        .map_err(|_| E_FALHA.to_string())??;
    crate::integrations::github_token_changed(&app);
    Ok(r)
}

#[tauri::command]
pub async fn github_conta_desconectar(
    app: AppHandle,
    window: WebviewWindow,
) -> Result<Conta, String> {
    crate::window_guard::only_hub_with_error(&window, SO_HUB)?;
    definir_em(&dir(), false)?;
    crate::integrations::github_token_changed(&app);
    github_conta_estado(window).await
}

// ── O inventário de repositórios (só leitura) ─────────────────────────────────

/// Um repositório da conta: o ID do nó do GitHub (estável entre páginas), o `dono/nome`, o link e a
/// última atualização em ISO 8601.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Repo {
    pub id: String,
    pub name_with_owner: String,
    pub url: String,
    pub updated_at: String,
}

/// Uma página de 100 repositórios; `--paginate` segue o cursor sozinho até o fim.
const QUERY_REPOS: &str = "query($endCursor: String) { viewer { repositories(first: 100, after: $endCursor, affiliations: [OWNER, COLLABORATOR, ORGANIZATION_MEMBER], orderBy: {field: PUSHED_AT, direction: DESC}) { nodes { id nameWithOwner url updatedAt pushedAt } pageInfo { hasNextPage endCursor } } } }";
/// Consulta usada no fallback via token pessoal (também traz `viewer.login`).
const QUERY_REPOS_COM_LOGIN: &str = "query($endCursor: String) { viewer { login repositories(first: 100, after: $endCursor, affiliations: [OWNER, COLLABORATOR, ORGANIZATION_MEMBER], orderBy: {field: PUSHED_AT, direction: DESC}) { nodes { id nameWithOwner url updatedAt pushedAt } pageInfo { hasNextPage endCursor } } } }";
const MAX_PAGINAS_TOKEN: usize = 20;
/// Uma linha JSON por repositório: o `--jq` roda em cada página e as linhas saem em sequência.
const JQ_REPOS: &str =
    ".data.viewer.repositories.nodes[] | {id, nameWithOwner, url, updatedAt: (.pushedAt // .updatedAt)} | tojson";

/// `dono/nome` válido: duas partes com letras, números, `_`, `.` ou `-`, até 100 caracteres cada.
pub(crate) fn nome_valido(nome: &str) -> bool {
    let mut partes = nome.split('/');
    matches!((partes.next(), partes.next(), partes.next()), (Some(a), Some(b), None)
        if [a, b].iter().all(|p| !p.is_empty() && p.len() <= 100
            && p.chars().all(|c| c.is_ascii_alphanumeric() || "_.-".contains(c))))
}

/// Os repositórios de uma saída paginada, na ordem. Páginas sobrepostas repetem IDs: vale o primeiro.
/// Linhas que não são um repositório válido são ignoradas.
pub fn repos_das_paginas(texto: &str) -> Vec<Repo> {
    let mut vistos = std::collections::HashSet::new();
    let mut v = Vec::new();
    for linha in texto.lines().map(str::trim).filter(|l| !l.is_empty()) {
        let Ok(repo) = serde_json::from_str::<Repo>(linha) else {
            continue;
        };
        if repo.id.is_empty() || repo.updated_at.is_empty() || !nome_valido(&repo.name_with_owner) {
            continue;
        }
        if vistos.insert(repo.id.clone()) {
            v.push(repo);
        }
    }
    v
}

/// Por que a API recusou a leitura: limite de uso, login ou outra falha. Nunca mostra o texto do `gh`.
pub(crate) fn erro_da_api(texto: &str) -> &'static str {
    let minusculo = texto.to_ascii_lowercase();
    if minusculo.contains("rate limit") {
        E_LIMITE
    } else if minusculo.contains("401")
        || minusculo.contains("bad credentials")
        || minusculo.contains("not logged")
    {
        E_DESLOGADO
    } else {
        E_FALHA
    }
}

/// Todos os repositórios da conta do `gh` (os mais recentes primeiro), página por página, sem repetir.
fn repos_gh(exec: &dyn Executor, candidatos: &[PathBuf]) -> Result<Vec<Repo>, &'static str> {
    let query = format!("query={QUERY_REPOS}");
    let args = [
        "api",
        "graphql",
        "--paginate",
        "-f",
        query.as_str(),
        "--jq",
        JQ_REPOS,
    ];
    let saida = rodar_gh_com(exec, candidatos, &args, PRAZO_INVENTARIO, true)
        .map_err(|e| erro_de_exec(&e))?;
    if !saida.ok {
        return Err(erro_da_api(&saida.texto));
    }
    Ok(repos_das_paginas(&saida.texto))
}

/// Os nomes `dono/nome` da conta do `gh` (os mais recentes primeiro), para escolher com um clique.
pub fn repos_do_gh(exec: &dyn Executor, candidatos: &[PathBuf]) -> Result<Vec<String>, String> {
    repos_gh(exec, candidatos)
        .map(|repos| repos.into_iter().map(|r| r.name_with_owner).collect())
        .map_err(String::from)
}

/// O cache de UMA conta: os repositórios da última leitura que deu certo e a hora dela (Unix ms).
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CacheRepos {
    login: String,
    lido_em: u64,
    repos: Vec<Repo>,
}

const PREFIXO_CACHE: &str = "github-repos-";

fn nome_cache(login: &str) -> String {
    format!("{PREFIXO_CACHE}{login}.json")
}

fn arquivo_cache(dir: &Path, login: &str) -> PathBuf {
    dir.join(nome_cache(login))
}

fn ler_cache(dir: &Path, login: &str) -> Option<CacheRepos> {
    std::fs::read(arquivo_cache(dir, login))
        .ok()
        .and_then(|b| serde_json::from_slice::<CacheRepos>(&b).ok())
        .filter(|c| c.login == login)
}

/// Escrita atômica, como o resto do projeto. Nada de token aqui: só nomes e datas.
fn gravar_cache(dir: &Path, cache: &CacheRepos) -> Result<(), String> {
    let bytes = serde_json::to_vec(cache).map_err(|e| e.to_string())?;
    crate::tasks::store::write_atomic(&arquivo_cache(dir, &cache.login), &bytes)
}

/// Apaga os caches de todas as contas, menos o de `manter`. Erros são ignorados: é só cache.
fn limpar_caches(dir: &Path, manter: Option<&str>) {
    let Ok(entradas) = std::fs::read_dir(dir) else {
        return;
    };
    let guardado = manter.map(nome_cache);
    for entrada in entradas.flatten() {
        let nome = entrada.file_name().to_string_lossy().into_owned();
        let e_cache = nome.starts_with(PREFIXO_CACHE) && nome.ends_with(".json");
        if e_cache && guardado.as_deref() != Some(nome.as_str()) {
            let _ = std::fs::remove_file(entrada.path());
        }
    }
}

/// O que a tela mostra: os repositórios de uma conta, a hora da leitura e, se a leitura de agora falhou,
/// o aviso de que são dados antigos.
#[derive(Serialize, Debug, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct Inventario {
    /// A conta do `gh` que está valendo; `None` quando não há conta escolhida.
    pub login: Option<String>,
    pub repos: Vec<Repo>,
    /// Unix ms da leitura que vale: a de agora, ou a do cache quando a de agora falhou.
    pub lido_em: Option<u64>,
    /// Verdadeiro quando os repositórios vêm do cache porque a leitura de agora falhou.
    pub antigo: bool,
    /// Por que a leitura de agora falhou, em português simples.
    pub erro: Option<String>,
}

/// O inventário da conta escolhida no `gh`. Sem escolha, vazio. Com a conta, lê tudo; se a leitura
/// falhar, devolve o cache DESTA conta marcado como antigo, ou o erro quando não há cache. O cache de
/// outra conta é apagado aqui, e nunca é devolvido.
pub fn inventario(
    exec: &dyn Executor,
    candidatos: &[PathBuf],
    dir: &Path,
    agora: u64,
) -> Result<Inventario, String> {
    if !usa_gh_em(dir) {
        limpar_caches(dir, None);
        return Ok(Inventario::default());
    }
    // A conta ativa vem da configuração local do `gh`: sem rede, o `gh auth status` diz "token inválido"
    // e apagaria o cache justo quando ele é preciso.
    let login = match rodar_gh(
        exec,
        candidatos,
        &["config", "get", "-h", HOST, "user"],
        PRAZO_CURTO,
    ) {
        Ok(s) if s.ok => s
            .texto
            .lines()
            .next()
            .map(str::trim)
            .filter(|l| login_valido(l))
            .map(String::from),
        Ok(_) => None,
        Err(e) => return Err(erro_de_exec(&e).into()),
    };
    let Some(login) = login else {
        limpar_caches(dir, None);
        return Err(E_DESLOGADO.into());
    };
    limpar_caches(dir, Some(&login));
    match repos_gh(exec, candidatos) {
        Ok(repos) => {
            let cache = CacheRepos {
                login: login.clone(),
                lido_em: agora,
                repos,
            };
            let _ = gravar_cache(dir, &cache);
            Ok(Inventario {
                login: Some(login),
                repos: cache.repos,
                lido_em: Some(agora),
                antigo: false,
                erro: None,
            })
        }
        // Autorização recusada: o que estava guardado não aparece mais.
        Err(erro) if erro == E_DESLOGADO => {
            limpar_caches(dir, None);
            Err(erro.into())
        }
        Err(erro) => match ler_cache(dir, &login) {
            Some(cache) => Ok(Inventario {
                login: Some(login),
                repos: cache.repos,
                lido_em: Some(cache.lido_em),
                antigo: true,
                erro: Some(erro.into()),
            }),
            None => Err(erro.into()),
        },
    }
}

pub(crate) fn agora_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .ok()
        .and_then(|d| u64::try_from(d.as_millis()).ok())
        .unwrap_or(0)
}

#[tauri::command]
pub async fn github_conta_repos(window: WebviewWindow) -> Result<Vec<String>, String> {
    crate::window_guard::only_hub_with_error(&window, SO_HUB)?;
    tokio::task::spawn_blocking(|| repos_do_gh(&Real, &candidatos()))
        .await
        .map_err(|_| E_FALHA.to_string())?
}

/// Página decodificada da consulta GraphQL de repositórios com login e cursor.
pub struct PaginaReposGraphql {
    pub login: Option<String>,
    pub repos: Vec<Repo>,
    pub next_cursor: Option<String>,
}

/// Lê uma página de repositórios + login + cursor da resposta GraphQL HTTP do fallback por token.
pub fn pagina_repos_graphql(root: &serde_json::Value) -> Result<PaginaReposGraphql, &'static str> {
    if root.pointer("/data/viewer").is_none() {
        if let Some(errors) = root.get("errors").and_then(serde_json::Value::as_array) {
            let joined: String = errors
                .iter()
                .filter_map(|e| e.get("message").and_then(serde_json::Value::as_str))
                .collect::<Vec<_>>()
                .join(" ");
            if !joined.is_empty() {
                return Err(erro_da_api(&joined));
            }
        }
        return Err(E_FALHA);
    }
    let login = root
        .pointer("/data/viewer/login")
        .and_then(serde_json::Value::as_str)
        .map(str::trim)
        .filter(|l| login_valido(l))
        .map(String::from);
    let mut repos = Vec::new();
    if let Some(nodes) = root
        .pointer("/data/viewer/repositories/nodes")
        .and_then(serde_json::Value::as_array)
    {
        for node in nodes {
            if let Ok(mut repo) = serde_json::from_value::<Repo>(node.clone()) {
                if let Some(pushed) = node
                    .get("pushedAt")
                    .and_then(serde_json::Value::as_str)
                    .filter(|s| !s.is_empty())
                {
                    repo.updated_at = pushed.to_string();
                }
                if !repo.id.is_empty()
                    && !repo.updated_at.is_empty()
                    && nome_valido(&repo.name_with_owner)
                {
                    repos.push(repo);
                }
            }
        }
    }
    let has_next = root
        .pointer("/data/viewer/repositories/pageInfo/hasNextPage")
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(false);
    let next_cursor = if has_next {
        root.pointer("/data/viewer/repositories/pageInfo/endCursor")
            .and_then(serde_json::Value::as_str)
            .filter(|c| !c.is_empty())
            .map(String::from)
    } else {
        None
    };
    Ok(PaginaReposGraphql {
        login,
        repos,
        next_cursor,
    })
}

const GITHUB_GRAPHQL_URL: &str = "https://api.github.com/graphql";

pub(crate) fn cliente_graphql(prazo: Duration) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(prazo)
        .build()
        .map_err(|_| E_FALHA.to_string())
}

fn erro_de_status_graphql(
    status: reqwest::StatusCode,
    rate_remaining: Option<&str>,
) -> Option<&'static str> {
    match status.as_u16() {
        401 => Some(E_DESLOGADO),
        429 => Some(E_LIMITE),
        403 if rate_remaining == Some("0") => Some(E_LIMITE),
        _ if !status.is_success() => Some(E_FALHA),
        _ => None,
    }
}

async fn post_graphql_em(
    client: &reqwest::Client,
    url: &str,
    token: &str,
    body: &serde_json::Value,
) -> Result<serde_json::Value, String> {
    let resp = client
        .post(url)
        .header("Authorization", format!("Bearer {token}"))
        .header("Content-Type", "application/json")
        .header("User-Agent", "Coucou")
        .json(body)
        .send()
        .await
        .map_err(|e| {
            if e.is_timeout() {
                E_PRAZO.to_string()
            } else {
                E_FALHA.to_string()
            }
        })?;
    let rate_remaining = resp
        .headers()
        .get("x-ratelimit-remaining")
        .and_then(|v| v.to_str().ok());
    if let Some(erro) = erro_de_status_graphql(resp.status(), rate_remaining) {
        return Err(erro.into());
    }
    resp.json().await.map_err(|_| E_FALHA.to_string())
}

pub(crate) async fn post_graphql(
    client: &reqwest::Client,
    token: &str,
    body: &serde_json::Value,
) -> Result<serde_json::Value, String> {
    post_graphql_em(client, GITHUB_GRAPHQL_URL, token, body).await
}

async fn inventario_com_token(token: &str, dir: &Path, agora: u64) -> Result<Inventario, String> {
    inventario_com_token_em(GITHUB_GRAPHQL_URL, token, dir, agora).await
}

async fn inventario_com_token_em(
    url: &str,
    token: &str,
    dir: &Path,
    agora: u64,
) -> Result<Inventario, String> {
    let client = cliente_graphql(PRAZO_INVENTARIO)?;
    let mut cursor: Option<String> = None;
    let mut login: Option<String> = None;
    let mut vistos = std::collections::HashSet::new();
    let mut repos = Vec::new();
    for _ in 0..MAX_PAGINAS_TOKEN {
        let body = serde_json::json!({
            "query": QUERY_REPOS_COM_LOGIN,
            "variables": { "endCursor": cursor }
        });
        let root = match post_graphql_em(&client, url, token, &body).await {
            Ok(root) => root,
            Err(erro) if erro == E_DESLOGADO => {
                limpar_caches(dir, None);
                return Err(erro);
            }
            Err(erro) => return Err(erro),
        };
        let pagina = pagina_repos_graphql(&root).map_err(String::from)?;
        if login.is_none() {
            login = pagina.login;
        }
        for repo in pagina.repos {
            if vistos.insert(repo.id.clone()) {
                repos.push(repo);
            }
        }
        cursor = pagina.next_cursor;
        if cursor.is_none() {
            break;
        }
    }
    let Some(login) = login else {
        limpar_caches(dir, None);
        return Err(E_DESLOGADO.into());
    };
    limpar_caches(dir, Some(&login));
    let cache = CacheRepos {
        login: login.clone(),
        lido_em: agora,
        repos,
    };
    let _ = gravar_cache(dir, &cache);
    Ok(Inventario {
        login: Some(login),
        repos: cache.repos,
        lido_em: Some(agora),
        antigo: false,
        erro: None,
    })
}

/// O inventário da conta para a aba GitHub do painel (leitura; vale no hub e na ilha).
#[tauri::command]
pub async fn github_conta_inventario(window: WebviewWindow) -> Result<Inventario, String> {
    hub_ou_ilha(&window)?;
    let d = dir();
    if usa_gh_em(&d) {
        return tokio::task::spawn_blocking(move || {
            inventario(&Real, &candidatos(), &d, agora_ms())
        })
        .await
        .map_err(|_| E_FALHA.to_string())?;
    }
    let token = token_leitura_resultado_com(
        &Real,
        &candidatos(),
        &d,
        crate::secrets::get("github-token"),
    )?;
    match token {
        Some(t) => inventario_com_token(&t, &d, agora_ms()).await,
        None => {
            limpar_caches(&d, None);
            Ok(Inventario::default())
        }
    }
}

/// "Entrar no GitHub": abre um terminal com `gh auth login --web`; sem o `gh`, abre a página de instalação.
/// Devolve "terminal" ou "instalar".
#[tauri::command]
pub async fn github_conta_entrar(window: WebviewWindow) -> Result<&'static str, String> {
    crate::window_guard::only_hub_with_error(&window, SO_HUB)?;
    tokio::task::spawn_blocking(|| {
        let Some(exe) = localizar(&Real, &candidatos()) else {
            crate::platform::open_url("https://cli.github.com");
            return Ok("instalar");
        };
        let mut cmd = Command::new(exe);
        cmd.args([
            "auth",
            "login",
            "--web",
            "--hostname",
            HOST,
            "--git-protocol",
            "https",
        ]);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0000_0010); // CREATE_NEW_CONSOLE
        }
        cmd.spawn().map_err(|_| E_FALHA.to_string())?;
        Ok("terminal")
    })
    .await
    .map_err(|_| E_FALHA.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::VecDeque;
    use std::sync::Mutex;

    const TOKEN: &str = "gho_SEGREDO0123456789abcdefghijklmnopqr";

    /// gh falso: responde por subcomando e guarda cada chamada.
    struct Fake {
        instalado: bool,
        logado: Option<&'static str>,
        token: &'static str,
        prazo: bool,
        chamadas: Mutex<Vec<String>>,
    }

    fn fake(instalado: bool, logado: Option<&'static str>) -> Fake {
        Fake {
            instalado,
            logado,
            token: TOKEN,
            prazo: false,
            chamadas: Mutex::default(),
        }
    }

    impl Executor for Fake {
        fn rodar(&self, exe: &Path, args: &[&str], _p: Duration) -> Result<Saida, ErroExec> {
            self.chamadas
                .lock()
                .unwrap()
                .push(format!("{} {}", exe.display(), args.join(" ")));
            if !self.instalado {
                return Err(ErroExec::NaoEncontrado);
            }
            if self.prazo && args.first() == Some(&"auth") {
                return Err(ErroExec::Prazo);
            }
            let ok = |t: &str| {
                Ok(Saida {
                    ok: true,
                    texto: t.into(),
                })
            };
            match args {
                ["--version"] => ok("gh version 2.60.0"),
                ["auth", "status", ..] => match self.logado {
                    Some(l) => ok(&format!(
                        "github.com\n  ✓ Logged in to github.com account {l} (keyring)\n"
                    )),
                    None => Ok(Saida {
                        ok: false,
                        texto: "You are not logged into any GitHub hosts.".into(),
                    }),
                },
                ["auth", "token", ..] => match self.logado {
                    Some(_) => ok(&format!("{}\n", self.token)),
                    None => Ok(Saida {
                        ok: false,
                        texto: "no oauth token".into(),
                    }),
                },
                _ => Err(ErroExec::Falha),
            }
        }
    }

    fn cands() -> Vec<PathBuf> {
        vec![PathBuf::from("gh"), PathBuf::from("C:/x/gh.exe")]
    }

    fn pasta(nome: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("lumen-gh-{nome}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        d
    }

    #[test]
    fn gh_ausente() {
        let f = fake(false, None);
        assert_eq!(estado_gh(&f, &cands()), Ok(Gh::Ausente));
        assert_eq!(token_do_gh(&f, &cands()), Err(E_AUSENTE.to_string()));
        let d = pasta("ausente");
        assert!(ativar(&f, &cands(), &d, false).is_err());
        assert!(!usa_gh_em(&d));
        assert_eq!(
            conta(&f, &cands(), &d, false),
            Conta {
                fonte: "nenhuma",
                gh: "ausente",
                login: None,
                erro: None
            }
        );
    }

    #[test]
    fn gh_sem_login() {
        let f = fake(true, None);
        assert_eq!(estado_gh(&f, &cands()), Ok(Gh::Deslogado));
        assert_eq!(token_do_gh(&f, &cands()), Err(E_DESLOGADO.to_string()));
        let d = pasta("deslogado");
        assert_eq!(ativar(&f, &cands(), &d, false).unwrap_err(), E_DESLOGADO);
        assert!(!usa_gh_em(&d));
    }

    #[test]
    fn gh_logado_mostra_o_login_e_grava_so_a_escolha() {
        let f = fake(true, Some("octocat"));
        assert_eq!(estado_gh(&f, &cands()), Ok(Gh::Logado("octocat".into())));
        let d = pasta("logado");
        let c = ativar(&f, &cands(), &d, false).unwrap();
        assert_eq!(
            (c.fonte, c.gh, c.login.as_deref()),
            ("gh", "logado", Some("octocat"))
        );
        assert!(usa_gh_em(&d));
        // O arquivo guarda só a escolha: o token nunca vai a disco.
        for entrada in std::fs::read_dir(&d).unwrap() {
            let texto = std::fs::read_to_string(entrada.unwrap().path()).unwrap();
            assert!(!texto.contains("SEGREDO") && !texto.contains("gho_"));
        }
        // Sem o token em cache: cada uso pergunta de novo ao gh.
        assert_eq!(token_do_gh(&f, &cands()).unwrap(), TOKEN);
        let tokens = f
            .chamadas
            .lock()
            .unwrap()
            .iter()
            .filter(|c| c.contains("auth token"))
            .count();
        assert_eq!(tokens, 2);
        definir_em(&d, false).unwrap();
        assert!(!usa_gh_em(&d));
        assert_eq!(conta(&f, &cands(), &d, true).fonte, "colado");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn erros_nunca_trazem_o_token() {
        let mut f = fake(true, Some("octocat"));
        f.prazo = true;
        let e = token_do_gh(&f, &cands()).unwrap_err();
        assert_eq!(e, E_PRAZO);
        f.prazo = false;
        f.token = "lixo com espaço";
        let e = token_do_gh(&f, &cands()).unwrap_err();
        assert!(!e.contains("lixo"));
    }

    /// Uma linha JSON como a do `--jq` (um repositório por linha).
    fn linha(id: &str, nome: &str) -> String {
        format!(
            r#"{{"id":"{id}","nameWithOwner":"{nome}","url":"https://github.com/{nome}","updatedAt":"2026-12-20T10:00:00Z"}}"#
        )
    }

    fn ok(texto: String) -> (bool, String) {
        (true, texto)
    }

    /// gh falso para o inventário: login trocável e uma fila de respostas para a consulta paginada.
    struct FakeInv {
        login: Mutex<Option<String>>,
        respostas: Mutex<VecDeque<(bool, String)>>,
        chamadas: Mutex<Vec<String>>,
    }

    impl FakeInv {
        fn novo(login: Option<&str>, respostas: Vec<(bool, String)>) -> Self {
            FakeInv {
                login: Mutex::new(login.map(str::to_string)),
                respostas: Mutex::new(respostas.into()),
                chamadas: Mutex::default(),
            }
        }
    }

    impl Executor for FakeInv {
        fn rodar(&self, _exe: &Path, args: &[&str], _p: Duration) -> Result<Saida, ErroExec> {
            self.chamadas.lock().unwrap().push(args.join(" "));
            match args {
                ["--version"] => Ok(Saida {
                    ok: true,
                    texto: "gh version 2.60.0".into(),
                }),
                ["auth", "status", ..] => match self.login.lock().unwrap().clone() {
                    Some(l) => Ok(Saida {
                        ok: true,
                        texto: format!(
                            "github.com\n  ✓ Logged in to github.com account {l} (keyring)\n"
                        ),
                    }),
                    None => Ok(Saida {
                        ok: false,
                        texto: "You are not logged into any GitHub hosts.".into(),
                    }),
                },
                ["config", "get", ..] => {
                    let login = self.login.lock().unwrap().clone();
                    Ok(Saida {
                        ok: login.is_some(),
                        texto: format!("{}\n", login.unwrap_or_default()),
                    })
                }
                ["auth", "token", ..] => Ok(Saida {
                    ok: true,
                    texto: format!("{TOKEN}\n"),
                }),
                ["api", "graphql", ..] => match self.respostas.lock().unwrap().pop_front() {
                    Some((ok, texto)) => Ok(Saida { ok, texto }),
                    None => Err(ErroExec::Falha),
                },
                _ => Err(ErroExec::Falha),
            }
        }
    }

    fn cache_arquivos(d: &Path) -> usize {
        std::fs::read_dir(d)
            .map(|es| {
                es.flatten()
                    .filter(|e| e.file_name().to_string_lossy().starts_with(PREFIXO_CACHE))
                    .count()
            })
            .unwrap_or(0)
    }

    #[test]
    fn linhas_invalidas_e_ids_repetidos_nao_entram() {
        let texto = [
            linha("A", "x/y"),
            "lixo".to_string(),
            linha("", "x/z"),
            linha("B", "x/y/z"),
            linha("C", "ok-1/rep.2"),
            linha("A", "x/y"),
        ]
        .join("\n");
        let ids: Vec<String> = repos_das_paginas(&texto)
            .into_iter()
            .map(|r| r.id)
            .collect();
        assert_eq!(ids, ["A", "C"]);
    }

    #[test]
    fn inventario_junta_paginas_sobrepostas_sem_repetir() {
        // A página 2 começa repetindo o último repositório da página 1 (cursor sobreposto).
        let pagina1 = [linha("N1", "dono/a"), linha("N2", "dono/b")].join("\n");
        let pagina2 = [linha("N2", "dono/b"), linha("N3", "dono/c")].join("\n");
        let exec = FakeInv::novo(Some("octocat"), vec![ok(format!("{pagina1}\n{pagina2}\n"))]);
        let d = pasta("inv-paginas");
        definir_em(&d, true).unwrap();
        let inv = inventario(&exec, &cands(), &d, 1000).unwrap();
        let nomes: Vec<&str> = inv
            .repos
            .iter()
            .map(|r| r.name_with_owner.as_str())
            .collect();
        assert_eq!(nomes, ["dono/a", "dono/b", "dono/c"]);
        assert_eq!(inv.login.as_deref(), Some("octocat"));
        assert_eq!(inv.lido_em, Some(1000));
        assert!(!inv.antigo);
        assert_eq!(inv.erro, None);
        let consulta = exec
            .chamadas
            .lock()
            .unwrap()
            .iter()
            .find(|c| c.contains("graphql"))
            .cloned()
            .unwrap();
        assert!(consulta.contains("--paginate") && consulta.contains("endCursor"));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn limite_de_api_mostra_o_cache_da_mesma_conta_marcado_como_antigo() {
        let d = pasta("inv-limite");
        definir_em(&d, true).unwrap();
        let exec = FakeInv::novo(
            Some("octocat"),
            vec![
                ok(format!("{}\n", linha("N1", "dono/a"))),
                (false, "HTTP 403: API rate limit exceeded for user".into()),
            ],
        );
        let primeira = inventario(&exec, &cands(), &d, 1000).unwrap();
        let depois = inventario(&exec, &cands(), &d, 5000).unwrap();
        assert!(depois.antigo);
        assert_eq!(
            depois.lido_em,
            Some(1000),
            "a hora é a da leitura que deu certo"
        );
        assert_eq!(depois.repos, primeira.repos);
        assert_eq!(depois.erro.as_deref(), Some(E_LIMITE));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn limite_sem_cache_vira_erro_e_nao_mostra_lista_vazia() {
        let d = pasta("inv-limite-sem-cache");
        definir_em(&d, true).unwrap();
        let exec = FakeInv::novo(
            Some("octocat"),
            vec![(false, "API rate limit exceeded".into())],
        );
        assert_eq!(
            inventario(&exec, &cands(), &d, 1000),
            Err(E_LIMITE.to_string())
        );
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn troca_de_conta_apaga_o_cache_da_outra_e_nao_o_devolve() {
        let d = pasta("inv-troca");
        definir_em(&d, true).unwrap();
        let exec = FakeInv::novo(
            Some("alfa"),
            vec![ok(format!("{}\n", linha("A1", "alfa/um")))],
        );
        inventario(&exec, &cands(), &d, 1000).unwrap();
        assert_eq!(cache_arquivos(&d), 1);

        // Trocar de conta (usar a nova) apaga já o cache da conta anterior.
        *exec.login.lock().unwrap() = Some("beta".into());
        ativar(&exec, &cands(), &d, false).unwrap();
        assert_eq!(cache_arquivos(&d), 0);

        // A nova conta, sem leitura que dê certo e sem cache próprio: erro, nunca os dados de "alfa".
        *exec.respostas.lock().unwrap() =
            VecDeque::from([(false, "API rate limit exceeded".into())]);
        assert_eq!(
            inventario(&exec, &cands(), &d, 2000),
            Err(E_LIMITE.to_string())
        );
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn sem_rede_mantem_o_cache_e_token_recusado_apaga() {
        let d = pasta("inv-rede");
        definir_em(&d, true).unwrap();
        let exec = FakeInv::novo(
            Some("octocat"),
            vec![
                ok(format!("{}\n", linha("N1", "dono/a"))),
                (false, "error connecting to api.github.com".into()),
                (false, "HTTP 401: Bad credentials".into()),
            ],
        );
        inventario(&exec, &cands(), &d, 1000).unwrap();
        let sem_rede = inventario(&exec, &cands(), &d, 2000).unwrap();
        assert!(sem_rede.antigo);
        assert_eq!(sem_rede.repos.len(), 1);
        // O `gh auth status` mente sem rede: a conta vem da configuração local.
        assert!(!exec
            .chamadas
            .lock()
            .unwrap()
            .iter()
            .any(|c| c.starts_with("auth status")));
        assert_eq!(
            inventario(&exec, &cands(), &d, 3000),
            Err(E_DESLOGADO.to_string())
        );
        assert_eq!(cache_arquivos(&d), 0);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn desconectar_apaga_todos_os_caches() {
        let d = pasta("inv-desconectar");
        definir_em(&d, true).unwrap();
        let exec = FakeInv::novo(
            Some("alfa"),
            vec![ok(format!("{}\n", linha("A1", "alfa/um")))],
        );
        inventario(&exec, &cands(), &d, 1000).unwrap();
        assert_eq!(cache_arquivos(&d), 1);
        definir_em(&d, false).unwrap();
        assert_eq!(cache_arquivos(&d), 0);
        // Sem conta escolhida, o inventário é vazio e não consulta o gh.
        assert_eq!(
            inventario(&exec, &cands(), &d, 2000),
            Ok(Inventario::default())
        );
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn o_cache_nao_guarda_token_e_fica_so_na_pasta_da_conta() {
        let d = pasta("inv-sem-token");
        definir_em(&d, true).unwrap();
        let exec = FakeInv::novo(
            Some("octocat"),
            vec![ok(format!("{}\n", linha("N1", "dono/a")))],
        );
        inventario(&exec, &cands(), &d, 1000).unwrap();
        for entrada in std::fs::read_dir(&d).unwrap() {
            let texto = std::fs::read_to_string(entrada.unwrap().path()).unwrap();
            assert!(!texto.contains("SEGREDO") && !texto.contains("gho_"));
        }
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn formatos_de_token_do_gh() {
        for t in [
            TOKEN,
            "ghp_abcdefghijklmnopqrstuvwxyz0123456789",
            "github_pat_11ABCDEFG0abcdefghijklmnop_abcdefghijklmnopqrstuvwxyz",
        ] {
            assert!(token_do_gh_valido(t), "{t}");
        }
        for t in [
            "",
            "gho_curto",
            "xoxb-1234567890123456789012345",
            "gho_com espaco 1234567890123456",
            "ghp_a\nb12345678901234567890",
        ] {
            assert!(!token_do_gh_valido(t), "{t}");
        }
    }

    #[test]
    fn login_nos_dois_formatos_do_gh() {
        assert_eq!(
            login_de("✓ Logged in to github.com account octo-cat (keyring)").as_deref(),
            Some("octo-cat")
        );
        assert_eq!(
            login_de("✓ Logged in to github.com as octocat (oauth_token)").as_deref(),
            Some("octocat")
        );
        assert_eq!(login_de("You are not logged in"), None);
    }

    #[test]
    fn o_gh_roda_sem_janela_e_sem_registrar_o_token() {
        let fonte = include_str!("github_conta.rs")
            .split("#[cfg(test)]")
            .next()
            .unwrap();
        assert!(fonte.contains("platform::subprocess::run"));
        assert!(!fonte.contains("log::line"));
        assert!(!fonte.contains("println!") && !fonte.contains("eprintln!"));
        assert!(!fonte.contains("set_password") && !fonte.contains("secrets::set"));
    }

    #[test]
    fn leitura_do_estado_vale_na_ilha_e_mutacao_continua_so_no_hub() {
        assert!(crate::window_guard::check_any_label(
            crate::HUB_LABEL,
            &[crate::HUB_LABEL, crate::island::WINDOW_LABEL]
        )
        .is_ok());
        assert!(crate::window_guard::check_any_label(
            "mochi",
            &[crate::HUB_LABEL, crate::island::WINDOW_LABEL]
        )
        .is_err());
        assert!(crate::window_guard::check_label(crate::HUB_LABEL, crate::HUB_LABEL).is_ok());
        assert!(
            crate::window_guard::check_label(crate::island::WINDOW_LABEL, crate::HUB_LABEL)
                .is_err()
        );
        assert!(crate::window_guard::check_label("mochi", crate::HUB_LABEL).is_err());
    }

    #[test]
    fn token_leitura_resultado_propaga_erro_do_gh_e_silencia_sem_configuracao() {
        let d = pasta("leitura-res");
        let f_deslogado = fake(true, None);
        // Sem gh escolhido e sem token colado: não configurado (Ok(None)).
        assert_eq!(
            token_leitura_resultado_com(&f_deslogado, &cands(), &d, None),
            Ok(None)
        );
        // Token colado em branco devolve erro.
        assert!(
            token_leitura_resultado_com(&f_deslogado, &cands(), &d, Some("   ".into())).is_err()
        );
        // Com gh escolhido mas deslogado: propaga E_DESLOGADO.
        definir_em(&d, true).unwrap();
        assert_eq!(
            token_leitura_resultado_com(&f_deslogado, &cands(), &d, None),
            Err(E_DESLOGADO.to_string())
        );
        let f_ausente = fake(false, None);
        assert_eq!(
            token_leitura_resultado_com(&f_ausente, &cands(), &d, None),
            Err(E_AUSENTE.to_string())
        );
        let f_logado = fake(true, Some("octocat"));
        assert_eq!(
            token_leitura_resultado_com(&f_logado, &cands(), &d, None),
            Ok(Some(TOKEN.to_string()))
        );
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn cache_evita_sondagens_repetidas_de_version_e_invalida_em_nao_encontrado() {
        struct CachedFake {
            inner: Fake,
            cache: Mutex<Option<PathBuf>>,
            missing_cached_once: Mutex<bool>,
        }

        impl Executor for CachedFake {
            fn cached_gh(&self) -> Option<PathBuf> {
                self.cache.lock().unwrap().clone()
            }

            fn store_gh(&self, exe: &Path) {
                *self.cache.lock().unwrap() = Some(exe.to_path_buf());
            }

            fn invalidate_gh(&self) {
                *self.cache.lock().unwrap() = None;
            }

            fn rodar(&self, exe: &Path, args: &[&str], p: Duration) -> Result<Saida, ErroExec> {
                if args != ["--version"] {
                    let mut fail_once = self.missing_cached_once.lock().unwrap();
                    if *fail_once {
                        *fail_once = false;
                        return Err(ErroExec::NaoEncontrado);
                    }
                }
                self.inner.rodar(exe, args, p)
            }
        }

        let exec = CachedFake {
            inner: fake(true, Some("octocat")),
            cache: Mutex::new(None),
            missing_cached_once: Mutex::new(false),
        };

        assert_eq!(token_do_gh(&exec, &cands()), Ok(TOKEN.to_string()));
        assert_eq!(token_do_gh(&exec, &cands()), Ok(TOKEN.to_string()));
        assert_eq!(estado_gh(&exec, &cands()), Ok(Gh::Logado("octocat".into())));

        let version_calls = exec
            .inner
            .chamadas
            .lock()
            .unwrap()
            .iter()
            .filter(|c| c.ends_with(" --version"))
            .count();
        assert_eq!(
            version_calls, 1,
            "gh --version deve rodar só uma vez com cache"
        );

        // Se o binário em cache sumir (NaoEncontrado), invalida e sonda de novo uma vez.
        *exec.missing_cached_once.lock().unwrap() = true;
        assert_eq!(token_do_gh(&exec, &cands()), Ok(TOKEN.to_string()));
        let version_calls_after = exec
            .inner
            .chamadas
            .lock()
            .unwrap()
            .iter()
            .filter(|c| c.ends_with(" --version"))
            .count();
        assert_eq!(version_calls_after, 2);
    }

    #[test]
    fn busca_de_token_lenta_nao_trava_worker_do_tokio() {
        use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
        use std::sync::Arc;
        use std::thread::ThreadId;

        struct SlowFake {
            atraso: Duration,
            thread_id: Arc<Mutex<Option<ThreadId>>>,
        }

        impl Executor for SlowFake {
            fn rodar(
                &self,
                _exe: &Path,
                args: &[&str],
                _prazo: Duration,
            ) -> Result<Saida, ErroExec> {
                match args {
                    ["--version"] => Ok(Saida {
                        ok: true,
                        texto: "gh version 2.60.0".into(),
                    }),
                    ["auth", "token", ..] => {
                        *self.thread_id.lock().unwrap() = Some(std::thread::current().id());
                        std::thread::sleep(self.atraso);
                        Ok(Saida {
                            ok: true,
                            texto: format!("{TOKEN}\n"),
                        })
                    }
                    _ => Err(ErroExec::Falha),
                }
            }
        }

        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_time()
            .build()
            .unwrap();

        rt.block_on(async {
            let worker_id = std::thread::current().id();

            // 1. Escrita (token_escrita_async -> rodar_escrita_bloqueante)
            let ticks_escrita = Arc::new(AtomicUsize::new(0));
            let fim_escrita = Arc::new(AtomicBool::new(false));
            let ticks_ref = Arc::clone(&ticks_escrita);
            let fim_ref = Arc::clone(&fim_escrita);
            let batimento = tokio::spawn(async move {
                while !fim_ref.load(Ordering::Acquire) {
                    tokio::time::sleep(Duration::from_millis(15)).await;
                    ticks_ref.fetch_add(1, Ordering::AcqRel);
                }
            });

            let exec_thread = Arc::new(Mutex::new(None));
            let exec = SlowFake {
                atraso: Duration::from_millis(250),
                thread_id: Arc::clone(&exec_thread),
            };
            let res_escrita = rodar_escrita_bloqueante(move || token_do_gh(&exec, &cands())).await;
            fim_escrita.store(true, Ordering::Release);
            batimento.await.unwrap();

            assert_eq!(res_escrita, Ok(TOKEN.to_string()));
            let thread_escrita = exec_thread.lock().unwrap().expect("gh auth token rodou");
            assert_ne!(
                thread_escrita, worker_id,
                "token_escrita_async deve rodar o gh em thread bloqueante, não no worker do Tokio"
            );
            assert!(
                ticks_escrita.load(Ordering::Acquire) >= 5,
                "batimento concorrente não deve travar durante o gh lento (ticks={})",
                ticks_escrita.load(Ordering::Acquire)
            );

            // 2. Leitura opcional (token_leitura_async -> rodar_leitura_bloqueante)
            let ticks_leitura = Arc::new(AtomicUsize::new(0));
            let fim_leitura = Arc::new(AtomicBool::new(false));
            let ticks_ref = Arc::clone(&ticks_leitura);
            let fim_ref = Arc::clone(&fim_leitura);
            let batimento = tokio::spawn(async move {
                while !fim_ref.load(Ordering::Acquire) {
                    tokio::time::sleep(Duration::from_millis(15)).await;
                    ticks_ref.fetch_add(1, Ordering::AcqRel);
                }
            });

            let exec_thread = Arc::new(Mutex::new(None));
            let exec = SlowFake {
                atraso: Duration::from_millis(250),
                thread_id: Arc::clone(&exec_thread),
            };
            let res_leitura =
                rodar_leitura_bloqueante(move || token_do_gh(&exec, &cands()).ok()).await;
            fim_leitura.store(true, Ordering::Release);
            batimento.await.unwrap();

            assert_eq!(res_leitura, Some(TOKEN.to_string()));
            let thread_leitura = exec_thread.lock().unwrap().expect("gh auth token rodou");
            assert_ne!(
                thread_leitura, worker_id,
                "token_leitura_async deve rodar o gh em thread bloqueante, não no worker do Tokio"
            );
            assert!(
                ticks_leitura.load(Ordering::Acquire) >= 5,
                "batimento concorrente não deve travar durante o gh lento (ticks={})",
                ticks_leitura.load(Ordering::Acquire)
            );
        });
    }

    #[tokio::test]
    async fn join_error_no_spawn_blocking_mapeia_para_e_falha_e_none() {
        let escrita = rodar_escrita_bloqueante(|| -> Result<String, String> {
            panic!("falha simulada na thread bloqueante");
        })
        .await;
        assert_eq!(escrita, Err(E_FALHA.to_string()));

        let leitura = rodar_leitura_bloqueante(|| -> Option<String> {
            panic!("falha simulada na thread bloqueante");
        })
        .await;
        assert_eq!(leitura, None);
    }

    #[test]
    fn chamadores_assincronos_nao_usam_token_sincrono() {
        for (nome, fonte) in [
            ("github_drafts", include_str!("github_drafts.rs")),
            ("ajudantes/mod", include_str!("ajudantes/mod.rs")),
            (
                "ajudantes/descoberta",
                include_str!("ajudantes/descoberta.rs"),
            ),
            ("ajudantes/publicar", include_str!("ajudantes/publicar.rs")),
            ("ajudantes/abrir_pr", include_str!("ajudantes/abrir_pr.rs")),
        ] {
            let codigo = fonte.split("#[cfg(test)]").next().unwrap();
            assert!(
                !codigo.contains("token_escrita("),
                "{nome}.rs chama token_escrita síncrono"
            );
            assert!(
                !codigo.contains("token_leitura("),
                "{nome}.rs chama token_leitura síncrono"
            );
        }
    }

    #[test]
    fn pagina_repos_graphql_extrai_login_repos_e_cursor() {
        let root = serde_json::json!({
            "data": {
                "viewer": {
                    "login": "playertwo1",
                    "repositories": {
                        "pageInfo": { "hasNextPage": true, "endCursor": "cursor-2" },
                        "nodes": [
                            {
                                "id": "R_1",
                                "nameWithOwner": "playertwo1/lumen",
                                "description": "App",
                                "url": "https://github.com/playertwo1/lumen",
                                "isPrivate": false,
                                "isArchived": false,
                                "updatedAt": "2026-12-20T10:00:00Z",
                                "primaryLanguage": { "name": "Rust" }
                            }
                        ]
                    }
                }
            }
        });
        let pagina = pagina_repos_graphql(&root).expect("pagina valida");
        assert_eq!(pagina.login.as_deref(), Some("playertwo1"));
        assert_eq!(pagina.repos.len(), 1);
        assert_eq!(pagina.repos[0].name_with_owner, "playertwo1/lumen");
        assert_eq!(pagina.next_cursor.as_deref(), Some("cursor-2"));
    }

    #[test]
    fn erro_de_exec_mapeia_todas_as_variantes() {
        assert_eq!(erro_de_exec(&ErroExec::NaoEncontrado), E_AUSENTE);
        assert_eq!(erro_de_exec(&ErroExec::Prazo), E_PRAZO);
        assert_eq!(erro_de_exec(&ErroExec::Falha), E_FALHA);
    }

    #[test]
    fn erro_de_status_graphql_classifica_respostas() {
        assert_eq!(
            erro_de_status_graphql(reqwest::StatusCode::UNAUTHORIZED, None),
            Some(E_DESLOGADO)
        );
        assert_eq!(
            erro_de_status_graphql(reqwest::StatusCode::FORBIDDEN, Some("0")),
            Some(E_LIMITE)
        );
        assert_eq!(
            erro_de_status_graphql(reqwest::StatusCode::FORBIDDEN, Some("5")),
            Some(E_FALHA)
        );
        assert_eq!(
            erro_de_status_graphql(reqwest::StatusCode::FORBIDDEN, None),
            Some(E_FALHA)
        );
        assert_eq!(
            erro_de_status_graphql(reqwest::StatusCode::TOO_MANY_REQUESTS, None),
            Some(E_LIMITE)
        );
        assert_eq!(
            erro_de_status_graphql(reqwest::StatusCode::TOO_MANY_REQUESTS, Some("0")),
            Some(E_LIMITE)
        );
        assert_eq!(
            erro_de_status_graphql(reqwest::StatusCode::INTERNAL_SERVER_ERROR, None),
            Some(E_FALHA)
        );
        assert_eq!(
            erro_de_status_graphql(reqwest::StatusCode::OK, Some("0")),
            None
        );
    }

    async fn servidor_http_unico(resposta_raw: &'static str) -> String {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            if let Ok((mut stream, _)) = listener.accept().await {
                let mut buf = [0u8; 4096];
                let _ = stream.read(&mut buf).await;
                let _ = stream.write_all(resposta_raw.as_bytes()).await;
                let _ = stream.shutdown().await;
            }
        });
        format!("http://{addr}/graphql")
    }

    #[tokio::test]
    async fn post_graphql_em_mapeia_status_http_e_cabecalhos() {
        let client = cliente_graphql(Duration::from_secs(5)).unwrap();
        let body = serde_json::json!({ "query": "query { viewer { login } }" });

        let casos: [(&str, Result<serde_json::Value, String>); 6] = [
            (
                "HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                Err(E_DESLOGADO.to_string()),
            ),
            (
                "HTTP/1.1 403 Forbidden\r\nx-ratelimit-remaining: 0\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                Err(E_LIMITE.to_string()),
            ),
            (
                "HTTP/1.1 403 Forbidden\r\nx-ratelimit-remaining: 42\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                Err(E_FALHA.to_string()),
            ),
            (
                "HTTP/1.1 429 Too Many Requests\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                Err(E_LIMITE.to_string()),
            ),
            (
                "HTTP/1.1 500 Internal Server Error\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                Err(E_FALHA.to_string()),
            ),
            (
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 11\r\nConnection: close\r\n\r\n{\"ok\":true}",
                Ok(serde_json::json!({ "ok": true })),
            ),
        ];

        for (raw, esperado) in casos {
            let url = servidor_http_unico(raw).await;
            let res = post_graphql_em(&client, &url, TOKEN, &body).await;
            assert_eq!(res, esperado, "resposta: {raw}");
        }
    }

    #[tokio::test]
    async fn inventario_com_token_limpa_cache_em_http_401() {
        let d = pasta("inv-token-401");
        std::fs::create_dir_all(&d).unwrap();
        gravar_cache(
            &d,
            &CacheRepos {
                login: "octocat".into(),
                lido_em: 1000,
                repos: vec![Repo {
                    id: "R_1".into(),
                    name_with_owner: "octocat/demo".into(),
                    url: "https://github.com/octocat/demo".into(),
                    updated_at: "2026-12-20T10:00:00Z".into(),
                }],
            },
        )
        .unwrap();
        assert_eq!(cache_arquivos(&d), 1);

        let url = servidor_http_unico(
            "HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
        )
        .await;
        let res = inventario_com_token_em(&url, TOKEN, &d, 2000).await;
        assert_eq!(res, Err(E_DESLOGADO.to_string()));
        assert_eq!(cache_arquivos(&d), 0);
        let _ = std::fs::remove_dir_all(&d);
    }
}
