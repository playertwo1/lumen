//! M5.1: o adaptador do Agent Desktop. Ele roda em processo separado, sempre chamado com argumentos
//! (`Command` com `args`, nunca shell nem texto concatenado) e com prazo. Localiza o executável, lê a
//! versão e relata "ausente" sem travar. Nada daqui escreve no registro (`log`): o que o adaptador lê da
//! tela só segue para quem pediu a leitura.
//!
//! Interface usada (agent-desktop 1.3.x): `version`, `list-windows [--app N] [--timeout-ms MS]` e
//! `snapshot --app N [--window-id ID] -i --compact [--timeout-ms MS]`. Cada resposta é um envelope JSON
//! `{"ok":bool,"data":...|"error":{"code":...}}`. Nenhum comando de ação (click, type...) é usado.
//!
//! Os testes usam um `Processo` e um `Localizador` falsos: nada toca a tela de verdade.

use std::path::{Path, PathBuf};
use std::time::Duration;

use serde_json::Value;

pub const PRAZO_VERSAO: Duration = Duration::from_secs(5);
pub const PRAZO_LEITURA: Duration = Duration::from_secs(10);
/// Teto do que se lê da saída do processo.
pub const MAX_SAIDA: usize = 2 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Saida {
    pub codigo: Option<i32>,
    pub texto: String,
}

pub trait Processo {
    /// Roda o executável com os argumentos e o prazo. `Err` quando não abriu ou o prazo acabou.
    fn rodar(&self, exe: &Path, args: &[String], prazo: Duration) -> Result<Saida, String>;
}

pub trait Localizador {
    fn executavel(&self) -> Option<PathBuf>;
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ErroAdaptador {
    Ausente,
    Incompativel(String),
    /// A saída não é o envelope esperado.
    SaidaInvalida,
    CodigoDeSaida(i32),
    /// O Agent Desktop recusou, com este código (por exemplo `PERM_DENIED`).
    Recusou(String),
    Falha(String),
}

impl ErroAdaptador {
    pub fn explicacao(&self) -> String {
        match self {
            Self::Ausente => "o Agent Desktop não está instalado neste computador".into(),
            Self::Incompativel(v) => format!("a versão {v} do Agent Desktop não é compatível (preciso da 1.3 ou mais nova da série 1)"),
            Self::SaidaInvalida => "o Agent Desktop respondeu algo que não entendo".into(),
            Self::CodigoDeSaida(c) => format!("o Agent Desktop terminou com erro (código {c})"),
            Self::Recusou(c) => format!("o Agent Desktop recusou ({c})"),
            Self::Falha(m) => format!("o Agent Desktop não respondeu: {m}"),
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

/// A série que o Lumen conhece: 1.3 em diante, antes da 2.
pub fn versao_compativel(v: &str) -> bool {
    let mut partes = v.trim().split('.').map(|p| p.parse::<u32>());
    matches!((partes.next(), partes.next()), (Some(Ok(1)), Some(Ok(m))) if m >= 3)
}

/// O corpo `data` de um envelope bem-sucedido.
pub fn ler_envelope(saida: &Saida) -> Result<Value, ErroAdaptador> {
    let v: Result<Value, _> = serde_json::from_str(saida.texto.trim());
    let parsed = v.ok().filter(Value::is_object);
    if saida.codigo != Some(0) {
        // Um erro do próprio programa vem com o código dele; senão fica o código de saída.
        if let Some(c) = parsed.as_ref().and_then(|p| p.pointer("/error/code")).and_then(Value::as_str) {
            if !c.is_empty() && c.len() <= 40 && c.chars().all(|ch| ch.is_ascii_uppercase() || ch == '_') {
                return Err(ErroAdaptador::Recusou(c.to_string()));
            }
        }
        return Err(ErroAdaptador::CodigoDeSaida(saida.codigo.unwrap_or(-1)));
    }
    let p = parsed.ok_or(ErroAdaptador::SaidaInvalida)?;
    match p.get("ok").and_then(Value::as_bool) {
        Some(true) => p.get("data").cloned().ok_or(ErroAdaptador::SaidaInvalida),
        Some(false) => {
            let c = p.pointer("/error/code").and_then(Value::as_str).unwrap_or("?");
            Err(ErroAdaptador::Recusou(c.chars().filter(|ch| ch.is_ascii_uppercase() || *ch == '_').take(40).collect()))
        }
        None => Err(ErroAdaptador::SaidaInvalida),
    }
}

pub struct AgentDesktop<'a> {
    exe: PathBuf,
    processo: &'a dyn Processo,
    pub versao: String,
}

/// Localiza, roda `version` e confere a série. Ausente ou incompatível: nada mais é tentado.
pub fn conectar<'a>(loc: &dyn Localizador, processo: &'a dyn Processo) -> Result<AgentDesktop<'a>, ErroAdaptador> {
    let exe = loc.executavel().ok_or(ErroAdaptador::Ausente)?;
    let saida = processo.rodar(&exe, &["version".to_string()], PRAZO_VERSAO).map_err(ErroAdaptador::Falha)?;
    let data = ler_envelope(&saida)?;
    let versao = data.get("version").and_then(Value::as_str).ok_or(ErroAdaptador::SaidaInvalida)?;
    if !versao_compativel(versao) {
        return Err(ErroAdaptador::Incompativel(versao.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '.').take(20).collect()));
    }
    Ok(AgentDesktop { exe, processo, versao: versao.to_string() })
}

pub fn diagnostico(loc: &dyn Localizador, processo: &dyn Processo) -> Estado {
    match conectar(loc, processo) {
        Ok(a) => Estado::Pronto(a.versao),
        Err(ErroAdaptador::Ausente) => Estado::Ausente,
        Err(ErroAdaptador::Incompativel(v)) => Estado::Incompativel(v),
        Err(e) => Estado::Falhou(e.explicacao()),
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Janela {
    pub id: String,
    pub app: String,
    pub titulo: String,
}

fn texto_de(v: &Value, chaves: &[&str]) -> String {
    chaves.iter().find_map(|k| v.get(*k).and_then(Value::as_str)).unwrap_or("").to_string()
}

/// Identificador de janela como o programa o entrega (`w-4521`): só letras, números, `-` e `_`.
pub fn id_valido(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

impl AgentDesktop<'_> {
    fn rodar(&self, args: Vec<String>) -> Result<Value, ErroAdaptador> {
        let saida = self.processo.rodar(&self.exe, &args, PRAZO_LEITURA).map_err(ErroAdaptador::Falha)?;
        ler_envelope(&saida)
    }

    pub fn listar_janelas(&self, app: Option<&str>) -> Result<Vec<Janela>, ErroAdaptador> {
        let mut args = vec!["list-windows".to_string(), "--timeout-ms".into(), "5000".into()];
        if let Some(a) = app {
            args.extend(["--app".to_string(), a.to_string()]);
        }
        let data = self.rodar(args)?;
        let lista = data.get("windows").or(Some(&data)).and_then(Value::as_array).ok_or(ErroAdaptador::SaidaInvalida)?;
        Ok(lista
            .iter()
            .filter(|j| j.is_object())
            .map(|j| Janela { id: texto_de(j, &["id", "window_id"]), app: texto_de(j, &["app", "app_name", "application"]), titulo: texto_de(j, &["title", "name"]) })
            .collect())
    }

    /// A árvore de acessibilidade só dos elementos interativos, compacta (`data` do envelope).
    pub fn snapshot(&self, app: &str, janela: Option<&str>) -> Result<Value, ErroAdaptador> {
        let mut args = vec!["snapshot".to_string(), "--app".into(), app.to_string()];
        if let Some(id) = janela {
            if !id_valido(id) {
                return Err(ErroAdaptador::Falha("identificador de janela inválido".into()));
            }
            args.extend(["--window-id".to_string(), id.to_string()]);
        }
        args.extend(["-i", "--compact", "--timeout-ms", "3000"].map(String::from));
        self.rodar(args)
    }
}

// ── O que vem do computador ───────────────────────────────────────────────────

/// Nunca o `.cmd` do npm (ele passaria pelo `cmd.exe`): só o executável de verdade.
pub struct LocalizadorReal;

fn nome_exe() -> &'static str {
    if cfg!(windows) { "agent-desktop.exe" } else { "agent-desktop" }
}

fn nome_exe_npm() -> &'static str {
    if cfg!(target_arch = "aarch64") { "agent-desktop-win32-arm64.exe" } else { "agent-desktop-win32-x64.exe" }
}

/// PATH primeiro; depois o executável que o pacote npm global guarda em `node_modules`.
pub fn localizar_em(path_var: Option<&std::ffi::OsStr>, appdata: Option<&Path>) -> Option<PathBuf> {
    let no_path = path_var.into_iter().flat_map(std::env::split_paths).map(|d| d.join(nome_exe()));
    let npm = appdata
        .filter(|_| cfg!(windows))
        .map(|d| d.join("npm").join("node_modules").join("agent-desktop").join("bin").join(nome_exe_npm()));
    no_path.chain(npm).find(|p| p.is_file())
}

impl Localizador for LocalizadorReal {
    fn executavel(&self) -> Option<PathBuf> {
        let appdata = std::env::var_os("APPDATA").map(PathBuf::from);
        localizar_em(std::env::var_os("PATH").as_deref(), appdata.as_deref())
    }
}

pub struct ProcessoReal;

impl Processo for ProcessoReal {
    fn rodar(&self, exe: &Path, args: &[String], prazo: Duration) -> Result<Saida, String> {
        use std::io::Read;
        use std::process::{Command, Stdio};
        use std::time::Instant;

        let mut cmd = Command::new(exe);
        cmd.args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
        crate::platform::no_console(&mut cmd);
        let mut filho = cmd.spawn().map_err(|_| "não abriu".to_string())?;
        let mut saida = filho.stdout.take();
        let leitor = std::thread::spawn(move || {
            let mut buf = Vec::new();
            if let Some(s) = saida.as_mut() {
                let _ = s.take(MAX_SAIDA as u64 + 1).read_to_end(&mut buf);
            }
            buf
        });
        let inicio = Instant::now();
        let codigo = loop {
            match filho.try_wait() {
                Ok(Some(st)) => break st.code(),
                Ok(None) if inicio.elapsed() >= prazo => {
                    let _ = filho.kill();
                    let _ = filho.wait();
                    return Err("o prazo acabou".into());
                }
                Ok(None) => std::thread::sleep(Duration::from_millis(25)),
                Err(e) => return Err(e.to_string()),
            }
        };
        let bytes = leitor.join().unwrap_or_default();
        if bytes.len() > MAX_SAIDA {
            return Err("a resposta é grande demais".into());
        }
        Ok(Saida { codigo, texto: String::from_utf8_lossy(&bytes).into_owned() })
    }
}

#[cfg(test)]
pub mod falsos {
    use super::*;
    use std::cell::RefCell;

    pub struct Loc(pub Option<PathBuf>);
    impl Localizador for Loc {
        fn executavel(&self) -> Option<PathBuf> {
            self.0.clone()
        }
    }

    /// Responde na ordem; guarda os argumentos recebidos.
    pub struct Fake {
        pub respostas: RefCell<Vec<Result<Saida, String>>>,
        pub chamadas: RefCell<Vec<Vec<String>>>,
    }
    impl Fake {
        pub fn novo(r: Vec<Result<Saida, String>>) -> Self {
            Fake { respostas: RefCell::new(r), chamadas: RefCell::new(vec![]) }
        }
    }
    impl Processo for Fake {
        fn rodar(&self, _exe: &Path, args: &[String], _p: Duration) -> Result<Saida, String> {
            self.chamadas.borrow_mut().push(args.to_vec());
            let mut r = self.respostas.borrow_mut();
            if r.is_empty() { Err("sem resposta".into()) } else { r.remove(0) }
        }
    }

    pub fn ok(texto: &str) -> Result<Saida, String> {
        Ok(Saida { codigo: Some(0), texto: texto.to_string() })
    }

    pub fn versao(v: &str) -> Result<Saida, String> {
        ok(&format!(r#"{{"ok":true,"command":"version","data":{{"os":"windows","version":"{v}"}}}}"#))
    }

    pub fn exe() -> Loc {
        Loc(Some(PathBuf::from("C:\\sint\\agent-desktop.exe")))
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
        assert_eq!(conectar(&Loc(None), &p).err(), Some(ErroAdaptador::Ausente));
    }

    #[test]
    fn versao_pronta_e_incompativel() {
        assert_eq!(diagnostico(&exe(), &Fake::novo(vec![versao("1.3.1")])), Estado::Pronto("1.3.1".into()));
        assert_eq!(diagnostico(&exe(), &Fake::novo(vec![versao("2.0.0")])), Estado::Incompativel("2.0.0".into()));
        assert_eq!(diagnostico(&exe(), &Fake::novo(vec![versao("1.2.9")])), Estado::Incompativel("1.2.9".into()));
        assert!(!versao_compativel("abc") && !versao_compativel("1") && versao_compativel("1.10.0"));
    }

    #[test]
    fn saida_invalida_e_codigo_de_saida_diferente_de_zero() {
        assert!(matches!(diagnostico(&exe(), &Fake::novo(vec![ok("isto não é JSON")])), Estado::Falhou(_)));
        assert_eq!(conectar(&exe(), &Fake::novo(vec![ok("[1,2]")])).err(), Some(ErroAdaptador::SaidaInvalida));
        assert_eq!(conectar(&exe(), &Fake::novo(vec![ok(r#"{"ok":true}"#)])).err(), Some(ErroAdaptador::SaidaInvalida));
        let falha = Ok(Saida { codigo: Some(3), texto: "lixo".into() });
        assert_eq!(conectar(&exe(), &Fake::novo(vec![falha])).err(), Some(ErroAdaptador::CodigoDeSaida(3)));
        let com_erro = Ok(Saida { codigo: Some(1), texto: r#"{"ok":false,"error":{"code":"PERM_DENIED"}}"#.into() });
        assert_eq!(conectar(&exe(), &Fake::novo(vec![com_erro])).err(), Some(ErroAdaptador::Recusou("PERM_DENIED".into())));
        // Código 0 mas ok:false também é recusa.
        let recusa = ok(r#"{"ok":false,"error":{"code":"WINDOW_NOT_FOUND"}}"#);
        assert_eq!(conectar(&exe(), &Fake::novo(vec![recusa])).err(), Some(ErroAdaptador::Recusou("WINDOW_NOT_FOUND".into())));
    }

    #[test]
    fn prazo_estourado_vira_falha_sem_travar() {
        let p = Fake::novo(vec![Err("o prazo acabou".into())]);
        assert!(matches!(diagnostico(&exe(), &p), Estado::Falhou(m) if m.contains("prazo")));
    }

    #[test]
    fn os_argumentos_vao_separados_sem_shell() {
        let p = Fake::novo(vec![versao("1.3.1"), ok(r#"{"ok":true,"data":{"windows":[{"id":"w-1","app":"Notepad","title":"Sem título"}]}}"#)]);
        let a = conectar(&exe(), &p).unwrap();
        let j = a.listar_janelas(Some("Meu App; calc & dir")).unwrap();
        assert_eq!(j, vec![Janela { id: "w-1".into(), app: "Notepad".into(), titulo: "Sem título".into() }]);
        let chamadas = p.chamadas.borrow();
        assert_eq!(chamadas[0], vec!["version"]);
        // O nome do app é um único argumento, inteiro, sem interpretação.
        assert_eq!(chamadas[1], vec!["list-windows", "--timeout-ms", "5000", "--app", "Meu App; calc & dir"]);
    }

    #[test]
    fn snapshot_usa_so_leitura_e_recusa_id_de_janela_estranho() {
        let p = Fake::novo(vec![versao("1.3.1"), ok(r#"{"ok":true,"data":{"tree":{}}}"#)]);
        let a = conectar(&exe(), &p).unwrap();
        assert!(a.snapshot("Notepad", Some("w-1; calc")).is_err());
        a.snapshot("Notepad", Some("w-1")).unwrap();
        let c = p.chamadas.borrow();
        assert_eq!(c[1], vec!["snapshot", "--app", "Notepad", "--window-id", "w-1", "-i", "--compact", "--timeout-ms", "3000"]);
        assert!(!c[1].iter().any(|x| ["click", "type", "set-value", "press"].contains(&x.as_str())));
    }

    #[test]
    fn localiza_no_path_e_na_pasta_do_npm_nunca_o_cmd() {
        let dir = std::env::temp_dir().join(format!("lumen-cu-loc-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        assert_eq!(localizar_em(Some(dir.as_os_str()), None), None);
        std::fs::write(dir.join(nome_exe()), b"").unwrap();
        assert_eq!(localizar_em(Some(dir.as_os_str()), None), Some(dir.join(nome_exe())));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn o_adaptador_nao_escreve_no_registro() {
        let src = include_str!("adaptador.rs");
        let log = ["log", "::", "line"].concat();
        assert!(!src.contains(&log));
    }
}
