//! Ferramenta `apps` (M2.3): lista os aplicativos do Menu Iniciar ou abre um deles pelo nome.
//!
//! `nome` só serve para comparar com os atalhos da varredura. O que abre é o `.lnk` encontrado,
//! pela shell (verbo `open`), sem linha de comando montada a partir do pedido.

use std::path::{Path, PathBuf};
use std::time::Duration;

use serde_json::{json, Value};

use crate::mochi::registry::{RiskLevel, ToolDefinition, ToolError};
use crate::mochi::sanitize::sanitize_external_text;
use crate::text_fold::normalize_wake;

const SEM_MENU: &str = "nenhuma pasta do Menu Iniciar encontrada";
const NAO_ENCONTRADO: &str = "aplicativo não encontrado no Menu Iniciar";
const CLAUDE_CODE_NAO_ENCONTRADO: &str = "Claude Code CLI não encontrado no PATH";
const NAO_ABRIU: &str = "o Windows não abriu o atalho";
const NAO_APARECEU: &str = "o aplicativo não apareceu";
const NAO_CONFIRMADO: &str = "não dá para confirmar que o aplicativo abriu";
const MAX_NOME: usize = 64;
const MAX_LISTA: usize = 200;
const MAX_ESCOLHAS: usize = 5;
/// 10 pausas de 500 ms: a espera de 5 s do processo.
const PASSOS: u32 = 10;

/// Nomes que o Menu Iniciar pode usar em PT-BR/EN ou com variações de espaço, já normalizados.
/// O app Codex da Store aparece no Menu Iniciar como "ChatGPT".
/// "Claude Code" é tratado separadamente como CLI em terminal, nunca mapeado para Claude Desktop.
const ALIASES: &[(&str, &str)] = &[
    ("vs code", "visual studio code"),
    ("vscode", "visual studio code"),
    ("chrome", "google chrome"),
    ("edge", "microsoft edge"),
    ("codex", "chatgpt"),
    ("claude desktop", "claude"),
    ("bloco de notas", "notepad"),
    ("notepad", "bloco de notas"),
    ("t3code", "t3 code"),
    ("t3 code", "t3code"),
    ("calculadora", "calculator"),
    ("calculator", "calculadora"),
    ("explorador de arquivos", "file explorer"),
    ("file explorer", "explorador de arquivos"),
    ("configuracoes", "settings"),
    ("settings", "configuracoes"),
    ("captura de tela", "snipping tool"),
    ("ferramenta de captura", "snipping tool"),
    ("snipping tool", "ferramenta de captura"),
    ("terminal", "windows terminal"),
    ("prompt de comando", "command prompt"),
    ("command prompt", "prompt de comando"),
    ("gerenciador de tarefas", "task manager"),
    ("task manager", "gerenciador de tarefas"),
];

/// Prefixo do caminho de um app da Store sem `.lnk`: o resto é o AUMID lido da pasta de apps do Windows.
const STORE: &str = "shell:AppsFolder\\";

/// Operação já validada: é o que `run_with` leva ao sistema.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Op {
    Listar,
    Abrir(String),
}

/// Um atalho `.lnk` do Menu Iniciar: o nome exibido e o caminho do arquivo.
#[derive(Debug, Clone)]
pub(crate) struct Atalho {
    pub nome: String,
    pub lnk: PathBuf,
}

/// Menu Iniciar e processos. Os testes usam um falso; o real só existe no Windows fora de `cfg(test)`.
pub(crate) trait AppBackend {
    fn atalhos(&self) -> Vec<Atalho>;
    /// Nome do executável que o atalho abre, lido por `IShellLinkW::GetPath` (+ `GetArguments`
    /// para `Update.exe --processStart`). `None` quando não há um `.exe` a conferir.
    fn alvo(&self, lnk: &Path) -> Option<String>;
    fn abrir(&self, lnk: &Path) -> bool;
    /// Abre um app da Store pelo AUMID. `true` quando o Windows devolve o processo dele (aberto ou já rodando).
    fn ativar(&self, aumid: &str) -> bool;
    /// Abre o Claude Code CLI num terminal sem exigir prompt inicial.
    /// `None` quando o CLI não está disponível; `Some(Ok(exe))` quando abriu; `Some(Err(_))` em falha ao abrir.
    fn abrir_claude_code(&self) -> Option<Result<String, String>> {
        None
    }
    /// Fallback quando não há atalho no Menu Iniciar: procura em `App Paths` do Registro ou no `PATH`.
    fn resolver_executavel(&self, _candidatos: &[String]) -> Option<(String, PathBuf)> {
        None
    }
    fn ativo(&self, exe: &str) -> bool;
    fn pausa(&self);
}

pub fn tool() -> ToolDefinition {
    ToolDefinition {
        id: "apps",
        description: "Lista os aplicativos do Menu Iniciar ou abre um deles pelo nome.",
        input_schema: json!({
            "type": "object",
            "properties": {
                "acao": { "type": "string", "enum": ["listar", "abrir"] },
                "nome": { "type": "string", "minLength": 1, "maxLength": 64 }
            },
            "required": ["acao"],
            "additionalProperties": false
        }),
        risk: RiskLevel::Low,
        timeout: Duration::from_secs(10),
        check_availability: |ctx| super::require_any_capability(ctx, &["start_menu"], SEM_MENU),
        dry_run,
        execute: |args, ctx| super::execute_planned(args, ctx, plano, run_os),
        verify,
        audit_summary,
    }
}

fn plano(args: &Value) -> Result<Op, ToolError> {
    let acao = args.get("acao").and_then(Value::as_str).unwrap_or_default();
    let nome = args.get("nome").and_then(Value::as_str);
    match (acao, nome) {
        // listar só lê: um nome solto é ignorado, para o modelo não repetir o erro até estourar os passos
        ("listar", _) => Ok(Op::Listar),
        ("abrir", Some(nome)) => Ok(Op::Abrir(nome.to_string())),
        ("abrir", None) => Err(ToolError::InvalidInput("abrir exige nome".into())),
        _ => Err(ToolError::InvalidInput(
            "ação de aplicativos desconhecida".into(),
        )),
    }
}

fn dry_run(args: &Value) -> Result<String, ToolError> {
    Ok(match plano(args)? {
        Op::Listar => "Listar os aplicativos do Menu Iniciar.".to_string(),
        Op::Abrir(nome) => format!(
            "Abrir o aplicativo {}.",
            sanitize_external_text(&nome, MAX_NOME)
        ),
    })
}

pub(crate) fn run_with(backend: &dyn AppBackend, op: Op) -> Result<Value, ToolError> {
    match op {
        Op::Listar => Ok(listar(atalhos(backend))),
        Op::Abrir(nome) => abrir(backend, &nome),
    }
}

/// Os atalhos sem desinstaladores: a ferramenta é de risco baixo e abre sem clique, então nunca
/// pode rodar um "Desinstalar X". O Windows também os esconde de "Todos os apps".
fn atalhos(backend: &dyn AppBackend) -> Vec<Atalho> {
    backend
        .atalhos()
        .into_iter()
        .filter(|a| {
            let nome = normalize_wake(&a.nome);
            !(nome.contains("uninstall") || nome.contains("desinstal"))
        })
        .collect()
}

fn listar(mut atalhos: Vec<Atalho>) -> Value {
    // Um app instalado para o usuário e para todos aparece em duas pastas: conta uma vez.
    atalhos.sort_by_key(|a| normalize_wake(&a.nome));
    atalhos.dedup_by_key(|a| normalize_wake(&a.nome));
    let apps: Vec<String> = atalhos
        .iter()
        .take(MAX_LISTA)
        .map(|a| sanitize_external_text(&a.nome, MAX_NOME))
        .collect();
    json!({ "apps": apps })
}

fn abrir(backend: &dyn AppBackend, nome: &str) -> Result<Value, ToolError> {
    let pedido = normalize_wake(nome);
    if is_claude_code_request(&pedido) {
        return match backend.abrir_claude_code() {
            Some(Ok(exe)) => Ok(json!({
                "aberto": "Claude Code",
                "observado": esperar(backend, &exe),
            })),
            Some(Err(_)) => Err(ToolError::ExecutionFailed(NAO_ABRIU.into())),
            None => Err(ToolError::ExecutionFailed(
                CLAUDE_CODE_NAO_ENCONTRADO.into(),
            )),
        };
    }

    let lista = atalhos(backend);
    let mut casados = Vec::new();
    for alvo_alias in aliases_for(&pedido) {
        casados = casar(lista.clone(), alvo_alias);
        if !casados.is_empty() {
            break;
        }
    }
    // O apelido não existe neste Windows (ex.: o Codex com o próprio nome): tenta o nome pedido.
    if casados.is_empty() {
        casados = casar(lista, &pedido);
    }
    match casados.len() {
        0 => {
            let candidatos = candidatos_executavel(nome, &pedido);
            if let Some((label, exe_path)) = backend.resolver_executavel(&candidatos) {
                let exe = backend.alvo(&exe_path);
                if !backend.abrir(&exe_path) {
                    return Err(ToolError::ExecutionFailed(NAO_ABRIU.into()));
                }
                let observado = exe.map(|exe| esperar(backend, &exe));
                return Ok(json!({
                    "aberto": sanitize_external_text(&label, MAX_NOME),
                    "observado": observado,
                }));
            }
            Err(ToolError::ExecutionFailed(NAO_ENCONTRADO.into()))
        }
        1 => {
            let atalho = casados.remove(0);
            let observado =
                if let Some(aumid) = atalho.lnk.to_str().and_then(|c| c.strip_prefix(STORE)) {
                    if !backend.ativar(aumid) {
                        return Err(ToolError::ExecutionFailed(NAO_ABRIU.into()));
                    }
                    Some(true)
                } else {
                    // Lido antes de abrir: sem ele não há processo para conferir depois.
                    let exe = backend.alvo(&atalho.lnk);
                    if !backend.abrir(&atalho.lnk) {
                        return Err(ToolError::ExecutionFailed(NAO_ABRIU.into()));
                    }
                    exe.map(|exe| esperar(backend, &exe))
                };
            Ok(json!({
                "aberto": sanitize_external_text(&atalho.nome, MAX_NOME),
                "observado": observado,
            }))
        }
        // Empate no melhor nível: nada abre, e o chat pede um nome mais preciso.
        _ => Ok(json!({
            "escolher": casados
                .iter()
                .take(MAX_ESCOLHAS)
                .map(|a| sanitize_external_text(&a.nome, MAX_NOME))
                .collect::<Vec<_>>(),
        })),
    }
}

/// Remove espaços de um texto já normalizado (hífens já viram espaço em `normalize_wake`).
fn compact(normalized: &str) -> String {
    normalized.chars().filter(|c| !c.is_whitespace()).collect()
}

/// Separa explicitamente pedidos do Claude Code CLI (terminal) do Claude Desktop (app).
fn is_claude_code_request(pedido: &str) -> bool {
    matches!(compact(pedido).as_str(), "claudecode" | "claudecli")
}

fn aliases_for(pedido: &str) -> Vec<&'static str> {
    let pedido_c = compact(pedido);
    let mut out = Vec::new();
    for (de, para) in ALIASES {
        if (*de == pedido || (!pedido_c.is_empty() && compact(de) == pedido_c))
            && !out.contains(para)
        {
            out.push(*para);
        }
    }
    out
}

fn nome_seguro_para_executavel(raw: &str) -> bool {
    !raw.chars().any(|c| {
        matches!(
            c,
            ';' | '&' | '|' | '<' | '>' | '\\' | '/' | ':' | '$' | '`' | '\n' | '\r' | '\0'
        )
    })
}

fn is_safe_exe_stem(stem: &str) -> bool {
    !stem.is_empty()
        && stem.len() <= MAX_NOME
        && stem
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
        && !stem.contains("..")
        && !stem.contains("uninstall")
        && !stem.contains("desinstal")
}

fn candidatos_executavel(raw_nome: &str, pedido: &str) -> Vec<String> {
    if !nome_seguro_para_executavel(raw_nome) || pedido.is_empty() {
        return Vec::new();
    }
    let mut out = Vec::new();
    let mut push = |cand: String| {
        let lower = cand.trim().to_ascii_lowercase();
        let stem = lower.strip_suffix(".exe").unwrap_or(&lower).to_string();
        if is_safe_exe_stem(&stem) && !out.contains(&stem) {
            out.push(stem);
        }
    };
    push(raw_nome.to_string());
    for alias in aliases_for(pedido) {
        push(alias.to_string());
        push(compact(alias));
    }
    push(pedido.to_string());
    push(compact(pedido));
    out
}

/// Extrai o nome de arquivo de um caminho Windows ou POSIX (independente do SO de compilação).
#[cfg_attr(not(any(windows, test)), allow(dead_code))]
fn nome_arquivo(caminho: &str) -> Option<&str> {
    caminho
        .trim()
        .trim_matches('"')
        .rsplit(['\\', '/'])
        .find(|s| !s.is_empty())
}

/// Tokeniza argumentos de atalho `.lnk` respeitando aspas duplas e simples.
#[cfg_attr(not(any(windows, test)), allow(dead_code))]
fn split_windows_args(args: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut current = String::new();
    let mut quote: Option<char> = None;
    for ch in args.chars() {
        match quote {
            Some(q) if ch == q => quote = None,
            Some(_) => current.push(ch),
            None if ch == '"' || ch == '\'' => quote = Some(ch),
            None if ch.is_whitespace() => {
                if !current.is_empty() {
                    tokens.push(std::mem::take(&mut current));
                }
            }
            None => current.push(ch),
        }
    }
    if !current.is_empty() {
        tokens.push(current);
    }
    tokens
}

/// Extrai o executável real passado em `--processStart` para atalhos Electron/Squirrel (`Update.exe`).
#[cfg_attr(not(any(windows, test)), allow(dead_code))]
fn process_start_exe(arguments: &str) -> Option<String> {
    let tokens = split_windows_args(arguments);
    let mut i = 0;
    while i < tokens.len() {
        let token = &tokens[i];
        let raw_target = if token.eq_ignore_ascii_case("--processStart") {
            tokens.get(i + 1).map(String::as_str)
        } else if token.len() > "--processStart=".len()
            && token[.."--processStart=".len()].eq_ignore_ascii_case("--processStart=")
        {
            Some(&token["--processStart=".len()..])
        } else {
            None
        };
        if let Some(raw_target) = raw_target {
            let file = nome_arquivo(raw_target)?;
            let exe = if file.contains('.') {
                if file.to_ascii_lowercase().ends_with(".exe") {
                    file.to_string()
                } else {
                    return None;
                }
            } else {
                format!("{file}.exe")
            };
            if exe.eq_ignore_ascii_case("explorer.exe") || exe.eq_ignore_ascii_case("update.exe") {
                return None;
            }
            return Some(exe);
        }
        i += 1;
    }
    None
}

/// Resolve o nome do executável a monitorar a partir do alvo e dos argumentos de um `.lnk`.
/// Trata atalhos Squirrel/Electron (`Update.exe --processStart ...`) para evitar falso negativo.
#[cfg_attr(not(any(windows, test)), allow(dead_code))]
fn resolver_alvo_lnk(target: &str, arguments: Option<&str>) -> Option<String> {
    let nome = nome_arquivo(target)?;
    if !nome.to_ascii_lowercase().ends_with(".exe") {
        return None;
    }
    // Apps da Store têm `explorer.exe shell:AppsFolder\...` como alvo: o explorer está sempre aberto.
    if nome.eq_ignore_ascii_case("explorer.exe") {
        return None;
    }
    // Atalhos Squirrel/Electron apontam para `Update.exe`, que sai logo após iniciar o app real.
    if nome.eq_ignore_ascii_case("update.exe") {
        return arguments.and_then(process_start_exe);
    }
    Some(nome.to_string())
}

/// Limpa um valor lido de `App Paths` no Registro (remove aspas externas e espaços).
#[cfg_attr(not(any(windows, test)), allow(dead_code))]
fn parse_app_path_value(raw: &str) -> Option<String> {
    let cleaned = raw.trim().trim_matches('"').trim();
    (!cleaned.is_empty()).then(|| cleaned.to_string())
}

/// Os atalhos do melhor nível (exato, exato compacto, prefixo, prefixo compacto, contém, contém compacto),
/// um por nome, em ordem alfabética.
fn casar(atalhos: Vec<Atalho>, pedido: &str) -> Vec<Atalho> {
    // Pedido vazio casaria com tudo, pois todo texto contém "".
    if pedido.is_empty() {
        return Vec::new();
    }
    let pedido_c = compact(pedido);
    let mut pontuados: Vec<(u8, String, Atalho)> = atalhos
        .into_iter()
        .filter_map(|a| {
            let nome = normalize_wake(&a.nome);
            let nome_c = compact(&nome);
            let nivel = if nome == pedido {
                0
            } else if !pedido_c.is_empty() && nome_c == pedido_c {
                1
            } else if nome.starts_with(pedido) {
                2
            } else if !pedido_c.is_empty() && nome_c.starts_with(&pedido_c) {
                3
            } else if nome.contains(pedido) {
                4
            } else if !pedido_c.is_empty() && nome_c.contains(&pedido_c) {
                5
            } else {
                return None;
            };
            Some((nivel, nome, a))
        })
        .collect();
    let Some(melhor) = pontuados.iter().map(|p| p.0).min() else {
        return Vec::new();
    };
    pontuados.retain(|p| p.0 == melhor);
    pontuados.sort_by(|a, b| a.1.cmp(&b.1));
    pontuados.dedup_by(|a, b| a.1 == b.1);
    pontuados.into_iter().map(|p| p.2).collect()
}

/// Caminho compartilhado para a voz legada (`voice::open_app`): reutiliza `abrir`
/// (Menu Iniciar, Bloco de Notas, Store, apelidos, Claude Code CLI e App Paths/PATH).
#[allow(dead_code)]
pub(crate) fn open_app_for_voice_with(backend: &dyn AppBackend, name: &str) -> (String, bool) {
    let wanted = normalize_wake(name);
    if wanted.is_empty() {
        return ("no name".into(), false);
    }
    match abrir(backend, name) {
        Ok(out) => {
            if let Some(aberto) = out["aberto"].as_str() {
                if out["observado"].as_bool() == Some(false) {
                    (format!("{aberto} did not start."), false)
                } else {
                    (format!("{aberto} opened"), true)
                }
            } else if let Some(escolher) = out["escolher"].as_array() {
                let opcoes: Vec<&str> = escolher.iter().filter_map(Value::as_str).collect();
                (
                    format!("Multiple apps match {name}: {}.", opcoes.join(", ")),
                    false,
                )
            } else {
                (format!("No app named {name} on this computer."), false)
            }
        }
        Err(_) => (format!("No app named {name} on this computer."), false),
    }
}

#[cfg_attr(not(windows), allow(dead_code))]
#[allow(dead_code)]
pub(crate) fn open_app_for_voice(name: &str) -> (String, bool) {
    let wanted = normalize_wake(name);
    if wanted.is_empty() {
        return ("no name".into(), false);
    }
    #[cfg(all(windows, not(test)))]
    {
        let _com = crate::mochi::tools::audio::win::Com::init();
        open_app_for_voice_with(&win::Os, name)
    }
    #[cfg(not(all(windows, not(test))))]
    {
        open_app_for_voice_with(&SemApps, name)
    }
}

/// Até 5 s de espera. Um processo que já estava aberto conta de primeira.
fn esperar(backend: &dyn AppBackend, exe: &str) -> bool {
    let mut passos = 0;
    while !backend.ativo(exe) {
        if passos == PASSOS {
            return false;
        }
        backend.pausa();
        passos += 1;
    }
    true
}

#[cfg(all(windows, not(test)))]
fn run_os(op: Op) -> Result<Value, ToolError> {
    let _com = crate::mochi::tools::audio::win::Com::init();
    run_with(&win::Os, op)
}

#[cfg(not(all(windows, not(test))))]
fn run_os(op: Op) -> Result<Value, ToolError> {
    run_with(&SemApps, op)
}

/// Fora do Windows e nos testes: o Menu Iniciar está vazio, e nada é aberto.
#[cfg(not(all(windows, not(test))))]
struct SemApps;

#[cfg(not(all(windows, not(test))))]
impl AppBackend for SemApps {
    fn atalhos(&self) -> Vec<Atalho> {
        Vec::new()
    }

    fn alvo(&self, _lnk: &Path) -> Option<String> {
        None
    }

    fn abrir(&self, _lnk: &Path) -> bool {
        false
    }

    fn ativar(&self, _aumid: &str) -> bool {
        false
    }

    fn ativo(&self, _exe: &str) -> bool {
        false
    }

    fn pausa(&self) {}
}

/// Há pasta do Menu Iniciar? Sondagem para `host::context`; nunca roda nos testes.
#[cfg(all(windows, not(test)))]
pub(crate) fn start_menu_present() -> bool {
    crate::voice::start_menu_roots().iter().any(|p| p.is_dir())
}

#[cfg(not(all(windows, not(test))))]
pub(crate) fn start_menu_present() -> bool {
    false
}

/// Confere o que `execute` observou. Listagem e escolha não abriram nada, então passam.
fn verify(_args: &Value, output: &Value) -> Result<(), ToolError> {
    if output.get("apps").is_some() || output.get("escolher").is_some() {
        return Ok(());
    }
    match output["observado"].as_bool() {
        Some(true) => Ok(()),
        Some(false) => Err(ToolError::VerificationFailed(NAO_APARECEU.into())),
        None => Err(ToolError::VerificationFailed(NAO_CONFIRMADO.into())),
    }
}

fn audit_summary(_args: &Value, result: &Result<Value, ToolError>) -> String {
    let Ok(out) = result else {
        return "falha ao listar ou abrir aplicativos".to_string();
    };
    if let Some(apps) = out["apps"].as_array() {
        return format!("listagem de aplicativos ({} itens)", apps.len());
    }
    if let Some(opcoes) = out["escolher"].as_array() {
        return format!("escolha de aplicativo ({} opções)", opcoes.len());
    }
    let nome: String = out["aberto"]
        .as_str()
        .unwrap_or_default()
        .chars()
        .take(60)
        .collect();
    format!("abrir aplicativo: {nome}")
}

#[cfg(all(windows, not(test)))]
mod win {
    use std::iter::once;
    use std::os::windows::ffi::OsStrExt;
    use std::path::{Path, PathBuf};
    use std::time::Duration;

    use windows::core::{Interface, HSTRING, PCWSTR};
    use windows::Win32::System::Com::{
        CoCreateInstance, CoTaskMemFree, IPersistFile, CLSCTX_INPROC_SERVER, CLSCTX_LOCAL_SERVER,
        STGM_READ,
    };
    use windows::Win32::System::Registry::{
        RegGetValueW, HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ,
    };
    use windows::Win32::UI::Shell::{
        ApplicationActivationManager, BHID_EnumItems, FOLDERID_AppsFolder,
        IApplicationActivationManager, IEnumShellItems, IShellItem, IShellLinkW,
        SHGetKnownFolderItem, ShellLink, AO_NONE, KF_FLAG_DEFAULT, SIGDN, SIGDN_NORMALDISPLAY,
        SIGDN_PARENTRELATIVEPARSING,
    };

    use super::{parse_app_path_value, resolver_alvo_lnk, AppBackend, Atalho, STORE};
    use crate::launch::{self, LaunchAgent, LaunchError};
    use crate::platform::{cli_candidates, find_on_path, process_running, shell_open_uri};
    use crate::text_fold::normalize_wake;

    pub struct Os;

    impl AppBackend for Os {
        fn atalhos(&self) -> Vec<Atalho> {
            let mut atalhos: Vec<Atalho> = crate::voice::start_menu_shortcuts()
                .into_iter()
                .filter_map(|lnk| {
                    let nome = lnk.file_stem()?.to_string_lossy().into_owned();
                    Some(Atalho { nome, lnk })
                })
                .collect();
            // O Bloco de Notas do Windows 11 é app da Store e não tem `.lnk`: entra pelo executável do sistema.
            if let Some(root) = std::env::var_os("SystemRoot") {
                let exe = PathBuf::from(root).join("System32").join("notepad.exe");
                if exe.is_file()
                    && !atalhos
                        .iter()
                        .any(|a| a.nome.eq_ignore_ascii_case("bloco de notas"))
                {
                    atalhos.push(Atalho {
                        nome: "Bloco de Notas".into(),
                        lnk: exe,
                    });
                }
            }
            // Apps da Store sem `.lnk` (Codex, Claude, Calculadora…) vêm da pasta de apps; o nome de um `.lnk` vence.
            for (nome, aumid) in apps_da_store() {
                if !atalhos
                    .iter()
                    .any(|a| normalize_wake(&a.nome) == normalize_wake(&nome))
                {
                    atalhos.push(Atalho {
                        nome,
                        lnk: PathBuf::from(format!("{STORE}{aumid}")),
                    });
                }
            }
            atalhos
        }

        fn alvo(&self, lnk: &Path) -> Option<String> {
            // Um `.exe` direto (Bloco de Notas, App Paths ou PATH) é o próprio alvo.
            if lnk
                .extension()
                .is_some_and(|x| x.eq_ignore_ascii_case("exe"))
            {
                return resolver_alvo_lnk(&lnk.to_string_lossy(), None);
            }
            unsafe {
                let link: IShellLinkW =
                    CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).ok()?;
                let persist: IPersistFile = link.cast().ok()?;
                persist
                    .Load(&HSTRING::from(lnk.as_os_str()), STGM_READ)
                    .ok()?;
                let mut alvo = vec![0u16; 32768];
                link.GetPath(&mut alvo, std::ptr::null_mut(), 0).ok()?;
                let fim = alvo.iter().position(|c| *c == 0)?;
                let caminho = String::from_utf16_lossy(&alvo[..fim]);
                let mut args_buf = vec![0u16; 32768];
                let argumentos = link.GetArguments(&mut args_buf).ok().and_then(|()| {
                    let fim = args_buf.iter().position(|c| *c == 0)?;
                    let texto = String::from_utf16_lossy(&args_buf[..fim]);
                    (!texto.trim().is_empty()).then_some(texto)
                });
                resolver_alvo_lnk(&caminho, argumentos.as_deref())
            }
        }

        fn abrir(&self, lnk: &Path) -> bool {
            let caminho: Vec<u16> = lnk.as_os_str().encode_wide().chain(once(0)).collect();
            shell_open_uri(PCWSTR(caminho.as_ptr()))
        }

        fn ativar(&self, aumid: &str) -> bool {
            unsafe {
                let Ok(gerente): windows::core::Result<IApplicationActivationManager> =
                    CoCreateInstance(&ApplicationActivationManager, None, CLSCTX_LOCAL_SERVER)
                else {
                    return false;
                };
                gerente
                    .ActivateApplication(&HSTRING::from(aumid), PCWSTR::null(), AO_NONE)
                    .is_ok_and(|pid| pid != 0)
            }
        }

        fn abrir_claude_code(&self) -> Option<Result<String, String>> {
            match launch::open_cli_terminal(LaunchAgent::Claude) {
                Ok(exe) => Some(Ok(exe)),
                Err(LaunchError::AgentUnavailable) => None,
                Err(err) => Some(Err(format!("{err:?}"))),
            }
        }

        fn resolver_executavel(&self, candidatos: &[String]) -> Option<(String, PathBuf)> {
            for stem in candidatos {
                if let Some(path) = app_path_registry(stem) {
                    return Some((stem.clone(), path));
                }
                if let Some(path) = cli_candidates(stem)
                    .into_iter()
                    .find(|p| p.extension().is_some_and(|x| x.eq_ignore_ascii_case("exe")))
                {
                    return Some((stem.clone(), path));
                }
                if let Some(path) = find_on_path(stem)
                    .filter(|p| p.extension().is_some_and(|x| x.eq_ignore_ascii_case("exe")))
                {
                    return Some((stem.clone(), path));
                }
            }
            None
        }

        fn ativo(&self, exe: &str) -> bool {
            process_running(exe)
        }

        fn pausa(&self) {
            std::thread::sleep(Duration::from_millis(500));
        }
    }

    /// (nome exibido, AUMID) dos apps empacotados da pasta de apps do Windows, a mesma de `Get-StartApps`.
    /// Só os que têm `!` no AUMID: os outros já vêm dos `.lnk` do Menu Iniciar.
    fn apps_da_store() -> Vec<(String, String)> {
        let mut lista = Vec::new();
        unsafe {
            let Ok(pasta) =
                SHGetKnownFolderItem::<IShellItem>(&FOLDERID_AppsFolder, KF_FLAG_DEFAULT, None)
            else {
                return lista;
            };
            let Ok(itens) = pasta.BindToHandler::<_, IEnumShellItems>(None, &BHID_EnumItems) else {
                return lista;
            };
            loop {
                let mut item = [None];
                let mut lidos = 0u32;
                if itens.Next(&mut item, Some(&mut lidos)).is_err() || lidos == 0 {
                    break;
                }
                let Some(item) = item[0].take() else { break };
                if let (Some(nome), Some(aumid)) = (
                    texto(&item, SIGDN_NORMALDISPLAY),
                    texto(&item, SIGDN_PARENTRELATIVEPARSING),
                ) {
                    if aumid.contains('!') {
                        lista.push((nome, aumid));
                    }
                }
            }
        }
        lista
    }

    fn texto(item: &IShellItem, tipo: SIGDN) -> Option<String> {
        unsafe {
            let p = item.GetDisplayName(tipo).ok()?;
            let s = p.to_string().ok();
            CoTaskMemFree(Some(p.0 as *const std::ffi::c_void));
            s
        }
    }

    /// Lê `SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\<stem>.exe` (HKCU depois HKLM).
    fn app_path_registry(stem: &str) -> Option<PathBuf> {
        let sub = HSTRING::from(format!(
            r"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\{stem}.exe"
        ));
        let read = |root: HKEY| -> Option<PathBuf> {
            let mut buf = vec![0u16; 1024];
            let mut size = (buf.len() * 2) as u32;
            let res = unsafe {
                RegGetValueW(
                    root,
                    PCWSTR(sub.as_ptr()),
                    PCWSTR::null(),
                    RRF_RT_REG_SZ,
                    None,
                    Some(buf.as_mut_ptr().cast()),
                    Some(&mut size),
                )
            };
            if res.is_err() {
                return None;
            }
            let len = (size as usize / 2).saturating_sub(1).min(buf.len());
            let raw = String::from_utf16_lossy(&buf[..len]);
            let parsed = parse_app_path_value(&raw)?;
            let path = PathBuf::from(parsed);
            path.is_file().then_some(path)
        };
        read(HKEY_CURRENT_USER).or_else(|| read(HKEY_LOCAL_MACHINE))
    }
}

#[cfg(test)]
mod tests {
    use std::cell::{Cell, RefCell};

    use super::*;
    use crate::mochi::registry::{validate_schema, ToolContext, ToolRegistry};

    /// Menu falso com caminhos sintéticos. `aparece_apos`: quantas pausas até o processo aparecer;
    /// `Some(0)` é "já estava aberto", `None` é "nunca aparece".
    struct Falso {
        atalhos: Vec<Atalho>,
        exe: Option<String>,
        aparece_apos: Option<u32>,
        abertos: RefCell<Vec<PathBuf>>,
        pausas: Cell<u32>,
        ativos_exes: RefCell<Vec<String>>,
        claude_code: Option<Result<String, String>>,
        claude_code_chamado: Cell<u32>,
        executaveis: Vec<(String, PathBuf)>,
    }

    fn atalho(nome: &str) -> Atalho {
        Atalho {
            nome: nome.into(),
            lnk: PathBuf::from(format!("C:\\Sintetico\\Menu\\{nome}.lnk")),
        }
    }

    fn falso(nomes: &[&str]) -> Falso {
        Falso {
            atalhos: nomes.iter().map(|n| atalho(n)).collect(),
            exe: Some("sintetico.exe".into()),
            aparece_apos: Some(1),
            abertos: RefCell::new(Vec::new()),
            pausas: Cell::new(0),
            ativos_exes: RefCell::new(Vec::new()),
            claude_code: None,
            claude_code_chamado: Cell::new(0),
            executaveis: Vec::new(),
        }
    }

    impl AppBackend for Falso {
        fn atalhos(&self) -> Vec<Atalho> {
            self.atalhos.clone()
        }

        fn alvo(&self, lnk: &Path) -> Option<String> {
            let s = lnk.to_string_lossy();
            if s.to_ascii_lowercase().ends_with(".exe") {
                return resolver_alvo_lnk(&s, None);
            }
            self.exe.clone()
        }

        fn abrir(&self, lnk: &Path) -> bool {
            self.abertos.borrow_mut().push(lnk.to_path_buf());
            true
        }

        fn ativar(&self, aumid: &str) -> bool {
            self.abertos
                .borrow_mut()
                .push(PathBuf::from(format!("ativado:{aumid}")));
            true
        }

        fn abrir_claude_code(&self) -> Option<Result<String, String>> {
            self.claude_code_chamado
                .set(self.claude_code_chamado.get() + 1);
            self.claude_code.clone()
        }

        fn resolver_executavel(&self, candidatos: &[String]) -> Option<(String, PathBuf)> {
            for cand in candidatos {
                if let Some((label, path)) = self
                    .executaveis
                    .iter()
                    .find(|(k, _)| k.eq_ignore_ascii_case(cand))
                {
                    return Some((label.clone(), path.clone()));
                }
            }
            None
        }

        fn ativo(&self, exe: &str) -> bool {
            self.ativos_exes.borrow_mut().push(exe.to_string());
            self.aparece_apos.is_some_and(|n| self.pausas.get() >= n)
        }

        fn pausa(&self) {
            self.pausas.set(self.pausas.get() + 1);
        }
    }

    fn abre(nome: &str) -> Op {
        Op::Abrir(nome.into())
    }

    #[test]
    fn a_text_with_separators_matches_nothing_and_opens_nothing() {
        let falso_menu = falso(&["Calculator", "Notepad"]);
        assert_eq!(
            run_with(&falso_menu, abre("calc; del x & notepad")),
            Err(ToolError::ExecutionFailed(NAO_ENCONTRADO.into()))
        );
        assert!(falso_menu.abertos.borrow().is_empty());
    }

    #[test]
    fn an_exact_name_beats_prefix_and_contains() {
        let menu = falso(&["Code Helper", "Visual Studio Code", "Code"]);
        let out = run_with(&menu, abre("code")).unwrap();
        assert_eq!(out["aberto"], "Code");
        assert_eq!(
            *menu.abertos.borrow(),
            vec![PathBuf::from("C:\\Sintetico\\Menu\\Code.lnk")]
        );
    }

    #[test]
    fn a_tie_at_the_best_level_asks_and_opens_nothing() {
        let menu = falso(&["Calendar", "Notepad", "Calculator"]);
        let out = run_with(&menu, abre("cal")).unwrap();
        assert_eq!(out["escolher"], json!(["Calculator", "Calendar"]));
        assert!(menu.abertos.borrow().is_empty());
        assert_eq!(menu.pausas.get(), 0);
    }

    #[test]
    fn the_same_app_in_two_folders_is_not_a_tie() {
        let menu = falso(&["Discord", "Discord"]);
        let out = run_with(&menu, abre("discord")).unwrap();
        assert_eq!(out["aberto"], "Discord");
        assert_eq!(menu.abertos.borrow().len(), 1);
    }

    #[test]
    fn a_missing_app_is_an_error_and_nothing_opens() {
        let menu = falso(&["Notepad"]);
        assert_eq!(
            run_with(&menu, abre("xyzzy")),
            Err(ToolError::ExecutionFailed(NAO_ENCONTRADO.into()))
        );
        assert!(menu.abertos.borrow().is_empty());
    }

    #[test]
    fn an_empty_name_matches_nothing() {
        let menu = falso(&["Notepad"]);
        assert!(run_with(&menu, abre("  ")).is_err());
        assert!(menu.abertos.borrow().is_empty());
    }

    #[test]
    fn vs_code_is_an_alias_of_visual_studio_code() {
        let menu = falso(&["Visual Studio Code"]);
        let out = run_with(&menu, abre("VS Code")).unwrap();
        assert_eq!(out["aberto"], "Visual Studio Code");
        assert_eq!(out["observado"], true);
    }

    #[test]
    fn a_store_app_opens_by_its_aumid_and_codex_finds_chatgpt() {
        let mut menu = falso(&["Claude Trabalho"]);
        for (nome, aumid) in [
            ("ChatGPT", "OpenAI.Codex_x!App"),
            ("Claude", "Claude_y!Claude"),
        ] {
            menu.atalhos.push(Atalho {
                nome: nome.into(),
                lnk: PathBuf::from(format!("{STORE}{aumid}")),
            });
        }
        let out = run_with(&menu, abre("Codex")).unwrap();
        assert_eq!(
            (&out["aberto"], &out["observado"]),
            (&json!("ChatGPT"), &json!(true))
        );
        assert!(verify(&json!({}), &out).is_ok());
        // "Claude Desktop" vira "claude": o nome exato vence o perfil "Claude Trabalho".
        assert_eq!(
            run_with(&menu, abre("Claude Desktop")).unwrap()["aberto"],
            "Claude"
        );
        assert_eq!(
            *menu.abertos.borrow(),
            vec![
                PathBuf::from("ativado:OpenAI.Codex_x!App"),
                PathBuf::from("ativado:Claude_y!Claude")
            ]
        );
        assert_eq!(menu.pausas.get(), 0);
    }

    #[test]
    fn an_alias_missing_on_this_machine_falls_back_to_the_asked_name() {
        let menu = falso(&["Codex"]);
        assert_eq!(run_with(&menu, abre("codex")).unwrap()["aberto"], "Codex");
    }

    #[test]
    fn the_process_is_awaited_up_to_its_limit() {
        let mut lento = falso(&["Notepad"]);
        lento.aparece_apos = Some(3);
        let out = run_with(&lento, abre("notepad")).unwrap();
        assert_eq!(out["observado"], true);
        assert_eq!(lento.pausas.get(), 3);

        let mut nunca = falso(&["Notepad"]);
        nunca.aparece_apos = None;
        let out = run_with(&nunca, abre("notepad")).unwrap();
        assert_eq!(out["observado"], false);
        assert_eq!(nunca.pausas.get(), PASSOS);
        assert_eq!(
            verify(&json!({}), &out),
            Err(ToolError::VerificationFailed(NAO_APARECEU.into()))
        );
    }

    #[test]
    fn an_app_already_open_counts_as_open_without_waiting() {
        let mut aberto = falso(&["Notepad"]);
        aberto.aparece_apos = Some(0);
        let out = run_with(&aberto, abre("notepad")).unwrap();
        assert_eq!(out["observado"], true);
        assert_eq!(aberto.pausas.get(), 0);
    }

    #[test]
    fn a_shortcut_without_a_checkable_target_is_not_claimed_as_open() {
        let mut sem_alvo = falso(&["Loja"]);
        sem_alvo.exe = None;
        let out = run_with(&sem_alvo, abre("loja")).unwrap();
        assert!(out["observado"].is_null());
        assert_eq!(sem_alvo.pausas.get(), 0);
        assert_eq!(
            verify(&json!({}), &out),
            Err(ToolError::VerificationFailed(NAO_CONFIRMADO.into()))
        );
    }

    #[test]
    fn uninstallers_are_never_listed_nor_opened() {
        let menu = falso(&["Uninstall Foo", "Desinstalar Foo", "Foo"]);
        assert_eq!(run_with(&menu, Op::Listar).unwrap()["apps"], json!(["Foo"]));
        assert!(run_with(&menu, abre("uninstall foo")).is_err());
        assert!(run_with(&menu, abre("desinstalar")).is_err());
        assert!(menu.abertos.borrow().is_empty());
    }

    #[test]
    fn listing_is_sorted_once_per_name() {
        let menu = falso(&["Zeta", "alpha", "Alpha"]);
        let out = run_with(&menu, Op::Listar).unwrap();
        assert_eq!(out["apps"], json!(["alpha", "Zeta"]));
    }

    #[test]
    fn names_are_sanitized_and_capped() {
        let mut menu = falso(&["Foo <b>\nBar"]);
        menu.atalhos.push(atalho(&"x".repeat(100)));
        let out = run_with(&menu, Op::Listar).unwrap();
        let apps = out["apps"].as_array().unwrap();
        assert!(apps.contains(&json!("Foo &lt;b&gt; Bar")));
        assert!(apps
            .iter()
            .all(|n| n.as_str().unwrap().chars().count() <= 64));
        assert!(!apps.iter().any(|n| n.as_str().unwrap().contains('\n')));
    }

    #[test]
    fn verify_accepts_listings_and_choices_and_confirmed_opens() {
        assert!(verify(&json!({}), &json!({"apps": []})).is_ok());
        assert!(verify(&json!({}), &json!({"escolher": ["A", "B"]})).is_ok());
        assert!(verify(&json!({}), &json!({"aberto": "A", "observado": true})).is_ok());
        assert_eq!(
            verify(&json!({}), &json!({"aberto": "A", "observado": false})),
            Err(ToolError::VerificationFailed(NAO_APARECEU.into()))
        );
    }

    #[test]
    fn audit_summary_never_names_the_shortcut_path() {
        let menu = falso(&["Visual Studio Code"]);
        let out = run_with(&menu, abre("vs code")).unwrap();
        let resumo = audit_summary(&json!({}), &Ok(out));
        assert_eq!(resumo, "abrir aplicativo: Visual Studio Code");
        assert!(!resumo.contains("Sintetico"));

        let listagem = run_with(&menu, Op::Listar).unwrap();
        assert_eq!(
            audit_summary(&json!({}), &Ok(listagem)),
            "listagem de aplicativos (1 itens)"
        );
        assert_eq!(
            audit_summary(
                &json!({}),
                &Err(ToolError::ExecutionFailed(NAO_ENCONTRADO.into()))
            ),
            "falha ao listar ou abrir aplicativos"
        );
    }

    #[test]
    fn schema_and_dry_run_refuse_wrong_combinations() {
        let s = tool().input_schema;
        for ok in [
            json!({"acao": "listar"}),
            json!({"acao": "abrir", "nome": "Notepad"}),
        ] {
            assert!(validate_schema(&s, &ok).is_ok(), "{ok}");
        }
        for bad in [
            json!({"acao": "apagar"}),
            json!({"acao": "abrir", "nome": ""}),
            json!({"acao": "abrir", "nome": "a".repeat(65)}),
            json!({"acao": "abrir", "cmd": "cmd"}),
            json!({}),
        ] {
            assert!(
                matches!(validate_schema(&s, &bad), Err(ToolError::InvalidInput(_))),
                "{bad}"
            );
        }
        assert!(dry_run(&json!({"acao": "listar", "nome": "Notepad"})).is_ok());
        assert!(dry_run(&json!({"acao": "abrir"})).is_err());
        assert_eq!(
            dry_run(&json!({"acao": "listar"})).unwrap(),
            "Listar os aplicativos do Menu Iniciar."
        );
        assert_eq!(
            dry_run(&json!({"acao": "abrir", "nome": "Notepad"})).unwrap(),
            "Abrir o aplicativo Notepad."
        );
    }

    #[test]
    fn test_build_never_reaches_the_real_menu() {
        assert_eq!(run_os(Op::Listar).unwrap(), json!({"apps": []}));
        assert_eq!(
            run_os(abre("notepad")).unwrap_err(),
            ToolError::ExecutionFailed(NAO_ENCONTRADO.into())
        );
        assert!(!start_menu_present());
    }

    #[test]
    fn availability_needs_the_start_menu_capability() {
        let registry = ToolRegistry::with_default_tools();
        assert!(registry.is_enabled("apps"));
        assert_eq!(
            registry
                .get_if_available("apps", &ToolContext::new())
                .unwrap_err(),
            ToolError::PrerequisiteMissing(SEM_MENU.into())
        );
        let ctx = ToolContext::new().with_capability("start_menu");
        assert!(registry.get_if_available("apps", &ctx).is_ok());
    }

    #[test]
    fn matching_is_insensitive_to_spaces_and_hyphens() {
        let menu = falso(&["T3 Code", "T3 Code Insiders"]);
        let out = run_with(&menu, abre("t3code")).unwrap();
        assert_eq!(out["aberto"], "T3 Code");

        let menu2 = falso(&["t3code"]);
        let out2 = run_with(&menu2, abre("T3-Code")).unwrap();
        assert_eq!(out2["aberto"], "t3code");

        let menu3 = falso(&["Visual Studio Code"]);
        let out3 = run_with(&menu3, abre("VS-Code")).unwrap();
        assert_eq!(out3["aberto"], "Visual Studio Code");
    }

    #[test]
    fn pt_br_and_en_aliases_resolve_bidirectionally() {
        let en_menu = falso(&["Notepad", "Calculator", "Snipping Tool", "Settings"]);
        assert_eq!(
            run_with(&en_menu, abre("Bloco de Notas")).unwrap()["aberto"],
            "Notepad"
        );
        assert_eq!(
            run_with(&en_menu, abre("blocodenotas")).unwrap()["aberto"],
            "Notepad"
        );
        assert_eq!(
            run_with(&en_menu, abre("Calculadora")).unwrap()["aberto"],
            "Calculator"
        );
        assert_eq!(
            run_with(&en_menu, abre("Captura de tela")).unwrap()["aberto"],
            "Snipping Tool"
        );
        assert_eq!(
            run_with(&en_menu, abre("Configurações")).unwrap()["aberto"],
            "Settings"
        );

        let pt_menu = falso(&["Bloco de Notas", "Calculadora", "Windows Terminal"]);
        assert_eq!(
            run_with(&pt_menu, abre("Notepad")).unwrap()["aberto"],
            "Bloco de Notas"
        );
        assert_eq!(
            run_with(&pt_menu, abre("Bloco de Notas")).unwrap()["aberto"],
            "Bloco de Notas"
        );
        assert_eq!(
            run_with(&pt_menu, abre("Calculator")).unwrap()["aberto"],
            "Calculadora"
        );
        assert_eq!(
            run_with(&pt_menu, abre("terminal")).unwrap()["aberto"],
            "Windows Terminal"
        );
    }

    #[test]
    fn squirrel_update_exe_shortcuts_resolve_real_process_from_process_start() {
        assert_eq!(
            resolver_alvo_lnk(
                r"C:\Users\alice\AppData\Local\t3code\Update.exe",
                Some(r#"--processStart "T3 Code.exe""#)
            )
            .as_deref(),
            Some("T3 Code.exe")
        );
        assert_eq!(
            resolver_alvo_lnk(
                r"C:\Users\alice\AppData\Local\Discord\Update.exe",
                Some(r#"--processStart Discord.exe --process-start-args "--start-minimized""#)
            )
            .as_deref(),
            Some("Discord.exe")
        );
        assert_eq!(
            resolver_alvo_lnk(
                r"C:\Users\alice\AppData\Local\Slack\Update.exe",
                Some("--processStart=Slack.exe")
            )
            .as_deref(),
            Some("Slack.exe")
        );
        assert_eq!(
            resolver_alvo_lnk(
                r"C:\Users\alice\AppData\Local\T3\Update.exe",
                Some(r#"--processStart="app-1.0\T3Code""#)
            )
            .as_deref(),
            Some("T3Code.exe")
        );
        assert_eq!(
            resolver_alvo_lnk(r"C:\Users\alice\AppData\Local\T3\Update.exe", None),
            None,
            "Update.exe sem --processStart nunca deve ser monitorado"
        );
        assert_eq!(
            resolver_alvo_lnk(r"C:\Windows\explorer.exe", Some("shell:AppsFolder\\X!App")),
            None
        );
        assert_eq!(
            resolver_alvo_lnk(r"C:\Windows\System32\notepad.exe", None).as_deref(),
            Some("notepad.exe")
        );

        // Verifica fim a fim que o processo monitorado é o do app real (não Update.exe).
        let mut menu = falso(&["T3 Code"]);
        menu.exe = resolver_alvo_lnk(
            r"C:\Users\alice\AppData\Local\t3code\Update.exe",
            Some(r#"--processStart "T3 Code.exe""#),
        );
        let out = run_with(&menu, abre("t3code")).unwrap();
        assert_eq!(out["aberto"], "T3 Code");
        assert_eq!(out["observado"], true);
        assert!(verify(&json!({}), &out).is_ok());
        assert!(menu
            .ativos_exes
            .borrow()
            .iter()
            .all(|exe| exe == "T3 Code.exe"));
    }

    #[test]
    fn claude_code_is_separated_from_claude_desktop() {
        let mut menu = falso(&["Claude Trabalho"]);
        menu.atalhos.push(Atalho {
            nome: "Claude".into(),
            lnk: PathBuf::from(format!("{STORE}Claude_y!Claude")),
        });
        menu.claude_code = Some(Ok("claude.exe".into()));

        // Claude Desktop abre o app Desktop/Store, sem chamar o CLI.
        let desktop = run_with(&menu, abre("Claude Desktop")).unwrap();
        assert_eq!(desktop["aberto"], "Claude");
        assert_eq!(desktop["observado"], true);
        assert_eq!(menu.claude_code_chamado.get(), 0);
        assert_eq!(
            *menu.abertos.borrow(),
            vec![PathBuf::from("ativado:Claude_y!Claude")]
        );

        // Claude Code (com espaço, hífen ou compacto) abre o CLI no terminal, nunca o Desktop.
        for pedido in ["Claude Code", "claude-code", "claudecode", "Claude CLI"] {
            let out = run_with(&menu, abre(pedido)).unwrap();
            assert_eq!(out["aberto"], "Claude Code");
            assert_eq!(out["observado"], true);
            assert!(verify(&json!({}), &out).is_ok());
        }
        assert_eq!(menu.claude_code_chamado.get(), 4);
        assert_eq!(menu.abertos.borrow().len(), 1);
        assert!(menu
            .ativos_exes
            .borrow()
            .iter()
            .any(|exe| exe == "claude.exe"));

        // Sem o CLI instalado, Claude Code falha claramente sem cair no Claude Desktop.
        menu.claude_code = None;
        assert_eq!(
            run_with(&menu, abre("Claude Code")),
            Err(ToolError::ExecutionFailed(
                CLAUDE_CODE_NAO_ENCONTRADO.into()
            ))
        );
        assert_eq!(menu.abertos.borrow().len(), 1);
    }

    #[test]
    fn app_paths_and_path_fallback_opens_and_verifies_executable() {
        let mut menu = falso(&["Calculator"]);
        menu.executaveis.push((
            "t3code".into(),
            PathBuf::from(r"C:\Sintetico\Bin\t3code.exe"),
        ));
        menu.executaveis.push((
            "notepad".into(),
            PathBuf::from(r"C:\Windows\System32\notepad.exe"),
        ));

        let out = run_with(&menu, abre("T3 Code")).unwrap();
        assert_eq!(out["aberto"], "t3code");
        assert_eq!(out["observado"], true);
        assert!(verify(&json!({}), &out).is_ok());
        assert!(menu
            .ativos_exes
            .borrow()
            .iter()
            .any(|exe| exe == "t3code.exe"));

        let out_np = run_with(&menu, abre("Bloco de Notas")).unwrap();
        assert_eq!(out_np["aberto"], "notepad");
        assert_eq!(out_np["observado"], true);
        assert!(verify(&json!({}), &out_np).is_ok());

        // Entradas inseguras e desinstaladores nunca viram candidatos de executável.
        assert!(candidatos_executavel("calc; del x & notepad", "calc del x notepad").is_empty());
        assert!(candidatos_executavel(r"C:\Windows\cmd.exe", "c windows cmd exe").is_empty());
        assert!(candidatos_executavel("Uninstall Foo", "uninstall foo").is_empty());
        assert_eq!(
            parse_app_path_value(r#"  "C:\Program Files\App\app.exe"  "#).as_deref(),
            Some(r"C:\Program Files\App\app.exe")
        );
        assert_eq!(parse_app_path_value("   "), None);
    }

    #[test]
    fn unified_voice_open_app_supports_notepad_store_aliases_and_claude_code() {
        let mut menu = falso(&["T3 Code", "Calendar", "Calculator"]);
        menu.atalhos.push(Atalho {
            nome: "Bloco de Notas".into(),
            lnk: PathBuf::from(r"C:\Windows\System32\notepad.exe"),
        });
        menu.atalhos.push(Atalho {
            nome: "ChatGPT".into(),
            lnk: PathBuf::from(format!("{STORE}OpenAI.Codex_x!App")),
        });
        menu.atalhos.push(Atalho {
            nome: "Claude".into(),
            lnk: PathBuf::from(format!("{STORE}Claude_y!Claude")),
        });
        menu.claude_code = Some(Ok("claude.exe".into()));

        assert_eq!(
            open_app_for_voice_with(&menu, "   "),
            ("no name".into(), false)
        );
        assert_eq!(
            open_app_for_voice_with(&menu, "Notepad"),
            ("Bloco de Notas opened".into(), true)
        );
        assert_eq!(
            open_app_for_voice_with(&menu, "t3code"),
            ("T3 Code opened".into(), true)
        );
        assert_eq!(
            open_app_for_voice_with(&menu, "Codex"),
            ("ChatGPT opened".into(), true)
        );
        assert_eq!(
            open_app_for_voice_with(&menu, "Claude Desktop"),
            ("Claude opened".into(), true)
        );
        assert_eq!(
            open_app_for_voice_with(&menu, "Claude Code"),
            ("Claude Code opened".into(), true)
        );
        assert_eq!(
            open_app_for_voice_with(&menu, "cal"),
            (
                "Multiple apps match cal: Calculator, Calendar.".into(),
                false
            )
        );
        assert_eq!(
            open_app_for_voice_with(&menu, "xyzzy"),
            ("No app named xyzzy on this computer.".into(), false)
        );

        let mut falha = falso(&["Notepad"]);
        falha.aparece_apos = None;
        assert_eq!(
            open_app_for_voice_with(&falha, "notepad"),
            ("Notepad did not start.".into(), false)
        );
    }
}
