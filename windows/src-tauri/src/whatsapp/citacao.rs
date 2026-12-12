// A citação verificada no resumo (J2.7, D35). Cada mensagem vai ao modelo numa linha `[M12 quem] texto`
// e o modelo é instruído a citar assim, no resumo: `[M12 "palavras exatas"]`. Quem confere é este
// parser, em Rust, não o modelo: o trecho é procurado dentro da mensagem M12 que foi ao modelo
// NAQUELE pedido, sem diferença de maiúsculas nem de espaços repetidos.
//
// - Confere: vira a citação numerada `[1]` (a página a abre como a mensagem de origem).
// - Não confere (trecho que não está na mensagem, ou mensagem que não foi lida): fica "não
//   verificada", sem o trecho do modelo, que não se pode confiar.
// - Duas grafias da mesma citação (mesma mensagem, mesmo trecho depois de normalizar) ficam com o
//   mesmo número; a numeração é pela ordem de aparição.
// - Um marcador cortado no fim do texto (resposta truncada) é descartado: não quebra nada.
//
// O que fica guardado (na cópia cifrada) é o resumo com a citação já trocada por um marcador
// interno e, por citação verificada, só o número e o id da mensagem. O trecho nunca é guardado nem
// vai para log: o `pessoal::audit` recebe só as contagens de conferidas e não conferidas.

use std::collections::HashMap;

/// Os dois caracteres de uso privado que cercam um marcador interno dentro do texto guardado:
/// `⟦1⟧` é a citação número 1 e `⟦?⟧` é uma citação não verificada. O texto do modelo passa por
/// aqui antes e perde esses caracteres, então ele não consegue forjar um marcador.
pub const MARK_OPEN: char = '\u{E000}';
pub const MARK_CLOSE: char = '\u{E001}';

/// Um trecho de citação maior que isto, sem fechar, não é um marcador cortado e sim texto.
const MAX_DANGLING: usize = 160;
/// Uma citação só vale com pelo menos tantas letras ou números (para "a" não conferir em tudo).
const MIN_QUOTE_ALNUM: usize = 2;

/// Uma mensagem como foi ao modelo no pedido: o número do `[M<n> …]`, o id dela e o texto já
/// limpo que o modelo viu.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Source {
    pub n: usize,
    pub id: String,
    pub text: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Piece {
    Text(String),
    /// Citação conferida: o número que a página mostra e a mensagem de origem.
    Cite {
        number: usize,
        message_id: String,
    },
    Unverified,
}

/// Maiúsculas e espaços repetidos não contam: tudo em minúsculas e os espaços (e quebras) viram um só.
pub fn normalize(s: &str) -> String {
    s.to_lowercase()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn is_open_quote(c: char) -> bool {
    matches!(c, '"' | '“' | '„' | '«')
}

fn is_close_quote(c: char) -> bool {
    matches!(c, '"' | '”' | '“' | '»')
}

enum Marker {
    Complete {
        end: usize,
        n: usize,
        quote: String,
    },
    /// O texto acaba no meio do marcador.
    Cut,
    #[allow(clippy::enum_variant_names)]
    NotAMarker,
}

/// Lê um marcador `[M<n> "trecho"]` que começa em `chars[at]` (um `[`).
fn scan_marker(chars: &[char], at: usize) -> Marker {
    let len = chars.len();
    let tail_is_short = |from: usize| len - from <= MAX_DANGLING;
    let mut j = at + 1;
    if chars.get(j) != Some(&'M') {
        return Marker::NotAMarker;
    }
    j += 1;
    let digits_from = j;
    while j < len && chars[j].is_ascii_digit() {
        j += 1;
    }
    if j == digits_from {
        return if j == len {
            Marker::Cut
        } else {
            Marker::NotAMarker
        };
    }
    let Ok(n) = chars[digits_from..j]
        .iter()
        .collect::<String>()
        .parse::<usize>()
    else {
        return Marker::NotAMarker;
    };
    while j < len && chars[j].is_whitespace() {
        j += 1;
    }
    if j == len {
        return Marker::Cut;
    }
    if !is_open_quote(chars[j]) {
        return Marker::NotAMarker;
    }
    let quote_from = j + 1;
    let mut k = quote_from;
    while k < len {
        if is_close_quote(chars[k]) {
            let mut after = k + 1;
            while after < len && chars[after].is_whitespace() {
                after += 1;
            }
            if after < len && chars[after] == ']' {
                return Marker::Complete {
                    end: after + 1,
                    n,
                    quote: chars[quote_from..k].iter().collect(),
                };
            }
        }
        k += 1;
    }
    // Sem fechar até o fim: só é um marcador cortado se o que sobra é curto.
    if tail_is_short(at) {
        Marker::Cut
    } else {
        Marker::NotAMarker
    }
}

/// Confere as citações do texto do modelo contra as mensagens lidas e devolve o texto em pedaços.
pub fn resolve(raw: &str, sources: &[Source]) -> Vec<Piece> {
    let clean: String = raw
        .chars()
        .filter(|c| *c != MARK_OPEN && *c != MARK_CLOSE)
        .collect();
    let chars: Vec<char> = clean.chars().collect();
    let by_n: HashMap<usize, &Source> = sources.iter().map(|s| (s.n, s)).collect();
    let mut numbers: HashMap<(usize, String), usize> = HashMap::new();
    let mut pieces: Vec<Piece> = Vec::new();
    let mut text = String::new();
    let flush = |text: &mut String, pieces: &mut Vec<Piece>| {
        if !text.is_empty() {
            pieces.push(Piece::Text(std::mem::take(text)));
        }
    };
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '[' {
            match scan_marker(&chars, i) {
                Marker::Complete { end, n, quote } => {
                    flush(&mut text, &mut pieces);
                    let wanted = normalize(&quote);
                    let found = by_n.get(&n).filter(|s| {
                        wanted.chars().filter(|c| c.is_alphanumeric()).count() >= MIN_QUOTE_ALNUM
                            && normalize(&s.text).contains(&wanted)
                    });
                    pieces.push(match found {
                        Some(source) => {
                            let next = numbers.len() + 1;
                            let number = *numbers.entry((n, wanted)).or_insert(next);
                            Piece::Cite {
                                number,
                                message_id: source.id.clone(),
                            }
                        }
                        None => Piece::Unverified,
                    });
                    i = end;
                    continue;
                }
                // Cortado no fim: o resto é descartado (e o espaço que sobrou antes dele também).
                Marker::Cut => {
                    let trimmed = text.trim_end().len();
                    text.truncate(trimmed);
                    break;
                }
                Marker::NotAMarker => {}
            }
        }
        text.push(chars[i]);
        i += 1;
    }
    flush(&mut text, &mut pieces);
    pieces
}

/// Limita o que a tela mostra a `max_visible` caracteres (uma citação conta 3) sem nunca cortar um
/// marcador no meio.
pub fn bound(pieces: Vec<Piece>, max_visible: usize) -> Vec<Piece> {
    let mut used = 0;
    let mut out = Vec::new();
    for piece in pieces {
        match piece {
            Piece::Text(t) => {
                let room = max_visible.saturating_sub(used);
                let n = t.chars().count();
                if n <= room {
                    used += n;
                    out.push(Piece::Text(t));
                } else {
                    let cut: String = t.chars().take(room).collect();
                    let cut = cut.trim_end().to_string();
                    if !cut.is_empty() {
                        out.push(Piece::Text(cut));
                    }
                    break;
                }
            }
            cite => {
                if used + 3 > max_visible {
                    break;
                }
                used += 3;
                out.push(cite);
            }
        }
    }
    out
}

/// O texto que vai para a cópia cifrada: os marcadores internos no lugar das citações.
pub fn to_stored(pieces: &[Piece]) -> String {
    let mut out = String::new();
    for piece in pieces {
        match piece {
            Piece::Text(t) => out.push_str(t),
            Piece::Cite { number, .. } => out.push_str(&format!("{MARK_OPEN}{number}{MARK_CLOSE}")),
            Piece::Unverified => out.push_str(&format!("{MARK_OPEN}?{MARK_CLOSE}")),
        }
    }
    out.trim().to_string()
}

/// As citações conferidas, para a cópia: `número<TAB>id da mensagem` por linha, sem trecho.
pub fn to_record(pieces: &[Piece]) -> String {
    let mut seen: Vec<usize> = Vec::new();
    let mut lines: Vec<String> = Vec::new();
    for piece in pieces {
        if let Piece::Cite { number, message_id } = piece {
            if !seen.contains(number) {
                seen.push(*number);
                lines.push(format!("{number}\t{message_id}"));
            }
        }
    }
    lines.join("\n")
}

/// Quantas conferiram (números diferentes) e quantas não.
pub fn counts(pieces: &[Piece]) -> (usize, usize) {
    let verified = pieces
        .iter()
        .filter_map(|p| {
            if let Piece::Cite { number, .. } = p {
                Some(*number)
            } else {
                None
            }
        })
        .collect::<std::collections::BTreeSet<_>>()
        .len();
    (
        verified,
        pieces.iter().filter(|p| **p == Piece::Unverified).count(),
    )
}

/// Um pedaço do resumo como a tela o recebe.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Part {
    Text(String),
    Cite(usize),
    Unverified,
}

/// Lê de volta o texto guardado. Um resumo sem marcadores (de antes da J2.7) é um pedaço só.
pub fn parts(stored: &str) -> Vec<Part> {
    let mut out = Vec::new();
    let mut text = String::new();
    let mut chars = stored.chars().peekable();
    while let Some(c) = chars.next() {
        if c != MARK_OPEN {
            text.push(c);
            continue;
        }
        let mut inner = String::new();
        let mut closed = false;
        for d in chars.by_ref() {
            if d == MARK_CLOSE {
                closed = true;
                break;
            }
            inner.push(d);
        }
        let part = match (closed, inner.as_str()) {
            (true, "?") => Some(Part::Unverified),
            (true, n) => n.parse::<usize>().ok().map(Part::Cite),
            _ => None,
        };
        if let Some(part) = part {
            if !text.is_empty() {
                out.push(Part::Text(std::mem::take(&mut text)));
            }
            out.push(part);
        }
    }
    if !text.is_empty() {
        out.push(Part::Text(text));
    }
    out
}

/// O resumo em texto puro (`[1]`, `[?]`), para quem não desenha as citações.
pub fn plain(stored: &str) -> String {
    parts(stored)
        .into_iter()
        .map(|p| match p {
            Part::Text(t) => t,
            Part::Cite(n) => format!("[{n}]"),
            Part::Unverified => "[?]".to_string(),
        })
        .collect()
}

/// `número → id da mensagem`, do que `to_record` guardou.
pub fn read_record(record: &str) -> Vec<(usize, String)> {
    record
        .lines()
        .filter_map(|l| {
            let (n, id) = l.split_once('\t')?;
            Some((n.parse().ok()?, id.to_string()))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sources() -> Vec<Source> {
        vec![
            Source {
                n: 11,
                id: "w11".into(),
                text: "Bom dia, tudo bem?".into(),
            },
            Source {
                n: 12,
                id: "w12".into(),
                text: "Pode mandar o contrato  até   sexta-feira? Preciso assinar.".into(),
            },
            Source {
                n: 13,
                id: "w13".into(),
                text: "Obrigado".into(),
            },
        ]
    }

    fn cite(number: usize, id: &str) -> Piece {
        Piece::Cite {
            number,
            message_id: id.into(),
        }
    }

    #[test]
    fn an_exact_quote_becomes_a_numbered_citation() {
        let pieces = resolve(
            "Ana pede o contrato [M12 \"mandar o contrato\"] com urgência.",
            &sources(),
        );
        assert_eq!(
            pieces,
            vec![
                Piece::Text("Ana pede o contrato ".into()),
                cite(1, "w12"),
                Piece::Text(" com urgência.".into())
            ]
        );
        assert_eq!(counts(&pieces), (1, 0));
        assert_eq!(
            plain(&to_stored(&pieces)),
            "Ana pede o contrato [1] com urgência."
        );
    }

    #[test]
    fn case_and_repeated_spaces_do_not_matter() {
        // A mensagem tem espaços repetidos e o trecho vem em maiúsculas e com espaço simples.
        let pieces = resolve(
            "[M12 \"MANDAR O CONTRATO ATÉ SEXTA-FEIRA\"] e [M12 “preciso   assinar”]",
            &sources(),
        );
        assert_eq!(
            pieces,
            vec![cite(1, "w12"), Piece::Text(" e ".into()), cite(2, "w12")]
        );
        assert_eq!(counts(&pieces), (2, 0));
    }

    #[test]
    fn a_quote_that_is_not_in_the_message_stays_unverified_and_loses_the_words() {
        let pieces = resolve("Ela disse [M12 \"vou cancelar tudo\"] ontem.", &sources());
        assert_eq!(
            pieces,
            vec![
                Piece::Text("Ela disse ".into()),
                Piece::Unverified,
                Piece::Text(" ontem.".into())
            ]
        );
        assert_eq!(counts(&pieces), (0, 1));
        let stored = to_stored(&pieces);
        assert!(
            !stored.contains("cancelar"),
            "o trecho do modelo não é guardado"
        );
        assert_eq!(plain(&stored), "Ela disse [?] ontem.");
        assert_eq!(to_record(&pieces), "", "nada conferido, nada a registrar");
    }

    #[test]
    fn a_message_that_was_not_read_is_unverified_even_if_the_words_exist_elsewhere() {
        // M99 não foi ao modelo; M13 existe mas não tem estas palavras; M11 tem, mas a citação é de M13.
        let pieces = resolve("[M99 \"Obrigado\"] [M13 \"Bom dia\"]", &sources());
        assert_eq!(
            pieces,
            vec![
                Piece::Unverified,
                Piece::Text(" ".into()),
                Piece::Unverified
            ]
        );
        assert_eq!(counts(&pieces), (0, 2));
    }

    #[test]
    fn a_marker_cut_at_the_end_breaks_nothing() {
        for cut in [
            "Ana quer [M12",
            "Ana quer [M12 ",
            "Ana quer [M12 \"mandar o con",
            "Ana quer [M",
            "Ana quer [M12 \"mandar o contrato\"",
            "Ana quer [M12 “mandar o contrato” ",
        ] {
            let pieces = resolve(cut, &sources());
            assert_eq!(pieces, vec![Piece::Text("Ana quer".into())], "{cut:?}");
        }
        // O que veio antes do marcador cortado continua valendo.
        let pieces = resolve(
            "Ana quer [M12 \"mandar o contrato\"] e [M12 \"até sex",
            &sources(),
        );
        assert_eq!(
            pieces,
            vec![
                Piece::Text("Ana quer ".into()),
                cite(1, "w12"),
                Piece::Text(" e".into())
            ]
        );
    }

    #[test]
    fn two_spellings_of_the_same_quote_share_one_number() {
        let pieces = resolve("[M12 \"mandar o contrato\"] ... [M12 \"Mandar  o   CONTRATO\"] ... [M12 \"preciso assinar\"] ... [M11 \"tudo bem\"]", &sources());
        let numbers: Vec<usize> = pieces
            .iter()
            .filter_map(|p| {
                if let Piece::Cite { number, .. } = p {
                    Some(*number)
                } else {
                    None
                }
            })
            .collect();
        assert_eq!(numbers, vec![1, 1, 2, 3]);
        assert_eq!(counts(&pieces), (3, 0));
        assert_eq!(
            to_record(&pieces),
            "1\tw12\n2\tw12\n3\tw11",
            "uma linha por número, só com o id"
        );
        assert_eq!(
            read_record(&to_record(&pieces)),
            vec![
                (1, "w12".to_string()),
                (2, "w12".to_string()),
                (3, "w11".to_string())
            ]
        );
    }

    #[test]
    fn things_that_look_like_markers_but_are_not_stay_as_text() {
        let text = "Veja [1] e [M12 14:03 Ana] e [M12 sem aspas] e [Mx \"a\"] e [M12 \"curto\" fim sem fechar e depois mais texto que segue por um bom tempo, tanto que não parece um marcador cortado no fim do resumo, porque tem muito mais de cento e sessenta caracteres depois dele, sem nenhum colchete";
        let pieces = resolve(text, &sources());
        assert_eq!(
            pieces,
            vec![Piece::Text(text.to_string())],
            "nada é descartado nem conferido"
        );
        // Aspas vazias, ou só sinais, não conferem em tudo.
        for quote in ["", " ", "a", "?!", "..."] {
            let pieces = resolve(&format!("[M12 \"{quote}\"]"), &sources());
            assert_eq!(pieces, vec![Piece::Unverified], "{quote:?}");
        }
    }

    #[test]
    fn the_model_cannot_forge_an_internal_marker() {
        let pieces = resolve(
            &format!("Oi {MARK_OPEN}7{MARK_CLOSE} {MARK_OPEN}?{MARK_CLOSE}"),
            &sources(),
        );
        let stored = to_stored(&pieces);
        assert_eq!(parts(&stored), vec![Part::Text("Oi 7 ?".into())]);
    }

    #[test]
    fn the_stored_text_reads_back_and_old_summaries_without_markers_still_work() {
        let pieces = resolve(
            "A [M12 \"contrato\"] e B [M12 \"nada disso\"] fim",
            &sources(),
        );
        let stored = to_stored(&pieces);
        assert_eq!(
            parts(&stored),
            vec![
                Part::Text("A ".into()),
                Part::Cite(1),
                Part::Text(" e B ".into()),
                Part::Unverified,
                Part::Text(" fim".into())
            ]
        );
        assert_eq!(
            parts("Quer o contrato até sexta."),
            vec![Part::Text("Quer o contrato até sexta.".into())]
        );
        assert_eq!(plain("Quer o contrato."), "Quer o contrato.");
        // Marcador interno quebrado no fim do texto guardado não derruba a leitura.
        assert_eq!(
            parts(&format!("abc {MARK_OPEN}12")),
            vec![Part::Text("abc ".into())]
        );
    }

    #[test]
    fn the_visible_length_is_bounded_without_cutting_a_marker() {
        let pieces = resolve(
            "0123456789 [M12 \"contrato\"] 0123456789 [M12 \"assinar\"] 0123456789",
            &sources(),
        );
        let short = bound(pieces.clone(), 14);
        assert_eq!(
            short,
            vec![Piece::Text("0123456789 ".into()), cite(1, "w12")]
        );
        let none = bound(pieces.clone(), 12);
        assert_eq!(
            none,
            vec![Piece::Text("0123456789 ".into())],
            "não cabe nem o marcador: nada de meio marcador"
        );
        assert_eq!(bound(pieces.clone(), 1_000), pieces);
    }

    #[test]
    fn this_file_never_writes_to_the_log() {
        let code = include_str!("citacao.rs")
            .split("#[cfg(test)]")
            .next()
            .unwrap();
        for forbidden in [
            "log::",
            "println!",
            "eprintln!",
            "dbg!",
            "tracing::",
            "pessoal::audit(",
        ] {
            assert!(!code.contains(forbidden), "{forbidden}");
        }
    }
}
