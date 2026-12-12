// As propostas de evento (J4.2, J4.6, D32): uma mensagem do WhatsApp pessoal, um assunto de e-mail
// da conta pessoal ou uma frase do Anotador com data e hora vira o cartão de uma proposta. Aqui só
// se **propõe**: monta o cartão a partir da extração (`extrai.rs`), nunca cria nada (isso é só de
// `criar.rs`, depois do clique).
//
// - Data ou hora ambígua nunca vem preenchida: o campo fica em branco, com o motivo, e o dono
//   preenche. Só o que a extração deu como claro entra no cartão.
// - Uma mensagem solta só vira proposta quando fala de um compromisso (reunião, consulta, almoço…) e
//   traz data ou hora; mensagem sem isso, ou com data que já passou, não aparece. O botão do Anotador
//   não pede essa palavra: o dono já escolheu a frase.
// - Do e-mail só o **assunto** entra (a triagem não guarda o corpo): "Reunião terça 15h" funciona,
//   um horário só no corpo da mensagem não é visto. Nenhum corpo é lido para isso.
// - O modelo (a J2) não é usado: a extração por regra cobre o que dá, e o que não dá fica para o dono.
//
// Privacidade (D2, D24): o texto de origem só vive na memória e na janela do Hub (um trecho curto
// no cartão para o dono conferir); nada vai a log. O id da proposta é um hash da origem.

use serde::Serialize;

use super::extrai::{self, Ctx, Extraction, Field};
use crate::tasks::model::utc_ms_from_local;

pub const ORIGIN_WHATSAPP: &str = "whatsapp";
pub const ORIGIN_EMAIL: &str = "email";
pub const ORIGIN_NOTE: &str = "nota";

/// O trecho de origem mostrado no cartão: no máximo tantos caracteres.
const EXCERPT_CHARS: usize = 200;
/// No máximo tantas propostas de uma mesma conversa.
const PER_CHAT: usize = 2;
/// No máximo tantas propostas na lista.
const MAX_LIST: usize = 20;
/// Duração padrão de um evento proposto, em minutos.
pub const DEFAULT_DURATION: i64 = 60;

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ZoneView {
    pub name: String,
    pub label: String,
}

/// O cartão de uma proposta, como a página o recebe.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Proposal {
    pub id: String,
    pub token: String,
    pub origin: &'static str,
    /// Quem falou: o nome da conversa ou o remetente; vazio no Anotador.
    pub from: String,
    pub excerpt: String,
    pub title: String,
    /// `aaaa-mm-dd`, só quando a extração deu como clara.
    pub date: Option<String>,
    /// `hh:mm`, só quando clara.
    pub time: Option<String>,
    /// Por que a data (ou a hora) ficou para o dono: um código curto que a página traduz.
    pub date_note: Option<&'static str>,
    pub time_note: Option<&'static str>,
    pub duration_min: i64,
    /// O fuso dito no texto, quando há; data e hora valem nele.
    pub zone: Option<ZoneView>,
    /// O início em UTC (ms), quando data e hora são claras: a página mostra no horário do dono.
    pub start_ms: Option<i64>,
    /// Data e hora claras: o cartão vem pronto para o clique.
    pub complete: bool,
    /// Hora (ms) da mensagem de origem.
    pub ts: i64,
}

fn note_of<T>(field: &Field<T>) -> Option<&'static str> {
    match field {
        Field::Ambiguous(why) => Some(*why),
        _ => None,
    }
}

fn excerpt(text: &str) -> String {
    let one_line: String = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if one_line.chars().count() <= EXCERPT_CHARS {
        one_line
    } else {
        format!(
            "{}…",
            one_line.chars().take(EXCERPT_CHARS).collect::<String>()
        )
    }
}

fn duration_of(e: &Extraction) -> i64 {
    match (e.time.clear(), e.end_time) {
        (Some(&(sh, sm)), Some((eh, em))) => {
            let minutes = (eh * 60 + em) - (sh * 60 + sm);
            if (5..=480).contains(&minutes) {
                minutes
            } else {
                DEFAULT_DURATION
            }
        }
        _ => DEFAULT_DURATION,
    }
}

/// O cartão a partir da extração. `id` e `token` vêm de quem chama.
pub fn build(
    id: String,
    token: String,
    origin: &'static str,
    from: &str,
    text: &str,
    ts: i64,
    ctx: Ctx,
) -> Proposal {
    let e = extrai::extract(text, ctx);
    let zone_name = e.zone.as_ref().map_or(ctx.zone, |z| z.name.as_str());
    let start_ms = match (e.date.clear(), e.time.clear()) {
        (Some(&(y, m, d)), Some(&(h, mi))) => Some(utc_ms_from_local(y, m, d, h, mi, zone_name)),
        _ => None,
    };
    Proposal {
        id,
        token,
        origin,
        from: from.to_string(),
        excerpt: excerpt(text),
        title: e.title.clone(),
        date: e.date.clear().map(|d| extrai::date_string(*d)),
        time: e.time.clear().map(|t| extrai::time_string(*t)),
        date_note: note_of(&e.date),
        time_note: note_of(&e.time),
        duration_min: duration_of(&e),
        zone: e.zone.as_ref().map(|z| ZoneView {
            name: z.name.clone(),
            label: z.label.clone(),
        }),
        start_ms,
        complete: e.complete(),
        ts,
    }
}

/// Uma mensagem de uma conversa ou um assunto de e-mail a examinar.
#[derive(Clone, Debug)]
pub struct Candidate {
    /// Identifica a origem (conversa + mensagem, ou a mensagem de e-mail); só vira hash.
    pub seed: String,
    /// A conversa (para o limite por conversa).
    pub group: String,
    pub origin: &'static str,
    pub from: String,
    pub text: String,
    pub ts: i64,
}

/// O id público da proposta: `ev-` + 8 bytes do SHA-256 da origem, nunca o número ou o EntryID.
pub fn proposal_id(seed: &str) -> String {
    let digest = ring::digest::digest(&ring::digest::SHA256, seed.as_bytes());
    let hex: String = digest.as_ref()[..8]
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    format!("ev-{hex}")
}

/// O texto vale uma proposta? Fala de um compromisso, traz data ou hora, e o que traz não ficou no passado.
pub fn worth_proposing(e: &Extraction) -> bool {
    let past = matches!(e.date, Field::Ambiguous("data_passada"))
        || matches!(e.time, Field::Ambiguous("horario_passou"));
    e.intent && !past && !(e.date.is_absent() && e.time.is_absent())
}

/// As propostas da lista: das mensagens mais novas para as mais antigas, no máximo 2 por conversa e
/// 20 no total, sem as que o dono já tratou (`is_done`) e com o token de uso único de cada uma.
pub fn scan(
    candidates: &[Candidate],
    ctx: Ctx,
    is_done: &dyn Fn(&str) -> bool,
    mut token_for: impl FnMut(&str) -> String,
) -> Vec<Proposal> {
    let mut sorted: Vec<&Candidate> = candidates.iter().collect();
    sorted.sort_by_key(|a| std::cmp::Reverse(a.ts));
    let mut per_group: std::collections::HashMap<&str, usize> = std::collections::HashMap::new();
    let mut out = Vec::new();
    for c in sorted {
        let id = proposal_id(&c.seed);
        if is_done(&id) || !worth_proposing(&extrai::extract(&c.text, ctx)) {
            continue;
        }
        let n = per_group.entry(c.group.as_str()).or_default();
        if *n >= PER_CHAT {
            continue;
        }
        *n += 1;
        let token = token_for(&id);
        out.push(build(id, token, c.origin, &c.from, &c.text, c.ts, ctx));
        if out.len() >= MAX_LIST {
            break;
        }
    }
    out
}

/// O texto tem algo de data ou de hora (claro ou não)? É o que decide se o Anotador mostra "Virar evento".
pub fn has_date_or_time(text: &str, ctx: Ctx) -> bool {
    let e = extrai::extract(text, ctx);
    !(e.date.is_absent() && e.time.is_absent())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tasks::model::TODO_TIME_ZONE as Z;

    fn ctx() -> Ctx<'static> {
        // Sábado, 5/12/2026, 10:00.
        Ctx {
            now_ms: utc_ms_from_local(2026, 12, 5, 10, 0, Z),
            zone: Z,
        }
    }

    fn cand(seed: &str, group: &str, text: &str, ts: i64) -> Candidate {
        Candidate {
            seed: seed.into(),
            group: group.into(),
            origin: ORIGIN_WHATSAPP,
            from: "Ana Sintética".into(),
            text: text.into(),
            ts,
        }
    }

    #[test]
    fn a_clear_message_becomes_a_filled_card() {
        let p = build(
            "ev-1".into(),
            "tok".into(),
            ORIGIN_WHATSAPP,
            "Ana",
            "Podemos fazer a reunião terça 15h?",
            7,
            ctx(),
        );
        assert_eq!(
            (p.date.as_deref(), p.time.as_deref()),
            (Some("2026-12-08"), Some("15:00"))
        );
        assert!(p.complete && p.date_note.is_none() && p.time_note.is_none());
        assert_eq!(p.start_ms, Some(utc_ms_from_local(2026, 12, 8, 15, 0, Z)));
        assert_eq!(p.duration_min, 60);
        let range = build(
            "ev-2".into(),
            "t".into(),
            ORIGIN_NOTE,
            "",
            "workshop amanhã das 14h às 15h30",
            0,
            ctx(),
        );
        assert_eq!(range.duration_min, 90);
    }

    #[test]
    fn an_ambiguous_message_leaves_the_fields_for_the_owner() {
        // "sexta" sem semana e sem hora; só "de tarde".
        let p = build(
            "ev-1".into(),
            "t".into(),
            ORIGIN_WHATSAPP,
            "Ana",
            "vamos marcar a reunião sexta de tarde",
            0,
            ctx(),
        );
        assert_eq!((p.date.clone(), p.time.clone()), (None, None));
        assert_eq!(
            (p.date_note, p.time_note),
            (Some("semana"), Some("periodo"))
        );
        assert!(!p.complete && p.start_ms.is_none());
    }

    #[test]
    fn a_different_zone_shows_the_event_zone_and_the_owner_start() {
        let p = build(
            "ev-1".into(),
            "t".into(),
            ORIGIN_EMAIL,
            "Remetente",
            "Reunião terça 15h UTC",
            0,
            ctx(),
        );
        assert_eq!(p.zone.as_ref().map(|z| z.name.as_str()), Some("UTC"));
        // 15h UTC = 12h no fuso do dono.
        assert_eq!(p.start_ms, Some(utc_ms_from_local(2026, 12, 8, 12, 0, Z)));
        assert_eq!(p.time.as_deref(), Some("15:00"));
    }

    #[test]
    fn scan_keeps_only_commitments_with_a_date_not_in_the_past() {
        let list = vec![
            cand("a", "c1", "Bom dia! Tudo bem?", 1),
            cand("b", "c1", "reunião terça 15h", 2),
            cand("c", "c1", "almoço amanhã meio-dia", 3),
            cand("d", "c1", "consulta quinta às 9h", 4),
            cand("e", "c2", "meu aniversário é dia 20", 5),
            cand("f", "c2", "reunião 01/12 às 14h", 6),
            cand("g", "c3", "vamos marcar a reunião sexta", 7),
        ];
        let mut issued = 0;
        let found = scan(&list, ctx(), &|_| false, |id| {
            issued += 1;
            format!("tok-{id}")
        });
        let seeds: Vec<String> = found.iter().map(|p| p.id.clone()).collect();
        // Sem intenção ("bom dia", aniversário) e com data passada saem; no máximo 2 por conversa (d e c; b fica de fora).
        assert_eq!(
            seeds,
            vec![proposal_id("g"), proposal_id("d"), proposal_id("c")]
        );
        assert_eq!(issued, 3);
        // A de "sexta" aparece como proposta incompleta, para o dono preencher.
        assert!(!found[0].complete);
        // O que o dono já tratou não volta.
        let handled = proposal_id("g");
        let again = scan(&list, ctx(), &|id| id == handled, |_| "t".into());
        assert!(again.iter().all(|p| p.id != handled));
    }

    #[test]
    fn date_or_time_detection_for_the_notebook_button() {
        assert!(has_date_or_time(
            "reunião com o contador dia 3 às 14h",
            ctx()
        ));
        assert!(has_date_or_time("depois a gente vê de tarde", ctx()));
        assert!(!has_date_or_time("preciso comprar café", ctx()));
        assert!(proposal_id("x").starts_with("ev-") && proposal_id("x").len() == 19);
    }

    #[test]
    fn excerpts_are_short_one_liners() {
        let long = "palavra ".repeat(80);
        let p = build(
            "ev-1".into(),
            "t".into(),
            ORIGIN_NOTE,
            "",
            &format!("{long}\nreunião amanhã 10h"),
            0,
            ctx(),
        );
        assert!(p.excerpt.chars().count() <= EXCERPT_CHARS + 1 && !p.excerpt.contains('\n'));
    }
}
