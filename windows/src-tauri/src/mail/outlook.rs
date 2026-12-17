// Classic Outlook on Windows, driven through its own COM objects by a small PowerShell
// script: the Windows counterpart of Apple Mail's AppleScript on the Mac (MailController.swift).
//
// Coucou attaches to the Outlook already open (GetActiveObject, or New-Object only while an
// OUTLOOK.EXE runs in the user's session) and never starts it. No
// sign-in, no app registration, no admin consent: it is the user's Outlook, on the user's PC.
// The new Outlook for Windows has no COM objects, so it is not reached this way.
//
// The script builders are pure and tested; `run` (Windows only) writes the static script to a
// temporary .ps1 and runs Windows PowerShell on it without a console window, passing dynamic
// parameters as UTF-8 JSON on stdin so untrusted data is never interpolated into script code.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::triage::{Action, Filter, Query};

/// One message of an inbox, as the list script reports it.
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Message {
    /// Outlook's EntryID: with the store's id, finds the message again.
    pub entry_id: String,
    pub store_id: String,
    /// The store's name ("louis@company.com"): what the rules call the account.
    pub account: String,
    #[serde(default)]
    pub sender_name: String,
    #[serde(default)]
    pub address: String,
    #[serde(default)]
    pub subject: String,
    /// Milliseconds since 1970.
    pub date: i64,
    #[serde(default)]
    pub unread: bool,
    #[serde(default)]
    pub flagged: bool,
    /// The date in the computer's time, for the AI ("2026-10-30 14:05").
    #[serde(default)]
    pub local: String,
}

impl Message {
    pub fn id(&self) -> String {
        format!("{}/{}", self.store_id, self.entry_id)
    }
}

#[derive(Deserialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Listing {
    #[serde(default)]
    pub unread: i64,
    #[serde(default)]
    pub messages: Vec<Message>,
}

#[derive(Deserialize, Debug, Clone, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct DetailBatchItem {
    pub entry_id: String,
    pub store_id: String,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub attachments: Vec<String>,
}

impl DetailBatchItem {
    pub fn id(&self) -> String {
        format!("{}/{}", self.store_id, self.entry_id)
    }
}

#[derive(Deserialize, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DetailBatch {
    #[serde(default)]
    pub items: Vec<DetailBatchItem>,
}

/// Attaches to the running Outlook, or prints {"error":"notRunning"} and stops. JSON goes
/// out as UTF-8 so names and subjects keep their accents, and structured inputs are read
/// from UTF-8 stdin into `$inputData` so untrusted text is never parsed as PowerShell code.
const PRELUDE: &str = r#"$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$__sr = New-Object System.IO.StreamReader([Console]::OpenStandardInput(), [System.Text.Encoding]::UTF8)
$__raw = $__sr.ReadToEnd()
$__sr.Dispose()
$inputData = if ($__raw) { $__raw | ConvertFrom-Json } else { $null }
try { $ol = [System.Runtime.InteropServices.Marshal]::GetActiveObject('Outlook.Application') }
catch {
  # Office joins the running-object table only once it first loses focus: an Outlook just
  # opened is missed above. Outlook is single-instance, so this hands back the open one.
  # shortcut: Outlook closing between the check and New-Object would start it; tiny window.
  $sid = (Get-Process -Id $PID).SessionId
  $open = Get-Process -Name OUTLOOK -ErrorAction SilentlyContinue | Where-Object { $_.SessionId -eq $sid }
  try { if (-not $open) { throw 'closed' }; $ol = New-Object -ComObject Outlook.Application }
  catch { Write-Output '{"error":"notRunning"}'; exit 0 }
}
$ns = $ol.GetNamespace('MAPI')
function Coucou-Address($i) {
  try {
    if ($i.SenderEmailType -eq 'EX') {
      $u = $i.Sender.GetExchangeUser()
      if ($u) { return $u.PrimarySmtpAddress }
    }
  } catch {}
  return [string]$i.SenderEmailAddress
}
function Coucou-Row($i, $store) {
  [pscustomobject]@{
    entryId = $i.EntryID; storeId = $store.StoreID; account = $store.DisplayName
    senderName = [string]$i.SenderName; address = (Coucou-Address $i); subject = [string]$i.Subject
    date = [long](([DateTimeOffset]$i.ReceivedTime).ToUnixTimeMilliseconds())
    unread = [bool]$i.UnRead; flagged = ($i.FlagStatus -eq 2)
    local = $i.ReceivedTime.ToString('yyyy-MM-dd HH:mm')
  }
}
function Coucou-Inboxes {
  foreach ($s in $ns.Stores) {
    try { $f = $s.GetDefaultFolder(6); if ($f) { [pscustomobject]@{ store = $s; inbox = $f } } } catch {}
  }
}
function Coucou-Item($entryId, $storeId) { $ns.GetItemFromID($entryId, $storeId) }
"#;

fn script(body: &str) -> String {
    format!("{PRELUDE}\n{body}\n")
}

/// The unread count and the newest `per_inbox` messages of every account's inbox.
pub fn list_script(per_inbox: usize) -> (String, Value) {
    (
        script(
            r#"$rows = @(); $unread = 0
$limit = [int]$inputData.perInbox
foreach ($b in (Coucou-Inboxes)) {
  try { $unread += $b.inbox.UnReadItemCount } catch {}
  $items = $b.inbox.Items
  $items.Sort('[ReceivedTime]', $true)
  $n = 0; $i = $items.GetFirst()
  while ($i -ne $null -and $n -lt $limit) {
    if ($i.Class -eq 43) { $rows += (Coucou-Row $i $b.store); $n++ }
    $i = $items.GetNext()
  }
}
[pscustomobject]@{ unread = $unread; messages = @($rows) } | ConvertTo-Json -Depth 4 -Compress"#,
        ),
        json!({ "perInbox": per_inbox }),
    )
}

/// A DASL text test: `field LIKE '%value%'` (' doubled, % removed from the value).
fn like(field: &str, value: &str) -> String {
    let v = value.replace('%', "").replace('\'', "''");
    format!("\"{field}\" LIKE '%{v}%'")
}

const SUBJECT: &str = "urn:schemas:httpmail:subject";
const FROM_NAME: &str = "urn:schemas:httpmail:fromname";
const FROM_EMAIL: &str = "urn:schemas:httpmail:fromemail";

/// The `@SQL=` filter for a search and a quick filter, None when there is nothing to test.
pub fn dasl(q: &Query, filter: Filter) -> Option<String> {
    let mut parts = Vec::new();
    for w in &q.words {
        parts.push(format!(
            "({} OR {} OR {})",
            like(SUBJECT, w),
            like(FROM_NAME, w),
            like(FROM_EMAIL, w)
        ));
    }
    for f in &q.from {
        parts.push(format!(
            "({} OR {})",
            like(FROM_NAME, f),
            like(FROM_EMAIL, f)
        ));
    }
    for s in &q.subject {
        parts.push(like(SUBJECT, s));
    }
    match filter {
        Filter::All => {}
        Filter::Unread => parts.push("\"urn:schemas:httpmail:read\" = 0".into()),
        Filter::Flagged => {
            parts.push("\"http://schemas.microsoft.com/mapi/proptag/0x10900003\" = 2".into())
        }
        Filter::Today => parts.push("%today(\"urn:schemas:httpmail:datereceived\")%".into()),
    }
    (!parts.is_empty()).then(|| format!("@SQL={}", parts.join(" AND ")))
}

/// Messages of every inbox matching a `dasl` filter, newest first, `limit` per inbox.
pub fn search_script(filter: &str, limit: usize) -> (String, Value) {
    (
        script(
            r#"$rows = @()
$filter = [string]$inputData.filter
$limit = [int]$inputData.limit
foreach ($b in (Coucou-Inboxes)) {
  try {
    $found = $b.inbox.Items.Restrict($filter)
    $found.Sort('[ReceivedTime]', $true)
    $n = 0; $i = $found.GetFirst()
    while ($i -ne $null -and $n -lt $limit) {
      if ($i.Class -eq 43) { $rows += (Coucou-Row $i $b.store); $n++ }
      $i = $found.GetNext()
    }
  } catch {}
}
[pscustomobject]@{ unread = 0; messages = @($rows) } | ConvertTo-Json -Depth 4 -Compress"#,
        ),
        json!({ "filter": filter, "limit": limit }),
    )
}

/// Sorts one message; prints {"entryId": its id afterwards}. Moving returns the message's new
/// EntryID (Outlook gives a moved message a new one), which the journal keeps for Undo.
pub fn apply_script(entry_id: &str, store_id: &str, action: &Action) -> (String, Value) {
    let payload = match action {
        Action::Junk => json!({ "entryId": entry_id, "storeId": store_id, "action": "junk" }),
        Action::Important => {
            json!({ "entryId": entry_id, "storeId": store_id, "action": "important" })
        }
        Action::MarkRead => {
            json!({ "entryId": entry_id, "storeId": store_id, "action": "markRead" })
        }
        Action::Move(name) => {
            json!({ "entryId": entry_id, "storeId": store_id, "action": "move", "folder": name })
        }
    };
    (
        script(
            r#"$i = Coucou-Item ([string]$inputData.entryId) ([string]$inputData.storeId)
$st = $ns.GetStoreFromID([string]$inputData.storeId)
switch ([string]$inputData.action) {
  'junk' { $m = $i.Move($st.GetDefaultFolder(23)); $new = $m.EntryID }
  'important' { $i.MarkAsTask(4); $i.Save(); $new = $i.EntryID }
  'markRead' { $i.UnRead = $false; $i.Save(); $new = $i.EntryID }
  'move' {
    $folder = [string]$inputData.folder
    $inbox = $st.GetDefaultFolder(6); $dest = $null
    try { $dest = $inbox.Folders.Item($folder) } catch {}
    if (-not $dest) { try { $dest = $st.GetRootFolder().Folders.Item($folder) } catch {} }
    if (-not $dest) { $dest = $inbox.Folders.Add($folder) }
    $m = $i.Move($dest); $new = $m.EntryID
  }
}
[pscustomobject]@{ entryId = $new } | ConvertTo-Json -Compress"#,
        ),
        payload,
    )
}

/// Puts back a message the journal shows as sorted (by the EntryID it had afterwards).
pub fn undo_script(entry_id: &str, store_id: &str, action: &Action) -> (String, Value) {
    let kind = match action {
        Action::Junk | Action::Move(_) => "moveBack",
        Action::Important => "clearFlag",
        Action::MarkRead => "markUnread",
    };
    (
        script(
            r#"$i = Coucou-Item ([string]$inputData.entryId) ([string]$inputData.storeId)
$st = $ns.GetStoreFromID([string]$inputData.storeId)
switch ([string]$inputData.action) {
  'moveBack' { $null = $i.Move($st.GetDefaultFolder(6)) }
  'clearFlag' { $i.ClearTaskFlag(); $i.Save() }
  'markUnread' { $i.UnRead = $true; $i.Save() }
}
Write-Output '{"ok":true}'"#,
        ),
        json!({ "entryId": entry_id, "storeId": store_id, "action": kind }),
    )
}

pub fn unflag_script(entry_id: &str, store_id: &str) -> (String, Value) {
    (
        script(
            r#"$i = Coucou-Item ([string]$inputData.entryId) ([string]$inputData.storeId)
$i.ClearTaskFlag(); $i.Save()
Write-Output '{"ok":true}'"#,
        ),
        json!({ "entryId": entry_id, "storeId": store_id }),
    )
}

/// The message's text (`limit` characters) and its attachments' names.
pub fn detail_script(entry_id: &str, store_id: &str, limit: usize) -> (String, Value) {
    (
        script(
            r#"$i = Coucou-Item ([string]$inputData.entryId) ([string]$inputData.storeId)
$limit = [int]$inputData.limit
$body = [string]$i.Body
if ($body.Length -gt $limit) { $body = $body.Substring(0, $limit) }
$names = @(); foreach ($a in $i.Attachments) { $names += [string]$a.FileName }
[pscustomobject]@{ text = $body; attachments = @($names) } | ConvertTo-Json -Depth 3 -Compress"#,
        ),
        json!({ "entryId": entry_id, "storeId": store_id, "limit": limit }),
    )
}

/// Reads the text (truncated to each item's `limit`) and attachment names for a batch of messages
/// inside one STA COM session. Items that moved or were deleted are skipped without aborting the
/// remaining items.
pub fn detail_batch_script(items: &[(&str, &str, usize)]) -> (String, Value) {
    let payload_items: Vec<Value> = items
        .iter()
        .map(|(entry_id, store_id, limit)| {
            json!({ "entryId": entry_id, "storeId": store_id, "limit": limit })
        })
        .collect();
    (
        script(
            r#"$rows = @()
foreach ($req in @($inputData.items)) {
  if ($null -eq $req) { continue }
  try {
    $eid = [string]$req.entryId
    $sid = [string]$req.storeId
    $i = Coucou-Item $eid $sid
    if ($null -eq $i) { continue }
    $limit = [int]$req.limit
    $body = [string]$i.Body
    if ($body.Length -gt $limit) { $body = $body.Substring(0, $limit) }
    $names = @(); foreach ($a in $i.Attachments) { $names += [string]$a.FileName }
    $rows += [pscustomobject]@{ entryId = $eid; storeId = $sid; text = $body; attachments = @($names) }
  } catch {}
}
[pscustomobject]@{ items = @($rows) } | ConvertTo-Json -Depth 4 -Compress"#,
        ),
        json!({ "items": payload_items }),
    )
}

/// Opens the message, or a reply to it with `body` on top, in Outlook's own window. Nothing
/// is sent: the user sends from Outlook.
pub fn open_script(entry_id: &str, store_id: &str, reply_body: Option<&str>) -> (String, Value) {
    (
        script(
            r#"$i = Coucou-Item ([string]$inputData.entryId) ([string]$inputData.storeId)
if ($null -eq $inputData.replyBody) {
  $i.Display()
} else {
  $r = $i.Reply()
  $replyText = [string]$inputData.replyBody
  if ($replyText.Length -gt 0) { $r.Body = $replyText + "`r`n`r`n" + $r.Body }
  $r.Display()
}
Write-Output '{"ok":true}'"#,
        ),
        json!({ "entryId": entry_id, "storeId": store_id, "replyBody": reply_body }),
    )
}

/// A canonical Windows path without its verbatim prefix (`\\?\C:\x` → `C:\x`,
/// `\\?\UNC\server\share` → `\\server\share`): Outlook crashes in Attachments.Add on `\\?\`.
pub fn plain_path(path: &str) -> String {
    match (path.strip_prefix(r"\\?\UNC\"), path.strip_prefix(r"\\?\")) {
        (Some(unc), _) => format!(r"\\{unc}"),
        (None, Some(rest)) => rest.to_string(),
        _ => path.to_string(),
    }
}

/// Opens a new draft with one attachment (`path` already through `plain_path`). Nothing is sent.
pub fn draft_script(path: &str, subject: &str) -> (String, Value) {
    (
        script(
            r#"$m = $ol.CreateItem(0)
$m.Subject = [string]$inputData.subject
$null = $m.Attachments.Add([string]$inputData.path)
$m.Display()
Write-Output '{"ok":true}'"#,
        ),
        json!({ "path": path, "subject": subject }),
    )
}

/// Saves a message's attachments (only `only` when given) in `folder`; prints their names.
pub fn save_attachments_script(
    entry_id: &str,
    store_id: &str,
    folder: &str,
    only: Option<&str>,
) -> (String, Value) {
    (
        script(
            r#"$i = Coucou-Item ([string]$inputData.entryId) ([string]$inputData.storeId)
$dir = [string]$inputData.folder
$null = New-Item -ItemType Directory -Force -Path $dir
$fullDir = [System.IO.Path]::GetFullPath($dir)
$fullDirWithSep = if ($fullDir.EndsWith('\')) { $fullDir } else { $fullDir + '\' }
$used = @{}
$saved = @()
foreach ($a in $i.Attachments) {
  if ($null -ne $inputData.only -and $a.FileName -ne [string]$inputData.only) { continue }
  try { $leaf = [System.IO.Path]::GetFileName([string]$a.FileName) } catch { continue }
  if ([string]::IsNullOrWhiteSpace($leaf)) { continue }
  $leaf = $leaf.TrimEnd(' ', '.')
  if ([string]::IsNullOrWhiteSpace($leaf) -or $leaf -eq '.' -or $leaf -eq '..') { continue }
  if ($leaf -match '[\\/:\x00-\x1F\x7F]') { continue }
  $baseName = ($leaf -split '\.', 2)[0].TrimEnd(' ')
  if ($baseName -match '^(?i)(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$') { continue }
  $stem = [System.IO.Path]::GetFileNameWithoutExtension($leaf)
  $ext = [System.IO.Path]::GetExtension($leaf)
  $candidate = $leaf
  $idx = 2
  while ($used.ContainsKey($candidate)) {
    $candidate = if ([string]::IsNullOrEmpty($stem)) { "$ext ($idx)" } else { "$stem ($idx)$ext" }
    $idx++
  }
  $leaf = $candidate
  $dest = [System.IO.Path]::GetFullPath((Join-Path $fullDir $leaf))
  if (-not $dest.StartsWith($fullDirWithSep, [System.StringComparison]::OrdinalIgnoreCase)) { continue }
  $a.SaveAsFile($dest)
  $used[$leaf] = $true
  $saved += $leaf
}
[pscustomobject]@{ saved = @($saved) } | ConvertTo-Json -Depth 3 -Compress"#,
        ),
        json!({ "entryId": entry_id, "storeId": store_id, "folder": folder, "only": only }),
    )
}

/// Sends one message from Outlook (the default account), attachments as file paths.
pub fn send_script(
    to: &[String],
    cc: &[String],
    subject: &str,
    body: &str,
    attachments: &[String],
) -> (String, Value) {
    (
        script(
            r#"$m = $ol.CreateItem(0)
$m.To = [string]$inputData.to
if ($inputData.cc) { $m.CC = [string]$inputData.cc }
$m.Subject = [string]$inputData.subject
$m.Body = [string]$inputData.body
foreach ($a in @($inputData.attachments)) {
  if ($a) { $null = $m.Attachments.Add([string]$a) }
}
$m.Send()
Write-Output '{"ok":true}'"#,
        ),
        json!({
            "to": to.join("; "),
            "cc": cc.join("; "),
            "subject": subject,
            "body": body,
            "attachments": attachments,
        }),
    )
}

/// Every account: its name and address.
pub fn accounts_script() -> (String, Value) {
    (
        script(
            r#"$rows = @()
foreach ($a in $ns.Accounts) { $rows += [pscustomobject]@{ name = [string]$a.DisplayName; address = [string]$a.SmtpAddress } }
[pscustomobject]@{ accounts = @($rows) } | ConvertTo-Json -Depth 3 -Compress"#,
        ),
        json!({}),
    )
}

#[derive(Debug, PartialEq, Eq)]
#[cfg_attr(not(windows), allow(dead_code))]
pub enum RunError {
    /// Outlook is not open (or is the new Outlook, which has no COM objects).
    NotRunning,
    /// Not on Windows.
    #[allow(dead_code)]
    Unsupported,
    Failed(String),
}

impl std::fmt::Display for RunError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            RunError::NotRunning => write!(f, "Outlook is not open"),
            RunError::Unsupported => write!(f, "Outlook is only reached on Windows"),
            RunError::Failed(e) => write!(f, "{e}"),
        }
    }
}

/// Reads a script's output: its JSON, or why it failed.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn parse_output(stdout: &str, stderr: &str, ok: bool) -> Result<serde_json::Value, RunError> {
    let text = stdout.trim().trim_start_matches('\u{feff}');
    if let Some(line) = text.lines().rev().find(|l| l.trim_start().starts_with('{')) {
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(line.trim()) {
            if v.get("error").and_then(|e| e.as_str()) == Some("notRunning") {
                return Err(RunError::NotRunning);
            }
            return Ok(v);
        }
    }
    let why = stderr
        .lines()
        .find(|l| !l.trim().is_empty())
        .unwrap_or(if ok { "no answer" } else { "failed" });
    Err(RunError::Failed(why.trim().to_string()))
}

#[cfg(windows)]
static SCRIPT_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

#[cfg(windows)]
pub fn unique_script_path() -> std::path::PathBuf {
    use std::sync::atomic::Ordering;
    use std::time::{SystemTime, UNIX_EPOCH};
    let pid = std::process::id();
    let seq = SCRIPT_SEQ.fetch_add(1, Ordering::Relaxed);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.subsec_nanos())
        .unwrap_or(0);
    std::env::temp_dir().join(format!("coucou-outlook-{pid}-{seq}-{nanos}.ps1"))
}

#[cfg(windows)]
pub struct TempScript(pub std::path::PathBuf);

#[cfg(windows)]
impl Drop for TempScript {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

/// Runs a static script with Windows PowerShell, passing `input` as UTF-8 JSON on stdin,
/// `timeout` at most.
#[cfg(windows)]
pub async fn run(
    source: String,
    input: Value,
    timeout: std::time::Duration,
) -> Result<Value, RunError> {
    let payload = serde_json::to_vec(&input).map_err(|e| RunError::Failed(e.to_string()))?;
    tauri::async_runtime::spawn_blocking(move || {
        use crate::platform::subprocess::{run as run_subprocess, RunOptions, SubprocessError};
        use std::io::Write;
        use std::process::Command;
        let path = unique_script_path();
        let _guard = TempScript(path.clone());
        let mut file = std::fs::File::create(&path).map_err(|e| RunError::Failed(e.to_string()))?;
        // A BOM so Windows PowerShell 5.1 reads the script as UTF-8 (names, accents).
        file.write_all(b"\xEF\xBB\xBF")
            .and_then(|_| file.write_all(source.as_bytes()))
            .map_err(|e| RunError::Failed(e.to_string()))?;
        drop(file);
        let mut cmd = Command::new("powershell.exe");
        cmd.args([
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
        ])
        .arg(&path);
        let out = run_subprocess(
            cmd,
            RunOptions {
                timeout,
                poll_interval: std::time::Duration::from_millis(50),
                stdin: Some(payload),
                capture_stderr: true,
                max_output_bytes: None,
                adopt_job: false,
            },
        )
        .map_err(|e| match e {
            SubprocessError::Timeout => RunError::Failed("Outlook did not answer in time".into()),
            SubprocessError::Spawn(err) | SubprocessError::Wait(err) => {
                RunError::Failed(err.to_string())
            }
        })?;
        drop(_guard);
        parse_output(
            &String::from_utf8_lossy(&out.stdout),
            &String::from_utf8_lossy(&out.stderr),
            out.status.success(),
        )
    })
    .await
    .unwrap_or_else(|e| Err(RunError::Failed(e.to_string())))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_list_attaches_and_never_starts_outlook() {
        let (s, payload) = list_script(12);
        assert!(s.contains("[Console]::OutputEncoding = [System.Text.Encoding]::UTF8"));
        assert!(s.contains("OpenStandardInput()"));
        assert!(s.contains("ConvertFrom-Json"));
        assert!(s.contains("GetActiveObject('Outlook.Application')"));
        let gate = s
            .find("Get-Process -Name OUTLOOK")
            .expect("checks Outlook is open");
        let attach = s
            .find("New-Object -ComObject")
            .expect("attaches to a just-opened Outlook");
        assert!(
            gate < attach && s.contains("if (-not $open) { throw"),
            "never starts Outlook"
        );
        assert!(
            s.contains("$inputData.perInbox")
                && s.contains("GetDefaultFolder(6)")
                && s.contains("ConvertTo-Json")
        );
        assert_eq!(payload["perInbox"], 12);
    }

    #[test]
    fn search_filters_are_dasl() {
        let q = Query::parse("de:dupont objet:\"devis mai\" facture");
        let f = dasl(&q, Filter::Unread).unwrap();
        assert!(f.starts_with("@SQL="));
        assert!(f.contains("\"urn:schemas:httpmail:subject\" LIKE '%facture%'"));
        assert!(f.contains("\"urn:schemas:httpmail:fromname\" LIKE '%dupont%'"));
        assert!(f.contains("\"urn:schemas:httpmail:subject\" LIKE '%devis mai%'"));
        assert!(f.ends_with("\"urn:schemas:httpmail:read\" = 0"));
        assert_eq!(dasl(&Query::default(), Filter::All), None);
        assert!(dasl(&Query::default(), Filter::Today)
            .unwrap()
            .contains("%today("));
        let tricky = dasl(&Query::parse("l'été"), Filter::All).unwrap();
        assert!(tricky.contains("'%l''été%'"));
        let (s, payload) = search_script(&tricky, 30);
        assert!(s.contains("Restrict($filter)"));
        assert!(
            !s.contains("l'été") && !s.contains("l''été"),
            "filter must not be interpolated into script"
        );
        assert_eq!(payload["filter"], tricky);
        assert_eq!(payload["limit"], 30);
    }

    #[test]
    fn actions_move_flag_and_never_delete() {
        let (junk_s, junk_p) = apply_script("E1", "S1", &Action::Junk);
        assert!(junk_s
            .contains("Coucou-Item ([string]$inputData.entryId) ([string]$inputData.storeId)"));
        assert!(junk_s.contains("GetDefaultFolder(23)") && junk_s.contains("$new = $m.EntryID"));
        assert_eq!(
            junk_p,
            json!({ "entryId": "E1", "storeId": "S1", "action": "junk" })
        );

        let (imp_s, imp_p) = apply_script("E", "S", &Action::Important);
        assert!(imp_s.contains("MarkAsTask(4)"));
        assert_eq!(imp_p["action"], "important");

        let (mv_s, mv_p) = apply_script("E", "S", &Action::Move("Compta".into()));
        assert!(mv_s.contains("Folders.Item($folder)") && mv_s.contains("Folders.Add($folder)"));
        assert!(
            !mv_s.contains("Compta"),
            "folder name must not be interpolated into script"
        );
        assert_eq!(
            mv_p,
            json!({ "entryId": "E", "storeId": "S", "action": "move", "folder": "Compta" })
        );

        for a in [
            Action::Junk,
            Action::Important,
            Action::MarkRead,
            Action::Move("X".into()),
        ] {
            let (asrc, _) = apply_script("E", "S", &a);
            let (usrc, _) = undo_script("E", "S", &a);
            let combined = asrc + &usrc;
            assert!(
                !combined.contains(".Delete("),
                "Coucou never deletes a message"
            );
        }
        let (u_junk_s, u_junk_p) = undo_script("E", "S", &Action::Junk);
        assert!(u_junk_s.contains("Move($st.GetDefaultFolder(6))"));
        assert_eq!(u_junk_p["action"], "moveBack");
        let (u_imp_s, u_imp_p) = undo_script("E", "S", &Action::Important);
        assert!(u_imp_s.contains("ClearTaskFlag()"));
        assert_eq!(u_imp_p["action"], "clearFlag");
    }

    #[test]
    fn sending_and_drafts() {
        let (s, payload) = send_script(
            &["a@x.fr".into(), "b@x.fr".into()],
            &[],
            "Plan 'Lyon'",
            "Bonjour",
            &["C:\\p 1.pdf".into()],
        );
        assert!(s.contains("$m.To = [string]$inputData.to"));
        assert!(s.contains("$m.Subject = [string]$inputData.subject"));
        assert!(s.contains("$m.Attachments.Add([string]$a)") && s.contains("$m.Send()"));
        assert!(!s.contains("Plan 'Lyon'") && !s.contains("a@x.fr"));
        assert_eq!(payload["to"], "a@x.fr; b@x.fr");
        assert_eq!(payload["cc"], "");
        assert_eq!(payload["subject"], "Plan 'Lyon'");
        assert_eq!(payload["body"], "Bonjour");
        assert_eq!(payload["attachments"], json!(["C:\\p 1.pdf"]));

        assert_eq!(
            plain_path(r"\\?\C:\Coucou\inbox\a.pdf"),
            r"C:\Coucou\inbox\a.pdf"
        );
        assert_eq!(
            plain_path(r"\\?\UNC\server\share\a.pdf"),
            r"\\server\share\a.pdf"
        );
        assert_eq!(plain_path(r"C:\a.pdf"), r"C:\a.pdf");
        assert_eq!(plain_path(r"\\server\share\a.pdf"), r"\\server\share\a.pdf");

        let (draft_s, draft_p) = draft_script(
            &plain_path("\\\\?\\C:\\Coucou\\inbox\\note d'été 漢字.pdf"),
            "note d'été 漢字.pdf",
        );
        assert!(
            !draft_p["path"].as_str().unwrap().contains(r"\\?\"),
            "Outlook never gets a verbatim path"
        );
        assert_eq!(draft_p["subject"], "note d'été 漢字.pdf");
        assert_eq!(draft_p["path"], r"C:\Coucou\inbox\note d'été 漢字.pdf");
        assert!(draft_s.contains("$m.Subject = [string]$inputData.subject"));
        assert!(draft_s.contains("$m.Attachments.Add([string]$inputData.path)"));
        assert!(
            draft_s.contains("$m.Display()")
                && !draft_s.contains(".Send()")
                && !draft_s.contains("$m.To")
        );

        let (r_s, r_p) = open_script("E", "S", Some("Merci"));
        assert!(r_s.contains("$i.Reply()") && r_s.contains("Display()") && !r_s.contains("Send()"));
        assert_eq!(r_p["replyBody"], "Merci");
        let (_, r_none_p) = open_script("E", "S", None);
        assert!(r_none_p["replyBody"].is_null());

        let (save_s, save_p) = save_attachments_script("E", "S", "C:\\t", Some("plans.pdf"));
        assert!(save_s.contains("$a.FileName -ne [string]$inputData.only"));
        assert_eq!(save_p["folder"], "C:\\t");
        assert_eq!(save_p["only"], "plans.pdf");
    }

    #[test]
    fn untrusted_quotes_and_metacharacters_never_enter_script_source() {
        // Contains ASCII apostrophe, all four Unicode single quotes that Windows PowerShell 5.1
        // treats as string delimiters (U+2018, U+2019, U+201A, U+201B), newlines, and PS syntax.
        let evil = "a'b\u{2018}c\u{2019}d\u{201A}e\u{201B}f; $(calc.exe)\r\n`n$env:USERNAME";
        let evil_vec = vec![evil.to_string()];

        let cases: Vec<(&str, (String, Value))> = vec![
            ("search", search_script(evil, 10)),
            (
                "apply_move",
                apply_script(evil, evil, &Action::Move(evil.into())),
            ),
            ("undo", undo_script(evil, evil, &Action::Junk)),
            ("unflag", unflag_script(evil, evil)),
            ("detail", detail_script(evil, evil, 500)),
            ("detail_batch", detail_batch_script(&[(evil, evil, 500)])),
            ("open", open_script(evil, evil, Some(evil))),
            ("draft", draft_script(evil, evil)),
            (
                "save_attachments",
                save_attachments_script(evil, evil, evil, Some(evil)),
            ),
            (
                "send",
                send_script(&evil_vec, &evil_vec, evil, evil, &evil_vec),
            ),
        ];

        for (name, (src, payload)) in cases {
            assert!(
                !src.contains("calc.exe"),
                "{name}: payload leaked into script"
            );
            assert!(
                !src.contains('\u{2018}'),
                "{name}: U+2018 leaked into script"
            );
            assert!(
                !src.contains('\u{2019}'),
                "{name}: U+2019 leaked into script"
            );
            assert!(
                !src.contains('\u{201A}'),
                "{name}: U+201A leaked into script"
            );
            assert!(
                !src.contains('\u{201B}'),
                "{name}: U+201B leaked into script"
            );
            assert!(
                !src.contains("$env:USERNAME"),
                "{name}: env var leaked into script"
            );
            assert!(
                !src.contains("-AsHashtable"),
                "{name}: must stay compatible with PowerShell 5.1"
            );
            // Confirm the untrusted value is preserved verbatim in the serialized JSON payload.
            let serialized = serde_json::to_string(&payload).expect("valid JSON");
            let roundtrip: Value = serde_json::from_str(&serialized).expect("roundtrip JSON");
            assert_eq!(roundtrip, payload, "{name}: JSON roundtrip mismatch");
            assert!(
                serialized.contains("calc.exe"),
                "{name}: payload should carry the literal input data"
            );
        }

        // Script bodies must be strictly identical regardless of input values.
        assert_eq!(
            draft_script("C:\\a.pdf", "hello").0,
            draft_script(evil, evil).0
        );
        assert_eq!(search_script("safe", 1).0, search_script(evil, 99).0);
        assert_eq!(
            apply_script("E1", "S1", &Action::Junk).0,
            apply_script(evil, evil, &Action::Move(evil.into())).0
        );
        assert_eq!(
            send_script(&["a@b.c".into()], &[], "s", "b", &[]).0,
            send_script(&evil_vec, &evil_vec, evil, evil, &evil_vec).0
        );
        assert_eq!(
            detail_batch_script(&[]).0,
            detail_batch_script(&[("E1", "S1", 400)]).0
        );
        assert_eq!(
            detail_batch_script(&[("E1", "S1", 400)]).0,
            detail_batch_script(&[(evil, evil, 3000), ("E2", "S2", 300)]).0
        );
    }

    #[test]
    fn detail_batch_script_is_ps51_compatible_and_parses_outputs() {
        let (s, empty_payload) = detail_batch_script(&[]);
        assert!(s.contains("foreach ($req in @($inputData.items))"));
        assert!(s.contains("try {"));
        assert!(s.contains("} catch {}"));
        assert!(s.contains("Coucou-Item $eid $sid"));
        assert!(s.contains("if ($body.Length -gt $limit) { $body = $body.Substring(0, $limit) }"));
        assert!(s.contains("attachments = @($names)"));
        assert!(
            s.contains("[pscustomobject]@{ items = @($rows) } | ConvertTo-Json -Depth 4 -Compress")
        );
        assert!(!s.contains("-AsHashtable"));
        assert_eq!(empty_payload, json!({ "items": [] }));

        let (_, single_payload) = detail_batch_script(&[("E1", "S1", 400)]);
        assert_eq!(
            single_payload,
            json!({ "items": [{ "entryId": "E1", "storeId": "S1", "limit": 400 }] })
        );

        let (_, multi_payload) = detail_batch_script(&[("E1", "S1", 3000), ("E2", "S2", 300)]);
        assert_eq!(
            multi_payload,
            json!({
                "items": [
                    { "entryId": "E1", "storeId": "S1", "limit": 3000 },
                    { "entryId": "E2", "storeId": "S2", "limit": 300 }
                ]
            })
        );

        // Empty output JSON
        let empty_val = parse_output(r#"{"items":[]}"#, "", true).unwrap();
        let empty_batch: DetailBatch = serde_json::from_value(empty_val).unwrap();
        assert!(empty_batch.items.is_empty());

        // Single-item output JSON (wrapped as an array by @($rows))
        let single_val = parse_output(
            r#"{"items":[{"entryId":"E1","storeId":"S1","text":"Olá","attachments":["a.pdf"]}]}"#,
            "",
            true,
        )
        .unwrap();
        let single_batch: DetailBatch = serde_json::from_value(single_val).unwrap();
        assert_eq!(single_batch.items.len(), 1);
        assert_eq!(single_batch.items[0].id(), "S1/E1");
        assert_eq!(single_batch.items[0].text, "Olá");
        assert_eq!(single_batch.items[0].attachments, vec!["a.pdf"]);

        // Multi-item output JSON
        let multi_val = parse_output(
            r#"{"items":[{"entryId":"E1","storeId":"S1","text":"Body 1","attachments":[]},{"entryId":"E2","storeId":"S2","text":"Body 2","attachments":["x.pdf","y.png"]}]}"#,
            "",
            true,
        )
        .unwrap();
        let multi_batch: DetailBatch = serde_json::from_value(multi_val).unwrap();
        assert_eq!(multi_batch.items.len(), 2);
        assert_eq!(multi_batch.items[0].id(), "S1/E1");
        assert_eq!(multi_batch.items[0].text, "Body 1");
        assert!(multi_batch.items[0].attachments.is_empty());
        assert_eq!(multi_batch.items[1].id(), "S2/E2");
        assert_eq!(multi_batch.items[1].text, "Body 2");
        assert_eq!(multi_batch.items[1].attachments, vec!["x.pdf", "y.png"]);
    }

    #[test]
    fn save_attachments_script_sanitizes_filenames_and_checks_containment() {
        let (s, _) = save_attachments_script("E", "S", "C:\\t", None);
        assert!(s.contains("[System.IO.Path]::GetFullPath($dir)"));
        assert!(s.contains("[System.IO.Path]::GetFileName([string]$a.FileName)"));
        assert!(s.contains("$leaf -eq '.' -or $leaf -eq '..'"));
        assert!(s.contains(r"$leaf -match '[\\/:\x00-\x1F\x7F]'"));
        assert!(s.contains("CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9]"));
        assert!(s.contains("[System.IO.Path]::GetFullPath((Join-Path $fullDir $leaf))"));
        assert!(s.contains(
            "$dest.StartsWith($fullDirWithSep, [System.StringComparison]::OrdinalIgnoreCase)"
        ));
        assert!(s.contains("$a.SaveAsFile($dest)"));
        assert!(s.contains("$saved += $leaf"));
        assert!(!s.contains("Join-Path $dir $a.FileName"));
        assert!(!s.contains("$saved += [string]$a.FileName"));
        assert!(s.contains("while ($used.ContainsKey($candidate))"));
        assert!(s.contains("$a.FileName -ne [string]$inputData.only"));

        let (only_s, only_p) = save_attachments_script("E", "S", "C:\\t", Some("plan 'été'.pdf"));
        assert!(!only_s.contains("plan"));
        assert_eq!(only_p["only"], "plan 'été'.pdf");
    }

    #[test]
    fn outputs_are_read() {
        assert_eq!(
            parse_output("{\"error\":\"notRunning\"}", "", true),
            Err(RunError::NotRunning)
        );
        let v = parse_output(
            "\u{feff}WARNING x\n{\"unread\":3,\"messages\":[]}\n",
            "",
            true,
        )
        .unwrap();
        assert_eq!(v["unread"], 3);
        assert_eq!(
            parse_output("", "Exception: boom\n", false),
            Err(RunError::Failed("Exception: boom".into()))
        );
        let listing: Listing = serde_json::from_str(
            r#"{"unread":2,"messages":[{"entryId":"E","storeId":"S","account":"a@b.fr","senderName":"Paul","address":"p@c.fr","subject":"Hi","date":1700000000000,"unread":true,"flagged":false}]}"#,
        ).unwrap();
        assert_eq!(listing.messages[0].id(), "S/E");
        assert!(listing.messages[0].unread);
    }

    #[test]
    #[cfg(windows)]
    fn unique_script_paths_are_distinct_and_clean_up() {
        let mut paths = std::collections::HashSet::new();
        for _ in 0..100 {
            let p = unique_script_path();
            assert!(paths.insert(p), "paths must be strictly unique");
        }
        let test_path = unique_script_path();
        std::fs::write(&test_path, b"test").unwrap();
        assert!(test_path.exists());
        {
            let _guard = TempScript(test_path.clone());
        }
        assert!(
            !test_path.exists(),
            "TempScript must delete the file on drop"
        );
    }
}
