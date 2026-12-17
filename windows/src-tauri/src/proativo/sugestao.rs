// As regras de sugestão (J6.3, D22, D28): só sobre WhatsApp, e-mail e agenda; por regra e em memória.
// Sugestão nunca grava nada: vira um cartão que o dono dispensa ou segue.
//
// - "Você responde isso toda semana": o dono mandou a mesma resposta em 3 semanas diferentes.
// - "Isso virou compromisso, crio?": vem das propostas de evento da J4 (conversa ou assunto de
//   e-mail), que o `motor` recebe prontas; o cartão leva à página Agenda.
//
// O modelo não é usado. Se um dia fizer falta, o caminho é o de `whatsapp/resposta.rs`, com o
// texto dentro de `<conversa_whatsapp>` como dado, e valem as regras de cota da J6.5.

use std::collections::{BTreeMap, BTreeSet};

use crate::text_fold::fold_pt_trimmed;

/// Respostas curtas ("ok", "obrigado") não contam: ninguém "responde isso toda semana".
pub const MIN_CHARS: usize = 20;
/// Em quantas semanas diferentes a mesma resposta precisa aparecer.
pub const MIN_WEEKS: usize = 3;
/// Só as últimas semanas contam.
pub const WINDOW_WEEKS: i64 = 8;
const DAY_MS: i64 = 86_400_000;

/// Uma mensagem do dono: conversa (id opaco do cartão), id da mensagem, instante e texto.
pub struct Mine<'a> {
    pub chat_id: &'a str,
    pub msg_id: &'a str,
    pub ts: i64,
    pub text: &'a str,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Repeat {
    /// Chave estável da sugestão (hash do texto normalizado).
    pub key: String,
    /// A ocorrência mais nova, para mostrar a frase na tela do Hub.
    pub chat_id: String,
    pub msg_id: String,
    pub weeks: usize,
}

/// A semana (de segunda a domingo) de um instante, contada desde 1970.
pub fn week_of(ts: i64) -> i64 {
    (ts.div_euclid(DAY_MS) + 3).div_euclid(7)
}

fn normalize(text: &str) -> String {
    fold_pt_trimmed(text)
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn hash_key(normalized: &str) -> String {
    let digest = ring::digest::digest(&ring::digest::SHA256, normalized.as_bytes());
    let hex: String = digest.as_ref()[..8]
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    format!("rot-{hex}")
}

/// As respostas do dono que se repetem em `MIN_WEEKS` semanas diferentes das últimas `WINDOW_WEEKS`.
pub fn repeated(messages: &[Mine], now_ms: i64) -> Vec<Repeat> {
    let this_week = week_of(now_ms);
    let mut by_text: BTreeMap<String, (BTreeSet<i64>, i64, String, String)> = BTreeMap::new();
    for m in messages {
        let week = week_of(m.ts);
        if m.ts > now_ms || this_week - week >= WINDOW_WEEKS {
            continue;
        }
        let text = normalize(m.text);
        if text.chars().count() < MIN_CHARS || text.starts_with('[') {
            continue;
        }
        let entry = by_text
            .entry(text)
            .or_insert_with(|| (BTreeSet::new(), i64::MIN, String::new(), String::new()));
        entry.0.insert(week);
        if m.ts > entry.1 {
            entry.1 = m.ts;
            entry.2 = m.chat_id.to_string();
            entry.3 = m.msg_id.to_string();
        }
    }
    by_text
        .into_iter()
        .filter(|(_, (weeks, ..))| weeks.len() >= MIN_WEEKS)
        .map(|(text, (weeks, _, chat_id, msg_id))| Repeat {
            key: hash_key(&text),
            chat_id,
            msg_id,
            weeks: weeks.len(),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: i64 = 1_800_000_000_000; // uma data qualquer de 2027
    const WEEK: i64 = 7 * DAY_MS;
    const SAME: &str = "Bom dia! Segue o link da reunião semanal.";

    fn m<'a>(id: &'a str, ts: i64, text: &'a str) -> Mine<'a> {
        Mine {
            chat_id: "c1",
            msg_id: id,
            ts,
            text,
        }
    }

    #[test]
    fn the_same_answer_in_three_different_weeks_is_a_repetition() {
        let msgs = [
            m("a", NOW - 3 * WEEK, SAME),
            m(
                "b",
                NOW - 2 * WEEK,
                "bom dia!  segue o LINK da reuniao semanal.",
            ),
            m("c", NOW - WEEK, SAME),
        ];
        let found = repeated(&msgs, NOW);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].weeks, 3);
        assert_eq!(found[0].msg_id, "c", "a ocorrência mais nova");
        assert!(found[0].key.starts_with("rot-"));
    }

    #[test]
    fn two_weeks_one_week_with_many_copies_short_and_old_ones_do_not_count() {
        let two = [m("a", NOW - 2 * WEEK, SAME), m("b", NOW - WEEK, SAME)];
        assert!(repeated(&two, NOW).is_empty());
        let same_week = [
            m("a", NOW - 3 * DAY_MS, SAME),
            m("b", NOW - 2 * DAY_MS, SAME),
            m("c", NOW - DAY_MS, SAME),
        ];
        assert!(
            repeated(&same_week, NOW).is_empty(),
            "três vezes na mesma semana não é toda semana"
        );
        let short = [
            m("a", NOW - 3 * WEEK, "ok, valeu"),
            m("b", NOW - 2 * WEEK, "ok, valeu"),
            m("c", NOW - WEEK, "ok, valeu"),
        ];
        assert!(repeated(&short, NOW).is_empty());
        let old = [
            m("a", NOW - 20 * WEEK, SAME),
            m("b", NOW - 19 * WEEK, SAME),
            m("c", NOW - 18 * WEEK, SAME),
        ];
        assert!(repeated(&old, NOW).is_empty());
        let media = [
            m("a", NOW - 3 * WEEK, "[imagem] enviada agora"),
            m("b", NOW - 2 * WEEK, "[imagem] enviada agora"),
            m("c", NOW - WEEK, "[imagem] enviada agora"),
        ];
        assert!(
            repeated(&media, NOW).is_empty(),
            "rótulo de mídia não é resposta"
        );
    }

    #[test]
    fn weeks_run_from_monday_to_sunday() {
        // 2026-12-06 é domingo e 2026-12-07 é segunda (dias desde 1970: 20_793 e 20_794).
        assert_eq!(
            week_of(20_793 * DAY_MS),
            week_of(20_787 * DAY_MS),
            "domingo e a segunda anterior"
        );
        assert_eq!(
            week_of(20_794 * DAY_MS),
            week_of(20_793 * DAY_MS) + 1,
            "segunda abre a semana seguinte"
        );
    }
}
