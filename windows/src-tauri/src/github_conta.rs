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
const SO_HUB: &str = "Abra a página de Integrações do Lumen para usar esta ação.";

pub const E_AUSENTE: &str = "O GitHub CLI não está instalado. Instale em https://cli.github.com e clique em Verificar de novo.";
pub const E_DESLOGADO: &str =
    "O GitHub CLI não está logado. Clique em Entrar no GitHub e depois em Verificar de novo.";
pub const E_PRAZO: &str = "O GitHub CLI demorou demais para responder. Tente de novo.";
pub const E_FALHA: &str = "Não foi possível falar com o GitHub CLI.";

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

/// Cache em memória do caminho resolvido do `gh` para evitar `gh --version` repetido.
static GH_PATH_CACHE: Mutex<Option<PathBuf>> = Mutex::new(None);

/// Roda um programa com prazo. Em produção é `Real`; nos testes, um fake sem processo.
pub trait Executor: Sync {
    fn rodar(&self, exe: &Path, args: &[&str], prazo: Duration) -> Result<Saida, ErroExec>;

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
                max_output_bytes: Some(64 * 1024),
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
        Ok(Saida {
            ok: out.status.success(),
            texto,
        })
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
    let had_cache = exec.cached_gh().is_some();
    let exe = localizar(exec, candidatos).ok_or(ErroExec::NaoEncontrado)?;
    match exec.rodar(&exe, args, prazo) {
        Err(ErroExec::NaoEncontrado) if had_cache => {
            exec.invalidate_gh();
            let exe = localizar(exec, candidatos).ok_or(ErroExec::NaoEncontrado)?;
            exec.rodar(&exe, args, prazo)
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
        Err(ErroExec::Prazo) => Err(E_PRAZO.into()),
        Err(ErroExec::NaoEncontrado) => Err(E_AUSENTE.into()),
        Err(ErroExec::Falha) => Err(E_FALHA.into()),
    }
}

// ── A escolha (preferência, sem segredo) ──────────────────────────────────────

#[derive(Default, Serialize, Deserialize, PartialEq, Eq, Debug)]
#[serde(default, rename_all = "camelCase")]
struct Preferencia {
    usar_gh: bool,
}

fn dir() -> PathBuf {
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
    match estado_gh(exec, candidatos)? {
        Gh::Ausente => return Err(E_AUSENTE.into()),
        Gh::Deslogado => return Err(E_DESLOGADO.into()),
        Gh::Logado(_) => {}
    }
    drop(token_do_gh(exec, candidatos)?);
    definir_em(dir, true)?;
    Ok(conta(exec, candidatos, dir, colado))
}

fn hub_ou_ilha(window: &WebviewWindow) -> Result<(), String> {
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

/// Linhas `dono/nome` válidas da saída do `gh repo list`, na ordem, sem repetir.
pub fn repos_da_saida(texto: &str) -> Vec<String> {
    let mut v: Vec<String> = Vec::new();
    for linha in texto.lines().map(str::trim) {
        let mut partes = linha.split('/');
        let ok = matches!((partes.next(), partes.next(), partes.next()), (Some(a), Some(b), None)
            if [a, b].iter().all(|p| !p.is_empty() && p.len() <= 100
                && p.chars().all(|c| c.is_ascii_alphanumeric() || "_.-".contains(c))));
        if ok && !v.iter().any(|r| r.eq_ignore_ascii_case(linha)) {
            v.push(linha.to_string());
        }
    }
    v
}

/// Os repositórios da conta do `gh` (os mais recentes primeiro), para escolher com um clique.
pub fn repos_do_gh(exec: &dyn Executor, candidatos: &[PathBuf]) -> Result<Vec<String>, String> {
    let saida = rodar_gh(
        exec,
        candidatos,
        &[
            "repo",
            "list",
            "--limit",
            "100",
            "--json",
            "nameWithOwner",
            "--jq",
            ".[].nameWithOwner",
        ],
        Duration::from_secs(20),
    )
    .map_err(|e| match e {
        ErroExec::NaoEncontrado => E_AUSENTE,
        ErroExec::Prazo => E_PRAZO,
        ErroExec::Falha => E_FALHA,
    })?;
    if !saida.ok {
        return Err(E_DESLOGADO.into());
    }
    Ok(repos_da_saida(&saida.texto))
}

#[tauri::command]
pub async fn github_conta_repos(window: WebviewWindow) -> Result<Vec<String>, String> {
    crate::window_guard::only_hub_with_error(&window, SO_HUB)?;
    tokio::task::spawn_blocking(|| repos_do_gh(&Real, &candidatos()))
        .await
        .map_err(|_| E_FALHA.to_string())?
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

    #[test]
    fn lista_de_repos_so_aceita_dono_barra_nome() {
        assert_eq!(
            repos_da_saida("a/b\n\nruim\nx/y/z\nA/B\nc-d/e.f_g\n"),
            vec!["a/b".to_string(), "c-d/e.f_g".to_string()]
        );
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
}
