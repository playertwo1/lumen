// Settings search in the Coucou/Lumen Hub window: matches every page and setting
// in the app's language (plus bilingual synonyms), whatever the accents and case.
// Port of SettingsSearch.swift and SettingsSearchMatch.swift, extended with
// Record<PageId, PageSearchMeta> exhaustiveness and live page derivation.

import { LUMEN_WINDOWS, language, N_, t, type Language } from "../i18n/runtime";
import { HOST_OS } from "../core/pills";
import { fuzzyScoreNormalized, fuzzyScoreSingleToken } from "./fuzzy";
import type { PageId } from "./shell";

export interface PageSearchDescriptor {
  id: PageId;
  title: string;
  subtitle?: string;
  groupTitle: string;
}

export interface SectionSearchMeta {
  /** The box's anchor, unique (e.g. "flow.keys"). */
  id: string;
  /** The box's title (catalog key wrapped in N_(), or an untranslated brand name). */
  title: string;
  /** The labels inside the box (catalog keys wrapped in N_(), or untranslated brand names). */
  terms: string[];
  /** Optional non-displayed aliases (e.g. hyphen-less or bilingual forms) for matching. */
  keywords?: string[];
  /** True when the section only exists on Windows. */
  windowsOnly?: boolean;
}

export interface PageSearchMeta {
  /** Bilingual (Portuguese and English) synonyms to locate this page in any locale. */
  synonyms: string[];
  /** Setting cards/sections belonging to this page. */
  sections: SectionSearchMeta[];
}

export interface SettingsSearchEntry {
  /** The box's anchor, unique. */
  id: string;
  page: PageId;
  /** The box's title (catalog key, or a name that is never translated). */
  title: string;
  /** The labels inside the box (catalog keys, or untranslated names). */
  terms: string[];
  /** Optional non-displayed search aliases. */
  keywords?: string[];
  /** True when the section only exists on Windows. */
  windowsOnly?: boolean;
}

export interface SettingsSearchHit {
  kind: "page" | "setting";
  entry: SettingsSearchEntry;
  label?: string;
  groupTitle?: string;
  id: string;
  score?: number;
}

export interface SearchSettingsOptions {
  entries?: readonly SettingsSearchEntry[];
  pages?: readonly PageSearchDescriptor[];
  visiblePages?: ReadonlySet<PageId>;
  platform?: "windows";
}

export type MatchResult = { kind: "box" } | { kind: "label"; label: string };

/**
 * Normalizes a string for searching: case-insensitive, diacritic/accent-insensitive,
 * trimmed of leading/trailing whitespace.
 */
export function normalize(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

/**
 * The words of a query, normalized.
 */
export function words(query: string): string[] {
  return query
    .split(/\s+/)
    .map(normalize)
    .filter((w) => w.length > 0);
}

/**
 * Matches a list of query words against a box's title, page and inner labels.
 * Returns null when the box doesn't have every word.
 */
export function match(
  wordList: string[],
  title: string,
  page: string,
  labels: string[],
): MatchResult | null {
  if (wordList.length === 0) return null;
  const head = normalize(title + " " + page);
  const texts = labels.map(normalize);
  const all = [head, ...texts].join(" ");
  if (fuzzyScoreNormalized(wordList, all) === null) return null;
  if (fuzzyScoreNormalized(wordList, head) !== null) return { kind: "box" };

  // The label with the most of the words (or highest score on tie), the first one when tied.
  let bestIndex = -1;
  let bestCount = 0;
  let bestScore = -1;
  for (let i = 0; i < texts.length; i++) {
    const text = texts[i];
    let count = 0;
    let score = 0;
    for (let j = 0; j < wordList.length; j++) {
      const s = fuzzyScoreSingleToken(wordList[j], text);
      if (s !== null) {
        count++;
        score += s;
      }
    }
    if (
      count > 0 &&
      (count > bestCount || (count === bestCount && score > bestScore))
    ) {
      bestIndex = i;
      bestCount = count;
      bestScore = score;
    }
  }

  if (bestIndex < 0) return { kind: "box" };
  return { kind: "label", label: labels[bestIndex] };
}

/**
 * Exhaustive search metadata for every Hub PageId.
 * TypeScript enforces that every PageId declared in shell.ts has an entry here,
 * and N_() ensures tests/i18n.test.mjs validates every translatable key.
 */
export const PAGE_SEARCH_META: Record<PageId, PageSearchMeta> = {
  // ── Flow ──
  dictation: {
    synonyms: [
      "dictation",
      "ditado",
      "voice",
      "voz",
      "speech",
      "fala",
      "historico",
      "history",
      "transcricao",
      "microfone",
      "mic",
    ],
    sections: [
      {
        id: "flow.history",
        title: N_("History"),
        terms: [N_("Dictation"), N_("Turn on dictation")],
      },
    ],
  },
  notes: {
    synonyms: [
      "notes",
      "notetaker",
      "anotador",
      "notas",
      "reunioes",
      "meetings",
      "chamadas",
      "calls",
      "transcricao",
      "ata",
    ],
    sections: [
      {
        id: "flow.notes",
        title: N_("Notetaker"),
        terms: [N_("Live"), N_("Key points")],
      },
    ],
  },
  tasks: {
    synonyms: [
      "tasks",
      "tarefas",
      "todo",
      "to-do",
      "afazeres",
      "prazos",
      "lembretes",
      "checklist",
      "pendencias",
    ],
    sections: [],
  },
  insights: {
    synonyms: [
      "insights",
      "statistics",
      "estatisticas",
      "metricas",
      "metrics",
      "palavras",
      "words",
      "velocidade",
      "wpm",
    ],
    sections: [{ id: "flow.insights", title: N_("Statistics"), terms: [] }],
  },
  dictionary: {
    synonyms: [
      "dictionary",
      "dicionario",
      "palavras",
      "words",
      "substituicoes",
      "replacements",
      "vocabulario",
      "correcoes",
    ],
    sections: [
      {
        id: "flow.dictionary",
        title: N_("Dictionary"),
        terms: [N_("Replacements")],
      },
    ],
  },
  snippets: {
    synonyms: [
      "snippets",
      "trechos",
      "atalhos de texto",
      "text expansion",
      "modelos",
      "templates",
      "frases",
    ],
    sections: [{ id: "flow.snippets", title: N_("Snippets"), terms: [] }],
  },
  quicklinks: {
    synonyms: [
      "quicklinks",
      "quicklink",
      "links rapidos",
      "atalhos",
      "url",
      "pasta",
      "folder",
      "deeplink",
      "busca",
      "query",
    ],
    sections: [
      {
        id: "quicklinks.editor",
        title: "Quicklinks",
        terms: ["URL", "Pasta", "Deeplink", "{query}"],
      },
    ],
  },
  styles: {
    synonyms: [
      "styles",
      "estilos",
      "limpeza",
      "cleanup",
      "tom",
      "tone",
      "formatacao",
      "polido",
      "natural",
    ],
    sections: [
      {
        id: "flow.styles",
        title: N_("Styles"),
        terms: [N_("Default"), N_("Style per app")],
      },
      {
        id: "flow.modes",
        title: "Modos personalizados",
        terms: ["Modos personalizados", "Prompt", "Tradução", "Atalho"],
      },
    ],
  },
  personagens: {
    synonyms: [
      "personagens",
      "mascotes",
      "familia lumen",
      "v3",
      "araras",
      "aparencia",
      "estilo",
      "galeria",
      "characters",
      "mascots",
    ],
    sections: [
      {
        id: "personagens",
        title: N_("Appearance"),
        terms: [N_("Appearance"), N_("Animation")],
        keywords: ["v3", "classico", "arara", "pixel", "galeria", "movimento"],
      },
    ],
  },
  flowsettings: {
    synonyms: [
      "dictation settings",
      "ajustes do ditado",
      "configuracoes do ditado",
      "teclas",
      "keys",
      "microfone",
      "microphone",
      "whisper",
      "arara",
    ],
    sections: [
      {
        id: "flow.keys",
        title: N_("Keys"),
        terms: [
          N_("Turn on dictation"),
          N_("Hold to dictate"),
          N_("Where the pill is"),
          N_("Hands-free"),
          N_("Hands-free with one press"),
          N_("Paste the last dictation again"),
          N_("Cancel"),
        ],
        keywords: ["handsfree", "atalho", "shortcut", "tecla", "key"],
      },
      {
        id: "flow.commandButtons",
        title: N_("Command buttons"),
        terms: [N_("Reset to defaults")],
      },
      {
        id: "flow.permission",
        title: N_("Microphone"),
        terms: [N_("Microphone"), N_("Mute the computer while you speak")],
        keywords: ["mic", "audio", "permissao", "permission"],
      },
      {
        id: "flow.recognition",
        title: N_("Recognition"),
        terms: [N_("Dictation language"), N_("Whisper, on your computer")],
        keywords: ["whisper", "arara", "modelo", "model"],
      },
      {
        id: "flow.pillAppearance",
        title: N_("Voice and dictation"),
        terms: [],
        keywords: [
          "arara",
          "mascote",
          "mascot",
          "previa",
          "pilula",
          "ao vivo",
          "live text",
        ],
      },
      {
        id: "flow.summary",
        title: N_("Summaries"),
        terms: [N_("Notetaker"), N_("Summaries")],
        keywords: ["resumo", "summary"],
      },
      {
        id: "flow.app",
        title: N_("App"),
        terms: [N_("Open this window when you open Coucou")],
      },
      {
        id: "flow.privacy",
        title: N_("Privacy"),
        terms: [N_("Keep the history"), N_("Erase the history")],
      },
    ],
  },

  // ── Notch / Island ──
  general: {
    synonyms: [
      "general",
      "geral",
      "ilha",
      "island",
      "bussola",
      "mochi",
      "som",
      "sound",
      ...(LUMEN_WINDOWS ? [] : ["idioma", "language"]),
      "atualizacoes",
      "updates",
      "inicializacao",
      "startup",
    ],
    sections: [
      {
        id: "general.sound",
        title: N_("Sound"),
        terms: [
          N_("Enable sounds"),
          N_("Volume"),
          N_("Open sounds folder"),
          N_("Reload sounds"),
        ],
      },
      {
        id: "general.behavior",
        title: N_("Behavior"),
        terms: [
          N_("Open on hover"),
          N_("Close after"),
          N_("Hide after"),
          N_("Open for every pill’s alerts"),
          N_("Clicking an agent opens its window"),
        ],
      },
      {
        id: "general.display",
        title: N_("Display"),
        terms: [
          N_("Island lives on"),
          N_("Main display"),
          N_("Display under the cursor"),
        ],
        keywords: ["monitor", "tela", "screen", "posicao", "position"],
      },
      {
        id: "general.vitals",
        title: N_("Mochi reacts to your PC"),
        terms: [N_("Mochi reacts to your PC")],
        keywords: [
          "cpu",
          "memoria",
          "memory",
          "temperatura",
          "temperature",
          "bateria",
          "battery",
          "vitals",
        ],
        windowsOnly: true,
      },
      {
        id: "general.startup",
        title: N_("Startup"),
        terms: [N_("Launch at startup")],
        keywords: ["windows", "iniciar", "boot", "autostart"],
      },
      {
        id: "general.update",
        title: N_("Updates"),
        terms: [N_("Tell me when a new version is out")],
      },
      {
        id: "general.recap",
        title: N_("Weekly recap"),
        terms: [
          N_("Keep a history of my coding sessions"),
          N_("Clear history"),
        ],
      },
      ...(LUMEN_WINDOWS
        ? []
        : [
            {
              id: "general.language",
              title: N_("Language"),
              terms: [N_("System")],
            },
          ]),
      {
        id: "general.memoria",
        title: N_("Memory and preferences"),
        terms: [N_("Learned rules")],
      },
    ],
  },
  pills: {
    synonyms: [
      "pills",
      "pilulas",
      "abas",
      "abas ativas",
      "active pills",
      "ilha",
      "island",
      "cores",
      "colors",
      "ordem",
    ],
    sections: [
      {
        id: "pills.main",
        title: N_("Main tool"),
        terms: [N_("Active pills"), "Claude Desktop"],
      },
    ],
  },
  agents: {
    synonyms: [
      "agents",
      "agentes",
      "claude",
      "codex",
      "gemini",
      "copilot",
      "antigravity",
      "hooks",
      "terminal",
      "cli",
      "sessoes",
      "sessions",
    ],
    sections: [
      {
        id: "agents.claude",
        title: "Claude Code",
        terms: [N_("Approve commands from the notch")],
      },
      { id: "agents.gemini", title: "Gemini CLI", terms: [] },
      {
        id: "agents.antigravity",
        title: "Antigravity",
        terms: [N_("Approve commands from the notch")],
      },
      { id: "agents.codex", title: "Codex", terms: [] },
      { id: "agents.copilot", title: "GitHub Copilot", terms: [] },
      { id: "agents.muse", title: "Muse", terms: [] },
      { id: "agents.opencode", title: "OpenCode", terms: [] },
      { id: "agents.amp", title: "Amp", terms: [] },
      { id: "agents.hermes", title: "Hermes", terms: [] },
      {
        id: "agents.plan",
        title: N_("Plan usage"),
        terms: [N_("Show Codex plan in the notch")],
      },
      {
        id: "agents.contas",
        title: N_("Agent accounts"),
        terms: [N_("Reserve")],
      },
    ],
  },
  chat: {
    synonyms: [
      "chat",
      "conversa",
      "claude",
      "anthropic",
      "openai",
      "gemini",
      "deepseek",
      "ollama",
      "lm studio",
      "api",
      "modelos",
      "models",
      "ia",
      "ai",
      "provedores",
      "providers",
    ],
    sections: [
      {
        id: "chat.subscriptions",
        title: N_("Your AI subscriptions"),
        terms: [N_("Your AI subscriptions")],
      },
      {
        id: "chat.anthropic",
        title: N_("Anthropic API"),
        terms: [N_("Model"), "Anthropic", "Claude"],
      },
      {
        id: "chat.others",
        title: N_("Chat providers"),
        terms: ["Google AI", "OpenAI", "DeepSeek", "Gemini"],
      },
      {
        id: "chat.local",
        title: N_("Local models"),
        terms: ["Ollama", "LM Studio"],
      },
    ],
  },
  integrations: {
    synonyms: [
      "integrations",
      "integracoes",
      "conexoes",
      "connections",
      "servicos",
      "services",
      "webhooks",
      "apis",
      "whatsapp",
      "github",
      "google",
      "spotify",
      "notion",
      "backup",
    ],
    sections: [
      {
        id: "integrations.all",
        title: N_("Integrations"),
        terms: [
          "Stripe",
          "GitHub",
          "Vercel",
          "Notion",
          "Resend",
          "Cal.com",
          "WhatsApp",
          "Spotify",
          "Crypto",
          "Linear",
          "X",
          "YouTube",
          "Figma",
          "OpenWeather",
          "Railway",
          "Supabase",
          "Hugging Face",
          "Sentry",
          "PostHog",
          "Twilio",
          "Google",
          "Google Drive",
          "Google Calendar",
          "Backup",
        ],
      },
    ],
  },
  phone: {
    synonyms: [
      "phone",
      "celular",
      "android",
      "segunda mente",
      "pareamento",
      "pairing",
      "qr",
      "relay",
      "wifi",
      "wi-fi",
      "aprovacoes",
      "approvals",
    ],
    sections: [
      {
        id: "phone.android",
        title: N_("Android phone"),
        terms: [
          N_("Phone link"),
          N_("Show pairing code"),
          N_("Away from home Wi-Fi"),
        ],
      },
    ],
  },
  voice: {
    synonyms: [
      "voice",
      "voz",
      "ok lumen",
      "ok coucou",
      "wake word",
      "comando de voz",
      "tts",
      "fala",
      "elevenlabs",
    ],
    sections: [
      {
        id: "voice.wake",
        title: N_("Listen for « OK Coucou »"),
        terms: [N_("Enable voice command"), N_("Spoken requests use the chat")],
      },
      {
        id: "voice.tts",
        title: N_("System voice"),
        terms: [N_("Voice type"), N_("Test the voice")],
      },
    ],
  },
  shortcuts: {
    synonyms: [
      "shortcuts",
      "atalhos",
      "teclas",
      "keys",
      "hotkeys",
      "keyboard",
      "teclado",
      "combinacoes",
    ],
    sections: [
      {
        id: "shortcuts.global",
        title: N_("From anywhere"),
        terms: [N_("Shortcuts"), N_("Show island with shortcut")],
        keywords: ["hotkey"],
      },
      {
        id: "shortcuts.island",
        title: N_("In the open island"),
        terms: [N_("Shortcuts")],
      },
    ],
  },
  clima: {
    synonyms: [
      "clima",
      "weather",
      "tempo",
      "previsao",
      "forecast",
      "temperatura",
      "temperature",
      "chuva",
      "sol",
    ],
    sections: [],
  },

  // ── Mail (Windows-only) ──
  mailOverview: {
    synonyms: [
      "mail",
      "email",
      "e-mail",
      "outlook",
      "mailcraft",
      "correio",
      "caixa de entrada",
      "inbox",
      "overview",
      "visao geral",
      "triagem",
      "triage",
    ],
    sections: [
      {
        id: "mail.autosort",
        title: N_("Overview"),
        terms: [
          N_("Sort new messages automatically"),
          N_("Journal"),
          N_("Sent by Coucou"),
          N_("Undo"),
        ],
        keywords: ["mail", "email", "e-mail", "outlook", "autosort"],
      },
    ],
  },
  mailRules: {
    synonyms: [
      "mail",
      "email",
      "e-mail",
      "rules",
      "regras",
      "filtros",
      "filters",
      "outlook",
      "remetente",
      "assunto",
    ],
    sections: [
      {
        id: "mail.rules",
        title: N_("Rules"),
        terms: [N_("Sender"), N_("Subject"), N_("Junk")],
        keywords: ["mail", "email", "e-mail", "regras"],
      },
    ],
  },
  mailBanned: {
    synonyms: [
      "mail",
      "email",
      "e-mail",
      "banned",
      "banned words",
      "palavras proibidas",
      "spam",
      "lixo",
      "junk",
      "bloquear",
    ],
    sections: [
      {
        id: "mail.banned",
        title: N_("Banned words"),
        terms: [],
        keywords: ["mail", "email", "e-mail", "spam", "lixo"],
      },
    ],
  },
  mailVIP: {
    synonyms: [
      "mail",
      "email",
      "e-mail",
      "vip",
      "importantes",
      "important",
      "prioridade",
      "remetentes",
    ],
    sections: [
      {
        id: "mail.vip",
        title: N_("VIP"),
        terms: [],
        keywords: ["mail", "email", "e-mail", "vip"],
      },
    ],
  },

  // ── Assistant (Windows-only) ──
  kanban: {
    synonyms: [
      "kanban",
      "board",
      "quadro",
      "quadro de conversas",
      "conversation board",
      "conversas",
      "conversations",
      "whatsapp",
      "orbit",
      "mensagens",
      "pendencias",
    ],
    sections: [
      {
        id: "kanban.board",
        title: N_("Conversation board"),
        terms: [N_("Needs you"), N_("Up next"), N_("Waiting on others")],
      },
    ],
  },
  agenda: {
    synonyms: [
      "agenda",
      "calendar",
      "calendario",
      "compromissos",
      "eventos",
      "events",
      "reunioes",
      "meetings",
      "google calendar",
      "cal.com",
    ],
    sections: [
      {
        id: "agenda.plan",
        title: N_("Agenda"),
        terms: [N_("Plan the day"), N_("Proposed events")],
      },
    ],
  },
  avisos: {
    synonyms: [
      "avisos",
      "notices",
      "notifications",
      "notificacoes",
      "promessas",
      "promises",
      "horario silencioso",
      "quiet hours",
      "silencio",
      "silence",
      "concentracao",
      "focus",
      "focus time",
      "modo privado",
      "private mode",
      "pausa global",
      "global pause",
      "alertas",
    ],
    sections: [
      {
        id: "avisos.esperando",
        title: N_("Waiting for you"),
        terms: [N_("Waiting for you"), N_("Notices")],
        keywords: [
          "esperando voce",
          "esperando",
          "waiting for you",
          "conversas esperando",
          "rascunhos",
          "drafts",
        ],
      },
      {
        id: "avisos.quiet",
        title: N_("Quiet schedule"),
        terms: [N_("Notices"), N_("Your promises")],
        keywords: [
          "horario de silencio",
          "horario silencioso",
          "quiet schedule",
          "quiet hours",
          "silencio",
        ],
      },
      {
        id: "avisos.silencio",
        title: N_("Silence"),
        terms: [
          N_("Focus time"),
          N_("Private mode"),
          N_("Global pause"),
          N_("Quiet schedule"),
        ],
        keywords: [
          "silencio",
          "silence",
          "concentracao",
          "focus",
          "focus time",
          "modo privado",
          "private mode",
          "pausa global",
          "global pause",
          "horario de silencio",
          "quiet schedule",
        ],
      },
      {
        id: "avisos.permissoes",
        title: N_("Channel approval permissions"),
        terms: [
          N_("Channel approval permissions"),
          N_("Approve"),
          N_("Reject"),
        ],
        keywords: [
          "permissoes",
          "canais",
          "aprovar",
          "recusar",
          "permissions",
          "channels",
          "approval",
        ],
      },
    ],
  },
  vigia: {
    synonyms: [
      "vigia",
      "vigias",
      "watchers",
      "resumo",
      "summary",
      "resumo diario",
      "daily summary",
      "alertas",
      "monitoramento",
    ],
    sections: [
      {
        id: "vigia.summary",
        title: N_("Daily summary"),
        terms: [N_("Watchers"), N_("Notice before an appointment")],
      },
    ],
  },
  rotinas: {
    synonyms: [
      "rotinas",
      "routines",
      "missoes",
      "missao",
      "missions",
      "mission",
      "automacao",
      "automation",
      "agendamento",
      "schedule",
      "fluxos",
      "workflows",
    ],
    sections: [
      {
        id: "rotinas.confirmacoes",
        title: N_("Mission step confirmations"),
        terms: [N_("Mission step confirmations"), N_("Approve"), N_("Reject")],
        keywords: [
          "confirmacoes",
          "confirmacao",
          "passo",
          "missao",
          "aprovar",
          "recusar",
          "confirmations",
          "approval",
        ],
      },
      {
        id: "rotinas.list",
        title: N_("Your routines"),
        terms: [N_("New routine")],
      },
      {
        id: "rotinas.missoes",
        title: N_("Missions"),
        terms: [
          N_("Missions"),
          N_("Expected result"),
          N_("Permissions"),
          N_("Next run"),
        ],
        keywords: ["missoes", "missao", "missions", "mission"],
      },
    ],
  },
  ajudantes: {
    synonyms: [
      "ajudantes",
      "helpers",
      "repository helpers",
      "repositorios",
      "repositories",
      "github",
      "pr",
      "pull request",
      "review",
      "issues",
      "ci",
    ],
    sections: [
      {
        id: "ajudantes.helpers",
        title: N_("Repository helpers"),
        terms: [
          N_("PR reviewer"),
          N_("Issue triage"),
          N_("CI fixer"),
          N_("Autonomous"),
        ],
      },
    ],
  },
  computador: {
    synonyms: [
      "computador",
      "pc",
      "pc control",
      "controle do pc",
      "desktop",
      "agent desktop",
      "acessibilidade",
      "accessibility",
      "automacao",
    ],
    sections: [
      {
        id: "computador.control",
        title: N_("PC control"),
        terms: [
          N_("Can control this PC"),
          N_("Authorized apps"),
          N_("Approval"),
        ],
      },
    ],
  },
  navegacaoWeb: {
    synonyms: [
      "navegacao",
      "navegacao web",
      "web",
      "browsing",
      "web browsing",
      "browser",
      "navegador",
      "chrome",
      "edge",
      "dominios",
      "domains",
      "agent browser",
    ],
    sections: [
      {
        id: "navegacaoWeb.browser",
        title: N_("Web browsing"),
        terms: [N_("Can browse the web"), N_("Allowed domains")],
      },
    ],
  },

  // ── Pilot (flag-gated) ──
  actionCards: {
    synonyms: [
      "action cards",
      "cartoes de acao",
      "piloto",
      "pilot",
      "propostas",
      "acoes",
      "cards",
    ],
    sections: [],
  },

  // ── Onboarding ──
  onboarding: {
    synonyms: [
      "primeiros passos",
      "onboarding",
      "guia",
      "setup",
      "inicio",
      "comecar",
      "configuracao inicial",
    ],
    sections: [],
  },
};

let cachedSettingsEntries: SettingsSearchEntry[] | null = null;

/** Flattens PAGE_SEARCH_META into SettingsSearchEntry[]. */
export function buildSettingsEntries(
  _platform: "windows" = HOST_OS,
): SettingsSearchEntry[] {
  if (cachedSettingsEntries) return cachedSettingsEntries;

  const entries: SettingsSearchEntry[] = [];
  for (const [page, meta] of Object.entries(PAGE_SEARCH_META) as [
    PageId,
    PageSearchMeta,
  ][]) {
    for (const section of meta.sections) {
      entries.push({
        id: section.id,
        page,
        title: section.title,
        terms: section.terms,
        keywords: section.keywords,
        windowsOnly: section.windowsOnly,
      });
    }
  }
  cachedSettingsEntries = entries;
  return entries;
}

export const SETTINGS_ENTRIES: SettingsSearchEntry[] = buildSettingsEntries();

interface PreparedPageDescriptor {
  page: PageSearchDescriptor;
  titleNorm: string;
  haystackNorm: string;
}

interface PreparedSettingEntry {
  entry: SettingsSearchEntry;
  titleNorm: string;
  labelTexts: string[];
  labelNorms: string[];
  labelAllNorm: string;
  keywordsNorm: string | null;
}

const preparedPagesCache = new WeakMap<
  readonly PageSearchDescriptor[],
  PreparedPageDescriptor[]
>();

const preparedEntriesCache = new WeakMap<
  readonly SettingsSearchEntry[],
  Map<Language, PreparedSettingEntry[]>
>();

function getPreparedPages(
  pages: readonly PageSearchDescriptor[],
): PreparedPageDescriptor[] {
  const cached = preparedPagesCache.get(pages);
  if (cached) return cached;

  const prepared = pages.map((page) => {
    const meta = PAGE_SEARCH_META[page.id];
    return {
      page,
      titleNorm: normalize(page.title),
      haystackNorm: normalize(
        [
          page.title,
          page.subtitle ?? "",
          page.groupTitle,
          ...(meta?.synonyms ?? []),
        ].join(" "),
      ),
    };
  });
  preparedPagesCache.set(pages, prepared);
  return prepared;
}

function getPreparedEntries(
  entries: readonly SettingsSearchEntry[],
  lang: Language,
): PreparedSettingEntry[] {
  let byLang = preparedEntriesCache.get(entries);
  if (!byLang) {
    byLang = new Map();
    preparedEntriesCache.set(entries, byLang);
  }
  const cached = byLang.get(lang);
  if (cached) return cached;

  const prepared = entries.map((entry) => {
    const titleNorm = normalize(t(entry.title));
    const labelTexts = entry.terms.map((k) => t(k));
    const labelNorms = labelTexts.map(normalize);
    return {
      entry,
      titleNorm,
      labelTexts,
      labelNorms,
      labelAllNorm: labelNorms.join(" "),
      keywordsNorm: entry.keywords?.length
        ? normalize(entry.keywords.join(" "))
        : null,
    };
  });
  byLang.set(lang, prepared);
  return prepared;
}

interface ScoredMatchResult {
  match: MatchResult;
  score: number;
}

function matchPreparedSetting(
  qWords: string[],
  prepared: PreparedSettingEntry,
  pageNorm: string,
): ScoredMatchResult | null {
  const { titleNorm, labelTexts, labelNorms, labelAllNorm, keywordsNorm } =
    prepared;

  let allInHead = true;
  let allInHeadOrLabels = true;
  let headScoreSum = 0;
  let combinedScoreSum = 0;

  for (let i = 0; i < qWords.length; i++) {
    const w = qWords[i];
    const titleScore = fuzzyScoreSingleToken(w, titleNorm);
    const pageScore = fuzzyScoreSingleToken(w, pageNorm);
    const inHeadScore =
      titleScore !== null && pageScore !== null
        ? Math.max(titleScore * 1.15, pageScore)
        : titleScore !== null
          ? titleScore * 1.15
          : pageScore;

    if (inHeadScore !== null) {
      headScoreSum += inHeadScore;
      combinedScoreSum += inHeadScore;
    } else {
      allInHead = false;
      const labelScore = fuzzyScoreSingleToken(w, labelAllNorm);
      if (labelScore === null) {
        allInHeadOrLabels = false;
        break;
      }
      combinedScoreSum += labelScore * 0.9;
    }
  }

  if (allInHead) {
    return {
      match: { kind: "box" },
      score: headScoreSum / qWords.length + 12,
    };
  }

  if (allInHeadOrLabels) {
    let bestIndex = -1;
    let bestCount = 0;
    let bestLabelScore = -1;
    for (let i = 0; i < labelNorms.length; i++) {
      const text = labelNorms[i];
      let count = 0;
      let score = 0;
      for (let j = 0; j < qWords.length; j++) {
        const s = fuzzyScoreSingleToken(qWords[j], text);
        if (s !== null) {
          count++;
          score += s;
        }
      }
      if (
        count > 0 &&
        (count > bestCount || (count === bestCount && score > bestLabelScore))
      ) {
        bestIndex = i;
        bestCount = count;
        bestLabelScore = score;
      }
    }
    if (bestIndex < 0) {
      return {
        match: { kind: "box" },
        score: combinedScoreSum / qWords.length,
      };
    }
    return {
      match: { kind: "label", label: labelTexts[bestIndex] },
      score: combinedScoreSum / qWords.length,
    };
  }

  if (keywordsNorm !== null) {
    let kwScoreSum = 0;
    for (let i = 0; i < qWords.length; i++) {
      const w = qWords[i];
      const s =
        fuzzyScoreSingleToken(w, titleNorm) ??
        fuzzyScoreSingleToken(w, pageNorm) ??
        fuzzyScoreSingleToken(w, labelAllNorm) ??
        fuzzyScoreSingleToken(w, keywordsNorm);
      if (s === null) return null;
      kwScoreSum += s * 0.8;
    }
    return {
      match: { kind: "box" },
      score: kwScoreSum / qWords.length,
    };
  }

  return null;
}

/**
 * Searches visible Hub pages and settings given a query string and page title resolver.
 * Supports accent-insensitive, case-insensitive multi-word fuzzy, acronym, and typo matching.
 */
export function searchSettings(
  query: string,
  getPageTitle: (page: PageId) => string,
  entriesOrOptions?: readonly SettingsSearchEntry[] | SearchSettingsOptions,
): SettingsSearchHit[] {
  const qWords = words(query);
  if (qWords.length === 0) return [];

  const options: SearchSettingsOptions = Array.isArray(entriesOrOptions)
    ? { entries: entriesOrOptions as readonly SettingsSearchEntry[] }
    : ((entriesOrOptions as SearchSettingsOptions | undefined) ?? {});
  const platform = options.platform ?? HOST_OS;
  const visiblePages = options.visiblePages;
  const entries = options.entries ?? buildSettingsEntries(platform);

  // 1. Page hits derived from live sidebar metadata + bilingual synonyms.
  const directPages: SettingsSearchHit[] = [];
  const indirectPages: SettingsSearchHit[] = [];
  if (options.pages) {
    const preparedPages = getPreparedPages(options.pages);
    for (const { page, titleNorm, haystackNorm } of preparedPages) {
      if (visiblePages && !visiblePages.has(page.id)) continue;
      const titleScore = fuzzyScoreNormalized(qWords, titleNorm);
      const haystackScore =
        titleScore !== null
          ? titleScore
          : fuzzyScoreNormalized(qWords, haystackNorm);
      if (haystackScore === null) continue;
      const hit: SettingsSearchHit = {
        kind: "page",
        id: `page.${page.id}`,
        groupTitle: page.groupTitle,
        score: titleScore !== null ? titleScore + 18 : haystackScore * 0.9,
        entry: {
          id: `page.${page.id}`,
          page: page.id,
          title: page.title,
          terms: [],
        },
      };
      if (titleScore !== null) {
        directPages.push(hit);
      } else {
        indirectPages.push(hit);
      }
    }
  }

  // 2. Setting section hits filtered by visiblePages and platform.
  const boxes: SettingsSearchHit[] = [];
  const labels: SettingsSearchHit[] = [];
  const preparedEntries = getPreparedEntries(entries, language());
  const pageTitleNormCache = new Map<PageId, string>();

  for (const prepared of preparedEntries) {
    const { entry } = prepared;
    if (visiblePages && !visiblePages.has(entry.page)) continue;
    let pageNorm = pageTitleNormCache.get(entry.page);
    if (pageNorm === undefined) {
      pageNorm = normalize(getPageTitle(entry.page));
      pageTitleNormCache.set(entry.page, pageNorm);
    }
    const res = matchPreparedSetting(qWords, prepared, pageNorm);
    if (!res) continue;
    if (res.match.kind === "box") {
      boxes.push({
        kind: "setting",
        entry,
        id: entry.id,
        score: res.score,
      });
    } else {
      labels.push({
        kind: "setting",
        entry,
        label: res.match.label,
        id: `${entry.id}|${res.match.label}`,
        score: res.score,
      });
    }
  }

  const byScoreDesc = (a: SettingsSearchHit, b: SettingsSearchHit) =>
    (b.score ?? 0) - (a.score ?? 0);
  directPages.sort(byScoreDesc);
  indirectPages.sort(byScoreDesc);
  boxes.sort(byScoreDesc);
  labels.sort(byScoreDesc);

  const pageHits = [...directPages, ...indirectPages];
  const settingHits = [...boxes, ...labels];
  return [...pageHits, ...settingHits].slice(0, 30);
}
