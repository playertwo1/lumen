// A agenda unificada (J4.1, D32): junta as fontes de compromissos numa só lista, com o fuso de cada
// evento. Cada fonte é um `AgendaSource`: hoje o Google Agenda (`google.rs`) e o Cal.com (`calcom.rs`),
// as duas **pela leitura que já existe** (nenhum cliente novo, mesma chave, mesmos limites). A agenda
// do Orbit entra na J5 como uma terceira fonte: basta implementar `AgendaSource` e acrescentá-la na
// lista de `mod::sources`; o resto (a mescla, a visão, o plano do dia) não muda.
//
// Uma fonte desconectada responde com o estado "não conectada" e nenhum evento: não é erro e não
// derruba as outras. Só leitura: nada daqui cria, edita ou apaga evento.
//
// Privacidade (D2, D24): títulos e horários só vão para a janela do Hub; nada é registrado em log.

use std::future::Future;
use std::pin::Pin;

use serde::Serialize;
use serde_json::Value;

use crate::tasks::model::{days_from_civil, parse_date, utc_ms_from_local, TODO_TIME_ZONE};

pub const SOURCE_GOOGLE: &str = "google";
pub const SOURCE_CALCOM: &str = "calcom";
#[allow(dead_code)]
pub const SOURCE_ORBIT: &str = "orbit";

/// Participante de um compromisso (somente em memória; nunca serializado em disco nem em IPC).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct AgendaAttendee {
    pub name: Option<String>,
    pub email: Option<String>,
}

/// Um compromisso de qualquer fonte. `tz` é o fuso do próprio evento (IANA ou deslocamento); `None`
/// quando a fonte não diz.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgendaEvent {
    pub id: String,
    pub source: &'static str,
    pub title: String,
    pub start_ms: i64,
    pub end_ms: i64,
    pub all_day: bool,
    pub tz: Option<String>,
    /// O link de videochamada (Meet, Zoom, Teams), quando o evento traz um. Só abre com o clique em "Entrar".
    #[serde(skip_serializing_if = "Option::is_none")]
    pub link: Option<String>,
    /// Participantes do evento em memória para correlação de briefings (nunca serializados).
    #[serde(skip)]
    pub attendees: Vec<AgendaAttendee>,
    /// Organizador do evento em memória (nunca serializado).
    #[serde(skip)]
    pub organizer: Option<AgendaAttendee>,
    /// Trecho curto da descrição/notas em memória para correlação de briefings (nunca serializado).
    #[serde(skip)]
    pub description: Option<String>,
}

fn short_description(raw: Option<&str>) -> Option<String> {
    let cleaned: String = raw?
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(240)
        .collect();
    (!cleaned.is_empty()).then_some(cleaned)
}

/// O que uma fonte devolveu: o estado dela ("ok", "not_connected", "reconnect" ou "offline") e os
/// eventos que conseguiu ler.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SourceReport {
    pub id: &'static str,
    pub label: &'static str,
    pub state: &'static str,
    pub events: Vec<AgendaEvent>,
}

impl SourceReport {
    pub fn not_connected(id: &'static str, label: &'static str) -> SourceReport {
        SourceReport {
            id,
            label,
            state: "not_connected",
            events: Vec::new(),
        }
    }
}

/// Uma fonte de compromissos. Devolve um futuro "dyn" para a lista de fontes poder misturar tipos
/// (o Orbit, na J5, entra aqui sem mexer no resto).
pub trait AgendaSource: Send + Sync {
    fn read<'a>(
        &'a self,
        from_ms: i64,
        to_ms: i64,
    ) -> Pin<Box<dyn Future<Output = SourceReport> + Send + 'a>>;
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceStatus {
    pub id: &'static str,
    pub label: &'static str,
    pub state: &'static str,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgendaView {
    pub from_ms: i64,
    pub to_ms: i64,
    pub sources: Vec<SourceStatus>,
    pub events: Vec<AgendaEvent>,
}

pub async fn read_all(
    sources: Vec<Box<dyn AgendaSource>>,
    from_ms: i64,
    to_ms: i64,
) -> Vec<SourceReport> {
    let count = sources.len();
    let mut join_set = tokio::task::JoinSet::new();
    for (idx, source) in sources.into_iter().enumerate() {
        join_set.spawn(async move { (idx, source.read(from_ms, to_ms).await) });
    }
    let mut slots: Vec<Option<SourceReport>> = vec![None; count];
    while let Some(joined) = join_set.join_next().await {
        if let Ok((idx, report)) = joined {
            if let Some(slot) = slots.get_mut(idx) {
                *slot = Some(report);
            }
        }
    }
    slots.into_iter().flatten().collect()
}

/// Junta os relatórios: os eventos de todas as fontes por hora de início, e o estado de cada uma.
pub fn merge(reports: Vec<SourceReport>, from_ms: i64, to_ms: i64) -> AgendaView {
    let sources = reports
        .iter()
        .map(|r| SourceStatus {
            id: r.id,
            label: r.label,
            state: r.state,
        })
        .collect();
    let mut events: Vec<AgendaEvent> = reports
        .into_iter()
        .flat_map(|r| r.events)
        // O que acaba antes da janela ou começa depois dela não é do dia ou da semana pedida.
        .filter(|e| e.end_ms > from_ms && e.start_ms < to_ms)
        .collect();
    events.sort_by(|a, b| {
        a.start_ms
            .cmp(&b.start_ms)
            .then(a.end_ms.cmp(&b.end_ms))
            .then(a.id.cmp(&b.id))
    });
    AgendaView {
        from_ms,
        to_ms,
        sources,
        events,
    }
}

/// A janela de uma visão no fuso do dono: "dia" (24 h da data) ou "semana" (segunda a domingo da
/// semana da data). `date` é `aaaa-mm-dd`; sem ela, hoje.
pub fn range_for(
    view: &str,
    date: Option<&str>,
    now_ms: i64,
    zone: &str,
) -> Result<(i64, i64), String> {
    let (y, m, d) = match date {
        Some(text) => parse_date(text).ok_or("Data inválida.")?,
        None => {
            let (y, m, d, _, _) = crate::tasks::model::local_parts_at(now_ms, zone);
            (y, m, d)
        }
    };
    let days = days_from_civil(y, m, d);
    let (first, count) = match view {
        "day" => (days, 1),
        "week" => (
            days - (crate::tasks::model::weekday_from_days(days) as i64 - 1),
            7,
        ),
        _ => return Err("Visão desconhecida.".into()),
    };
    let at = |day: i64| {
        let (y, m, d) = crate::tasks::model::civil_from_days(day);
        utc_ms_from_local(y, m, d, 0, 0, zone)
    };
    Ok((at(first), at(first + count)))
}

// ── Datas das fontes ──────────────────────────────────────────────────────────

/// `aaaa-mm-ddThh:mm:ss[.fff](Z|±hh:mm)` em milissegundos desde 1970, e o fuso que a própria
/// string traz ("UTC" para Z, "+hh:mm" nos demais). `aaaa-mm-dd` sozinha é um dia inteiro no fuso do dono.
pub fn parse_rfc3339(text: &str) -> Option<(i64, Option<String>)> {
    let s = text.trim();
    let b = s.as_bytes();
    if b.len() == 10 {
        let (y, m, d) = parse_date(s)?;
        return Some((utc_ms_from_local(y, m, d, 0, 0, TODO_TIME_ZONE), None));
    }
    if b.len() < 20 || b[10] != b'T' || b[13] != b':' || b[16] != b':' {
        return None;
    }
    let (y, m, d) = parse_date(s.get(..10)?)?;
    let hh: i64 = s.get(11..13)?.parse().ok()?;
    let mm: i64 = s.get(14..16)?.parse().ok()?;
    let ss: i64 = s.get(17..19)?.parse().ok()?;
    if hh > 23 || mm > 59 || ss > 60 {
        return None;
    }
    let mut rest = s.get(19..)?;
    if let Some(stripped) = rest.strip_prefix('.') {
        let digits = stripped.chars().take_while(char::is_ascii_digit).count();
        rest = stripped.get(digits..)?;
    }
    let (offset_min, tz) = if rest == "Z" || rest == "z" {
        (0, "UTC".to_string())
    } else if rest.len() == 6
        && (rest.starts_with('+') || rest.starts_with('-'))
        && rest.get(3..4) == Some(":")
    {
        let sign = if rest.starts_with('-') { -1 } else { 1 };
        let oh: i64 = rest.get(1..3)?.parse().ok()?;
        let om: i64 = rest.get(4..6)?.parse().ok()?;
        (sign * (oh * 60 + om), rest.to_string())
    } else {
        return None;
    };
    let days = days_from_civil(y, m, d);
    let secs = days * 86_400 + hh * 3600 + mm * 60 + ss - offset_min * 60;
    Some((secs * 1000, Some(tz)))
}

// ── Google Agenda ─────────────────────────────────────────────────────────────

pub struct GoogleSource;

fn google_event(e: &crate::google::GoogleCalendarEvent) -> Option<AgendaEvent> {
    let (start_ms, start_tz) = parse_rfc3339(&e.start)?;
    let (end_ms, _) = parse_rfc3339(&e.end).unwrap_or((start_ms, None));
    // Dia inteiro: o fim vem como o dia seguinte (exclusivo).
    let end_ms = if end_ms < start_ms { start_ms } else { end_ms };
    Some(AgendaEvent {
        id: format!("google:{}", e.id),
        source: SOURCE_GOOGLE,
        title: e.summary.clone(),
        start_ms,
        end_ms,
        all_day: e.all_day,
        tz: if e.all_day {
            None
        } else {
            e.time_zone.clone().or(start_tz)
        },
        link: e.meeting_link.clone(),
        attendees: e
            .attendees
            .iter()
            .map(|a| AgendaAttendee {
                name: a.name.clone(),
                email: a.email.clone(),
            })
            .collect(),
        organizer: e.organizer.as_ref().map(|o| AgendaAttendee {
            name: o.name.clone(),
            email: o.email.clone(),
        }),
        description: short_description(e.description.as_deref()),
    })
}

/// O relatório do Google a partir do que `google::agenda_in_range` devolveu.
pub fn google_report(snapshot: &crate::google::GoogleAgendaSnapshot) -> SourceReport {
    let state = match snapshot.state.as_str() {
        "ready" | "empty" => "ok",
        "not_connected" => "not_connected",
        "reconnect" => "reconnect",
        _ => "offline",
    };
    SourceReport {
        id: SOURCE_GOOGLE,
        label: "Google Agenda",
        state,
        events: snapshot.events.iter().filter_map(google_event).collect(),
    }
}

impl AgendaSource for GoogleSource {
    fn read<'a>(
        &'a self,
        from_ms: i64,
        to_ms: i64,
    ) -> Pin<Box<dyn Future<Output = SourceReport> + Send + 'a>> {
        Box::pin(async move {
            let snapshot = crate::google::agenda_in_range(
                &crate::whatsapp::gateway::iso_utc(from_ms),
                &crate::whatsapp::gateway::iso_utc(to_ms),
            )
            .await;
            google_report(&snapshot)
        })
    }
}

// ── Cal.com ───────────────────────────────────────────────────────────────────

pub struct CalcomSource {
    pub app: tauri::AppHandle,
}

/// O relatório do Cal.com a partir das reservas que `calcom::parse_page` já entrega.
pub fn calcom_report(bookings: &[Value]) -> SourceReport {
    let events = bookings
        .iter()
        .filter(|b| !matches!(b["status"].as_str(), Some("cancelled") | Some("rejected")))
        .filter_map(|b| {
            let (start_ms, _) = parse_rfc3339(b["start"].as_str()?)?;
            let (end_ms, _) = parse_rfc3339(b["end"].as_str()?)?;
            let title = b["title"]
                .as_str()
                .filter(|t| !t.is_empty())
                .or_else(|| b["attendeeName"].as_str())
                .unwrap_or("Reserva");
            let attendee_name = b["attendeeName"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let attendee_email = b["attendeeEmail"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let attendees = if attendee_name.is_some() || attendee_email.is_some() {
                vec![AgendaAttendee {
                    name: attendee_name,
                    email: attendee_email,
                }]
            } else {
                Vec::new()
            };
            Some(AgendaEvent {
                id: format!("calcom:{}", b["id"].as_str()?),
                source: SOURCE_CALCOM,
                title: title.to_string(),
                start_ms,
                end_ms: end_ms.max(start_ms),
                all_day: false,
                // O horário da reserva vem em UTC; o fuso que importa é o de quem reservou.
                tz: Some(
                    b["attendeeTimeZone"]
                        .as_str()
                        .filter(|z| !z.is_empty())
                        .unwrap_or("UTC")
                        .to_string(),
                ),
                link: super::reuniao::first_meeting_link([
                    b["meetingUrl"].as_str(),
                    b["location"].as_str(),
                    b["attendeeNotes"].as_str(),
                ]),
                attendees,
                organizer: None,
                description: short_description(b["attendeeNotes"].as_str()),
            })
        })
        .collect();
    SourceReport {
        id: SOURCE_CALCOM,
        label: "Cal.com",
        state: "ok",
        events,
    }
}

impl AgendaSource for CalcomSource {
    fn read<'a>(
        &'a self,
        _from_ms: i64,
        _to_ms: i64,
    ) -> Pin<Box<dyn Future<Output = SourceReport> + Send + 'a>> {
        Box::pin(async move {
            match crate::calcom::bookings_for_agenda(&self.app).await {
                Ok(Some(bookings)) => calcom_report(&bookings),
                Ok(None) => SourceReport::not_connected(SOURCE_CALCOM, "Cal.com"),
                Err(_) => SourceReport {
                    id: SOURCE_CALCOM,
                    label: "Cal.com",
                    state: "offline",
                    events: Vec::new(),
                },
            }
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tasks::model::utc_ms_from_local;
    use serde_json::json;

    fn event(id: &str, source: &'static str, start: i64, end: i64) -> AgendaEvent {
        AgendaEvent {
            id: id.into(),
            source,
            title: "Sintético".into(),
            start_ms: start,
            end_ms: end,
            all_day: false,
            tz: None,
            link: None,
            attendees: Vec::new(),
            organizer: None,
            description: None,
        }
    }

    #[test]
    fn rfc3339_reads_offsets_and_zulu() {
        let (ms, tz) = parse_rfc3339("2026-12-08T15:00:00-03:00").unwrap();
        assert_eq!(
            ms,
            utc_ms_from_local(2026, 12, 8, 15, 0, "America/Sao_Paulo")
        );
        assert_eq!(tz.as_deref(), Some("-03:00"));
        let (zulu, tz) = parse_rfc3339("2026-12-08T18:00:00.000Z").unwrap();
        assert_eq!(zulu, ms);
        assert_eq!(tz.as_deref(), Some("UTC"));
        let (lisbon, _) = parse_rfc3339("2026-12-08T18:00:00+00:00").unwrap();
        assert_eq!(lisbon, ms);
        assert!(
            parse_rfc3339("amanhã").is_none() && parse_rfc3339("2026-12-08T25:00:00Z").is_none()
        );
        let (day, tz) = parse_rfc3339("2026-12-08").unwrap();
        assert_eq!(
            (day, tz),
            (
                utc_ms_from_local(2026, 12, 8, 0, 0, "America/Sao_Paulo"),
                None
            )
        );
    }

    #[test]
    fn rfc3339_rejects_multibyte_utf8_without_panicking() {
        for bad in [
            "2026-12-08T12:00:0éZ",
            "2026-12-08T12:00:00+0é:00",
            "2026-12-08T12:00:00+00:0é",
            "2026-12-08T12:00:00+😀a",
            "2026-12-0éT12:00:00Z",
            "2026-12-08T1é:00:00Z",
            "2026-12-08T12:0é:00Z",
            "📅📅📅📅📅📅📅📅📅📅T12:00:00Z",
        ] {
            assert!(parse_rfc3339(bad).is_none(), "{bad}");
        }
    }

    #[test]
    fn ranges_cover_a_day_and_a_monday_to_sunday_week() {
        let now = utc_ms_from_local(2026, 12, 5, 10, 0, TODO_TIME_ZONE);
        let (from, to) = range_for("day", None, now, TODO_TIME_ZONE).unwrap();
        assert_eq!(
            (from, to - from),
            (
                utc_ms_from_local(2026, 12, 5, 0, 0, TODO_TIME_ZONE),
                86_400_000
            )
        );
        // 5/12/2026 é sábado: a semana vai de segunda 30/11 até domingo 6/12.
        let (from, to) = range_for("week", Some("2026-12-05"), now, TODO_TIME_ZONE).unwrap();
        assert_eq!(from, utc_ms_from_local(2026, 11, 30, 0, 0, TODO_TIME_ZONE));
        assert_eq!(to, utc_ms_from_local(2026, 12, 7, 0, 0, TODO_TIME_ZONE));
        assert!(
            range_for("mês", None, now, TODO_TIME_ZONE).is_err()
                && range_for("day", Some("x"), now, TODO_TIME_ZONE).is_err()
        );
    }

    #[test]
    fn google_events_keep_their_own_zone() {
        let snapshot = crate::google::GoogleAgendaSnapshot {
            state: "ready".into(),
            account_email: None,
            calendar_id: "primary".into(),
            calendar_name: "principal".into(),
            stale: false,
            events: vec![
                crate::google::GoogleCalendarEvent {
                    id: "g1".into(),
                    summary: "Reunião sintética".into(),
                    description: None,
                    location: None,
                    start: "2026-12-08T15:00:00+01:00".into(),
                    end: "2026-12-08T16:00:00+01:00".into(),
                    all_day: false,
                    html_link: None,
                    status: None,
                    time_zone: Some("Europe/Lisbon".into()),
                    meeting_link: None,
                    attendees: Vec::new(),
                    organizer: None,
                },
                crate::google::GoogleCalendarEvent {
                    id: "g2".into(),
                    summary: "Dia livre".into(),
                    description: None,
                    location: None,
                    start: "2026-12-09".into(),
                    end: "2026-12-10".into(),
                    all_day: true,
                    html_link: None,
                    status: None,
                    time_zone: None,
                    meeting_link: None,
                    attendees: Vec::new(),
                    organizer: None,
                },
            ],
            message: None,
        };
        let report = google_report(&snapshot);
        assert_eq!(report.state, "ok");
        assert_eq!(report.events[0].tz.as_deref(), Some("Europe/Lisbon"));
        assert_eq!(
            report.events[0].start_ms,
            utc_ms_from_local(2026, 12, 8, 11, 0, "America/Sao_Paulo")
        );
        assert!(report.events[1].all_day && report.events[1].tz.is_none());
        let not_connected = crate::google::GoogleAgendaSnapshot {
            state: "not_connected".into(),
            events: vec![],
            ..snapshot
        };
        assert_eq!(google_report(&not_connected).state, "not_connected");
    }

    #[test]
    fn calcom_bookings_become_events_with_the_booker_zone() {
        let bookings = vec![
            json!({"id":"17","title":"Call","start":"2026-12-08T18:00:00Z","end":"2026-12-08T18:30:00Z","status":"accepted","attendeeTimeZone":"Europe/Paris"}),
            json!({"id":"18","title":"Cancelada","start":"2026-12-08T19:00:00Z","end":"2026-12-08T19:30:00Z","status":"cancelled"}),
            json!({"id":"19","title":"","start":"2026-12-08T20:00:00Z","end":"2026-12-08T20:30:00Z","status":"accepted","attendeeName":"Visitante"}),
        ];
        let report = calcom_report(&bookings);
        assert_eq!(report.events.len(), 2);
        assert_eq!(report.events[0].tz.as_deref(), Some("Europe/Paris"));
        assert_eq!(
            (
                report.events[1].title.as_str(),
                report.events[1].tz.as_deref()
            ),
            ("Visitante", Some("UTC"))
        );
    }

    struct Fake(SourceReport);
    impl AgendaSource for Fake {
        fn read<'a>(
            &'a self,
            _f: i64,
            _t: i64,
        ) -> Pin<Box<dyn Future<Output = SourceReport> + Send + 'a>> {
            let report = self.0.clone();
            Box::pin(async move { report })
        }
    }

    #[test]
    fn sources_merge_by_start_and_a_disconnected_one_is_not_an_error() {
        // Qualquer fonte nova (o Orbit, na J5) entra só implementando `AgendaSource`.
        let sources: Vec<Box<dyn AgendaSource>> = vec![
            Box::new(Fake(SourceReport {
                id: SOURCE_GOOGLE,
                label: "Google Agenda",
                state: "ok",
                events: vec![event("g", SOURCE_GOOGLE, 5_000, 6_000)],
            })),
            Box::new(Fake(SourceReport::not_connected(SOURCE_CALCOM, "Cal.com"))),
            Box::new(Fake(SourceReport {
                id: "orbit",
                label: "Orbit",
                state: "ok",
                events: vec![
                    event("o", "orbit", 1_000, 2_000),
                    event("fora", "orbit", 90_000, 91_000),
                ],
            })),
        ];
        let reports = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(read_all(sources, 0, 10_000));
        let view = merge(reports, 0, 10_000);
        assert_eq!(
            view.events
                .iter()
                .map(|e| e.id.as_str())
                .collect::<Vec<_>>(),
            ["o", "g"]
        );
        assert_eq!(
            view.sources
                .iter()
                .map(|s| (s.id, s.state))
                .collect::<Vec<_>>(),
            [
                ("google", "ok"),
                ("calcom", "not_connected"),
                ("orbit", "ok")
            ]
        );
    }

    struct CoordinatedFake {
        barrier: std::sync::Arc<tokio::sync::Barrier>,
        wait_for: Option<std::sync::Arc<tokio::sync::Notify>>,
        notify_next: Option<std::sync::Arc<tokio::sync::Notify>>,
        completed: std::sync::Arc<std::sync::Mutex<Vec<&'static str>>>,
        report: SourceReport,
    }
    impl AgendaSource for CoordinatedFake {
        fn read<'a>(
            &'a self,
            _f: i64,
            _t: i64,
        ) -> Pin<Box<dyn Future<Output = SourceReport> + Send + 'a>> {
            let barrier = std::sync::Arc::clone(&self.barrier);
            let wait_for = self.wait_for.clone();
            let notify_next = self.notify_next.clone();
            let completed = std::sync::Arc::clone(&self.completed);
            let report = self.report.clone();
            Box::pin(async move {
                // All sources must reach the barrier concurrently; sequential execution times out.
                barrier.wait().await;
                if let Some(prev) = wait_for {
                    prev.notified().await;
                }
                completed.lock().unwrap().push(report.id);
                if let Some(next) = notify_next {
                    next.notify_one();
                }
                report
            })
        }
    }

    #[test]
    fn read_all_runs_sources_concurrently_and_preserves_order() {
        use std::sync::{Arc, Mutex};
        use std::time::Duration;
        use tokio::sync::{Barrier, Notify};

        let barrier = Arc::new(Barrier::new(3));
        let orbit_done = Arc::new(Notify::new());
        let calcom_done = Arc::new(Notify::new());
        let completed = Arc::new(Mutex::new(Vec::new()));

        // Force reverse completion order (orbit -> calcom -> google) after all three
        // sources reach the shared barrier concurrently.
        let sources: Vec<Box<dyn AgendaSource>> = vec![
            Box::new(CoordinatedFake {
                barrier: Arc::clone(&barrier),
                wait_for: Some(Arc::clone(&calcom_done)),
                notify_next: None,
                completed: Arc::clone(&completed),
                report: SourceReport {
                    id: SOURCE_GOOGLE,
                    label: "Google Agenda",
                    state: "ok",
                    events: vec![event("g", SOURCE_GOOGLE, 5_000, 6_000)],
                },
            }),
            Box::new(CoordinatedFake {
                barrier: Arc::clone(&barrier),
                wait_for: Some(Arc::clone(&orbit_done)),
                notify_next: Some(Arc::clone(&calcom_done)),
                completed: Arc::clone(&completed),
                report: SourceReport {
                    id: SOURCE_CALCOM,
                    label: "Cal.com",
                    state: "ok",
                    events: vec![event("c", SOURCE_CALCOM, 3_000, 4_000)],
                },
            }),
            Box::new(CoordinatedFake {
                barrier: Arc::clone(&barrier),
                wait_for: None,
                notify_next: Some(Arc::clone(&orbit_done)),
                completed: Arc::clone(&completed),
                report: SourceReport {
                    id: SOURCE_ORBIT,
                    label: "Orbit",
                    state: "ok",
                    events: vec![event("o", SOURCE_ORBIT, 1_000, 2_000)],
                },
            }),
        ];

        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let reports = rt
            .block_on(async {
                tokio::time::timeout(Duration::from_secs(5), read_all(sources, 0, 10_000)).await
            })
            .expect("read_all timed out; sources did not run concurrently");

        assert_eq!(
            *completed.lock().unwrap(),
            [SOURCE_ORBIT, SOURCE_CALCOM, SOURCE_GOOGLE]
        );
        assert_eq!(
            reports.iter().map(|r| r.id).collect::<Vec<_>>(),
            [SOURCE_GOOGLE, SOURCE_CALCOM, SOURCE_ORBIT]
        );
    }

    struct PanickingFake;
    impl AgendaSource for PanickingFake {
        fn read<'a>(
            &'a self,
            _f: i64,
            _t: i64,
        ) -> Pin<Box<dyn Future<Output = SourceReport> + Send + 'a>> {
            Box::pin(async move {
                panic!("simulated source task failure");
            })
        }
    }

    #[test]
    fn read_all_ignores_join_failures_without_dropping_other_sources() {
        let sources: Vec<Box<dyn AgendaSource>> = vec![
            Box::new(Fake(SourceReport {
                id: SOURCE_GOOGLE,
                label: "Google Agenda",
                state: "ok",
                events: vec![event("g", SOURCE_GOOGLE, 5_000, 6_000)],
            })),
            Box::new(PanickingFake),
            Box::new(Fake(SourceReport {
                id: SOURCE_ORBIT,
                label: "Orbit",
                state: "ok",
                events: vec![event("o", SOURCE_ORBIT, 1_000, 2_000)],
            })),
        ];
        let reports = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(read_all(sources, 0, 10_000));
        assert_eq!(
            reports.iter().map(|r| r.id).collect::<Vec<_>>(),
            [SOURCE_GOOGLE, SOURCE_ORBIT]
        );
    }
}
