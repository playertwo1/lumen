//! Shared diacritic folding helpers for Portuguese and extended Latin text.

use unicode_normalization::UnicodeNormalization;

/// Folds the 23 core Portuguese and Latin accented lowercase characters to their
/// plain ASCII base letter. Any other character is returned unchanged.
pub fn fold_pt_char(c: char) -> char {
    match c {
        'á' | 'à' | 'â' | 'ã' | 'ä' => 'a',
        'é' | 'è' | 'ê' | 'ë' => 'e',
        'í' | 'ì' | 'î' | 'ï' => 'i',
        'ó' | 'ò' | 'ô' | 'õ' | 'ö' => 'o',
        'ú' | 'ù' | 'û' | 'ü' => 'u',
        'ç' => 'c',
        other => other,
    }
}

/// Folds the 64 accented lowercase Latin characters (the 23 core Portuguese
/// characters plus 41 extended Latin characters) to their plain ASCII base
/// letter. Any other character is returned unchanged.
pub fn fold_latin_char(c: char) -> char {
    match fold_pt_char(c) {
        'å' | 'ā' | 'ă' | 'ą' => 'a',
        'ć' | 'č' => 'c',
        'ď' | 'đ' => 'd',
        'ē' | 'ė' | 'ę' | 'ě' => 'e',
        'ğ' => 'g',
        'ī' | 'į' | 'ı' => 'i',
        'ł' | 'ľ' => 'l',
        'ñ' | 'ń' | 'ň' => 'n',
        'ø' | 'ō' | 'ő' => 'o',
        'ř' => 'r',
        'ś' | 'š' | 'ş' | 'ș' => 's',
        'ť' | 'ţ' | 'ț' => 't',
        'ū' | 'ů' | 'ű' | 'ų' => 'u',
        'ý' | 'ÿ' => 'y',
        'ź' | 'ż' | 'ž' => 'z',
        other => other,
    }
}

/// Lowercases `text` and folds the 23 core Portuguese accented characters
/// without trimming surrounding whitespace.
pub fn fold_pt(text: &str) -> String {
    text.chars()
        .flat_map(char::to_lowercase)
        .map(fold_pt_char)
        .collect()
}

/// Returns `true` for Unicode Combining Diacritical Marks (`U+0300..=U+036F`).
pub fn is_combining_diacritic(c: char) -> bool {
    matches!(c, '\u{0300}'..='\u{036F}')
}

/// Lowercases `text`, drops combining diacritical marks (`U+0300..=U+036F`),
/// and folds the 23 core Portuguese accented characters so NFD text and
/// expansions such as `'İ'` match plain ASCII queries.
pub fn fold_pt_search(text: &str) -> String {
    text.chars()
        .flat_map(char::to_lowercase)
        .filter(|&c| !is_combining_diacritic(c))
        .map(fold_pt_char)
        .collect()
}

/// Trims surrounding whitespace, lowercases `text`, and folds the 23 core
/// Portuguese accented characters.
pub fn fold_pt_trimmed(text: &str) -> String {
    fold_pt(text.trim())
}

/// Trims surrounding whitespace, lowercases `text`, and folds the 64 extended
/// Latin accented characters.
pub fn fold_latin_trimmed(text: &str) -> String {
    text.trim()
        .chars()
        .flat_map(char::to_lowercase)
        .map(fold_latin_char)
        .collect()
}

/// Lower case, accents gone, everything but letters and digits a space.
pub fn normalize_wake(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars().flat_map(char::to_lowercase) {
        let base = match fold_pt_char(c) {
            'å' => 'a',
            'ÿ' | 'ý' => 'y',
            'ñ' => 'n',
            c if c.is_alphanumeric() => c,
            _ => ' ',
        };
        out.push(base);
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Normaliza uma fala para comparação determinística por regras:
/// remove diacríticos, converte para minúsculas e colapsa pontuação/espaços.
pub(crate) fn normalize_utterance(raw: &str) -> String {
    let mut cleaned = String::with_capacity(raw.len());
    let mut last_was_space = true;

    for ch in raw.nfd() {
        // Ignora marcas combinantes (acentos) após decomposição NFD.
        if ('\u{0300}'..='\u{036F}').contains(&ch) {
            continue;
        }
        if ch.is_alphanumeric() {
            for lower in ch.to_lowercase() {
                cleaned.push(lower);
            }
            last_was_space = false;
        } else if !last_was_space {
            cleaned.push(' ');
            last_was_space = true;
        }
    }

    if cleaned.ends_with(' ') {
        cleaned.pop();
    }
    cleaned
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_wake_lowers_folds_accents_and_keeps_letters_and_digits_only() {
        assert_eq!(normalize_wake("Ça VA, Élodie ?"), "ca va elodie");
    }

    #[test]
    fn fold_pt_covers_all_23_core_characters() {
        let lower = "áàâãäéèêëíìîïóòôõöúùûüç";
        let upper = "ÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇ";
        let expected = "aaaaaeeeeiiiiooooouuuuc";
        assert_eq!(lower.chars().count(), 23);
        assert_eq!(fold_pt(lower), expected);
        assert_eq!(fold_pt(upper), expected);
        assert_eq!(fold_pt("Ação & Reunião — café!"), "acao & reuniao — cafe!");
    }

    #[test]
    fn fold_pt_does_not_widen_to_extended_latin() {
        // Extended Latin characters outside the 23-character Portuguese set stay intact,
        // while core Portuguese characters in the same string still fold.
        assert_eq!(fold_pt("niño ångström łódź"), "niño ångstrom łodź");
        assert_eq!(fold_pt_trimmed("  niño  "), "niño");
    }

    #[test]
    fn fold_latin_covers_all_64_characters() {
        let groups: &[(&str, char)] = &[
            ("àáâãäåāăą", 'a'),
            ("çćč", 'c'),
            ("ďđ", 'd'),
            ("èéêëēėęě", 'e'),
            ("ğ", 'g'),
            ("ìíîïīįı", 'i'),
            ("łľ", 'l'),
            ("ñńň", 'n'),
            ("òóôõöøōő", 'o'),
            ("ř", 'r'),
            ("śšşș", 's'),
            ("ťţț", 't'),
            ("ùúûüūůűų", 'u'),
            ("ýÿ", 'y'),
            ("źżž", 'z'),
        ];

        let mut total = 0usize;
        for (chars, expected) in groups {
            for ch in chars.chars() {
                total += 1;
                assert_eq!(fold_latin_char(ch), *expected, "failed for {ch}");
                let s = ch.to_string();
                assert_eq!(fold_latin_trimmed(&s), expected.to_string());
            }
        }
        assert_eq!(total, 64);
        assert_eq!(
            fold_latin_trimmed("  Réunion Łódź São Paulo — Şişli  "),
            "reunion lodz sao paulo — sisli"
        );
    }

    #[test]
    fn trimming_vs_untrimmed_behavior() {
        assert_eq!(fold_pt("  Café  \n"), "  cafe  \n");
        assert_eq!(fold_pt_trimmed("  Café  \n"), "cafe");
        assert_eq!(fold_latin_trimmed("  Réunion \t"), "reunion");
    }

    #[test]
    fn uppercase_multi_char_lowercase_expansion() {
        // U+0130 ('İ') lowercases to 'i' + U+0307 (combining dot above).
        let expanded = fold_pt("İSTANBUL");
        assert_eq!(expanded, "i\u{307}stanbul");
        assert_eq!(fold_latin_trimmed("  İSTANBUL  "), "i\u{307}stanbul");
    }

    #[test]
    fn fold_pt_search_strips_combining_marks_and_keeps_sharp_s() {
        assert_eq!(
            fold_pt_search("Reunia\u{0303}o de cafe\u{0301}"),
            "reuniao de cafe"
        );
        assert_eq!(fold_pt_search("İSTANBUL"), "istanbul");
        assert_eq!(fold_pt_search("I\u{0307}stanbul"), "istanbul");
        assert_eq!(fold_pt_search("Straße"), "straße");
        assert_eq!(fold_pt("İSTANBUL"), "i\u{307}stanbul");
    }

    #[test]
    fn non_latin_and_punctuation_unchanged() {
        let sample = "Привет 東京 🚀 123 !?@#";
        assert_eq!(fold_pt(sample), "привет 東京 🚀 123 !?@#");
        assert_eq!(fold_pt_trimmed(sample), "привет 東京 🚀 123 !?@#");
        assert_eq!(fold_latin_trimmed(sample), "привет 東京 🚀 123 !?@#");
    }
}
