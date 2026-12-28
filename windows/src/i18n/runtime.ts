// Catalog-agnostic i18n runtime shared by every window.
//
// Each browser window (index.html, settings.html, pill.html, lumen.html)
// imports this module and registers only its build-time scoped catalog via
// `virtual:i18n-scope/*`. Node tests and the synthetic harness import
// src/i18n/i18n.ts to register the complete strings.json + extra.json catalogs.

export const LANGUAGE_CODES = [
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
] as const;
export type Language = (typeof LANGUAGE_CODES)[number];
export const LUMEN_WINDOWS =
  typeof __LUMEN_WINDOWS__ !== "undefined" && __LUMEN_WINDOWS__;
export const PRODUCT_NAME = LUMEN_WINDOWS ? "Lumen" : "Coucou";

const MOCHI_ARTICLE: Record<string, string> = {
  do: "da",
  no: "na",
  pelo: "pela",
  ao: "à",
  um: "uma",
  num: "numa",
  o: "a",
  O: "A",
};

const BRAND_TRIGGER_RE = /coucou|mochi|notch|notetaker|guarda-roupa|wardrobe/i;

/** The non-English catalogs remain generated upstream; only the Windows Lumen build relabels legacy copy. */
export function brandText(text: string, lumen = LUMEN_WINDOWS): string {
  if (!lumen || !BRAND_TRIGGER_RE.test(text)) return text;
  const protectedTokens: string[] = [];
  let out = text.replace(
    /coucou-hook(?:\.exe)?|fr\.louisraille\.coucou|[“'"`]coucou[”'"`]/g,
    (token) => {
      const index = protectedTokens.push(token) - 1;
      return `\u0000${index}\u0000`;
    },
  );
  out = out
    .replace(/Coucou\s+(?:for|para)\s+Android/gi, "Segunda Mente")
    .replace(/Coucoudoro/gi, "Foco")
    .replace(/Open the wardrobe/gi, "Abrir detalhes da bússola")
    .replace(/Abrir (?:o )?guarda-roupa/gi, "Abrir detalhes da bússola")
    // Settings › Geral: the Mac comparisons and the Mac's notch, which a PC does not have.
    .replace(/Um PC não tem notch:\s*(\p{Ll})/gu, (_match, first: string) =>
      first.toUpperCase(),
    )
    .replace(/Notch \(no alto, ao centro\)/g, "No alto, ao centro")
    .replace(/\bNotch\s*→\s*Chat\b/gi, "Agentes e conexões → Chat")
    .replace(/\bo notch a mostra\b/g, "a ilha a mostra")
    .replace(/\bMochi,\s*como num Mac sem notch\b/gi, "Mochi")
    // Ilha is feminine: the article before notch changes with it.
    .replace(
      /\b(do|no|pelo|ao|um|num|o|O) (notch|Notch)\b/g,
      (_match, article: string, word: string) =>
        `${MOCHI_ARTICLE[article]} ${word === "Notch" ? "Ilha" : "ilha"}`,
    )
    .replace(/\bNotch\b/g, "Ilha")
    .replace(/\bnotch\b/g, "ilha")
    .replace(/\bNotetaker\b/g, "Anotador")
    // Bússola is feminine: the article before Mochi changes with it.
    .replace(
      /\b(do|no|pelo|ao|um|num|o|O) Mochi\b/g,
      (_match, article: string) => `${MOCHI_ARTICLE[article]} Bússola`,
    )
    .replace(/\bCoucou\b/gi, "Lumen")
    .replace(/\bMochi\b/gi, "Bússola");
  for (let i = 0; i < protectedTokens.length; i++) {
    out = out.replaceAll(`\u0000${i}\u0000`, protectedTokens[i]);
  }
  return out;
}

/** The picker's entries, each in its own language, in the Mac's order. */
const ALL_LANGUAGES: readonly { code: Language; name: string }[] = [
  { code: "en", name: "English" },
  { code: "zh-Hans", name: "简体中文" },
  { code: "hi", name: "हिन्दी" },
  { code: "es", name: "Español" },
  { code: "ar", name: "العربية" },
  { code: "fr", name: "Français" },
  { code: "bn", name: "বাংলা" },
  { code: "pt-BR", name: "Português (Brasil)" },
  { code: "ru", name: "Русский" },
  { code: "id", name: "Bahasa Indonesia" },
  { code: "de", name: "Deutsch" },
  { code: "tr", name: "Türkçe" },
  { code: "ko", name: "한국어" },
  { code: "ja", name: "日本語" },
];
export const LANGUAGES = LUMEN_WINDOWS
  ? ([{ code: "pt-BR", name: "Português (Brasil)" }] as const)
  : ALL_LANGUAGES;

export type Vars = Record<string, string | number>;
export type Plural = Partial<Record<Intl.LDMLPluralRule, string>>;
export type Entry = Partial<Record<Language, string | Plural>>;
export type Table = Record<string, Entry>;

const TABLE: Table = {};

/**
 * Registers translation entries into the runtime table.
 * With `overwrite: true` (used by the full catalog), incoming entries replace
 * existing ones; otherwise missing keys/languages are filled without clobbering
 * an already-registered full catalog.
 */
export function registerCatalog(
  strings: Table,
  opts: { overwrite?: boolean } = {},
): void {
  const overwrite = opts.overwrite === true;
  for (const key in strings) {
    if (!Object.hasOwn(strings, key)) continue;
    const entry = strings[key];
    if (overwrite || !(key in TABLE)) {
      TABLE[key] = entry;
    } else {
      TABLE[key] = { ...entry, ...TABLE[key] };
    }
  }
}

let current: Language = LUMEN_WINDOWS ? "pt-BR" : "en";
const listeners = new Set<(lang: Language) => void>();
applyDocumentLanguage();

export function isLanguage(code: unknown): code is Language {
  return (
    typeof code === "string" &&
    (LANGUAGE_CODES as readonly string[]).includes(code)
  );
}

/**
 * The language to show: the one picked in Settings when it is one of ours,
 * else the first of the system's languages we have ("pt" and "pt-PT" read as
 * Brazilian Portuguese, "zh-CN", "zh-SG" and "zh" as Simplified Chinese),
 * else English.
 */
export function resolveLanguage(
  picked: string | undefined | null,
  system: readonly string[] = [],
): Language {
  if (LUMEN_WINDOWS) return "pt-BR";
  if (isLanguage(picked)) return picked;
  for (const raw of system) {
    const tag = String(raw ?? "")
      .replace(/_/g, "-")
      .toLowerCase();
    if (!tag) continue;
    const base = tag.split("-")[0];
    if (base === "zh") {
      // Traditional Chinese is not one of ours: English rather than the wrong script.
      if (/^zh-(hant|tw|hk|mo)\b/.test(tag)) continue;
      return "zh-Hans";
    }
    if (base === "pt") return "pt-BR";
    const exact = LANGUAGE_CODES.find((c) => c.toLowerCase() === base);
    if (exact) return exact;
  }
  return "en";
}

/** The system's languages, as the webview knows them. */
export function systemLanguages(): string[] {
  if (typeof navigator === "undefined") return [];
  const list = navigator.languages?.length ? [...navigator.languages] : [];
  if (navigator.language && !list.includes(navigator.language))
    list.push(navigator.language);
  return list;
}

export function language(): Language {
  return current;
}

/** Arabic reads right to left. */
export function isRtl(lang: Language = current): boolean {
  return lang === "ar";
}

/** Switches the language. Returns true when it changed (listeners were told). */
export function setLanguage(lang: Language): boolean {
  if (LUMEN_WINDOWS) lang = "pt-BR";
  if (!isLanguage(lang)) return false;
  if (lang === current) {
    applyDocumentLanguage();
    return false;
  }
  current = lang;
  applyDocumentLanguage();
  for (const listener of [...listeners]) listener(lang);
  return true;
}

/** Called after every language change; returns the unsubscribe. */
export function onLanguageChange(
  listener: (lang: Language) => void,
): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * <html lang> follows the language, so the webview picks fitting fonts, and
 * <html data-dir> says which way it reads: the island's CSS turns its text
 * containers right to left with it, leaving Mochi, the pills and the header
 * where they are. (The settings window sets `dir` on the whole page.)
 */
export function applyDocumentLanguage(lang: Language = current) {
  if (typeof document === "undefined" || !document.documentElement) return;
  const root = document.documentElement;
  root.lang = lang;
  if (root.dataset) root.dataset.dir = isRtl(lang) ? "rtl" : "ltr";
}

function interpolate(text: string, vars?: Vars): string {
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (m, name: string) =>
    name in vars ? String(vars[name]) : m,
  );
}

const pluralRulesCache = new Map<Language, Intl.PluralRules | null>();

function pluralRule(lang: Language, count: number): Intl.LDMLPluralRule {
  let rules = pluralRulesCache.get(lang);
  if (rules === undefined) {
    try {
      rules = new Intl.PluralRules(lang);
    } catch {
      rules = null;
    }
    pluralRulesCache.set(lang, rules);
  }
  return rules ? rules.select(count) : count === 1 ? "one" : "other";
}

function pickPlural(
  forms: Plural,
  lang: Language,
  count: number,
): string | undefined {
  return (
    forms[pluralRule(lang, count)] ?? forms.other ?? Object.values(forms)[0]
  );
}

/** The raw translation of `key` in `lang`, or undefined. */
export function lookup(
  key: string,
  lang: Language = current,
): string | Plural | undefined {
  if (lang === "en") return undefined;
  return TABLE[key]?.[lang];
}

/**
 * `key` (English text) in the current language, its `{placeholders}` filled
 * from `vars`. Falls back to the English text.
 */
export function t(key: string, vars?: Vars): string {
  const found = lookup(key);
  let text: string;
  if (typeof found === "string") text = found;
  else if (found)
    text = pickPlural(found, current, Number(vars?.count ?? 0)) ?? key;
  else text = key;
  return brandText(interpolate(text, vars));
}

/**
 * A count with its words: `tn("{count} file", "{count} files", n)`. Languages
 * with more forms (Russian, Arabic…) pick theirs from the entry keyed by the
 * English plural; `{count}` is filled in.
 */
export function tn(
  one: string,
  other: string,
  count: number,
  vars?: Vars,
): string {
  const all = { ...vars, count };
  const found = lookup(other);
  if (found && typeof found !== "string") {
    const text = pickPlural(found, current, count);
    if (text) return brandText(interpolate(text, all));
  }
  if (typeof found === "string") return brandText(interpolate(found, all));
  // English, or a language without this string: the English forms.
  const englishForms = TABLE[other]?.en;
  if (englishForms && typeof englishForms !== "string") {
    const text = pickPlural(englishForms, "en", count);
    if (text) return brandText(interpolate(text, all));
  }
  return brandText(interpolate(count === 1 ? one : other, all));
}

/**
 * Marks a literal as a key without translating it, for tables built at load
 * time (pill categories, outfit names…): the code translates it with `t()`
 * where it is shown. The i18n test finds the keys through it.
 */
export function N_<T extends string>(key: T): T {
  return key;
}

/**
 * A table of labels whose every read is translated: `labels({ a: N_("Bow") }).a`
 * is "Bow" in English, "Nœud" in French. For tables other modules index into.
 */
export function labels<K extends string>(
  keys: Record<K, string>,
): Record<K, string> {
  const out = {} as Record<K, string>;
  for (const k of Object.keys(keys) as K[]) {
    Object.defineProperty(out, k, { enumerable: true, get: () => t(keys[k]) });
  }
  return out;
}

/**
 * A string that follows the language by itself once it is on screen. Given to
 * `h()` (views/dom.ts) as a text, a title, a placeholder or a child, it is
 * redrawn in place when the language changes.
 */
export class Msg {
  readonly key: string;
  readonly vars?: Vars;
  constructor(key: string, vars?: Vars) {
    this.key = key;
    this.vars = vars;
  }
  toString(): string {
    return t(this.key, this.vars);
  }
}

/** `t()` for text built once: see `Msg`. */
export function tl(key: string, vars?: Vars): Msg {
  return new Msg(key, vars);
}

// ── Dates ─────────────────────────────────────────────────────────────────────
// English keeps the Mac's fixed abbreviations; the other languages ask Intl.

const EN_MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];
const EN_WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const dateFormatCache = new Map<string, Intl.DateTimeFormat | null>();

function intl(
  cacheKey: string,
  options: Intl.DateTimeFormatOptions,
  date: Date,
): string | null {
  const key = `${current}:${cacheKey}`;
  let formatter = dateFormatCache.get(key);
  if (formatter === undefined) {
    try {
      formatter = new Intl.DateTimeFormat(current, {
        ...options,
        timeZone: "UTC",
      });
    } catch {
      formatter = null;
    }
    dateFormatCache.set(key, formatter);
  }
  return formatter ? formatter.format(date) : null;
}

/** "Oct" for 9 (months from 0). */
export function monthShort(month: number): string {
  if (current === "en") return EN_MONTHS[month] ?? "";
  return (
    intl("month", { month: "short" }, new Date(Date.UTC(2024, month, 15))) ??
    EN_MONTHS[month] ??
    ""
  );
}

/** "Mon" for 1 (Sunday is 0). */
export function weekdayShort(day: number): string {
  if (current === "en") return EN_WEEKDAYS[day] ?? "";
  // 7 January 2024 was a Sunday.
  return (
    intl(
      "weekday",
      { weekday: "short" },
      new Date(Date.UTC(2024, 0, 7 + day)),
    ) ??
    EN_WEEKDAYS[day] ??
    ""
  );
}

/** "Oct 9" (months from 0), in the language's own order. */
export function dayMonth(month: number, day: number): string {
  if (current === "en") return `${EN_MONTHS[month] ?? ""} ${day}`;
  return (
    intl(
      "dayMonth",
      { month: "short", day: "numeric" },
      new Date(Date.UTC(2024, month, day)),
    ) ?? `${EN_MONTHS[month] ?? ""} ${day}`
  );
}

/** True when `key` has a translation in every language but English. */
export function isComplete(key: string): boolean {
  const entry = TABLE[key];
  return (
    !!entry && LANGUAGE_CODES.every((l) => l === "en" || entry[l] !== undefined)
  );
}
