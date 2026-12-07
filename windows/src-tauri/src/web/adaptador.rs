//! M6.1: o adaptador do Agent Browser. Ele roda em processo separado, sempre chamado com argumentos
//! (`Command` com `args`, nunca shell nem texto concatenado) e com prazo, e sai da frente: o navegador só
//! existe durante uma leitura e é fechado no fim (`Sessao` fecha ao ser largada). Nada daqui escreve no
//! registro (`log`): o que o navegador lê só segue para quem pediu a leitura.
//!
//! Perfil: uma pasta própria do app (`navegador-perfil`), nunca o perfil principal do usuário, seus cookies
//! ou senhas salvas. Nenhuma opção que ligue o navegador a um Chrome já aberto (`--auto-connect`, `--cdp`),
//! a estado salvo (`--state`, `--restore`) ou ao cofre de logins (`auth`) é usada.
//!
//! Interface usada (agent-browser 0.42): `--version`; com `--session NOME`: `open URL` (a primeira vez com
//! `--profile PASTA --idle-timeout 2m --max-output N`), `wait --fn EXPRESSÃO --timeout MS`, `get url`,
//! `snapshot --compact --urls` e `close`. `--json` onde a saída é lida por máquina: um envelope
//! `{"success":bool,"data":...,"error":...}`. A página é sempre lida pelo snapshot de acessibilidade.
//!
//! Os testes usam um `Processo` e um `Localizador` falsos (os de `computer_use::adaptador`): nenhum
//! navegador abre e nenhuma rede é tocada.

use std::path::{Path, PathBuf};
use std::time::Duration;

use serde_json::Value;

use crate::computer_use::adaptador::{Localizador, Processo, Saida};

pub const PRAZO_VERSAO: Duration = Duration::from_secs(5);
pub const PRAZO_ABRIR: Duration = Duration::from_secs(25);
pub const PRAZO_ESPERA: Duration = Duration::from_secs(8);
pub const PRAZO_CURTO: Duration = Duration::from_secs(5);
pub const PRAZO_SNAPSHOT: Duration = Duration::from_secs(15);
pub const PRAZO_FECHAR: Duration = Duration::from_secs(8);
/// Um clique, um preenchimento ou a leitura de um campo (M6.4).
pub const PRAZO_ACAO: Duration = Duration::from_secs(15);
/// Um download pelo navegador (M6.5).
pub const PRAZO_DOWNLOAD: Duration = Duration::from_secs(90);
/// A espera por conteúdo que carrega depois, em milissegundos (a do processo é um pouco maior).
pub const ESPERA_CONTEUDO_MS: u32 = 5000;
/// O que se lê do navegador, no máximo (o navegador corta aqui e o adaptador confere).
pub const MAX_PAGINA: usize = 400_000;
pub const SESSAO: &str = "lumen-leitura";
pub const PASTA_PERFIL: &str = "navegador-perfil";
/// A espera por conteúdo: constante, nunca montada com texto da página nem do pedido.
const CONDICAO_CONTEUDO: &str = "document.readyState === 'complete' && !!document.body && document.body.innerText.trim().length > 0";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ErroNavegador {
    /// O Agent Browser não está instalado.
    Ausente,
    Incompativel(String),
    /// O Agent Browser está, mas falta o navegador dele (`agent-browser install`).
    SemNavegador,
    /// O site não respondeu: fora do ar, nome que não existe, conexão recusada.
    SiteForaDoAr,
    /// A página não terminou de abrir no prazo.
    Lento,
    /// O navegador fechou ou travou no meio da leitura.
    Fechou,
    /// A saída não é a esperada.
    SaidaInvalida,
    Falha(String),
}

impl ErroNavegador {
    pub fn explicacao(&self) -> String {
        match self {
            Self::Ausente => "o Agent Browser não está instalado neste computador".into(),
            Self::Incompativel(v) => format!("a versão {v} do Agent Browser não é compatível (preciso da série 0.42 ou mais nova da 0.x)"),
            Self::SemNavegador => "o Agent Browser está instalado, mas falta o navegador dele; o dono precisa rodar \"agent-browser install\"".into(),
            Self::SiteForaDoAr => "o site não respondeu (fora do ar, endereço que não existe ou conexão recusada)".into(),
            Self::Lento => "a página demorou demais para abrir".into(),
            Self::Fechou => "o navegador fechou no meio da leitura".into(),
            Self::SaidaInvalida => "o Agent Browser respondeu algo que não entendo".into(),
            Self::Falha(m) => format!("o Agent Browser não respondeu: {m}"),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Estado {
    Ausente,
    Incompativel(String),
    Pronto(String),
    Falhou(String),
}

/// A série que o Lumen conhece: 0.42 em diante, antes da 1.0.
pub fn versao_compativel(v: &str) -> bool {
    let mut partes = v.trim().split('.').map(|p| p.parse::<u32>());
    matches!((partes.next(), partes.next(), partes.next()), (Some(Ok(0)), Some(Ok(m)), Some(Ok(_))) if m >= 42)
}

/// Do texto de `--version` ("agent-browser 0.42.0"): o último pedaço que parece `x.y.z`.
pub fn versao_da_saida(texto: &str) -> Option<String> {
    texto
        .split_whitespace()
        .rev()
        .find(|p| p.split('.').count() == 3 && p.split('.').all(|n| !n.is_empty() && n.chars().all(|c| c.is_ascii_digit())))
        .map(str::to_string)
}

/// A pasta do perfil só vale se for do próprio app: nunca dentro do Chrome, do Edge ou de outro navegador.
pub fn perfil_valido(p: &Path) -> bool {
    let s = p.to_string_lossy().to_ascii_lowercase().replace('\\', "/");
    p.is_absolute()
        && p.file_name().is_some_and(|n| n == PASTA_PERFIL)
        && !["user data", "/google/", "/chrome", "/microsoft/edge", "/mozilla/", "/brave", "/opera"].iter().any(|r| s.contains(r))
}

pub fn pasta_do_perfil() -> PathBuf {
    crate::platform::local_dir().join(PASTA_PERFIL)
}

// ── O envelope --json ─────────────────────────────────────────────────────────

/// Sinais no texto do erro que o programa devolve; só classifica, nunca repassa o texto.
fn classificar_erro(texto: &str) -> ErroNavegador {
    let t = texto.to_ascii_lowercase();
    let tem = |ps: &[&str]| ps.iter().any(|p| t.contains(p));
    if tem(&["timeout", "timed out", "err_timed_out"]) {
        ErroNavegador::Lento
    } else if tem(&["err_name_not_resolved", "err_connection", "err_internet", "err_address", "err_ssl", "err_cert", "dns", "unreachable"]) {
        ErroNavegador::SiteForaDoAr
    } else if tem(&["executable doesn't exist", "browser not found", "chrome not found", "no browser", "agent-browser install", "failed to launch"]) {
        ErroNavegador::SemNavegador
    } else if tem(&["target closed", "browser has been closed", "browser closed", "disconnected", "connection closed", "tab_gone", "daemon", "no active", "not running", "no page"]) {
        ErroNavegador::Fechou
    } else {
        ErroNavegador::Falha("recusou".into())
    }
}

/// O `data` de um envelope bem-sucedido. Código de saída diferente de zero, `success:false` ou texto que
/// não é o envelope viram erro classificado.
pub fn ler_envelope(saida: &Saida) -> Result<Value, ErroNavegador> {
    let parsed: Option<Value> = serde_json::from_str::<Value>(saida.texto.trim()).ok().filter(Value::is_object);
    let erro_texto = |p: &Option<Value>| -> String {
        p.as_ref()
            .and_then(|v| v.get("error"))
            .map(|e| e.as_str().map(str::to_string).unwrap_or_else(|| e.to_string()))
            .unwrap_or_else(|| saida.texto.chars().take(400).collect())
    };
    if saida.codigo != Some(0) {
        return Err(classificar_erro(&erro_texto(&parsed)));
    }
    let p = parsed.ok_or(ErroNavegador::SaidaInvalida)?;
    let ok = p.get("success").or_else(|| p.get("ok")).and_then(Value::as_bool).ok_or(ErroNavegador::SaidaInvalida)?;
    if !ok {
        return Err(classificar_erro(&erro_texto(&Some(p))));
    }
    Ok(p.get("data").cloned().unwrap_or(Value::Null))
}

// ── A conexão ─────────────────────────────────────────────────────────────────

fn erro_de_execucao(m: String) -> ErroNavegador {
    // O prazo estourado vira "lento"; o resto, falha de execução.
    if m.contains("prazo") { ErroNavegador::Lento } else { ErroNavegador::Falha(m) }
}

/// Referência de elemento do snapshot (`@e12`). Só ela vai ao navegador como seletor: nunca texto da
/// página nem do pedido, que poderia ser lido como opção.
pub fn ref_valida(r: &str) -> bool {
    r.strip_prefix("@e").is_some_and(|n| !n.is_empty() && n.len() <= 6 && n.bytes().all(|b| b.is_ascii_digit()))
}

fn texto_do_dado(d: &Value) -> Option<String> {
    match d {
        Value::String(s) => Some(s.clone()),
        Value::Object(o) => ["value", "text", "attr", "result", "content"].iter().find_map(|k| o.get(*k).and_then(Value::as_str)).map(str::to_string),
        _ => None,
    }
}

/// O resultado de um `batch --json`: uma lista de resultados (solta ou dentro do envelope). Todos
/// precisam ter dado certo; o texto de erro só classifica, nunca é repassado.
fn ler_lote(saida: &Saida) -> Result<(), ErroNavegador> {
    let parsed: Option<Value> = serde_json::from_str::<Value>(saida.texto.trim()).ok();
    let itens = match &parsed {
        Some(Value::Array(a)) => Some(a.clone()),
        Some(v @ Value::Object(_)) => match v.get("data") {
            Some(Value::Array(a)) => Some(a.clone()),
            _ => None,
        },
        _ => None,
    };
    if saida.codigo != Some(0) {
        let texto = parsed.as_ref().map(Value::to_string).unwrap_or_else(|| saida.texto.chars().take(400).collect());
        return Err(classificar_erro(&texto));
    }
    let Some(itens) = itens else {
        // Um objeto de erro (`success:false`) ou outro formato.
        return match parsed {
            Some(v @ Value::Object(_)) => ler_envelope(&Saida { codigo: Some(0), texto: v.to_string() }).map(|_| ()),
            _ => Err(ErroNavegador::SaidaInvalida),
        };
    };
    if itens.is_empty() {
        return Err(ErroNavegador::SaidaInvalida);
    }
    for i in itens {
        let ok = i.get("success").or_else(|| i.get("ok")).and_then(Value::as_bool).ok_or(ErroNavegador::SaidaInvalida)?;
        if !ok {
            let e = i.get("error").map(|e| e.as_str().map(str::to_string).unwrap_or_else(|| e.to_string())).unwrap_or_default();
            return Err(classificar_erro(&e));
        }
    }
    Ok(())
}

pub struct AgentBrowser<'a> {
    exe: PathBuf,
    processo: &'a dyn Processo,
    perfil: PathBuf,
    pub versao: String,
}

/// Localiza, roda `--version` e confere a série. Ausente ou incompatível: nada mais é tentado.
pub fn conectar<'a>(loc: &dyn Localizador, processo: &'a dyn Processo, perfil: &Path) -> Result<AgentBrowser<'a>, ErroNavegador> {
    let exe = loc.executavel().ok_or(ErroNavegador::Ausente)?;
    if !perfil_valido(perfil) {
        return Err(ErroNavegador::Falha("pasta de perfil recusada".into()));
    }
    let saida = processo.rodar(&exe, &["--version".to_string()], PRAZO_VERSAO).map_err(ErroNavegador::Falha)?;
    if saida.codigo != Some(0) {
        return Err(ErroNavegador::Falha("a versão não foi lida".into()));
    }
    let versao = versao_da_saida(&saida.texto).ok_or(ErroNavegador::SaidaInvalida)?;
    if !versao_compativel(&versao) {
        return Err(ErroNavegador::Incompativel(versao.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '.').take(20).collect()));
    }
    Ok(AgentBrowser { exe, processo, perfil: perfil.to_path_buf(), versao })
}

pub fn diagnostico(loc: &dyn Localizador, processo: &dyn Processo) -> Estado {
    match conectar(loc, processo, &pasta_do_perfil()) {
        Ok(a) => Estado::Pronto(a.versao),
        Err(ErroNavegador::Ausente) => Estado::Ausente,
        Err(ErroNavegador::Incompativel(v)) => Estado::Incompativel(v),
        Err(e) => Estado::Falhou(e.explicacao()),
    }
}

/// Uma leitura em andamento: o navegador abre em `abrir` e fecha ao largar a `Sessao`, mesmo se algo falhar.
pub struct Sessao<'a, 'b> {
    nav: &'b AgentBrowser<'a>,
    aberta: bool,
}

impl<'a> AgentBrowser<'a> {
    fn args(&self, resto: &[&str]) -> Vec<String> {
        let mut a = vec!["--session".to_string(), SESSAO.to_string()];
        a.extend(resto.iter().map(|s| s.to_string()));
        a
    }

    fn rodar(&self, args: Vec<String>, prazo: Duration) -> Result<Saida, ErroNavegador> {
        self.processo.rodar(&self.exe, &args, prazo).map_err(erro_de_execucao)
    }

    /// Como `rodar`, com o texto pela entrada padrão do processo (M6.4): o que o dono manda digitar nunca
    /// vai em argumento, que qualquer outro programa do computador consegue ler.
    fn rodar_com_entrada(&self, args: Vec<String>, entrada: &str, prazo: Duration) -> Result<Saida, ErroNavegador> {
        self.processo.rodar_com_entrada(&self.exe, &args, entrada, prazo).map_err(erro_de_execucao)
    }

    pub fn sessao(&self) -> Sessao<'a, '_> {
        Sessao { nav: self, aberta: false }
    }
}

impl Sessao<'_, '_> {
    /// Abre a página no perfil do app. O endereço já foi conferido por `autorizacao::analisar_url`.
    pub fn abrir(&mut self, url: &str) -> Result<(), ErroNavegador> {
        let n = self.nav;
        let perfil = n.perfil.to_string_lossy().into_owned();
        let max = MAX_PAGINA.to_string();
        let args = n.args(&["--profile", &perfil, "--idle-timeout", "2m", "--max-output", &max, "--json", "open", url]);
        self.aberta = true;
        let saida = n.rodar(args, PRAZO_ABRIR)?;
        ler_envelope(&saida).map(|_| ())
    }

    /// O endereço em que a página parou, depois de qualquer redirecionamento.
    pub fn url_atual(&self) -> Result<String, ErroNavegador> {
        let n = self.nav;
        let saida = n.rodar(n.args(&["--json", "get", "url"]), PRAZO_CURTO)?;
        let data = ler_envelope(&saida)?;
        let url = data.get("url").and_then(Value::as_str).or_else(|| data.as_str()).ok_or(ErroNavegador::SaidaInvalida)?;
        if url.is_empty() {
            return Err(ErroNavegador::SaidaInvalida);
        }
        Ok(url.to_string())
    }

    /// Espera pouco, por uma condição (a página tem texto), pelo que carrega depois. `false` quando não
    /// apareceu a tempo: a leitura segue e avisa que pode estar incompleta.
    pub fn esperar_conteudo(&self) -> bool {
        let n = self.nav;
        let ms = ESPERA_CONTEUDO_MS.to_string();
        let args = n.args(&["--json", "wait", "--fn", CONDICAO_CONTEUDO, "--timeout", &ms]);
        n.rodar(args, PRAZO_ESPERA).and_then(|s| ler_envelope(&s)).is_ok()
    }

    /// A árvore de acessibilidade em texto, com os endereços dos links.
    pub fn snapshot(&self) -> Result<String, ErroNavegador> {
        let n = self.nav;
        let saida = n.rodar(n.args(&["snapshot", "--compact", "--urls"]), PRAZO_SNAPSHOT)?;
        if saida.codigo != Some(0) {
            return Err(classificar_erro(&saida.texto));
        }
        if saida.texto.trim().is_empty() {
            return Err(ErroNavegador::SaidaInvalida);
        }
        Ok(saida.texto)
    }

    fn ref_ou_erro(r: &str) -> Result<(), ErroNavegador> {
        if ref_valida(r) { Ok(()) } else { Err(ErroNavegador::Falha("referência de elemento inválida".into())) }
    }

    /// Um atributo do elemento (`type`, `autocomplete`, `name`, `id`...). `None` quando ele não tem.
    pub fn atributo(&self, ref_id: &str, nome: &str) -> Result<Option<String>, ErroNavegador> {
        Self::ref_ou_erro(ref_id)?;
        let n = self.nav;
        let saida = n.rodar(n.args(&["--json", "get", "attr", ref_id, nome]), PRAZO_ACAO)?;
        Ok(texto_do_dado(&ler_envelope(&saida)?).filter(|t| !t.is_empty()))
    }

    /// O valor de um campo de formulário.
    pub fn valor(&self, ref_id: &str) -> Result<Option<String>, ErroNavegador> {
        Self::ref_ou_erro(ref_id)?;
        let n = self.nav;
        let saida = n.rodar(n.args(&["--json", "get", "value", ref_id]), PRAZO_ACAO)?;
        Ok(texto_do_dado(&ler_envelope(&saida)?))
    }

    pub fn clicar(&self, ref_id: &str) -> Result<(), ErroNavegador> {
        Self::ref_ou_erro(ref_id)?;
        let n = self.nav;
        let saida = n.rodar(n.args(&["--json", "click", ref_id]), PRAZO_ACAO)?;
        ler_envelope(&saida).map(|_| ())
    }

    /// Limpa o campo e escreve o texto. O texto vai num `batch` pela entrada padrão (lista JSON de
    /// comandos), nunca em argumento, e a resposta não repete o comando (`--omit-command`).
    pub fn preencher(&self, ref_id: &str, texto: &str) -> Result<(), ErroNavegador> {
        Self::ref_ou_erro(ref_id)?;
        let n = self.nav;
        let entrada = serde_json::to_string(&[["fill", ref_id, texto]]).map_err(|_| ErroNavegador::SaidaInvalida)?;
        let saida = n.rodar_com_entrada(n.args(&["--json", "batch", "--bail", "--omit-command"]), &entrada, PRAZO_ACAO)?;
        ler_lote(&saida)
    }

    /// Clica no elemento que dispara um download e grava o arquivo no destino.
    pub fn baixar(&self, ref_id: &str, destino: &Path) -> Result<(), ErroNavegador> {
        Self::ref_ou_erro(ref_id)?;
        let n = self.nav;
        let d = destino.to_string_lossy().into_owned();
        let saida = n.rodar(n.args(&["--json", "download", ref_id, &d]), PRAZO_DOWNLOAD)?;
        ler_envelope(&saida).map(|_| ())
    }

    /// Fecha o navegador. Sem resposta é só uma falha que não muda nada: ele também fecha sozinho (`--idle-timeout`).
    pub fn fechar(&mut self) {
        if std::mem::take(&mut self.aberta) {
            let n = self.nav;
            let _ = n.rodar(n.args(&["close"]), PRAZO_FECHAR);
        }
    }
}

impl Drop for Sessao<'_, '_> {
    fn drop(&mut self) {
        self.fechar();
    }
}

// ── O que vem do computador ───────────────────────────────────────────────────

/// Nunca o `.cmd` do npm (ele passaria pelo interpretador de comandos): só o executável de verdade.
pub struct LocalizadorReal;

fn nome_exe() -> &'static str {
    if cfg!(windows) { "agent-browser.exe" } else { "agent-browser" }
}

fn nome_exe_npm() -> &'static str {
    if cfg!(target_arch = "aarch64") { "agent-browser-win32-arm64.exe" } else { "agent-browser-win32-x64.exe" }
}

/// PATH primeiro; depois o executável que o pacote npm global guarda em `node_modules`.
pub fn localizar_em(path_var: Option<&std::ffi::OsStr>, appdata: Option<&Path>) -> Option<PathBuf> {
    let no_path = path_var.into_iter().flat_map(std::env::split_paths).map(|d| d.join(nome_exe()));
    let npm = appdata
        .filter(|_| cfg!(windows))
        .map(|d| d.join("npm").join("node_modules").join("agent-browser").join("bin").join(nome_exe_npm()));
    no_path.chain(npm).find(|p| p.is_file())
}

impl Localizador for LocalizadorReal {
    fn executavel(&self) -> Option<PathBuf> {
        let appdata = std::env::var_os("APPDATA").map(PathBuf::from);
        localizar_em(std::env::var_os("PATH").as_deref(), appdata.as_deref())
    }
}

#[cfg(test)]
pub mod falsos {
    pub use crate::computer_use::adaptador::falsos::{ok, Fake, Loc};
    use super::*;

    pub fn exe() -> Loc {
        Loc(Some(PathBuf::from("C:\\sint\\agent-browser.exe")))
    }

    pub fn perfil() -> PathBuf {
        PathBuf::from("C:\\Users\\sintetico\\AppData\\Local\\Coucou").join(PASTA_PERFIL)
    }

    pub fn versao(v: &str) -> Result<Saida, String> {
        ok(&format!("agent-browser {v}\n"))
    }

    pub fn envelope(data: &str) -> Result<Saida, String> {
        ok(&format!(r#"{{"success":true,"data":{data},"error":null}}"#))
    }

    pub fn falha(codigo: i32, msg: &str) -> Result<Saida, String> {
        Ok(Saida { codigo: Some(codigo), texto: format!(r#"{{"success":false,"data":null,"error":"{msg}"}}"#) })
    }
}

#[cfg(test)]
mod tests {
    use super::falsos::*;
    use super::*;

    #[test]
    fn ausente_e_relatado_sem_rodar_nada() {
        let p = Fake::novo(vec![]);
        assert_eq!(diagnostico(&Loc(None), &p), Estado::Ausente);
        assert!(p.chamadas.borrow().is_empty());
        assert_eq!(conectar(&Loc(None), &p, &perfil()).err(), Some(ErroNavegador::Ausente));
    }

    #[test]
    fn versao_pronta_e_incompativel() {
        assert_eq!(diagnostico(&exe(), &Fake::novo(vec![versao("0.42.0")])), Estado::Pronto("0.42.0".into()));
        assert_eq!(diagnostico(&exe(), &Fake::novo(vec![versao("0.50.3")])), Estado::Pronto("0.50.3".into()));
        assert_eq!(diagnostico(&exe(), &Fake::novo(vec![versao("1.0.0")])), Estado::Incompativel("1.0.0".into()));
        assert_eq!(diagnostico(&exe(), &Fake::novo(vec![versao("0.41.9")])), Estado::Incompativel("0.41.9".into()));
        assert!(!versao_compativel("abc") && !versao_compativel("0.42") && versao_compativel("0.100.0"));
        assert_eq!(versao_da_saida("agent-browser 0.42.0\n"), Some("0.42.0".into()));
        assert_eq!(versao_da_saida("sem versão"), None);
    }

    #[test]
    fn saida_invalida_na_versao_e_codigo_diferente_de_zero() {
        assert!(matches!(diagnostico(&exe(), &Fake::novo(vec![ok("isto não é uma versão")])), Estado::Falhou(_)));
        let falha = Ok(Saida { codigo: Some(1), texto: "lixo".into() });
        assert!(matches!(conectar(&exe(), &Fake::novo(vec![falha]), &perfil()).err(), Some(ErroNavegador::Falha(_))));
        assert!(matches!(diagnostico(&exe(), &Fake::novo(vec![Err("o prazo acabou".into())])), Estado::Falhou(m) if m.contains("não respondeu")));
    }

    #[test]
    fn o_envelope_valido_o_invalido_e_o_erro_classificado() {
        assert_eq!(ler_envelope(&envelope(r#"{"url":"https://exemplo.com"}"#).unwrap()).unwrap()["url"], "https://exemplo.com");
        assert_eq!(ler_envelope(&ok("<html>não é envelope</html>").unwrap()), Err(ErroNavegador::SaidaInvalida));
        assert_eq!(ler_envelope(&ok("[1,2]").unwrap()), Err(ErroNavegador::SaidaInvalida));
        assert_eq!(ler_envelope(&ok(r#"{"data":{}}"#).unwrap()), Err(ErroNavegador::SaidaInvalida));
        for (msg, esperado) in [
            ("net::ERR_NAME_NOT_RESOLVED at https://x", ErroNavegador::SiteForaDoAr),
            ("net::ERR_CONNECTION_REFUSED", ErroNavegador::SiteForaDoAr),
            ("Navigation timeout of 30000 ms exceeded", ErroNavegador::Lento),
            ("Target closed", ErroNavegador::Fechou),
            ("Browser has been closed", ErroNavegador::Fechou),
            ("Executable doesn't exist at /x", ErroNavegador::SemNavegador),
        ] {
            assert_eq!(ler_envelope(&falha(1, msg).unwrap()), Err(esperado.clone()), "{msg}");
            // Também com código 0 e success:false.
            assert_eq!(ler_envelope(&falha(0, msg).unwrap()), Err(esperado), "{msg}");
        }
        // Erro desconhecido nunca devolve o texto do programa.
        let e = ler_envelope(&falha(1, "SEGREDO-SINTETICO").unwrap()).unwrap_err();
        assert!(!e.explicacao().contains("SEGREDO"));
    }

    #[test]
    fn os_argumentos_vao_separados_sem_shell_e_so_com_o_perfil_do_app() {
        let url = "https://exemplo.com/a?b=1&c=2; calc & dir";
        let p = Fake::novo(vec![versao("0.42.0"), envelope("{}"), envelope(r#"{"url":"https://exemplo.com/"}"#), envelope("{}"), ok("Page: x\n"), envelope("{}")]);
        let a = conectar(&exe(), &p, &perfil()).unwrap();
        {
            let mut s = a.sessao();
            s.abrir(url).unwrap();
            assert_eq!(s.url_atual().unwrap(), "https://exemplo.com/");
            assert!(s.esperar_conteudo());
            assert_eq!(s.snapshot().unwrap(), "Page: x\n");
        }
        let c = p.chamadas.borrow();
        assert_eq!(c[0], vec!["--version"]);
        let pf = perfil().to_string_lossy().into_owned();
        // O endereço é um único argumento, inteiro, sem interpretação.
        assert_eq!(
            c[1],
            vec!["--session", SESSAO, "--profile", pf.as_str(), "--idle-timeout", "2m", "--max-output", "400000", "--json", "open", url]
        );
        assert_eq!(c[2], vec!["--session", SESSAO, "--json", "get", "url"]);
        assert_eq!(c[3][..5], ["--session", SESSAO, "--json", "wait", "--fn"]);
        assert_eq!(c[4], vec!["--session", SESSAO, "snapshot", "--compact", "--urls"]);
        // A sessão fecha o navegador ao ser largada, mesmo sem ninguém pedir.
        assert_eq!(c[5], vec!["--session", SESSAO, "close"]);
        assert_eq!(c.len(), 6);
        // Nenhuma opção que mexa em perfil, cookie, login ou Chrome já aberto do dono.
        for proibido in ["--auto-connect", "--cdp", "--state", "--restore", "--session-name", "auth", "cookies", "storage", "--headed", "eval", "--allow-file-access", "--extension"] {
            assert!(!c.iter().flatten().any(|x| x == proibido), "{proibido}");
        }
    }

    #[test]
    fn o_perfil_so_vale_na_pasta_do_app() {
        assert!(perfil_valido(&perfil()));
        for ruim in [
            "C:\\Users\\x\\AppData\\Local\\Google\\Chrome\\User Data\\Default",
            "C:\\Users\\x\\AppData\\Local\\Google\\Chrome\\User Data\\navegador-perfil",
            "C:\\Users\\x\\AppData\\Local\\Microsoft\\Edge\\navegador-perfil",
            "navegador-perfil",
            "C:\\Users\\x\\outra-pasta",
        ] {
            assert!(!perfil_valido(Path::new(ruim)), "{ruim}");
        }
        let p = Fake::novo(vec![]);
        let e = conectar(&exe(), &p, Path::new("C:\\Users\\x\\AppData\\Local\\Google\\Chrome\\User Data\\Default")).err();
        assert!(matches!(e, Some(ErroNavegador::Falha(_))));
        assert!(p.chamadas.borrow().is_empty());
    }

    #[test]
    fn navegador_fechado_no_meio_vira_erro_claro_e_o_close_ainda_roda() {
        let p = Fake::novo(vec![versao("0.42.0"), envelope("{}"), falha(1, "Target closed"), envelope("{}")]);
        let a = conectar(&exe(), &p, &perfil()).unwrap();
        {
            let mut s = a.sessao();
            s.abrir("https://exemplo.com/").unwrap();
            assert_eq!(s.url_atual(), Err(ErroNavegador::Fechou));
        }
        let c = p.chamadas.borrow();
        assert_eq!(c.last().unwrap(), &vec!["--session".to_string(), SESSAO.into(), "close".into()]);
    }

    #[test]
    fn site_fora_do_ar_e_prazo_estourado() {
        let p = Fake::novo(vec![versao("0.42.0"), falha(1, "net::ERR_CONNECTION_REFUSED"), envelope("{}"), Err("o prazo acabou".into()), envelope("{}")]);
        let a = conectar(&exe(), &p, &perfil()).unwrap();
        assert_eq!(a.sessao().abrir("https://exemplo.com/"), Err(ErroNavegador::SiteForaDoAr));
        assert_eq!(a.sessao().abrir("https://exemplo.com/"), Err(ErroNavegador::Lento));
    }

    #[test]
    fn conteudo_que_nao_aparece_nao_trava_e_snapshot_vazio_ou_invalido_e_recusado() {
        let p = Fake::novo(vec![versao("0.42.0"), falha(1, "Timeout 5000ms exceeded"), ok("   \n"), Ok(Saida { codigo: Some(1), texto: "boom".into() })]);
        let a = conectar(&exe(), &p, &perfil()).unwrap();
        let s = a.sessao();
        assert!(!s.esperar_conteudo());
        assert_eq!(s.snapshot(), Err(ErroNavegador::SaidaInvalida));
        assert!(matches!(s.snapshot(), Err(ErroNavegador::Falha(_))));
    }

    #[test]
    fn a_sessao_so_fecha_se_chegou_a_abrir() {
        let p = Fake::novo(vec![versao("0.42.0")]);
        let a = conectar(&exe(), &p, &perfil()).unwrap();
        drop(a.sessao());
        assert_eq!(p.chamadas.borrow().len(), 1, "só o --version rodou");
    }

    #[test]
    fn localiza_no_path_e_na_pasta_do_npm_nunca_o_cmd() {
        let dir = std::env::temp_dir().join(format!("lumen-web-loc-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        assert_eq!(localizar_em(Some(dir.as_os_str()), None), None);
        std::fs::write(dir.join(nome_exe()), b"").unwrap();
        assert_eq!(localizar_em(Some(dir.as_os_str()), None), Some(dir.join(nome_exe())));
        std::fs::remove_dir_all(&dir).unwrap();
        assert!(!nome_exe().ends_with(".cmd") && !nome_exe_npm().ends_with(".cmd"));
    }

    #[test]
    fn o_adaptador_nao_escreve_no_registro_nem_chama_shell() {
        let fora = include_str!("adaptador.rs").split("#[cfg(test)]").next().unwrap().to_string();
        let log = ["log", "::", "line"].concat();
        assert!(!fora.contains(&log));
        for shell in ["cmd.exe", "powershell", "\"/c\"", "sh -c", "Command::new(\"cmd"] {
            assert!(!fora.contains(shell), "{shell}");
        }
    }
}
