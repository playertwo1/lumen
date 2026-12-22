// Promessas do dono (J6.2, D22, D27): "te mando sexta", "vejo isso amanhã". Só olha frases do
// próprio dono. Tudo por regra e em memória: sem modelo, sem rede, sem log do texto.
//
// É promessa quando há um verbo de compromisso em primeira pessoa e a frase não é pergunta, não
// está no passado ("ontem te mandei") nem é condicional ("se der, te mando"). A data vem de
// `agenda/extrai.rs`, a mesma regra da J4:
// - data clara → promessa com data;
// - data ambígua ("sexta" sozinha, "depois") ou só uma palavra vaga → promessa sem data, que o
//   dono preenche; nada é adivinhado;
// - nenhuma data nem palavra vaga → não é promessa.
// Na J6 a promessa só gera lembrete; virar tarefa é da J10.

use crate::agenda::extrai::{self, Ctx, Field};
use crate::text_fold::fold_pt_trimmed;

/// A frase mais longa que se examina (promessa é frase curta).
const MAX_CHARS: usize = 400;

/// Verbos de compromisso, em primeira pessoa e sem acento (WhatsApp e e-mail pessoal).
const COMMIT: &[&str] = &[
    "te mando",
    "te envio",
    "te passo",
    "te retorno",
    "te respondo",
    "te ligo",
    "te aviso",
    "te falo",
    "te encaminho",
    "te entrego",
    "te devolvo",
    "te confirmo",
    "vejo isso",
    "olho isso",
    "resolvo isso",
    "vou te mandar",
    "vou te enviar",
    "vou te passar",
    "vou te retornar",
    "vou te responder",
    "vou te ligar",
    "vou te avisar",
    "vou ver",
    "vou olhar",
    "vou resolver",
    "vou mandar",
    "vou enviar",
    "vou encaminhar",
    "vou entregar",
    "vou devolver",
    "vou retornar",
    "vou responder",
    "vou confirmar",
    "vou passar",
    "vou avisar",
    "vou verificar",
    "fico de te",
    "fico de enviar",
    "fico de mandar",
    "fico de encaminhar",
    "fico de entregar",
    "fico de retornar",
    "fico de responder",
    "fico de passar",
    "fico de confirmar",
    "fico de verificar",
    "enviarei",
    "mandarei",
    "encaminharei",
    "entregarei",
    "devolverei",
    "retornarei",
    "responderei",
    "confirmarei",
    "verificarei",
    "avisarei",
    "eu envio",
    "eu mando",
    "eu encaminho",
    "eu entrego",
    "eu retorno",
    "eu respondo",
    "eu confirmo",
    "eu verifico",
    "eu resolvo",
    "lhe envio",
    "lhe mando",
    "lhe encaminho",
    "lhe retorno",
    "lhe respondo",
    "prometo",
];

/// Verbos de envio, em primeira pessoa e sem acento (para fechamento automático por mídia ou anexo).
const SEND_COMMIT: &[&str] = &[
    "te mando",
    "te envio",
    "te passo",
    "te encaminho",
    "te entrego",
    "te devolvo",
    "vou te mandar",
    "vou te enviar",
    "vou te passar",
    "vou mandar",
    "vou enviar",
    "vou encaminhar",
    "vou entregar",
    "vou devolver",
    "vou passar",
    "fico de te mandar",
    "fico de te enviar",
    "fico de te passar",
    "fico de te encaminhar",
    "fico de te entregar",
    "fico de mandar",
    "fico de enviar",
    "fico de passar",
    "fico de encaminhar",
    "fico de entregar",
    "enviarei",
    "mandarei",
    "encaminharei",
    "entregarei",
    "devolverei",
    "eu envio",
    "eu mando",
    "eu encaminho",
    "eu entrego",
    "lhe envio",
    "lhe mando",
    "lhe encaminho",
];

/// Tokens de negação em português (sem acento), checados por palavra inteira na mesma oração.
const NEGATIONS: [&str; 5] = ["nao", "nunca", "jamais", "nem", "tampouco"];

/// Conjunções adversativas de uma palavra que separam orações.
const CONTRAST_WORDS: [&str; 5] = ["mas", "porem", "entretanto", "todavia", "contudo"];

/// Frases explícitas de conclusão enviadas depois pelo dono (sem acento, checadas por palavra inteira).
const COMPLETION: [&str; 14] = [
    "segue",
    "enviei",
    "mandei",
    "pronto",
    "resolvido",
    "encaminhei",
    "entreguei",
    "enviado",
    "concluido",
    "finalizado",
    "te passei",
    "ja fiz",
    "ta feito",
    "esta feito",
];

/// Passado e condicional: a frase não promete nada agora.
const NOT_NOW: [&str; 8] = [
    "ontem",
    "semana passada",
    "mandei",
    "enviei",
    "retornei",
    "respondi",
    "caso ",
    "quando voce",
];

/// Quando o dono promete sem dizer o dia.
const VAGUE: [&str; 6] = [
    "depois",
    "mais tarde",
    "logo mais",
    "em breve",
    "quando puder",
    "assim que",
];

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum When {
    /// `aaaa-mm-dd`, no fuso do dono.
    Clear(String),
    /// O dono preenche. O motivo é um código curto, nunca texto.
    Missing(&'static str),
}

/// Limpa o texto curto de um e-mail pessoal enviado, removendo blocos citados (`>`), cabeçalhos de
/// resposta/encaminhamento (`Em ... escreveu:`, `On ... wrote:`, `-----Mensagem original-----`,
/// `De: ... Enviada em:`...) e assinaturas (`-- `, `Atenciosamente,`, `Att.`, `Enviado do meu...`),
/// preservando apenas o texto novo escrito pelo dono. Determinístico, sem IA e sem log.
pub fn clean_email_text(raw: &str) -> String {
    let normalized = raw.replace("\r\n", "\n").replace('\r', "\n");
    let lines: Vec<&str> = normalized.lines().collect();
    let mut kept: Vec<&str> = Vec::new();
    for (idx, line) in lines.iter().enumerate() {
        let trimmed = line.trim();
        if trimmed.starts_with('>') {
            continue;
        }
        if is_separator_or_sig_delimiter(line, trimmed) {
            break;
        }
        let folded = fold_pt_trimmed(trimmed);
        if is_reply_or_forward_header_line(&folded, lines.get(idx + 1).copied()) {
            break;
        }
        if is_signature_line(&folded) {
            break;
        }
        kept.push(trimmed);
    }
    let joined = kept.join("\n");
    let cut = strip_inline_email_noise(&joined);
    cut.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn is_separator_or_sig_delimiter(raw_line: &str, trimmed: &str) -> bool {
    if trimmed == "--" || raw_line.starts_with("-- ") || raw_line.trim_start().starts_with("-- ") {
        return true;
    }
    trimmed.len() >= 5 && trimmed.chars().all(|c| c == '_' || c == '-')
}

fn is_reply_or_forward_header_line(folded: &str, next_line: Option<&str>) -> bool {
    if folded.is_empty() {
        return false;
    }
    if folded.starts_with("-----mensagem original")
        || folded.starts_with("-----original message")
        || folded.starts_with("---------- forwarded message")
        || folded.starts_with("---------- mensagem encaminhada")
        || folded.starts_with("begin forwarded message")
        || folded.starts_with("inicio da mensagem encaminhada")
    {
        return true;
    }
    if (folded.starts_with("em ") && folded.ends_with("escreveu:"))
        || (folded.starts_with("on ") && folded.ends_with("wrote:"))
    {
        return true;
    }
    if folded.starts_with("de:") || folded.starts_with("from:") {
        if folded.contains("enviada em:")
            || folded.contains("enviado em:")
            || folded.contains("sent:")
            || folded.contains("para:")
            || folded.contains("to:")
            || folded.contains("assunto:")
            || folded.contains("subject:")
        {
            return true;
        }
        if let Some(next) = next_line {
            let nf = fold_pt_trimmed(next);
            if nf.starts_with("enviada em:")
                || nf.starts_with("enviado em:")
                || nf.starts_with("sent:")
                || nf.starts_with("para:")
                || nf.starts_with("to:")
                || nf.starts_with("assunto:")
                || nf.starts_with("subject:")
                || nf.starts_with("data:")
                || nf.starts_with("date:")
            {
                return true;
            }
        }
    }
    false
}

fn is_signature_line(folded: &str) -> bool {
    if folded.is_empty() {
        return false;
    }
    if folded.starts_with("enviado do meu")
        || folded.starts_with("enviada do meu")
        || folded.starts_with("sent from my")
        || folded.starts_with("get outlook for")
        || folded.starts_with("obter o outlook")
    {
        return true;
    }
    const SIG_STARTS: &[&str] = &[
        "atenciosamente",
        "att",
        "cordialmente",
        "abracos",
        "abraco",
        "abs",
        "best regards",
        "kind regards",
        "warm regards",
        "regards",
    ];
    SIG_STARTS.iter().any(|s| {
        folded == *s
            || folded
                .strip_prefix(s)
                .is_some_and(|rest| rest.starts_with(',') || rest.starts_with('.'))
    })
}

/// Dobra o texto preservando o índice em bytes no texto original para cada byte do texto dobrado.
fn fold_with_offsets(s: &str) -> (String, Vec<usize>) {
    let mut folded = String::with_capacity(s.len());
    let mut offsets = Vec::with_capacity(s.len());
    for (byte_idx, ch) in s.char_indices() {
        let piece = crate::text_fold::fold_pt(&ch.to_string());
        for b in piece.bytes() {
            folded.push(b as char);
            offsets.push(byte_idx);
        }
    }
    (folded, offsets)
}

fn strip_inline_email_noise(s: &str) -> &str {
    if s.is_empty() {
        return s;
    }
    let (folded, offsets) = fold_with_offsets(s);
    let mut cut_folded = folded.len();

    const INLINE_MARKERS: &[&str] = &[
        "-----mensagem original",
        "-----original message",
        "---------- forwarded message",
        "---------- mensagem encaminhada",
        "begin forwarded message",
        "inicio da mensagem encaminhada",
        " enviado do meu ",
        " enviada do meu ",
        " sent from my ",
        " get outlook for ",
        " obter o outlook ",
        " atenciosamente,",
        " atenciosamente.",
        " att.,",
        " att,",
        " att.",
        " cordialmente,",
        " abracos,",
        " abraco,",
        " best regards,",
        " kind regards,",
        " -- ",
        "_____",
    ];
    for marker in INLINE_MARKERS {
        if let Some(pos) = folded.find(marker) {
            if pos < cut_folded {
                cut_folded = pos;
            }
        }
    }

    // "Em seg., 7 de dez. ... escreveu:" ou "On Mon, Dec 7 ... wrote:" inline em snippets planos.
    for (prefix, suffix) in [(" em ", " escreveu:"), (" on ", " wrote:")] {
        if let Some(end_pos) = folded.find(suffix) {
            if let Some(start_pos) = folded[..end_pos].rfind(prefix) {
                let between = &folded[start_pos..end_pos];
                if (between.chars().any(|c| c.is_ascii_digit()) || between.contains('<'))
                    && start_pos < cut_folded
                {
                    cut_folded = start_pos;
                }
            }
        }
    }

    // Cabeçalhos inline "De: ... Enviada em:" / "From: ... Sent:" em snippets planos.
    for (prefix, second) in [
        (" de: ", " enviada em:"),
        (" de: ", " enviado em:"),
        (" de: ", " para: "),
        (" from: ", " sent:"),
        (" from: ", " to: "),
    ] {
        if let Some(p1) = folded.find(prefix) {
            if folded[p1..].contains(second) && p1 < cut_folded {
                cut_folded = p1;
            }
        }
    }

    // Citação inline ` > ` no meio de um snippet plano.
    if let Some(qpos) = folded.find(" > ") {
        if qpos < cut_folded {
            cut_folded = qpos;
        }
    }

    if cut_folded >= folded.len() {
        s
    } else {
        let orig_byte = offsets.get(cut_folded).copied().unwrap_or(s.len());
        &s[..orig_byte]
    }
}

/// Detecta promessa em prévia de e-mail pessoal enviado após remover citações e assinaturas.
pub fn detect_email(text: &str, ctx: Ctx) -> Option<When> {
    let cleaned = clean_email_text(text);
    detect(&cleaned, ctx)
}

/// Confere se a prévia limpa de um e-mail pessoal enviado promete enviar/entregar algo.
pub fn is_email_send_promise(text: &str) -> bool {
    let cleaned = clean_email_text(text);
    is_send_promise(&cleaned)
}

/// Confere se a prévia limpa de um e-mail pessoal enviado indica conclusão explícita.
pub fn is_email_completion(text: &str) -> bool {
    let cleaned = clean_email_text(text);
    is_completion(&cleaned)
}

/// A frase é uma promessa? E para quando?
pub fn detect(text: &str, ctx: Ctx) -> Option<When> {
    let text = text.trim();
    if text.is_empty() || text.chars().count() > MAX_CHARS || text.contains('?') {
        return None;
    }
    let folded = fold_pt_trimmed(text);
    if folded.starts_with("se ")
        || folded.contains(" se ")
        || NOT_NOW.iter().any(|w| folded.contains(w))
    {
        return None;
    }
    let clauses = split_clauses(&folded);
    let positive: Vec<&str> = clauses
        .iter()
        .copied()
        .filter(|c| has_positive_commit(c))
        .collect();
    if positive.is_empty() {
        return None;
    }
    // Extrai a data primeiro das orações positivas de compromisso para que uma oração negada
    // ("hoje não consigo, te mando amanhã") não polua a extração de data com "hoje".
    for clause in &positive {
        if let Some(when) = extract_when(clause, ctx) {
            return Some(when);
        }
    }
    // Se a data estava em outra oração não negada ("amanhã, te mando o arquivo"), junta as não negadas.
    let non_negated = clauses
        .iter()
        .copied()
        .filter(|c| !has_negation(c))
        .collect::<Vec<_>>()
        .join(" ");
    extract_when(&non_negated, ctx)
}

/// A frase do dono promete enviar/entregar algo (usado para fechar a promessa quando uma mídia
/// posterior é enviada na mesma conversa).
pub fn is_send_promise(text: &str) -> bool {
    let folded = fold_pt_trimmed(text);
    if folded.is_empty() {
        return false;
    }
    split_clauses(&folded)
        .into_iter()
        .any(has_positive_send_commit)
}

/// Uma mensagem posterior do dono indica explicitamente conclusão ("segue", "enviei", "mandei",
/// "pronto", "resolvido"…), sem estar negada na mesma oração ("ainda não enviei") nem ser pergunta.
pub fn is_completion(text: &str) -> bool {
    let text = text.trim();
    if text.is_empty() || text.chars().count() > MAX_CHARS {
        return false;
    }
    let folded = fold_pt_trimmed(text);
    split_clauses(&folded).into_iter().any(|clause| {
        !clause.contains('?')
            && COMPLETION.iter().any(|phrase| {
                find_phrase(clause, phrase).is_some_and(|pos| !negated_before(clause, pos))
            })
    })
}

fn extract_when(folded: &str, ctx: Ctx) -> Option<When> {
    let found = extrai::extract(folded, ctx);
    match found.date {
        Field::Clear(date) => Some(When::Clear(extrai::date_string(date))),
        Field::Ambiguous(why) => Some(When::Missing(why)),
        Field::Absent => match found.time {
            // "te mando às 17h": hoje, a menos que a hora já tenha passado (aí a extração diz ambíguo).
            Field::Clear(time) => {
                let (y, m, d, h, min) = crate::tasks::model::local_parts_at(ctx.now_ms, ctx.zone);
                if time <= (h, min) {
                    return Some(When::Missing("horario_passou"));
                }
                Some(When::Clear(extrai::date_string((y, m, d))))
            }
            Field::Ambiguous(why) => Some(When::Missing(why)),
            Field::Absent if VAGUE.iter().any(|w| folded.contains(w)) => {
                Some(When::Missing("vaga"))
            }
            Field::Absent => None,
        },
    }
}

/// Palavras alfabéticas com seus deslocamentos `(start, end, word)` em `s`.
fn words_with_spans(s: &str) -> Vec<(usize, usize, &str)> {
    let mut out = Vec::new();
    let mut start: Option<usize> = None;
    for (idx, ch) in s.char_indices() {
        if ch.is_alphabetic() {
            if start.is_none() {
                start = Some(idx);
            }
        } else if let Some(st) = start.take() {
            out.push((st, idx, &s[st..idx]));
        }
    }
    if let Some(st) = start {
        out.push((st, s.len(), &s[st..]));
    }
    out
}

/// Divide um texto já dobrado (`fold_pt`) em orações por pontuação e conjunções adversativas
/// ("mas", "porem", "so que"…), preservando palavras hifenizadas e horários `HH:MM`.
fn split_clauses(folded: &str) -> Vec<&str> {
    let mut out = Vec::new();
    for piece in folded.split([',', '.', ';', '!', '\n', '\r', '—', '–']) {
        for sub in piece.split(" - ") {
            split_on_contrast(sub, &mut out);
        }
    }
    out
}

fn split_on_contrast<'a>(piece: &'a str, out: &mut Vec<&'a str>) {
    let words = words_with_spans(piece);
    let mut seg_start = 0;
    let mut i = 0;
    while i < words.len() {
        let (st, en, w) = words[i];
        if CONTRAST_WORDS.contains(&w) {
            let left = piece[seg_start..st].trim();
            if !left.is_empty() {
                out.push(left);
            }
            seg_start = en;
            i += 1;
            continue;
        }
        if w == "so" {
            if let Some(&(nst, nen, nw)) = words.get(i + 1) {
                if nw == "que" && piece[en..nst].chars().all(char::is_whitespace) {
                    let left = piece[seg_start..st].trim();
                    if !left.is_empty() {
                        out.push(left);
                    }
                    seg_start = nen;
                    i += 2;
                    continue;
                }
            }
        }
        i += 1;
    }
    let tail = piece[seg_start..].trim();
    if !tail.is_empty() {
        out.push(tail);
    }
}

/// Acha `phrase` em `clause` respeitando fronteiras de palavra nas duas pontas.
fn find_phrase(clause: &str, phrase: &str) -> Option<usize> {
    let mut offset = 0;
    while let Some(rel) = clause[offset..].find(phrase) {
        let start = offset + rel;
        let end = start + phrase.len();
        let left_ok = clause[..start]
            .chars()
            .next_back()
            .is_none_or(|c| !c.is_alphabetic());
        let right_ok = clause[end..]
            .chars()
            .next()
            .is_none_or(|c| !c.is_alphabetic());
        if left_ok && right_ok {
            return Some(start);
        }
        offset = start + clause[start..].chars().next().map_or(1, char::len_utf8);
    }
    None
}

fn has_negation(clause: &str) -> bool {
    words_with_spans(clause)
        .into_iter()
        .any(|(_, _, w)| NEGATIONS.contains(&w))
}

fn negated_before(clause: &str, pos: usize) -> bool {
    words_with_spans(clause)
        .into_iter()
        .any(|(st, _, w)| st < pos && NEGATIONS.contains(&w))
}

fn has_positive_commit(clause: &str) -> bool {
    let commit_hit = COMMIT
        .iter()
        .any(|w| find_phrase(clause, w).is_some_and(|pos| !negated_before(clause, pos)));
    commit_hit || bare_verb_pos(clause).is_some_and(|pos| !negated_before(clause, pos))
}

fn has_positive_send_commit(clause: &str) -> bool {
    let send_hit = SEND_COMMIT
        .iter()
        .any(|w| find_phrase(clause, w).is_some_and(|pos| !negated_before(clause, pos)));
    send_hit || bare_send_verb_pos(clause).is_some_and(|pos| !negated_before(clause, pos))
}

/// "mando", "envio", "retorno", "encaminho"... no começo de uma oração curta ("mando sexta", "envio amanhã").
fn bare_verb_pos(folded: &str) -> Option<usize> {
    let (st, _, first) = words_with_spans(folded).into_iter().next()?;
    matches!(
        first,
        "mando"
            | "envio"
            | "retorno"
            | "entrego"
            | "resolvo"
            | "aviso"
            | "ligo"
            | "encaminho"
            | "respondo"
            | "confirmo"
            | "devolvo"
            | "verifico"
    )
    .then_some(st)
}

fn bare_send_verb_pos(folded: &str) -> Option<usize> {
    let (st, _, first) = words_with_spans(folded).into_iter().next()?;
    matches!(
        first,
        "mando" | "envio" | "entrego" | "encaminho" | "devolvo"
    )
    .then_some(st)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::proativo::dose::tests::{FakeClock, ZONE};
    use crate::proativo::dose::Clock;

    // Quarta-feira, 2 de dezembro de 2026, 10h em São Paulo.
    fn ctx(clock: &FakeClock) -> Ctx<'static> {
        Ctx {
            now_ms: clock.now_ms(),
            zone: ZONE,
        }
    }

    fn wed() -> FakeClock {
        FakeClock::at(2026, 12, 2, 10, 0)
    }

    #[test]
    fn fifteen_synthetic_phrases_promise_not_promise_and_ambiguous() {
        let clock = wed();
        let c = ctx(&clock);
        let clear =
            |s: &str, date: &str| assert_eq!(detect(s, c), Some(When::Clear(date.into())), "{s}");
        let missing = |s: &str| {
            assert!(
                matches!(detect(s, c), Some(When::Missing(_))),
                "{s}: {:?}",
                detect(s, c)
            )
        };
        let none = |s: &str| assert_eq!(detect(s, c), None, "{s}");

        // Promessas com data clara (6).
        clear("te mando amanhã", "2026-12-03");
        clear("Vejo isso amanhã de manhã", "2026-12-03");
        clear("te envio o contrato dia 10", "2026-12-10");
        clear("te retorno hoje às 17h", "2026-12-02");
        clear("mando a proposta na terça 15h", "2026-12-08");
        clear("vou te passar o valor dia 15/12", "2026-12-15");
        // Data ambígua ou vaga: o dono preenche (3).
        missing("te mando sexta");
        missing("te respondo depois");
        missing("vou ver isso mais tarde");
        // Não são promessa (6).
        none("me manda amanhã por favor");
        none("você manda sexta?");
        none("ontem te mandei o arquivo");
        none("a reunião é amanhã às 15h");
        none("bom dia, tudo bem?");
        none("ele disse que manda sexta");
    }

    #[test]
    fn a_conditional_a_past_and_a_phrase_with_no_date_are_not_promises() {
        let clock = wed();
        let c = ctx(&clock);
        assert_eq!(detect("se der eu te mando amanhã", c), None);
        assert_eq!(
            detect("te mando o arquivo", c),
            None,
            "sem nenhuma data nem palavra vaga"
        );
        assert_eq!(detect("", c), None);
        assert_eq!(
            detect(&"te mando amanhã ".repeat(60), c),
            None,
            "frase longa demais"
        );
    }

    #[test]
    fn a_time_without_a_day_means_today_and_a_past_hour_is_left_to_the_owner() {
        let clock = wed();
        let c = ctx(&clock);
        assert_eq!(
            detect("te mando às 17h", c),
            Some(When::Clear("2026-12-02".into()))
        );
        assert!(
            matches!(detect("te mando às 8h", c), Some(When::Missing(_))),
            "8h de hoje já passou"
        );
    }

    #[test]
    fn negated_commitments_are_not_promises() {
        let clock = wed();
        let c = ctx(&clock);
        for phrase in [
            "não vou te mandar amanhã",
            "amanhã não te envio o contrato",
            "nunca vou te passar isso dia 10",
            "jamais te retorno depois",
            "nem te mando amanhã",
            "eu não prometo nada para amanhã",
            "não mando amanhã",
            "hoje não envio o arquivo",
            "não fico de te avisar amanhã",
            "não vou resolver isso hoje às 17h",
            "não te ligo sexta",
            "tampouco te envio amanhã",
        ] {
            assert_eq!(detect(phrase, c), None, "negada passou: {phrase}");
        }
    }

    #[test]
    fn compound_messages_with_a_negated_clause_and_a_positive_clause_still_commit() {
        let clock = wed();
        let c = ctx(&clock);
        assert_eq!(
            detect("hoje não consigo, te mando amanhã", c),
            Some(When::Clear("2026-12-03".into()))
        );
        assert_eq!(
            detect("não mando hoje, mas te envio amanhã", c),
            Some(When::Clear("2026-12-03".into()))
        );
        assert_eq!(
            detect("não mando hoje mas envio amanhã", c),
            Some(When::Clear("2026-12-03".into()))
        );
        assert_eq!(
            detect("hoje não dá; envio amanhã", c),
            Some(When::Clear("2026-12-03".into()))
        );
        assert_eq!(
            detect("não consigo ver hoje. vejo isso amanhã", c),
            Some(When::Clear("2026-12-03".into()))
        );
        assert_eq!(
            detect("não consigo hoje, porém te passo dia 10", c),
            Some(When::Clear("2026-12-10".into()))
        );
        assert_eq!(
            detect("hoje não consigo, só que te envio amanhã", c),
            Some(When::Clear("2026-12-03".into()))
        );
        assert!(
            matches!(
                detect("hoje não consigo, te respondo depois", c),
                Some(When::Missing("vaga"))
            ),
            "cláusula positiva vaga deve virar Missing"
        );
        assert_eq!(
            detect("amanhã, te mando o contrato", c),
            Some(When::Clear("2026-12-03".into())),
            "data em outra cláusula não negada ainda vale"
        );
        assert_eq!(
            detect("hoje não consigo, te mando o arquivo", c),
            None,
            "data só na cláusula negada não vale para a cláusula positiva"
        );
    }

    #[test]
    fn send_promise_and_completion_helpers_distinguish_fulfillment_from_small_talk() {
        assert!(is_send_promise("te envio o contrato dia 10"));
        assert!(is_send_promise("hoje não consigo, te mando amanhã"));
        assert!(is_send_promise("mando a proposta sexta"));
        assert!(!is_send_promise("te ligo amanhã"));
        assert!(!is_send_promise("vejo isso amanhã"));
        assert!(!is_send_promise("não vou te mandar amanhã"));

        for done in [
            "Segue o contrato em anexo",
            "já enviei por e-mail",
            "mandei agora!",
            "Pronto, tudo certo",
            "resolvido!",
            "segue o arquivo, chegou?",
            "não mandei ontem, mas enviei agora",
        ] {
            assert!(is_completion(done), "deveria concluir: {done}");
        }
        for not_done in [
            "bom dia, tudo bem?",
            "beleza, combinado",
            "você consegue ver isso?",
            "ainda não enviei",
            "não mandei ainda",
            "ainda não está pronto",
            "já está pronto?",
            "ok, obrigado",
        ] {
            assert!(!is_completion(not_done), "não deveria concluir: {not_done}");
        }
    }

    #[test]
    fn email_cleaner_strips_quotes_forwards_and_signatures_before_detecting() {
        let clock = wed();
        let c = ctx(&clock);

        // Promessa educada em e-mail com assinatura e bloco citado que tem outra data.
        let with_quote = "Olá Ana,\n\nEncaminharei o contrato revisado amanhã.\n\nAtenciosamente,\nRafael\n\nEm seg., 1 de dez. de 2026 às 09:00, Ana <ana@sintetico.test> escreveu:\n> Te mando sexta o rascunho.";
        assert_eq!(
            detect_email(with_quote, c),
            Some(When::Clear("2026-12-03".into()))
        );
        assert!(is_email_send_promise(with_quote));

        // Snippet plano (como o Gmail/Graph devolvem) com citação inline: só o texto novo conta.
        let quoted_only = "Obrigado pelo retorno! Em ter., 1 de dez. de 2026 às 14:00, Ana <ana@sintetico.test> escreveu: Te envio o contrato amanhã.";
        assert_eq!(
            detect_email(quoted_only, c),
            None,
            "promessa dentro da resposta citada não deve disparar"
        );

        let forwarded_only = "Para seu conhecimento. ---------- Forwarded message --------- From: Ana <ana@sintetico.test> Enviarei o contrato amanhã.";
        assert_eq!(
            detect_email(forwarded_only, c),
            None,
            "promessa dentro de mensagem encaminhada não deve disparar"
        );

        // Assinatura com data ou frase não polui a detecção.
        let sig_inline = "Fico de retornar depois. Atenciosamente, Rafael -- Enviado do meu iPhone";
        assert!(matches!(
            detect_email(sig_inline, c),
            Some(When::Missing("vaga"))
        ));

        // Conclusão no texto novo fecha; conclusão só na citação não fecha.
        assert!(is_email_completion(
            "Segue em anexo o documento.\n\nAtenciosamente,\nRafael\n> ainda não enviei"
        ));
        assert!(!is_email_completion(
            "Combinado, falamos depois.\n\nOn Tue, Dec 1, 2026 at 10:00 AM Ana wrote:\n> Segue o arquivo em anexo"
        ));
    }

    #[test]
    fn polite_email_commitments_respect_negation_question_conditional_and_past_guards() {
        let clock = wed();
        let c = ctx(&clock);

        assert_eq!(
            detect_email("Olá, vou encaminhar o relatório amanhã.", c),
            Some(When::Clear("2026-12-03".into()))
        );
        assert_eq!(
            detect_email("Conforme conversamos, envio a proposta dia 10.", c),
            Some(When::Clear("2026-12-10".into()))
        );
        assert_eq!(
            detect_email("Retornarei hoje às 17h com a confirmação.", c),
            Some(When::Clear("2026-12-02".into()))
        );
        assert!(matches!(
            detect_email("Fico de verificar em breve.", c),
            Some(When::Missing("vaga"))
        ));
        assert!(is_email_send_promise("Vou encaminhar o contrato amanhã."));
        assert!(is_email_send_promise("Enviarei o anexo dia 10."));
        assert!(!is_email_send_promise("Retornarei amanhã por telefone."));

        // Guardas preservadas para frases educadas.
        for rejected in [
            "Não enviarei o contrato amanhã.",
            "Não vou encaminhar o arquivo dia 10.",
            "Enviarei o contrato amanhã?",
            "Se der, encaminharei a proposta amanhã.",
            "Ontem enviei o documento e retornarei se precisar.",
        ] {
            assert_eq!(
                detect_email(rejected, c),
                None,
                "não deveria detectar: {rejected}"
            );
        }
    }

    #[test]
    fn this_file_never_writes_to_the_log() {
        let src = include_str!("promessa.rs");
        let code = src.split("#[cfg(test)]").next().unwrap();
        assert!(
            !code.contains("log::line")
                && !code.contains("println!")
                && !code.contains("eprintln!")
        );
    }
}
