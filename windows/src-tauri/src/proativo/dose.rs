// A dose dos avisos pró-ativos (J6.4, D25). Funções puras: o relógio entra de fora (`Clock`), então
// os testes andam o tempo à vontade.
//
// - No silêncio (padrão 22h às 7h, ajustável) nada sai; o que ficou devido sai depois.
// - Só "conversa esperando" passa na hora (fora do silêncio).
// - O resto sai num só grupo quando passou `GROUP_MS` (2 h) do último grupo.
//
// O que é devido é recalculado a cada ciclo pelo `motor`; aqui só se decide o que sai agora. Este
// arquivo não escreve em log e não guarda texto de ninguém.

use serde::{Deserialize, Serialize};

use crate::agenda::plano::{in_quiet, Quiet, QUIET};

/// Avisos que não são urgentes saem juntos, no máximo uma vez a cada 2 h.
pub const GROUP_MS: i64 = 2 * 3_600_000;

/// O relógio. Em produção é o do sistema; nos testes, um falso que anda quando se manda.
pub trait Clock {
    fn now_ms(&self) -> i64;
}

pub struct SystemClock;

impl Clock for SystemClock {
    fn now_ms(&self) -> i64 {
        crate::whatsapp::gateway::now_ms()
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    /// Conversa esperando resposta além do limite (J6.1).
    Waiting,
    /// Conversa em que o dono falou por último e espera resposta do outro (L-DU10).
    FollowUp,
    /// Promessa do dono que venceu (J6.2).
    Promise,
    /// Sugestão por regra (J6.3).
    Suggestion,
    /// Cota baixa: o Lumen parou de analisar (J6.5).
    Quota,
    /// Pausa automática depois de dias sem clique em aviso (O4).
    AutoPaused,
}

impl Kind {
    /// Só a conversa esperando passa na hora.
    pub fn urgent(self) -> bool {
        matches!(self, Kind::Waiting)
    }
}

/// Algo devido agora, com a chave que o torna único (nunca texto de conversa).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Due {
    pub key: String,
    pub kind: Kind,
}

/// O que sai neste ciclo: o urgente (na hora), o grupo e o que a dose segurou.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Release {
    pub now: Vec<Due>,
    pub group: Vec<Due>,
    pub held: Vec<Due>,
}

impl Release {
    #[allow(dead_code)]
    pub fn is_empty(&self) -> bool {
        self.now.is_empty() && self.group.is_empty()
    }
}

#[derive(Debug, Default)]
pub struct Doser {
    last_group_ms: Option<i64>,
}

/// O silêncio configurado: horas inválidas voltam ao padrão da D25.
#[allow(dead_code)]
pub fn quiet_of(start: Option<i64>, end: Option<i64>) -> Quiet {
    match (start, end) {
        (Some(s), Some(e)) if (1..=24).contains(&s) && (0..=23).contains(&e) && s != e => Quiet {
            start_hour: s,
            end_hour: e,
        },
        _ => QUIET,
    }
}

impl Doser {
    /// Decide o que sai agora, aplicando urgência e agrupamento de 2 h sem janela de silêncio
    /// própria: o silêncio agora vive somente em `silencio::Silencio` (aplicado no `broker`).
    pub fn release_without_quiet(&mut self, due: Vec<Due>, now_ms: i64) -> Release {
        let mut out = Release::default();
        if due.is_empty() {
            return out;
        }
        let (urgent, rest): (Vec<Due>, Vec<Due>) = due.into_iter().partition(|d| d.kind.urgent());
        out.now = urgent;
        let open = self
            .last_group_ms
            .is_none_or(|last| now_ms.saturating_sub(last) >= GROUP_MS);
        if !rest.is_empty() {
            if open {
                self.last_group_ms = Some(now_ms);
                out.group = rest;
            } else {
                out.held = rest;
            }
        }
        out
    }

    /// Decide o que sai agora. Dentro do silêncio nada sai (tudo fica em `held`). O grupo sai inteiro de uma vez.
    #[allow(dead_code)]
    pub fn release(&mut self, due: Vec<Due>, now_ms: i64, zone: &str, quiet: Quiet) -> Release {
        if due.is_empty() {
            return Release::default();
        }
        if in_quiet(now_ms, zone, quiet) {
            return Release {
                held: due,
                ..Release::default()
            };
        }
        self.release_without_quiet(due, now_ms)
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use std::cell::Cell;

    pub const ZONE: &str = "America/Sao_Paulo";

    /// O relógio falso dos testes: anda quando se manda.
    pub struct FakeClock(pub Cell<i64>);

    impl FakeClock {
        pub fn at(y: i64, m: i64, d: i64, hour: i64, min: i64) -> FakeClock {
            FakeClock(Cell::new(crate::tasks::model::utc_ms_from_local(
                y, m, d, hour, min, ZONE,
            )))
        }
        pub fn advance_min(&self, min: i64) {
            self.0.set(self.0.get() + min * 60_000);
        }
    }

    impl Clock for FakeClock {
        fn now_ms(&self) -> i64 {
            self.0.get()
        }
    }

    fn due(key: &str, kind: Kind) -> Due {
        Due {
            key: key.into(),
            kind,
        }
    }

    #[test]
    fn only_the_waiting_conversation_is_urgent() {
        assert!(Kind::Waiting.urgent());
        assert!(
            !Kind::FollowUp.urgent()
                && !Kind::Promise.urgent()
                && !Kind::Suggestion.urgent()
                && !Kind::Quota.urgent()
                && !Kind::AutoPaused.urgent()
        );
    }

    #[test]
    fn nothing_is_released_in_the_quiet_hours_and_it_comes_out_after_7() {
        let clock = FakeClock::at(2026, 12, 7, 22, 0);
        let mut doser = Doser::default();
        let pending = || {
            vec![
                due("espera:a", Kind::Waiting),
                due("sug:a", Kind::Suggestion),
            ]
        };
        for _ in 0..18 {
            // das 22h às 6h30, de meia em meia hora
            assert!(
                doser
                    .release(pending(), clock.now_ms(), ZONE, QUIET)
                    .is_empty(),
                "silêncio"
            );
            clock.advance_min(30);
        }
        // 7h: o urgente sai na hora e o grupo (nada saiu antes) também.
        assert_eq!(
            clock.now_ms(),
            crate::tasks::model::utc_ms_from_local(2026, 12, 8, 7, 0, ZONE)
        );
        let out = doser.release(pending(), clock.now_ms(), ZONE, QUIET);
        assert_eq!(out.now.len(), 1);
        assert_eq!(out.group.len(), 1);
    }

    #[test]
    fn the_quiet_hours_are_adjustable_and_bad_values_fall_back() {
        assert_eq!(quiet_of(None, None), QUIET);
        assert_eq!(
            quiet_of(Some(23), Some(8)),
            Quiet {
                start_hour: 23,
                end_hour: 8
            }
        );
        assert_eq!(quiet_of(Some(99), Some(8)), QUIET);
        assert_eq!(quiet_of(Some(8), Some(8)), QUIET);
        let late = Quiet {
            start_hour: 23,
            end_hour: 8,
        };
        let clock = FakeClock::at(2026, 12, 7, 7, 30);
        let mut doser = Doser::default();
        assert!(
            doser
                .release(
                    vec![due("espera:a", Kind::Waiting)],
                    clock.now_ms(),
                    ZONE,
                    late
                )
                .is_empty(),
            "7h30 ainda é silêncio até as 8h"
        );
        clock.advance_min(31);
        assert_eq!(
            doser
                .release(
                    vec![due("espera:a", Kind::Waiting)],
                    clock.now_ms(),
                    ZONE,
                    late
                )
                .now
                .len(),
            1
        );
    }

    #[test]
    fn the_waiting_notice_goes_at_once_and_the_rest_is_grouped_every_2_hours() {
        let clock = FakeClock::at(2026, 12, 7, 9, 0);
        let mut doser = Doser::default();
        // 9h00: o primeiro não urgente sai logo (nada saiu antes).
        let first = doser.release(vec![due("p1", Kind::Promise)], clock.now_ms(), ZONE, QUIET);
        assert_eq!(first.group.len(), 1);
        // Chegam mais três, em horas diferentes: ficam esperando.
        for (minutes, key, kind) in [
            (30, "s1", Kind::Suggestion),
            (30, "p2", Kind::Promise),
            (30, "s2", Kind::Suggestion),
        ] {
            clock.advance_min(minutes);
            let held = doser.release(vec![due(key, kind)], clock.now_ms(), ZONE, QUIET);
            assert!(held.group.is_empty(), "{key} espera o grupo");
        }
        // 10h30: um aviso urgente passa na hora e não leva o grupo junto.
        let urgent = doser.release(
            vec![due("espera:b", Kind::Waiting), due("s3", Kind::Suggestion)],
            clock.now_ms(),
            ZONE,
            QUIET,
        );
        assert_eq!(urgent.now.len(), 1);
        assert!(urgent.group.is_empty());
        // 11h00: passaram 2 h do último grupo, o resto sai junto, num só.
        clock.advance_min(30);
        let group = doser.release(
            vec![
                due("s1", Kind::Suggestion),
                due("p2", Kind::Promise),
                due("s2", Kind::Suggestion),
            ],
            clock.now_ms(),
            ZONE,
            QUIET,
        );
        assert_eq!(group.group.len(), 3);
        assert!(group.now.is_empty());
        // 12h59: ainda não; 13h00: sim.
        clock.advance_min(119);
        assert!(doser
            .release(
                vec![due("s9", Kind::Suggestion)],
                clock.now_ms(),
                ZONE,
                QUIET
            )
            .group
            .is_empty());
        clock.advance_min(1);
        assert_eq!(
            doser
                .release(
                    vec![due("s9", Kind::Suggestion)],
                    clock.now_ms(),
                    ZONE,
                    QUIET
                )
                .group
                .len(),
            1
        );
    }

    #[test]
    fn nothing_due_releases_nothing_and_does_not_start_the_group_clock() {
        let clock = FakeClock::at(2026, 12, 7, 9, 0);
        let mut doser = Doser::default();
        assert!(doser
            .release(Vec::new(), clock.now_ms(), ZONE, QUIET)
            .is_empty());
        assert_eq!(
            doser
                .release(
                    vec![due("s1", Kind::Suggestion)],
                    clock.now_ms(),
                    ZONE,
                    QUIET
                )
                .group
                .len(),
            1
        );
    }

    #[test]
    fn quiet_hours_and_group_cooldown_surface_items_in_held() {
        let clock = FakeClock::at(2026, 12, 7, 23, 0);
        let mut doser = Doser::default();
        let quiet_out = doser.release(
            vec![
                due("espera:a", Kind::Waiting),
                due("sug:a", Kind::Suggestion),
            ],
            clock.now_ms(),
            ZONE,
            QUIET,
        );
        assert!(quiet_out.is_empty());
        assert_eq!(quiet_out.held.len(), 2);

        // Fora do silêncio: primeiro grupo sai; 30 min depois o próximo fica em `held`.
        let day_clock = FakeClock::at(2026, 12, 8, 9, 0);
        let first = doser.release(
            vec![due("p1", Kind::Promise)],
            day_clock.now_ms(),
            ZONE,
            QUIET,
        );
        assert_eq!(first.group.len(), 1);
        assert!(first.held.is_empty());

        day_clock.advance_min(30);
        let cooldown = doser.release(
            vec![
                due("espera:b", Kind::Waiting),
                due("p2", Kind::Promise),
                due("s2", Kind::Suggestion),
            ],
            day_clock.now_ms(),
            ZONE,
            QUIET,
        );
        assert_eq!(cooldown.now.len(), 1);
        assert!(cooldown.group.is_empty());
        assert_eq!(cooldown.held.len(), 2);
        assert_eq!(cooldown.held[0].key, "p2");
        assert_eq!(cooldown.held[1].key, "s2");
    }
}
