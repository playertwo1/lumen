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
use crate::tasks::model::fold_pt;

/// A frase mais longa que se examina (promessa é frase curta).
const MAX_CHARS: usize = 400;

/// Verbos de compromisso, em primeira pessoa e sem acento.
const COMMIT: [&str; 29] = [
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
    "fico de te",
    "prometo",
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

/// A frase é uma promessa? E para quando?
pub fn detect(text: &str, ctx: Ctx) -> Option<When> {
    let text = text.trim();
    if text.is_empty() || text.chars().count() > MAX_CHARS || text.contains('?') {
        return None;
    }
    let folded = fold_pt(text);
    if folded.starts_with("se ")
        || folded.contains(" se ")
        || NOT_NOW.iter().any(|w| folded.contains(w))
    {
        return None;
    }
    if !COMMIT.iter().any(|w| folded.contains(w)) && !bare_verb(&folded) {
        return None;
    }
    let found = extrai::extract(text, ctx);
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

/// "mando", "envio", "retorno" no começo de uma oração curta ("mando sexta", "envio amanhã").
fn bare_verb(folded: &str) -> bool {
    let first = folded
        .split(|c: char| !c.is_alphabetic())
        .find(|w| !w.is_empty())
        .unwrap_or("");
    matches!(
        first,
        "mando" | "envio" | "retorno" | "entrego" | "resolvo" | "aviso" | "ligo"
    )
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
