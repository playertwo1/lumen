// What Coucou does to the words before pasting them, and the numbers of the
// Statistics page. Port of FlowText.swift; nothing here touches the OS, so it
// runs in the tests as it is.

use std::collections::{BTreeMap, HashSet};

use serde::{Deserialize, Serialize};
use unicode_normalization::UnicodeNormalization;

/// A word Coucou writes another way: "cloud code" → "Claude Code".
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Replacement {
    #[serde(default = "new_id")]
    pub id: String,
    pub from: String,
    pub to: String,
}

/// Say the trigger, get the whole text: "my signature" → "Have a nice day,\nLouis".
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Snippet {
    #[serde(default = "new_id")]
    pub id: String,
    pub trigger: String,
    pub text: String,
    /// Quando a frase dispara. Ausente no JSON antigo = `Inside` (comportamento antigo).
    #[serde(default)]
    pub mode: SnippetMode,
    /// Palavra-chave opcional digitada no teclado para auto-expansão (ex.: `!sig`, `;;addr`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub keyword: Option<String>,
    /// Quando `true`, digitar `keyword` em qualquer app substitui pelo texto expandido.
    #[serde(default, rename = "autoExpand")]
    pub auto_expand: bool,
}

impl Snippet {
    /// Palavra-chave de teclado aparada, ou `None` quando ausente/vazia.
    pub fn normalized_keyword(&self) -> Option<&str> {
        self.keyword
            .as_deref()
            .map(str::trim)
            .filter(|k| !k.is_empty())
    }
}

/// Quando uma frase-atalho dispara.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SnippetMode {
    /// Em qualquer ponto do ditado (comportamento antigo).
    #[default]
    Inside,
    /// Só quando o texto reconhecido inteiro é a frase.
    Exact,
}

/// A fresh id for an entry: time and a counter, unique enough for one machine.
pub fn new_id() -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    format!("{:x}-{:x}", nanos, COUNTER.fetch_add(1, Ordering::Relaxed))
}

/// A dictation ready to paste, its snippets still set aside: each trigger heard
/// became a mark (⟦1⟧) so that nothing else (replacements, dictionary, Claude's
/// clean-up) touches the snippet's own text; `finish` puts the texts in at the end.
#[derive(Debug, Clone, PartialEq)]
pub struct Prepared {
    pub text: String,
    /// Mark → the snippet's text.
    pub snippets: BTreeMap<String, String>,
    /// O ditado inteiro foi uma frase-atalho exata: o texto não passa por limpeza nenhuma.
    pub exact: bool,
}

/// A chave de comparação do modo exato: Unicode em NFC (acentos preservados),
/// sem caixa, sem separadores nem pontuação de fronteira.
pub fn exact_key(s: &str) -> Vec<String> {
    tokens(s).into_iter().map(|t| t.to_lowercase()).collect()
}

/// Valida a lista antes de gravar: gatilho vazio, colisão no modo exato,
/// palavra-chave de teclado duplicada e palavra-chave curta (< 2 caracteres)
/// com auto-expansão ligada são rejeitados.
pub fn validate_snippets(snippets: &[Snippet]) -> Result<(), String> {
    let mut seen: Vec<(Vec<String>, &str)> = Vec::new();
    let mut seen_keywords: Vec<(String, &str)> = Vec::new();
    for s in snippets {
        let key = exact_key(&s.trigger);
        if key.is_empty() {
            return Err(
                "Toda frase-atalho precisa de uma frase com letras ou números. Nada foi salvo."
                    .into(),
            );
        }
        if let Some(kw) = s.normalized_keyword() {
            if s.auto_expand && kw.chars().count() < 2 {
                return Err(
                    "A palavra-chave de teclado precisa ter pelo menos 2 caracteres quando a auto-expansão está ligada. Nada foi salvo."
                        .into(),
                );
            }
            let kw_lower = kw.to_lowercase();
            if let Some((_, other)) = seen_keywords.iter().find(|(k, _)| *k == kw_lower) {
                return Err(format!(
                    "A palavra-chave «{}» já está em uso em outro trecho («{}»). Mude uma delas. Nada foi salvo.",
                    kw,
                    other.trim()
                ));
            }
            seen_keywords.push((kw_lower, s.trigger.as_str()));
        } else if s.auto_expand {
            return Err(
                "A palavra-chave de teclado precisa ter pelo menos 2 caracteres quando a auto-expansão está ligada. Nada foi salvo."
                    .into(),
            );
        }
        if s.mode != SnippetMode::Exact {
            continue;
        }
        if let Some((_, other)) = seen.iter().find(|(k, _)| *k == key) {
            return Err(format!(
                "A frase «{}» é igual à de outra frase-atalho exata («{}»), ignorando maiúsculas e pontuação. Mude uma delas. Nada foi salvo.",
                s.trigger.trim(), other.trim()
            ));
        }
        seen.push((key, s.trigger.as_str()));
    }
    Ok(())
}

/// Snippet triggers set aside first (they are said as is), then the
/// replacements, then the dictionary's words get their exact spelling.
pub fn prepare(
    text: &str,
    words: &[String],
    replacements: &[Replacement],
    snippets: &[Snippet],
) -> Prepared {
    // Precedência: uma frase exata que é o ditado inteiro vence tudo (a primeira da lista,
    // se a lista carregada do disco tiver duplicatas). Nada mais é aplicado: expande uma vez só.
    let whole = exact_key(text);
    if !whole.is_empty() {
        if let Some(snippet) = snippets.iter().find(|s| {
            s.mode == SnippetMode::Exact && !s.text.is_empty() && exact_key(&s.trigger) == whole
        }) {
            let mark = "⟦1⟧".to_string();
            let mut marks = BTreeMap::new();
            marks.insert(mark.clone(), snippet.text.clone());
            return Prepared {
                text: mark,
                snippets: marks,
                exact: true,
            };
        }
    }
    let mut out: String = text.nfc().collect();
    let mut marks = BTreeMap::new();
    for (index, snippet) in snippets.iter().enumerate() {
        if snippet.text.is_empty() || snippet.mode == SnippetMode::Exact {
            continue;
        }
        let mark = format!("⟦{}⟧", index + 1);
        let replaced = replacing(&snippet.trigger, &mark, &out);
        if replaced != out {
            marks.insert(mark, snippet.text.clone());
            out = replaced;
        }
    }
    for r in replacements {
        if !r.to.is_empty() {
            out = replacing(&r.from, &r.to, &out);
        }
    }
    for word in words {
        if is_plain_word(word) {
            out = replacing(word, word, &out);
        } else if is_symbol_word(word) {
            out = replacing_symbol_word(word, &out);
        }
    }
    Prepared {
        text: out,
        snippets: marks,
        exact: false,
    }
}

/// Contexto de tempo local e área de transferência usado para expandir placeholders em trechos.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct PlaceholderContext {
    pub year: u32,
    pub month: u32,
    pub day: u32,
    pub hour: u32,
    pub minute: u32,
    pub second: u32,
    pub clipboard: Option<String>,
}

/// Resultado da finalização de trechos, com o texto expandido e quantos passos à esquerda o cursor deve voltar.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FinishedText {
    pub text: String,
    pub cursor_back: usize,
}

const KNOWN_PLACEHOLDERS: [&str; 5] = ["date", "time", "datetime", "clipboard", "cursor"];

/// Retorna `true` se algum trecho acionado contém `{clipboard}` sem escape (`{{clipboard}}`).
pub fn snippets_need_clipboard(snippets: &BTreeMap<String, String>) -> bool {
    snippets.values().any(|body| body_needs_clipboard(body))
}

/// Retorna `true` se o corpo de um trecho contém `{clipboard}` sem escape (`{{clipboard}}`).
pub fn snippet_body_needs_clipboard(body: &str) -> bool {
    body_needs_clipboard(body)
}

/// Expande os placeholders dinâmicos de um único trecho usando `finish_with_context`.
pub fn expand_single_snippet(body: &str, ctx: &PlaceholderContext) -> FinishedText {
    let mark = "⟦1⟧".to_string();
    let mut marks = BTreeMap::new();
    marks.insert(mark.clone(), body.to_string());
    finish_with_context(&mark, &marks, ctx)
}

/// Limite de caracteres mantidos em memória no buffer rolante de auto-expansão por teclado.
pub const EXPANSION_BUFFER_MAX_CHARS: usize = 64;

/// Buffer rolante limitado em memória para detectar palavras-chave digitadas.
/// Nunca é gravado em disco nem registrado em logs.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct ExpansionBuffer {
    buf: String,
}

impl ExpansionBuffer {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn clear(&mut self) {
        self.buf.clear();
    }

    #[cfg(test)]
    pub fn is_empty(&self) -> bool {
        self.buf.is_empty()
    }

    #[cfg(test)]
    pub fn as_str(&self) -> &str {
        &self.buf
    }

    pub fn push_str(&mut self, text: &str) {
        if text.is_empty() {
            return;
        }
        self.buf.push_str(text);
        let count = self.buf.chars().count();
        if count > EXPANSION_BUFFER_MAX_CHARS {
            let drop_chars = count - EXPANSION_BUFFER_MAX_CHARS;
            if let Some((byte_idx, _)) = self.buf.char_indices().nth(drop_chars) {
                self.buf.drain(..byte_idx);
            }
        }
    }

    pub fn backspace(&mut self) {
        self.buf.pop();
    }

    /// Retorna o trecho habilitado cuja palavra-chave casa com o sufixo atual do buffer,
    /// preferindo a palavra-chave mais longa, junto com a quantidade de caracteres a apagar.
    pub fn match_snippet<'a>(&self, snippets: &'a [Snippet]) -> Option<(&'a Snippet, usize)> {
        if self.buf.is_empty() {
            return None;
        }
        let mut best: Option<(&'a Snippet, usize)> = None;
        for snippet in snippets {
            if !snippet.auto_expand || snippet.text.is_empty() {
                continue;
            }
            let Some(kw) = snippet.normalized_keyword() else {
                continue;
            };
            let kw_chars = kw.chars().count();
            if kw_chars < 2 {
                continue;
            }
            if self.buf.ends_with(kw) && best.is_none_or(|(_, best_len)| kw_chars > best_len) {
                best = Some((snippet, kw_chars));
            }
        }
        best
    }
}

fn body_needs_clipboard(body: &str) -> bool {
    let bytes = body.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'{' {
            if let Some((token, len)) = match_escaped_placeholder(&body[i..]) {
                let _ = token;
                i += len;
                continue;
            }
            if let Some((token, len)) = match_placeholder(&body[i..]) {
                if token == "clipboard" {
                    return true;
                }
                i += len;
                continue;
            }
        }
        i += body[i..].chars().next().map_or(1, char::len_utf8);
    }
    false
}

fn match_escaped_placeholder(s: &str) -> Option<(&'static str, usize)> {
    let rest = s.strip_prefix("{{")?;
    for &name in &KNOWN_PLACEHOLDERS {
        if let Some(after) = rest.strip_prefix(name) {
            if after.starts_with("}}") {
                return Some((name, 2 + name.len() + 2));
            }
        }
    }
    None
}

fn match_placeholder(s: &str) -> Option<(&'static str, usize)> {
    let rest = s.strip_prefix('{')?;
    for &name in &KNOWN_PLACEHOLDERS {
        if let Some(after) = rest.strip_prefix(name) {
            if after.starts_with('}') {
                return Some((name, 1 + name.len() + 1));
            }
        }
    }
    None
}

fn expand_snippet_placeholders(
    body: &str,
    ctx: &PlaceholderContext,
    out: &mut String,
    first_cursor_byte: &mut Option<usize>,
) {
    let bytes = body.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'{' {
            if let Some((token, len)) = match_escaped_placeholder(&body[i..]) {
                out.push('{');
                out.push_str(token);
                out.push('}');
                i += len;
                continue;
            }
            if let Some((token, len)) = match_placeholder(&body[i..]) {
                match token {
                    "date" => {
                        out.push_str(&format!("{:04}-{:02}-{:02}", ctx.year, ctx.month, ctx.day));
                    }
                    "time" => {
                        out.push_str(&format!("{:02}:{:02}", ctx.hour, ctx.minute));
                    }
                    "datetime" => {
                        out.push_str(&format!(
                            "{:04}-{:02}-{:02} {:02}:{:02}",
                            ctx.year, ctx.month, ctx.day, ctx.hour, ctx.minute
                        ));
                    }
                    "clipboard" => {
                        if let Some(clip) = ctx.clipboard.as_deref() {
                            out.push_str(clip);
                        }
                    }
                    "cursor" if first_cursor_byte.is_none() => {
                        *first_cursor_byte = Some(out.len());
                    }
                    _ => {}
                }
                i += len;
                continue;
            }
        }
        let ch = body[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
}

fn count_cursor_steps(suffix: &str) -> usize {
    let mut steps = 0usize;
    let mut chars = suffix.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\r' && chars.peek() == Some(&'\n') {
            chars.next();
        }
        steps += 1;
    }
    steps
}

/// The marks replaced by their snippets' text.
pub fn finish(text: &str, snippets: &BTreeMap<String, String>) -> String {
    let mut out = text.to_string();
    for (mark, value) in snippets {
        out = out.replace(mark.as_str(), value);
    }
    out
}

/// Substitui as marcas pelos trechos expandindo placeholders dinâmicos em uma única passada
/// apenas dentro do corpo dos trechos, sem reexpandir fala ditada nem conteúdo do clipboard.
pub fn finish_with_context(
    text: &str,
    snippets: &BTreeMap<String, String>,
    ctx: &PlaceholderContext,
) -> FinishedText {
    if snippets.is_empty() {
        return FinishedText {
            text: text.to_string(),
            cursor_back: 0,
        };
    }
    let mut out = String::with_capacity(text.len());
    let mut first_cursor_byte: Option<usize> = None;
    let mut i = 0;
    while i < text.len() {
        let rest = &text[i..];
        let matched = if rest.starts_with('⟦') {
            snippets
                .iter()
                .find(|(mark, _)| rest.starts_with(mark.as_str()))
        } else {
            None
        };
        if let Some((mark, body)) = matched {
            expand_snippet_placeholders(body, ctx, &mut out, &mut first_cursor_byte);
            i += mark.len();
        } else {
            let ch = rest.chars().next().unwrap();
            out.push(ch);
            i += ch.len_utf8();
        }
    }
    let cursor_back = first_cursor_byte
        .map(|pos| count_cursor_steps(&out[pos..]))
        .unwrap_or(0);
    FinishedText {
        text: out,
        cursor_back,
    }
}

/// Whether a rewritten text still has every mark (otherwise the rewrite is not used).
pub fn keeps_marks(text: &str, snippets: &BTreeMap<String, String>) -> bool {
    snippets.keys().all(|m| text.contains(m.as_str()))
}

/// Everything done on this computer: snippets, replacements and the dictionary.
#[cfg(test)]
pub fn apply(
    text: &str,
    words: &[String],
    replacements: &[Replacement],
    snippets: &[Snippet],
) -> String {
    let p = prepare(text, words, replacements, snippets);
    finish(&p.text, &p.snippets)
}

fn is_word_char(c: char) -> bool {
    c.is_alphanumeric()
}

fn is_inline_separator(c: char) -> bool {
    matches!(c, ' ' | '\t' | '-' | '\'' | '’')
}

/// The letters-and-digits runs of a phrase: "Rendez-vous !" → ["Rendez", "vous"].
pub fn tokens(s: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut current = String::new();
    for c in s.nfc() {
        if is_word_char(c) {
            current.push(c);
        } else if !current.is_empty() {
            out.push(std::mem::take(&mut current));
        }
    }
    if !current.is_empty() {
        out.push(current);
    }
    out
}

/// A run of word characters in a text, by char index.
struct Run {
    start: usize,
    end: usize,
    lower: String,
}

fn runs(chars: &[char]) -> Vec<Run> {
    let mut out = Vec::new();
    let mut i = 0;
    while i < chars.len() {
        if is_word_char(chars[i]) {
            let start = i;
            while i < chars.len() && is_word_char(chars[i]) {
                i += 1;
            }
            let lower: String = chars[start..i].iter().collect::<String>().to_lowercase();
            out.push(Run {
                start,
                end: i,
                lower,
            });
        } else {
            i += 1;
        }
    }
    out
}

/// Every occurrence of `phrase`, ignoring case and inline separators between
/// its words ("rendez vous", "Rendez-vous"), but only as whole words ("art"
/// never matches in "partir") and never across punctuation or newlines.
pub fn replacing(phrase: &str, replacement: &str, text: &str) -> String {
    let wanted: Vec<String> = tokens(phrase)
        .into_iter()
        .map(|t| t.to_lowercase())
        .collect();
    if wanted.is_empty() {
        return text.to_string();
    }
    let chars: Vec<char> = text.nfc().collect();
    let runs = runs(&chars);
    let mut out = String::with_capacity(text.len());
    let mut copied = 0; // char index copied up to
    let mut i = 0;
    while i + wanted.len() <= runs.len() {
        let matches = wanted
            .iter()
            .enumerate()
            .all(|(k, w)| runs[i + k].lower == *w)
            && (0..wanted.len() - 1).all(|k| {
                chars[runs[i + k].end..runs[i + k + 1].start]
                    .iter()
                    .all(|&c| is_inline_separator(c))
            });
        if matches {
            let start = runs[i].start;
            let end = runs[i + wanted.len() - 1].end;
            out.extend(&chars[copied..start]);
            out.push_str(replacement);
            copied = end;
            i += wanted.len();
        } else {
            i += 1;
        }
    }
    out.extend(&chars[copied..]);
    out
}

/// Only words made of letters, digits, spaces, hyphens and apostrophes get
/// their spelling fixed: "C++" would match every lone "c".
pub fn is_plain_word(word: &str) -> bool {
    let mut letters = 0;
    for c in word.nfc() {
        if c.is_alphanumeric() {
            letters += 1;
        } else if !matches!(c, ' ' | '-' | '\'' | '’') {
            return false;
        }
    }
    letters >= 2
}

/// Technical terms that fail `is_plain_word` but hold at least one alphanumeric
/// character and one symbol (such as `+`, `#`, `.`, `/`, `@`), e.g. `C++`, `Node.js`, `C#`.
pub fn is_symbol_word(word: &str) -> bool {
    let trimmed = word.trim();
    if trimmed.is_empty() || is_plain_word(trimmed) {
        return false;
    }
    let has_alnum = trimmed.nfc().any(|c| c.is_alphanumeric());
    let has_symbol = trimmed
        .nfc()
        .any(|c| !c.is_alphanumeric() && !c.is_whitespace() && !matches!(c, '-' | '\'' | '’'));
    has_alnum && has_symbol
}

/// Boundary-aware, case-insensitive replacement for symbol-bearing dictionary entries
/// (`C++`, `Node.js`, `Next.js`, `C#`, `CI/CD`, `@lumen`). Matches exact symbol sequences
/// bounded by whitespace or non-alphanumeric delimiters so lone letters stay untouched.
pub fn replacing_symbol_word(word: &str, text: &str) -> String {
    let needle: Vec<char> = word.trim().nfc().collect();
    if needle.is_empty() {
        return text.nfc().collect();
    }
    let hay: Vec<char> = text.nfc().collect();
    let n = needle.len();
    if hay.len() < n {
        return hay.into_iter().collect();
    }
    let first_is_symbol = !needle[0].is_alphanumeric();
    let last_is_symbol = !needle[n - 1].is_alphanumeric();
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    while i + n <= hay.len() {
        let left_ok = i == 0
            || (!hay[i - 1].is_alphanumeric() && !(first_is_symbol && hay[i - 1] == needle[0]));
        let right_ok = i + n == hay.len()
            || (!hay[i + n].is_alphanumeric() && !(last_is_symbol && hay[i + n] == needle[n - 1]));
        let matches = left_ok
            && right_ok
            && (0..n).all(|k| hay[i + k].to_lowercase().eq(needle[k].to_lowercase()));
        if matches {
            out.extend(&needle);
            i += n;
        } else {
            out.push(hay[i]);
            i += 1;
        }
    }
    out.extend(&hay[i..]);
    out
}

/// Words as you would count them: "c'est" is one word, a lone "?" none.
pub fn word_count(s: &str) -> usize {
    s.split_whitespace()
        .filter(|w| w.chars().any(|c| c.is_alphanumeric()))
        .count()
}

// ── Numbers ───────────────────────────────────────────────────────────────────

/// Typing speed used to tell how much time dictating saved.
pub const TYPING_WORDS_PER_MINUTE: f64 = 45.0;

pub fn words_per_minute(words: u64, seconds: f64) -> u64 {
    if seconds < 1.0 || words == 0 {
        return 0;
    }
    (words as f64 / (seconds / 60.0)).round() as u64
}

/// Minutes saved: what typing the words would have taken, less the time spent speaking them.
pub fn minutes_saved(words: u64, seconds: f64) -> f64 {
    (words as f64 / TYPING_WORDS_PER_MINUTE - seconds / 60.0).max(0.0)
}

/// A calendar day, without a time zone.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct Day {
    pub year: i32,
    pub month: u32,
    pub day: u32,
}

impl Day {
    /// "2026-10-14".
    pub fn key(self) -> String {
        format!("{:04}-{:02}-{:02}", self.year, self.month, self.day)
    }

    #[cfg(test)]
    pub fn parse(key: &str) -> Option<Day> {
        let mut parts = key.split('-');
        let year = parts.next()?.parse().ok()?;
        let month = parts.next()?.parse().ok()?;
        let day = parts.next()?.parse().ok()?;
        Some(Day { year, month, day })
    }

    /// Days since 1970-01-01 (proleptic Gregorian).
    pub fn ordinal(self) -> i64 {
        crate::tasks::model::days_from_civil(self.year as i64, self.month as i64, self.day as i64)
    }

    pub fn from_ordinal(z: i64) -> Day {
        let (y, m, d) = crate::tasks::model::civil_from_days(z);
        Day {
            year: y as i32,
            month: m as u32,
            day: d as u32,
        }
    }

    pub fn minus(self, days: i64) -> Day {
        Day::from_ordinal(self.ordinal() - days)
    }
}

/// Days in a row with at least one dictation, ending today (or yesterday, if
/// today has none yet).
pub fn streak(days: &HashSet<String>, today: Day) -> u32 {
    let mut day = today;
    if !days.contains(&day.key()) {
        day = day.minus(1);
    }
    let mut count = 0;
    while days.contains(&day.key()) {
        count += 1;
        day = day.minus(1);
    }
    count
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rep(from: &str, to: &str) -> Replacement {
        Replacement {
            id: new_id(),
            from: from.into(),
            to: to.into(),
        }
    }

    fn snip(trigger: &str, text: &str) -> Snippet {
        Snippet {
            id: new_id(),
            trigger: trigger.into(),
            text: text.into(),
            mode: SnippetMode::Inside,
            keyword: None,
            auto_expand: false,
        }
    }

    #[test]
    fn replacements_ignore_case_and_separators_but_keep_whole_words() {
        assert_eq!(
            replacing("cloud code", "Claude Code", "j'ouvre Cloud-Code ce matin"),
            "j'ouvre Claude Code ce matin"
        );
        assert_eq!(
            replacing("rendez vous", "rendez-vous", "un Rendez vous demain"),
            "un rendez-vous demain"
        );
        assert_eq!(replacing("art", "ART", "partir à l'art"), "partir à l'ART");
        assert_eq!(replacing("", "x", "rien"), "rien");
        assert_eq!(
            replacing("open ai", "x", "I use OpenAI and open-ai"),
            "I use OpenAI and x"
        );
    }

    #[test]
    fn the_dictionary_fixes_the_spelling_of_plain_words_only() {
        let words = vec![
            "Supabase".to_string(),
            "C++".to_string(),
            "Next.js".to_string(),
        ];
        assert_eq!(
            apply("on passe sur supabase et c", &words, &[], &[]),
            "on passe sur Supabase et c"
        );
        assert!(is_plain_word("Claude Code"));
        assert!(is_plain_word("aujourd'hui"));
        assert!(!is_plain_word("C++"));
        assert!(!is_plain_word("x"));
    }

    #[test]
    fn symbol_words_apply_offline_on_boundaries_without_touching_lone_letters() {
        let words = vec![
            "C++".to_string(),
            "Node.js".to_string(),
            "Next.js".to_string(),
            "C#".to_string(),
            "CI/CD".to_string(),
            "@lumen".to_string(),
            "c".to_string(),
        ];
        assert!(is_symbol_word("C++"));
        assert!(is_symbol_word("Node.js"));
        assert!(is_symbol_word("Next.js"));
        assert!(is_symbol_word("C#"));
        assert!(is_symbol_word("CI/CD"));
        assert!(is_symbol_word("@lumen"));
        assert!(!is_symbol_word("c"));
        assert!(!is_symbol_word("+++"));
        assert!(!is_symbol_word("Supabase"));

        assert_eq!(
            apply(
                "usamos c++, node.js, next.js e c# no ci/cd com @lumen.",
                &words,
                &[],
                &[]
            ),
            "usamos C++, Node.js, Next.js e C# no CI/CD com @lumen."
        );
        // Lone "c" and contractions like "c'est" remain untouched.
        assert_eq!(
            apply("c'est bom em c e cada vez melhor", &words, &[], &[]),
            "c'est bom em c e cada vez melhor"
        );
        // Partial / embedded tokens do not match.
        assert_eq!(
            apply("ac++ node.jsx c+++ foo@lumen", &words, &[], &[]),
            "ac++ node.jsx c+++ foo@lumen"
        );
        // Punctuation boundaries work cleanly.
        assert_eq!(
            apply("(c++) e \"node.js\"! c#.", &words, &[], &[]),
            "(C++) e \"Node.js\"! C#."
        );
    }

    #[test]
    fn snippets_are_set_aside_from_everything_else() {
        let snippets = vec![snip("ma signature", "Belle journée,\nLouis Code")];
        let reps = vec![rep("code", "CODE")];
        let p = prepare("merci, ma signature", &[], &reps, &snippets);
        assert_eq!(p.text, "merci, ⟦1⟧");
        assert!(keeps_marks(&p.text, &p.snippets));
        assert!(!keeps_marks("merci", &p.snippets));
        assert_eq!(
            finish(&p.text, &p.snippets),
            "merci, Belle journée,\nLouis Code"
        );
        // A snippet with no text is never a mark.
        let empty = vec![snip("vide", "")];
        assert_eq!(apply("c'est vide", &[], &[], &empty), "c'est vide");
    }

    fn exact(trigger: &str, text: &str) -> Snippet {
        Snippet {
            id: new_id(),
            trigger: trigger.into(),
            text: text.into(),
            mode: SnippetMode::Exact,
            keyword: None,
            auto_expand: false,
        }
    }

    #[test]
    fn s01_exact_phrase_alone_expands_once() {
        let list = vec![exact("prompt revisão", "REVISE:\n\n- ã ç")];
        for said in ["Prompt revisão!", "  PROMPT, revisão. ", "prompt-revisão"] {
            assert_eq!(apply(said, &[], &[], &list), "REVISE:\n\n- ã ç", "{said}");
        }
        let p = prepare("Prompt revisão!", &[], &[], &list);
        assert!(p.exact);
        assert_eq!(p.snippets.len(), 1);
    }

    #[test]
    fn s01_exact_phrase_inside_a_longer_text_does_not_expand() {
        let list = vec![exact("prompt revisão", "CORPO")];
        for said in [
            "preciso mexer no prompt revisão",
            "prompt revisão agora",
            "prompt revisão prompt revisão",
        ] {
            let p = prepare(said, &[], &[], &list);
            assert!(!p.exact);
            assert_eq!(apply(said, &[], &[], &list), said);
        }
    }

    #[test]
    fn s01_accents_are_kept_and_unicode_is_normalized() {
        let list = vec![exact("revisão", "A")];
        // Sem acento é outra frase; decomposto (NFD) é a mesma.
        assert_eq!(apply("revisao", &[], &[], &list), "revisao");
        assert_eq!(apply("revisa\u{0303}o", &[], &[], &list), "A");
        assert_eq!(apply("revis\u{e3}o", &[], &[], &list), "A");
    }

    #[test]
    fn s01_legacy_snippet_still_works_inside_a_sentence() {
        let json = r#"[{"id":"a","trigger":"ma signature","text":"Louis"}]"#;
        let list: Vec<Snippet> = serde_json::from_str(json).unwrap();
        assert_eq!(list[0].mode, SnippetMode::Inside);
        assert_eq!(
            apply("merci, ma signature", &[], &[], &list),
            "merci, Louis"
        );
        assert_eq!(apply("ma signature", &[], &[], &list), "Louis");
        let back = serde_json::to_string(&list).unwrap();
        assert!(back.contains("\"mode\":\"inside\""));
        let again: Vec<Snippet> = serde_json::from_str(&back).unwrap();
        assert_eq!(again, list);
    }

    #[test]
    fn s01_precedence_never_expands_twice() {
        // Exata e legada com a mesma frase: ditado inteiro => só a exata; dentro de frase => só a legada.
        let list = vec![
            snip("prompt revisão", "LEGADA"),
            exact("prompt revisão", "EXATA"),
        ];
        assert_eq!(apply("Prompt revisão", &[], &[], &list), "EXATA");
        assert_eq!(
            apply("veja o prompt revisão aqui", &[], &[], &list),
            "veja o LEGADA aqui"
        );
        // A exata nunca é aplicada como "dentro", nem o corpo de uma é re-expandido pela outra.
        let list = vec![exact("a", "prompt revisão"), snip("prompt revisão", "X")];
        assert_eq!(apply("a", &[], &[], &list), "prompt revisão");
        // Lista do disco com duplicatas exatas: a primeira vence, uma expansão só.
        let dup = vec![exact("oi", "UM"), exact("OI!", "DOIS")];
        assert_eq!(apply("oi", &[], &[], &dup), "UM");
    }

    #[test]
    fn s02_expansion_is_literal_and_skips_the_cleaner() {
        let body = "Olá,\n\n\n## Título ã ç\n- [link](https://exemplo.com/a?b=1&c=2) ⟦9⟧ {x} $(rm -rf)\r\n";
        let list = vec![exact("minha assinatura", body)];
        let p = prepare(
            "Minha assinatura.",
            &["Coucou".to_string()],
            &[rep("olá", "OI")],
            &list,
        );
        assert!(p.exact);
        assert_eq!(p.text, "⟦1⟧", "o limpador só veria a marca, nunca o corpo");
        assert_eq!(finish(&p.text, &p.snippets), body);
        // Limpeza simulada que reescreve tudo menos a marca: o corpo continua idêntico.
        let cleaned = "texto reescrito ⟦1⟧ fim";
        assert!(keeps_marks(cleaned, &p.snippets));
        assert_eq!(finish("⟦1⟧", &p.snippets).as_bytes(), body.as_bytes());
    }

    #[test]
    fn validation_rejects_empty_triggers_and_ambiguous_exact_collisions() {
        assert!(validate_snippets(&[snip("  ", "x")])
            .unwrap_err()
            .contains("precisa"));
        assert!(validate_snippets(&[exact("!!!", "x")]).is_err());
        let err =
            validate_snippets(&[exact("Prompt revisão", "a"), exact("prompt, revisão!", "b")])
                .unwrap_err();
        assert!(err.contains("Nada foi salvo"), "{err}");
        // Não colidem: acento diferente, exata x legada, duas legadas.
        assert!(validate_snippets(&[exact("revisao", "a"), exact("revisão", "b")]).is_ok());
        assert!(validate_snippets(&[exact("oi", "a"), snip("oi", "b")]).is_ok());
        assert!(validate_snippets(&[snip("oi", "a"), snip("oi", "b")]).is_ok());
    }

    #[test]
    fn pt_br_nfd_words_match_and_stay_plain() {
        // NFD decomposed PT-BR diacritics: ã, ç, á, é, ó.
        let nfd_acao = "ac\u{0327}a\u{0303}o";
        let nfd_cafe = "cafe\u{0301}";
        let nfd_agua = "a\u{0301}gua";
        let nfd_pos = "po\u{0301}s";

        assert!(is_plain_word(nfd_acao));
        assert!(is_plain_word(nfd_cafe));
        assert!(is_plain_word(nfd_agua));
        assert!(is_plain_word(nfd_pos));

        assert_eq!(tokens(nfd_acao), vec!["ação"]);
        assert_eq!(
            replacing("ação", "Ação", &format!("plano de {nfd_acao} hoje")),
            "plano de Ação hoje"
        );
        assert_eq!(
            replacing(nfd_cafe, "Café", "quero café agora"),
            "quero Café agora"
        );
        assert_eq!(
            replacing("água pós", "Água Pós", &format!("{nfd_agua} {nfd_pos}")),
            "Água Pós"
        );
        let words = vec!["Ação".to_string(), "Café".to_string()];
        assert_eq!(
            apply(&format!("{nfd_acao} e {nfd_cafe}"), &words, &[], &[]),
            "Ação e Café"
        );
    }

    #[test]
    fn pt_br_nfd_prepare_and_symbol_helpers_normalize_to_nfc() {
        let nfd_acao = "ac\u{0327}a\u{0303}o";
        let nfd_e_acute = "e\u{0301}";
        let nfd_at_joao_lower = "@joa\u{0303}o";
        let nfd_at_joao_title = "@Joa\u{0303}o";

        // Empty dictionary / replacements / snippets still normalizes prepare output to NFC.
        let prepared = prepare(nfd_acao, &[], &[], &[]);
        assert!(!prepared.exact);
        assert_eq!(prepared.text, "ação");

        // Single-letter NFD words must not be misclassified as symbol words.
        assert!(!is_symbol_word(nfd_e_acute));
        assert!(is_symbol_word("@João"));
        assert!(is_symbol_word(nfd_at_joao_lower));

        // Symbol-word replacement matches across NFC/NFD forms and emits NFC text.
        assert_eq!(
            replacing_symbol_word("@João", &format!("fala {nfd_at_joao_lower}!")),
            "fala @João!"
        );
        assert_eq!(
            replacing_symbol_word(nfd_at_joao_title, "fala @joão!"),
            "fala @João!"
        );
        // Early returns (empty needle or short haystack) also return NFC text.
        assert_eq!(replacing_symbol_word("   ", nfd_acao), "ação");
        assert_eq!(replacing_symbol_word("@João", nfd_e_acute), "é");

        // Full prepare/apply path matches NFD symbol words and leaves 1-letter NFD words alone.
        let words = vec!["@João".to_string(), nfd_e_acute.to_string()];
        assert_eq!(
            apply(
                &format!("{nfd_at_joao_lower} {nfd_e_acute} bom"),
                &words,
                &[],
                &[]
            ),
            "@João é bom"
        );
    }

    #[test]
    fn multi_word_replacing_never_crosses_punctuation_or_newlines() {
        assert_eq!(replacing("bom dia", "Olá", "bom. dia"), "bom. dia");
        assert_eq!(replacing("bom dia", "Olá", "bom, dia"), "bom, dia");
        assert_eq!(replacing("bom dia", "Olá", "bom\ndia"), "bom\ndia");
        assert_eq!(replacing("bom dia", "Olá", "bom\tdia"), "Olá");
        assert_eq!(replacing("bom dia", "Olá", "bom-dia"), "Olá");
        assert_eq!(replacing("d'água", "d’água", "copo d'água"), "copo d’água");
    }

    #[test]
    fn words_are_counted_like_people_count_them() {
        assert_eq!(word_count("c'est  bon ? oui"), 3);
        assert_eq!(word_count(" ? ! "), 0);
        assert_eq!(tokens("Rendez-vous !"), vec!["Rendez", "vous"]);
    }

    #[test]
    fn the_numbers_of_the_statistics_page() {
        assert_eq!(words_per_minute(150, 60.0), 150);
        assert_eq!(words_per_minute(10, 0.5), 0);
        assert!((minutes_saved(450, 60.0) - 9.0).abs() < 1e-9);
        assert_eq!(minutes_saved(1, 600.0), 0.0);
    }

    #[test]
    fn days_go_back_across_months_and_years() {
        let d = Day {
            year: 2026,
            month: 3,
            day: 1,
        };
        assert_eq!(d.minus(1).key(), "2026-02-28");
        assert_eq!(
            Day {
                year: 2024,
                month: 3,
                day: 1
            }
            .minus(1)
            .key(),
            "2024-02-29"
        );
        assert_eq!(
            Day {
                year: 2026,
                month: 1,
                day: 1
            }
            .minus(1)
            .key(),
            "2025-12-31"
        );
        assert_eq!(
            Day::parse("2026-10-14"),
            Some(Day {
                year: 2026,
                month: 10,
                day: 14
            })
        );
        assert_eq!(Day::from_ordinal(0).key(), "1970-01-01");
    }

    #[test]
    fn the_streak_counts_days_in_a_row_until_today_or_yesterday() {
        let today = Day {
            year: 2026,
            month: 10,
            day: 14,
        };
        let set = |keys: &[&str]| keys.iter().map(|s| s.to_string()).collect::<HashSet<_>>();
        assert_eq!(
            streak(&set(&["2026-10-14", "2026-10-13", "2026-10-11"]), today),
            2
        );
        assert_eq!(streak(&set(&["2026-10-13", "2026-10-12"]), today), 2);
        assert_eq!(streak(&set(&["2026-10-12"]), today), 0);
        assert_eq!(streak(&set(&[]), today), 0);
    }

    #[test]
    fn finish_with_context_expands_all_five_placeholders() {
        let ctx = PlaceholderContext {
            year: 2026,
            month: 12,
            day: 18,
            hour: 9,
            minute: 5,
            second: 42,
            clipboard: Some("https://exemplo.test/doc".into()),
        };
        let list = vec![exact(
            "nota",
            "[{date} {time} | {datetime}] {clipboard} -> ({cursor})",
        )];
        let p = prepare("nota", &[], &[], &list);
        assert!(snippets_need_clipboard(&p.snippets));
        let res = finish_with_context(&p.text, &p.snippets, &ctx);
        assert_eq!(
            res.text,
            "[2026-12-18 09:05 | 2026-12-18 09:05] https://exemplo.test/doc -> ()"
        );
        assert_eq!(res.cursor_back, 1);
    }

    #[test]
    fn finish_with_context_supports_double_brace_escapes_and_preserves_unknown_tokens() {
        let ctx = PlaceholderContext {
            year: 2026,
            month: 12,
            day: 18,
            hour: 9,
            minute: 5,
            second: 0,
            clipboard: Some("copiado".into()),
        };
        let list = vec![exact(
            "modelo",
            "{{date}} {{time}} {{datetime}} {{clipboard}} {{cursor}} {x} {{y}} {date",
        )];
        let p = prepare("modelo", &[], &[], &list);
        assert!(!snippets_need_clipboard(&p.snippets));
        let res = finish_with_context(&p.text, &p.snippets, &ctx);
        assert_eq!(
            res.text,
            "{date} {time} {datetime} {clipboard} {cursor} {x} {{y}} {date"
        );
        assert_eq!(res.cursor_back, 0);
    }

    #[test]
    fn finish_with_context_never_recursively_expands_clipboard_or_dictated_speech() {
        let ctx = PlaceholderContext {
            year: 2026,
            month: 12,
            day: 18,
            hour: 14,
            minute: 30,
            second: 0,
            clipboard: Some("{date} {time} {cursor} ⟦1⟧".into()),
        };
        let list = vec![snip("colar", "clip=[{clipboard}]")];
        let p = prepare("falei {date} e colar {cursor}", &[], &[], &list);
        let res = finish_with_context(&p.text, &p.snippets, &ctx);
        assert_eq!(
            res.text,
            "falei {date} e clip=[{date} {time} {cursor} ⟦1⟧] {cursor}"
        );
        assert_eq!(res.cursor_back, 0);
    }

    #[test]
    fn finish_with_context_handles_empty_clipboard_duplicate_cursor_and_crlf() {
        let ctx = PlaceholderContext {
            year: 2026,
            month: 1,
            day: 2,
            hour: 3,
            minute: 4,
            second: 5,
            clipboard: None,
        };
        let list = vec![snip("caixa", "a{clipboard}b{cursor}c\r\nd{cursor}e")];
        let p = prepare("antes caixa fim", &[], &[], &list);
        let res = finish_with_context(&p.text, &p.snippets, &ctx);
        assert_eq!(res.text, "antes abc\r\nde fim");
        // Sufixo após primeiro {cursor}: "c\r\nde fim" -> c (1) + \r\n (1) + d (1) + e (1) + " fim" (4) = 8
        assert_eq!(res.cursor_back, 8);
    }

    fn kw_snip(trigger: &str, text: &str, keyword: Option<&str>, auto_expand: bool) -> Snippet {
        Snippet {
            id: new_id(),
            trigger: trigger.into(),
            text: text.into(),
            mode: SnippetMode::Inside,
            keyword: keyword.map(String::from),
            auto_expand,
        }
    }

    #[test]
    fn snippet_json_defaults_keyword_and_auto_expand_for_legacy_records() {
        let legacy: Snippet =
            serde_json::from_str(r#"{"id":"1","trigger":"assinatura","text":"Abraços"}"#).unwrap();
        assert_eq!(legacy.keyword, None);
        assert!(!legacy.auto_expand);

        let modern: Snippet = serde_json::from_str(
            r#"{"id":"2","trigger":"assinatura","text":"Abraços","keyword":"!sig","autoExpand":true}"#,
        )
        .unwrap();
        assert_eq!(modern.keyword.as_deref(), Some("!sig"));
        assert!(modern.auto_expand);
    }

    #[test]
    fn validate_snippets_rejects_duplicate_and_short_keywords_when_auto_expand_enabled() {
        // Voice-only snippet without keyword stays valid.
        assert!(validate_snippets(&[snip("assinatura", "Olá")]).is_ok());

        // Auto-expand with 2+ char keyword is valid.
        assert!(validate_snippets(&[kw_snip("assinatura", "Olá", Some("!sig"), true)]).is_ok());

        // Auto-expand with 1-char keyword is rejected.
        let err = validate_snippets(&[kw_snip("assinatura", "Olá", Some("!"), true)]).unwrap_err();
        assert!(err.contains("2 caracteres"));

        // Auto-expand with missing/empty keyword is rejected.
        assert!(validate_snippets(&[kw_snip("assinatura", "Olá", None, true)]).is_err());
        assert!(validate_snippets(&[kw_snip("assinatura", "Olá", Some(" "), true)]).is_err());

        // Duplicate keywords (case-insensitive) are rejected.
        let dup = validate_snippets(&[
            kw_snip("assinatura", "Olá", Some("!sig"), true),
            kw_snip("outra", "Tchau", Some(" !SIG "), true),
        ])
        .unwrap_err();
        assert!(dup.contains("!SIG"));
    }

    #[test]
    fn expansion_buffer_tracks_bound_backspace_clear_and_longest_suffix_match() {
        let snippets = vec![
            kw_snip("curto", "Curto", Some("sig"), true),
            kw_snip("assinatura", "Assinatura {date}", Some("!sig"), true),
            kw_snip("desligado", "Off", Some(";;off"), false),
        ];
        let mut buf = ExpansionBuffer::new();
        buf.push_str("ola !si");
        assert!(buf.match_snippet(&snippets).is_none());
        buf.push_str("x");
        buf.backspace();
        buf.push_str("g");
        let (matched, len) = buf.match_snippet(&snippets).expect("should match !sig");
        assert_eq!(matched.trigger, "assinatura");
        assert_eq!(len, 4);

        // Disabled snippet does not trigger.
        buf.clear();
        assert!(buf.is_empty());
        buf.push_str(";;off");
        assert!(buf.match_snippet(&snippets).is_none());

        // Rolling bound keeps only the last EXPANSION_BUFFER_MAX_CHARS characters.
        buf.clear();
        buf.push_str(&"a".repeat(EXPANSION_BUFFER_MAX_CHARS + 10));
        assert_eq!(buf.as_str().chars().count(), EXPANSION_BUFFER_MAX_CHARS);
        buf.push_str("!sig");
        assert_eq!(buf.as_str().chars().count(), EXPANSION_BUFFER_MAX_CHARS);
        let (matched2, len2) = buf.match_snippet(&snippets).expect("suffix still matches");
        assert_eq!(matched2.trigger, "assinatura");
        assert_eq!(len2, 4);
    }

    #[test]
    fn expand_single_snippet_evaluates_all_placeholders_and_cursor() {
        let ctx = PlaceholderContext {
            year: 2026,
            month: 12,
            day: 29,
            hour: 14,
            minute: 30,
            second: 0,
            clipboard: Some("https://example.com".into()),
        };
        assert!(snippet_body_needs_clipboard("Link: {clipboard}"));
        assert!(!snippet_body_needs_clipboard("Data: {date}"));
        let res = expand_single_snippet(
            "Hoje {date} {time} ({datetime}) {cursor}[{clipboard}]",
            &ctx,
        );
        assert_eq!(
            res.text,
            "Hoje 2026-12-29 14:30 (2026-12-29 14:30) [https://example.com]"
        );
        assert_eq!(res.cursor_back, "[https://example.com]".chars().count());
    }
}
