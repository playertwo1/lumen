// Quicklinks do Lumen Hub: atalhos salvos pelo usuário para URLs da web
// (com argumento opcional `{query}`), pastas locais do Windows e deeplinks
// de protocolos registrados.
//
// Persistência local em `settings::local_dir()/quicklinks.json` via escrita
// atômica. Nenhum comando de shell, script ou executável é disparado por aqui.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

const QUICKLINKS_FILE: &str = "quicklinks.json";
const QUERY_PLACEHOLDER: &str = "{query}";
const MAX_NAME_LEN: usize = 120;
const MAX_TARGET_LEN: usize = 2048;
const MAX_ALIAS_LEN: usize = 32;
const MAX_ICON_LEN: usize = 40;

/// Protocolos bloqueados em deeplinks por risco de execução local ou abuso de shell.
const DANGEROUS_SCHEMES: &[&str] = &[
    "file",
    "ms-msdt",
    "search-ms",
    "javascript",
    "cmd",
    "powershell",
    "vbscript",
    "data",
    "blob",
    "about",
    "shell",
    "ms-officecmd",
];

static STORE_LOCK: Mutex<()> = Mutex::new(());
static NEXT_ID_SEQ: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum QuicklinkKind {
    Url,
    Folder,
    Deeplink,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Quicklink {
    pub id: String,
    pub name: String,
    pub target: String,
    pub kind: QuicklinkKind,
    #[serde(default)]
    pub alias: Option<String>,
    #[serde(default)]
    pub icon: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveQuicklinkInput {
    #[serde(default)]
    pub id: Option<String>,
    pub name: String,
    pub target: String,
    pub kind: QuicklinkKind,
    #[serde(default)]
    pub alias: Option<String>,
    #[serde(default)]
    pub icon: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenQuicklinkResult {
    pub id: String,
    pub kind: QuicklinkKind,
    pub resolved_target: String,
}

fn quicklinks_path() -> PathBuf {
    crate::settings::local_dir().join(QUICKLINKS_FILE)
}

fn now_epoch_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn iso_utc_from_secs(secs: i64) -> String {
    let days = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400);
    let hour = rem / 3600;
    let minute = (rem % 3600) / 60;
    let second = rem % 60;

    // Howard Hinnant's civil-from-days algorithm (days since 1970-01-01).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };

    format!("{year:04}-{m:02}-{d:02}T{hour:02}:{minute:02}:{second:02}Z")
}

fn generate_id() -> String {
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let seq = NEXT_ID_SEQ.fetch_add(1, Ordering::Relaxed);
    format!("ql-{millis:x}-{seq:x}")
}

fn contains_control_chars(value: &str) -> bool {
    value.chars().any(|c| c.is_control())
}

/// Codificação percentual compatível com `encodeURIComponent` (RFC 3986 unreserved).
pub(crate) fn percent_encode_query(input: &str) -> String {
    let mut out = String::with_capacity(input.len() * 3 / 2);
    for byte in input.as_bytes() {
        let is_unreserved = byte.is_ascii_alphanumeric()
            || matches!(
                byte,
                b'-' | b'_' | b'.' | b'~' | b'!' | b'*' | b'\'' | b'(' | b')'
            );
        if is_unreserved {
            out.push(*byte as char);
        } else {
            out.push('%');
            let hi = byte >> 4;
            let lo = byte & 0x0f;
            out.push(hex_upper(hi));
            out.push(hex_upper(lo));
        }
    }
    out
}

fn hex_upper(nibble: u8) -> char {
    match nibble {
        0..=9 => (b'0' + nibble) as char,
        10..=15 => (b'A' + (nibble - 10)) as char,
        _ => '0',
    }
}

fn normalize_alias(raw: Option<&str>) -> Result<Option<String>, String> {
    let Some(raw) = raw else {
        return Ok(None);
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.chars().count() > MAX_ALIAS_LEN {
        return Err(format!(
            "O apelido pode ter no máximo {MAX_ALIAS_LEN} caracteres."
        ));
    }
    if trimmed.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("O apelido não pode conter espaços.".into());
    }
    Ok(Some(trimmed.to_ascii_lowercase()))
}

fn normalize_icon(raw: Option<&str>) -> Option<String> {
    let trimmed = raw?.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_ICON_LEN {
        return None;
    }
    if trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        Some(trimmed.to_string())
    } else {
        None
    }
}

/// Extrai o esquema antes de `:` quando segue a gramática RFC 3986.
pub(crate) fn extract_scheme(target: &str) -> Option<String> {
    let colon = target.find(':')?;
    if colon == 0 {
        return None;
    }
    let scheme = &target[..colon];
    let mut chars = scheme.chars();
    let first = chars.next()?;
    if !first.is_ascii_alphabetic() {
        return None;
    }
    if !chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.')) {
        return None;
    }
    Some(scheme.to_ascii_lowercase())
}

pub(crate) fn is_dangerous_scheme(scheme: &str) -> bool {
    let lower = scheme.to_ascii_lowercase();
    DANGEROUS_SCHEMES.contains(&lower.as_str())
}

fn looks_like_windows_absolute_path(path: &str) -> bool {
    let bytes = path.as_bytes();
    let is_drive = bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes[2] == b'\\' || bytes[2] == b'/');
    let is_unc = path.starts_with("\\\\") && path.len() > 4 && path[2..].contains('\\');
    is_drive || is_unc
}

fn is_valid_folder_syntax(path: &str) -> bool {
    if path.is_empty() || contains_control_chars(path) {
        return false;
    }
    if path.contains(QUERY_PLACEHOLDER) {
        return false;
    }
    // Bloqueia tentativas de injeção de comandos de shell ou redirecionamento.
    if path
        .chars()
        .any(|c| matches!(c, '|' | '&' | ';' | '`' | '<' | '>' | '"' | '\0'))
    {
        return false;
    }
    if looks_like_windows_absolute_path(path) {
        return true;
    }
    #[cfg(not(windows))]
    {
        if path.starts_with('/') {
            return true;
        }
    }
    false
}

pub(crate) fn validate_target(kind: QuicklinkKind, target: &str) -> Result<(), String> {
    let trimmed = target.trim();
    if trimmed.is_empty() {
        return Err("Informe o destino do quicklink.".into());
    }
    if trimmed.len() > MAX_TARGET_LEN {
        return Err("O destino informado é longo demais.".into());
    }
    if contains_control_chars(trimmed) {
        return Err("O destino contém caracteres inválidos.".into());
    }

    match kind {
        QuicklinkKind::Url => {
            let lower = trimmed.to_ascii_lowercase();
            if !(lower.starts_with("http://") || lower.starts_with("https://")) {
                return Err("URLs devem começar com http:// ou https://.".into());
            }
            let sample = trimmed.replace(QUERY_PLACEHOLDER, "lumen");
            let parsed =
                reqwest::Url::parse(&sample).map_err(|_| "Endereço URL inválido.".to_string())?;
            if !matches!(parsed.scheme(), "http" | "https") || parsed.host_str().is_none() {
                return Err("Endereço URL inválido.".into());
            }
            Ok(())
        }
        QuicklinkKind::Folder => {
            if !is_valid_folder_syntax(trimmed) {
                return Err(
                    "Informe um caminho completo de pasta do Windows (ex.: C:\\Projetos\\app)."
                        .into(),
                );
            }
            Ok(())
        }
        QuicklinkKind::Deeplink => {
            let Some(scheme) = extract_scheme(trimmed) else {
                return Err(
                    "Deeplink inválido: informe um protocolo válido (ex.: obsidian://).".into(),
                );
            };
            if is_dangerous_scheme(&scheme) {
                return Err(format!(
                    "O protocolo '{scheme}:' foi bloqueado por segurança."
                ));
            }
            if matches!(scheme.as_str(), "http" | "https") {
                return Err("Use o tipo URL para endereços http:// ou https://.".into());
            }
            Ok(())
        }
    }
}

pub(crate) fn resolve_target_with_query(
    quicklink: &Quicklink,
    query: Option<&str>,
) -> Result<String, String> {
    if quicklink.target.contains(QUERY_PLACEHOLDER) {
        let raw_query = query.map(str::trim).unwrap_or("");
        if raw_query.is_empty() {
            return Err("Informe um termo para a busca.".into());
        }
        if contains_control_chars(raw_query) {
            return Err("O termo informado contém caracteres inválidos.".into());
        }
        let encoded = percent_encode_query(raw_query);
        Ok(quicklink.target.replace(QUERY_PLACEHOLDER, &encoded))
    } else {
        Ok(quicklink.target.clone())
    }
}

fn load_from_path(path: &Path) -> Result<Vec<Quicklink>, String> {
    match std::fs::read(path) {
        Ok(bytes) => {
            if bytes.iter().all(u8::is_ascii_whitespace) {
                return Ok(Vec::new());
            }
            serde_json::from_slice(&bytes)
                .map_err(|e| format!("Não foi possível ler os quicklinks salvos: {e}"))
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(err) => Err(format!(
            "Não foi possível abrir o arquivo de quicklinks: {err}"
        )),
    }
}

fn save_to_path(path: &Path, items: &[Quicklink]) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        crate::platform::ensure_private_dir(dir).map_err(|e| e.to_string())?;
    }
    let mut bytes = serde_json::to_vec_pretty(items)
        .map_err(|e| format!("Não foi possível serializar quicklinks: {e}"))?;
    bytes.push(b'\n');
    crate::tasks::store::write_atomic(path, &bytes)
}

fn save_in_store(
    path: &Path,
    input: SaveQuicklinkInput,
    now_iso: String,
) -> Result<Quicklink, String> {
    let name = input.name.trim().to_string();
    if name.is_empty() {
        return Err("Informe um nome para o quicklink.".into());
    }
    if name.chars().count() > MAX_NAME_LEN {
        return Err(format!(
            "O nome do quicklink pode ter no máximo {MAX_NAME_LEN} caracteres."
        ));
    }
    if contains_control_chars(&name) {
        return Err("O nome do quicklink contém caracteres inválidos.".into());
    }

    let target = input.target.trim().to_string();
    validate_target(input.kind, &target)?;
    let alias = normalize_alias(input.alias.as_deref())?;
    let icon = normalize_icon(input.icon.as_deref());

    let mut items = load_from_path(path)?;
    let edit_id = input
        .id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    if let Some(ref norm_alias) = alias {
        let duplicate = items.iter().any(|existing| {
            existing.alias.as_deref() == Some(norm_alias.as_str())
                && edit_id.as_deref() != Some(existing.id.as_str())
        });
        if duplicate {
            return Err(format!("O apelido '{norm_alias}' já está em uso."));
        }
    }

    let saved = if let Some(id) = edit_id {
        if let Some(existing) = items.iter_mut().find(|item| item.id == id) {
            existing.name = name;
            existing.target = target;
            existing.kind = input.kind;
            existing.alias = alias;
            existing.icon = icon;
            existing.updated_at = now_iso;
            existing.clone()
        } else {
            let created = Quicklink {
                id,
                name,
                target,
                kind: input.kind,
                alias,
                icon,
                created_at: now_iso.clone(),
                updated_at: now_iso,
            };
            items.push(created.clone());
            created
        }
    } else {
        let created = Quicklink {
            id: generate_id(),
            name,
            target,
            kind: input.kind,
            alias,
            icon,
            created_at: now_iso.clone(),
            updated_at: now_iso,
        };
        items.push(created.clone());
        created
    };

    save_to_path(path, &items)?;
    Ok(saved)
}

fn delete_in_store(path: &Path, id: &str) -> Result<bool, String> {
    let trimmed = id.trim();
    if trimmed.is_empty() {
        return Ok(false);
    }
    let mut items = load_from_path(path)?;
    let before = items.len();
    items.retain(|item| item.id != trimmed);
    if items.len() == before {
        return Ok(false);
    }
    save_to_path(path, &items)?;
    Ok(true)
}

fn dispatch_quicklink_with<FOpenUrl, FRevealFolder, FHandlesScheme, FIsDir>(
    quicklink: &Quicklink,
    query: Option<&str>,
    open_url: FOpenUrl,
    reveal_folder: FRevealFolder,
    handles_scheme: FHandlesScheme,
    is_dir: FIsDir,
) -> Result<OpenQuicklinkResult, String>
where
    FOpenUrl: FnOnce(&str),
    FRevealFolder: FnOnce(&str),
    FHandlesScheme: FnOnce(&str) -> bool,
    FIsDir: FnOnce(&Path) -> bool,
{
    let resolved = resolve_target_with_query(quicklink, query)?;
    validate_target(quicklink.kind, &resolved)?;

    match quicklink.kind {
        QuicklinkKind::Url => {
            open_url(&resolved);
        }
        QuicklinkKind::Folder => {
            let folder_path = Path::new(&resolved);
            if !is_dir(folder_path) {
                return Err(format!("Pasta não encontrada: {resolved}"));
            }
            reveal_folder(&resolved);
        }
        QuicklinkKind::Deeplink => {
            let Some(scheme) = extract_scheme(&resolved) else {
                return Err("Deeplink inválido.".into());
            };
            if is_dangerous_scheme(&scheme) {
                return Err(format!(
                    "O protocolo '{scheme}:' foi bloqueado por segurança."
                ));
            }
            if !handles_scheme(&scheme) {
                return Err(format!(
                    "O protocolo '{scheme}:' não está registrado neste computador."
                ));
            }
            open_url(&resolved);
        }
    }

    Ok(OpenQuicklinkResult {
        id: quicklink.id.clone(),
        kind: quicklink.kind,
        resolved_target: resolved,
    })
}

#[tauri::command]
pub fn list_quicklinks() -> Result<Vec<Quicklink>, String> {
    let _guard = STORE_LOCK.lock().unwrap_or_else(PoisonError::into_inner);
    load_from_path(&quicklinks_path())
}

#[tauri::command]
pub fn save_quicklink(input: SaveQuicklinkInput) -> Result<Quicklink, String> {
    let _guard = STORE_LOCK.lock().unwrap_or_else(PoisonError::into_inner);
    let now_iso = iso_utc_from_secs(now_epoch_secs());
    save_in_store(&quicklinks_path(), input, now_iso)
}

#[tauri::command]
pub fn delete_quicklink(id: String) -> Result<bool, String> {
    let _guard = STORE_LOCK.lock().unwrap_or_else(PoisonError::into_inner);
    delete_in_store(&quicklinks_path(), &id)
}

#[tauri::command]
pub fn open_quicklink(id: String, query: Option<String>) -> Result<OpenQuicklinkResult, String> {
    let quicklink = {
        let _guard = STORE_LOCK.lock().unwrap_or_else(PoisonError::into_inner);
        let items = load_from_path(&quicklinks_path())?;
        items
            .into_iter()
            .find(|item| item.id == id.trim())
            .ok_or_else(|| "Quicklink não encontrado.".to_string())?
    };

    dispatch_quicklink_with(
        &quicklink,
        query.as_deref(),
        crate::platform::open_url,
        crate::platform::reveal_folder,
        crate::platform::handles_scheme,
        |p| p.is_dir(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    fn temp_store_path(label: &str) -> (PathBuf, PathBuf) {
        let seq = NEXT_ID_SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "lumen-quicklinks-{label}-{}-{seq}",
            std::process::id()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join(QUICKLINKS_FILE);
        (dir, file)
    }

    #[test]
    fn percent_encode_encodes_spaces_and_unicode() {
        assert_eq!(percent_encode_query("memory leak"), "memory%20leak");
        assert_eq!(percent_encode_query("a&b=c?d/e#f"), "a%26b%3Dc%3Fd%2Fe%23f");
        assert_eq!(percent_encode_query("ação"), "a%C3%A7%C3%A3o");
    }

    #[test]
    fn save_list_edit_and_delete_roundtrip() {
        let (dir, file) = temp_store_path("roundtrip");
        let saved = save_in_store(
            &file,
            SaveQuicklinkInput {
                id: None,
                name: "GitHub Issues".into(),
                target: "https://github.com/playertwo1/lumen/issues?q={query}".into(),
                kind: QuicklinkKind::Url,
                alias: Some("GH".into()),
                icon: Some("globe".into()),
            },
            "2026-12-29T10:00:00Z".into(),
        )
        .unwrap();

        assert_eq!(saved.alias.as_deref(), Some("gh"));
        assert_eq!(saved.created_at, "2026-12-29T10:00:00Z");

        // Duplicate alias on another record is rejected.
        let dup = save_in_store(
            &file,
            SaveQuicklinkInput {
                id: None,
                name: "Outro".into(),
                target: "https://example.com".into(),
                kind: QuicklinkKind::Url,
                alias: Some("gh".into()),
                icon: None,
            },
            "2026-12-29T10:01:00Z".into(),
        );
        assert!(dup.is_err());

        // Editing preserves createdAt and updates updatedAt.
        let edited = save_in_store(
            &file,
            SaveQuicklinkInput {
                id: Some(saved.id.clone()),
                name: "Lumen Issues".into(),
                target: saved.target.clone(),
                kind: QuicklinkKind::Url,
                alias: Some("gh".into()),
                icon: Some("globe".into()),
            },
            "2026-12-29T10:05:00Z".into(),
        )
        .unwrap();
        assert_eq!(edited.created_at, "2026-12-29T10:00:00Z");
        assert_eq!(edited.updated_at, "2026-12-29T10:05:00Z");
        assert_eq!(edited.name, "Lumen Issues");

        let listed = load_from_path(&file).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].name, "Lumen Issues");

        assert!(delete_in_store(&file, &saved.id).unwrap());
        assert!(!delete_in_store(&file, &saved.id).unwrap());
        assert!(load_from_path(&file).unwrap().is_empty());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn url_with_query_substitutes_and_rejects_empty_query() {
        let ql = Quicklink {
            id: "ql-1".into(),
            name: "GitHub Issues".into(),
            target: "https://github.com/playertwo1/lumen/issues?q={query}".into(),
            kind: QuicklinkKind::Url,
            alias: Some("gh".into()),
            icon: None,
            created_at: "2026-12-29T10:00:00Z".into(),
            updated_at: "2026-12-29T10:00:00Z".into(),
        };

        let opened = RefCell::new(Vec::<String>::new());
        let err = dispatch_quicklink_with(
            &ql,
            Some("   "),
            |u| opened.borrow_mut().push(u.to_string()),
            |_| panic!("should not reveal folder"),
            |_| false,
            |_| false,
        );
        assert!(err.is_err());
        assert!(opened.borrow().is_empty());

        let ok = dispatch_quicklink_with(
            &ql,
            Some("memory leak"),
            |u| opened.borrow_mut().push(u.to_string()),
            |_| panic!("should not reveal folder"),
            |_| false,
            |_| false,
        )
        .unwrap();
        assert_eq!(
            ok.resolved_target,
            "https://github.com/playertwo1/lumen/issues?q=memory%20leak"
        );
        assert_eq!(opened.borrow().as_slice(), &[ok.resolved_target]);
    }

    #[test]
    fn folder_dispatch_verifies_existing_directory_and_blocks_injection() {
        assert!(validate_target(QuicklinkKind::Folder, "C:\\Projects\\my-app").is_ok());
        assert!(validate_target(QuicklinkKind::Folder, "C:\\Projects\\app & calc.exe").is_err());
        assert!(validate_target(QuicklinkKind::Folder, "relative\\path").is_err());

        let ql = Quicklink {
            id: "ql-folder".into(),
            name: "Lumen Workspace".into(),
            target: "C:\\Projects\\lumen".into(),
            kind: QuicklinkKind::Folder,
            alias: Some("lumen".into()),
            icon: None,
            created_at: "2026-12-29T10:00:00Z".into(),
            updated_at: "2026-12-29T10:00:00Z".into(),
        };

        let revealed = RefCell::new(Vec::<String>::new());
        let missing = dispatch_quicklink_with(
            &ql,
            None,
            |_| panic!("should not open url"),
            |p| revealed.borrow_mut().push(p.to_string()),
            |_| false,
            |_| false,
        );
        assert!(missing.is_err());
        assert!(revealed.borrow().is_empty());

        let ok = dispatch_quicklink_with(
            &ql,
            None,
            |_| panic!("should not open url"),
            |p| revealed.borrow_mut().push(p.to_string()),
            |_| false,
            |_| true,
        )
        .unwrap();
        assert_eq!(ok.resolved_target, "C:\\Projects\\lumen");
        assert_eq!(revealed.borrow().as_slice(), &["C:\\Projects\\lumen"]);
    }

    #[test]
    fn deeplink_blocks_dangerous_schemes_and_requires_registered_handler() {
        for bad in [
            "file:///C:/Windows/System32/cmd.exe",
            "ms-msdt:/id/PCWDiagnostic",
            "search-ms:query=test",
            "javascript:alert(1)",
            "cmd://calc",
            "powershell://evil",
        ] {
            assert!(
                validate_target(QuicklinkKind::Deeplink, bad).is_err(),
                "expected {bad} to be rejected"
            );
        }

        let ql = Quicklink {
            id: "ql-deep".into(),
            name: "Obsidian Vault".into(),
            target: "obsidian://open?vault=Lumen".into(),
            kind: QuicklinkKind::Deeplink,
            alias: Some("obs".into()),
            icon: None,
            created_at: "2026-12-29T10:00:00Z".into(),
            updated_at: "2026-12-29T10:00:00Z".into(),
        };

        let opened = RefCell::new(Vec::<String>::new());
        let unregistered = dispatch_quicklink_with(
            &ql,
            None,
            |u| opened.borrow_mut().push(u.to_string()),
            |_| panic!("should not reveal folder"),
            |_| false,
            |_| false,
        );
        assert!(unregistered.is_err());
        assert!(opened.borrow().is_empty());

        let registered = dispatch_quicklink_with(
            &ql,
            None,
            |u| opened.borrow_mut().push(u.to_string()),
            |_| panic!("should not reveal folder"),
            |scheme| scheme == "obsidian",
            |_| false,
        )
        .unwrap();
        assert_eq!(registered.resolved_target, "obsidian://open?vault=Lumen");
        assert_eq!(opened.borrow().as_slice(), &["obsidian://open?vault=Lumen"]);
    }
}
