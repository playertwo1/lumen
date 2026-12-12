// Build-time projection of the interface catalogs (src/i18n/strings.json, extra.json).
// The Windows Lumen shows pt-BR only (src/i18n/i18n.ts), so its bundle keeps pt-BR plus "en"
// (the English plural forms tn() falls back to) and drops the other languages. The files on
// disk are never modified, the Rust side keeps embedding them whole, and a key missing from the
// projection still falls back to its own English text.

export const WINDOWS_LANGUAGES = ["pt-BR", "en"];

/** Returns a copy of a catalog with only `keep` languages per entry; the input is left untouched. */
export function projectCatalog(catalog, keep = WINDOWS_LANGUAGES) {
  const out = { ...catalog, strings: {} };
  for (const [key, entry] of Object.entries(catalog.strings)) {
    const kept = {};
    for (const lang of Object.keys(entry))
      if (keep.includes(lang)) kept[lang] = entry[lang];
    out.strings[key] = kept;
  }
  return out;
}
