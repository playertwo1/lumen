//! M5.1: o adaptador do Agent Desktop. Ele roda em processo separado, sempre chamado com argumentos
//! (`Command` com `args`, nunca shell nem texto concatenado) e com prazo. Localiza o executável, lê a
//! versão e relata "ausente" sem travar. Nada daqui escreve no registro (`log`): o que o adaptador lê da
//! tela só segue para quem pediu a leitura.
//!
//! O Lumen leva o agent-desktop 1.4.1 (Apache-2.0) no instalador, ao lado do executável, e o usa primeiro;
//! depois procura no PATH e na pasta global do npm. Ainda aceita a 1.3 em diante (série 1).
//!
//! Interface usada (agent-desktop 1.3 em diante, série 1; recomendada a 1.4.1): `version`, `list-windows [--app N] [--timeout-ms MS]` e
//! `snapshot --app N [--window-id ID] [-i] --compact [--timeout-ms MS]`. Cada resposta é um envelope JSON
//! `{"ok":bool,"data":...|"error":{"code":...}}`; da 1.4.0 em diante o envelope (2.7) traz também
//! `disposition.delivery` (no erro e no `data` das ações), que diz se a entrada chegou ao aplicativo. Os comandos de ação (M5.4) são só `click REF`,
//! `set-value REF --stdin` e, quando a acessibilidade não oferece o gesto, `--headed type REF --stdin` e
//! `--headed click REF`; na 1.4.1, antes do `--headed`, `type REF --stdin` sem foco (Edit nativo ou valor
//! vazio, lido de volta pelo programa). Só `agir` os monta, e só `acao.rs` chama `agir`.
//!
//! Os testes usam um `Processo` e um `Localizador` falsos: nada toca a tela de verdade.

use std::path::{Path, PathBuf};
use std::time::Duration;

use serde_json::Value;

pub const PRAZO_VERSAO: Duration = Duration::from_secs(5);
pub const PRAZO_LEITURA: Duration = Duration::from_secs(10);
/// O prazo de uma ação: o programa espera até `PRAZO_ACAO_MS` pelo controle e o processo tem folga.
pub const PRAZO_ACAO_MS: u32 = 8000;
pub const PRAZO_ACAO: Duration = Duration::from_secs(15);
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
    /// Como `rodar`, mas o texto vai pela entrada padrão do processo (M5.4): nunca em argumento, que
    /// qualquer outro programa do computador consegue ler.
    fn rodar_com_entrada(
        &self,
        exe: &Path,
        args: &[String],
        entrada: &str,
        prazo: Duration,
    ) -> Result<Saida, String>;
    /// `true` apenas no processo real do sistema operacional (permite consultas Win32 nativas).
    fn eh_real(&self) -> bool {
        false
    }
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
    /// O Agent Desktop recusou, com este código (por exemplo `PERM_DENIED`) e o que ele disse da entrega.
    Recusou(String, Entrega),
    Falha(String),
}

/// O que a recusa diz sobre a entrega (`error.disposition.delivery`, 1.4.0 em diante).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Entrega {
    /// `not_delivered`: nada chegou ao aplicativo; tentar de outro jeito não duplica nada.
    NaoEntregue,
    /// `delivery_uncertain`, `delivered_unverified` ou `delivered_verified`: pode ter chegado.
    PodeTerChegado,
    /// Sem `disposition` (1.3.x) ou com um valor que o Lumen não conhece.
    Desconhecida,
}

impl Entrega {
    fn de(v: Option<&Value>) -> Self {
        match v
            .and_then(|d| d.pointer("/disposition/delivery"))
            .and_then(Value::as_str)
        {
            Some("not_delivered") => Entrega::NaoEntregue,
            Some("delivery_uncertain" | "delivered_unverified" | "delivered_verified") => {
                Entrega::PodeTerChegado
            }
            _ => Entrega::Desconhecida,
        }
    }
}

impl ErroAdaptador {
    pub fn explicacao(&self) -> String {
        match self {
            Self::Ausente => "o Agent Desktop não está instalado neste computador".into(),
            Self::Incompativel(v) => format!("a versão {v} do Agent Desktop não é compatível (preciso da 1.3 ou mais nova da série 1)"),
            Self::SaidaInvalida => "o Agent Desktop respondeu algo que não entendo".into(),
            Self::CodigoDeSaida(c) => format!("o Agent Desktop terminou com erro (código {c})"),
            Self::Recusou(c, _) => match c.as_str() {
                "TREE_TOO_LARGE" => "a janela tem controles demais para ler de uma vez".into(),
                "TEXT_DROPPED" => "parte do texto não chegou ao campo".into(),
                _ => format!("o Agent Desktop recusou ({c})"),
            },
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

/// A 1.4.1 digita sem foco no Windows (`type` sem `--headed`, lido de volta pelo programa).
pub fn digita_sem_foco(v: &str) -> bool {
    let mut partes = v.trim().split('.').map(|p| p.parse::<u32>().ok());
    match (
        partes.next().flatten(),
        partes.next().flatten(),
        partes.next().flatten().unwrap_or(0),
    ) {
        (Some(1), Some(m), p) => m > 4 || (m == 4 && p >= 1),
        _ => false,
    }
}

/// O programa leu o efeito da ação de volta (`data.disposition.delivery = delivered_verified`, 1.4.0 em diante).
pub fn efeito_lido_pelo_programa(data: &Value) -> bool {
    data.pointer("/disposition/delivery")
        .and_then(Value::as_str)
        == Some("delivered_verified")
}

/// O corpo `data` de um envelope bem-sucedido.
pub fn ler_envelope(saida: &Saida) -> Result<Value, ErroAdaptador> {
    let v: Result<Value, _> = serde_json::from_str(saida.texto.trim());
    let parsed = v.ok().filter(Value::is_object);
    if saida.codigo != Some(0) {
        // Um erro do próprio programa vem com o código dele; senão fica o código de saída.
        if let Some(c) = parsed
            .as_ref()
            .and_then(|p| p.pointer("/error/code"))
            .and_then(Value::as_str)
        {
            if !c.is_empty()
                && c.len() <= 40
                && c.chars().all(|ch| ch.is_ascii_uppercase() || ch == '_')
            {
                return Err(ErroAdaptador::Recusou(
                    c.to_string(),
                    Entrega::de(parsed.as_ref().and_then(|p| p.get("error"))),
                ));
            }
        }
        return Err(ErroAdaptador::CodigoDeSaida(saida.codigo.unwrap_or(-1)));
    }
    let p = parsed.ok_or(ErroAdaptador::SaidaInvalida)?;
    match p.get("ok").and_then(Value::as_bool) {
        Some(true) => p.get("data").cloned().ok_or(ErroAdaptador::SaidaInvalida),
        Some(false) => {
            let c = p
                .pointer("/error/code")
                .and_then(Value::as_str)
                .unwrap_or("?");
            let entrega = Entrega::de(p.get("error"));
            Err(ErroAdaptador::Recusou(
                c.chars()
                    .filter(|ch| ch.is_ascii_uppercase() || *ch == '_')
                    .take(40)
                    .collect(),
                entrega,
            ))
        }
        None => Err(ErroAdaptador::SaidaInvalida),
    }
}

/// O gesto de uma ação (M5.4). O texto fica aqui só em memória: nunca em argumento nem em registro.
#[derive(Clone, PartialEq, Eq)]
pub enum Gesto {
    Clicar,
    /// Escrever o valor direto pela acessibilidade (padrão Value do UI Automation).
    DefinirValor(String),
    /// Teclas reais (`--headed`): só quando o controle não aceita o valor.
    Digitar(String),
}

// Nunca imprime o texto: nem por engano em `{:?}`.
impl std::fmt::Debug for Gesto {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Gesto::Clicar => f.write_str("Clicar"),
            Gesto::DefinirValor(_) => f.write_str("DefinirValor(..)"),
            Gesto::Digitar(_) => f.write_str("Digitar(..)"),
        }
    }
}

/// Referência como o programa a entrega (`@s8f3k2p9:e5`): só letras, números, `@`, `:` e `_`/`-`.
pub fn ref_valida(r: &str) -> bool {
    r.starts_with('@')
        && r.len() <= 64
        && r.chars()
            .skip(1)
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, ':' | '_' | '-'))
}

/// Teclas soltas permitidas em `press` (lista fechada; nada de Alt, Win nem teclas de sistema).
const TECLAS_SOLTAS: [&str; 17] = [
    "Enter",
    "Tab",
    "Escape",
    "Backspace",
    "Delete",
    "Space",
    "Home",
    "End",
    "PageUp",
    "PageDown",
    "Up",
    "Down",
    "Left",
    "Right",
    "F2",
    "F5",
    "F3",
];
/// Letras permitidas com Ctrl (copiar, colar, salvar, abrir, novo, buscar, desfazer...). Sem W, Q, P.
const LETRAS_CTRL: [char; 11] = ['A', 'C', 'F', 'N', 'O', 'S', 'V', 'X', 'Y', 'Z', 'H'];
/// Teclas de navegação que aceitam Shift para selecionar.
const TECLAS_SHIFT: [&str; 7] = ["Tab", "Home", "End", "Up", "Down", "Left", "Right"];

/// Forma canônica de uma tecla ou atalho para `press`, só da lista fechada acima; `None` se fora dela.
/// O risco da ferramenta é fixo no registro; esta lista limita o que o modelo consegue enviar.
pub fn tecla_canonica(t: &str) -> Option<String> {
    let partes: Vec<&str> = t.trim().split('+').collect();
    let acha =
        |lista: &[&'static str], p: &str| lista.iter().find(|k| k.eq_ignore_ascii_case(p)).copied();
    match partes.as_slice() {
        [k] => acha(&TECLAS_SOLTAS, k).map(String::from),
        [m, k] if m.eq_ignore_ascii_case("ctrl") && k.chars().count() == 1 => {
            let c = k.chars().next()?.to_ascii_uppercase();
            LETRAS_CTRL.contains(&c).then(|| format!("Ctrl+{c}"))
        }
        [m, k] if m.eq_ignore_ascii_case("shift") => {
            acha(&TECLAS_SHIFT, k).map(|k| format!("Shift+{k}"))
        }
        [m1, m2, k]
            if m1.eq_ignore_ascii_case("ctrl")
                && m2.eq_ignore_ascii_case("shift")
                && k.chars().count() == 1 =>
        {
            let c = k.chars().next()?.to_ascii_uppercase();
            matches!(c, 'N' | 'S' | 'Z').then(|| format!("Ctrl+Shift+{c}"))
        }
        _ => None,
    }
}

pub fn tecla_valida(t: &str) -> bool {
    tecla_canonica(t).is_some()
}

pub struct AgentDesktop<'a> {
    exe: PathBuf,
    processo: &'a dyn Processo,
    pub versao: String,
}

/// Localiza, roda `version` e confere a série. Ausente ou incompatível: nada mais é tentado.
pub fn conectar<'a>(
    loc: &dyn Localizador,
    processo: &'a dyn Processo,
) -> Result<AgentDesktop<'a>, ErroAdaptador> {
    let exe = loc.executavel().ok_or(ErroAdaptador::Ausente)?;
    let saida = processo
        .rodar(&exe, &["version".to_string()], PRAZO_VERSAO)
        .map_err(ErroAdaptador::Falha)?;
    let data = ler_envelope(&saida)?;
    let versao = data
        .get("version")
        .and_then(Value::as_str)
        .ok_or(ErroAdaptador::SaidaInvalida)?;
    if !versao_compativel(versao) {
        return Err(ErroAdaptador::Incompativel(
            versao
                .chars()
                .filter(|c| c.is_ascii_alphanumeric() || *c == '.')
                .take(20)
                .collect(),
        ));
    }
    Ok(AgentDesktop {
        exe,
        processo,
        versao: versao.to_string(),
    })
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
    /// M5.5: o que o programa informar sobre a janela; o que ele não disser fica no valor neutro.
    pub minimizada: bool,
    /// `None` quando o programa não diz se a janela tem o foco.
    pub em_foco: Option<bool>,
    /// Processo elevado (administrador), quando o programa informa.
    pub elevada: bool,
    /// PID do processo dono da janela, quando o `agent-desktop` informa.
    pub pid: Option<u32>,
    /// Identificador estável da instância do processo (`windows-proc-v1:...`), quando informado.
    pub process_instance: Option<String>,
}

fn texto_de(v: &Value, chaves: &[&str]) -> String {
    chaves
        .iter()
        .find_map(|k| v.get(*k).and_then(Value::as_str))
        .unwrap_or("")
        .to_string()
}

fn texto_opcional_de(v: &Value, chaves: &[&str]) -> Option<String> {
    chaves.iter().find_map(|k| {
        v.get(*k)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
    })
}

fn u32_de(v: &Value, chaves: &[&str]) -> Option<u32> {
    chaves.iter().find_map(|k| {
        v.get(*k)
            .and_then(Value::as_u64)
            .and_then(|n| u32::try_from(n).ok())
            .filter(|&n| n > 0)
    })
}

fn booleano_de(v: &Value, chaves: &[&str]) -> Option<bool> {
    chaves
        .iter()
        .find_map(|k| v.get(*k).and_then(Value::as_bool))
}

/// Identificador de janela como o programa o entrega (`w-4521`): só letras, números, `-` e `_`.
pub fn id_valido(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

impl AgentDesktop<'_> {
    pub(crate) fn usa_processo_real(&self) -> bool {
        self.processo.eh_real()
    }

    fn rodar(&self, args: Vec<String>) -> Result<Value, ErroAdaptador> {
        let saida = self
            .processo
            .rodar(&self.exe, &args, PRAZO_LEITURA)
            .map_err(ErroAdaptador::Falha)?;
        ler_envelope(&saida)
    }

    pub fn listar_janelas(&self, app: Option<&str>) -> Result<Vec<Janela>, ErroAdaptador> {
        let mut args = vec![
            "list-windows".to_string(),
            "--timeout-ms".into(),
            "5000".into(),
        ];
        if let Some(a) = app {
            args.extend(["--app".to_string(), a.to_string()]);
        }
        let data = self.rodar(args)?;
        let lista = data
            .get("windows")
            .or(Some(&data))
            .and_then(Value::as_array)
            .ok_or(ErroAdaptador::SaidaInvalida)?;
        Ok(lista
            .iter()
            .filter(|j| j.is_object())
            .map(|j| Janela {
                id: texto_de(j, &["id", "window_id"]),
                app: texto_de(j, &["app", "app_name", "application"]),
                titulo: texto_de(j, &["title", "name"]),
                minimizada: booleano_de(j, &["minimized", "is_minimized"]) == Some(true)
                    || texto_de(j, &["state"]).eq_ignore_ascii_case("minimized"),
                em_foco: booleano_de(j, &["focused", "is_focused", "foreground"]),
                elevada: booleano_de(j, &["elevated", "is_elevated", "admin"]) == Some(true)
                    || matches!(
                        texto_de(j, &["integrity", "integrity_level"])
                            .to_ascii_lowercase()
                            .as_str(),
                        "high" | "system"
                    ),
                pid: u32_de(j, &["pid", "process_id"]),
                process_instance: texto_opcional_de(j, &["process_instance", "processInstance"]),
            })
            .collect())
    }

    /// A árvore de acessibilidade só dos elementos interativos, compacta (`data` do envelope).
    pub fn snapshot(&self, app: &str, janela: Option<&str>) -> Result<Value, ErroAdaptador> {
        self.snapshot_com(app, janela, 3000, true)
    }

    /// Como `snapshot`, com o prazo de observação e a opção de ler também o texto que não é controle
    /// (`interativo = false`), que a M5.4 usa para conferir o efeito de uma ação.
    pub fn snapshot_com(
        &self,
        app: &str,
        janela: Option<&str>,
        prazo_ms: u32,
        interativo: bool,
    ) -> Result<Value, ErroAdaptador> {
        let mut args = vec!["snapshot".to_string(), "--app".into(), app.to_string()];
        if let Some(id) = janela {
            if !id_valido(id) {
                return Err(ErroAdaptador::Falha(
                    "identificador de janela inválido".into(),
                ));
            }
            args.extend(["--window-id".to_string(), id.to_string()]);
        }
        if interativo {
            args.push("-i".into());
        }
        args.extend([
            "--compact".to_string(),
            "--timeout-ms".into(),
            prazo_ms.to_string(),
        ]);
        self.rodar(args)
    }

    /// M5.4: uma ação sobre um controle já identificado numa leitura recente. Sempre `Command` com
    /// argumentos; o texto vai pela entrada padrão, nunca em argumento. `fisico` liga o `--headed`
    /// (mouse e teclado reais): só quando a acessibilidade não oferece o gesto.
    pub fn agir(&self, ref_id: &str, gesto: &Gesto, fisico: bool) -> Result<Value, ErroAdaptador> {
        if !ref_valida(ref_id) {
            return Err(ErroAdaptador::Falha(
                "referência de controle inválida".into(),
            ));
        }
        let mut args: Vec<String> = Vec::new();
        if fisico {
            args.push("--headed".into());
        }
        let entrada = match gesto {
            Gesto::Clicar => {
                args.extend(["click".to_string(), ref_id.to_string()]);
                None
            }
            Gesto::DefinirValor(t) => {
                args.extend([
                    "set-value".to_string(),
                    ref_id.to_string(),
                    "--stdin".into(),
                ]);
                Some(t.as_str())
            }
            Gesto::Digitar(t) => {
                args.extend(["type".to_string(), ref_id.to_string(), "--stdin".into()]);
                Some(t.as_str())
            }
        };
        args.extend(["--timeout-ms".to_string(), PRAZO_ACAO_MS.to_string()]);
        let saida = match entrada {
            Some(t) => self
                .processo
                .rodar_com_entrada(&self.exe, &args, t, PRAZO_ACAO),
            None => self.processo.rodar(&self.exe, &args, PRAZO_ACAO),
        }
        .map_err(ErroAdaptador::Falha)?;
        ler_envelope(&saida)
    }

    /// Restaura uma janela minimizada pelo identificador (`--headed restore --window-id ID`).
    pub fn restaurar_janela(&self, janela_id: &str) -> Result<Value, ErroAdaptador> {
        if !id_valido(janela_id) {
            return Err(ErroAdaptador::Falha(
                "identificador de janela inválido".into(),
            ));
        }
        self.rodar(vec![
            "--headed".into(),
            "restore".into(),
            "--window-id".into(),
            janela_id.to_string(),
            "--timeout-ms".into(),
            "5000".into(),
        ])
    }

    /// Traz a janela alvo para frente (`--headed focus-window --window-id ID`).
    pub fn focar_janela(&self, janela_id: &str) -> Result<Value, ErroAdaptador> {
        if !id_valido(janela_id) {
            return Err(ErroAdaptador::Falha(
                "identificador de janela inválido".into(),
            ));
        }
        self.rodar(vec![
            "--headed".into(),
            "focus-window".into(),
            "--window-id".into(),
            janela_id.to_string(),
            "--timeout-ms".into(),
            "5000".into(),
        ])
    }

    /// Envia uma tecla ou atalho (`Enter`, `Ctrl+S`, `Ctrl+N`, `Ctrl+A`) para o aplicativo/janela.
    pub fn pressionar(
        &self,
        app: &str,
        janela: Option<&str>,
        tecla: &str,
        fisico: bool,
    ) -> Result<Value, ErroAdaptador> {
        if !tecla_valida(tecla) {
            return Err(ErroAdaptador::Falha("tecla inválida".into()));
        }
        let mut args: Vec<String> = Vec::new();
        if fisico {
            args.push("--headed".into());
        }
        args.extend([
            "press".to_string(),
            tecla.to_string(),
            "--app".into(),
            app.to_string(),
        ]);
        if let Some(id) = janela {
            if !id_valido(id) {
                return Err(ErroAdaptador::Falha(
                    "identificador de janela inválido".into(),
                ));
            }
            args.extend(["--window-id".to_string(), id.to_string()]);
        }
        args.extend(["--timeout-ms".to_string(), PRAZO_ACAO_MS.to_string()]);
        let saida = self
            .processo
            .rodar(&self.exe, &args, PRAZO_ACAO)
            .map_err(ErroAdaptador::Falha)?;
        ler_envelope(&saida)
    }
}

// ── O que vem do computador ───────────────────────────────────────────────────

/// Nunca o `.cmd` do npm (ele passaria pelo `cmd.exe`): só o executável de verdade.
pub struct LocalizadorReal;

fn nome_exe() -> &'static str {
    if cfg!(windows) {
        "agent-desktop.exe"
    } else {
        "agent-desktop"
    }
}

fn nome_exe_npm() -> &'static str {
    if cfg!(target_arch = "aarch64") {
        "agent-desktop-win32-arm64.exe"
    } else {
        "agent-desktop-win32-x64.exe"
    }
}

/// Ordem: a cópia embutida na pasta do executável do Lumen (`app_dir`, onde o instalador a deixa);
/// em modo dev (`target/debug`), a cópia baixada em `target/release`; depois o PATH; por fim o
/// executável que o pacote npm global guarda em `node_modules`.
pub fn localizar_em(
    app_dir: Option<&Path>,
    path_var: Option<&std::ffi::OsStr>,
    appdata: Option<&Path>,
) -> Option<PathBuf> {
    let embutido = app_dir.map(|d| d.join(nome_exe()));
    let dev_release = app_dir
        .filter(|d| d.file_name().and_then(|n| n.to_str()) == Some("debug"))
        .and_then(Path::parent)
        .map(|p| p.join("release").join(nome_exe()));
    let no_path = path_var
        .into_iter()
        .flat_map(std::env::split_paths)
        .map(|d| d.join(nome_exe()));
    let npm = appdata.filter(|_| cfg!(windows)).map(|d| {
        d.join("npm")
            .join("node_modules")
            .join("agent-desktop")
            .join("bin")
            .join(nome_exe_npm())
    });
    embutido
        .into_iter()
        .chain(dev_release)
        .chain(no_path)
        .chain(npm)
        .find(|p| p.is_file())
}

impl Localizador for LocalizadorReal {
    fn executavel(&self) -> Option<PathBuf> {
        let app_dir = std::env::current_exe()
            .ok()
            .and_then(|exe| exe.parent().map(Path::to_path_buf));
        let appdata = std::env::var_os("APPDATA").map(PathBuf::from);
        localizar_em(
            app_dir.as_deref(),
            std::env::var_os("PATH").as_deref(),
            appdata.as_deref(),
        )
    }
}

pub struct ProcessoReal;

impl Processo for ProcessoReal {
    fn rodar(&self, exe: &Path, args: &[String], prazo: Duration) -> Result<Saida, String> {
        executar(exe, args, None, prazo)
    }

    fn rodar_com_entrada(
        &self,
        exe: &Path,
        args: &[String],
        entrada: &str,
        prazo: Duration,
    ) -> Result<Saida, String> {
        executar(exe, args, Some(entrada.as_bytes().to_vec()), prazo)
    }

    fn eh_real(&self) -> bool {
        true
    }
}

fn executar(
    exe: &Path,
    args: &[String],
    entrada: Option<Vec<u8>>,
    prazo: Duration,
) -> Result<Saida, String> {
    use crate::platform::subprocess::{run, RunOptions, SubprocessError};
    use std::process::Command;

    let mut cmd = Command::new(exe);
    cmd.args(args);
    let out = run(
        cmd,
        RunOptions {
            timeout: prazo,
            poll_interval: Duration::from_millis(25),
            stdin: entrada,
            capture_stderr: false,
            max_output_bytes: Some(MAX_SAIDA),
            adopt_job: true,
        },
    )
    .map_err(|e| match e {
        SubprocessError::Spawn(_) => "não abriu".to_string(),
        SubprocessError::Timeout => "o prazo acabou".into(),
        SubprocessError::Wait(err) => err.to_string(),
    })?;
    if out.stdout_truncated {
        return Err("a resposta é grande demais".into());
    }
    Ok(Saida {
        codigo: out.status.code(),
        texto: String::from_utf8_lossy(&out.stdout).into_owned(),
    })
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
        /// O texto recebido pela entrada padrão de cada chamada que teve um.
        pub entradas: RefCell<Vec<String>>,
    }
    impl Fake {
        pub fn novo(r: Vec<Result<Saida, String>>) -> Self {
            Fake {
                respostas: RefCell::new(r),
                chamadas: RefCell::new(vec![]),
                entradas: RefCell::new(vec![]),
            }
        }
    }
    impl Processo for Fake {
        fn rodar(&self, _exe: &Path, args: &[String], _p: Duration) -> Result<Saida, String> {
            self.chamadas.borrow_mut().push(args.to_vec());
            let mut r = self.respostas.borrow_mut();
            if r.is_empty() {
                Err("sem resposta".into())
            } else {
                r.remove(0)
            }
        }
        fn rodar_com_entrada(
            &self,
            exe: &Path,
            args: &[String],
            entrada: &str,
            p: Duration,
        ) -> Result<Saida, String> {
            self.entradas.borrow_mut().push(entrada.to_string());
            self.rodar(exe, args, p)
        }
    }

    pub fn ok(texto: &str) -> Result<Saida, String> {
        Ok(Saida {
            codigo: Some(0),
            texto: texto.to_string(),
        })
    }

    pub fn versao(v: &str) -> Result<Saida, String> {
        ok(&format!(
            r#"{{"ok":true,"command":"version","data":{{"os":"windows","version":"{v}"}}}}"#
        ))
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
        assert_eq!(
            diagnostico(&exe(), &Fake::novo(vec![versao("1.3.1")])),
            Estado::Pronto("1.3.1".into())
        );
        assert_eq!(
            diagnostico(&exe(), &Fake::novo(vec![versao("2.0.0")])),
            Estado::Incompativel("2.0.0".into())
        );
        assert_eq!(
            diagnostico(&exe(), &Fake::novo(vec![versao("1.2.9")])),
            Estado::Incompativel("1.2.9".into())
        );
        assert!(
            !versao_compativel("abc") && !versao_compativel("1") && versao_compativel("1.10.0")
        );
    }

    #[test]
    fn saida_invalida_e_codigo_de_saida_diferente_de_zero() {
        assert!(matches!(
            diagnostico(&exe(), &Fake::novo(vec![ok("isto não é JSON")])),
            Estado::Falhou(_)
        ));
        assert_eq!(
            conectar(&exe(), &Fake::novo(vec![ok("[1,2]")])).err(),
            Some(ErroAdaptador::SaidaInvalida)
        );
        assert_eq!(
            conectar(&exe(), &Fake::novo(vec![ok(r#"{"ok":true}"#)])).err(),
            Some(ErroAdaptador::SaidaInvalida)
        );
        let falha = Ok(Saida {
            codigo: Some(3),
            texto: "lixo".into(),
        });
        assert_eq!(
            conectar(&exe(), &Fake::novo(vec![falha])).err(),
            Some(ErroAdaptador::CodigoDeSaida(3))
        );
        let com_erro = Ok(Saida {
            codigo: Some(1),
            texto: r#"{"ok":false,"error":{"code":"PERM_DENIED"}}"#.into(),
        });
        assert_eq!(
            conectar(&exe(), &Fake::novo(vec![com_erro])).err(),
            Some(ErroAdaptador::Recusou(
                "PERM_DENIED".to_string(),
                Entrega::Desconhecida
            ))
        );
        // Código 0 mas ok:false também é recusa.
        let recusa = ok(r#"{"ok":false,"error":{"code":"WINDOW_NOT_FOUND"}}"#);
        assert_eq!(
            conectar(&exe(), &Fake::novo(vec![recusa])).err(),
            Some(ErroAdaptador::Recusou(
                "WINDOW_NOT_FOUND".to_string(),
                Entrega::Desconhecida
            ))
        );
    }

    #[test]
    fn a_recusa_da_1_4_traz_a_entrega() {
        let com = |d: &str| Saida {
            codigo: Some(1),
            texto: format!(
                r#"{{"ok":false,"error":{{"code":"POLICY_DENIED","disposition":{{"delivery":"{d}","retry":"x"}}}}}}"#
            ),
        };
        assert_eq!(
            ler_envelope(&com("not_delivered")).err(),
            Some(ErroAdaptador::Recusou(
                "POLICY_DENIED".into(),
                Entrega::NaoEntregue
            ))
        );
        for d in [
            "delivery_uncertain",
            "delivered_unverified",
            "delivered_verified",
        ] {
            assert_eq!(
                ler_envelope(&com(d)).err(),
                Some(ErroAdaptador::Recusou(
                    "POLICY_DENIED".into(),
                    Entrega::PodeTerChegado
                )),
                "{d}"
            );
        }
        assert_eq!(
            ler_envelope(&com("novo_valor")).err(),
            Some(ErroAdaptador::Recusou(
                "POLICY_DENIED".to_string(),
                Entrega::Desconhecida
            ))
        );
        // Código 0 com ok:false também lê a entrega.
        let zero = ok(r#"{"ok":false,"error":{"code":"TEXT_DROPPED","disposition":{"delivery":"delivered_unverified"}}}"#).unwrap();
        assert_eq!(
            ler_envelope(&zero).err(),
            Some(ErroAdaptador::Recusou(
                "TEXT_DROPPED".into(),
                Entrega::PodeTerChegado
            ))
        );
        assert!(
            ErroAdaptador::Recusou("TREE_TOO_LARGE".to_string(), Entrega::Desconhecida)
                .explicacao()
                .contains("controles demais")
        );
        assert!(
            ErroAdaptador::Recusou("TEXT_DROPPED".to_string(), Entrega::Desconhecida)
                .explicacao()
                .contains("parte do texto")
        );
    }

    #[test]
    fn digitar_sem_foco_so_a_partir_da_1_4_1_e_efeito_lido() {
        for v in ["1.4.1", "1.4.2", "1.5.0", "1.10.0"] {
            assert!(digita_sem_foco(v), "{v}");
        }
        for v in ["1.3.1", "1.4.0", "1.4", "2.0.0", "abc", ""] {
            assert!(!digita_sem_foco(v), "{v}");
        }
        assert!(efeito_lido_pelo_programa(
            &serde_json::json!({"disposition": {"delivery": "delivered_verified"}})
        ));
        assert!(!efeito_lido_pelo_programa(
            &serde_json::json!({"disposition": {"delivery": "delivered_unverified"}})
        ));
        assert!(!efeito_lido_pelo_programa(&serde_json::json!({})));
    }

    #[test]
    fn prazo_estourado_vira_falha_sem_travar() {
        let p = Fake::novo(vec![Err("o prazo acabou".into())]);
        assert!(matches!(diagnostico(&exe(), &p), Estado::Falhou(m) if m.contains("prazo")));
    }

    #[test]
    fn os_argumentos_vao_separados_sem_shell() {
        let p = Fake::novo(vec![
            versao("1.3.1"),
            ok(
                r#"{"ok":true,"data":{"windows":[{"id":"w-1","app":"Notepad","title":"Sem título"}]}}"#,
            ),
        ]);
        let a = conectar(&exe(), &p).unwrap();
        let j = a.listar_janelas(Some("Meu App; calc & dir")).unwrap();
        assert_eq!(
            j,
            vec![Janela {
                id: "w-1".into(),
                app: "Notepad".into(),
                titulo: "Sem título".into(),
                minimizada: false,
                em_foco: None,
                elevada: false,
                pid: None,
                process_instance: None,
            }]
        );
        let chamadas = p.chamadas.borrow();
        assert_eq!(chamadas[0], vec!["version"]);
        // O nome do app é um único argumento, inteiro, sem interpretação.
        assert_eq!(
            chamadas[1],
            vec![
                "list-windows",
                "--timeout-ms",
                "5000",
                "--app",
                "Meu App; calc & dir"
            ]
        );
    }

    #[test]
    fn listar_janelas_le_pid_e_process_instance_e_trata_ausentes_com_seguranca() {
        let p = Fake::novo(vec![
            versao("1.4.1"),
            ok(r#"{"ok":true,"data":{"windows":[
                {"id":"w-67856","app":"Notepad","title":"Notas","pid":2932,"process_instance":"windows-proc-v1:13442228054:7433237"},
                {"id":"w-12","app":"Notepad","title":"Sem campos"},
                {"id":"w-13","app":"Notepad","title":"Invalidos","pid":0,"process_instance":"   "},
                {"id":"w-14","app":"Notepad","title":"Alias","process_id":4410,"processInstance":"windows-proc-v1:13442229000:10000"}
            ]}}"#),
        ]);
        let a = conectar(&exe(), &p).unwrap();
        let js = a.listar_janelas(Some("Notepad")).unwrap();
        assert_eq!(js.len(), 4);
        assert_eq!(js[0].pid, Some(2932));
        assert_eq!(
            js[0].process_instance.as_deref(),
            Some("windows-proc-v1:13442228054:7433237")
        );
        assert_eq!(js[1].pid, None);
        assert_eq!(js[1].process_instance, None);
        assert_eq!(js[2].pid, None);
        assert_eq!(js[2].process_instance, None);
        assert_eq!(js[3].pid, Some(4410));
        assert_eq!(
            js[3].process_instance.as_deref(),
            Some("windows-proc-v1:13442229000:10000")
        );
    }

    #[test]
    fn snapshot_usa_so_leitura_e_recusa_id_de_janela_estranho() {
        let p = Fake::novo(vec![
            versao("1.3.1"),
            ok(r#"{"ok":true,"data":{"tree":{}}}"#),
        ]);
        let a = conectar(&exe(), &p).unwrap();
        assert!(a.snapshot("Notepad", Some("w-1; calc")).is_err());
        a.snapshot("Notepad", Some("w-1")).unwrap();
        let c = p.chamadas.borrow();
        assert_eq!(
            c[1],
            vec![
                "snapshot",
                "--app",
                "Notepad",
                "--window-id",
                "w-1",
                "-i",
                "--compact",
                "--timeout-ms",
                "3000"
            ]
        );
        assert!(!c[1]
            .iter()
            .any(|x| ["click", "type", "set-value", "press"].contains(&x.as_str())));
    }

    #[test]
    fn agir_manda_o_texto_pela_entrada_e_nunca_em_argumento() {
        let ok_acao = || ok(r#"{"ok":true,"command":"set-value","data":{}}"#);
        let p = Fake::novo(vec![
            versao("1.3.1"),
            ok_acao(),
            ok_acao(),
            ok_acao(),
            ok_acao(),
        ]);
        let a = conectar(&exe(), &p).unwrap();
        a.agir(
            "@s1:e2",
            &Gesto::DefinirValor("TEXTO-SINTETICO; calc & dir".into()),
            false,
        )
        .unwrap();
        a.agir("@s1:e2", &Gesto::Digitar("TEXTO-SINTETICO".into()), true)
            .unwrap();
        a.agir("@s1:e3", &Gesto::Clicar, false).unwrap();
        a.agir("@s1:e3", &Gesto::Clicar, true).unwrap();
        let c = p.chamadas.borrow();
        assert_eq!(
            c[1],
            vec!["set-value", "@s1:e2", "--stdin", "--timeout-ms", "8000"]
        );
        assert_eq!(
            c[2],
            vec![
                "--headed",
                "type",
                "@s1:e2",
                "--stdin",
                "--timeout-ms",
                "8000"
            ]
        );
        assert_eq!(c[3], vec!["click", "@s1:e3", "--timeout-ms", "8000"]);
        assert_eq!(
            c[4],
            vec!["--headed", "click", "@s1:e3", "--timeout-ms", "8000"]
        );
        assert!(c.iter().flatten().all(|x| !x.contains("TEXTO-SINTETICO")));
        assert_eq!(
            *p.entradas.borrow(),
            vec!["TEXTO-SINTETICO; calc & dir", "TEXTO-SINTETICO"]
        );
    }

    #[test]
    fn agir_recusa_referencia_estranha_e_o_gesto_nao_imprime_o_texto() {
        let p = Fake::novo(vec![versao("1.3.1")]);
        let a = conectar(&exe(), &p).unwrap();
        for ruim in [
            "",
            "e5",
            "@s1:e5; calc",
            "@s1:e5 --headed",
            "@s1:e5
",
        ] {
            assert!(a.agir(ruim, &Gesto::Clicar, false).is_err(), "{ruim}");
        }
        assert_eq!(p.chamadas.borrow().len(), 1, "só o version rodou");
        assert!(
            !format!("{:?}", Gesto::DefinirValor("SEGREDO-SINTETICO".into())).contains("SEGREDO")
        );
        assert!(ref_valida("@s8f3k2p9:e12") && !ref_valida("s8f3k2p9:e12"));
    }

    #[test]
    fn a_janela_traz_minimizada_foco_e_elevacao_quando_o_programa_diz() {
        let lista = r#"{"ok":true,"data":{"windows":[
            {"id":"w-1","app":"Notepad","title":"a","minimized":true,"focused":false},
            {"id":"w-2","app":"Notepad","title":"b","state":"minimized"},
            {"id":"w-3","app":"Notepad","title":"c","focused":true,"integrity":"High"}]}}"#;
        let p = Fake::novo(vec![versao("1.3.1"), ok(lista)]);
        let j = conectar(&exe(), &p).unwrap().listar_janelas(None).unwrap();
        assert!(j[0].minimizada && j[0].em_foco == Some(false) && !j[0].elevada);
        assert!(j[1].minimizada && j[1].em_foco.is_none());
        assert!(!j[2].minimizada && j[2].em_foco == Some(true) && j[2].elevada);
    }

    /// Uma pasta temporária, só deste teste, que some ao fim dele (mesmo se o teste falhar).
    struct Pasta(PathBuf);
    impl Pasta {
        fn nova(nome: &str, com_exe: bool) -> Self {
            let dir =
                std::env::temp_dir().join(format!("lumen-cu-loc-{nome}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            if com_exe {
                std::fs::write(dir.join(nome_exe()), b"").unwrap();
            }
            Pasta(dir)
        }
    }
    impl Drop for Pasta {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn localiza_no_path_e_nunca_o_cmd() {
        let vazia = Pasta::nova("vazia", false);
        assert_eq!(localizar_em(None, Some(vazia.0.as_os_str()), None), None);
        let com = Pasta::nova("path", true);
        assert_eq!(
            localizar_em(None, Some(com.0.as_os_str()), None),
            Some(com.0.join(nome_exe()))
        );
        // O .cmd do npm nunca é o alvo: só o executável de verdade.
        let cmd = Pasta::nova("so-cmd", false);
        std::fs::write(cmd.0.join("agent-desktop.cmd"), b"").unwrap();
        assert_eq!(localizar_em(None, Some(cmd.0.as_os_str()), None), None);
    }

    #[test]
    fn a_copia_embutida_vence_o_path() {
        let app = Pasta::nova("app-com", true);
        let path = Pasta::nova("path-com", true);
        assert_eq!(
            localizar_em(Some(app.0.as_path()), Some(path.0.as_os_str()), None),
            Some(app.0.join(nome_exe()))
        );
    }

    #[test]
    fn sem_copia_embutida_usa_o_path() {
        let app = Pasta::nova("app-sem", false);
        let path = Pasta::nova("path-sem", true);
        assert_eq!(
            localizar_em(Some(app.0.as_path()), Some(path.0.as_os_str()), None),
            Some(path.0.join(nome_exe()))
        );
    }

    #[test]
    fn em_modo_dev_encontra_em_target_release() {
        let base = Pasta::nova("dev-target", false);
        let debug = base.0.join("debug");
        let release = base.0.join("release");
        std::fs::create_dir_all(&debug).unwrap();
        std::fs::create_dir_all(&release).unwrap();
        let esperado = release.join(nome_exe());
        std::fs::write(&esperado, b"").unwrap();
        assert_eq!(localizar_em(Some(&debug), None, None), Some(esperado));
    }

    #[test]
    fn restaurar_focar_e_pressionar_validam_argumentos() {
        let ok_acao = || ok(r#"{"ok":true,"data":{}}"#);
        let p = Fake::novo(vec![
            versao("1.4.1"),
            ok_acao(),
            ok_acao(),
            ok_acao(),
            ok_acao(),
        ]);
        let a = conectar(&exe(), &p).unwrap();
        a.restaurar_janela("w-1").unwrap();
        a.focar_janela("w-1").unwrap();
        a.pressionar("Notepad", Some("w-1"), "Ctrl+S", false)
            .unwrap();
        a.pressionar("Notepad", None, "Enter", true).unwrap();
        assert!(a.restaurar_janela("w-1; calc").is_err());
        assert!(a.focar_janela("w-1; calc").is_err());
        assert!(a
            .pressionar("Notepad", None, "Ctrl+S; calc", false)
            .is_err());
        assert!(a.pressionar("Notepad", None, "", false).is_err());
        assert!(a.pressionar("Notepad", None, "-flag", false).is_err());
        let c = p.chamadas.borrow();
        assert_eq!(
            c[1],
            vec![
                "--headed",
                "restore",
                "--window-id",
                "w-1",
                "--timeout-ms",
                "5000"
            ]
        );
        assert_eq!(
            c[2],
            vec![
                "--headed",
                "focus-window",
                "--window-id",
                "w-1",
                "--timeout-ms",
                "5000"
            ]
        );
        assert_eq!(
            c[3],
            vec![
                "press",
                "Ctrl+S",
                "--app",
                "Notepad",
                "--window-id",
                "w-1",
                "--timeout-ms",
                "8000"
            ]
        );
        assert_eq!(
            c[4],
            vec![
                "--headed",
                "press",
                "Enter",
                "--app",
                "Notepad",
                "--timeout-ms",
                "8000"
            ]
        );
    }

    #[cfg(windows)]
    #[test]
    fn sem_embutida_nem_path_usa_a_pasta_do_npm() {
        let app = Pasta::nova("app-npm", false);
        let path = Pasta::nova("path-npm", false);
        let appdata = Pasta::nova("appdata-npm", false);
        let bin = appdata
            .0
            .join("npm")
            .join("node_modules")
            .join("agent-desktop")
            .join("bin");
        std::fs::create_dir_all(&bin).unwrap();
        std::fs::write(bin.join(nome_exe_npm()), b"").unwrap();
        let achado = localizar_em(
            Some(app.0.as_path()),
            Some(path.0.as_os_str()),
            Some(appdata.0.as_path()),
        );
        assert_eq!(achado, Some(bin.join(nome_exe_npm())));
        // E com a cópia embutida ou o PATH presentes, o npm perde para eles.
        std::fs::write(path.0.join(nome_exe()), b"").unwrap();
        assert_eq!(
            localizar_em(
                Some(app.0.as_path()),
                Some(path.0.as_os_str()),
                Some(appdata.0.as_path())
            ),
            Some(path.0.join(nome_exe()))
        );
    }

    #[test]
    fn o_adaptador_nao_escreve_no_registro() {
        let src = include_str!("adaptador.rs");
        let log = ["log", "::", "line"].concat();
        assert!(!src.contains(&log));
    }
}
