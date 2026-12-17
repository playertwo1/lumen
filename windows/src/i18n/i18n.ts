// Interface language — the Mac's languages except Thai and Traditional Chinese, Mac-only for now.
//
// Strings are looked up by their English text, like the Mac's catalog:
// `t("Allow")`, `t("Uploading {name}", { name })`. Two tables, both keyed by
// the English text:
// - strings.json, imported from the upstream catalog;
// - extra.json, the strings only Windows and Linux have, written by hand.
// A string missing from both, or from one language, shows in English.
//
// The Rust side (src-tauri/src/i18n.rs) embeds the same two files and looks up
// the same way, for the tray menu, notifications and the errors it returns.
//
// Changing the language never reloads a window: `setLanguage` tells whoever
// listens (`onLanguageChange`), views/dom.ts relabels the text it was given
// as `tl(…)`, and the views redraw the rest on their next sync.

import EXTRA from "./extra.json";
import { applyDocumentLanguage, registerCatalog, type Table } from "./runtime";
import MAC from "./strings.json";

/** extra.json wins over the Mac's table where both have a string. */
const TABLE: Table = {
  ...(MAC as { strings: Table }).strings,
  ...(EXTRA as { strings: Table }).strings,
};

registerCatalog(TABLE, { overwrite: true });

const bootLumenWindows =
  typeof __LUMEN_WINDOWS__ !== "undefined" && __LUMEN_WINDOWS__;
applyDocumentLanguage(bootLumenWindows ? "pt-BR" : "en");

export {
  applyDocumentLanguage,
  brandText,
  dayMonth,
  isComplete,
  isLanguage,
  isRtl,
  LANGUAGE_CODES,
  LANGUAGES,
  LUMEN_WINDOWS,
  labels,
  language,
  lookup,
  Msg,
  monthShort,
  N_,
  onLanguageChange,
  PRODUCT_NAME,
  registerCatalog,
  resolveLanguage,
  setLanguage,
  systemLanguages,
  t,
  tl,
  tn,
  weekdayShort,
  type Entry,
  type Language,
  type Plural,
  type Table,
  type Vars,
} from "./runtime";
