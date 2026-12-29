// Interface language (src/i18n): lookup, fallback, interpolation and plurals,
// the generated table against the Mac's catalog, every key the code uses being
// translated, and no known user-facing English left outside t() in the views.

import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { installFakeDom } from "./fakedom.mjs";

installFakeDom();

const {
  LANGUAGES,
  LANGUAGE_CODES,
  N_,
  brandText,
  dayMonth,
  isComplete,
  isRtl,
  labels,
  language,
  lookup,
  monthShort,
  onLanguageChange,
  resolveLanguage,
  setLanguage,
  t,
  tl,
  tn,
  weekdayShort,
} = await import("../src/i18n/i18n.ts");
const { h, relabel, liveTextCount } = await import("../src/views/dom.ts");

const here = dirname(fileURLToPath(import.meta.url));
const WINDOWS = join(here, "..");
const MAC = JSON.parse(
  readFileSync(join(WINDOWS, "src/i18n/strings.json"), "utf8"),
);
const EXTRA = JSON.parse(
  readFileSync(join(WINDOWS, "src/i18n/extra.json"), "utf8"),
);
const OTHERS = LANGUAGE_CODES.filter((l) => l !== "en");

/**
 * Fase L (AGENTS.md, D-053.7): the Lumen ships in pt-BR only, so new phrases carry just their
 * pt-BR text. This is a closed list; a phrase joins it only with that decision, never by default.
 */
const LUMEN_PT_BR_ONLY = new Set([
  // Confirmação proativa de memórias inferidas (pt-BR apenas, Fase L).
  "Waiting for your confirmation",
  "Lumen noticed these recurring patterns. Confirm to use them, edit the wording, or forget.",
  "Pending confirmation",
  "Saved memories",
  "Memory confirmed.",
  "Memory updated.",
  "Memory forgotten.",
  // Confirmações inline de ações destrutivas em Ajustes (pt-BR apenas, Fase L).
  "Remove the PIN for high-risk actions?",
  "Remove the saved Anthropic API key from the system vault?",
  "Remove the saved {name} API key?",
  "Disconnect {name}?",
  "Clear saved weekly recap history?",
  "Clear the local tool log?",
  "Restore default tool permissions? Permanent allowances will be cleared.",
  "Stop reading {name} and erase its local copy?",
  "Remove the saved WhatsApp gateway credential?",
  // Tela de erro da Ilha (pt-BR apenas, Fase L).
  "Stopped on an error.",
  // Modo Comando na pílula (pt-BR apenas, Fase L).
  "Hands-free command mode",
  "Command mode preview",
  "Command mode",
  "Transforming…",
  // Ajudantes e busca de Personagens (pt-BR apenas, Fase L).
  "Pick a valid local Git repository folder.",
  "Choose or enter any local Git repository folder. Lumen works in a separate worktree.",
  "Appearance",
  "Animation",
  // NW-A.8: o Firefox no Hub (pt-BR apenas, Fase L).
  "Connect to Firefox",
  "Install the extension in Firefox",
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
  "Which browser Lumen acts in",
  "Edge, Chrome, and Firefox act in the browser you already have open, with your tabs and logins. Lumen's own window is the fallback.",
  "Lumen's own window",
  "Debugging is on",
  "Debugging is off: turn it on once",
  "{browser} was not found on this PC.",
  "Open the browser's debugging page",
  "On that page, turn on the remote debugging option once and come back here. Lumen never asks for a port or a file path.",
  "Which sites",
  "All sites",
  "Only the sites on the list below, or any public site (http or https). Sending a form and downloading a file still ask for your click, passwords and card details stay refused, and local addresses stay blocked either way.",
  'Let Lumen use all sites? With "All sites" Lumen can read pages, click and fill in fields on any public site (http or https), in your own browser, with the logins you have there. The list stops limiting it. Sending a form and downloading a file still ask for your click, and passwords and card details stay refused. You can go back to "Only the ones on the list" at any time.',
  "All sites access is on",
  "With All sites on, the list below no longer limits Lumen. Local addresses stay refused.",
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
  "Held notices",
  "Notify now",
  "Proactive notices paused",
  "I stopped notifying because nothing was opened for 5 days. Turn back on?",
  "Turn back on",
  "Completed at {time}",
  "This week",
  "Older",
  "Waiting for you",
  "Recents",
  "Draft ready",
  "Drafts ready",
  "Unread mail",
  "Unread: {n}",
  "Messages",
  "Nothing for today",
  "Could not load tasks",
  "No events today",
  "Agenda not connected",
  "Nothing else today",
  "Overdue: {n}",
  "Today: {n}",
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
  "Connect GitHub to see your PRs and CI",
  "Connect GitHub",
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
  "GitHub requires SSO authorization for an organization.",
  "GitHub returned an error while loading your data.",
  "GitHub returned an invalid response.",
  "Changes requested",
  "Review pending",
  "CI: {state}",
  "Open Actions",
  'Turn on "Can control this PC"? Lumen will be able to read, click and type in the apps on the list below, always after your click on the card. You can turn it off here at any time.',
  'Lumen only works in the apps on this list, which starts empty, unless you chose "All apps" above. Use the name the app has in Windows, for example Notepad.',
  'How much you approve before Lumen acts. "Never" runs straight away and the Esc key stops it between steps.',
  "Lumen will be able to read, click and type in any app on this PC. Passwords, credential dialogs, Windows elevation prompts, administrator windows and the secrets vault stay blocked.",
  "All apps access is on",
  "With All apps on, the list below no longer limits Lumen. The blocks stay in place.",
  'While "All apps" is on, this list does not limit Lumen. It applies again when you go back to "Only the ones on the list".',
  'With "Never" Lumen clicks and types without asking you first; only Esc (or Stop) interrupts it between steps.',
  'Turn on "Can browse the web"? Lumen will be able to read pages, click and fill in fields on the domains in the list below, in your own browser, with the logins you have there. Sending a form and downloading a file always ask for your click. You can turn it off here at any time.',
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
  "My day",
  "My Day",
  "Open My Day",
  "Open My Day · Ctrl+Alt+B",
  "Open My Day — 1 overdue task",
  "Open My Day — {count} overdue tasks",
  "Nothing needs you right now.",
  "Helper",
  "Helpers",
  "See {n} more",
  "Show less",
  "Filter by category",
  "Board",
  "Show finished",
  "Full board",
  "Task",
  "Promise",
  "Windows blocked automatic paste in this elevated window: your words are copied, press Ctrl+V.",
  "Clipboard unavailable",
  "Voice and dictation",
  "Automation",
  "Agents and connections",
  "Island",
  "Dictation settings",
  "Clipboard history",
  "Copy text from the screen",
  "Session in progress",
  "Delegated session",
  "Session completed",
  "Ended with an error",
  "Interrupted",
  "Unknown state",
  "Unknown time",
  "Project not identified",
  "All agents",
  "All states",
  "Filter by agent",
  "Filter by state",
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
  "Approve and save",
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
  "Lumen proposes the routine {name}",
  "Medium risk",
  "New routine",
  "No routines yet. Nothing runs by itself.",
  "Nothing was saved or run. Check every step before approving.",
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
  "Local copy",
  "Without a folder this repository does not run.",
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
  'Turn on "Can control this PC"? Lumen will be able to read, click and type in the apps on the list below, always after your click on the card. You can turn it off here at any time.',
  "Yes, turn on",
  "Can control this PC",
  "Master switch. While it is off, Lumen reads, clicks and types nothing, even in authorized apps.",
  "Authorized apps",
  "Access",
  "Which apps",
  "Only the apps on the list below, or any app on this PC. Passwords, credential dialogs, Windows elevation prompts, administrator windows and the secrets vault stay blocked either way.",
  "Only the ones on the list",
  "All apps",
  "Approval",
  'How much you approve before Lumen acts. "Never" runs straight away and the Esc key stops it between steps.',
  "Each step",
  "Approve the plan once",
  "Never (runs directly; Esc stops)",
  'With "Never" Lumen clicks and types without asking you first; only Esc (or Stop) interrupts it between steps.',
  "Yes, allow",
  'Lumen only works in the apps on this list, which starts empty, unless you chose "All apps" above. Use the name the app has in Windows, for example Notepad.',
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
  'Turn on "Can browse the web"? Lumen will be able to read pages, click and fill in fields on the domains in the list below, in your own browser, with the logins you have there. Sending a form and downloading a file always ask for your click. You can turn it off here at any time.',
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
  "Follow up",
  "Create routine",
  "{name} has not replied yet",
  "Prepare a follow-up draft on the board. Nothing is sent without your click.",
  "A follow-up draft is ready on the board. Nothing is sent without your click.",
  "Follow-up limit (days)",
  "Conversations where you sent the last message become a follow-up notice after this many days. The default is {days}.",
  "1 day",
  "{count} days",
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
  "Repository (owner/name)",
  "Send the summary every day at",
  "Send the summary now",
  "Sender address (part of it)",
  "Summary and watchers",
  "Summary hour",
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
  "Session completed",
  "Attachments",
  "T3 accounts",
  "T3 Code runs each Antigravity account from its own folder, so the hooks above don't reach it. Install them per account: sessions show up as Antigravity · account name, and approvals stay in T3.",
  "Install the account's hooks",
  "Coucou could not find this T3 account.",
  "Today's agenda",
  "Connect your calendar to see today's events.",
  "Connect agenda",
  "Nothing on the agenda today.",
  "Open on the board",
  "See all",
  "Mark done",
  "Postpone 1 h",
  "Tomorrow",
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
  "Copies the last dictation to the clipboard so you can click where you want it and press Ctrl+V.",
  "Command palette",
  "Search commands, tasks, notes and snippets",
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
  "Filter results by category",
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
  "Confirm deletion",
  "Delete routine “{name}”? This cannot be undone.",
  "Remove watcher “{name}”? Its run history will also be erased.",
  "Delete learned rule “{name}”?",
  "Delete persona “{name}”? This cannot be undone.",
  "Delete note “{name}” and its comments?",
  "Open Chat",
  "{badge} unread in the Island (inbox: {inbox})",
  "Clear unread notification from the Island",
  "Connect your account in Hub → Mail → Connected accounts.",
  "Connect MailCraft in Hub → Mail.",
  'Moved "{title}" to {column}',
  'Restored "{title}" to {column}',
  // Painel grande (Conversas e Meu dia), só em português: decisão do dono de 2026-12-15.
  "Mark all as read in Lumen",
  "Confirm: mark all as read",
  "Messages marked as read in Lumen.",
  "Could not mark as read. Try again.",
  // Indicador da observação na ilha (AP03), só em português: 2026-12-15.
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
  "Pause all notices, routines and active desktop actions? Notices that arrive while it is on are discarded.",
  "Confirm pause",
  "Held by silence: {count}",
  // AP05.1: a prévia das decisões na página Avisos (pt-BR apenas).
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
  // AP04.6: a ficha de missões no Hub (pt-BR apenas).
  "Missions",
  "No missions yet. Nothing runs without your approval.",
  "Could not load your missions right now.",
  "State",
  "Expected result",
  "Not defined for this mission.",
  "Steps",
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
  "Could not simulate this routine right now.",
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
  "Ask Lumen with the agent shortcut",
  "Hold the agent shortcut and speak; on release the request goes to Lumen as a task. Off by default.",
  "Agent shortcut",
  "Press the keys you want, together, and let go. A shortcut that clashes with dictation, the cancel key or another Lumen shortcut is refused and nothing is saved.",
  "Change shortcut",
  "Agent mode",
  "Hold to talk sends the request when you let go. Tap to start and tap to stop: Esc cancels.",
  "Hold to talk",
  "Tap to start and tap to stop",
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
  "Talking to the PC agent",
  "Talking to web browsing",
  "That key is already used by another Lumen shortcut ({name}). Pick another one.",
  "Speak a little longer before you finish.",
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
  "Choose a radar interest",
  "Choose a radar interest.",
  "Radar interest",
  "Add an active topic in Radar interests first to link a source here.",
  "Removed topic",
  "Edit source",
  'While "All sites" is on, this list does not limit Lumen. It applies again when you go back to "Only the ones on the list".',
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
  '"{toggle}" is off. Turn it on in the Hub and come back here.',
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
]);

/** Runs `fn` in `lang`, then puts English back for the other tests. */
function inLanguage(lang, fn) {
  setLanguage(lang);
  try {
    fn();
  } finally {
    setLanguage("en");
  }
}

// ── Lookup ────────────────────────────────────────────────────────────────────

test("English is the key itself, other languages come from either table", () => {
  assert.equal(language(), "en");
  assert.equal(t("Allow"), "Allow");
  inLanguage("fr", () => {
    assert.equal(t("Allow"), "Autoriser"); // the Mac's catalog
    assert.equal(t("Open the chat"), "Ouvrir le chat"); // extra.json
  });
  inLanguage("zh-Hans", () => assert.equal(t("Cancel"), "取消"));
});

test("a string nobody translated falls back to its English text", () => {
  inLanguage("ru", () => {
    assert.equal(t("Some brand new sentence."), "Some brand new sentence.");
    assert.equal(t("Hello {name}", { name: "Mochi" }), "Hello Mochi");
  });
});

test("placeholders are filled in every language, unknown ones are left as they are", () => {
  assert.equal(t("Uploading {name}", { name: "a.pdf" }), "Uploading a.pdf");
  assert.equal(t("Uploading {name}"), "Uploading {name}");
  inLanguage("hi", () =>
    assert.equal(
      t("Uploading {name}", { name: "a.pdf" }),
      "a.pdf अपलोड हो रहा है",
    ),
  );
  inLanguage("es", () =>
    assert.equal(t("in {h} h {m}", { h: 1, m: 20 }), "en 1 h 20"),
  );
  assert.equal(
    t("{used}/{max} slots in use — the main tool doesn't take one.", {
      used: 2,
      max: 4,
    }),
    "2/4 slots in use — the main tool doesn't take one.",
  );
});

test("plurals follow each language's rules", () => {
  const files = (n) => tn("{count} repo", "{count} repos", n);
  assert.equal(files(1), "1 repo");
  assert.equal(files(3), "3 repos");
  inLanguage("fr", () => {
    assert.equal(files(1), "1 dépôt");
    assert.equal(files(0), "0 dépôt"); // French: 0 and 1 are singular
    assert.equal(files(5), "5 dépôts");
  });
  inLanguage("ru", () => {
    assert.equal(files(1), "1 репозиторий");
    assert.equal(files(3), "3 репозитория");
    assert.equal(files(5), "5 репозиториев");
    assert.equal(files(21), "21 репозиторий");
  });
  inLanguage("zh-Hans", () => assert.equal(files(7), "7 个仓库"));
  // The Mac's plural entry: Spanish one/other.
  inLanguage("es", () => {
    assert.equal(
      tn("✓ Connected · {count} model", "✓ Connected · {count} models", 1),
      "✓ Conectado · 1 modelo",
    );
    assert.equal(
      tn("✓ Connected · {count} model", "✓ Connected · {count} models", 2),
      "✓ Conectado · 2 modelos",
    );
  });
  assert.equal(
    tn("{count} result found", "{count} results found", 1),
    "1 result found",
  );
  assert.equal(
    tn("{count} result found", "{count} results found", 4),
    "4 results found",
  );
  inLanguage("pt-BR", () => {
    assert.equal(
      tn("{count} result found", "{count} results found", 1),
      "1 resultado encontrado",
    );
    assert.equal(
      tn("{count} result found", "{count} results found", 4),
      "4 resultados encontrados",
    );
  });
});

test("labels() tables and dates read in the current language", () => {
  const table = labels({ bow: N_("Bow"), hat: N_("Party hat") });
  assert.equal(table.bow, "Bow");
  inLanguage("fr", () => {
    assert.equal(table.bow, "Nœud");
    assert.deepEqual(Object.keys(table), ["bow", "hat"]);
    assert.match(monthShort(9), /^oct/);
  });
  assert.equal(monthShort(9), "Oct");
  assert.equal(weekdayShort(1), "Mon");
  assert.equal(dayMonth(8, 28), "Sep 28");
  inLanguage("es", () => assert.match(dayMonth(8, 28), /^28 sept?/));
});

// ── Choosing the language ─────────────────────────────────────────────────────

test("System follows the system's language when Coucou has it, else English", () => {
  assert.equal(resolveLanguage("", ["fr-FR", "en-US"]), "fr");
  assert.equal(resolveLanguage("", ["it-IT", "es-MX"]), "es");
  assert.equal(resolveLanguage("", ["pt-PT"]), "pt-BR");
  assert.equal(resolveLanguage("", ["pt"]), "pt-BR");
  assert.equal(resolveLanguage("", ["zh-CN"]), "zh-Hans");
  assert.equal(resolveLanguage("", ["zh-TW"]), "en"); // Traditional is not one of ours
  assert.equal(resolveLanguage("", ["ar-EG"]), "ar");
  assert.equal(resolveLanguage("", ["it-IT"]), "en");
  assert.equal(resolveLanguage("", []), "en");
  // A picked language wins; one this build doesn't know means System.
  assert.equal(resolveLanguage("ru", ["fr-FR"]), "ru");
  assert.equal(resolveLanguage("xx", ["bn-IN"]), "bn");
});

test("the picker offers the Mac's languages, Arabic reads right to left", () => {
  assert.deepEqual(
    LANGUAGES.map((l) => l.code),
    [
      "en",
      "zh-Hans",
      "hi",
      "es",
      "ar",
      "fr",
      "bn",
      "pt-BR",
      "ru",
      "id",
      "de",
      "tr",
      "ko",
      "ja",
    ],
  );
  assert.equal(isRtl("ar"), true);
  assert.equal(
    OTHERS.some((l) => l !== "ar" && isRtl(l)),
    false,
  );
});

test("German translates both tables, fills placeholders and falls back to English", () => {
  inLanguage("de", () => {
    assert.equal(t("Allow"), "Zulassen");
    assert.equal(t("Deny"), "Ablehnen");
    assert.equal(t("Open the chat"), "Chat öffnen");
    assert.equal(
      t("Uploading {name}", { name: "Grüße.pdf" }),
      "Grüße.pdf wird hochgeladen",
    );
    assert.equal(t("API error {code}", { code: 401 }), "API-Fehler 401");
    assert.equal(t("A string nobody translated"), "A string nobody translated");
    assert.match(monthShort(9), /^Okt/);
    assert.match(weekdayShort(1), /^Mo/);
    assert.match(dayMonth(8, 28), /^28\./);
  });
});

test("German selects singular only for one in both plural catalogs", () => {
  inLanguage("de", () => {
    for (const count of [0, 1, 2, 21]) {
      assert.equal(
        tn("{count} repo", "{count} repos", count),
        `${count} ${count === 1 ? "Repository" : "Repositorys"}`,
      );
      assert.equal(
        tn("{count} contribution", "{count} contributions", count),
        `${count} ${count === 1 ? "Beitrag" : "Beiträge"}`,
      );
      assert.equal(
        tn(
          "✓ Connected · {count} model",
          "✓ Connected · {count} models",
          count,
        ),
        `✓ Verbunden · ${count} ${count === 1 ? "Modell" : "Modelle"}`,
      );
    }
  });
});

test("German regional locales select Deutsch and apply left-to-right document metadata", () => {
  for (const tag of ["de", "de-DE", "de-AT", "de-CH", "de_DE.UTF-8"]) {
    assert.equal(resolveLanguage("", [tag]), "de");
  }
  assert.equal(resolveLanguage("de", ["fr-FR"]), "de");
  assert.equal(resolveLanguage("fr", ["de-DE"]), "fr");
  assert.equal(resolveLanguage("", ["it-IT", "de-DE", "es-MX"]), "de");
  assert.equal(LANGUAGES.find((l) => l.code === "de")?.name, "Deutsch");
  const previousRoot = document.documentElement;
  document.documentElement = { lang: "en", dataset: {} };
  try {
    inLanguage("de", () => {
      assert.equal(isRtl(), false);
      assert.equal(document.documentElement.lang, "de");
      assert.equal(document.documentElement.dataset.dir, "ltr");
    });
  } finally {
    if (previousRoot === undefined) delete document.documentElement;
    else document.documentElement = previousRoot;
  }
});

test("Turkish translates both tables, interpolates and falls back to English", () => {
  inLanguage("tr", () => {
    assert.equal(t("Allow"), "İzin ver");
    assert.equal(t("Deny"), "Reddet");
    assert.equal(t("Open the chat"), "Sohbeti aç");
    assert.equal(
      t("Uploading {name}", { name: "öğrenci.pdf" }),
      "öğrenci.pdf yükleniyor",
    );
    assert.equal(t("Some brand new sentence."), "Some brand new sentence.");
    assert.equal(t("Hello {name}", { name: "Mochi" }), "Hello Mochi");
    assert.equal(dayMonth(9, 9), "9 Eki");
    assert.equal(isRtl(), false);
  });
});

test("Turkish keeps nouns singular after counts in both tables", () => {
  inLanguage("tr", () => {
    for (const count of [0, 1, 2, 21]) {
      assert.equal(tn("{count} repo", "{count} repos", count), `${count} depo`);
      assert.equal(
        tn(
          "✓ Connected · {count} model",
          "✓ Connected · {count} models",
          count,
        ),
        `✓ Bağlı · ${count} model`,
      );
    }
  });
});

test("Turkish can be selected or resolved from regional system languages", () => {
  assert.equal(LANGUAGES.find((l) => l.code === "tr").name, "Türkçe");
  assert.equal(resolveLanguage("tr", ["en-US"]), "tr");
  for (const tag of ["tr", "tr-TR", "tr_TR"]) {
    assert.equal(resolveLanguage("", [tag, "en-US"]), "tr");
  }
});

test("Korean translates both tables, interpolates and falls back to English", () => {
  inLanguage("ko", () => {
    assert.equal(t("Allow"), "허용");
    assert.equal(t("Deny"), "거부");
    assert.equal(t("Open the chat"), "채팅 열기");
    assert.equal(
      t("Uploading {name}", { name: "보고서.pdf" }),
      "보고서.pdf 업로드 중",
    );
    assert.equal(t("API error {code}", { code: 401 }), "API 오류 401");
    assert.equal(t("Some brand new sentence."), "Some brand new sentence.");
    assert.equal(isRtl(), false);
  });
});

test("Korean has one form after any count in both tables", () => {
  inLanguage("ko", () => {
    for (const count of [0, 1, 2, 21]) {
      assert.equal(
        tn("{count} repo", "{count} repos", count),
        `저장소 ${count}개`,
      );
      assert.equal(
        tn(
          "✓ Connected · {count} model",
          "✓ Connected · {count} models",
          count,
        ),
        `✓ 연결됨 · 모델 ${count}개`,
      );
    }
  });
});

test("Korean can be selected or resolved from regional system languages", () => {
  assert.equal(LANGUAGES.find((l) => l.code === "ko").name, "한국어");
  assert.equal(resolveLanguage("ko", ["en-US"]), "ko");
  for (const tag of ["ko", "ko-KR", "ko_KR.UTF-8"]) {
    assert.equal(resolveLanguage("", [tag, "en-US"]), "ko");
  }
});

test("Japanese translates both tables, interpolates and falls back to English", () => {
  inLanguage("ja", () => {
    assert.equal(t("Allow"), "許可");
    assert.equal(t("Deny"), "拒否");
    assert.equal(t("Open the chat"), "チャットを開く");
    assert.equal(t("API error {code}", { code: 401 }), "API エラー 401");
    assert.equal(t("Some brand new sentence."), "Some brand new sentence.");
    assert.equal(isRtl(), false);
  });
});

test("Japanese has one form after any count in both tables", () => {
  inLanguage("ja", () => {
    for (const count of [0, 1, 2, 21]) {
      assert.equal(
        tn("{count} repo", "{count} repos", count),
        `リポジトリ ${count} 個`,
      );
      assert.equal(
        tn(
          "✓ Connected · {count} model",
          "✓ Connected · {count} models",
          count,
        ),
        `✓ 接続済み · モデル ${count} 個`,
      );
    }
  });
});

test("Japanese can be selected or resolved from regional system languages", () => {
  assert.equal(LANGUAGES.find((l) => l.code === "ja").name, "日本語");
  for (const tag of ["ja", "ja-JP", "ja_JP.UTF-8"]) {
    assert.equal(resolveLanguage("", [tag, "en-US"]), "ja");
  }
});

test("a language change relabels what was built, in place, and says so once", () => {
  let told = 0;
  const off = onLanguageChange(() => told++);
  const button = h("button", { title: tl("Settings") }, tl("Cancel"));
  const label = h("span", { text: tl("Uploading {name}", { name: "x.png" }) });
  const replaced = h("span", { text: tl("Allow") });
  replaced.textContent = "dynamic text"; // some code wrote over it since
  assert.ok(liveTextCount() >= 3);

  setLanguage("fr");
  assert.equal(told, 1);
  assert.equal(button.getAttribute("title"), "Réglages");
  assert.equal(button.textContent, "Annuler");
  assert.equal(label.textContent, "Envoi de x.png en cours");
  assert.equal(replaced.textContent, "dynamic text");
  setLanguage("fr"); // same language: nothing to do
  assert.equal(told, 1);

  setLanguage("en");
  assert.equal(button.textContent, "Cancel");
  relabel();
  assert.equal(button.getAttribute("title"), "Settings");
  off();
});

test("i18n syncs document.documentElement.lang and data-dir on module load", async () => {
  const prevRoot = document.documentElement;
  const prevLumen = globalThis.__LUMEN_WINDOWS__;
  try {
    document.documentElement = { lang: "fr", dataset: { dir: "rtl" } };
    delete globalThis.__LUMEN_WINDOWS__;
    await import("../src/i18n/i18n.ts?doclang-load-en");
    assert.equal(document.documentElement.lang, "en");
    assert.equal(document.documentElement.dataset.dir, "ltr");

    document.documentElement = { lang: "en", dataset: { dir: "rtl" } };
    globalThis.__LUMEN_WINDOWS__ = true;
    await import("../src/i18n/i18n.ts?doclang-load-win32");
    assert.equal(document.documentElement.lang, "pt-BR");
    assert.equal(document.documentElement.dataset.dir, "ltr");
  } finally {
    document.documentElement = prevRoot;
    if (prevLumen === undefined) delete globalThis.__LUMEN_WINDOWS__;
    else globalThis.__LUMEN_WINDOWS__ = prevLumen;
  }
});

test("setLanguage() syncs document.documentElement.lang even when given the current language", () => {
  const prevRoot = document.documentElement;
  let told = 0;
  const off = onLanguageChange(() => told++);
  try {
    document.documentElement = { lang: "fr", dataset: { dir: "rtl" } };
    assert.equal(language(), "en");
    assert.equal(setLanguage("en"), false);
    assert.equal(told, 0);
    assert.equal(document.documentElement.lang, "en");
    assert.equal(document.documentElement.dataset.dir, "ltr");

    assert.equal(setLanguage("ar"), true);
    assert.equal(told, 1);
    assert.equal(document.documentElement.lang, "ar");
    assert.equal(document.documentElement.dataset.dir, "rtl");

    document.documentElement.lang = "en";
    document.documentElement.dataset.dir = "ltr";
    assert.equal(setLanguage("ar"), false);
    assert.equal(told, 1);
    assert.equal(document.documentElement.lang, "ar");
    assert.equal(document.documentElement.dataset.dir, "rtl");
  } finally {
    setLanguage("en");
    document.documentElement = prevRoot;
    off();
  }
});

// ── The tables ────────────────────────────────────────────────────────────────

const placeholders = (s) => [...new Set(s.match(/\{\w+\}/g) ?? [])].sort();

for (const [name, table] of [
  ["strings.json", MAC.strings],
  ["extra.json", EXTRA.strings],
]) {
  test(`${name}: every string in every language, with the key's placeholders`, () => {
    for (const [key, entry] of Object.entries(table)) {
      if (table === EXTRA.strings && LUMEN_PT_BR_ONLY.has(key)) {
        assert.deepEqual(Object.keys(entry), ["pt-BR"], `${key}: only pt-BR`);
        assert.deepEqual(
          placeholders(entry["pt-BR"]),
          placeholders(key),
          `${key}: pt-BR placeholders`,
        );
        continue;
      }
      for (const lang of OTHERS) {
        const value = entry[lang];
        assert.ok(
          value !== undefined,
          `${name}: ${JSON.stringify(key)} has no ${lang}`,
        );
        const forms =
          typeof value === "string" ? [value] : Object.values(value);
        for (const form of forms) {
          const got = placeholders(form);
          // A plural form may write the number out ("one" in Arabic).
          const ok =
            typeof value === "string"
              ? JSON.stringify(got) === JSON.stringify(placeholders(key))
              : got.every((p) => placeholders(key).includes(p));
          assert.ok(
            ok,
            `${name}: ${lang} ${JSON.stringify(form)} for ${JSON.stringify(key)}`,
          );
        }
      }
    }
  });
}

test("extra.json never shadows a string of the Mac's", () => {
  for (const key of Object.keys(EXTRA.strings))
    assert.ok(!(key in MAC.strings), key);
});

test("generated and Rust language registrations agree with the picker", () => {
  assert.deepEqual(MAC.languages, [...LANGUAGE_CODES]);
  const rust = readFileSync(join(WINDOWS, "src-tauri/src/i18n.rs"), "utf8");
  const registered = rust.match(
    /pub const LANGUAGES: \[&str; (\d+)\] = (\[[^;]+\]);/,
  );
  assert.ok(registered);
  assert.equal(Number(registered[1]), LANGUAGE_CODES.length);
  assert.deepEqual(JSON.parse(registered[2].replace(/,\s*\]/g, "]")), [
    ...LANGUAGE_CODES,
  ]);
});

// ── Every key the code uses is translated ─────────────────────────────────────

function files(dir, ext) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...files(path, ext));
    else if (path.endsWith(ext)) out.push(path);
  }
  return out;
}

/** Source without comments (a doc example is not a key) or Rust test modules. */
function code(path) {
  // Windows checkouts have CRLF line endings.
  let text = readFileSync(path, "utf8").replace(/\r\n/g, "\n");
  const tests = text.indexOf("#[cfg(test)]\nmod tests");
  if (tests >= 0) text = text.slice(0, tests);
  return text
    .split("\n")
    .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
    .join("\n");
}

const STR = String.raw`"((?:[^"\\]|\\.)*)"`;
const unquote = (s) => JSON.parse(`"${s}"`);
const SINGLE_STR = String.raw`'((?:[^'\\]|\\.)*)'`;
const unquoteSingle = (s) => s.replace(/\\'/g, "'").replace(/\\\\/g, "\\");

function usedKeys() {
  const keys = new Map();
  const add = (key, path) => keys.set(key, relative(WINDOWS, path));
  for (const path of [
    ...files(join(WINDOWS, "src"), ".ts"),
    ...files(join(WINDOWS, "synthetic"), ".ts"),
  ]) {
    const text = code(path);
    for (const m of text.matchAll(
      new RegExp(String.raw`\b(?:t|tl|N_)\(\s*` + STR, "g"),
    ))
      add(unquote(m[1]), path);
    for (const m of text.matchAll(
      new RegExp(String.raw`\b(?:t|tl|N_)\(\s*` + SINGLE_STR, "g"),
    ))
      add(unquoteSingle(m[1]), path);
    // tn(one, other, n): the English plural is the key.
    for (const m of text.matchAll(
      new RegExp(String.raw`\btn\(\s*` + STR + String.raw`\s*,\s*` + STR, "g"),
    ))
      add(unquote(m[2]), path);
    for (const m of text.matchAll(
      new RegExp(
        String.raw`\btn\(\s*` + SINGLE_STR + String.raw`\s*,\s*` + SINGLE_STR,
        "g",
      ),
    ))
      add(unquoteSingle(m[2]), path);
  }
  const rustSources = [
    ...files(join(WINDOWS, "src-tauri/src"), ".rs"),
    ...files(join(WINDOWS, "probes/permission-toast/src"), ".rs"),
  ];
  for (const path of rustSources) {
    const text = code(path);
    for (const m of text.matchAll(
      new RegExp(String.raw`\b(?:t|tf|n_)\(\s*` + STR, "g"),
    ))
      add(unquote(m[1]), path);
    for (const m of text.matchAll(
      new RegExp(String.raw`\btn\(\s*` + STR + String.raw`\s*,\s*` + STR, "g"),
    ))
      add(unquote(m[2]), path);
  }
  return keys;
}

test("every string the code shows is translated in every language", () => {
  const keys = usedKeys();
  assert.ok(
    keys.size > 300,
    `only ${keys.size} keys found — has the scan broken?`,
  );
  const missing = [...keys]
    .filter(([key]) => !isComplete(key) && !LUMEN_PT_BR_ONLY.has(key))
    .map(([key, path]) => `${path}: ${JSON.stringify(key)}`);
  assert.deepEqual(missing, []);
  // And the hand-written table carries nothing the code no longer uses.
  const unused = Object.keys(EXTRA.strings).filter((key) => !keys.has(key));
  assert.deepEqual(unused, []);
});

test("lookup() answers from the merged tables", () => {
  assert.equal(lookup("Allow", "en"), undefined);
  assert.equal(lookup("Allow", "pt-BR"), "Permitir");
  assert.equal(typeof lookup("{count} repos", "ru"), "object");
});

// ── No English left outside t() ───────────────────────────────────────────────
//
// Pragmatic: a literal in the views, the settings window, the island, the
// upload canvas or the recap that is exactly a translated string, and is not
// the argument of t() / tl() / tn() / N_(), is English that would stay English.

const CHECKED = [
  "src/views",
  "src/settings",
  "src/island",
  "src/upload",
  "src/recap",
  "src/main.ts",
];
/** Literals that are a translated word but are values in the code, not text on screen. */
const NOT_TEXT = new Set([
  "file", // the kind of a chat context: { kind: "file" }
  "finished", // a task state and a pill badge
  "unknown", // a CI state
  "Resend", // the service's name (the Mac's "Resend" is a button: send again)
  "Stop", // Claude Code's hook event (the Mac's "Stop" is a button)
  "running", // the phase of a mail plan (src/views/mailplan.ts)
]);

test("no known user-facing English literal outside t() in the views and settings", () => {
  const translated = new Set(
    [...Object.entries(MAC.strings), ...Object.entries(EXTRA.strings)]
      .filter(([key, entry]) =>
        OTHERS.some((l) => typeof entry[l] !== "string" || entry[l] !== key),
      )
      .map(([key]) => key),
  );
  const offenders = [];
  for (const target of CHECKED) {
    const full = join(WINDOWS, target);
    const list = statSync(full).isDirectory() ? files(full, ".ts") : [full];
    for (const path of list) {
      const text = code(path);
      for (const m of text.matchAll(new RegExp(STR, "g"))) {
        let value;
        try {
          value = unquote(m[1]);
        } catch {
          continue;
        }
        if (!translated.has(value) || NOT_TEXT.has(value)) continue;
        const before = text.slice(Math.max(0, m.index - 400), m.index);
        if (/\b(?:t|tl|N_)\(\s*$/.test(before)) continue;
        if (
          /\btn\(\s*"(?:[^"\\]|\\.)*"\s*,\s*$/.test(before) ||
          /\btn\(\s*$/.test(before)
        )
          continue;
        offenders.push(`${relative(WINDOWS, path)}: ${JSON.stringify(value)}`);
      }
    }
  }
  assert.deepEqual(offenders, []);
});

test("brandText maps residual Notch → Chat paths to Agentes e conexões → Chat", () => {
  assert.equal(
    brandText("Adicione sua chave em Notch → Chat.", true),
    "Adicione sua chave em Agentes e conexões → Chat.",
  );
  assert.equal(
    brandText("Add it in Notch → Chat.", false),
    "Add it in Notch → Chat.",
  );
});

test("user-facing strings block stale Notch paths and internal jargon", () => {
  const stalePathPattern = /\bNotch\s*→\s*Chat\b/i;
  const blockedKeyPatterns = [
    stalePathPattern,
    /\b(?:ler_tela|agir_na_tela|ler_pagina|agir_na_pagina)\b/,
    /--control\s+7991\s+ou\s+MCP/i,
  ];
  const extraOffenders = [];
  for (const [key, entry] of Object.entries(EXTRA.strings)) {
    const texts = [key, entry["pt-BR"]].filter((v) => typeof v === "string");
    for (const value of texts) {
      for (const re of blockedKeyPatterns) {
        if (re.test(value)) {
          extraOffenders.push(`extra.json: ${JSON.stringify(value)}`);
        }
      }
    }
  }
  assert.deepEqual(extraOffenders, []);

  const fileRules = [
    {
      path: "src/hub/pages/voice.ts",
      blocked: [stalePathPattern],
    },
    {
      path: "src/hub/pages/styles.ts",
      blocked: [stalePathPattern, /Ajustes\s*→\s*Chat/],
    },
    {
      path: "src-tauri/src/voice/mod.rs",
      blocked: [stalePathPattern],
    },
    {
      path: "src/views/mail.ts",
      blocked: [/\bnotch\b/i, /--control\s+7991/i, /\bMCP\b/],
    },
    {
      path: "src/hub/pages/vigia.ts",
      blocked: [/\bin memory\b/i, /\bem memória\b/i, /Every \{count\} min/],
    },
    {
      path: "src/hub/pages/kanban.ts",
      blocked: [/\bApproval Gate\b/i, /\bMCP\b/],
    },
  ];
  const sourceOffenders = [];
  for (const { path: rel, blocked } of fileRules) {
    const stripped = code(join(WINDOWS, rel));
    for (const re of blocked) {
      if (re.test(stripped)) {
        sourceOffenders.push(`${rel}: matched ${re}`);
      }
    }
  }
  assert.deepEqual(sourceOffenders, []);
});
