// O `tick` do resumo e dos vigias (J9.1 a J9.4): decide o que roda agora, o que fica devido e o que
// sai na dose. Não faz E/S, não chama modelo e não escreve em log; quem lê as fontes e entrega é
// `mod.rs`. O relógio entra em `Env` (nos testes, um falso).
//
// Regras (D10, D19, D22, D25):
// - o resumo sai no horário do dono, uma vez por dia; se o PC estava desligado, na primeira
//   checagem depois do horário;
// - cada vigia roda no seu intervalo; se a janela passou inteira (PC desligado) ela é pulada, nunca
//   recuperada; 10 falhas seguidas desligam o vigia;
// - 30 min antes de um compromisso sai o contexto, na hora (fora do silêncio);
// - o resto sai na dose da J6 (silêncio e agrupamento).

use super::ci::{CiInfo, CiState};
use super::estado::{Kind, Pend, RadarRef, Res, State, Vigia, MAX_FAILURES, MIN_MS, QUOTA_LOW_PCT};
use crate::agenda::plano::{day_after, Quiet};
use crate::proativo::dose::{Due, Kind as DoseKind};
use crate::proativo::motor::day_string;
use crate::tasks::model::{local_parts_at, utc_ms_from_local};

/// O aviso sai quando falta no máximo isto para o compromisso.
pub const BEFORE_MS: i64 = 30 * MIN_MS;
/// Janela limitada após `end_ms` em que o acompanhamento pós-reunião pode ser disparado.
pub const AFTER_WINDOW_MS: i64 = 60 * MIN_MS;
/// Teto limitado de espera após `end_ms` enquanto uma nota sobreposta ainda grava/transcreve/resume.
pub const AFTER_NOTE_WAIT_MS: i64 = 15 * MIN_MS;
/// A agenda é relida no máximo a cada 5 min, numa janela de 2 h atrás até 2 h à frente.
pub const EVENTS_EVERY_MS: i64 = 5 * MIN_MS;
pub const EVENTS_LOOKBACK_MS: i64 = 2 * 3_600_000;
pub const EVENTS_WINDOW_MS: i64 = 2 * 3_600_000;
/// O agendador acorda no máximo a cada 60 s.
pub const MAX_SLEEP_MS: i64 = 60_000;

/// Um compromisso da agenda. Título e metadados de participantes só vivem em memória (nunca vão ao arquivo).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Evento {
    pub key: String,
    pub start_ms: i64,
    pub end_ms: i64,
    pub title: String,
    pub attendees: Vec<String>,
    pub attendee_emails: Vec<String>,
    pub organizer: Option<String>,
    pub description: Option<String>,
}

/// Resultado de uma leitura de fonte do radar (sem texto de página nem URL).
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum RadarReading {
    /// Leitura válida comparada por `web::radar::comparar` e avaliada por `vigia::radar::avaliar`.
    Comparado {
        /// Nova referência boa (em `ReferenciaInicial` ou `Mudanca`); `None` em `SemMudanca`.
        nova_ref: Option<RadarRef>,
        /// `true` quando uma mudança relevante foi aceita em `EstadoRadar.fila`.
        mudou: bool,
    },
    /// Leitura preservada (bloqueio, adiamento, login vencido, parcial, seletor ausente):
    /// mantém a referência anterior sem alertar.
    Preservada,
    /// Falha técnica de leitura: mantém a referência anterior e conta falha (10 seguidas -> desliga).
    Falha,
}

/// Resultado de uma leitura de PRs do GitHub para `Kind::PrStatus` (MC10).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct PrStatusReading {
    /// Chaves de deduplicação dos eventos detectados agora.
    pub event_keys: Vec<String>,
    /// Uma chave `mc:{repo}:pr:{number}:aberta` para cada PR aberta agora.
    pub open_keys: Vec<String>,
    /// Prefixos `mc:{repo}:pr:{number}:` das PRs presentes na leitura atual (para poda segura de `seen`).
    pub active_prefixes: Vec<String>,
    /// `true` quando a leitura falhou (timeout, erro, limite de uso, deslogado).
    pub failed: bool,
    /// `true` quando a falha foi por limite de uso da API (recuo mínimo de 15 min).
    pub rate_limited: bool,
}

/// Chaves que ainda não foram vistas. Integrada ou fechada só é novidade para uma PR que o vigia já
/// viu aberta: o GitHub ordena por atualização, e um comentário traz uma PR antiga de volta à lista.
pub(crate) fn pr_novas(v: &Vigia, event_keys: &[String]) -> Vec<String> {
    if !v.seeded {
        return Vec::new();
    }
    event_keys
        .iter()
        .filter(|k| !v.seen.contains(k))
        .filter(|k| {
            let mut partes = k.rsplitn(3, ':');
            let estado = partes.next().unwrap_or_default();
            if !matches!(estado, "integrada" | "fechada_sem_merge") {
                return true;
            }
            partes
                .nth(1)
                .is_some_and(|pr| v.seen.contains(&format!("{pr}:aberta")))
        })
        .cloned()
        .collect()
}

/// Teto de recuo exponencial (1 hora) e piso para limite de uso (15 min), só para `Kind::PrStatus`.
pub const PR_BACKOFF_CAP_MS: i64 = 60 * MIN_MS;
pub const PR_RATE_LIMIT_MIN_MS: i64 = 15 * MIN_MS;

/// Recuo exponencial (ms) após `failures` falhas seguidas em `Kind::PrStatus`.
pub(crate) fn calcular_recuo_ms(failures: u32, interval_min: i64, rate_limited: bool) -> i64 {
    let base = interval_min.max(1).saturating_mul(MIN_MS);
    let shift = failures.saturating_sub(1).min(6);
    let exp = base.saturating_mul(1_i64 << shift).min(PR_BACKOFF_CAP_MS);
    if rate_limited {
        exp.clamp(PR_RATE_LIMIT_MIN_MS, PR_BACKOFF_CAP_MS)
    } else {
        exp
    }
}

/// O que a leitura de um vigia trouxe.
#[derive(Clone, Debug, PartialEq)]
pub enum Reading {
    /// As chaves (hash) do que satisfaz o vigia agora: mensagem nova, e-mail novo, tarefa de hoje.
    Keys(Vec<String>),
    Ci(CiInfo),
    /// O saldo da pior assinatura conhecida; `None` quando nenhum dado está atual.
    Quota(Option<f64>),
    /// Resultado de uma leitura de fonte do radar.
    Radar(RadarReading),
    /// Resultado de uma leitura de PRs (MC10).
    PrStatus(PrStatusReading),
    /// A fonte não respondeu.
    Failed,
}

/// As fontes, já lidas. Em produção é o que `mod.rs` juntou; nos testes, um falso.
pub trait Fontes {
    fn reading(&self, vigia: &Vigia) -> Reading;
    fn events(&self) -> Vec<Evento>;
    /// Indica se uma nota do Anotador sobreposta ao evento ainda está gravando, transcrevendo ou resumindo.
    fn note_in_flight(&self, _event: &Evento) -> bool {
        false
    }
}

pub struct Env<'a> {
    pub now_ms: i64,
    pub zone: &'a str,
    pub quiet: Quiet,
}

#[derive(Debug, Default)]
pub struct Out {
    pub released: Vec<Pend>,
    /// Os vigias que dispararam neste ciclo (id e tipo), para o gancho das rotinas.
    pub fired: Vec<(String, Kind)>,
    /// Os vigias cuja janela foi pulada neste ciclo (`Res::Skipped`), para o registro opaco.
    pub skipped: Vec<String>,
    pub changed: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Turn {
    Wait,
    Run,
    /// A janela passou inteira sem o Lumen: pula (D10).
    Skip,
}

pub fn turn_of(v: &Vigia, now_ms: i64) -> Turn {
    if !v.enabled || v.next_ms > now_ms {
        return Turn::Wait;
    }
    if v.kind == Kind::PrStatus && v.backoff_until_ms > now_ms {
        return Turn::Wait;
    }
    if v.next_ms > 0 && now_ms - v.next_ms > v.interval_ms() {
        return Turn::Skip;
    }
    Turn::Run
}

/// O que ler neste ciclo: só os vigias que vão rodar.
pub struct Plan {
    pub read: Vec<Vigia>,
    pub events: bool,
}

pub fn plan(state: &State, now_ms: i64) -> Plan {
    Plan {
        read: state
            .vigias
            .iter()
            .filter(|v| turn_of(v, now_ms) == Turn::Run)
            .cloned()
            .collect(),
        events: state.before_on || state.after_on,
    }
}

/// O resumo é devido? Ligado, ainda não foi hoje e já passou do horário.
pub fn summary_due(state: &State, now_ms: i64, zone: &str) -> bool {
    if !state.summary_on || state.summary_day == day_string(now_ms, zone) {
        return false;
    }
    let (_, _, _, hour, min) = local_parts_at(now_ms, zone);
    hour * 60 + min >= state.summary_hour * 60 + state.summary_min
}

/// Aplica a leitura a um vigia: devolve o resultado e se avisa ou se foi desligado.
pub(crate) fn evaluate(v: &mut Vigia, reading: Reading, now_ms: i64) -> (Res, bool, bool) {
    v.next_ms = now_ms + v.interval_ms();
    fn fail(v: &mut Vigia) -> bool {
        v.failures += 1;
        if v.failures >= MAX_FAILURES {
            v.enabled = false;
            v.off_by_failures = true;
            return true;
        }
        false
    }
    match reading {
        Reading::Failed => {
            let off = fail(v);
            (if off { Res::Disabled } else { Res::Failed }, false, off)
        }
        Reading::Ci(info) => match info.state {
            CiState::Unknown => {
                let off = fail(v);
                (if off { Res::Disabled } else { Res::Unknown }, false, off)
            }
            CiState::Failed if !v.seen.contains(&info.run_key) => {
                v.failures = 0;
                v.remember(info.run_key);
                (Res::Alert, true, false)
            }
            _ => {
                v.failures = 0;
                (Res::Ok, false, false)
            }
        },
        Reading::Quota(None) => (Res::Unknown, false, false),
        Reading::Quota(Some(pct)) => {
            v.failures = 0;
            if pct >= QUOTA_LOW_PCT {
                v.seen.clear();
                return (Res::Ok, false, false);
            }
            if v.seen.iter().any(|k| k == "low") {
                return (Res::Ok, false, false);
            }
            v.remember("low".into());
            (Res::Alert, true, false)
        }
        Reading::Keys(keys) => {
            v.failures = 0;
            let first = v.kind.seeds_first() && !v.seeded;
            v.seeded = true;
            let any = keys.iter().any(|k| !v.seen.contains(k));
            v.reconcile_seen(keys);
            if any && !first {
                if v.kind == Kind::GroupKeyword
                    && v.last_alert_ms > 0
                    && now_ms - v.last_alert_ms < v.effective_cooldown_ms()
                {
                    return (Res::Ok, false, false);
                }
                if v.kind == Kind::GroupKeyword {
                    v.last_alert_ms = now_ms;
                }
                (Res::Alert, true, false)
            } else {
                (Res::Ok, false, false)
            }
        }
        Reading::Radar(r) => match r {
            RadarReading::Comparado { nova_ref, mudou } => {
                v.failures = 0;
                v.seeded = true;
                if let Some(ref_boa) = nova_ref {
                    v.radar_ref = Some(ref_boa);
                }
                // A entrega de avisos do radar passa por `EstadoRadar.fila` + `vigia::radar::soltar`
                // para evitar dose dupla; aqui só marcamos o histórico do vigia.
                (if mudou { Res::Alert } else { Res::Ok }, false, false)
            }
            RadarReading::Preservada => (Res::Unknown, false, false),
            RadarReading::Falha => {
                let off = fail(v);
                (if off { Res::Disabled } else { Res::Failed }, false, off)
            }
        },
        Reading::PrStatus(r) => {
            if r.failed {
                let off = fail(v);
                let recuo = calcular_recuo_ms(v.failures, v.interval_min, r.rate_limited);
                v.backoff_until_ms = now_ms + recuo;
                v.next_ms = v.backoff_until_ms;
                return (if off { Res::Disabled } else { Res::Failed }, false, off);
            }
            v.failures = 0;
            v.backoff_until_ms = 0;
            v.next_ms = now_ms + v.interval_ms();
            let any = !pr_novas(v, &r.event_keys).is_empty();
            v.seeded = true;
            v.reconcile_pr_seen(
                &r.active_prefixes,
                r.event_keys.into_iter().chain(r.open_keys).collect(),
            );
            if any {
                (Res::Alert, true, false)
            } else {
                (Res::Ok, false, false)
            }
        }
    }
}

/// Estado intermediário de um ciclo após avaliar vigias, resumo e compromissos, antes da
/// chamada única a `Doser::release`.
#[derive(Debug)]
pub struct TickPrep {
    before: State,
    fired: Vec<(String, Kind)>,
    skipped: Vec<String>,
    due: Vec<Due>,
}

impl TickPrep {
    pub fn due(&self) -> &[Due] {
        &self.due
    }
}

/// Primeira fase do ciclo: roda o que é devido, atualiza `state.pending` e monta os `Due`
/// prontos para o `Doser`.
pub fn prepare_tick(state: &mut State, env: &Env, fontes: &dyn Fontes) -> TickPrep {
    let before = state.clone();
    let now = env.now_ms;
    let mut fired: Vec<(String, Kind)> = Vec::new();
    let mut skipped: Vec<String> = Vec::new();

    // J9.2, J9.3: os vigias.
    for i in 0..state.vigias.len() {
        match turn_of(&state.vigias[i], now) {
            Turn::Wait => {}
            Turn::Skip => {
                let v = &mut state.vigias[i];
                v.next_ms = now + v.interval_ms();
                let id = v.id.clone();
                state.note(&id, now, Res::Skipped);
                skipped.push(id);
            }
            Turn::Run => {
                let snapshot = state.vigias[i].clone();
                let reading = fontes.reading(&snapshot);
                let (res, alert, disabled) = evaluate(&mut state.vigias[i], reading, now);
                let (id, kind) = (snapshot.id.clone(), snapshot.kind);
                state.note(&id, now, res);
                if alert {
                    state.push_pending(super::estado::What::Alert, &id, now, 0);
                    fired.push((id.clone(), kind));
                }
                if disabled {
                    state.push_pending(super::estado::What::Disabled, &id, now, 0);
                }
            }
        }
    }

    // J9.1: o resumo do dia (D19: se o PC estava desligado, sai na primeira checagem depois do horário).
    if summary_due(state, now, env.zone) {
        state.summary_day = day_string(now, env.zone);
        state.push_pending(super::estado::What::Summary, "resumo", now, 0);
    }

    // J9.4: 30 min antes de um compromisso, uma vez por evento.
    if state.before_on {
        for e in fontes.events() {
            let until = e.start_ms - now;
            if until > 0 && until <= BEFORE_MS && !state.before_told.contains(&e.key) {
                state.told_before(&e.key);
                state.push_pending(super::estado::What::Before, &e.key, now, e.start_ms);
            }
        }
    }
    // O compromisso que já começou não se avisa mais; desligado, nada de "antes" fica na fila.
    let on = state.before_on;
    state
        .pending
        .retain(|p| p.what != super::estado::What::Before || (on && p.start_ms > now));

    // Pós-reunião: após o término de um compromisso, dentro da janela limitada, uma vez por evento.
    if state.after_on {
        for e in fontes.events() {
            if e.end_ms <= e.start_ms {
                continue;
            }
            let since_end = now - e.end_ms;
            if (0..=AFTER_WINDOW_MS).contains(&since_end) && !state.after_told.contains(&e.key) {
                if since_end < AFTER_NOTE_WAIT_MS && fontes.note_in_flight(&e) {
                    continue;
                }
                state.told_after(&e.key);
                state.push_pending(super::estado::What::After, &e.key, now, e.end_ms);
            }
        }
    }
    // Se desligou ou a janela pós-reunião expirou, descarta os pendentes de "depois".
    let after_on = state.after_on;
    state.pending.retain(|p| {
        p.what != super::estado::What::After
            || (after_on && p.start_ms <= now && now - p.start_ms <= AFTER_WINDOW_MS)
    });

    // A dose da J6: só o "antes" e vigia de grupo marcado como urgente passam na hora; o resto sai agrupado, e nada sai no silêncio.
    let due: Vec<Due> = state
        .pending
        .iter()
        .map(|p| {
            let is_urgent_group = p.what == super::estado::What::Alert
                && state
                    .vigias
                    .iter()
                    .any(|v| v.id == p.who && v.kind == Kind::GroupKeyword && v.urgent);
            Due {
                key: p.key.clone(),
                kind: if p.what == super::estado::What::Before || is_urgent_group {
                    DoseKind::Waiting
                } else {
                    DoseKind::Suggestion
                },
            }
        })
        .collect();

    TickPrep {
        before,
        fired,
        skipped,
        due,
    }
}

/// Segunda fase do ciclo: aplica as chaves liberadas pelo `Doser`, drena `state.pending` e
/// devolve o [`Out`] final.
pub fn finish_tick(state: &mut State, prep: TickPrep, released_keys: &[&str], now: i64) -> Out {
    let released: Vec<Pend> = state
        .pending
        .iter()
        .filter(|p| released_keys.contains(&p.key.as_str()))
        .cloned()
        .collect();
    state
        .pending
        .retain(|p| !released_keys.contains(&p.key.as_str()));
    for p in &released {
        match p.what {
            super::estado::What::Summary => state.note("resumo", now, Res::Sent),
            super::estado::What::Before => state.note("antes", now, Res::Sent),
            super::estado::What::After => state.note("depois", now, Res::Sent),
            _ => {}
        }
    }

    Out {
        released,
        fired: prep.fired,
        skipped: prep.skipped,
        changed: *state != prep.before,
    }
}

/// Quando o agendador precisa acordar de novo; `None` quando não há nada ligado nem devido (a
/// tarefa então termina e não sobra timer nenhum).
pub fn next_wake_ms(state: &State, now_ms: i64, zone: &str) -> Option<i64> {
    let mut wake: Option<i64> = None;
    let mut take = |ms: i64| wake = Some(wake.map_or(ms, |w| w.min(ms)));
    for v in state.vigias.iter().filter(|v| v.enabled) {
        let target = if v.kind == Kind::PrStatus {
            v.backoff_until_ms.max(v.next_ms)
        } else {
            v.next_ms
        };
        take(target.max(now_ms));
    }
    if state.summary_on {
        let at = |day: (i64, i64, i64)| {
            utc_ms_from_local(
                day.0,
                day.1,
                day.2,
                state.summary_hour,
                state.summary_min,
                zone,
            )
        };
        if state.summary_day == day_string(now_ms, zone) {
            take(at(day_after(now_ms, zone, 1)));
        } else {
            take(at(day_after(now_ms, zone, 0)).max(now_ms));
        }
    }
    if state.before_on || state.after_on || !state.pending.is_empty() {
        take(now_ms + MAX_SLEEP_MS);
    }
    wake
}

/// Um ciclo: roda o que é devido, enfileira o resumo e o "antes do compromisso" e solta o que a dose
/// deixa sair agora.
#[cfg(test)]
pub fn tick(
    state: &mut State,
    doser: &mut crate::proativo::dose::Doser,
    env: &Env,
    fontes: &dyn Fontes,
) -> Out {
    let prep = prepare_tick(state, env, fontes);
    let release = doser.release(prep.due.clone(), env.now_ms, env.zone, env.quiet);
    let go: Vec<&str> = release
        .now
        .iter()
        .chain(release.group.iter())
        .map(|d| d.key.as_str())
        .collect();
    finish_tick(state, prep, &go, env.now_ms)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agenda::plano::QUIET;
    use crate::proativo::dose::tests::{FakeClock, ZONE};
    use crate::proativo::dose::{Clock, Doser};
    use crate::vigia::estado::What;
    use std::cell::RefCell;
    use std::collections::{HashMap, HashSet};

    /// As fontes falsas: uma leitura por vigia e uma lista de compromissos.
    #[derive(Default)]
    struct Fake {
        readings: RefCell<HashMap<String, Reading>>,
        events: RefCell<Vec<Evento>>,
        in_flight_notes: RefCell<HashSet<String>>,
        reads: RefCell<usize>,
    }

    impl Fake {
        fn set(&self, id: &str, r: Reading) {
            self.readings.borrow_mut().insert(id.into(), r);
        }
    }

    impl Fontes for Fake {
        fn reading(&self, v: &Vigia) -> Reading {
            *self.reads.borrow_mut() += 1;
            self.readings
                .borrow()
                .get(&v.id)
                .cloned()
                .unwrap_or(Reading::Failed)
        }
        fn events(&self) -> Vec<Evento> {
            self.events.borrow().clone()
        }
        fn note_in_flight(&self, event: &Evento) -> bool {
            self.in_flight_notes.borrow().contains(&event.key)
        }
    }

    fn env(clock: &FakeClock) -> Env<'static> {
        Env {
            now_ms: clock.now_ms(),
            zone: ZONE,
            quiet: QUIET,
        }
    }

    fn vigia(id: &str, kind: Kind, interval: i64) -> Vigia {
        Vigia {
            id: id.into(),
            kind,
            interval_min: interval,
            enabled: true,
            ..Vigia::default()
        }
    }

    fn kinds(out: &Out) -> Vec<What> {
        out.released.iter().map(|p| p.what).collect()
    }

    #[test]
    fn the_summary_goes_out_at_the_chosen_time_once_a_day() {
        let clock = FakeClock::at(2026, 12, 7, 7, 59);
        let mut state = State {
            summary_on: true,
            ..State::default()
        };
        let mut doser = Doser::default();
        let fake = Fake::default();
        // 7h59: ainda não (e 7h59 ainda é silêncio).
        assert!(tick(&mut state, &mut doser, &env(&clock), &fake)
            .released
            .is_empty());
        clock.advance_min(1);
        let out = tick(&mut state, &mut doser, &env(&clock), &fake);
        assert_eq!(kinds(&out), vec![What::Summary]);
        assert!(out.changed);
        // O mesmo dia: não repete.
        clock.advance_min(60);
        assert!(tick(&mut state, &mut doser, &env(&clock), &fake)
            .released
            .is_empty());
        // O dia seguinte, no horário: sai de novo.
        clock.advance_min(23 * 60);
        assert_eq!(
            kinds(&tick(&mut state, &mut doser, &env(&clock), &fake)),
            vec![What::Summary]
        );
    }

    #[test]
    fn after_the_pc_was_off_the_summary_goes_out_at_the_first_check_of_the_day() {
        // O resumo é às 8h; o PC estava desligado e abre às 13h40.
        let clock = FakeClock::at(2026, 12, 7, 13, 40);
        let mut state = State {
            summary_on: true,
            summary_day: "2026-12-06".into(),
            ..State::default()
        };
        let mut doser = Doser::default();
        let out = tick(&mut state, &mut doser, &env(&clock), &Fake::default());
        assert_eq!(kinds(&out), vec![What::Summary]);
        assert_eq!(state.summary_day, "2026-12-07");
        // No dia seguinte, abrindo antes do horário: só espera o horário.
        let early = FakeClock::at(2026, 12, 8, 7, 5);
        assert!(tick(
            &mut state,
            &mut Doser::default(),
            &env(&early),
            &Fake::default()
        )
        .released
        .is_empty());
        assert!(!summary_due(&state, early.now_ms(), ZONE));
    }

    #[test]
    fn the_summary_waits_for_the_quiet_hours_to_end() {
        let clock = FakeClock::at(2026, 12, 7, 23, 30);
        let mut state = State {
            summary_on: true,
            summary_hour: 23,
            summary_min: 0,
            ..State::default()
        };
        let mut doser = Doser::default();
        let fake = Fake::default();
        assert!(tick(&mut state, &mut doser, &env(&clock), &fake)
            .released
            .is_empty());
        assert_eq!(state.pending.len(), 1, "fica na fila");
        assert_eq!(state.summary_day, "2026-12-07");
        clock.advance_min(7 * 60 + 29); // 6h59
        assert!(tick(&mut state, &mut doser, &env(&clock), &fake)
            .released
            .is_empty());
        clock.advance_min(1); // 7h00
        assert_eq!(
            kinds(&tick(&mut state, &mut doser, &env(&clock), &fake)),
            vec![What::Summary]
        );
    }

    #[test]
    fn a_missed_window_is_skipped_not_recovered() {
        let clock = FakeClock::at(2026, 12, 7, 10, 0);
        let mut state = State::default();
        state.vigias.push(Vigia {
            next_ms: clock.now_ms(),
            ..vigia("vg-1", Kind::Quota, 15)
        });
        let mut doser = Doser::default();
        let fake = Fake::default();
        fake.set("vg-1", Reading::Quota(Some(50.0)));
        // Rodou no horário: lê e grava a próxima execução.
        tick(&mut state, &mut doser, &env(&clock), &fake);
        assert_eq!(*fake.reads.borrow(), 1);
        assert_eq!(state.vigias[0].next_ms, clock.now_ms() + 15 * MIN_MS);
        // O PC ficou desligado por 3 h: a janela passou inteira. Não lê, registra "pulada" e agenda dali.
        clock.advance_min(180);
        tick(&mut state, &mut doser, &env(&clock), &fake);
        assert_eq!(*fake.reads.borrow(), 1, "nada recuperado");
        assert_eq!(state.history.last().unwrap().result, Res::Skipped);
        assert_eq!(state.vigias[0].next_ms, clock.now_ms() + 15 * MIN_MS);
        // Um atraso pequeno (menos de um intervalo) ainda roda.
        clock.advance_min(15 + 5);
        tick(&mut state, &mut doser, &env(&clock), &fake);
        assert_eq!(*fake.reads.borrow(), 2);
    }

    #[test]
    fn a_vigia_is_turned_off_on_the_tenth_failure_in_a_row() {
        let clock = FakeClock::at(2026, 12, 7, 12, 0);
        let mut state = State::default();
        state.vigias.push(vigia("vg-1", Kind::Mail, 5));
        let mut doser = Doser::default();
        let fake = Fake::default(); // sem leitura: a fonte não responde
        for n in 1..=9 {
            tick(&mut state, &mut doser, &env(&clock), &fake);
            assert!(state.vigias[0].enabled, "falha {n}");
            assert_eq!(state.vigias[0].failures, n);
            clock.advance_min(5);
        }
        let out = tick(&mut state, &mut doser, &env(&clock), &fake);
        assert!(!state.vigias[0].enabled && state.vigias[0].off_by_failures);
        assert_eq!(state.history.last().unwrap().result, Res::Disabled);
        assert_eq!(kinds(&out), vec![What::Disabled]);
        // Desligado: não lê mais.
        let reads = *fake.reads.borrow();
        clock.advance_min(60);
        tick(&mut state, &mut doser, &env(&clock), &fake);
        assert_eq!(*fake.reads.borrow(), reads);
    }

    #[test]
    fn a_good_reading_resets_the_failures() {
        let clock = FakeClock::at(2026, 12, 7, 12, 0);
        let mut state = State::default();
        state.vigias.push(vigia("vg-1", Kind::Mail, 5));
        let mut doser = Doser::default();
        let fake = Fake::default();
        for _ in 0..9 {
            tick(&mut state, &mut doser, &env(&clock), &fake);
            clock.advance_min(5);
        }
        fake.set("vg-1", Reading::Keys(vec![]));
        tick(&mut state, &mut doser, &env(&clock), &fake);
        assert_eq!(state.vigias[0].failures, 0);
    }

    #[test]
    fn the_notice_comes_30_minutes_before_the_event_once_and_at_once() {
        let clock = FakeClock::at(2026, 12, 7, 14, 0);
        let start = clock.now_ms() + 45 * MIN_MS;
        let mut state = State {
            before_on: true,
            ..State::default()
        };
        let mut doser = Doser::default();
        let fake = Fake::default();
        fake.events.borrow_mut().push(Evento {
            key: "ev-1".into(),
            start_ms: start,
            end_ms: start + 30 * MIN_MS,
            title: "Reunião sintética".into(),
            ..Evento::default()
        });
        // 14h00: faltam 45 min, nada.
        assert!(tick(&mut state, &mut doser, &env(&clock), &fake)
            .released
            .is_empty());
        clock.advance_min(14); // faltam 31 min
        assert!(tick(&mut state, &mut doser, &env(&clock), &fake)
            .released
            .is_empty());
        clock.advance_min(1); // faltam 30 min: sai na hora
        let out = tick(&mut state, &mut doser, &env(&clock), &fake);
        assert_eq!(kinds(&out), vec![What::Before]);
        assert_eq!(out.released[0].who, "ev-1");
        assert_eq!(out.released[0].start_ms, start);
        // Uma vez só.
        clock.advance_min(1);
        assert!(tick(&mut state, &mut doser, &env(&clock), &fake)
            .released
            .is_empty());
        assert_eq!(state.history.iter().filter(|h| h.id == "antes").count(), 1);
    }

    #[test]
    fn the_notice_before_waits_for_the_quiet_to_end_and_is_dropped_if_the_event_started() {
        let clock = FakeClock::at(2026, 12, 7, 6, 40);
        let mut state = State {
            before_on: true,
            ..State::default()
        };
        let mut doser = Doser::default();
        let fake = Fake::default();
        // Compromisso às 7h10: o aviso é devido às 6h40, ainda no silêncio.
        fake.events.borrow_mut().push(Evento {
            key: "ev-1".into(),
            start_ms: clock.now_ms() + 30 * MIN_MS,
            end_ms: clock.now_ms() + 60 * MIN_MS,
            title: "x".into(),
            ..Evento::default()
        });
        assert!(tick(&mut state, &mut doser, &env(&clock), &fake)
            .released
            .is_empty());
        assert_eq!(state.pending.len(), 1);
        clock.advance_min(20); // 7h00: o silêncio acabou, o evento ainda não começou
        assert_eq!(
            kinds(&tick(&mut state, &mut doser, &env(&clock), &fake)),
            vec![What::Before]
        );
        // Outro evento cujo aviso ficou na fila até depois do começo: some sem avisar.
        let mut state = State {
            before_on: true,
            ..State::default()
        };
        let late = FakeClock::at(2026, 12, 7, 6, 55);
        fake.events.borrow_mut().clear();
        fake.events.borrow_mut().push(Evento {
            key: "ev-2".into(),
            start_ms: late.now_ms() + 10 * MIN_MS,
            end_ms: late.now_ms() + 40 * MIN_MS,
            title: "y".into(),
            ..Evento::default()
        });
        tick(&mut state, &mut Doser::default(), &env(&late), &fake);
        assert_eq!(state.pending.len(), 1);
        let after = FakeClock::at(2026, 12, 7, 7, 6);
        assert!(tick(
            &mut state,
            &mut Doser::default(),
            &env(&after),
            &Fake::default()
        )
        .released
        .is_empty());
        assert!(state.pending.is_empty());
    }

    #[test]
    fn only_the_notice_before_passes_at_once_the_alerts_are_grouped() {
        let clock = FakeClock::at(2026, 12, 7, 10, 0);
        let mut state = State {
            before_on: true,
            ..State::default()
        };
        state.vigias.push(vigia("vg-1", Kind::Message, 1));
        state.vigias.push(vigia("vg-2", Kind::Quota, 1));
        let mut doser = Doser::default();
        let fake = Fake::default();
        fake.set("vg-1", Reading::Keys(vec![]));
        fake.set("vg-2", Reading::Quota(Some(10.0)));
        // 10h00: o primeiro grupo sai (nada saiu antes): o alerta da cota.
        let out = tick(&mut state, &mut doser, &env(&clock), &fake);
        assert_eq!(kinds(&out), vec![What::Alert]);
        assert_eq!(out.fired, vec![("vg-2".to_string(), Kind::Quota)]);
        // 10h01: chega mensagem; o alerta fica esperando o grupo (2 h).
        clock.advance_min(1);
        fake.set("vg-1", Reading::Keys(vec!["m1".into()]));
        assert!(tick(&mut state, &mut doser, &env(&clock), &fake)
            .released
            .is_empty());
        assert_eq!(state.pending.len(), 1);
        // Mas um compromisso em 30 min passa na hora, sem levar o grupo.
        fake.events.borrow_mut().push(Evento {
            key: "ev-1".into(),
            start_ms: clock.now_ms() + 20 * MIN_MS,
            end_ms: clock.now_ms() + 50 * MIN_MS,
            title: "z".into(),
            ..Evento::default()
        });
        clock.advance_min(1);
        let out = tick(&mut state, &mut doser, &env(&clock), &fake);
        assert_eq!(kinds(&out), vec![What::Before]);
        assert_eq!(state.pending.len(), 1);
        // Duas horas depois do primeiro grupo, o alerta sai.
        clock.advance_min(120);
        assert_eq!(
            kinds(&tick(&mut state, &mut doser, &env(&clock), &fake)),
            vec![What::Alert]
        );
    }

    #[test]
    fn message_and_mail_vigias_seed_first_and_then_alert_only_on_what_is_new() {
        let clock = FakeClock::at(2026, 12, 7, 10, 0);
        let mut state = State::default();
        state.vigias.push(vigia("vg-1", Kind::Message, 1));
        let mut doser = Doser::default();
        let fake = Fake::default();
        fake.set("vg-1", Reading::Keys(vec!["m1".into()]));
        assert!(
            tick(&mut state, &mut doser, &env(&clock), &fake)
                .fired
                .is_empty(),
            "o que já existia não avisa"
        );
        clock.advance_min(1);
        assert!(tick(&mut state, &mut doser, &env(&clock), &fake)
            .fired
            .is_empty());
        clock.advance_min(1);
        fake.set("vg-1", Reading::Keys(vec!["m1".into(), "m2".into()]));
        assert_eq!(
            tick(&mut state, &mut doser, &env(&clock), &fake)
                .fired
                .len(),
            1
        );
        clock.advance_min(1);
        assert!(
            tick(&mut state, &mut doser, &env(&clock), &fake)
                .fired
                .is_empty(),
            "a mesma mensagem não avisa duas vezes"
        );
    }

    #[test]
    fn the_quota_vigia_warns_once_below_20_and_rearms_when_it_recovers() {
        let clock = FakeClock::at(2026, 12, 7, 10, 0);
        let mut state = State::default();
        state.vigias.push(vigia("vg-1", Kind::Quota, 1));
        let mut doser = Doser::default();
        let fake = Fake::default();
        let mut run = |pct: Option<f64>, state: &mut State| {
            fake.set("vg-1", Reading::Quota(pct));
            clock.advance_min(1);
            tick(state, &mut doser, &env(&clock), &fake).fired.len()
        };
        assert_eq!(run(Some(19.0), &mut state), 1);
        assert_eq!(run(Some(15.0), &mut state), 0);
        assert_eq!(
            run(None, &mut state),
            0,
            "sem dado atual: nem avisa nem conta falha"
        );
        assert_eq!(state.vigias[0].failures, 0);
        assert_eq!(run(Some(40.0), &mut state), 0);
        assert_eq!(run(Some(5.0), &mut state), 1);
        assert_eq!(run(Some(20.0), &mut state), 0, "20 % não é abaixo de 20 %");
    }

    fn ci(state: CiState, run: &str) -> CiInfo {
        CiInfo {
            state,
            run_key: run.into(),
            sha: "abc1234".into(),
            workflow: "CI".into(),
            ..CiInfo::unknown()
        }
    }

    #[test]
    fn the_ci_vigia_warns_once_per_failed_run_and_a_failed_reading_is_never_green() {
        let clock = FakeClock::at(2026, 12, 7, 10, 0);
        let mut state = State::default();
        state.vigias.push(vigia("vg-1", Kind::Ci, 1));
        let mut doser = Doser::default();
        let fake = Fake::default();
        let mut run = |r: Reading, state: &mut State| {
            fake.set("vg-1", r);
            clock.advance_min(1);
            tick(state, &mut doser, &env(&clock), &fake).fired.len()
        };
        assert_eq!(run(Reading::Ci(ci(CiState::Failed, "ci-1")), &mut state), 1);
        assert_eq!(
            run(Reading::Ci(ci(CiState::Failed, "ci-1")), &mut state),
            0,
            "a mesma execução"
        );
        // Sem rede: desconhecido. Não avisa, não zera as falhas e não vira "passou".
        assert_eq!(run(Reading::Ci(CiInfo::unknown()), &mut state), 0);
        assert_eq!(state.vigias[0].failures, 1);
        assert_eq!(state.history.last().unwrap().result, Res::Unknown);
        assert_eq!(run(Reading::Ci(ci(CiState::Passed, "ci-2")), &mut state), 0);
        assert_eq!(state.vigias[0].failures, 0);
        assert_eq!(
            run(Reading::Ci(ci(CiState::Failed, "ci-3")), &mut state),
            1,
            "outra execução que falhou"
        );
    }

    #[test]
    fn a_ci_vigia_that_cannot_read_ten_times_is_turned_off() {
        let clock = FakeClock::at(2026, 12, 7, 10, 0);
        let mut state = State::default();
        state.vigias.push(vigia("vg-1", Kind::Ci, 1));
        let fake = Fake::default();
        fake.set("vg-1", Reading::Ci(CiInfo::unknown()));
        let mut doser = Doser::default();
        for _ in 0..10 {
            clock.advance_min(1);
            tick(&mut state, &mut doser, &env(&clock), &fake);
        }
        assert!(!state.vigias[0].enabled);
    }

    #[test]
    fn a_radar_vigia_preserves_reference_and_disables_after_ten_consecutive_failures() {
        let clock = FakeClock::at(2026, 12, 15, 10, 0);
        let mut state = State::default();
        state.vigias.push(vigia("vg-r", Kind::Radar, 30));
        let fake = Fake::default();
        let mut doser = Doser::default();

        // Primeira leitura estabelece referência inicial sem alerta.
        let ref0 = RadarRef {
            hash: "hash-inicial".into(),
            lido_em_ms: clock.now_ms(),
        };
        fake.set(
            "vg-r",
            Reading::Radar(RadarReading::Comparado {
                nova_ref: Some(ref0.clone()),
                mudou: false,
            }),
        );
        let out = tick(&mut state, &mut doser, &env(&clock), &fake);
        assert!(out.released.is_empty());
        assert_eq!(state.vigias[0].radar_ref, Some(ref0.clone()));
        assert_eq!(state.history.last().unwrap().result, Res::Ok);

        // Leitura preservada (bloqueio/login vencido/parcial) mantém a referência anterior.
        clock.advance_min(30);
        fake.set("vg-r", Reading::Radar(RadarReading::Preservada));
        let out = tick(&mut state, &mut doser, &env(&clock), &fake);
        assert!(out.released.is_empty());
        assert_eq!(state.vigias[0].radar_ref, Some(ref0.clone()));
        assert_eq!(state.vigias[0].failures, 0);
        assert_eq!(state.history.last().unwrap().result, Res::Unknown);

        // 10 falhas seguidas desligam o vigia e notificam com What::Disabled, mantendo a referência boa.
        fake.set("vg-r", Reading::Radar(RadarReading::Falha));
        for n in 1..=9 {
            clock.advance_min(30);
            tick(&mut state, &mut doser, &env(&clock), &fake);
            assert!(state.vigias[0].enabled, "falha {n}");
            assert_eq!(state.vigias[0].failures, n);
            assert_eq!(state.vigias[0].radar_ref, Some(ref0.clone()));
        }
        clock.advance_min(30);
        let out = tick(&mut state, &mut doser, &env(&clock), &fake);
        assert!(!state.vigias[0].enabled && state.vigias[0].off_by_failures);
        assert_eq!(state.vigias[0].radar_ref, Some(ref0));
        assert_eq!(state.history.last().unwrap().result, Res::Disabled);
        assert_eq!(kinds(&out), vec![What::Disabled]);
    }

    #[test]
    fn the_scheduler_has_nothing_to_wake_for_when_everything_is_off() {
        let clock = FakeClock::at(2026, 12, 7, 10, 0);
        let mut state = State::default();
        assert_eq!(next_wake_ms(&state, clock.now_ms(), ZONE), None);
        state.vigias.push(Vigia {
            enabled: false,
            ..vigia("vg-1", Kind::Quota, 5)
        });
        assert_eq!(next_wake_ms(&state, clock.now_ms(), ZONE), None);
        state.vigias[0].enabled = true;
        state.vigias[0].next_ms = clock.now_ms() + 3 * MIN_MS;
        assert_eq!(
            next_wake_ms(&state, clock.now_ms(), ZONE),
            Some(clock.now_ms() + 3 * MIN_MS)
        );
        // O resumo de hoje já saiu: o próximo é amanhã às 8h.
        state.vigias[0].enabled = false;
        state.summary_on = true;
        state.summary_day = "2026-12-07".into();
        assert_eq!(
            next_wake_ms(&state, clock.now_ms(), ZONE),
            Some(crate::tasks::model::utc_ms_from_local(
                2026, 12, 8, 8, 0, ZONE
            ))
        );
        state.summary_day.clear();
        clock.advance_min(-120); // 8h00
        assert_eq!(
            next_wake_ms(&state, clock.now_ms(), ZONE),
            Some(clock.now_ms())
        );
    }

    #[test]
    fn the_plan_reads_only_the_vigias_that_will_run() {
        let clock = FakeClock::at(2026, 12, 7, 10, 0);
        let mut state = State::default();
        state.vigias.push(vigia("a", Kind::Quota, 5));
        state.vigias.push(Vigia {
            next_ms: clock.now_ms() + MIN_MS,
            ..vigia("b", Kind::Quota, 5)
        });
        state.vigias.push(Vigia {
            enabled: false,
            ..vigia("c", Kind::Quota, 5)
        });
        state.vigias.push(Vigia {
            next_ms: clock.now_ms() - 20 * MIN_MS,
            ..vigia("d", Kind::Quota, 5)
        });
        let plan = plan(&state, clock.now_ms());
        assert_eq!(
            plan.read.iter().map(|v| v.id.as_str()).collect::<Vec<_>>(),
            vec!["a"]
        );
        assert!(!plan.events);
    }

    #[test]
    fn after_notice_fires_once_after_end_ms_and_drops_when_turned_off() {
        let clock = FakeClock::at(2026, 12, 7, 14, 0);
        let start = clock.now_ms() - 40 * MIN_MS;
        let end = clock.now_ms() - 5 * MIN_MS;
        let mut state = State {
            after_on: true,
            ..State::default()
        };
        assert!(plan(&state, clock.now_ms()).events);
        assert_eq!(
            next_wake_ms(&state, clock.now_ms(), ZONE),
            Some(clock.now_ms() + MAX_SLEEP_MS)
        );

        let mut doser = Doser::default();
        let fake = Fake::default();
        fake.events.borrow_mut().push(Evento {
            key: "ev-after-1".into(),
            start_ms: start,
            end_ms: end,
            title: "Alinhamento sintético".into(),
            ..Evento::default()
        });
        // Evento ainda em andamento não dispara `After`.
        fake.events.borrow_mut().push(Evento {
            key: "ev-ongoing".into(),
            start_ms: clock.now_ms() - 10 * MIN_MS,
            end_ms: clock.now_ms() + 20 * MIN_MS,
            title: "Em andamento".into(),
            ..Evento::default()
        });
        // Evento encerrado fora da janela (há mais de AFTER_WINDOW_MS) não dispara.
        fake.events.borrow_mut().push(Evento {
            key: "ev-old".into(),
            start_ms: clock.now_ms() - 120 * MIN_MS,
            end_ms: clock.now_ms() - 90 * MIN_MS,
            title: "Antigo".into(),
            ..Evento::default()
        });

        let out = tick(&mut state, &mut doser, &env(&clock), &fake);
        assert_eq!(kinds(&out), vec![What::After]);
        assert_eq!(out.released[0].who, "ev-after-1");
        assert_eq!(out.released[0].start_ms, end);
        assert!(state.after_told.contains(&"ev-after-1".to_string()));
        assert_eq!(state.history.iter().filter(|h| h.id == "depois").count(), 1);

        // Próximo ciclo não repete o evento já registrado em `after_told`.
        clock.advance_min(1);
        assert!(tick(&mut state, &mut doser, &env(&clock), &fake)
            .released
            .is_empty());

        // Durante horário de silêncio, `What::After` fica pendente e some se `after_on` for desligado.
        let quiet_clock = FakeClock::at(2026, 12, 7, 23, 10);
        let mut quiet_state = State {
            after_on: true,
            ..State::default()
        };
        let quiet_fake = Fake::default();
        quiet_fake.events.borrow_mut().push(Evento {
            key: "ev-quiet".into(),
            start_ms: quiet_clock.now_ms() - 35 * MIN_MS,
            end_ms: quiet_clock.now_ms() - 5 * MIN_MS,
            title: "Reunião noturna".into(),
            ..Evento::default()
        });
        let quiet_out = tick(
            &mut quiet_state,
            &mut Doser::default(),
            &env(&quiet_clock),
            &quiet_fake,
        );
        assert!(quiet_out.released.is_empty());
        assert_eq!(quiet_state.pending.len(), 1);
        assert_eq!(quiet_state.pending[0].what, What::After);

        quiet_state.after_on = false;
        quiet_clock.advance_min(1);
        let dropped = tick(
            &mut quiet_state,
            &mut Doser::default(),
            &env(&quiet_clock),
            &quiet_fake,
        );
        assert!(dropped.released.is_empty());
        assert!(quiet_state.pending.is_empty());
        assert_eq!(next_wake_ms(&quiet_state, quiet_clock.now_ms(), ZONE), None);
    }

    #[test]
    fn after_notice_defers_while_note_is_in_flight_then_fires_on_ready_or_wait_ceiling() {
        // Caso 1: nota termina antes do teto de 15 min -> dispara assim que fica pronta.
        let clock = FakeClock::at(2026, 12, 7, 15, 0);
        let start = clock.now_ms() - 30 * MIN_MS;
        let end = clock.now_ms();
        let mut state = State {
            after_on: true,
            ..State::default()
        };
        let mut doser = Doser::default();
        let fake = Fake::default();
        fake.events.borrow_mut().push(Evento {
            key: "ev-note-ready".into(),
            start_ms: start,
            end_ms: end,
            title: "Reunião gravada".into(),
            ..Evento::default()
        });
        fake.in_flight_notes
            .borrow_mut()
            .insert("ev-note-ready".into());

        // No término exato e aos 5 min, nota segue em processamento -> não marca `after_told` nem libera.
        let out0 = tick(&mut state, &mut doser, &env(&clock), &fake);
        assert!(out0.released.is_empty());
        assert!(state.pending.is_empty());
        assert!(!state.after_told.contains(&"ev-note-ready".to_string()));

        clock.advance_min(5);
        let out5 = tick(&mut state, &mut doser, &env(&clock), &fake);
        assert!(out5.released.is_empty());
        assert!(!state.after_told.contains(&"ev-note-ready".to_string()));

        // Aos 6 min, Anotador termina de resumir e acorda o agendador -> dispara imediatamente.
        fake.in_flight_notes.borrow_mut().remove("ev-note-ready");
        clock.advance_min(1);
        let out6 = tick(&mut state, &mut doser, &env(&clock), &fake);
        assert_eq!(kinds(&out6), vec![What::After]);
        assert_eq!(out6.released[0].who, "ev-note-ready");
        assert!(state.after_told.contains(&"ev-note-ready".to_string()));

        // Caso 2: nota trava além do teto de 15 min -> dispara no teto sem bloquear indefinidamente.
        let stall_clock = FakeClock::at(2026, 12, 7, 16, 0);
        let stall_end = stall_clock.now_ms();
        let mut stall_state = State {
            after_on: true,
            ..State::default()
        };
        let mut stall_doser = Doser::default();
        let stall_fake = Fake::default();
        stall_fake.events.borrow_mut().push(Evento {
            key: "ev-stalled".into(),
            start_ms: stall_end - 30 * MIN_MS,
            end_ms: stall_end,
            title: "Reunião travada".into(),
            ..Evento::default()
        });
        stall_fake
            .in_flight_notes
            .borrow_mut()
            .insert("ev-stalled".into());

        stall_clock.advance_min(14);
        assert!(tick(
            &mut stall_state,
            &mut stall_doser,
            &env(&stall_clock),
            &stall_fake
        )
        .released
        .is_empty());
        assert!(!stall_state.after_told.contains(&"ev-stalled".to_string()));

        stall_clock.advance_min(1); // 15 min == AFTER_NOTE_WAIT_MS
        let out_ceiling = tick(
            &mut stall_state,
            &mut stall_doser,
            &env(&stall_clock),
            &stall_fake,
        );
        assert_eq!(kinds(&out_ceiling), vec![What::After]);
        assert_eq!(out_ceiling.released[0].who, "ev-stalled");
        assert!(stall_state.after_told.contains(&"ev-stalled".to_string()));
        assert!(stall_state.pending.is_empty());
    }

    #[test]
    fn group_keyword_seeds_first_respects_cooldown_quiet_and_urgent_dose() {
        // Caso 1: não urgente — faz seed, respeita espera por grupo e respeita silêncio 22h-7h.
        let clock = FakeClock::at(2026, 12, 7, 10, 0);
        let mut state = State::default();
        state.vigias.push(Vigia {
            cooldown_min: 30,
            urgent: false,
            ..vigia("vg-g1", Kind::GroupKeyword, 10)
        });
        let mut doser = Doser::default();
        let fake = Fake::default();

        // Primeira leitura (10h00): seed sem alertar.
        fake.set("vg-g1", Reading::Keys(vec!["k1".into()]));
        assert!(tick(&mut state, &mut doser, &env(&clock), &fake)
            .fired
            .is_empty());

        // Nova mensagem aos 10h10: dispara (primeiro grupo da dose sai imediato fora do silêncio).
        clock.advance_min(10);
        fake.set("vg-g1", Reading::Keys(vec!["k1".into(), "k2".into()]));
        let out = tick(&mut state, &mut doser, &env(&clock), &fake);
        assert_eq!(out.fired, vec![("vg-g1".to_string(), Kind::GroupKeyword)]);
        assert_eq!(kinds(&out), vec![What::Alert]);

        // Nova mensagem aos 10h20 e 10h30 (dentro da espera de 30 min): suprimidas.
        clock.advance_min(10);
        fake.set(
            "vg-g1",
            Reading::Keys(vec!["k1".into(), "k2".into(), "k3".into()]),
        );
        assert!(tick(&mut state, &mut doser, &env(&clock), &fake)
            .fired
            .is_empty());
        clock.advance_min(10);
        fake.set(
            "vg-g1",
            Reading::Keys(vec!["k1".into(), "k2".into(), "k3".into(), "k4".into()]),
        );
        assert!(tick(&mut state, &mut doser, &env(&clock), &fake)
            .fired
            .is_empty());

        // Aos 10h40 (espera vencida): dispara novo alerta (entra no grupo da dose de 2h).
        clock.advance_min(10);
        fake.set(
            "vg-g1",
            Reading::Keys(vec![
                "k1".into(),
                "k2".into(),
                "k3".into(),
                "k4".into(),
                "k5".into(),
            ]),
        );
        let out_after_cd = tick(&mut state, &mut doser, &env(&clock), &fake);
        assert_eq!(
            out_after_cd.fired,
            vec![("vg-g1".to_string(), Kind::GroupKeyword)]
        );
        assert!(
            out_after_cd.released.is_empty(),
            "não urgente espera grupo da dose"
        );

        // Caso 2: urgente — sai imediato fora do silêncio, mas respeita silêncio 22h-7h.
        let urgent_clock = FakeClock::at(2026, 12, 7, 10, 0);
        let mut u_state = State::default();
        u_state.vigias.push(Vigia {
            cooldown_min: 10,
            urgent: true,
            ..vigia("vg-u1", Kind::GroupKeyword, 1)
        });
        u_state.vigias.push(vigia("vg-q", Kind::Quota, 1));
        let mut u_doser = Doser::default();
        let u_fake = Fake::default();
        u_fake.set("vg-u1", Reading::Keys(vec!["u0".into()]));
        u_fake.set("vg-q", Reading::Quota(Some(10.0)));
        // Consome o primeiro grupo com o vigia de cota às 10h00.
        let first = tick(&mut u_state, &mut u_doser, &env(&urgent_clock), &u_fake);
        assert_eq!(first.fired, vec![("vg-q".to_string(), Kind::Quota)]);

        // Às 10h01, grupo urgente sai imediatamente mesmo com o grupo da dose ainda em espera.
        urgent_clock.advance_min(1);
        u_fake.set("vg-u1", Reading::Keys(vec!["u0".into(), "u1".into()]));
        let urgent_out = tick(&mut u_state, &mut u_doser, &env(&urgent_clock), &u_fake);
        assert_eq!(
            urgent_out.fired,
            vec![("vg-u1".to_string(), Kind::GroupKeyword)]
        );
        assert_eq!(kinds(&urgent_out), vec![What::Alert]);

        // No horário de silêncio (23h00), mesmo urgente fica segurado até 7h00.
        let night_clock = FakeClock::at(2026, 12, 7, 23, 0);
        u_state.vigias[0].next_ms = night_clock.now_ms();
        u_state.vigias[0].last_alert_ms = 0;
        u_fake.set(
            "vg-u1",
            Reading::Keys(vec!["u0".into(), "u1".into(), "u2".into()]),
        );
        let night_out = tick(&mut u_state, &mut u_doser, &env(&night_clock), &u_fake);
        assert_eq!(night_out.fired.len(), 1);
        assert!(night_out.released.is_empty(), "silêncio segura até 7h");
        let morning_clock = FakeClock::at(2026, 12, 8, 7, 0);
        let morning_out = tick(&mut u_state, &mut u_doser, &env(&morning_clock), &u_fake);
        assert_eq!(kinds(&morning_out), vec![What::Alert]);
    }

    #[test]
    fn group_keyword_does_not_loop_alerts_with_more_than_max_seen_matches() {
        let clock = FakeClock::at(2026, 12, 7, 10, 0);
        let mut state = State::default();
        state.vigias.push(Vigia {
            cooldown_min: 15,
            ..vigia("vg-g-loop", Kind::GroupKeyword, 5)
        });
        let mut doser = Doser::default();
        let fake = Fake::default();

        // Mais de 60 mensagens casando com a palavra-chave no histórico do grupo.
        let batch: Vec<String> = (0..75).map(|i| format!("m-{i}")).collect();
        fake.set("vg-g-loop", Reading::Keys(batch.clone()));

        // Primeira leitura faz seed sem alertar.
        let seed_out = tick(&mut state, &mut doser, &env(&clock), &fake);
        assert!(seed_out.fired.is_empty());
        assert_eq!(state.vigias[0].seen.len(), 75);
        assert_eq!(*fake.reads.borrow(), 1);

        // Polls seguintes no intervalo de 5 min (cobrindo múltiplos cooldowns de 15 min) não repetem alerta.
        for _ in 0..12 {
            clock.advance_min(5);
            let out = tick(&mut state, &mut doser, &env(&clock), &fake);
            assert!(out.skipped.is_empty(), "poll no intervalo não deve pular");
            assert!(
                out.fired.is_empty(),
                "chaves já vistas não devem re-alertar"
            );
        }
        assert_eq!(*fake.reads.borrow(), 13);

        // Quando surge uma nova mensagem após o cooldown, alerta uma única vez e volta a ficar quieto.
        let mut with_new = batch;
        with_new.push("m-75".into());
        fake.set("vg-g-loop", Reading::Keys(with_new));
        clock.advance_min(5);
        let new_out = tick(&mut state, &mut doser, &env(&clock), &fake);
        assert!(new_out.skipped.is_empty());
        assert_eq!(
            new_out.fired,
            vec![("vg-g-loop".to_string(), Kind::GroupKeyword)]
        );
        assert_eq!(*fake.reads.borrow(), 14);

        // Polls seguintes (inclusive após vencer o cooldown de 15 min) não repetem o alerta.
        for _ in 0..4 {
            clock.advance_min(5);
            let quiet_after = tick(&mut state, &mut doser, &env(&clock), &fake);
            assert!(quiet_after.skipped.is_empty());
            assert!(quiet_after.fired.is_empty());
        }
        assert_eq!(*fake.reads.borrow(), 18);
    }
}
