// Os dados do Orbit (J5.2): a leitura do JSON de `list_follow_ups`, a coluna de cada cartão e o
// compromisso da agenda. Parte pura, sem rede e sem estado.
//
// O texto de pendência e o nome de cliente são de terceiros e do trabalho (D2, D24, D31): vão só
// para a janela do Hub, entram na tela como texto e nunca são logados.

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::agenda::fontes::{AgendaEvent, SOURCE_ORBIT};
use crate::tasks::model::{
    civil_from_days, days_from_civil, parse_date, parse_time, utc_ms_from_local, TODO_TIME_ZONE,
};

/// O prefixo do id de cartão do Orbit; os de conversa são só hexadecimal e os de e-mail são `mail-`.
pub const ID_PREFIX: &str = "orbit-";
/// Duração padrão de um compromisso com hora e sem duração (a mesma do Orbit).
const DEFAULT_MINUTES: i64 = 30;
/// Concluídas há mais que isso saem da coluna "Feito".
pub const DONE_DAYS: i64 = 7;
/// No máximo tantos cartões por coluna.
const MAX_PER_COLUMN: usize = 50;

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Calendar {
    pub time: Option<String>,
    pub duration_min: Option<i64>,
}

/// Uma pendência do Orbit, como `list_follow_ups` a devolve (só os campos de que o Lumen precisa).
#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    pub id: i64,
    /// A versão do item (O1 do Orbit). Sem ela o item é só de leitura.
    #[serde(default)]
    pub revision: i64,
    pub client_id: Option<String>,
    pub client_name: Option<String>,
    pub action: String,
    pub due_on: Option<String>,
    pub due_time: Option<String>,
    pub priority: Option<String>,
    pub status: String,
    #[serde(default)]
    pub overdue: bool,
    #[serde(default)]
    pub days_overdue: i64,
    pub closed_at: Option<String>,
    pub calendar: Option<Calendar>,
}

/// O que o Lumen entende de `list_follow_ups`: um item malformado é ignorado, não derruba a leitura.
pub fn parse_items(text: &str) -> Option<Vec<Item>> {
    let value: Value = serde_json::from_str(text).ok()?;
    let list = value.as_array()?;
    Some(
        list.iter()
            .filter_map(|v| serde_json::from_value::<Item>(v.clone()).ok())
            .filter(|i| i.id > 0)
            .collect(),
    )
}

pub fn card_id(orbit_id: i64) -> String {
    format!("{ID_PREFIX}{orbit_id}")
}

/// O número do Orbit a partir do id do cartão.
pub fn orbit_id(card: &str) -> Option<i64> {
    card.strip_prefix(ID_PREFIX)?
        .parse()
        .ok()
        .filter(|n: &i64| *n > 0)
}

/// Os dias desde 1970 de uma data `aaaa-mm-dd` (ou do começo de um carimbo `aaaa-mm-dd…`).
fn days_of(text: &str) -> Option<i64> {
    let head = text.get(..10)?;
    let (y, m, d) = parse_date(head)?;
    Some(days_from_civil(y, m, d))
}

/// A coluna do cartão, ou `None` quando ele não entra no quadro: aberta e atrasada ou de hoje →
/// "precisa"; aberta → "afazer"; concluída há até 7 dias → "feito"; o resto (cancelada, concluída
/// há muito) fica de fora. `today` é `aaaa-mm-dd` no fuso do dono.
pub fn column_of(item: &Item, today: &str) -> Option<&'static str> {
    match item.status.as_str() {
        "open" => {
            let due_now = item.overdue
                || matches!((item.due_on.as_deref().and_then(days_of), days_of(today)), (Some(due), Some(now)) if due <= now);
            Some(if due_now { "precisa" } else { "afazer" })
        }
        "done" => {
            let closed = item.closed_at.as_deref().and_then(days_of)?;
            let now = days_of(today)?;
            (now - closed <= DONE_DAYS).then_some("feito")
        }
        _ => None,
    }
}

/// O cartão do Orbit no quadro. O token de uso único é posto pelo estado (`estado.rs`).
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Card {
    pub id: String,
    pub orbit_id: i64,
    pub column: &'static str,
    pub title: String,
    pub client_id: Option<String>,
    pub client_name: String,
    pub due_on: Option<String>,
    pub due_time: Option<String>,
    pub priority: Option<String>,
    pub overdue: bool,
    pub days_overdue: i64,
    /// A pendência está concluída (coluna "Feito").
    pub done: bool,
    /// Só um item com versão pode ser concluído daqui.
    pub can_complete: bool,
    pub move_token: String,
}

pub fn card_of(item: &Item, today: &str, token: String) -> Option<Card> {
    let column = column_of(item, today)?;
    let done = item.status == "done";
    Some(Card {
        id: card_id(item.id),
        orbit_id: item.id,
        column,
        title: item.action.trim().to_string(),
        client_id: item.client_id.clone(),
        client_name: item
            .client_name
            .clone()
            .unwrap_or_default()
            .trim()
            .to_string(),
        due_on: item.due_on.clone(),
        due_time: item
            .due_time
            .clone()
            .or_else(|| item.calendar.as_ref().and_then(|c| c.time.clone())),
        priority: item.priority.clone(),
        overdue: item.overdue,
        days_overdue: item.days_overdue.max(0),
        done,
        can_complete: !done && item.revision >= 1,
        move_token: token,
    })
}

/// Os cartões do quadro, os que pedem ação primeiro (atrasados mais antigos antes), no máximo
/// `MAX_PER_COLUMN` por coluna. `token_for` entrega o token de uso único de cada item.
pub fn cards(items: &[Item], today: &str, mut token_for: impl FnMut(&Item) -> String) -> Vec<Card> {
    let mut out: Vec<(Card, Option<i64>)> = items
        .iter()
        .filter_map(|i| {
            let token = if i.status == "open" {
                token_for(i)
            } else {
                String::new()
            };
            card_of(i, today, token).map(|c| (c, i.due_on.as_deref().and_then(days_of)))
        })
        .collect();
    // Com data primeiro (a mais antiga antes), sem data depois; o desempate é o id.
    out.sort_by(|(a, da), (b, db)| {
        da.is_none()
            .cmp(&db.is_none())
            .then(da.cmp(db))
            .then(a.orbit_id.cmp(&b.orbit_id))
    });
    let mut per_column: std::collections::HashMap<&'static str, usize> =
        std::collections::HashMap::new();
    out.into_iter()
        .map(|(c, _)| c)
        .filter(|c| {
            let n = per_column.entry(c.column).or_default();
            *n += 1;
            *n <= MAX_PER_COLUMN
        })
        .collect()
}

/// O compromisso da agenda de uma pendência aberta com data: com hora, de `hora` por `duração` (30
/// min se faltar); sem hora, o dia inteiro. No fuso do dono. `None` sem data válida.
pub fn agenda_event(item: &Item) -> Option<AgendaEvent> {
    if item.status != "open" {
        return None;
    }
    let (y, m, d) = parse_date(item.due_on.as_deref()?)?;
    let title = {
        let action = item.action.trim();
        match item
            .client_name
            .as_deref()
            .map(str::trim)
            .filter(|n| !n.is_empty())
        {
            Some(name) => format!("{name} — {action}"),
            None => action.to_string(),
        }
    };
    let time = item
        .calendar
        .as_ref()
        .and_then(|c| c.time.as_deref())
        .or(item.due_time.as_deref())
        .and_then(parse_time);
    let (start_ms, end_ms, all_day) = match time {
        Some((hh, mm)) => {
            let start = utc_ms_from_local(y, m, d, hh, mm, TODO_TIME_ZONE);
            let minutes = item
                .calendar
                .as_ref()
                .and_then(|c| c.duration_min)
                .filter(|n| (5..=1440).contains(n))
                .unwrap_or(DEFAULT_MINUTES);
            (start, start + minutes * 60_000, false)
        }
        None => {
            let (ny, nm, nd) = civil_from_days(days_from_civil(y, m, d) + 1);
            (
                utc_ms_from_local(y, m, d, 0, 0, TODO_TIME_ZONE),
                utc_ms_from_local(ny, nm, nd, 0, 0, TODO_TIME_ZONE),
                true,
            )
        }
    };
    Some(AgendaEvent {
        id: card_id(item.id),
        source: SOURCE_ORBIT,
        title,
        start_ms,
        end_ms,
        all_day,
        tz: Some(TODO_TIME_ZONE.to_string()),
        link: None,
        attendees: Vec::new(),
        organizer: None,
        description: None,
    })
}

#[cfg(test)]
pub mod testing {
    use super::*;

    /// Uma pendência sintética aberta.
    pub fn item(id: i64, revision: i64, action: &str, due_on: Option<&str>) -> Item {
        Item {
            id,
            revision,
            client_id: Some(format!("cli-{id}")),
            client_name: Some("Cliente Sintetico".into()),
            action: action.into(),
            due_on: due_on.map(str::to_string),
            due_time: None,
            priority: None,
            status: "open".into(),
            overdue: false,
            days_overdue: 0,
            closed_at: None,
            calendar: None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::testing::item;
    use super::*;

    const TODAY: &str = "2026-12-05";

    #[test]
    fn parses_the_orbit_shape_and_skips_malformed_items() {
        let json = r#"[
          {"id":7,"revision":3,"clientId":"c1","clientName":"Cliente Sintetico","action":"Enviar proposta","dueOn":"2026-12-06","dueTime":null,"priority":"alta","status":"open","overdue":false,"daysOverdue":0,"closedAt":null,"calendar":{"time":"14:00","durationMin":45,"synced":true},"extra":1},
          {"id":"oops"},
          {"id":8,"clientId":null,"clientName":null,"action":"Ligar","dueOn":null,"status":"open"}
        ]"#;
        let items = parse_items(json).unwrap();
        assert_eq!(items.len(), 2);
        assert_eq!((items[0].id, items[0].revision), (7, 3));
        assert_eq!(items[0].calendar.as_ref().unwrap().duration_min, Some(45));
        assert_eq!(items[1].revision, 0, "sem versão o item é só de leitura");
        assert!(parse_items("not json").is_none());
        assert!(parse_items("{}").is_none());
    }

    #[test]
    fn columns_follow_the_state_in_orbit() {
        let mut overdue = item(1, 1, "a", Some("2026-12-01"));
        overdue.overdue = true;
        assert_eq!(column_of(&overdue, TODAY), Some("precisa"));
        assert_eq!(
            column_of(&item(2, 1, "b", Some("2026-12-05")), TODAY),
            Some("precisa"),
            "de hoje"
        );
        assert_eq!(
            column_of(&item(3, 1, "c", Some("2026-12-09")), TODAY),
            Some("afazer")
        );
        assert_eq!(column_of(&item(4, 1, "d", None), TODAY), Some("afazer"));
        let mut done = item(5, 2, "e", None);
        done.status = "done".into();
        done.closed_at = Some("2026-12-03 10:00:00".into());
        assert_eq!(column_of(&done, TODAY), Some("feito"));
        done.closed_at = Some("2026-11-20T10:00:00Z".into());
        assert_eq!(
            column_of(&done, TODAY),
            None,
            "concluída há muito sai do quadro"
        );
        done.closed_at = None;
        assert_eq!(column_of(&done, TODAY), None);
        let mut cancelled = item(6, 1, "f", None);
        cancelled.status = "cancelled".into();
        assert_eq!(column_of(&cancelled, TODAY), None);
    }

    #[test]
    fn cards_mark_what_can_be_completed_and_hold_tokens_only_for_open_items() {
        let mut done = item(2, 4, "feita", None);
        done.status = "done".into();
        done.closed_at = Some("2026-12-05".into());
        let list = vec![
            item(1, 1, "aberta", Some("2026-12-07")),
            done,
            item(3, 0, "sem versão", None),
        ];
        let out = cards(&list, TODAY, |i| format!("tok-{}", i.id));
        let by = |id: i64| out.iter().find(|c| c.orbit_id == id).unwrap();
        assert!(by(1).can_complete && !by(1).done);
        assert_eq!(by(1).move_token, "tok-1");
        assert!(by(2).done && !by(2).can_complete && by(2).move_token.is_empty());
        assert!(!by(3).can_complete, "sem versão não se conclui daqui");
        assert_eq!(by(1).id, "orbit-1");
        assert_eq!(orbit_id("orbit-12"), Some(12));
        assert_eq!(orbit_id("mail-ab"), None);
        assert_eq!(orbit_id("orbit-0"), None);
    }

    #[test]
    fn agenda_events_use_the_time_the_length_and_the_owner_zone() {
        let mut timed = item(1, 1, "Reunião de alinhamento", Some("2026-12-08"));
        timed.calendar = Some(Calendar {
            time: Some("14:00".into()),
            duration_min: Some(45),
        });
        let e = agenda_event(&timed).unwrap();
        assert_eq!(e.source, "orbit");
        assert!(!e.all_day);
        assert_eq!(e.end_ms - e.start_ms, 45 * 60_000);
        assert_eq!(
            e.start_ms,
            utc_ms_from_local(2026, 12, 8, 14, 0, TODO_TIME_ZONE)
        );
        assert!(e.title.starts_with("Cliente Sintetico — "));

        let mut by_due_time = item(2, 1, "Ligar", Some("2026-12-08"));
        by_due_time.client_name = None;
        by_due_time.due_time = Some("09:30".into());
        let e = agenda_event(&by_due_time).unwrap();
        assert_eq!(
            e.end_ms - e.start_ms,
            30 * 60_000,
            "30 min quando falta a duração"
        );
        assert_eq!(e.title, "Ligar");

        let all_day = agenda_event(&item(3, 1, "Entregar", Some("2026-12-08"))).unwrap();
        assert!(all_day.all_day);
        assert_eq!(all_day.end_ms - all_day.start_ms, 24 * 3_600_000);

        assert!(agenda_event(&item(4, 1, "sem data", None)).is_none());
        let mut closed = item(5, 1, "feita", Some("2026-12-08"));
        closed.status = "done".into();
        assert!(agenda_event(&closed).is_none());
    }
}
