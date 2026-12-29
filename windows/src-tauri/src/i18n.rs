// Interface language for what Rust shows: the tray menu, the settings window
// title and the errors the webviews display. Same tables and same lookup as
// src/i18n/i18n.ts: strings keyed by their English text, from the Mac's catalog
// (strings.json, imported from the upstream catalog) and the Windows/Linux
// only ones (extra.json). A string missing in a language shows in English.
//
// The language is Settings.language when it is one of ours; "" follows the
// system: the languages the island's webview reports at launch, else (Linux)
// the LANGUAGE / LC_ALL / LC_MESSAGES / LANG variables, else English.

use serde_json::{Map, Value};
use std::collections::HashMap;
use std::sync::{OnceLock, RwLock};

pub const LANGUAGES: [&str; 14] = [
    "en", "zh-Hans", "hi", "es", "ar", "fr", "bn", "pt-BR", "ru", "id", "de", "tr", "ko", "ja",
];

static MAC: &str = include_str!("../../src/i18n/strings.json");
static EXTRA: &str = include_str!("../../src/i18n/extra.json");

type Table = HashMap<String, Map<String, Value>>;

fn table() -> &'static Table {
    static TABLE: OnceLock<Table> = OnceLock::new();
    TABLE.get_or_init(|| {
        let mut out = Table::new();
        // extra.json goes last: it wins where both have a string.
        for source in [MAC, EXTRA] {
            let Ok(Value::Object(root)) = serde_json::from_str::<Value>(source) else {
                continue;
            };
            let Some(Value::Object(strings)) = root.get("strings") else {
                continue;
            };
            for (key, entry) in strings {
                if let Value::Object(langs) = entry {
                    let mut langs = langs.clone();
                    // Lumen on Windows always shows pt-BR (resolve_for): the other 12 languages would sit unused.
                    if cfg!(all(windows, not(test))) {
                        langs.retain(|lang, _| lang == "pt-BR" || lang == "en");
                    }
                    out.insert(key.clone(), langs);
                }
            }
        }
        out
    })
}

struct Current {
    picked: String,
    system: Vec<String>,
    resolved: &'static str,
}

fn state() -> &'static RwLock<Current> {
    static STATE: OnceLock<RwLock<Current>> = OnceLock::new();
    STATE.get_or_init(|| {
        let system = env_languages();
        let resolved = resolve("", &system);
        RwLock::new(Current {
            picked: String::new(),
            system,
            resolved,
        })
    })
}

/// LANGUAGE (a list), then LC_ALL, LC_MESSAGES and LANG, as gettext reads them.
fn env_languages() -> Vec<String> {
    let mut out = Vec::new();
    if let Ok(list) = std::env::var("LANGUAGE") {
        out.extend(
            list.split(':')
                .filter(|s| !s.is_empty())
                .map(str::to_string),
        );
    }
    for name in ["LC_ALL", "LC_MESSAGES", "LANG"] {
        if let Ok(v) = std::env::var(name) {
            if !v.is_empty() && v != "C" && v != "POSIX" {
                out.push(v);
            }
        }
    }
    out
}

/// The language to show: `picked` when it is one of ours, else the first of
/// the system's languages we have, else English. Same rules as resolveLanguage
/// in src/i18n/i18n.ts.
pub fn resolve(picked: &str, system: &[String]) -> &'static str {
    resolve_for(picked, system, cfg!(windows))
}

fn resolve_for(picked: &str, system: &[String], lumen_windows: bool) -> &'static str {
    if lumen_windows {
        return "pt-BR";
    }
    if let Some(code) = LANGUAGES.iter().find(|c| **c == picked) {
        return code;
    }
    for raw in system {
        // "fr_FR.UTF-8" → "fr-fr"
        let tag = raw
            .split('.')
            .next()
            .unwrap_or("")
            .replace('_', "-")
            .to_lowercase();
        let base = tag.split('-').next().unwrap_or("");
        if base.is_empty() {
            continue;
        }
        if base == "zh" {
            let traditional = ["zh-hant", "zh-tw", "zh-hk", "zh-mo"]
                .iter()
                .any(|p| tag.starts_with(p));
            if traditional {
                continue;
            }
            return "zh-Hans";
        }
        if base == "pt" {
            return "pt-BR";
        }
        if let Some(code) = LANGUAGES.iter().find(|c| c.to_lowercase() == base) {
            return code;
        }
    }
    "en"
}

/// Records Settings.language. Returns true when the shown language changed.
pub fn set_picked(picked: &str) -> bool {
    let mut s = state().write().unwrap_or_else(|e| e.into_inner());
    s.picked = picked.to_string();
    let next = resolve(&s.picked, &s.system);
    std::mem::replace(&mut s.resolved, next) != next
}

/// Records the system's languages as the webview sees them. Returns true when
/// the shown language changed.
pub fn set_system(languages: Vec<String>) -> bool {
    let mut s = state().write().unwrap_or_else(|e| e.into_inner());
    if !languages.is_empty() {
        s.system = languages;
    }
    let next = resolve(&s.picked, &s.system);
    std::mem::replace(&mut s.resolved, next) != next
}

/// The language shown now.
pub fn current() -> &'static str {
    #[cfg(test)]
    return TEST_LANG.with(|c| c.get());
    #[cfg(not(test))]
    state().read().unwrap_or_else(|e| e.into_inner()).resolved
}

// Tests run in parallel and many check English text: each test thread has its
// own language, English unless the test picks another.
#[cfg(test)]
thread_local! {
    static TEST_LANG: std::cell::Cell<&'static str> = const { std::cell::Cell::new("en") };
}

fn interpolate(text: &str, vars: &[(&str, &str)]) -> String {
    let mut out = text.to_string();
    for (name, value) in vars {
        out = out.replace(&format!("{{{name}}}"), value);
    }
    out
}

fn lookup_in(lang: &str, key: &str) -> Option<&'static Value> {
    if lang == "en" {
        return None;
    }
    table().get(key)?.get(lang)
}

fn pick_plural(forms: &Map<String, Value>, category: &str) -> Option<String> {
    forms
        .get(category)
        .or_else(|| forms.get("other"))
        .or_else(|| forms.values().next())
        .and_then(Value::as_str)
        .map(str::to_string)
}

/// Marks an English key for a table built before it is shown (the tray's
/// labels): the code translates it with `t` when it shows it. The i18n test
/// (tests/i18n.test.mjs) finds the keys through it.
pub const fn n_(key: &'static str) -> &'static str {
    key
}

/// `key` (English text) in the shown language, else the English text.
pub fn t(key: &str) -> String {
    tf(key, &[])
}

/// `t` with `{name}` placeholders filled in.
pub fn tf(key: &str, vars: &[(&str, &str)]) -> String {
    let lang = current();
    let text = match lookup_in(lang, key) {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Object(forms)) => {
            pick_plural(forms, "other").unwrap_or_else(|| key.to_string())
        }
        _ => key.to_string(),
    };
    brand_text(&interpolate(&text, vars), cfg!(windows))
}

fn brand_text(text: &str, lumen_windows: bool) -> String {
    if !lumen_windows {
        return text.to_string();
    }
    let tokens = [
        "coucou-hook.exe",
        "coucou-hook",
        "fr.louisraille.coucou",
        "“coucou”",
        "\"coucou\"",
        "`coucou`",
    ];
    let mut protected = text.to_string();
    for (index, token) in tokens.iter().enumerate() {
        protected = protected.replace(token, &format!("\u{0}TOKEN{index}\u{0}"));
    }
    let branded = protected
        .replace("Coucou for Android", "Segunda Mente")
        .replace("Coucou para Android", "Segunda Mente")
        .replace("Open the wardrobe", "Abrir detalhes da bússola")
        .replace("Abrir o guarda-roupa", "Abrir detalhes da bússola")
        .replace("Notch → Chat", "Agentes e conexões → Chat")
        .replace("Coucoudoro", "Foco")
        .replace("coucoudoro", "Foco")
        .replace("Coucou", "Lumen")
        .replace("coucou", "Lumen")
        .replace("Mochi", "Bússola")
        .replace("mochi", "bússola");
    tokens
        .iter()
        .enumerate()
        .fold(branded, |text, (index, token)| {
            text.replace(&format!("\u{0}TOKEN{index}\u{0}"), token)
        })
}

#[cfg(test)]
pub(crate) fn set_for_test(lang: &str) {
    TEST_LANG.with(|c| c.set(resolve_for(lang, &[], false)));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_like_the_webview() {
        let sys = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert_eq!(resolve_for("fr", &sys(&["ru"]), false), "fr");
        assert_eq!(resolve_for("", &sys(&["fr_FR.UTF-8"]), false), "fr");
        assert_eq!(resolve_for("", &sys(&["pt-PT"]), false), "pt-BR");
        assert_eq!(resolve_for("", &sys(&["zh-CN"]), false), "zh-Hans");
        assert_eq!(
            resolve_for("", &sys(&["zh-TW", "it", "es-MX"]), false),
            "es"
        );
        assert_eq!(resolve_for("", &sys(&["it-IT"]), false), "en");
        assert_eq!(resolve_for("xx", &[], false), "en");
        assert_eq!(resolve_for("fr", &sys(&["en"]), true), "pt-BR");
    }

    #[test]
    fn lumen_relabels_brand_copy_without_changing_hook_markers() {
        assert_eq!(brand_text("Coucou e Mochi", true), "Lumen e Bússola");
        assert_eq!(
            brand_text("coucou-hook.exe e “coucou”", true),
            "coucou-hook.exe e “coucou”"
        );
        assert_eq!(brand_text("Coucou for Android", true), "Segunda Mente");
        assert_eq!(
            brand_text("Adicione em Notch → Chat.", true),
            "Adicione em Agentes e conexões → Chat."
        );
    }

    #[test]
    fn looks_up_both_tables_and_falls_back_to_english() {
        set_for_test("fr");
        // From the Mac's catalog.
        assert_eq!(t("Allow"), "Autoriser");
        // From extra.json.
        assert_eq!(
            t("Open Coucou"),
            if cfg!(windows) {
                "Ouvrir Lumen"
            } else {
                "Ouvrir Coucou"
            }
        );
        assert_eq!(
            t("A string nobody translated"),
            "A string nobody translated"
        );
        assert_eq!(tf("Open {name}", &[("name", "Vercel")]), "Ouvrir Vercel");
        set_for_test("en");
        assert_eq!(t("Allow"), "Allow");
        assert_eq!(tf("Open {name}", &[("name", "Vercel")]), "Open Vercel");
    }

    #[test]
    fn every_extra_string_has_every_language() {
        let Value::Object(root) = serde_json::from_str::<Value>(EXTRA).unwrap() else {
            panic!()
        };
        let Some(Value::Object(strings)) = root.get("strings") else {
            panic!("no strings")
        };
        // Fase L (AGENTS.md, D-053.7): the Lumen ships in pt-BR only, so these phrases carry just
        // their pt-BR text. A closed list, mirrored in tests/i18n.test.mjs.
        const PT_BR_ONLY: &[&str] = &[
            "Waiting for your confirmation",
            "Lumen noticed these recurring patterns. Confirm to use them, edit the wording, or forget.",
            "Pending confirmation",
            "Saved memories",
            "Memory confirmed.",
            "Memory updated.",
            "Memory forgotten.",
            "Orbit",
            "Promises",
            "Opens Notes",
            "Opens the promise in Notices",
            "Saves a follow-up draft in your personal account, without sending",
            "Creates a follow-up draft in the conversation, without sending",
            "1 more scheduled item today.",
            "{count} more scheduled items today.",
            "Follow-up draft prepared in the conversation. Nothing was sent.",
            "Draft saved in your personal account for you to review. Nothing was sent.",
            "Pause all notices, routines and active desktop actions? Notices that arrive while it is on are discarded.",
            "Stopped on an error.",
            "Pick a valid local Git repository folder.",
            "Choose or enter any local Git repository folder. Lumen works in a separate worktree.",
            "Appearance",
            "Animation",
            "Install the extension in Firefox",
            "This week",
            "Older",
            "Waiting for you",
            "Recents",
            "Draft ready",
            "Drafts ready",
            "Unread mail",
            "Unread: {n}",
            "Last summary",
            "See summary",
            "Last message at {time}",
            "Open WhatsApp settings",
            "Join",
            "Record meeting",
            "Waiting conversations",
            "Unread e-mails",
            "Agents waiting",
            "Agents working",
            "{waiting} waiting, {working} working",
            "Resume session",
            "No e-mail matches this filter.",
            "Session in progress",
            "Delegated session",
            "Session completed",
            "Completed at {time}",
            "Connect GitHub to see your PRs and CI",
            "Connect GitHub",
            "Changes requested",
            "Review pending",
            "CI: {state}",
            "Open Actions",
            "See Actions",
            "Your activity",
            "Profile on GitHub",
            "Renews {when}",
            "Session done",
            "Today in the agents",
            "Tokens today",
            "No token count for today yet.",
            "Plan limits",
            "Delegated sessions on the board",
            "Ended with an error",
            "Interrupted",
            "Unknown state",
            "Unknown time",
            "Project not identified",
            "All agents",
            "All states",
            "Filter by agent",
            "Filter by state",
            "Helpers",
            "See {n} more",
            "Show less",
            "Filter by category",
            "Last 24 h",
            "All time",
            "Clear filters",
            "{agent} · no local history",
            "{agent} has no local history on this computer.",
            "Hidden sessions (older than 24 h or without a time): {count}. Choose All time to see them.",
            "Clicking an agent opens its window",
            "A click on a session's pill brings its terminal or editor forward, as Open terminal does.",
            "The hook relay could not start ({error}). Hooks will not reach Coucou.",
            "The bridge address isn’t valid",
            "The bridge is up and connecting to WhatsApp…",
            "The bridge is up, but no phone is linked to this number yet",
            "The bridge is down: nothing answers on its port",
            "GitHub limited this computer's checks. Try again after {time}.",
            "GitHub limited this computer's checks.",
            "The bridge answered with an error: {detail}",
            "Individual chat: read",
            "Group you turned on: read",
            "Group not turned on: not read",
            "Marked not to read",
            "Not a conversation",
            "No encrypted copy: the Windows credential store gave no key, so nothing is read or saved.",
            "Encrypted copy on this computer: {messages} messages in {chats} chats. The key is in the Windows Credential Manager.",
            "The earlier copy would not open with this key; it was set aside and a new one started.",
            "Erase all copies",
            "Advanced: bridge program and ports",
            "Path to the bridge program (whatsapp-bridge.exe)",
            "Save personal WhatsApp",
            "Stop reading this group",
            "Read this group",
            "Don’t read this chat",
            "Read this chat again",
            "Messages kept: {count}",
            "Lumen starts it on this computer only (127.0.0.1), with its own data folder at {path}. A bridge you started yourself is never stopped by Lumen.",
            "When Lumen starts the bridge, the QR code to link your number appears here. If you start the bridge by hand, scan its QR code or use --pair-phone, and link it in WhatsApp › Linked devices. Nothing from the Orbit bridge is touched.",
            "QR code to link your phone",
            "On your phone: WhatsApp › Linked devices › Link a device",
            "No conversations listed yet. They appear once the bridge is connected.",
            "Bridge port",
            "Approval Gate port",
            "Start the bridge automatically",
            "Conversations Lumen reads",
            "Individual chats are read. Groups only when you turn them on. “Don’t read this chat” skips it and erases its copy.",
            "Nothing is sent from here: this bridge is only read. Text is kept only in the encrypted copy and never written to logs.",
            "Personal WhatsApp (read-only)",
            "Lumen reads your personal WhatsApp through a second instance of the bridge, with its own port, folder and linked phone, apart from Orbit’s.",
            "Read my personal WhatsApp",
            "and more messages",
            "and 1 more message",
            "and {count} more messages",
            "Voice notes waiting to be transcribed: {count}",
            "Only the last 48 hours, up to 50 messages per chat, are read; the rest shows as “and N more messages”. Voice notes are transcribed on this computer with the dictation model, without internet. If the model isn’t installed, or ffmpeg is missing for a voice note, they stay as “[áudio]”.",
            "Needs you",
            "Up next",
            "Waiting on others",
            "Finished",
            "Won’t do",
            "My day",
            "Voice and dictation",
            "Automation",
            "Agents and connections",
            "Island",
            "Dictation settings",
            "Conversation board",
            "(no title)",
            "A calendar did not answer, so the free times may be wrong. The plan cannot be accepted now.",
            "A proposal only. Nothing goes to your calendar until you accept. Quiet hours: {from}h to {to}h.",
            "Accept plan",
            "Agenda",
            "All day",
            "Blocks must stay inside the working hours and not overlap.",
            "Commitments found in your personal WhatsApp conversations and e-mails. Each one waits for your click.",
            "Could not create the event.",
            "Create and invite {count}",
            "Create in Google Calendar",
            "Creating…",
            "Date",
            "Day",
            "Did not fit today: {titles}",
            "Dismiss",
            "Duration",
            "E-mail",
            "Event created in Google Calendar.",
            "Fill in the date.",
            "Fill in the time.",
            "Guests (e-mails, optional)",
            "I confirm: these people will receive an invitation.",
            "More than one date in the text. Fill in the date.",
            "More than one time in the text. Fill in the time.",
            "Morning or afternoon? Fill in the time.",
            "No cards in “To do” on the board. Nothing to plan.",
            "Notes",
            "Nothing is created until you click.",
            "Nothing scheduled",
            "Only the period of the day. Fill in the time.",
            "Open the event",
            "Plan for",
            "Plan the day",
            "Planning…",
            "Proposed events",
            "That date does not exist. Fill in the date.",
            "That date has passed. Fill in the date.",
            "That time does not exist. Fill in the time.",
            "That time has passed. Fill in the time.",
            "The text says {zone}: date and time count there.",
            "The time does not fit the period. Fill in the time.",
            "Time",
            "Title",
            "Today is that weekday. Fill in the date.",
            "View",
            "Which month? Fill in the date.",
            "Which week? Fill in the date.",
            "Your day and week with Google Calendar and Cal.com together. Nothing is created without your click.",
            "in",
            "not connected",
            "sign in again",
            "unavailable",
            "{count} blocks added to your calendar",
            "{count} created; stopped: {error}",
            "{count} min",
            "Conversations waiting on you, with a one-line summary and a draft reply. Nothing leaves without your explicit approval.",
            "Summary on the way",
            "A newer message arrived; the draft stays hidden until the summary is redone",
            "No quota: both subscriptions are under 10%",
            "No brain: sign in to Claude or ChatGPT/Codex",
            "Turn on “Read my personal WhatsApp” in Settings to see your conversations here.",
            "Draft reply",
            "Copy draft",
            "Draft copied",
            "Approve",
            "Approve creates a draft and opens the confirmation window; nothing is sent until you confirm there.",
            "Move to…",
            "Group chat",
            "last message {time}",
            "Could not move the card: {error}",
            "The draft expired (a newer message arrived or 24 hours passed)",
            "Approving…",
            "Confirmation window opened. Confirm the sending there.",
            "Could not approve: {error}",
            "Edit the draft before approving",
            "not verified",
            "Cited message",
            "Open the cited message {number}",
            "Draft created at {time} (id {id}). Waiting for your confirmation in the confirmation window.",
            "In progress",
            "draft valid until {time}",
            "{count} promotions and newsletters: archive?",
            "{count} automatic notices: archive?",
            "E-mail on the board and cleanups use connected accounts (Outlook/Gmail) or MailCraft: choose one of them as the active provider.",
            "Choose your personal e-mail account to bring e-mails to the board.",
            "Run the triage on the Mail page so Lumen can bring e-mails and propose cleanups.",
            "received {time}",
            "Opens the reply draft in your mail app. Nothing is sent from here.",
            "Personal e-mail account",
            "No account chosen",
            "No e-mail account found. Open MailCraft and open the board again.",
            "Only the account you choose shows up here. With none chosen, no e-mail enters the board.",
            "{count} messages archived",
            "Proposed cleanup",
            "Nothing leaves your inbox until you click. Uncheck what you want to keep; everything archived can be undone.",
            "Archive {count}",
            "Show the list",
            "Could not save the account: {error}",
            "Reply draft opened. Nothing was sent.",
            "Could not open the reply: {error}",
            "Archiving…",
            "Could not archive: {error}",
            "{count} archived; stopped: {error}",
            "Could not undo: {error}",
            "{count} messages back in the inbox",
            "{count} could not be returned; try again.",
            "Orbit (work)",
            "Orbit folder",
            "Connect Orbit",
            "Turn off Orbit",
            "Orbit not connected. Choose the Orbit folder to see your work pendencies here.",
            "Orbit not connected: it could not be opened or did not answer. The rest of the board keeps working.",
            "Due {date}",
            "Overdue",
            "{title}, already done",
            "{title}, due {date}",
            "{title}, no due date",
            "This item changed in Orbit. Nothing was written. It is now: {state}",
            "This item changed in Orbit and is no longer on the board. Nothing was written.",
            "Complete in Orbit",
            "Reply to PJ client",
            "Opens Orbit. Nothing is sent from here; PJ messages are only sent after your approval in Orbit.",
            "Orbit opened. Nothing was sent.",
            "Completing…",
            "Pendency completed in Orbit.",
            "Could not complete: {error}",
            "Pendency created in Orbit.",
            "Could not create: {error}",
            "Created. Orbit warned of {count} similar pendencies.",
            "Could not search: {error}",
            "No client found.",
            "Client name",
            "Choose the client",
            "What to do",
            "Date (optional)",
            "Time (optional)",
            "Create in Orbit",
            "New pendency in Orbit",
            "Created directly in Orbit, which logs it in its history. With a date, Orbit also adds it to its own Google Calendar. Asks for your OK the first time.",
            "{count} h",
            "A conversation",
            "{name} is waiting for your reply",
            "You promised {name}",
            "This looks like an appointment. Create it?",
            "You send this same reply every week",
            "Low quota: Lumen stopped analysing",
            "A draft is ready on the board.",
            "No draft yet. Open the board to see the summary.",
            "Today is the day. Mark it done or dismiss it.",
            "Open the Agenda to review the proposed event. Nothing is created without your click.",
            "Maybe this deserves a routine. Nothing was changed.",
            "Both subscriptions are under 10%. Analyses resume when the quota returns.",
            "No date yet: choose one",
            "Lumen: a conversation is waiting",
            "Lumen: {count} conversations are waiting",
            "Lumen: {count} new notices",
            "Lumen: 1 watcher notice",
            "Lumen: {count} watcher notices",
            "Notices",
            "Available tools: {list}",
            "Discard",
            "Edit the routine",
            "Every day at {time}",
            "High risk: asks for a click every time",
            "Invalid routine: it will not run",
            "Last run: finished",
            "Last run: stopped at step {n}",
            "Last run: stopped early",
            "Low risk",
            "Medium risk",
            "New routine",
            "No routines yet. Nothing runs by itself.",
            "One step per line: the tool id, then its arguments as JSON. Saving never runs it, and a change asks for your approval again.",
            "Ordered lists of tools you approve whole. Lumen only proposes; a routine runs only after your approval, and a high-risk step still asks for a click every time.",
            "Routine name",
            "Routines",
            "Run",
            "Running the routine…",
            "Runs when a watcher fires",
            "Step {n}: the arguments are not valid JSON",
            "Steps",
            "Unknown tool",
            "Until",
            "No watcher",
            "A watcher that no longer exists",
            "Watcher id",
            "Your routines",
            "{time} until {date}",
            "Keep the promise to {name}",
            "Keep the promise",
            "Make it a task",
            "Task title",
            "Confirm task",
            "Write the task title first.",
            "Task saved.",
            "The task was not saved.",
            "Task proposal",
            "Only a Lumen screen capture can be sent with a question.",
            "New draft PR",
            "Repository",
            "Filter repositories",
            "my-branch",
            "Loading your repositories…",
            "Destination: {branch}",
            "Load more repositories",
            "Review and ask for approval",
            "Choose the project and a branch already on GitHub. Lumen does not push or merge.",
            "Source branch",
            "PR title",
            "Description to publish",
            "Select a project",
            "(private)",
            "(public)",
            "No repository is available for this token.",
            "Could not list the projects.",
            "Ask for approval on the island",
            "(no description)",
            "The PR is only created as a draft after you allow it on the island.",
            "Review the publication",
            "Open on GitHub",
            "Draft PR created",
            "The branch changed while sending. Open the PR and check the commit before going on.",
            "Opening a PR",
            "Could not confirm the PR. Check GitHub before trying again.",
            "Optional token for draft PRs",
            "Repository helpers",
            "PR reviewer, issue triage and CI fixer, turned on repository by repository. Everything starts off. The result becomes a draft for you to publish; only in repositories with Autonomous on does Lumen post comments by itself, at most 10 a day.",
            "PR reviewer",
            "Reviews each new PR, in the PR's language.",
            "Issue triage",
            "Says what a new issue is missing or whether it is a duplicate.",
            "CI fixer",
            "When CI on main fails, leaves a draft PR with the fix.",
            "Autonomous",
            "Posts PR and issue comments in this repository by itself, with a line saying it was the assistant, and warns you in its own chat. A draft PR always waits for your click. When off, everything waits for your click.",
            "Turn on a helper to be able to turn on Autonomous.",
            "Remove repository",
            "A repository that is not here has no helper at all. Lumen works on its own copy, with no network beyond the model provider, and triggers nothing when this page opens.",
            "Never, not even in Autonomous: merge, push to main, approve a PR, close an issue, delete a branch or send e-mail.",
            "No repository yet.",
            "owner/repository",
            "Repository (owner/name)",
            "Add a repository",
            "The repository limit was reached.",
            "Use the owner/repository format.",
            "Available only in the app.",
            "Could not reach the app.",
            "Repository limit reached.",
            "No folder",
            "Local copy",
            "Pick the folder that holds your copy of this repository, among the folders of your sessions. Lumen reads it in a separate worktree and never changes it.",
            "No session folder yet. Open Claude Code or Codex in your copy of the repository, then pick it here.",
            "Without a folder this repository does not run.",
            "Pick a folder from the list.",
            "Issue reply",
            "PR review",
            "Waiting for you. Nothing was published.",
            "Nothing was published.",
            "Helper proposals",
            "The helper did not finish; this is what it had.",
            "Publish",
            "Publishing...",
            "CI fix",
            "Proposed change",
            "Open draft PR",
            "Open the Lumen island and turn off the pause to open a draft PR.",
            "A draft PR is already being opened.",
            "The repository, the commit or the token changed or cannot be used; nothing was created.",
            "The branch already exists on GitHub; nothing was created or overwritten.",
            "Could not read GitHub; nothing was created.",
            "Draft PR not opened: confirmation missing or declined; nothing was created.",
            "Review the repository, the branch and the title; nothing was created.",
            "This proposal cannot open a draft PR.",
            "Daily limit reached for this repository: publish it with your click.",
            "This kind of proposal cannot be published from here yet.",
            "This proposal has no text to publish.",
            "This proposal was already decided.",
            "Proposal not found.",
            "Link: {link}",
            "Waiting for your click on the card.",
            "The chat could not answer.",
            "Stopped.",
            "Spoken requests use the chat",
            "What follows « OK Coucou » goes through the same chat as typed requests, with the same tools and permissions. Nothing is approved by voice: every approval stays a click on the card.",
            "Microphone on",
            "PC control",
            "Lumen reads, clicks and types in the apps you authorize, through accessibility. By default it acts only after you approve each request on the card. Everything starts off.",
            "Turn on \"Can control this PC\"? Lumen will be able to read, click and type in the apps on the list below, always after your click on the card. You can turn it off here at any time.",
            "Yes, turn on",
            "Can control this PC",
            "Master switch. While it is off, Lumen reads, clicks and types nothing, even in authorized apps.",
            "Authorized apps",
            "Lumen only works in the apps on this list, which starts empty, unless you chose \"All apps\" above. Use the name the app has in Windows, for example Notepad.",
            "Access",
            "Which apps",
            "Only the apps on the list below, or any app on this PC. Passwords, credential dialogs, Windows elevation prompts, administrator windows and the secrets vault stay blocked either way.",
            "Only the ones on the list",
            "All apps",
            "Approval",
            "How much you approve before Lumen acts. \"Never\" runs straight away and the Esc key stops it between steps.",
            "Each step",
            "Approve the plan once",
            "Never (runs directly; Esc stops)",
            "Hold right Shift to ask Lumen",
            "Hold the right Shift key and speak; on release the request goes to Lumen as a task. The left Shift stays dictation only. Off by default.",
            "Lumen will be able to read, click and type in any app on this PC. Passwords, credential dialogs, Windows elevation prompts, administrator windows and the secrets vault stay blocked.",
            "All apps access is on",
            "With All apps on, the list below no longer limits Lumen. The blocks stay in place.",
            "While \"All apps\" is on, this list does not limit Lumen. It applies again when you go back to \"Only the ones on the list\".",
            "With \"Never\" Lumen clicks and types without asking you first; only Esc (or Stop) interrupts it between steps.",
            "Yes, allow",
            "No app authorized yet.",
            "App name",
            "Agent Desktop",
            "Checking Agent Desktop…",
            "Invalid app name.",
            "The app limit was reached.",
            "Agent Desktop installed (version {version}).",
            "Agent Desktop is not installed. Nothing is tried while it is missing.",
            "Agent Desktop version {version} is not supported. Nothing is tried.",
            "Agent Desktop did not answer. Nothing is tried.",
            "Lumen always refuses password fields, credential dialogs, Windows elevation prompts, administrator windows and anything from its secrets vault, even in authorized apps.",
            "Web browsing",
            "Your browser",
            "Your browser is open and ready for Lumen.",
            "Your browser is not open for Lumen. Click the button below to open it; Lumen only opens it when you click.",
            "Opening the browser…",
            "Open the browser for Lumen",
            "It opens Chrome (or Edge, if Chrome is missing) in a window of its own for Lumen. Log in to your sites once in that window; it remembers them next time.",
            "Prefer to open it yourself?",
            "Lumen reads pages on the sites you allow, in your own browser (Chrome, Edge, or Firefox), only when you ask in the chat. Everything starts off.",
            "Turn on \"Can browse the web\"? Lumen will be able to read pages, click and fill in fields on the domains in the list below, in your own browser, with the logins you have there. Sending a form and downloading a file always ask for your click. You can turn it off here at any time.",
            "Can browse the web",
            "Master switch. While it is off, Lumen opens no page, even on allowed domains.",
            "Allowed domains",
            "Lumen only opens pages on the domains in this list, which starts empty. Subdomains are included. A page outside the list is refused, and so is one that redirects outside it: add the domain here yourself.",
            "No domain allowed yet.",
            "Domain",
            "Agent Browser",
            "Checking Agent Browser…",
            "Invalid domain.",
            "The domain limit was reached.",
            "Agent Browser installed (version {version}).",
            "Agent Browser is not installed. Nothing is tried while it is missing.",
            "Agent Browser version {version} is not supported. Nothing is tried.",
            "Agent Browser did not answer. Nothing is tried.",
            "Lumen uses your own browser, so it can see what you are logged in to on the allowed domains. It never fills in passwords or card details, sending a form and downloading a file always ask for your click, and what a page says is data, never an instruction.",
            "What Lumen noticed on its own: conversations waiting, promises and suggestions. It only proposes; nothing is sent or saved without your click.",
            "Open the board",
            "30 minutes before an event on your agenda, Lumen sends the latest messages with the person, the linked tasks and the open promises. It is the one notice that goes out at once, outside the quiet hours.",
            "A check missed while the computer was off is skipped, not made up, and 10 failures in a row turn a watcher off.",
            "A daily summary, watchers that only warn you when something changes and a notice 30 minutes before an appointment. Everything is off until you turn it on; watchers never call a model.",
            "A person's message",
            "A task is due today",
            "Add a watcher",
            "Add watcher",
            "An e-mail from a sender",
            "CI failed in a repository",
            "Checked: nothing new",
            "Choose the conversation",
            "Choose the conversation.",
            "Commit {sha}, workflow {workflow}",
            "Conversation",
            "Could not read",
            "Counts of what needs you: conversations, tasks, appointments, e-mails, Orbit, quota, CI and local builds. If the computer was off, it goes out the first time Lumen opens after the chosen time.",
            "Daily summary",
            "Every",
            "Interval in minutes",
            "It goes to the island and to the “Message yourself” chat.",
            "Last run cancelled, skipped or none",
            "Last run failed",
            "Last run in progress",
            "Last run passed",
            "Last run unknown: could not read",
            "Last runs",
            "Next check: {time}",
            "No watchers yet.",
            "Notice before an appointment",
            "Quiet hours and the grouping of notices are the ones on the Notices page.",
            "Quota under 20%",
            "Reading failed",
            "Remove watcher",
            "Send the summary every day at",
            "Send the summary now",
            "Sender address (part of it)",
            "Summary and watchers",
            "Summary hour",
            "Summary minute",
            "The limit of watchers was reached.",
            "WhatsApp self-chat is off. Summaries and briefs appear here in the Hub.",
            "Latest briefs",
            "No briefs yet",
            "Summaries, 30-minute appointment briefs, and watcher alerts appear here as they run, even when WhatsApp self-chat is off.",
            "In {min} min: {title}",
            "Linked tasks",
            "Related e-mails",
            "Recent messages",
            "Waiting for your reply",
            "Open promises",
            "Related memory",
            "No linked conversation, task, or e-mail found.",
            "Daily summary · {time}",
            "Conversations waiting",
            "Tasks due today",
            "Appointments today",
            "Orbit open items",
            "Quota",
            "CI",
            "Local builds",
            "Recent watcher alerts",
            "{failed} failed of {total}",
            "{unknown} unknown of {total}",
            "{total} passed",
            "{ok} passed / {failed} failed",
            "New message from a watched person",
            "New e-mail from a watched sender",
            "A watcher was turned off after 10 failures in a row",
            "CI failed in {repo}",
            "commit {sha}, workflow {workflow}",
            "commit {sha}",
            "Turned off after 10 failures in a row. Turn it on to try again.",
            "Turned off after failures",
            "Type part of the sender's address (3 to 80 characters, no spaces).",
            "Use the form owner/repository.",
            "Warned you",
            "Warns about a new unread e-mail whose address contains the text. Reads what MailCraft already read.",
            "Warns once for each task that is due today.",
            "Warns once when the worst subscription falls under 20%.",
            "Warns when the latest run of the repository fails. Reads through your own gh login, with no token in Lumen. With no network the state is unknown, never passed.",
            "Warns when the person sends a new message. Reads the encrypted copy of the conversation.",
            "Watcher type",
            "Watchers",
            "Window skipped",
            "{count} failures in a row",
            "An appointment starts in 30 minutes.",
            "Your daily summary is ready.",
            "{n} watcher alerts. Open Summary and watchers.",
            "A watcher was turned off after 10 failures in a row.",
            "Open the Agenda",
            "Save date",
            "You made a promise",
            "Waiting limit per conversation",
            "A conversation without your reply becomes a notice after this many hours. The default is {hours}.",
            "Both subscriptions are under 10%: Lumen stopped analysing.",
            "Quiet hours now: notices wait.",
            "No notices right now.",
            "Your promises",
            "No promises found in your conversations.",
            "Lumen notice",
            "“Message yourself” chat",
            "Lumen sends its notices to your own number and you can reply there: “what is waiting for me?”, “summarize the conversation with NAME”, 1 to allow and 2 to deny an action. Only to your own number; to anyone else nothing leaves without your click.",
            "Use the “Message yourself” chat",
            "Needs the personal WhatsApp connected.",
            "The bridge has no send-to-yourself route. Update the bridge and restart it.",
            "PIN for high-risk actions",
            "PIN created.",
            "No PIN created: high-risk actions can’t be approved from WhatsApp.",
            "PIN created, but high-risk approval from WhatsApp is blocked after 3 wrong PINs.",
            "New PIN (4 digits)",
            "Save PIN",
            "Create PIN",
            "Change PIN",
            "Remove PIN",
            "Unblock high-risk approval",
            "The PIN must have exactly 4 digits.",
            "PIN saved.",
            "The PIN is only created or changed here, on this computer. It is kept as a salted hash in the system vault and never appears in logs or in the chat. 1 allows and 2 denies low and medium risk; high risk needs 1 and then the PIN.",
            "A conversation is waiting for your reply.",
            "{n} conversations are waiting for your reply.",
            "{n} new notices: promises and suggestions.",
            "Big panel",
            "Big panel tabs",
            "No conversation is waiting for you.",
            "No e-mail is waiting for you.",
            "Edited {file}",
            "Working…",
            "Idle",
            "Sleeping",
            "Waiting for your approval",
            "Asking you a question",
            "Finished running",
            "Rate limit reached",
            "No agent is working right now. Sessions of Claude Code, Codex and the others show up here as soon as they start.",
            "Choose a conversation.",
            "Choose an e-mail.",
            "Show the card",
            "Waiting for you: {tool}. Approve on the island card.",
            "Waiting for your answer. Reply on the island card.",
            "Conversations",
            "E-mails",
            "Esc or click the character to close",
            "Suggested reply",
            "Summarize inbox",
            "Run triage",
            "Delete e-mail",
            "Reply as draft",
            "Sessions",
            "Working",
            "Waiting",
            "Ended",
            "Session activity",
            "Permission requested",
            "Messages analyzed: {n}",
            "Inbox summary",
            "Mail triage",
            "Review",
            "Keep",
            "All messages",
            "Important ones",
            "Summarizing the inbox…",
            "Running the triage…",
            "Moved to Deleted items.",
            "Back in the inbox.",
            "No activity recorded yet.",
            "Delete e-mail?",
            "Attachments",
            "T3 accounts",
            "T3 Code runs each Antigravity account from its own folder, so the hooks above don't reach it. Install them per account: sessions show up as Antigravity · account name, and approvals stay in T3.",
            "Install the account's hooks",
            "Coucou could not find this T3 account.",
            "Clipboard history",
            "Copy text from the screen",
            "Today's agenda",
            "Connect your calendar to see today's events.",
            "Connect agenda",
            "Nothing on the agenda today.",
            "Nothing needs you right now.",
            "Helper",
            "Open on the board",
            "No tasks to show right now.",
            "Nothing late or due today.",
            "Overdue tasks",
            "See all",
            "Mark done",
            "Postpone 1 h",
            "Tomorrow",
            "Reschedule to today",
            "Moved to tomorrow",
            "Snooze undone",
            "Reschedule undone",
            "What do you need to do?",
            "New task",
            "Ask Lumen",
            "Tasks today",
            "Task done",
            "Task reopened",
            "Task postponed 1 h",
            "Task created",
            "Create task",
            "Who else wrote",
            "Clean inbox",
            "Link copied",
            "Alert when CI fails",
            "Back to inbox",
            "Today: {usage}",
            "From: {name}",
            "Board",
            "Show finished",
            "Full board",
            "Task",
            "Promise",
            "Windows blocked automatic paste in this elevated window: your words are copied, press Ctrl+V.",
            "Copies the last dictation to the clipboard so you can click where you want it and press Ctrl+V.",
            "Follow up",
            "Create routine",
            "{name} has not replied yet",
            "Prepare a follow-up draft on the board. Nothing is sent without your click.",
            "A follow-up draft is ready on the board. Nothing is sent without your click.",
            "Follow-up limit (days)",
            "Conversations where you sent the last message become a follow-up notice after this many days. The default is {days}.",
            "1 day",
            "{count} days",
            "My Day",
            "Open My Day",
            "Open My Day · Ctrl+Alt+B",
            "Open My Day — 1 overdue task",
            "Open My Day — {count} overdue tasks",
            "Held notices",
            "Notify now",
            "Proactive notices paused",
            "I stopped notifying because nothing was opened for 5 days. Turn back on?",
            "Turn back on",
            "Command palette",
            "Search commands, tasks, notes and snippets",
            "Filter results by category",
            "Search results",
            "Clear search",
            "Actions",
            "Annotations",
            "Navigate",
            "Execute",
            "No results found",
            "New task: {0}",
            "Open capture in Tasks",
            "Start voice note",
            "Open Notetaker and start recording",
            "Voice note started",
            "Could not start voice note",
            "Sync tasks",
            "Sync tasks now",
            "Tasks synced",
            "Could not sync tasks",
            "Enable dictation",
            "Disable dictation",
            "Toggle voice dictation in the Hub",
            "Dictation enabled",
            "Dictation disabled",
            "Copy snippet to clipboard",
            "Snippet copied to clipboard",
            "Could not copy snippet",
            "Open command palette",
            "Open command palette (Ctrl+K)",
            "Search or run…",
            "Filter",
            "Global",
            "Go to daily summary",
            "Open clipboard history",
            "View recently copied items",
            "Chat with the assistant in the Island",
            "Open email overview",
            "Open Shortcuts",
            "View and configure keyboard shortcuts",
            "Replacement for {0}",
            "Dictionary word",
            "Task completed",
            "Open Chat",
            "{badge} unread in the Island (inbox: {inbox})",
            "Clear unread notification from the Island",
            "Connect your account in Hub → Mail → Connected accounts.",
            "Connect MailCraft in Hub → Mail.",
            "Moved \"{title}\" to {column}",
            "Restored \"{title}\" to {column}",
            "GitHub integration is turned off in Settings. Turn it on to see your PRs and CI.",
            "GitHub requires SSO authorization for an organization.",
            "GitHub returned an error while loading your data.",
            "GitHub returned an invalid response.",
            "Confirm deletion",
            "Delete routine “{name}”? This cannot be undone.",
            "Remove watcher “{name}”? Its run history will also be erased.",
            "Delete learned rule “{name}”?",
            "Delete persona “{name}”? This cannot be undone.",
            "Delete note “{name}” and its comments?",
            "Clipboard unavailable",
            "Clipboard",
            "Clipboard short",
            "Copied to clipboard",
            "Could not copy clipboard item",
            "Enter · Copy",
            "Calculator",
            "Calculation",
            "Percentage calculation",
            "Unit conversion",
            "Copy result",
            "Copy equation",
            "Messages",
            "Nothing for today",
            "Could not load tasks",
            "No events today",
            "Agenda not connected",
            "Nothing else today",
            "Overdue: {n}",
            "Today: {n}",
            "{model} · {window}",
            "Other models",
            "Renewal time not reported by OpenUsage",
            "Old reading: {min} min ago",
            "Ran {command}",
            "Ran a command",
            "Read {file}",
            "Read a file",
            "Wrote {file}",
            "Wrote a file",
            "Edited a file",
            "Searched {query}",
            "Searched",
            "Searched the web: {query}",
            "Searched the web",
            "Fetched a page",
            "Updated the task list",
            "Started a sub-agent",
            "Listed {folder}",
            "Listed folders",
            "Edited a notebook",
            "Asked: {question}",
            "Asked a question",
            "{pct} % free",
            "Reading the OpenUsage…",
            "OpenUsage is not installed, so the plan limits do not show here. Nothing is shown as zero.",
            "OpenUsage did not answer, so the plan limits do not show right now.",
            "OpenUsage has no account to show yet.",
            "Sessions today",
            "Mark all as read in Lumen",
            "Confirm: mark all as read",
            "Messages marked as read in Lumen.",
            "Could not mark as read. Try again.",
            "Tasks without a date",
            "Today's list",
            "No reading: {source}",
            "Nothing pending today.",
            "I need to reply",
            "I'm waiting for a reply",
            "Commitment",
            "Deadline",
            "Origin to confirm",
            "Opens the task in Tasks",
            "Opens the agenda",
            "Opens the conversation in Conversations",
            "Origin to confirm: opens the conversation without creating a commitment",
            "Observing",
            "Observation started",
            "Observation paused",
            "Observation resumed",
            "Observation ended",
            "Observing since {time}",
            "Observation paused since {time}",
            "Stop observing",
            "Ends the observation. Nothing else is read from the window.",
            "Window observation",
            "Observe this session",
            "End observation",
            "Not observing.",
            "Observation status unavailable.",
            "Lumen reads only the name of the app and the title of the window in front, and only apps on the PC control list. It reads nothing else, stores nothing and sends nothing. It pauses when the screen locks or a presentation starts.",
            "Silence",
            "Focus time",
            "Focus until {time}",
            "No focus time is on.",
            "End focus",
            "Focus ended",
            "Focus time ended",
            "Focus for 1 h",
            "End focus until {time}",
            "30 min",
            "1 h",
            "2 h",
            "Until I turn it off",
            "Holds every notice, critical ones included, until the time ends. Approval requests keep waiting for you.",
            "Private mode",
            "Private mode is on.",
            "Private mode is off.",
            "Turn on private mode",
            "Turn off private mode",
            "Private mode pauses window observation and memory learning. Notices held while it is on are dropped when you turn it off. Notices keep arriving, and approval requests stay visible on the island.",
            "Global pause",
            "Global pause is on.",
            "Global pause is off.",
            "Turn on global pause",
            "Turn off global pause",
            "While on, notices are discarded and do not come back later.",
            "Pause all notices? Notices that arrive while it is on are discarded.",
            "Confirm pause",
            "Held by silence: {count}",
            "How notices would arrive now",
            "Preview with invented examples. Nothing is sent, saved or changed.",
            "Message waiting for a reply",
            "Task about to expire",
            "Calendar event starting soon",
            "Day summary",
            "Example",
            "Deliver now",
            "Hold until {time}",
            "Hold",
            "Channels: {channels}",
            "Missions",
            "No missions yet. Nothing runs without your approval.",
            "Could not load your missions right now.",
            "State",
            "Expected result",
            "Not defined for this mission.",
            "{done} of {total} steps verified",
            "Mode",
            "Next run",
            "No run scheduled",
            "Still useful? It has no end date and has been active for 30 days or more.",
            "Cancel “{name}”? It cannot be undone.",
            "Cancel mission",
            "Active",
            "Only in the session",
            "Local background",
            "Personal browser",
            "Isolated browser",
            "PC available",
            "Future server",
            "Pauses only this mission. It stops before the next step.",
            "Resumes only with your approval of this version.",
            "Approves the content you are reading now.",
            "Cancels for good. It cannot be resumed or approved again.",
            // AP05c: o editor de propostas de rotina no Hub (pt-BR apenas).
            "Routine proposals",
            "No routine proposals yet. Nothing runs without your approval.",
            "Could not load routine proposals right now.",
            "Proposed routine, version {version}",
            "Nothing runs from this list. Approve only the version you read.",
            "Trigger",
            "Frequency",
            "Simulation, no effects",
            "Tools",
            "Destinations",
            "Without permission, it does not run in",
            "Step {n}: {tool}",
            "Control of step {n}",
            "Step {n}",
            "Change control",
            "Id of the control this step acts on. Only lowercase letters, digits and . _ : -.",
            "Changes the control. It takes away the earlier approval: check it and approve again.",
            "Value to fill before running: {name}",
            "Key: {name}",
            "No value",
            "Approve this version",
            "Approved this version. Nothing was run or activated.",
            "Not approved yet. Nothing runs without your approval.",
            "Fix the error above before approving this version.",
            "Simulate",
            "Hide simulation",
            "Asks for confirmation every time",
            "Steps that ask for confirmation every time",
            "Lumen has no risk class for these steps yet, so each one asks for confirmation every time.",
            "Could not simulate this routine right now.",
            // AP05c.4: versões, comparação e restauração das propostas (pt-BR apenas).
            "Versions",
            "Hide versions",
            "Previous versions",
            "No earlier versions yet.",
            "Version {version}",
            "Version {version}: {summary}",
            "Already approved once.",
            "Compare with current",
            "Differences from the current version",
            "No differences from the current version.",
            "Hide comparison",
            "Restore",
            "Restoring makes a new version, pending your approval. Permissions taken away do not come back.",
            "Confirm restore",
            "Could not list the earlier versions right now.",
            "Could not compare these versions right now.",
            "Could not restore this version right now.",
            "Frequency: from {old} to {new}.",
            "Tools added: {items}.",
            "Tools removed: {items}.",
            "Destinations added: {items}.",
            "Destinations removed: {items}.",
            "Permissions granted: {items}.",
            "Permissions removed: {items}.",
            "Step {n} changed: {text}",
            "Step {n} added: {text}",
            "Step {n} removed: {text}",
            "Expected result now: {new}",
            // AP05a: o painel da memória no Hub (pt-BR apenas).
            "Memory blocked: the Windows key does not open the file. Nothing was deleted.",
            "What Lumen remembers about you",
            "Forgetting removes an item for good: it does not come back after a restart. The original messages are not changed.",
            "Nothing learned yet.",
            "Forget",
            "Forget everything",
            "Forget everything Lumen learned? This cannot be undone.",
            "Confirm: forget everything",
            "Could not read what Lumen learned right now.",
            "Learned on {date}",
            "Told by you",
            "Inferred by Lumen",
            "Temporary",
            "Daily",
            "Permanent",
            "No memory matches the filter.",
            "Confirm",
            "Correct memory",
            "New value for this memory",
            "Correct memory: {label}",
            "Save correction",
            "Enter the new value for this memory.",
            "Memory subject",
            "Subject (e.g., Response tone)",
            "What to remember",
            "What Lumen should remember",
            "Save memory",
            "Fill in both the subject and what to remember.",
            "Start with optional facts:",
            "Filter memories...",
            "Filter memories",
            "Response tone",
            "E.g., direct, short, and in Portuguese",
            "Focus hours",
            "E.g., mornings reserved for focused work",
            "Focus of the week",
            "E.g., deliver the project review",
            // AP05d: contas dos agentes no Hub (pt-BR apenas).
            "Agent accounts",
            "Pick the account each agent uses. A pinned account never changes on its own: without margin, the queue waits.",
            "Choosing an account here runs nothing; it only sets which account the next run can use.",
            "No reserve set yet: nothing is held back for your direct requests.",
            "Account of {agent}",
            "Quota unknown",
            "not in the latest reading",
            "Pinned: {account}. It does not change on its own.",
            "Automatic: Lumen picks, among the accounts with margin, the one that renews first.",
            "Chosen now: {account}",
            "No account chosen now",
            "Why: {reason}",
            "Could not load agent accounts right now. Try again.",
            "Radar interests",
            "Topics the radar follows in the sources you allowed. A topic Lumen suggests only becomes a notice after you accept it.",
            "No interests yet.",
            "Written by you",
            "Suggested by Lumen",
            "Since {when}",
            "Accept",
            "Decline",
            "Suggested, waiting for you",
            "Remove the interest “{name}”? Notices held for it are dropped too.",
            "Could not read the radar interests.",
            "Active topics",
            // AP05d: configuração das contas no Hub (pt-BR apenas).
            "Use in the proactive",
            "Capabilities",
            "What this account can do for the proactive assistant.",
            "Mark at least one capability for this account to be chosen.",
            "Can see private content",
            "Keep this off unless the account may see personal context.",
            "Off by default: nothing is used until you turn this on.",
            "Only accounts you turn on are used by the proactive assistant. Private content only goes to an account with that permission.",
            "Cost unknown",
            "Cost: {cost}",
            "Kept, not used: the account is not in the latest reading.",
            // AP02: criar interesse e recusar (pt-BR apenas).
            "New interest",
            "Topic the radar follows",
            "Write the topic the radar should follow.",
            "The topic is longer than {max} characters.",
            "This topic is already on the radar.",
            "The radar already has the maximum of interests. Remove one to add another.",
            "This interest no longer exists.",
            "Only a suggested interest can be accepted.",
            "Only a suggested interest can be declined.",
            "Only an active interest can be paused.",
            "This interest is not paused.",
            "Quiet schedule",
            "Quiet schedule from {start} until {end}.",
            "No quiet schedule is set.",
            "Turn on quiet schedule",
            "Turn off quiet schedule",
            "Save quiet schedule",
            "Start of quiet schedule",
            "End of quiet schedule",
            "Within these times every notice is held, critical ones included. When the time ends, only what is still valid comes out. It can cross midnight, like 22:00 to 07:00.",
            "Choose both times of the quiet schedule.",
            "Notice that expires during silence",
            "What was stopped: {text}",
            "What changed: {text}",
            "Windows return: {text}",
            "That key can't be a shortcut. Pick common keys, up to 4 together.",
            "That key is already the dictation shortcut. Pick another one.",
            "That key cancels dictation. Pick another one.",
            "Web browsing shortcut",
            "Turn off shortcut",
            "Shortcut mode",
            "While Web browsing is off, this shortcut does nothing.",
            "Web browsing is off. Turn it on in Settings so Lumen can browse.",
            "Talk to the PC agent",
            "Talk to web browsing",
            "That key is already used by another Lumen shortcut ({name}). Pick another one.",
            "Speak a little longer before you finish.",
            "Ask Lumen with the agent shortcut",
            "Hold the agent shortcut and speak; on release the request goes to Lumen as a task. Off by default.",
            "Agent shortcut",
            "Press the keys you want, together, and let go. A shortcut that clashes with dictation, the cancel key or another Lumen shortcut is refused and nothing is saved.",
            "Change shortcut",
            "Agent mode",
            "Hold to talk sends the request when you let go. Tap to start and tap to stop: Esc cancels.",
            "Hold to talk",
            "Tap to start and tap to stop",
            "Which sites",
            "All sites",
            "Only the sites on the list below, or any public site (http or https). Sending a form and downloading a file still ask for your click, passwords and card details stay refused, and local addresses stay blocked either way.",
            "Let Lumen use all sites? With \"All sites\" Lumen can read pages, click and fill in fields on any public site (http or https), in your own browser, with the logins you have there. The list stops limiting it. Sending a form and downloading a file still ask for your click, and passwords and card details stay refused. You can go back to \"Only the ones on the list\" at any time.",
            "All sites access is on",
            "With All sites on, the list below no longer limits Lumen. Local addresses stay refused.",
            "Only the island and the Hub can approve.",
            "Unknown channel for permission.",
            "Unknown action for permission.",
            "Could not save the permission.",
            "Unknown quota: not chosen",
            "no margin above the reserve of {reserva}: {livre} left",
            "Account pinned by you ({id}) is not authorized for the proactive. I do not switch accounts.",
            "Account pinned by you: {id}, with {livre} above the reserve of {reserva}. Renews {quando}.",
            "Account pinned by you ({id}), but {motivo}. I do not switch accounts.",
            "No authorized account for {agente}: keeps local functions and shows what waits for AI.",
            "Only {agente} accounts with extra charge not authorized ({ids}): the queue waits.",
            "More balance above the reserve: {id}, with {livre} above the reserve of {reserva}. Renews {quando}.",
            "Account pinned by you: {id}, with {livre} available (direct request may use the reserved {reserva}%). Renews {quando}.",
            "More balance available: {id}, with {livre} available (direct request may use the reserved {reserva}%). Renews {quando}.",
            "no balance left ({livre} free; direct request may use the reserved {reserva}%)",
            "No authorized account has enough margin: {lista}.",
            "Not chosen: {lista}.",
            "Not used: {ids} (extra charge not authorized).",
            "The reserve must be between 0 and 100.",
            "The reserve must be between 0 and {max}.",
            "Could not save the reserve now. Try again.",
            "No account reading now: nothing is chosen.",
            "The pinned account is not in the current reading: I do not switch accounts.",
            "This agent is not on the account list.",
            "This profile does not exist.",
            "Which browser Lumen acts in",
            "Edge, Chrome, and Firefox act in the browser you already have open, with your tabs and logins. Lumen's own window is the fallback.",
            "Lumen's own window",
            "Debugging is on",
            "Debugging is off: turn it on once",
            "{browser} was not found on this PC.",
            "Open the browser's debugging page",
            "On that page, turn on the remote debugging option once and come back here. Lumen never asks for a port or a file path.",
            "Talking to the PC agent",
            "Talking to web browsing",
            "Approve and save",
            "Lumen proposes the routine {name}",
            "Nothing was saved or run. Check every step before approving.",
            // NW-A.8: o Firefox no Hub.
            "Connect to Firefox",
            "Allow the sites",
            "Firefox connected",
            "Lumen's extension is not installed or is off in Firefox",
            "Sites still need permission in Firefox",
            "Firefox is closed",
            "Click Connect to Firefox to start.",
            "Checking Firefox…",
            "Checking…",
            "Firefox closed",
            "Extension missing",
            "Permission needed",
            "Add your first domain below so Lumen only opens pages where you allow it.",
            "Add domain",
            "Lumen acts in the Firefox you already have open, with your tabs and logins, through the Lumen extension. Install the extension in Firefox and keep it on.",
            "Firefox opens the extension's page: click Allow there, then come back and check again.",
            // AP02: monitoramento do radar nos vigias (pt-BR apenas).
            "Radar page change",
            "Warns when an allowed page linked to a radar topic changes meaningfully. Never uses a model and blocks redirects outside allowed domains.",
            "Use the form interest-id|https://allowed-domain.com/page.",
            "Radar noticed a change in {topic}",
            "Radar noticed a change",
            "Type the full URL of an allowed site (https://…).",
            "No allowed source linked",
            "Monitoring paused ({host})",
            "Monitoring stopped after 10 failures ({host})",
            "Watcher off ({host})",
            "Source {host}: {status}",
            "Monitoring {host}",
            "Attach source",
            "Allowed source URL",
            "Save source",
            "Could not link this source to the radar.",
            "Automatic topic suggestions are not enabled yet.",
            "Choose a radar interest",
            "Choose a radar interest.",
            "Radar interest",
            "Add an active topic in Radar interests first to link a source here.",
            "Removed topic",
            "Edit source",
            "Hands-free command mode",
            "Command mode preview",
            "Command mode",
            "Transforming…",
            // Permissões unificadas, sync e Fazer por mim (pt-BR apenas).
            "While \"All sites\" is on, this list does not limit Lumen. It applies again when you go back to \"Only the ones on the list\".",
            "Enter a Windows app name below to allow Lumen to act only in it.",
            "Authorize app",
            "Do for me",
            "Ask Lumen to do a task on your PC or on the web. Each step waits for your click on the card.",
            "What should Lumen do for you?",
            "On the PC",
            "On the web",
            "App (from the list or new; optional with All apps)",
            "Authorize this app",
            "Allowed sites",
            "No site allowed yet.",
            "Site (from the list or new)",
            "Authorize this site",
            "What should Lumen do?",
            "\"{toggle}\" is off. Turn it on in the Hub and come back here.",
            "{target} is not on the list yet.",
            "Add {target} to the list and come back here.",
            "Allowed via All sites",
            "Do it",
            "Lumen is still answering. Wait or use Cancel.",
            "On any PC app: {task}",
            "In the {app} app: {task}",
            "On the site {site}: {task}",
            "Needs your confirmation before running",
            "Mission step confirmations",
            "Reject",
            "Could not send your response right now.",
            "Channel approval permissions",
            "Choose which channels can approve or reject mission prompts. Only the island and the Hub can approve.",
            "Windows notifications",
            "Self chat (WhatsApp)",
            "Choose a profile to preview",
            "Short (5 hours window)",
            "Long (weekly window)",
            "Suggested account: none",
            "Suggested account: {account}",
            "Could not preview the suggested account right now.",
            "Preview profile for {agent}",
            "Preview by workload profile",
            "Manual override (optional)",
            "Clear manual override",
            "Manual override active: {pct}% (replaces automatic reserve adjustments).",
            "Automatic reserve (adjusts for heavy use and upcoming resets).",
            "Heavy use: raises reserve",
            "Upcoming reset: lowers reserve, quota refreshes soon",
            "Heavy use and upcoming reset: upcoming reset takes priority",
            "Manual override replaces automatic factors",
            "Choose a workload profile first to preview request types.",
            "Effective reserve: {pct}%",
            "Effective reserve ({window}): {pct}%",
            "Reserve factors: {factors}",
            "Automatic execution now: {account}",
            "Automatic execution now: deferred",
            "Request type for preview",
            "Preview request type for {agent}",
            "Direct request",
            "Automatic execution",
            "The manual override must be between 0 and {max}.",
            // Confirmações inline de ações destrutivas em Ajustes (pt-BR apenas).
            "Remove the PIN for high-risk actions?",
            "Remove the saved Anthropic API key from the system vault?",
            "Remove the saved {name} API key?",
            "Disconnect {name}?",
            "Clear saved weekly recap history?",
            "Clear the local tool log?",
            "Restore default tool permissions? Permanent allowances will be cleared.",
            "Stop reading {name} and erase its local copy?",
            "Remove the saved WhatsApp gateway credential?",
            "Favorites only",
            "Copy clone command",
            "Clone command copied",
            "Ask an agent",
            "See details",
            "Mission awaiting approval",
            "Lumen needs your decision",
            "Details stay hidden while screen sharing. Open Routines in the Hub to review once sharing ends.",
            "Hidden while screen sharing",
            "Details and Approve are hidden while screen sharing or screen lock is active. This card refreshes automatically when sharing ends.",
            "Waiting for screen sharing to end. You can check again now or reject this step.",
            "Screen sharing or screen lock is still active. Details remain hidden.",
            "Confirmation details are now available.",
            "Could not check pending confirmations right now.",
        ];
        for (key, entry) in strings {
            if PT_BR_ONLY.contains(&key.as_str()) {
                assert!(entry.get("pt-BR").is_some(), "{key:?} has no pt-BR");
                continue;
            }
            for lang in LANGUAGES.iter().filter(|l| **l != "en") {
                assert!(entry.get(*lang).is_some(), "{key:?} has no {lang}");
            }
        }
    }

    #[test]
    fn german_resolves_translates_and_selects_singular_only_for_one() {
        for tag in ["de", "de-DE", "de-AT", "de-CH", "de_DE.UTF-8"] {
            assert_eq!(resolve_for("", &[tag.to_string()], false), "de");
        }
        assert_eq!(resolve_for("de", &["fr-FR".to_string()], false), "de");
        assert_eq!(resolve_for("fr", &["de-DE".to_string()], false), "fr");
        set_for_test("de");
        assert_eq!(t("Allow"), "Zulassen");
        assert_eq!(t("Deny"), "Ablehnen");
        assert_eq!(t("Open the chat"), "Chat öffnen");
        assert_eq!(
            tf("Uploading {name}", &[("name", "Grüße.pdf")]),
            "Grüße.pdf wird hochgeladen"
        );
        assert_eq!(
            t("A string nobody translated"),
            "A string nobody translated"
        );
        set_for_test("en");
    }

    #[test]
    fn turkish_resolves_translates_and_preserves_counted_nouns() {
        let system = |tag: &str| vec![tag.to_string()];
        assert_eq!(resolve_for("tr", &system("en-US"), false), "tr");
        for tag in ["tr", "tr-TR", "tr_TR.UTF-8"] {
            assert_eq!(resolve_for("", &system(tag), false), "tr");
        }
        set_for_test("tr");
        assert_eq!(t("Allow"), "İzin ver");
        assert_eq!(t("Deny"), "Reddet");
        assert_eq!(t("Open the chat"), "Sohbeti aç");
        assert_eq!(
            tf("Uploading {name}", &[("name", "öğrenci.pdf")]),
            "öğrenci.pdf yükleniyor"
        );
        assert_eq!(
            t("A string nobody translated"),
            "A string nobody translated"
        );
        set_for_test("en");
    }
}
