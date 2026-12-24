// O plano do dia (J4.4, D32): encaixa os cartões da coluna "A fazer" nos horários livres do dia e
// propõe blocos. É só uma proposta: o dono ajusta os horários e as durações e só então aceita; nada
// vai para a agenda antes disso (`mod.rs::agenda_plan_accept` é quem cria, depois do clique).
//
// As regras (a parte pura, testada com uma agenda sintética):
// - O dia útil vai do fim do silêncio ao começo dele: 7h às 22h por padrão (D25). Não existe ainda
//   uma configuração de silêncio no Lumen (a dose dos avisos pró-ativos é da J6), então os limites
//   são a constante `QUIET`; quando a J6 trouxer a configuração, ela só troca esta constante.
// - Nada se sobrepõe a um evento da agenda, e fica uma folga de 5 minutos antes e depois de cada
//   um (e entre os blocos). Evento de dia inteiro não ocupa horário.
// - Hoje, nada começa antes de agora (arredondado para o próximo quarto de hora).
// - Os cartões entram na ordem recebida (o mais antigo primeiro, que é quem espera há mais tempo),
//   cada um no primeiro buraco em que cabe; quem não cabe fica de fora e é listado.
// - No máximo `MAX_BLOCKS` blocos por dia.

use crate::tasks::model::{civil_from_days, days_from_civil, local_parts_at, utc_ms_from_local};

use super::fontes::AgendaEvent;

const MIN: i64 = 60_000;
/// Folga entre um bloco e o evento ou bloco vizinho.
pub const BUFFER_MIN: i64 = 5;
/// Duração padrão de um bloco, em minutos; o dono ajusta na tela.
pub const DEFAULT_MINUTES: i64 = 30;
pub const MAX_BLOCKS: usize = 10;

/// O horário de silêncio: de `start_hour` (22h) até `end_hour` do dia seguinte (7h).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Quiet {
    pub start_hour: i64,
    pub end_hour: i64,
}

/// O padrão da D25. Ainda não é configurável (ver o cabeçalho).
pub const QUIET: Quiet = Quiet {
    start_hour: 22,
    end_hour: 7,
};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PlanTask {
    pub id: String,
    pub title: String,
    pub minutes: i64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Block {
    pub task_id: String,
    pub title: String,
    pub start_ms: i64,
    pub end_ms: i64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Plan {
    /// O começo e o fim do dia útil (fora do silêncio), em ms.
    pub window: (i64, i64),
    pub blocks: Vec<Block>,
    /// Os cartões que não couberam.
    pub left_out: Vec<String>,
}

/// O dia útil de uma data: do fim do silêncio ao começo do próximo. `None` se a configuração não
/// deixa nenhum dia útil.
pub fn day_window(day: (i64, i64, i64), zone: &str, quiet: Quiet) -> Option<(i64, i64)> {
    if !(0..=23).contains(&quiet.end_hour)
        || !(1..=24).contains(&quiet.start_hour)
        || quiet.end_hour >= quiet.start_hour
    {
        return None;
    }
    let (y, m, d) = day;
    Some((
        utc_ms_from_local(y, m, d, quiet.end_hour, 0, zone),
        utc_ms_from_local(y, m, d, quiet.start_hour, 0, zone),
    ))
}

/// O instante cai no horário de silêncio (no fuso do dono)?
pub fn in_quiet(ms: i64, zone: &str, quiet: Quiet) -> bool {
    let (_, _, _, hour, _) = local_parts_at(ms, zone);
    hour >= quiet.start_hour || hour < quiet.end_hour
}

fn round_up(ms: i64, step_min: i64) -> i64 {
    let step = step_min * MIN;
    (ms + step - 1).div_euclid(step) * step
}

/// Os horários ocupados do dia: os eventos com horário, cada um com a folga dos dois lados, unidos.
fn busy_ranges(events: &[AgendaEvent]) -> Vec<(i64, i64)> {
    let mut ranges: Vec<(i64, i64)> = events
        .iter()
        .filter(|e| !e.all_day)
        .map(|e| {
            (
                e.start_ms - BUFFER_MIN * MIN,
                e.end_ms.max(e.start_ms) + BUFFER_MIN * MIN,
            )
        })
        .collect();
    ranges.sort();
    let mut merged: Vec<(i64, i64)> = Vec::new();
    for (s, e) in ranges {
        match merged.last_mut() {
            Some(last) if s <= last.1 => last.1 = last.1.max(e),
            _ => merged.push((s, e)),
        }
    }
    merged
}

/// Os buracos livres dentro de `[from, to)`.
fn free_slots(from: i64, to: i64, busy: &[(i64, i64)]) -> Vec<(i64, i64)> {
    let mut slots = Vec::new();
    let mut cursor = from;
    for &(s, e) in busy {
        if e <= cursor {
            continue;
        }
        if s > cursor {
            slots.push((cursor, s.min(to)));
        }
        cursor = cursor.max(e);
        if cursor >= to {
            break;
        }
    }
    if cursor < to {
        slots.push((cursor, to));
    }
    slots.retain(|(s, e)| e > s);
    slots
}

pub fn plan_day(
    day: (i64, i64, i64),
    zone: &str,
    now_ms: i64,
    events: &[AgendaEvent],
    tasks: &[PlanTask],
    quiet: Quiet,
) -> Plan {
    let Some((open, close)) = day_window(day, zone, quiet) else {
        return Plan {
            window: (0, 0),
            blocks: Vec::new(),
            left_out: tasks.iter().map(|t| t.id.clone()).collect(),
        };
    };
    let from = round_up(open.max(now_ms), 15);
    let busy = busy_ranges(events);
    let mut slots = free_slots(from, close, &busy);
    let mut blocks: Vec<Block> = Vec::new();
    let mut left_out: Vec<String> = Vec::new();
    for task in tasks {
        let minutes = task.minutes.clamp(5, 240);
        let need = minutes * MIN;
        let spot = if blocks.len() >= MAX_BLOCKS {
            None
        } else {
            slots.iter().position(|(s, e)| e - round_up(*s, 5) >= need)
        };
        match spot {
            Some(i) => {
                let start = round_up(slots[i].0, 5);
                let end = start + need;
                blocks.push(Block {
                    task_id: task.id.clone(),
                    title: task.title.clone(),
                    start_ms: start,
                    end_ms: end,
                });
                // O resto do buraco começa depois da folga.
                slots[i].0 = end + BUFFER_MIN * MIN;
                if slots[i].0 >= slots[i].1 {
                    slots.remove(i);
                }
            }
            None => left_out.push(task.id.clone()),
        }
    }
    blocks.sort_by_key(|b| b.start_ms);
    Plan {
        window: (open, close),
        blocks,
        left_out,
    }
}

/// Os blocos que o dono ajustou ainda cabem? Confere de novo (no Rust, não na tela): dentro do dia
/// útil, fora do silêncio, sem se sobrepor a um evento nem entre si, e no futuro.
pub fn check_blocks(
    day: (i64, i64, i64),
    zone: &str,
    now_ms: i64,
    events: &[AgendaEvent],
    blocks: &[(i64, i64)],
    quiet: Quiet,
) -> Result<(), &'static str> {
    let (open, close) = day_window(day, zone, quiet).ok_or("Sem horário útil nesse dia.")?;
    if blocks.is_empty() || blocks.len() > MAX_BLOCKS {
        return Err("O plano precisa de 1 a 10 blocos.");
    }
    let timed: Vec<&AgendaEvent> = events.iter().filter(|e| !e.all_day).collect();
    let mut sorted: Vec<(i64, i64)> = blocks.to_vec();
    sorted.sort();
    for (i, &(start, end)) in sorted.iter().enumerate() {
        if end <= start || end - start > 240 * MIN {
            return Err("Um bloco tem duração inválida.");
        }
        if start < open || end > close || in_quiet(start, zone, quiet) {
            return Err("Um bloco cai no horário de silêncio.");
        }
        if start < now_ms {
            return Err("Um bloco começa no passado.");
        }
        if timed
            .iter()
            .any(|e| start < e.end_ms.max(e.start_ms) && e.start_ms < end)
        {
            return Err("Um bloco se sobrepõe a um evento da agenda.");
        }
        if sorted.get(i + 1).is_some_and(|&(next, _)| next < end) {
            return Err("Dois blocos se sobrepõem.");
        }
    }
    Ok(())
}

/// A data (ano, mês, dia) de hoje no fuso do dono, e a de `days` dias depois.
pub fn day_after(now_ms: i64, zone: &str, days: i64) -> (i64, i64, i64) {
    let (y, m, d, _, _) = local_parts_at(now_ms, zone);
    civil_from_days(days_from_civil(y, m, d) + days)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tasks::model::TODO_TIME_ZONE as Z;

    const DAY: (i64, i64, i64) = (2026, 12, 8);

    fn at(h: i64, m: i64) -> i64 {
        utc_ms_from_local(2026, 12, 8, h, m, Z)
    }

    fn ev(id: &str, start: (i64, i64), end: (i64, i64)) -> AgendaEvent {
        AgendaEvent {
            id: id.into(),
            source: "google",
            title: "Sintético".into(),
            start_ms: at(start.0, start.1),
            end_ms: at(end.0, end.1),
            all_day: false,
            tz: None,
            link: None,
            attendees: Vec::new(),
            organizer: None,
            description: None,
        }
    }

    fn tasks(n: usize, minutes: i64) -> Vec<PlanTask> {
        (0..n)
            .map(|i| PlanTask {
                id: format!("t{i}"),
                title: format!("Tarefa {i}"),
                minutes,
            })
            .collect()
    }

    /// Ontem à noite: o dia inteiro está à frente.
    fn before_day() -> i64 {
        utc_ms_from_local(2026, 12, 7, 20, 0, Z)
    }

    #[test]
    fn blocks_never_overlap_events_or_each_other() {
        let events = vec![
            ev("a", (9, 0), (10, 0)),
            ev("b", (10, 30), (12, 0)),
            ev("c", (13, 0), (13, 45)),
        ];
        let plan = plan_day(DAY, Z, before_day(), &events, &tasks(8, 45), QUIET);
        assert!(!plan.blocks.is_empty());
        for b in &plan.blocks {
            assert!(
                events
                    .iter()
                    .all(|e| b.end_ms <= e.start_ms - BUFFER_MIN * MIN
                        || b.start_ms >= e.end_ms + BUFFER_MIN * MIN),
                "sobrepõe um evento: {b:?}"
            );
        }
        for pair in plan.blocks.windows(2) {
            assert!(
                pair[0].end_ms + BUFFER_MIN * MIN <= pair[1].start_ms,
                "blocos colados ou sobrepostos"
            );
        }
        // A conferência do Rust concorda com o que o plano propôs.
        let ranges: Vec<(i64, i64)> = plan.blocks.iter().map(|b| (b.start_ms, b.end_ms)).collect();
        assert_eq!(
            check_blocks(DAY, Z, before_day(), &events, &ranges, QUIET),
            Ok(())
        );
    }

    #[test]
    fn nothing_lands_in_the_quiet_hours() {
        // 20 tarefas de 1 hora: só cabem as do dia útil, 7h às 22h.
        let plan = plan_day(DAY, Z, before_day(), &[], &tasks(20, 60), QUIET);
        assert_eq!(plan.window, (at(7, 0), at(22, 0)));
        for b in &plan.blocks {
            assert!(b.start_ms >= at(7, 0) && b.end_ms <= at(22, 0));
            assert!(!in_quiet(b.start_ms, Z, QUIET) && !in_quiet(b.end_ms - MIN, Z, QUIET));
        }
        assert_eq!(plan.blocks.len(), MAX_BLOCKS);
        assert_eq!(plan.blocks.len() + plan.left_out.len(), 20);
        // O silêncio em si: 22h30 e 3h estão dentro, 7h e 21h59 não.
        assert!(in_quiet(at(22, 30), Z, QUIET) && in_quiet(at(3, 0), Z, QUIET));
        assert!(!in_quiet(at(7, 0), Z, QUIET) && !in_quiet(at(21, 59), Z, QUIET));
    }

    #[test]
    fn today_starts_after_now_and_a_late_day_is_empty() {
        let now = at(14, 7);
        let plan = plan_day(DAY, Z, now, &[], &tasks(1, 30), QUIET);
        assert_eq!(plan.blocks[0].start_ms, at(14, 15));
        // 21h50: não cabe 30 minutos antes das 22h.
        let late = plan_day(DAY, Z, at(21, 50), &[], &tasks(2, 30), QUIET);
        assert!(late.blocks.is_empty() && late.left_out.len() == 2);
    }

    #[test]
    fn a_task_goes_to_the_first_gap_it_fits_and_the_rest_are_left_out() {
        // Buraco de 7h às 9h e outro das 12h às 22h; o evento do meio ocupa das 9h às 12h.
        let events = vec![ev("a", (9, 0), (12, 0))];
        let mut list = tasks(1, 90);
        list.push(PlanTask {
            id: "curta".into(),
            title: "Curta".into(),
            minutes: 15,
        });
        let plan = plan_day(DAY, Z, before_day(), &events, &list, QUIET);
        // 90 min não cabem em 7h-8h55 com folga (buraco útil de 1h50 menos...): cabem; a tarefa vai para 7h.
        assert_eq!(plan.blocks[0].start_ms, at(7, 0));
        assert!(plan.left_out.is_empty());
        // Um dia lotado de reuniões deixa tudo de fora.
        let busy = vec![ev("dia", (7, 0), (22, 0))];
        let full = plan_day(DAY, Z, before_day(), &busy, &tasks(3, 30), QUIET);
        assert!(full.blocks.is_empty() && full.left_out == ["t0", "t1", "t2"]);
        // Evento de dia inteiro não ocupa horário.
        let mut all_day = ev("x", (0, 0), (0, 0));
        all_day.all_day = true;
        assert_eq!(
            plan_day(DAY, Z, before_day(), &[all_day], &tasks(1, 30), QUIET)
                .blocks
                .len(),
            1
        );
    }

    #[test]
    fn adjusted_blocks_are_checked_again_by_the_rust_side() {
        let events = vec![ev("a", (9, 0), (10, 0))];
        let ok = [(at(10, 30), at(11, 0))];
        assert_eq!(
            check_blocks(DAY, Z, before_day(), &events, &ok, QUIET),
            Ok(())
        );
        // Em cima do evento.
        assert!(check_blocks(
            DAY,
            Z,
            before_day(),
            &events,
            &[(at(9, 30), at(10, 15))],
            QUIET
        )
        .is_err());
        // No silêncio (6h30 e 22h).
        assert!(check_blocks(
            DAY,
            Z,
            before_day(),
            &events,
            &[(at(6, 30), at(7, 15))],
            QUIET
        )
        .is_err());
        assert!(check_blocks(
            DAY,
            Z,
            before_day(),
            &events,
            &[(at(21, 45), at(22, 15))],
            QUIET
        )
        .is_err());
        // Dois blocos sobrepostos, passado e vazio.
        assert!(check_blocks(
            DAY,
            Z,
            before_day(),
            &[],
            &[(at(11, 0), at(12, 0)), (at(11, 30), at(12, 30))],
            QUIET
        )
        .is_err());
        assert!(check_blocks(DAY, Z, at(12, 0), &[], &[(at(11, 0), at(11, 30))], QUIET).is_err());
        assert!(check_blocks(DAY, Z, before_day(), &[], &[], QUIET).is_err());
    }
}
