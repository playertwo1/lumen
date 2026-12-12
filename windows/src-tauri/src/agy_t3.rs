// Antigravity accounts run by T3 Code (Settings → Agents → Antigravity → T3 accounts).
//
// T3 starts each account as `agy acp --gemini-dir <home>/.t3/userdata/providers/antigravity/<folder>`,
// and Antigravity then reads its hooks from that folder's `config/hooks.json`, not from
// ~/.gemini. The folder is the SHA-256 (hex) of the instance id T3 keeps in
// ~/.t3/userdata/settings.json → providerInstances (the key; `displayName` is its name, and only
// instances whose `driver` is "antigravity" count). Coucou writes the same `coucou` group there,
// with `--account <name>` on every command so the island shows "Antigravity · <name>".
//
// Same guarantees as every other agent (config_file.rs): diff, dated backup, write only after the
// click. T3 approves in T3: these hooks never ask the island (the relay answers at once).
// The only thing read outside the hooks files is settings.json, read-only.

use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::Value;

use crate::agents::{self, Relay};
use crate::config_file::{self, FileEdit, Plan};
use crate::{platform, settings};

/// The instance T3 creates for the first account; it may not be listed in settings.json.
const DEFAULT_INSTANCE: &str = "antigravity";
const MAX_NAME: usize = 32;

#[derive(Debug, Clone, PartialEq)]
pub struct Account {
    /// The folder name (the hash).
    pub folder: String,
    /// The name shown in Settings.
    pub label: String,
    /// What `--account` carries: letters, digits, `-` and `_`, up to 32.
    pub account: String,
    /// `<folder>/config/hooks.json`.
    pub file: PathBuf,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountStatus {
    pub folder: String,
    pub name: String,
    pub installed: bool,
    pub path: String,
}

fn providers_dir(home: &Path) -> PathBuf {
    home.join(".t3")
        .join("userdata")
        .join("providers")
        .join("antigravity")
}

fn sha256_hex(text: &str) -> String {
    ring::digest::digest(&ring::digest::SHA256, text.as_bytes())
        .as_ref()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// A name the relay can carry on a command line in any shell: ASCII letters, digits, `-` and `_`.
/// Spaces become `-`, anything else goes; empty when nothing is left.
pub fn sanitize(name: &str) -> String {
    let mut out = String::new();
    for c in name.trim().chars() {
        if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
            out.push(c);
        } else if c.is_whitespace() && !out.ends_with('-') {
            out.push('-');
        }
    }
    out.trim_matches('-').chars().take(MAX_NAME).collect()
}

fn anonymous(folder: &str) -> String {
    format!("conta {}", folder.chars().take(8).collect::<String>())
}

/// The accounts T3 has for Antigravity, found on disk. Read-only; nothing is written.
pub fn detect(home: &Path) -> Vec<Account> {
    let root = providers_dir(home);
    let has_config = |folder: &str| root.join(folder).join("config").is_dir();
    let make = |folder: &str, label: String, account: String| Account {
        folder: folder.to_string(),
        label,
        account,
        file: root.join(folder).join("config").join("hooks.json"),
    };

    let text = std::fs::read(home.join(".t3").join("userdata").join("settings.json")).ok();
    let parsed = text.as_deref().and_then(|bytes| {
        let bytes = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes);
        serde_json::from_slice::<Value>(bytes).ok()
    });

    let mut found: Vec<Account> = Vec::new();
    match parsed {
        Some(settings) => {
            let mut entries: Vec<(String, String)> = settings
                .get("providerInstances")
                .and_then(Value::as_object)
                .map(|m| {
                    m.iter()
                        .filter(|(_, v)| {
                            v.get("driver").and_then(Value::as_str) == Some("antigravity")
                        })
                        .map(|(id, v)| {
                            let shown = v
                                .get("displayName")
                                .and_then(Value::as_str)
                                .unwrap_or_default()
                                .trim();
                            (
                                id.clone(),
                                if shown.is_empty() {
                                    id.clone()
                                } else {
                                    shown.to_string()
                                },
                            )
                        })
                        .collect()
                })
                .unwrap_or_default();
            if !entries.iter().any(|(id, _)| id == DEFAULT_INSTANCE) {
                entries.push((DEFAULT_INSTANCE.into(), "Antigravity".into()));
            }
            for (id, shown) in entries {
                let folder = sha256_hex(&id);
                if !has_config(&folder) {
                    continue;
                }
                let mut account = sanitize(&shown);
                if account.is_empty() {
                    account = sanitize(&id);
                }
                if account.is_empty() {
                    account = sanitize(&anonymous(&folder));
                }
                found.push(make(&folder, shown, account));
            }
        }
        // No readable settings.json: the folders are all there is, without a name.
        None => {
            if let Ok(dir) = std::fs::read_dir(&root) {
                for entry in dir.flatten() {
                    let folder = entry.file_name().to_string_lossy().to_string();
                    if !has_config(&folder) {
                        continue;
                    }
                    let label = anonymous(&folder);
                    let account = sanitize(&label);
                    found.push(make(&folder, label, account));
                }
            }
        }
    }
    found.sort_by(|a, b| {
        a.label
            .to_lowercase()
            .cmp(&b.label.to_lowercase())
            .then(a.folder.cmp(&b.folder))
    });
    found
}

fn installed(account: &Account) -> bool {
    config_file::read(&account.file)
        .ok()
        .flatten()
        .and_then(|b| config_file::parse_json(Some(&b), "").ok())
        .and_then(|v| v.get("coucou").map(agents::antigravity_is_ours))
        .unwrap_or(false)
}

fn edits(account: &Account, relay: &Relay, install: bool) -> Vec<FileEdit<'static>> {
    let label = account.file.display().to_string();
    let block = agents::antigravity_block(relay, Some(&account.account));
    let edit = if install {
        config_file::json_edit(label, move |v| {
            agents::antigravity_install(v, &block).map(Some)
        })
    } else {
        config_file::json_edit(label, |v| agents::antigravity_uninstall(v).map(Some))
    };
    vec![FileEdit {
        path: account.file.clone(),
        edit,
    }]
}

/// Only a folder `detect` found: whatever the window sends never becomes a path.
fn find(home: &Path, folder: &str) -> Result<Account, String> {
    detect(home)
        .into_iter()
        .find(|a| a.folder == folder)
        .ok_or_else(|| crate::i18n::t("Coucou could not find this T3 account."))
}

pub fn list() -> Vec<AccountStatus> {
    detect(&platform::home_dir())
        .iter()
        .map(|a| AccountStatus {
            folder: a.folder.clone(),
            name: a.label.clone(),
            installed: installed(a),
            path: a.file.display().to_string(),
        })
        .collect()
}

pub fn preview(folder: &str, install: bool) -> Result<Plan, String> {
    preview_in(&platform::home_dir(), &Relay::current(), folder, install)
}

fn preview_in(home: &Path, relay: &Relay, folder: &str, install: bool) -> Result<Plan, String> {
    let account = find(home, folder)?;
    config_file::preview(&edits(&account, relay, install))
}

/// Only ever called from an explicit click, with the fingerprint of the preview the user saw.
pub fn apply(folder: &str, install: bool, fingerprint: &str) -> Result<String, String> {
    if install && !settings::hook_exe_path().exists() {
        return Err(crate::i18n::t(
            "The relay isn't installed yet. Restart Coucou.",
        ));
    }
    apply_in(
        &platform::home_dir(),
        &Relay::current(),
        folder,
        install,
        fingerprint,
    )
}

fn apply_in(
    home: &Path,
    relay: &Relay,
    folder: &str,
    install: bool,
    fingerprint: &str,
) -> Result<String, String> {
    let account = find(home, folder)?;
    let backups = config_file::apply(&edits(&account, relay, install), fingerprint)?;
    Ok(backups
        .iter()
        .map(|p| p.display().to_string())
        .collect::<Vec<_>>()
        .join("\n"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config_file::tests::scratch;
    use serde_json::json;

    fn relay() -> Relay {
        Relay {
            exe: "/opt/coucou/coucou-hook".into(),
            windows: false,
        }
    }

    /// A fake home with T3's settings and one folder per account id.
    fn fake_home(name: &str, settings: Option<Value>, ids: &[&str], with_hooks: bool) -> PathBuf {
        let home = scratch(name);
        if let Some(s) = settings {
            let dir = home.join(".t3").join("userdata");
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(dir.join("settings.json"), s.to_string()).unwrap();
        }
        for id in ids {
            let config = providers_dir(&home).join(sha256_hex(id)).join("config");
            std::fs::create_dir_all(&config).unwrap();
            if with_hooks {
                std::fs::write(
                    config.join("hooks.json"),
                    r#"{"agent-habitat":{"Stop":[{"command":"habitat"}]}}"#,
                )
                .unwrap();
            }
        }
        home
    }

    fn settings() -> Value {
        json!({ "providerInstances": {
            "antigravity": { "driver": "antigravity", "displayName": "Conta A" },
            "antigravity_b": { "driver": "antigravity", "displayName": "conta-b!" },
            "claude_x": { "driver": "claude", "displayName": "Not mine" },
            "antigravity_nofolder": { "driver": "antigravity", "displayName": "Sem pasta" },
        } })
    }

    #[test]
    fn sha256_matches_the_known_prefix() {
        assert!(sha256_hex("antigravity").starts_with("ac0a3dfd6ddd"));
    }

    #[test]
    fn names_are_cleaned_for_a_command_line() {
        assert_eq!(sanitize("Conta A"), "Conta-A");
        assert_eq!(sanitize("  a  b  "), "a-b");
        assert_eq!(sanitize("x&y|z\"q$"), "xyzq");
        assert_eq!(sanitize("ação_1-ok"), "ao_1-ok");
        assert_eq!(sanitize(&"a".repeat(50)).len(), 32);
        assert_eq!(sanitize("???"), "");
    }

    #[test]
    fn accounts_come_from_settings_and_need_their_folder() {
        let home = fake_home(
            "t3-detect",
            Some(settings()),
            &["antigravity", "antigravity_b", "claude_x"],
            true,
        );
        let found = detect(&home);
        let names: Vec<_> = found
            .iter()
            .map(|a| (a.label.as_str(), a.account.as_str()))
            .collect();
        assert_eq!(names, vec![("Conta A", "Conta-A"), ("conta-b!", "conta-b")]);
        assert_eq!(found[0].folder, sha256_hex("antigravity"));
        assert!(
            found[0].file.ends_with("config/hooks.json")
                || found[0].file.ends_with(r"config\hooks.json")
        );
        let _ = std::fs::remove_dir_all(home);
    }

    #[test]
    fn without_settings_the_folders_are_listed_unnamed() {
        let home = fake_home("t3-nosettings", None, &["antigravity"], false);
        let stray = providers_dir(&home).join("no-config-here");
        std::fs::create_dir_all(&stray).unwrap();
        let found = detect(&home);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].label, "conta ac0a3dfd");
        assert_eq!(found[0].account, "conta-ac0a3dfd");
        let _ = std::fs::remove_dir_all(home);
    }

    #[test]
    fn no_t3_means_no_accounts() {
        let home = scratch("t3-none");
        assert!(detect(&home).is_empty());
        let _ = std::fs::remove_dir_all(home);
    }

    #[test]
    fn install_keeps_other_groups_tags_the_account_and_remove_undoes_it() {
        let home = fake_home(
            "t3-install",
            Some(settings()),
            &["antigravity", "antigravity_b"],
            true,
        );
        let folder = sha256_hex("antigravity_b");
        let file = find(&home, &folder).unwrap().file;
        let before: Value = serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();

        let plan = preview_in(&home, &relay(), &folder, true).unwrap();
        // Nothing is written by a preview.
        assert_eq!(
            serde_json::from_str::<Value>(&std::fs::read_to_string(&file).unwrap()).unwrap(),
            before
        );
        let backups = apply_in(&home, &relay(), &folder, true, &plan.fingerprint).unwrap();
        assert!(!backups.is_empty());

        let after: Value = serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
        assert_eq!(after["agent-habitat"], before["agent-habitat"]);
        // T3 has its own approval control: no PreToolUse on its accounts.
        assert!(after["coucou"].get("PreToolUse").is_none());
        for event in ["PostToolUse"] {
            let cmd = after["coucou"][event][0]["hooks"][0]["command"]
                .as_str()
                .unwrap();
            assert!(
                cmd.ends_with(&format!("--agent antigravity --account conta-b {event}")),
                "{cmd}"
            );
        }
        for event in ["PreInvocation", "PostInvocation", "Stop"] {
            assert!(after["coucou"][event][0]["command"]
                .as_str()
                .unwrap()
                .contains("--account conta-b"));
        }
        assert!(after["coucou"]["Stop"][0]["command"]
            .as_str()
            .unwrap()
            .contains("--account conta-b"));
        assert!(installed(&find(&home, &folder).unwrap()));
        // The other account is untouched.
        assert!(!installed(
            &find(&home, &sha256_hex("antigravity")).unwrap()
        ));

        let plan = preview_in(&home, &relay(), &folder, false).unwrap();
        apply_in(&home, &relay(), &folder, false, &plan.fingerprint).unwrap();
        let gone: Value = serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
        assert_eq!(gone, before);
        assert!(!installed(&find(&home, &folder).unwrap()));
        let _ = std::fs::remove_dir_all(home);
    }

    #[test]
    fn a_stale_preview_and_an_unknown_folder_write_nothing() {
        let home = fake_home("t3-stale", Some(settings()), &["antigravity"], true);
        let folder = sha256_hex("antigravity");
        let file = find(&home, &folder).unwrap().file;
        let plan = preview_in(&home, &relay(), &folder, true).unwrap();
        std::fs::write(&file, r#"{"changed":{}}"#).unwrap();
        assert!(apply_in(&home, &relay(), &folder, true, &plan.fingerprint).is_err());
        assert_eq!(std::fs::read_to_string(&file).unwrap(), r#"{"changed":{}}"#);
        assert!(preview_in(&home, &relay(), "..", true).is_err());
        assert!(apply_in(&home, &relay(), "../../x", true, "x").is_err());
        let _ = std::fs::remove_dir_all(home);
    }

    #[test]
    fn a_missing_hooks_file_is_created_and_a_coucou_group_of_someone_else_is_refused() {
        let home = fake_home("t3-missing", Some(settings()), &["antigravity"], false);
        let folder = sha256_hex("antigravity");
        let plan = preview_in(&home, &relay(), &folder, true).unwrap();
        apply_in(&home, &relay(), &folder, true, &plan.fingerprint).unwrap();
        assert!(installed(&find(&home, &folder).unwrap()));

        let file = find(&home, &folder).unwrap().file;
        std::fs::write(&file, r#"{"coucou":{"Stop":[{"command":"/bin/notify"}]}}"#).unwrap();
        assert!(preview_in(&home, &relay(), &folder, true).is_err());
        let _ = std::fs::remove_dir_all(home);
    }
}
