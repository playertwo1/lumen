//! Parser e reescritor compartilhado de wikilinks (`[[Nota]]` e `[[Nota|Apelido]]`)
//! para o Anotador. Ignora blocos de código cercados (```` ``` ```` / `~~~`),
//! trechos de código inline (`` `...` ``), embeds (`![[...]]`) e âncoras de título
//! (`[[Nota#Seção]]`).

use crate::text_fold::fold_pt_search;

/// Um token `[[target]]` ou `[[target|alias]]` encontrado em texto Markdown.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WikilinkToken {
    /// Índice inicial (em bytes UTF-8) do `[[` no texto original.
    pub raw_start: usize,
    /// Índice final exclusivo (em bytes UTF-8) logo após `]]` no texto original.
    pub raw_end: usize,
    /// Título/alvo normalizado (trim) do wikilink.
    pub target: String,
    /// Apelido opcional após `|`, quando não vazio.
    pub alias: Option<String>,
}

/// Normaliza uma chave de busca/comparação de wikilink (trim, colapso de espaços,
/// minúsculas e dobra de acentos em português).
pub fn normalize_wikilink_key(text: &str) -> String {
    let folded = fold_pt_search(text);
    folded.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Extrai todos os wikilinks válidos de `text`, ignorando blocos de código cercados,
/// spans de código inline, embeds `![[...]]` e âncoras `[[Nota#Seção]]`.
pub fn extract_wikilinks(text: &str) -> Vec<WikilinkToken> {
    let bytes = text.as_bytes();
    let len = bytes.len();
    let mut out = Vec::new();
    let mut i = 0usize;
    let mut at_line_start = true;
    let mut fence: Option<(u8, usize)> = None;

    while i < len {
        if at_line_start {
            if let Some((fence_ch, fence_len)) = fence {
                if is_closing_fence(bytes, i, fence_ch, fence_len) {
                    fence = None;
                }
                i = advance_to_next_line(bytes, i);
                at_line_start = true;
                continue;
            }
            if let Some(opened) = detect_opening_fence(bytes, i) {
                fence = Some(opened);
                i = advance_to_next_line(bytes, i);
                at_line_start = true;
                continue;
            }
        }

        let b = bytes[i];
        if b == b'\n' {
            at_line_start = true;
            i += 1;
            continue;
        }
        at_line_start = false;

        // Inline code span: `...` (with matching backtick run length)
        if b == b'`' {
            let run_start = i;
            while i < len && bytes[i] == b'`' {
                i += 1;
            }
            let ticks = i - run_start;
            if let Some(close_end) = find_closing_backticks(bytes, i, ticks) {
                i = close_end;
            }
            continue;
        }

        // Wikilink candidate: `[[...]]` (not preceded by `!`)
        if b == b'[' && i + 1 < len && bytes[i + 1] == b'[' {
            let is_embed = i > 0 && bytes[i - 1] == b'!';
            if !is_embed {
                if let Some(token) = parse_wikilink_at(text, i) {
                    i = token.raw_end;
                    out.push(token);
                    continue;
                }
            }
            i += 2;
            continue;
        }

        i += 1;
    }

    out
}

/// Reescreve wikilinks em `text` cujo alvo corresponda a `old_title` (comparação
/// normalizada) para `new_title`, preservando apelidos (`[[New Title|Alias]]`),
/// texto ao redor e blocos/trechos de código.
pub fn rewrite_wikilinks(text: &str, old_title: &str, new_title: &str) -> (String, bool) {
    let old_key = normalize_wikilink_key(old_title);
    let trimmed_new = new_title.trim();
    if old_key.is_empty() || trimmed_new.is_empty() {
        return (text.to_string(), false);
    }

    let tokens = extract_wikilinks(text);
    if tokens.is_empty() {
        return (text.to_string(), false);
    }

    let mut result = String::with_capacity(text.len());
    let mut cursor = 0usize;
    let mut changed = false;

    for token in tokens {
        if normalize_wikilink_key(&token.target) != old_key {
            continue;
        }
        let replacement = match token.alias.as_deref() {
            Some(alias) => format!("[[{trimmed_new}|{alias}]]"),
            None => format!("[[{trimmed_new}]]"),
        };
        if &text[token.raw_start..token.raw_end] == replacement {
            continue;
        }
        result.push_str(&text[cursor..token.raw_start]);
        result.push_str(&replacement);
        cursor = token.raw_end;
        changed = true;
    }

    if !changed {
        return (text.to_string(), false);
    }

    result.push_str(&text[cursor..]);
    (result, true)
}

fn detect_opening_fence(bytes: &[u8], line_start: usize) -> Option<(u8, usize)> {
    let len = bytes.len();
    let mut idx = line_start;
    let mut spaces = 0usize;
    while idx < len && bytes[idx] == b' ' && spaces < 3 {
        idx += 1;
        spaces += 1;
    }
    if idx >= len {
        return None;
    }
    let ch = bytes[idx];
    if ch != b'`' && ch != b'~' {
        return None;
    }
    let start = idx;
    while idx < len && bytes[idx] == ch {
        idx += 1;
    }
    let count = idx - start;
    if count < 3 {
        return None;
    }
    // Backtick info strings cannot contain backticks in CommonMark.
    if ch == b'`' {
        let mut scan = idx;
        while scan < len && bytes[scan] != b'\n' {
            if bytes[scan] == b'`' {
                return None;
            }
            scan += 1;
        }
    }
    Some((ch, count))
}

fn is_closing_fence(bytes: &[u8], line_start: usize, fence_ch: u8, min_len: usize) -> bool {
    let len = bytes.len();
    let mut idx = line_start;
    let mut spaces = 0usize;
    while idx < len && bytes[idx] == b' ' && spaces < 3 {
        idx += 1;
        spaces += 1;
    }
    let start = idx;
    while idx < len && bytes[idx] == fence_ch {
        idx += 1;
    }
    if idx - start < min_len {
        return false;
    }
    while idx < len && bytes[idx] != b'\n' {
        if !matches!(bytes[idx], b' ' | b'\t' | b'\r') {
            return false;
        }
        idx += 1;
    }
    true
}

fn advance_to_next_line(bytes: &[u8], start: usize) -> usize {
    let mut idx = start;
    while idx < bytes.len() {
        if bytes[idx] == b'\n' {
            return idx + 1;
        }
        idx += 1;
    }
    bytes.len()
}

fn find_closing_backticks(bytes: &[u8], start: usize, ticks: usize) -> Option<usize> {
    let len = bytes.len();
    let mut i = start;
    while i < len {
        if bytes[i] == b'\n' {
            return None;
        }
        if bytes[i] == b'`' {
            let run_start = i;
            while i < len && bytes[i] == b'`' {
                i += 1;
            }
            if i - run_start == ticks {
                return Some(i);
            }
            continue;
        }
        i += 1;
    }
    None
}

fn parse_wikilink_at(text: &str, start: usize) -> Option<WikilinkToken> {
    let bytes = text.as_bytes();
    let len = bytes.len();
    let mut i = start + 2;
    while i + 1 < len {
        let b = bytes[i];
        if b == b'\n' || b == b'\r' || b == b'[' {
            return None;
        }
        if b == b']' {
            if bytes[i + 1] == b']' {
                let inner = &text[start + 2..i];
                let (raw_target, raw_alias) = match inner.split_once('|') {
                    Some((t, a)) => (t, Some(a)),
                    None => (inner, None),
                };
                let target = raw_target.trim();
                if target.is_empty() || target.contains('#') {
                    return None;
                }
                let alias = raw_alias
                    .map(str::trim)
                    .filter(|a| !a.is_empty())
                    .map(ToString::to_string);
                return Some(WikilinkToken {
                    raw_start: start,
                    raw_end: i + 2,
                    target: target.to_string(),
                    alias,
                });
            }
            return None;
        }
        i += 1;
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_simple_and_aliased_wikilinks() {
        let text = "Veja [[Arquitetura Sync]] e [[Roadmap Mobile|Mobile Q4]].";
        let tokens = extract_wikilinks(text);
        assert_eq!(tokens.len(), 2);
        assert_eq!(tokens[0].target, "Arquitetura Sync");
        assert_eq!(tokens[0].alias, None);
        assert_eq!(
            &text[tokens[0].raw_start..tokens[0].raw_end],
            "[[Arquitetura Sync]]"
        );
        assert_eq!(tokens[1].target, "Roadmap Mobile");
        assert_eq!(tokens[1].alias.as_deref(), Some("Mobile Q4"));
        assert_eq!(
            &text[tokens[1].raw_start..tokens[1].raw_end],
            "[[Roadmap Mobile|Mobile Q4]]"
        );
    }

    #[test]
    fn skips_fenced_code_blocks_inline_code_embeds_and_headings() {
        let text = "\
Antes [[Valida]]
```md
[[Dentro do Bloco]]
```
~~~
[[Dentro do Til]]
~~~
Inline `[[Codigo Inline]]` e ``[[Duplo Backtick]]``
Embed ![[Imagem]] e heading [[Nota#Secao]]
Depois [[Outra Nota|Alias]]";

        let tokens = extract_wikilinks(text);
        let targets: Vec<&str> = tokens.iter().map(|t| t.target.as_str()).collect();
        assert_eq!(targets, vec!["Valida", "Outra Nota"]);
    }

    #[test]
    fn rewrites_matching_wikilinks_preserving_aliases_and_code() {
        let text =
            "Ref [[Planejamento Q4]] e [[planejamento q4|Q4]] mas não `[[Planejamento Q4]]`.";
        let (rewritten, changed) = rewrite_wikilinks(text, "Planejamento Q4", "Plano Anual");
        assert!(changed);
        assert_eq!(
            rewritten,
            "Ref [[Plano Anual]] e [[Plano Anual|Q4]] mas não `[[Planejamento Q4]]`."
        );
    }

    #[test]
    fn rewrite_is_noop_when_nothing_matches() {
        let text = "Nada para trocar em [[Outra Nota]].";
        let (rewritten, changed) = rewrite_wikilinks(text, "Inexistente", "Novo");
        assert!(!changed);
        assert_eq!(rewritten, text);
    }

    #[test]
    fn normalizes_portuguese_accents_and_case() {
        assert_eq!(
            normalize_wikilink_key("  Revisão   de  Ações "),
            "revisao de acoes"
        );
    }
}
