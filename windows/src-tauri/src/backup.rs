// Backup e restauração das configurações do Lumen (Ajustes → Geral): um .zip com um manifest.json (versão
// do app e data) e os arquivos de configuração que o Lumen guarda em %APPDATA%\Coucou.
//
// O que NUNCA entra: senhas, chaves e tokens (ficam no Credential Manager), históricos cifrados, conversas,
// mensagens, e-mails, notas e tarefas. Também ficam de fora o que dá poder ao app (permissões do Mochi,
// autorizações do agente de PC, ajudantes, a ligação com o celular e os ganchos dos agentes): uma
// restauração não liga nada disso, só o dono, pelas telas próprias. A lista de arquivos é fechada
// (`INCLUDED`); nada fora dela é lido do zip nem escrito em disco.
//
// Restaurar: o dono escolhe o arquivo, vê o que vai mudar, e só então clica em "Restaurar". Antes de
// escrever, o Lumen guarda um zip datado dos arquivos de agora. Depois pede para reiniciar.
//
// A ideia de backup com manifest e restauração com pré-visualização vem do ConfigBackup.cs do BrimDeck
// (Apache-2.0, outro programa); o código aqui é do Lumen.

use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use tauri::{AppHandle, WebviewWindow};

pub const MANIFEST_NAME: &str = "manifest.json";
const FORMAT: u32 = 1;
const APP_NAME: &str = "Lumen";
/// Um arquivo de configuração do Lumen tem poucos KB; mais que isto não é um backup nosso.
const MAX_FILE: u64 = 2 * 1024 * 1024;
const MAX_ENTRIES: usize = 64;

/// Nome no zip do arquivo cifrado de memória pessoal.
pub const MEMORIA_ARCHIVE_NAME: &str = "proativo/memoria.lumen";

/// Os arquivos que entram no backup, com o nome que a tela mostra.
/// `Flow/history.json` (selado com DPAPI) e `Flow/stats.json` nunca entram.
#[cfg_attr(not(test), allow(dead_code))]
pub const INCLUDED: &[(&str, &str)] = &[
    ("settings.json", "Configurações gerais"),
    ("chat-proprio.json", "Chat do próprio Lumen"),
    ("github-conta.json", "Escolha da conta do GitHub"),
    ("orbit.json", "Pasta do Orbit"),
    ("Flow/words.json", "Dicionário e substituições"),
    ("Flow/snippets.json", "Frases-atalho"),
    ("Flow/styles.json", "Estilos por app"),
    ("Flow/prefs.json", "Preferências do ditado"),
    (MEMORIA_ARCHIVE_NAME, "Memória pessoal"),
];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BackupRoot {
    ConfigDir,
    FlowDir,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum JsonShape {
    Object,
    Array,
}

#[derive(Clone, Copy, Debug)]
struct BackupSpec {
    archive_name: &'static str,
    disk_name: &'static str,
    label: &'static str,
    root: BackupRoot,
    shape: JsonShape,
}

const SPECS: &[BackupSpec] = &[
    BackupSpec {
        archive_name: "settings.json",
        disk_name: "settings.json",
        label: "Configurações gerais",
        root: BackupRoot::ConfigDir,
        shape: JsonShape::Object,
    },
    BackupSpec {
        archive_name: "chat-proprio.json",
        disk_name: "chat-proprio.json",
        label: "Chat do próprio Lumen",
        root: BackupRoot::ConfigDir,
        shape: JsonShape::Object,
    },
    BackupSpec {
        archive_name: "github-conta.json",
        disk_name: "github-conta.json",
        label: "Escolha da conta do GitHub",
        root: BackupRoot::ConfigDir,
        shape: JsonShape::Object,
    },
    BackupSpec {
        archive_name: "orbit.json",
        disk_name: "orbit.json",
        label: "Pasta do Orbit",
        root: BackupRoot::ConfigDir,
        shape: JsonShape::Object,
    },
    BackupSpec {
        archive_name: "Flow/words.json",
        disk_name: "words.json",
        label: "Dicionário e substituições",
        root: BackupRoot::FlowDir,
        shape: JsonShape::Object,
    },
    BackupSpec {
        archive_name: "Flow/snippets.json",
        disk_name: "snippets.json",
        label: "Frases-atalho",
        root: BackupRoot::FlowDir,
        shape: JsonShape::Array,
    },
    BackupSpec {
        archive_name: "Flow/styles.json",
        disk_name: "styles.json",
        label: "Estilos por app",
        root: BackupRoot::FlowDir,
        shape: JsonShape::Array,
    },
    BackupSpec {
        archive_name: "Flow/prefs.json",
        disk_name: "prefs.json",
        label: "Preferências do ditado",
        root: BackupRoot::FlowDir,
        shape: JsonShape::Object,
    },
];

fn spec_of(name: &str) -> Option<&'static BackupSpec> {
    SPECS.iter().find(|s| s.archive_name == name)
}

#[derive(Clone, Debug)]
pub struct BackupDirs {
    pub config_dir: PathBuf,
    pub flow_dir: PathBuf,
}

impl BackupDirs {
    #[cfg(test)]
    pub fn new(config_dir: impl Into<PathBuf>, flow_dir: impl Into<PathBuf>) -> Self {
        Self {
            config_dir: config_dir.into(),
            flow_dir: flow_dir.into(),
        }
    }

    pub fn system() -> Self {
        Self {
            config_dir: crate::platform::config_dir(),
            flow_dir: crate::flow::store::Store::folder(),
        }
    }

    #[cfg(test)]
    fn for_config_only(config_dir: &Path) -> Self {
        Self {
            config_dir: config_dir.to_path_buf(),
            flow_dir: config_dir.join("Flow"),
        }
    }

    fn path_for(&self, archive_name: &str) -> Option<PathBuf> {
        let spec = spec_of(archive_name)?;
        Some(match spec.root {
            BackupRoot::ConfigDir => self.config_dir.join(spec.disk_name),
            BackupRoot::FlowDir => self.flow_dir.join(spec.disk_name),
        })
    }

    pub fn proativo_dir(&self) -> PathBuf {
        self.config_dir.join("proativo")
    }
}

/// Chaves do settings.json que dizem respeito a este computador ou dão poder ao app. Não saem no backup
/// e a restauração mantém o valor de agora (os ajustes do celular são todos `phone*`).
fn is_machine_key(key: &str) -> bool {
    key.starts_with("phone")
        || matches!(
            key,
            "hooksInstalled"
                | "planRelayInstalled"
                | "autostart"
                | "agyApprovalsEnabled"
                | "actionCardsPilot"
        )
}

/// Endereços que o dono escreveu e que podem trazer usuário e senha (`https://usuario:senha@host`).
const URL_KEYS: &[&str] = &["ollamaUrl", "lmstudioUrl", "customUrl"];

fn has_userinfo(url: &str) -> bool {
    let Some((_, rest)) = url.split_once("://") else {
        return url.contains('@');
    };
    rest.split(['/', '?', '#'])
        .next()
        .unwrap_or("")
        .contains('@')
}

pub fn label_of(name: &str) -> Option<&'static str> {
    if name == MEMORIA_ARCHIVE_NAME {
        return Some("Memória pessoal");
    }
    spec_of(name).map(|s| s.label)
}

/// Só os nomes da lista fechada: nada de caminho, barra invertida ou `..`.
pub fn is_allowed(name: &str) -> bool {
    label_of(name).is_some()
}

/// O settings.json como vai para o backup: sem o que é deste computador e sem endereços com senha.
pub fn portable_settings(value: &Value) -> Value {
    let Value::Object(map) = value else {
        return Value::Object(Map::new());
    };
    let mut out = Map::new();
    for (key, v) in map {
        if is_machine_key(key) {
            continue;
        }
        if URL_KEYS.contains(&key.as_str()) && v.as_str().is_some_and(has_userinfo) {
            continue;
        }
        out.insert(key.clone(), v.clone());
    }
    Value::Object(out)
}

/// O settings.json que a restauração grava: o do backup (de novo sem o que não pode entrar) e, por cima,
/// as chaves deste computador como estão agora.
pub fn merged_settings(current: Option<&Value>, incoming: &Value) -> Value {
    let Value::Object(mut out) = portable_settings(incoming) else {
        return Value::Object(Map::new());
    };
    if let Some(Value::Object(now)) = current {
        for (key, v) in now {
            if is_machine_key(key) {
                out.insert(key.clone(), v.clone());
            }
        }
    }
    Value::Object(out)
}

/// O Flow/prefs.json como vai para o backup: sem o microfone específico deste computador (`mic`).
pub fn portable_flow_prefs(value: &Value) -> Value {
    let Value::Object(map) = value else {
        return Value::Object(Map::new());
    };
    let mut out = Map::new();
    for (key, v) in map {
        if key == "mic" {
            continue;
        }
        out.insert(key.clone(), v.clone());
    }
    Value::Object(out)
}

/// O Flow/prefs.json que a restauração grava: preserva o microfone local (`mic`) deste computador.
pub fn merged_flow_prefs(current: Option<&Value>, incoming: &Value) -> Value {
    let Value::Object(mut out) = portable_flow_prefs(incoming) else {
        return Value::Object(Map::new());
    };
    if let Some(Value::Object(now)) = current {
        if let Some(mic) = now.get("mic") {
            out.insert("mic".into(), mic.clone());
        }
    }
    Value::Object(out)
}

fn validate_value(name: &str, value: &Value) -> Result<(), String> {
    let Some(spec) = spec_of(name) else {
        return Err("O backup está danificado.".into());
    };
    let shape_ok = match spec.shape {
        JsonShape::Object => value.is_object(),
        JsonShape::Array => value.is_array(),
    };
    if !shape_ok {
        return Err("O backup está danificado.".into());
    }
    match name {
        "Flow/snippets.json" => {
            let snippets: Vec<crate::flow::text::Snippet> =
                serde_json::from_value(value.clone())
                    .map_err(|_| "O backup de frases-atalho está danificado.".to_string())?;
            crate::flow::text::validate_snippets(&snippets)?;
        }
        "Flow/words.json" => {
            let _: crate::flow::store::Words = serde_json::from_value(value.clone())
                .map_err(|_| "O backup do dicionário está danificado.".to_string())?;
        }
        "Flow/styles.json" => {
            let _: Vec<crate::flow::store::AppStyle> = serde_json::from_value(value.clone())
                .map_err(|_| "O backup de estilos está danificado.".to_string())?;
        }
        _ => {}
    }
    Ok(())
}

/// O arquivo como vai para o backup (`settings.json` e `Flow/prefs.json` são filtrados).
fn exported(name: &str, bytes: &[u8]) -> Option<Vec<u8>> {
    let value: Value = serde_json::from_slice(bytes).ok()?;
    validate_value(name, &value).ok()?;
    let value = match name {
        "settings.json" => portable_settings(&value),
        "Flow/prefs.json" => portable_flow_prefs(&value),
        _ => value,
    };
    serde_json::to_vec_pretty(&value).ok()
}

// ── Manifest ──────────────────────────────────────────────────────────────────

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    pub format: u32,
    pub app: String,
    /// A versão do Lumen que fez o backup.
    pub version: String,
    /// Data e hora locais, `2026-12-08 10:20`.
    pub created_at: String,
    pub files: Vec<String>,
}

pub fn build_manifest(version: &str, created_at: &str, files: &[String]) -> Manifest {
    Manifest {
        format: FORMAT,
        app: APP_NAME.into(),
        version: version.into(),
        created_at: created_at.into(),
        files: files.to_vec(),
    }
}

pub fn parse_manifest(bytes: &[u8]) -> Result<Manifest, String> {
    let manifest: Manifest = serde_json::from_slice(bytes)
        .map_err(|_| "Este arquivo não é um backup do Lumen.".to_string())?;
    if manifest.app != APP_NAME {
        return Err("Este arquivo não é um backup do Lumen.".into());
    }
    if manifest.format == 0 || manifest.format > FORMAT {
        return Err("Este backup é de uma versão do Lumen mais nova que esta. Atualize o Lumen e tente de novo.".into());
    }
    Ok(manifest)
}

/// Aviso quando o backup vem de uma versão mais nova do que a que roda.
pub fn version_note(backup_version: &str, running: &str) -> Option<String> {
    crate::update::is_newer(backup_version, running).then(|| {
        format!("Este backup foi feito na versão {backup_version}, mais nova que a {running}. Alguns ajustes podem não ser reconhecidos.")
    })
}

// ── O que a restauração vai mudar ─────────────────────────────────────────────

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum State {
    /// O arquivo ainda não existe aqui.
    New,
    /// Existe e tem conteúdo diferente: `changed` ajustes mudam.
    Changes,
    Same,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    pub name: String,
    pub label: String,
    pub state: State,
    /// Quantos ajustes de primeiro nível mudam (só com `Changes`).
    pub changed: usize,
}

/// Quantas chaves de primeiro nível (ou itens, no caso de listas) diferem entre dois JSON.
fn changed_keys(current: &Value, incoming: &Value) -> usize {
    match (current, incoming) {
        (Value::Object(a), Value::Object(b)) => {
            let mut keys: Vec<&String> = a.keys().chain(b.keys()).collect();
            keys.sort();
            keys.dedup();
            keys.into_iter().filter(|k| a.get(*k) != b.get(*k)).count()
        }
        (Value::Array(a), Value::Array(b)) => {
            if a == b {
                0
            } else {
                let mut diff = 0usize;
                for item in b {
                    if !a.contains(item) {
                        diff += 1;
                    }
                }
                for item in a {
                    if !b.contains(item) {
                        diff += 1;
                    }
                }
                diff.max(1)
            }
        }
        _ => usize::from(current != incoming),
    }
}

/// `current`: o que há agora em disco (None: não existe); `final_value`: o que será gravado.
pub fn plan_item(name: &str, current: Option<&Value>, final_value: &Value) -> Option<Item> {
    let label = label_of(name)?;
    let (state, changed) = match current {
        None => (State::New, 0),
        Some(now) => match changed_keys(now, final_value) {
            0 => (State::Same, 0),
            n => (State::Changes, n),
        },
    };
    Some(Item {
        name: name.into(),
        label: label.into(),
        state,
        changed,
    })
}

// ── Zip ───────────────────────────────────────────────────────────────────────

/// Os arquivos da lista que existem em `dirs` e são válidos, já prontos para o backup.
pub fn collect_dirs(dirs: &BackupDirs) -> Vec<(String, Vec<u8>)> {
    let mut out: Vec<(String, Vec<u8>)> = SPECS
        .iter()
        .filter_map(|spec| {
            let path = dirs.path_for(spec.archive_name)?;
            let bytes = std::fs::read(path).ok()?;
            Some((
                spec.archive_name.to_string(),
                exported(spec.archive_name, &bytes)?,
            ))
        })
        .collect();
    let mem_path = dirs.proativo_dir().join(crate::proativo::memoria::ARQUIVO);
    if let Ok(bytes) = std::fs::read(mem_path) {
        if bytes.len() as u64 <= MAX_FILE && crate::proativo::memoria::parece_arquivo_valido(&bytes)
        {
            out.push((MEMORIA_ARCHIVE_NAME.to_string(), bytes));
        }
    }
    out
}

/// Os arquivos da lista que existem em `config_dir` (e `config_dir/Flow`), já prontos para o backup.
#[cfg(test)]
pub fn collect(config_dir: &Path) -> Vec<(String, Vec<u8>)> {
    collect_dirs(&BackupDirs::for_config_only(config_dir))
}

pub fn write_zip(
    dest: &Path,
    files: &[(String, Vec<u8>)],
    version: &str,
    created_at: &str,
) -> Result<(), String> {
    let names: Vec<String> = files.iter().map(|(n, _)| n.clone()).collect();
    let manifest = serde_json::to_vec_pretty(&build_manifest(version, created_at, &names))
        .map_err(|e| e.to_string())?;
    let file = std::fs::File::create(dest)
        .map_err(|_| "Não consegui criar o arquivo do backup.".to_string())?;
    let mut zip = zip::ZipWriter::new(file);
    let options = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated);
    let mut put = |name: &str, bytes: &[u8]| -> Result<(), String> {
        zip.start_file(name, options).map_err(|e| e.to_string())?;
        zip.write_all(bytes)
            .map_err(|_| "Não consegui gravar o backup.".to_string())
    };
    put(MANIFEST_NAME, &manifest)?;
    for (name, bytes) in files {
        put(name, bytes)?;
    }
    zip.finish()
        .map_err(|_| "Não consegui terminar o backup.".to_string())?;
    Ok(())
}

#[derive(Clone, Debug)]
pub struct Incoming {
    pub manifest: Manifest,
    /// Só nomes de `INCLUDED`, cada um um JSON de objeto.
    pub files: Vec<(String, Value)>,
    /// Conteúdo cifrado de `proativo/memoria.lumen`, se presente no backup.
    pub memoria: Option<Vec<u8>>,
}

/// Lê e confere o zip: manifest válido, só arquivos da lista, tamanhos pequenos, JSON de objeto. Nada vai
/// para o disco aqui.
pub fn read_zip(path: &Path) -> Result<Incoming, String> {
    let file =
        std::fs::File::open(path).map_err(|_| "Não consegui abrir o arquivo.".to_string())?;
    let mut archive = zip::ZipArchive::new(file)
        .map_err(|_| "Este arquivo não é um backup do Lumen.".to_string())?;
    if archive.len() > MAX_ENTRIES {
        return Err("Este arquivo não é um backup do Lumen.".into());
    }
    let mut manifest = None;
    let mut files = Vec::new();
    let mut memoria = None;
    for i in 0..archive.len() {
        let entry = archive
            .by_index(i)
            .map_err(|_| "O backup está danificado.".to_string())?;
        if entry.is_dir() {
            continue;
        }
        let name = entry.name().to_string();
        let wanted = name == MANIFEST_NAME || is_allowed(&name);
        if !wanted {
            continue; // qualquer outro nome é ignorado: nunca vira arquivo em disco
        }
        if entry.size() > MAX_FILE {
            return Err("O backup tem um arquivo grande demais para ser nosso.".into());
        }
        let mut bytes = Vec::new();
        entry
            .take(MAX_FILE + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| "O backup está danificado.".to_string())?;
        if bytes.len() as u64 > MAX_FILE {
            return Err("O backup tem um arquivo grande demais para ser nosso.".into());
        }
        if name == MANIFEST_NAME {
            manifest = Some(parse_manifest(&bytes)?);
        } else if name == MEMORIA_ARCHIVE_NAME {
            if !crate::proativo::memoria::parece_arquivo_valido(&bytes) {
                return Err("O backup da memória está danificado.".into());
            }
            memoria = Some(bytes);
        } else {
            let value: Value = serde_json::from_slice(&bytes)
                .map_err(|_| "O backup está danificado.".to_string())?;
            validate_value(&name, &value)?;
            files.push((name, value));
        }
    }
    let manifest = manifest.ok_or_else(|| "Este arquivo não é um backup do Lumen.".to_string())?;
    if files.is_empty() && memoria.is_none() {
        return Err("Este backup está vazio.".into());
    }
    Ok(Incoming {
        manifest,
        files,
        memoria,
    })
}

fn read_json(path: &Path) -> Option<Value> {
    serde_json::from_slice(&std::fs::read(path).ok()?).ok()
}

/// O que será gravado para cada arquivo do backup, com o que há agora.
pub fn final_files_dirs(
    dirs: &BackupDirs,
    incoming: &Incoming,
) -> Vec<(String, Value, Option<Value>)> {
    incoming
        .files
        .iter()
        .filter_map(|(name, value)| {
            let path = dirs.path_for(name)?;
            let current = read_json(&path);
            let value = match name.as_str() {
                "settings.json" => merged_settings(current.as_ref(), value),
                "Flow/prefs.json" => merged_flow_prefs(current.as_ref(), value),
                _ => value.clone(),
            };
            Some((name.clone(), value, current))
        })
        .collect()
}

#[cfg(test)]
pub fn final_files(config_dir: &Path, incoming: &Incoming) -> Vec<(String, Value, Option<Value>)> {
    final_files_dirs(&BackupDirs::for_config_only(config_dir), incoming)
}

pub fn preview_dirs(dirs: &BackupDirs, incoming: &Incoming) -> Vec<Item> {
    let mut items: Vec<Item> = final_files_dirs(dirs, incoming)
        .iter()
        .filter_map(|(name, value, current)| plan_item(name, current.as_ref(), value))
        .collect();
    if let Some(mem_bytes) = incoming.memoria.as_deref() {
        let path = dirs.proativo_dir().join(crate::proativo::memoria::ARQUIVO);
        let (state, changed) = match std::fs::read(&path) {
            Err(_) => (State::New, 0),
            Ok(atual) if atual == mem_bytes => (State::Same, 0),
            Ok(_) => (State::Changes, 1),
        };
        items.push(Item {
            name: MEMORIA_ARCHIVE_NAME.into(),
            label: "Memória pessoal".into(),
            state,
            changed,
        });
    }
    items
}

#[cfg(test)]
pub fn preview(config_dir: &Path, incoming: &Incoming) -> Vec<Item> {
    preview_dirs(&BackupDirs::for_config_only(config_dir), incoming)
}

type FileSnapshots = Vec<(String, Option<Vec<u8>>)>;

/// Snapshot every target before writing; a failed read aborts before any mutation.
fn snapshot_files_dirs(
    dirs: &BackupDirs,
    files: &[(String, Value, Option<Value>)],
) -> Result<FileSnapshots, String> {
    files
        .iter()
        .filter(|(name, _, _)| is_allowed(name))
        .map(|(name, _, _)| {
            let path = dirs
                .path_for(name)
                .ok_or_else(|| format!("Não consegui resolver {name}; nada foi mudado."))?;
            match std::fs::read(&path) {
                Ok(bytes) => Ok((name.clone(), Some(bytes))),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok((name.clone(), None)),
                Err(_) => Err(format!("Não consegui ler {name}; nada foi mudado.")),
            }
        })
        .collect()
}

#[cfg(test)]
fn snapshot_files(
    config_dir: &Path,
    files: &[(String, Value, Option<Value>)],
) -> Result<FileSnapshots, String> {
    snapshot_files_dirs(&BackupDirs::for_config_only(config_dir), files)
}

fn snapshot_error_dirs(
    dirs: &BackupDirs,
    files: &[(String, Value, Option<Value>)],
) -> Result<FileSnapshots, String> {
    snapshot_files_dirs(dirs, files)
}

/// Restore originals after a partial write; retain the recovery ZIP regardless of rollback outcome.
fn rollback_files_dirs(
    dirs: &BackupDirs,
    originals: &[(String, Option<Vec<u8>>)],
) -> Result<(), String> {
    let mut failures = Vec::new();
    for (name, original) in originals.iter().rev() {
        let Some(path) = dirs.path_for(name) else {
            failures.push(name.as_str());
            continue;
        };
        let result = match original {
            Some(bytes) => restore_file_atomic(&path, bytes),
            None => match std::fs::remove_file(&path) {
                Ok(()) => Ok(()),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
                Err(e) => Err(e),
            },
        };
        if result.is_err() {
            failures.push(name.as_str());
        }
    }
    if failures.is_empty() {
        Ok(())
    } else {
        Err(format!("Falha ao reverter: {}.", failures.join(", ")))
    }
}

fn restore_file_atomic(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::sync::atomic::{AtomicU64, Ordering};
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let temp = path.with_extension(format!(
        "json.rollback-{}-{}",
        std::process::id(),
        SEQ.fetch_add(1, Ordering::Relaxed)
    ));
    let write_res = std::fs::File::create(&temp).and_then(|mut f| {
        f.write_all(bytes)?;
        f.sync_all()
    });
    if let Err(e) = write_res {
        let _ = std::fs::remove_file(&temp);
        return Err(e);
    }
    match std::fs::rename(&temp, path) {
        Ok(()) => Ok(()),
        Err(first) => {
            // Windows rename does not replace an existing file; use ReplaceFileW/MoveFileExW there.
            #[cfg(windows)]
            {
                use std::os::windows::ffi::OsStrExt;
                let to_wide = |p: &Path| {
                    p.as_os_str()
                        .encode_wide()
                        .chain(std::iter::once(0))
                        .collect::<Vec<_>>()
                };
                let src = to_wide(&temp);
                let dst = to_wide(path);
                let replaced = unsafe {
                    ::windows::Win32::Storage::FileSystem::MoveFileExW(
                        ::windows::core::PCWSTR(src.as_ptr()),
                        ::windows::core::PCWSTR(dst.as_ptr()),
                        ::windows::Win32::Storage::FileSystem::MOVE_FILE_FLAGS(0x1 | 0x8),
                    )
                };
                if replaced.is_ok() {
                    return Ok(());
                }
            }
            let _ = std::fs::remove_file(&temp);
            Err(first)
        }
    }
}

fn write_files_with_rollback_dirs(
    dirs: &BackupDirs,
    files: &[(String, Value, Option<Value>)],
    originals: &[(String, Option<Vec<u8>>)],
) -> Result<usize, String> {
    write_files_with_rollback_using_dirs(dirs, files, originals, |dirs, items, changed| {
        write_files_tracked_dirs(dirs, items, changed)
    })
}

fn write_files_tracked_dirs(
    dirs: &BackupDirs,
    files: &[(String, Value, Option<Value>)],
    changed: &mut Vec<String>,
) -> Result<usize, String> {
    // Re-validate every file (including Flow/snippets.json) before mutating disk.
    for (name, value, _) in files {
        if is_allowed(name) {
            validate_value(name, value)?;
        }
    }
    let mut written = 0;
    for (name, value, _) in files {
        let Some(dest) = dirs.path_for(name) else {
            continue;
        };
        let bytes = serde_json::to_vec_pretty(value).map_err(|e| e.to_string())?;
        if let Some(parent) = dest.parent() {
            crate::platform::ensure_private_dir(parent)
                .map_err(|_| "Não consegui gravar os arquivos.".to_string())?;
        }
        restore_file_atomic(&dest, &bytes)
            .map_err(|_| "Não consegui gravar os arquivos.".to_string())?;
        changed.push(name.clone());
        written += 1;
    }
    Ok(written)
}

#[cfg(test)]
fn write_files_tracked(
    config_dir: &Path,
    files: &[(String, Value, Option<Value>)],
    changed: &mut Vec<String>,
) -> Result<usize, String> {
    write_files_tracked_dirs(&BackupDirs::for_config_only(config_dir), files, changed)
}

fn write_files_with_rollback_using_dirs<F>(
    dirs: &BackupDirs,
    files: &[(String, Value, Option<Value>)],
    originals: &[(String, Option<Vec<u8>>)],
    write: F,
) -> Result<usize, String>
where
    F: FnOnce(
        &BackupDirs,
        &[(String, Value, Option<Value>)],
        &mut Vec<String>,
    ) -> Result<usize, String>,
{
    let mut changed = Vec::new();
    match write(dirs, files, &mut changed) {
        Ok(count) => Ok(count),
        Err(error) => match rollback_files_dirs(
            dirs,
            &originals
                .iter()
                .filter(|(name, _)| changed.contains(name))
                .cloned()
                .collect::<Vec<_>>(),
        ) {
            Ok(()) => Err(error),
            Err(rollback) => Err(format!("{error} {rollback}")),
        },
    }
}

#[cfg(test)]
fn write_files_with_rollback_using<F>(
    config_dir: &Path,
    files: &[(String, Value, Option<Value>)],
    originals: &[(String, Option<Vec<u8>>)],
    write: F,
) -> Result<usize, String>
where
    F: FnOnce(&Path, &[(String, Value, Option<Value>)], &mut Vec<String>) -> Result<usize, String>,
{
    let dirs = BackupDirs::for_config_only(config_dir);
    write_files_with_rollback_using_dirs(&dirs, files, originals, |d, items, changed| {
        write(&d.config_dir, items, changed)
    })
}

// ── Telas ─────────────────────────────────────────────────────────────────────

fn stamp() -> (String, String) {
    let t = crate::platform::local_time();
    (
        format!(
            "{:04}-{:02}-{:02} {:02}:{:02}",
            t.year, t.month, t.day, t.hour, t.minute
        ),
        format!(
            "{:04}{:02}{:02}-{:02}{:02}{:02}",
            t.year, t.month, t.day, t.hour, t.minute, t.second
        ),
    )
}

fn file_name_of(path: &Path) -> String {
    path.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default()
}

/// Onde ficam os zips datados do que havia antes de uma restauração.
fn safety_dir() -> PathBuf {
    crate::platform::local_dir().join("Backups")
}

/// O backup escolhido, esperando o clique em "Restaurar".
static PENDING: Mutex<Option<Incoming>> = Mutex::new(None);

fn pending() -> MutexGuard<'static, Option<Incoming>> {
    PENDING.lock().unwrap_or_else(PoisonError::into_inner)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Made {
    pub file_name: String,
    pub labels: Vec<String>,
}

/// "Fazer backup das configurações": o seletor do sistema para salvar, e o zip.
#[tauri::command]
pub async fn backup_criar(window: WebviewWindow, app: AppHandle) -> Result<Option<Made>, String> {
    crate::window_guard::only_hub(&window)?;
    let (human, file_stamp) = stamp();
    let suggested = format!("Lumen-backup-{}.zip", &file_stamp[..8]);
    let picked = tauri::async_runtime::spawn_blocking(move || {
        crate::platform::save_zip_file(&app, &suggested, "Salvar o backup do Lumen")
    })
    .await
    .map_err(|_| "Não foi possível abrir o seletor de arquivos.".to_string())?;
    let Some(dest) = picked else { return Ok(None) };
    let files = collect_dirs(&BackupDirs::system());
    if files.is_empty() {
        return Err("Ainda não há configurações para guardar.".into());
    }
    let dest = PathBuf::from(dest);
    write_zip(&dest, &files, crate::update::current_version(), &human)?;
    let labels = files
        .iter()
        .filter_map(|(n, _)| label_of(n).map(str::to_string))
        .collect();
    Ok(Some(Made {
        file_name: file_name_of(&dest),
        labels,
    }))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    pub created_at: String,
    pub version: String,
    pub note: Option<String>,
    pub items: Vec<Item>,
}

/// "Restaurar backup…": o seletor do sistema para abrir, a conferência do arquivo e a lista do que muda.
/// Nada é gravado aqui.
#[tauri::command]
pub async fn backup_abrir(
    window: WebviewWindow,
    app: AppHandle,
) -> Result<Option<Preview>, String> {
    crate::window_guard::only_hub(&window)?;
    let picked = tauri::async_runtime::spawn_blocking(move || {
        crate::platform::pick_zip_file(&app, "Escolher o backup do Lumen")
    })
    .await
    .map_err(|_| "Não foi possível abrir o seletor de arquivos.".to_string())?;
    let Some(path) = picked else { return Ok(None) };
    let incoming = read_zip(Path::new(&path))?;
    let items = preview_dirs(&BackupDirs::system(), &incoming);
    let result = Preview {
        created_at: incoming.manifest.created_at.clone(),
        version: incoming.manifest.version.clone(),
        note: version_note(&incoming.manifest.version, crate::update::current_version()),
        items,
    };
    *pending() = Some(incoming);
    Ok(Some(result))
}

/// "Desistir" na lista do que vai mudar.
#[tauri::command]
pub fn backup_cancelar(window: WebviewWindow) -> Result<(), String> {
    crate::window_guard::only_hub(&window)?;
    *pending() = None;
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Restored {
    pub count: usize,
    /// O nome do zip com o que havia antes.
    pub saved_as: String,
    /// Aviso quando a memória pessoal não pôde ser mesclada (cofre bloqueado/ilegível).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub warning: Option<String>,
}

/// Resultado da restauração filtrada de `proativo/memoria.lumen`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RestauracaoMemoria {
    Aplicada(bool),
    IgnoradaComAviso(String),
}

/// Restaura `proativo/memoria.lumen` filtrando por `memoria::restaurar`:
/// - itens esquecidos depois do backup e períodos privados não voltam;
/// - fontes desligadas continuam desligadas;
/// - se o cofre atual estiver bloqueado ou o arquivo não abrir, mantém a memória intacta e devolve aviso.
pub fn restaurar_memoria_em_com(
    proativo_dir: &Path,
    backup_bytes: &[u8],
    fonte: &dyn crate::proativo::memoria::FonteDeChave,
    privado: bool,
    registro: &dyn Fn(&str),
) -> RestauracaoMemoria {
    let arquivo_atual = proativo_dir.join(crate::proativo::memoria::ARQUIVO);
    let arquivo_existia = arquivo_atual.exists();
    let mut cofre = crate::proativo::memoria::Cofre::abrir_com(proativo_dir, fonte, registro);
    if cofre.estado().is_none() {
        return RestauracaoMemoria::IgnoradaComAviso(
            "A memória pessoal está bloqueada ou o arquivo atual não abriu; os outros ajustes foram restaurados sem trocar a memória.".to_string(),
        );
    }
    let Some(backup_estado) = crate::proativo::memoria::decifrar_estado(backup_bytes, fonte) else {
        return RestauracaoMemoria::IgnoradaComAviso(
            "Não foi possível abrir a memória deste backup; a memória atual foi mantida."
                .to_string(),
        );
    };
    if privado {
        return RestauracaoMemoria::IgnoradaComAviso(
            "Modo privado ligado: a memória do backup não foi restaurada.".to_string(),
        );
    }
    let Some(estado) = cofre.estado_mut() else {
        return RestauracaoMemoria::IgnoradaComAviso(
            "A memória pessoal está bloqueada; a memória atual foi mantida.".to_string(),
        );
    };
    if !arquivo_existia {
        estado.fontes_sem_aprendizado = backup_estado.fontes_sem_aprendizado;
        estado.esquecidos = backup_estado.esquecidos;
        estado.periodos_privados = backup_estado
            .periodos_privados
            .into_iter()
            .filter(|p| p.fim_ms.is_some())
            .collect();
    } else {
        for criterio in backup_estado.esquecidos {
            if !estado.esquecidos.contains(&criterio) {
                estado.esquecidos.push(criterio);
            }
        }
        for periodo in backup_estado.periodos_privados {
            if periodo.fim_ms.is_some() && !estado.periodos_privados.contains(&periodo) {
                estado.periodos_privados.push(periodo);
            }
        }
    }
    let restauradas = crate::proativo::memoria::restaurar(estado, &backup_estado.memorias, privado);
    if !arquivo_existia || restauradas > 0 {
        if cofre.gravar().is_err() {
            return RestauracaoMemoria::IgnoradaComAviso(
                "Não foi possível gravar a memória restaurada; a memória atual foi mantida."
                    .to_string(),
            );
        }
        return RestauracaoMemoria::Aplicada(true);
    }
    RestauracaoMemoria::Aplicada(false)
}

/// "Restaurar": guarda um zip datado do que há agora e só então grava.
#[tauri::command]
pub fn backup_restaurar(window: WebviewWindow, app: AppHandle) -> Result<Restored, String> {
    crate::window_guard::only_hub(&window)?;
    let Some(incoming) = pending().take() else {
        return Err("Escolha o backup de novo.".into());
    };
    let dirs = BackupDirs::system();
    let files = final_files_dirs(&dirs, &incoming);
    let originals = snapshot_error_dirs(&dirs, &files)?;

    let (human, file_stamp) = stamp();
    let dir = safety_dir();
    crate::platform::ensure_private_dir(&dir)
        .map_err(|_| "Não consegui guardar o que há agora. Nada foi mudado.".to_string())?;
    let safety = dir.join(format!("antes-de-restaurar-{file_stamp}.zip"));
    // Os arquivos de agora, como estão em disco, sem filtro: é o caminho de volta.
    let mut now: Vec<(String, Vec<u8>)> = originals
        .iter()
        .filter_map(|(name, bytes)| bytes.as_ref().map(|b| (name.clone(), b.clone())))
        .collect();
    if incoming.memoria.is_some() {
        let mem_atual = dirs.proativo_dir().join(crate::proativo::memoria::ARQUIVO);
        if let Ok(bytes) = std::fs::read(mem_atual) {
            now.push((MEMORIA_ARCHIVE_NAME.to_string(), bytes));
        }
    }
    if !now.is_empty() {
        write_zip(&safety, &now, crate::update::current_version(), &human)
            .map_err(|_| "Não consegui guardar o que há agora. Nada foi mudado.".to_string())?;
    }
    // Nada grava as configurações da memória por cima do que está sendo restaurado.
    crate::settings::block_saves(true);
    let mut count = match write_files_with_rollback_dirs(&dirs, &files, &originals) {
        Ok(count) => count,
        Err(e) => {
            crate::settings::block_saves(false);
            return Err(e);
        }
    };
    let mut warning = None;
    if let Some(mem_bytes) = incoming.memoria.as_deref() {
        let privado = crate::proativo::silencio::modos_no_app().privado;
        match restaurar_memoria_em_com(
            &dirs.proativo_dir(),
            mem_bytes,
            &crate::proativo::memoria::CredentialManager,
            privado,
            &|m| crate::log::line(m),
        ) {
            RestauracaoMemoria::Aplicada(alterou) => {
                crate::proativo::memoria_hub::recarregar_apos_restauracao();
                if alterou {
                    count += 1;
                }
            }
            RestauracaoMemoria::IgnoradaComAviso(aviso) => {
                warning = Some(aviso);
            }
        }
    }
    crate::log::line(format!("backup: restored {count} file(s), restarting"));
    // O Lumen guarda as configurações na memória: reinicia sozinho, depois de a tela dizer isso.
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(1500));
        app.restart();
    });
    Ok(Restored {
        count,
        saved_as: if now.is_empty() {
            String::new()
        } else {
            file_name_of(&safety)
        },
        warning,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("lumen-backup-test-{}-{tag}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn only_the_closed_list_of_files_is_allowed() {
        for ok in [
            "settings.json",
            "chat-proprio.json",
            "github-conta.json",
            "orbit.json",
        ] {
            assert!(is_allowed(ok), "{ok}");
        }
        for bad in [
            "../settings.json",
            "..\\settings.json",
            "C:\\settings.json",
            "/settings.json",
            "mail/kanban.json",
            "vigia/vigia.json",
            "whatsapp.json",
            "whatsapp-pessoal.json",
            "mochi-permissions.json",
            "computador.json",
            "ajudantes/ajudantes.json",
            "update.json",
            "settings.json.bak",
            "manifest.json",
            "",
        ] {
            assert!(!is_allowed(bad), "{bad}");
        }
    }

    #[test]
    fn nothing_that_grants_power_or_holds_content_is_on_the_list() {
        for (name, _) in INCLUDED {
            for forbidden in [
                "permiss",
                "computador",
                "ajudantes",
                "whatsapp",
                "mail",
                "vigia",
                "kanban",
                "notes",
                "token",
                "secret",
                "key",
            ] {
                assert!(!name.contains(forbidden), "{name}");
            }
        }
    }

    #[test]
    fn snapshot_fails_before_mutation_and_records_absent_files() {
        let dir = temp_dir("snapshot");
        std::fs::write(dir.join("settings.json"), b"original").unwrap();
        std::fs::create_dir(dir.join("orbit.json")).unwrap();
        let files = vec![
            ("settings.json".into(), json!({"x":1}), None),
            ("orbit.json".into(), json!({"x":2}), None),
        ];
        assert!(snapshot_files(&dir, &files).is_err());
        assert_eq!(
            std::fs::read(dir.join("settings.json")).unwrap(),
            b"original"
        );
        std::fs::remove_dir(dir.join("orbit.json")).unwrap();
        let snap = snapshot_files(&dir, &files).unwrap();
        assert_eq!(snap[0].1.as_deref(), Some(&b"original"[..]));
        assert_eq!(snap[1].1, None);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn selective_write_failure_rolls_back_existing_and_absent_files() {
        let dir = temp_dir("rollback");
        std::fs::write(dir.join("settings.json"), b"before").unwrap();
        let files = vec![
            ("settings.json".into(), json!({"x":1}), None),
            ("orbit.json".into(), json!({"x":2}), None),
        ];
        let originals = snapshot_files(&dir, &files).unwrap();
        let result =
            write_files_with_rollback_using(&dir, &files, &originals, |dir, items, changed| {
                write_files_tracked(dir, &items[..1], changed)?;
                Err("Falha simulada na segunda gravação.".into())
            });
        assert!(result.is_err());
        assert_eq!(std::fs::read(dir.join("settings.json")).unwrap(), b"before");
        assert!(!dir.join("orbit.json").exists());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn settings_leave_without_the_phone_the_hooks_and_urls_with_passwords() {
        let settings = json!({
            "soundVolume": 0.5, "language": "pt-BR", "mochiOutfit": "x",
            "phoneLink": true, "phoneRelay": true, "phoneRelayUrl": "wss://relay.example", "phoneServices": ["a"],
            "hooksInstalled": true, "autostart": true, "agyApprovalsEnabled": true, "actionCardsPilot": true,
            "ollamaUrl": "http://localhost:11434", "customUrl": "https://user:pass@host.example/v1", "lmstudioUrl": "http://u@h:1234",
        });
        let out = portable_settings(&settings);
        assert_eq!(
            out,
            json!({ "soundVolume": 0.5, "language": "pt-BR", "mochiOutfit": "x", "ollamaUrl": "http://localhost:11434" })
        );
        assert_eq!(portable_settings(&json!([1, 2])), json!({}));
    }

    #[test]
    fn userinfo_is_told_from_an_at_sign_in_a_path() {
        assert!(has_userinfo("https://user:pass@host/v1"));
        assert!(has_userinfo("http://token@host"));
        assert!(!has_userinfo("https://host/v1/@me"));
        assert!(!has_userinfo("http://localhost:11434"));
        assert!(!has_userinfo("https://host/?a=b@c"));
    }

    #[test]
    fn a_restore_keeps_this_computers_own_switches() {
        let now = json!({ "language": "en", "phoneLink": true, "hooksInstalled": true, "autostart": false });
        let backup = json!({ "language": "pt-BR", "phoneLink": false, "hooksInstalled": false, "autostart": true, "soundVolume": 1 });
        let merged = merged_settings(Some(&now), &backup);
        assert_eq!(
            merged,
            json!({ "language": "pt-BR", "soundVolume": 1, "phoneLink": true, "hooksInstalled": true, "autostart": false })
        );
        // Sem arquivo agora: o que é deste computador não vem do backup, fica no padrão.
        assert_eq!(
            merged_settings(None, &backup),
            json!({ "language": "pt-BR", "soundVolume": 1 })
        );
    }

    #[test]
    fn the_manifest_names_the_app_the_version_and_the_date() {
        let files = vec!["settings.json".to_string()];
        let bytes =
            serde_json::to_vec(&build_manifest("0.7.59", "2026-12-08 10:20", &files)).unwrap();
        let back = parse_manifest(&bytes).unwrap();
        assert_eq!(back.version, "0.7.59");
        assert_eq!(back.created_at, "2026-12-08 10:20");
        assert_eq!(back.files, files);
        let text = String::from_utf8(bytes).unwrap();
        assert!(text.contains("\"createdAt\"") && text.contains("\"app\":\"Lumen\""));
    }

    #[test]
    fn a_manifest_of_another_app_or_a_newer_format_is_refused() {
        assert!(parse_manifest(b"not json").is_err());
        assert!(parse_manifest(
            br#"{"format":1,"app":"Other","version":"1","createdAt":"x","files":[]}"#
        )
        .is_err());
        assert!(parse_manifest(
            br#"{"format":2,"app":"Lumen","version":"1","createdAt":"x","files":[]}"#
        )
        .is_err());
        assert!(parse_manifest(
            br#"{"format":0,"app":"Lumen","version":"1","createdAt":"x","files":[]}"#
        )
        .is_err());
        assert!(parse_manifest(
            br#"{"format":1,"app":"Lumen","version":"1","createdAt":"x","files":[]}"#
        )
        .is_ok());
    }

    #[test]
    fn a_backup_from_a_newer_version_is_flagged() {
        assert!(version_note("0.8.0", "0.7.59").is_some());
        assert!(version_note("0.7.59", "0.7.59").is_none());
        assert!(version_note("0.7.0", "0.7.59").is_none());
    }

    #[test]
    fn the_preview_tells_new_changed_and_unchanged() {
        let a = json!({ "x": 1, "y": 2 });
        assert_eq!(plan_item("orbit.json", None, &a).unwrap().state, State::New);
        assert_eq!(
            plan_item("orbit.json", Some(&a), &a).unwrap().state,
            State::Same
        );
        let b = json!({ "x": 1, "y": 3, "z": 4 });
        let item = plan_item("orbit.json", Some(&a), &b).unwrap();
        assert_eq!((item.state, item.changed), (State::Changes, 2));
        assert_eq!(item.label, "Pasta do Orbit");
        assert!(plan_item("other.json", None, &a).is_none());
    }

    #[test]
    fn files_are_collected_from_the_list_only_and_secrets_never_come_along() {
        let dir = temp_dir("collect");
        std::fs::write(
            dir.join("settings.json"),
            br#"{"language":"pt-BR","phoneLink":true,"customUrl":"https://a:b@h"}"#,
        )
        .unwrap();
        std::fs::write(dir.join("orbit.json"), br#"{"root":"x"}"#).unwrap();
        std::fs::write(dir.join("whatsapp.json"), br#"{"ignored":["5511"]}"#).unwrap();
        std::fs::write(
            dir.join("mochi-permissions.json"),
            br#"{"alwaysAllow":["x"]}"#,
        )
        .unwrap();
        std::fs::write(dir.join("chat-proprio.json"), b"not json").unwrap();
        let files = collect(&dir);
        let names: Vec<&str> = files.iter().map(|(n, _)| n.as_str()).collect();
        assert_eq!(names, ["settings.json", "orbit.json"]);
        let settings: Value = serde_json::from_slice(&files[0].1).unwrap();
        assert_eq!(settings, json!({ "language": "pt-BR" }));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_backup_makes_the_round_trip_through_a_zip() {
        let dir = temp_dir("roundtrip");
        let files = vec![
            (
                "settings.json".to_string(),
                serde_json::to_vec(&json!({ "language": "pt-BR" })).unwrap(),
            ),
            (
                "orbit.json".to_string(),
                serde_json::to_vec(&json!({ "root": "x", "webPort": 1 })).unwrap(),
            ),
        ];
        let zip_path = dir.join("b.zip");
        write_zip(&zip_path, &files, "0.7.59", "2026-12-08 10:20").unwrap();
        let back = read_zip(&zip_path).unwrap();
        assert_eq!(back.manifest.version, "0.7.59");
        assert_eq!(back.files.len(), 2);
        assert_eq!(
            back.files[0],
            ("settings.json".to_string(), json!({ "language": "pt-BR" }))
        );

        // A pré-visualização e a restauração num diretório de config vazio.
        let config = temp_dir("config");
        let items = preview(&config, &back);
        assert!(items.iter().all(|i| i.state == State::New));
        let planned = final_files(&config, &back);
        let mut changed = Vec::new();
        assert_eq!(
            write_files_tracked(&config, &planned, &mut changed).unwrap(),
            2
        );
        assert_eq!(
            read_json(&config.join("orbit.json")).unwrap(),
            json!({ "root": "x", "webPort": 1 })
        );
        let again = preview(&config, &back);
        assert!(again.iter().all(|i| i.state == State::Same));
        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(&config);
    }

    fn zip_with(path: &Path, entries: &[(&str, &[u8])]) {
        let mut zip = zip::ZipWriter::new(std::fs::File::create(path).unwrap());
        let options = zip::write::SimpleFileOptions::default();
        for (name, bytes) in entries {
            zip.start_file(*name, options).unwrap();
            zip.write_all(bytes).unwrap();
        }
        zip.finish().unwrap();
    }

    const MANIFEST: &[u8] = br#"{"format":1,"app":"Lumen","version":"0.7.59","createdAt":"2026-12-08 10:20","files":[]}"#;

    #[test]
    fn a_zip_never_brings_files_outside_the_list() {
        let dir = temp_dir("evil");
        let path = dir.join("evil.zip");
        zip_with(
            &path,
            &[
                (MANIFEST_NAME, MANIFEST),
                ("../evil.json", b"{}"),
                ("mochi-permissions.json", br#"{"alwaysAllow":["*"]}"#),
                ("settings.json", br#"{"language":"pt-BR"}"#),
            ],
        );
        let back = read_zip(&path).unwrap();
        let names: Vec<&str> = back.files.iter().map(|(n, _)| n.as_str()).collect();
        assert_eq!(names, ["settings.json"]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn broken_or_foreign_zips_are_refused() {
        let dir = temp_dir("refused");
        let no_manifest = dir.join("a.zip");
        zip_with(&no_manifest, &[("settings.json", b"{}")]);
        assert!(read_zip(&no_manifest).is_err());

        let empty = dir.join("b.zip");
        zip_with(&empty, &[(MANIFEST_NAME, MANIFEST)]);
        assert!(read_zip(&empty).is_err());

        let not_json = dir.join("c.zip");
        zip_with(
            &not_json,
            &[(MANIFEST_NAME, MANIFEST), ("settings.json", b"nope")],
        );
        assert!(read_zip(&not_json).is_err());

        let not_object = dir.join("d.zip");
        zip_with(
            &not_object,
            &[(MANIFEST_NAME, MANIFEST), ("settings.json", b"[1]")],
        );
        assert!(read_zip(&not_object).is_err());

        let huge = dir.join("e.zip");
        let big = vec![b' '; (MAX_FILE + 10) as usize];
        zip_with(&huge, &[(MANIFEST_NAME, MANIFEST), ("settings.json", &big)]);
        assert!(read_zip(&huge).is_err());

        let plain = dir.join("f.zip");
        std::fs::write(&plain, b"this is not a zip").unwrap();
        assert!(read_zip(&plain).is_err());
        assert!(read_zip(&dir.join("missing.zip")).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn write_files_tracked_replaces_atomically_and_leaves_no_temp_files() {
        let dir = temp_dir("atomic-write");
        std::fs::write(dir.join("settings.json"), br#"{"old":true}"#).unwrap();
        let files = vec![("settings.json".into(), json!({"new": 1}), None)];
        let mut changed = Vec::new();
        assert_eq!(write_files_tracked(&dir, &files, &mut changed).unwrap(), 1);
        assert_eq!(changed, vec!["settings.json"]);
        let saved: Value =
            serde_json::from_slice(&std::fs::read(dir.join("settings.json")).unwrap()).unwrap();
        assert_eq!(saved, json!({"new": 1}));
        let leftover = std::fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .any(|e| e.file_name().to_string_lossy().contains("rollback"));
        assert!(!leftover);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn flow_files_are_collected_with_portable_prefs_and_history_stats_are_excluded() {
        let config = temp_dir("flow-config");
        let flow = temp_dir("flow-dir");
        let dirs = BackupDirs::new(&config, &flow);

        std::fs::write(config.join("settings.json"), br#"{"language":"pt-BR"}"#).unwrap();
        std::fs::write(
            flow.join("words.json"),
            br#"{"words":["Supabase"],"replacements":[]}"#,
        )
        .unwrap();
        std::fs::write(
            flow.join("snippets.json"),
            r#"[{"id":"s1","trigger":"sig","text":"Abraços","mode":"inside"}]"#.as_bytes(),
        )
        .unwrap();
        std::fs::write(
            flow.join("styles.json"),
            br#"[{"id":"slack","name":"Slack","style":"natural"}]"#,
        )
        .unwrap();
        std::fs::write(
            flow.join("prefs.json"),
            br#"{"enabled":true,"mic":"USB Mic 1","keepDays":30}"#,
        )
        .unwrap();
        std::fs::write(flow.join("history.json"), b"LUMEN-DPAPI-1\nsecret").unwrap();
        std::fs::write(flow.join("stats.json"), br#"{"days":{},"apps":{}}"#).unwrap();

        assert!(!is_allowed("Flow/history.json"));
        assert!(!is_allowed("Flow/stats.json"));

        let files = collect_dirs(&dirs);
        let names: Vec<&str> = files.iter().map(|(n, _)| n.as_str()).collect();
        assert_eq!(
            names,
            [
                "settings.json",
                "Flow/words.json",
                "Flow/snippets.json",
                "Flow/styles.json",
                "Flow/prefs.json"
            ]
        );
        let prefs_bytes = files
            .iter()
            .find(|(n, _)| n == "Flow/prefs.json")
            .unwrap()
            .1
            .as_slice();
        let prefs_val: Value = serde_json::from_slice(prefs_bytes).unwrap();
        assert!(prefs_val.get("mic").is_none());
        assert_eq!(prefs_val.get("keepDays"), Some(&json!(30)));

        let zip_path = config.join("flow-backup.zip");
        write_zip(&zip_path, &files, "0.7.59", "2026-12-14 10:00").unwrap();
        let incoming = read_zip(&zip_path).unwrap();

        let target_config = temp_dir("flow-target-config");
        let target_flow = temp_dir("flow-target-flow");
        std::fs::write(
            target_flow.join("prefs.json"),
            br#"{"enabled":false,"mic":"Local Headset","keepDays":7}"#,
        )
        .unwrap();
        let target_dirs = BackupDirs::new(&target_config, &target_flow);

        let items = preview_dirs(&target_dirs, &incoming);
        assert_eq!(items.len(), 5);
        assert!(items
            .iter()
            .any(|i| i.name == "Flow/snippets.json" && i.state == State::New));
        assert!(items
            .iter()
            .any(|i| i.name == "Flow/prefs.json" && i.state == State::Changes));

        let planned = final_files_dirs(&target_dirs, &incoming);
        let originals = snapshot_files_dirs(&target_dirs, &planned).unwrap();
        let written = write_files_with_rollback_dirs(&target_dirs, &planned, &originals).unwrap();
        assert_eq!(written, 5);

        let restored_prefs = read_json(&target_flow.join("prefs.json")).unwrap();
        assert_eq!(restored_prefs.get("mic"), Some(&json!("Local Headset")));
        assert_eq!(restored_prefs.get("keepDays"), Some(&json!(30)));

        let _ = std::fs::remove_dir_all(config);
        let _ = std::fs::remove_dir_all(flow);
        let _ = std::fs::remove_dir_all(target_config);
        let _ = std::fs::remove_dir_all(target_flow);
    }

    #[test]
    fn backup_rejects_invalid_flow_snippets_during_read_and_write() {
        let dir = temp_dir("bad-snippets");
        let path = dir.join("bad-snippets.zip");
        zip_with(
            &path,
            &[
                (MANIFEST_NAME, MANIFEST),
                (
                    "Flow/snippets.json",
                    br#"[
                        {"id":"1","trigger":"minha assinatura","text":"A","mode":"exact"},
                        {"id":"2","trigger":"Minha Assinatura!","text":"B","mode":"exact"}
                    ]"#,
                ),
            ],
        );
        assert!(read_zip(&path).is_err());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn flow_restore_rolls_back_across_config_and_flow_dirs_on_failure() {
        let config = temp_dir("rb-config");
        let flow = temp_dir("rb-flow");
        let dirs = BackupDirs::new(&config, &flow);
        std::fs::write(config.join("settings.json"), br#"{"before":true}"#).unwrap();
        std::fs::write(
            flow.join("words.json"),
            br#"{"words":["Old"],"replacements":[]}"#,
        )
        .unwrap();
        let files = vec![
            ("settings.json".into(), json!({"before": false}), None),
            (
                "Flow/words.json".into(),
                json!({"words": ["New"], "replacements": []}),
                None,
            ),
            (
                "Flow/styles.json".into(),
                json!([{"id":"slack","name":"Slack","style":"natural"}]),
                None,
            ),
        ];
        let originals = snapshot_files_dirs(&dirs, &files).unwrap();
        let res =
            write_files_with_rollback_using_dirs(&dirs, &files, &originals, |d, items, changed| {
                write_files_tracked_dirs(d, &items[..2], changed)?;
                Err("Falha simulada em Flow/styles.json".into())
            });
        assert!(res.is_err());
        assert_eq!(
            std::fs::read(config.join("settings.json")).unwrap(),
            br#"{"before":true}"#
        );
        assert_eq!(
            std::fs::read(flow.join("words.json")).unwrap(),
            br#"{"words":["Old"],"replacements":[]}"#
        );
        assert!(!flow.join("styles.json").exists());
        let _ = std::fs::remove_dir_all(config);
        let _ = std::fs::remove_dir_all(flow);
    }

    struct ChaveTeste {
        chave: Option<[u8; 32]>,
        trancada: bool,
    }

    impl crate::proativo::memoria::FonteDeChave for ChaveTeste {
        fn ler(&self) -> Result<Option<[u8; 32]>, String> {
            if self.trancada {
                return Err("cofre trancado".to_string());
            }
            Ok(self.chave)
        }

        fn guardar(&self, _chave: &[u8; 32]) -> Result<(), String> {
            if self.trancada {
                return Err("cofre trancado".to_string());
            }
            Ok(())
        }
    }

    #[test]
    fn restauracao_filtra_memoria_sem_voltar_esquecido_privado_e_mantem_fontes_desligadas() {
        use crate::proativo::memoria::{
            consentimento_da_fonte, definir_aprendizado_fonte, esquecer, marcar_privado,
            pode_aprender, registrar_evento, Cofre, Consentimento, Esquecido, Evento, Resultado,
        };

        let config = temp_dir("mem-restore-config");
        let flow = temp_dir("mem-restore-flow");
        let dirs = BackupDirs::new(&config, &flow);
        let chave = ChaveTeste {
            chave: Some([5u8; 32]),
            trancada: false,
        };
        let t0: i64 = 1_800_000_000_000;
        let aprende = Consentimento {
            consulta: true,
            aprendizado: true,
        };

        // 1. Estado no momento do backup: 3 memórias (A, B, C).
        std::fs::write(config.join("settings.json"), br#"{"language":"pt-BR"}"#).unwrap();
        {
            let mut cofre = Cofre::abrir_com(&dirs.proativo_dir(), &chave, &|_| {});
            let estado = cofre.estado_mut().unwrap();
            for (id, suj, ts, fonte, pedido) in [
                ("pA", "Pessoa A", t0, "hub", true),
                ("pB", "Pessoa B", t0 + 1_000, "hub", true),
                ("pC", "Pessoa C", t0 + 10_000, "hub", true),
            ] {
                let ev = Evento {
                    id_evento: id.into(),
                    fonte: fonte.into(),
                    categoria: "preferencia".into(),
                    sujeito: suj.into(),
                    valor: "valor".into(),
                    em_ms: ts,
                    pedido_explicito: pedido,
                    sensivel: false,
                    ambigua: false,
                    relevante: false,
                };
                assert_eq!(
                    registrar_evento(estado, &ev, &aprende, false, ts),
                    Resultado::Aprendeu
                );
            }
            cofre.gravar().unwrap();
        }
        let collected = collect_dirs(&dirs);
        assert!(collected.iter().any(|(n, _)| n == MEMORIA_ARCHIVE_NAME));
        let zip_path = config.join("mem-backup.zip");
        write_zip(&zip_path, &collected, "0.9.7", "2026-12-28 10:00").unwrap();
        let incoming = read_zip(&zip_path).unwrap();
        let mem_backup_bytes = incoming.memoria.as_deref().unwrap();

        // 2. Depois do backup: esquece B, marca período privado cobrindo C, desliga fonte e remove A.
        {
            let mut cofre = Cofre::abrir_com(&dirs.proativo_dir(), &chave, &|_| {});
            let estado = cofre.estado_mut().unwrap();
            esquecer(
                estado,
                Esquecido {
                    sujeito: Some("pessoa b".into()),
                    ..Default::default()
                },
            )
            .unwrap();
            assert!(marcar_privado(estado, true, t0 + 9_000));
            assert!(marcar_privado(estado, false, t0 + 11_000));
            assert!(definir_aprendizado_fonte(estado, "sinal-silencio", false));
            estado.memorias.clear();
            cofre.gravar().unwrap();
        }

        // 3. Restauração: A volta; B (esquecida) e C (período privado) não voltam; fonte segue desligada.
        let res = restaurar_memoria_em_com(
            &dirs.proativo_dir(),
            mem_backup_bytes,
            &chave,
            false,
            &|_| {},
        );
        assert_eq!(res, RestauracaoMemoria::Aplicada(true));

        let cofre_pos = Cofre::abrir_com(&dirs.proativo_dir(), &chave, &|_| {});
        let estado_pos = cofre_pos.estado().unwrap();
        assert_eq!(estado_pos.memorias.len(), 1);
        assert_eq!(estado_pos.memorias[0].sujeito, "Pessoa A");
        assert!(!pode_aprender(&consentimento_da_fonte(
            estado_pos,
            "sinal-silencio"
        )));

        let _ = std::fs::remove_dir_all(config);
        let _ = std::fs::remove_dir_all(flow);
    }

    #[test]
    fn restauracao_com_cofre_bloqueado_ou_arquivo_corrompido_avisa_sem_falhar_o_resto() {
        use crate::proativo::memoria::{registrar_evento, Cofre, Consentimento, Evento};

        let config = temp_dir("mem-locked-config");
        let flow = temp_dir("mem-locked-flow");
        let dirs = BackupDirs::new(&config, &flow);
        let chave_boa = ChaveTeste {
            chave: Some([6u8; 32]),
            trancada: false,
        };
        let t0: i64 = 1_800_000_000_000;

        // Prepara backup válido com settings.json + memoria.lumen.
        std::fs::write(config.join("settings.json"), br#"{"language":"en"}"#).unwrap();
        {
            let mut cofre = Cofre::abrir_com(&dirs.proativo_dir(), &chave_boa, &|_| {});
            let ev = Evento {
                id_evento: "p1".into(),
                fonte: "hub".into(),
                categoria: "preferencia".into(),
                sujeito: "Pessoa A".into(),
                valor: "valor".into(),
                em_ms: t0,
                pedido_explicito: true,
                sensivel: false,
                ambigua: false,
                relevante: false,
            };
            registrar_evento(
                cofre.estado_mut().unwrap(),
                &ev,
                &Consentimento {
                    consulta: true,
                    aprendizado: true,
                },
                false,
                t0,
            );
            cofre.gravar().unwrap();
        }
        let zip_path = config.join("locked.zip");
        write_zip(&zip_path, &collect_dirs(&dirs), "0.9.7", "2026-12-28 10:00").unwrap();
        let incoming = read_zip(&zip_path).unwrap();

        // Altera settings.json e corrompe memoria.lumen atual no disco.
        std::fs::write(config.join("settings.json"), br#"{"language":"pt-BR"}"#).unwrap();
        let mem_path = dirs.proativo_dir().join(crate::proativo::memoria::ARQUIVO);
        std::fs::write(&mem_path, b"corrompido").unwrap();

        // Restaura settings.json normalmente mesmo com a memória bloqueada/corrompida.
        let planned = final_files_dirs(&dirs, &incoming);
        let originals = snapshot_files_dirs(&dirs, &planned).unwrap();
        let written = write_files_with_rollback_dirs(&dirs, &planned, &originals).unwrap();
        assert_eq!(written, 1);
        assert_eq!(
            read_json(&config.join("settings.json")).unwrap(),
            json!({"language": "en"})
        );

        let res_corrompido = restaurar_memoria_em_com(
            &dirs.proativo_dir(),
            incoming.memoria.as_deref().unwrap(),
            &chave_boa,
            false,
            &|_| {},
        );
        assert!(matches!(
            res_corrompido,
            RestauracaoMemoria::IgnoradaComAviso(_)
        ));
        assert_eq!(std::fs::read(&mem_path).unwrap(), b"corrompido");

        // Também avisa sem falhar quando o cofre está trancado.
        let chave_trancada = ChaveTeste {
            chave: None,
            trancada: true,
        };
        let res_trancado = restaurar_memoria_em_com(
            &dirs.proativo_dir(),
            incoming.memoria.as_deref().unwrap(),
            &chave_trancada,
            false,
            &|_| {},
        );
        assert!(matches!(
            res_trancado,
            RestauracaoMemoria::IgnoradaComAviso(_)
        ));
        assert_eq!(std::fs::read(&mem_path).unwrap(), b"corrompido");

        let _ = std::fs::remove_dir_all(config);
        let _ = std::fs::remove_dir_all(flow);
    }
}
