// Quando uma rotina com horário deve rodar (J9.6). Só a conta: o relógio entra como argumento
// (milissegundos UTC), então os testes usam um relógio falso. Quem cria a tarefa de espera é o
// `mod.rs`, e só quando `precisa_tarefa` diz que existe rotina aprovada com horário a cumprir:
// sem isso não há timer nenhum (0 % de CPU, D10).
//
// Regras: todo dia, no horário, até a data de fim (inclusive); no máximo uma vez por dia; a janela
// perdida (o Lumen desligado ou ocupado por mais de 5 minutos) é pulada, nunca recuperada.

use std::time::Duration;

use super::modelo::{dia_da_semana, dia_de, dia_seguinte, Horario, Loja, Rotina, ZONA};
use crate::tasks::model::{parse_date, utc_ms_from_local};

/// Depois do horário, a rotina ainda pode disparar por tanto tempo; passou disso, o dia é pulado.
pub const JANELA_MS: i64 = 5 * 60_000;
/// A tarefa de espera nunca dorme mais que isto (o computador pode ter dormido no meio).
pub const FATIA_MAX: Duration = Duration::from_secs(60);

fn instante(h: &Horario, dia: &str) -> Option<i64> {
    let (y, m, d) = parse_date(dia)?;
    Some(utc_ms_from_local(
        y,
        m,
        d,
        i64::from(h.hora),
        i64::from(h.minuto),
        ZONA,
    ))
}

fn vale_no_dia(h: &Horario, dia: &str) -> bool {
    if h.em.as_deref().is_some_and(|em| em != dia) {
        return false;
    }
    if !h.dias.is_empty() && !dia_da_semana(dia).is_some_and(|d| h.dias.contains(&d)) {
        return false;
    }
    h.ate.as_deref().is_none_or(|ate| dia <= ate)
}

fn com_horario(r: &Rotina) -> Option<&Horario> {
    if r.aprovada() {
        r.horario.as_ref()
    } else {
        None
    }
}

/// Os ids das rotinas cujo horário chegou e que ainda não rodaram hoje.
pub fn devidas(loja: &Loja, agora_ms: i64) -> Vec<String> {
    let hoje = dia_de(agora_ms);
    loja.rotinas
        .iter()
        .filter(|r| {
            let Some(h) = com_horario(r) else {
                return false;
            };
            if r.ultimo_dia.as_deref() == Some(hoje.as_str()) || !vale_no_dia(h, &hoje) {
                return false;
            }
            instante(h, &hoje).is_some_and(|s| s <= agora_ms && agora_ms < s + JANELA_MS)
        })
        .map(|r| r.id.clone())
        .collect()
}

/// O próximo instante em que vale acordar (agora, se a janela de alguma está aberta); `None` quando
/// não há rotina aprovada com horário a cumprir hoje ou amanhã.
pub fn proximo(loja: &Loja, agora_ms: i64) -> Option<i64> {
    let hoje = dia_de(agora_ms);
    let amanha = dia_seguinte(&hoje)?;
    let mut melhor: Option<i64> = None;
    for r in &loja.rotinas {
        let Some(h) = com_horario(r) else { continue };
        for dia in [&hoje, &amanha] {
            if !vale_no_dia(h, dia) || r.ultimo_dia.as_deref() == Some(dia.as_str()) {
                continue;
            }
            let Some(s) = instante(h, dia) else { continue };
            if agora_ms >= s + JANELA_MS {
                continue;
            }
            let candidato = s.max(agora_ms);
            melhor = Some(melhor.map_or(candidato, |m| m.min(candidato)));
        }
    }
    melhor
}

/// Existe alguma rotina aprovada com horário a cumprir? Sem isso, nenhuma tarefa de espera existe.
pub fn precisa_tarefa(loja: &Loja, agora_ms: i64) -> bool {
    proximo(loja, agora_ms).is_some()
}

/// Quanto dormir antes de olhar de novo.
pub fn dormir(loja: &Loja, agora_ms: i64) -> Option<Duration> {
    let alvo = proximo(loja, agora_ms)?;
    let espera = Duration::from_millis(u64::try_from((alvo - agora_ms).max(0)).unwrap_or(0));
    Some(espera.clamp(Duration::from_secs(1), FATIA_MAX))
}

#[cfg(test)]
mod tests {
    use std::cell::Cell;

    use super::super::modelo::testes::registro;
    use super::super::modelo::{Entrada, Passo};
    use super::*;
    use serde_json::json;

    /// O relógio falso: anda quando se manda.
    struct Relogio(Cell<i64>);

    impl Relogio {
        fn em(y: i64, m: i64, d: i64, h: i64, min: i64) -> Self {
            Relogio(Cell::new(utc_ms_from_local(y, m, d, h, min, ZONA)))
        }
        fn agora(&self) -> i64 {
            self.0.get()
        }
        fn avanca_min(&self, min: i64) {
            self.0.set(self.0.get() + min * 60_000);
        }
    }

    /// Uma rotina aprovada às 08:00, com data de fim opcional.
    fn loja(ate: Option<&str>) -> Loja {
        let mut loja = Loja::default();
        let e = Entrada {
            id: None,
            nome: "manhã".into(),
            passos: vec![Passo {
                ferramenta: "t_baixo".into(),
                argumentos: json!({ "etiqueta": "x" }),
            }],
            horario: Some(Horario {
                hora: 8,
                minuto: 0,
                ate: ate.map(String::from),
                ..Horario::default()
            }),
            vigia: None,
        };
        let antes = utc_ms_from_local(2026, 12, 1, 12, 0, ZONA);
        let id = loja.salvar(e, &registro(), antes).unwrap();
        let imp = loja.achar(&id).unwrap().impressao();
        loja.aprovar(&id, &imp, &registro(), antes).unwrap();
        loja
    }

    #[test]
    fn it_fires_at_the_time_and_only_once_a_day() {
        let mut l = loja(None);
        let relogio = Relogio::em(2026, 12, 7, 7, 59);
        assert!(devidas(&l, relogio.agora()).is_empty());
        relogio.avanca_min(1);
        assert_eq!(devidas(&l, relogio.agora()).len(), 1);
        // Depois de rodar, o dia fica gravado e não dispara de novo.
        let hoje = dia_de(relogio.agora());
        l.rotinas[0].ultimo_dia = Some(hoje);
        relogio.avanca_min(2);
        assert!(devidas(&l, relogio.agora()).is_empty());
        // No dia seguinte dispara outra vez.
        let amanha = Relogio::em(2026, 12, 8, 8, 1);
        assert_eq!(devidas(&l, amanha.agora()).len(), 1);
    }

    #[test]
    fn a_missed_window_is_skipped_not_recovered() {
        let l = loja(None);
        // Aberto às 8h05 em ponto (fim da janela): já passou.
        let tarde = Relogio::em(2026, 12, 7, 8, 5);
        assert!(devidas(&l, tarde.agora()).is_empty());
        let dentro = Relogio::em(2026, 12, 7, 8, 4);
        assert_eq!(devidas(&l, dentro.agora()).len(), 1);
        // Computador ligado às 14h: nada de recuperar a de hoje; o próximo é amanhã às 8h.
        let ligou = Relogio::em(2026, 12, 7, 14, 0);
        assert!(devidas(&l, ligou.agora()).is_empty());
        assert_eq!(
            proximo(&l, ligou.agora()),
            Some(utc_ms_from_local(2026, 12, 8, 8, 0, ZONA))
        );
    }

    #[test]
    fn the_end_date_is_inclusive_and_then_there_is_nothing_to_wait_for() {
        // "Todo dia até sexta": 2026-12-11 é sexta.
        let l = loja(Some("2026-12-11"));
        assert_eq!(
            devidas(&l, Relogio::em(2026, 12, 11, 8, 0).agora()).len(),
            1,
            "a sexta ainda roda"
        );
        assert!(
            devidas(&l, Relogio::em(2026, 12, 12, 8, 0).agora()).is_empty(),
            "o sábado não"
        );
        assert!(
            precisa_tarefa(&l, Relogio::em(2026, 12, 10, 20, 0).agora()),
            "na quinta à noite ainda há a sexta"
        );
        let sexta_tarde = Relogio::em(2026, 12, 11, 20, 0);
        assert!(
            !precisa_tarefa(&l, sexta_tarde.agora()),
            "depois da sexta não resta nada: a tarefa de espera se encerra"
        );
        assert_eq!(dormir(&l, sexta_tarde.agora()), None);
    }

    #[test]
    fn without_an_approved_routine_with_a_schedule_there_is_no_waiting_task() {
        let vazia = Loja::default();
        let agora = Relogio::em(2026, 12, 7, 7, 0).agora();
        assert!(!precisa_tarefa(&vazia, agora));
        // Não aprovada: não conta, mesmo com horário.
        let mut l = loja(None);
        l.rotinas[0].aprovacao = None;
        assert!(!precisa_tarefa(&l, agora));
        assert!(devidas(&l, Relogio::em(2026, 12, 7, 8, 1).agora()).is_empty());
        // Aprovada e mudada depois: a aprovação deixa de valer sozinha.
        let mut l = loja(None);
        l.rotinas[0].horario = Some(Horario {
            hora: 9,
            minuto: 0,
            ..Horario::default()
        });
        assert!(!precisa_tarefa(&l, agora));
        // Aprovada sem horário (só pedido ou vigia): nada a esperar.
        let mut l = loja(None);
        l.rotinas[0].horario = None;
        l.rotinas[0].aprovacao = Some(l.rotinas[0].impressao());
        assert!(!precisa_tarefa(&l, agora));
    }

    #[test]
    fn the_sleep_is_in_slices_of_at_most_a_minute() {
        let l = loja(None);
        let cedo = Relogio::em(2026, 12, 7, 2, 0);
        assert_eq!(dormir(&l, cedo.agora()), Some(FATIA_MAX));
        let quase = Relogio::em(2026, 12, 7, 7, 59);
        assert_eq!(dormir(&l, quase.agora()), Some(Duration::from_secs(60)));
        let na_janela = Relogio::em(2026, 12, 7, 8, 1);
        assert_eq!(dormir(&l, na_janela.agora()), Some(Duration::from_secs(1)));
    }

    #[test]
    fn weekdays_and_once_only_fire_on_their_days() {
        // 2026-12-07 é segunda, 2026-12-08 terça.
        let mut l = loja(None);
        l.rotinas[0].horario = Some(Horario {
            hora: 8,
            minuto: 0,
            dias: vec![1],
            ..Horario::default()
        });
        l.rotinas[0].aprovacao = Some(l.rotinas[0].impressao());
        assert!(devidas(&l, Relogio::em(2026, 12, 7, 8, 1).agora()).is_empty());
        assert_eq!(devidas(&l, Relogio::em(2026, 12, 8, 8, 1).agora()).len(), 1);
        l.rotinas[0].horario = Some(Horario {
            hora: 8,
            minuto: 0,
            em: Some("2026-12-09".into()),
            ..Horario::default()
        });
        l.rotinas[0].aprovacao = Some(l.rotinas[0].impressao());
        assert!(devidas(&l, Relogio::em(2026, 12, 8, 8, 1).agora()).is_empty());
        assert_eq!(devidas(&l, Relogio::em(2026, 12, 9, 8, 1).agora()).len(), 1);
        assert!(devidas(&l, Relogio::em(2026, 12, 10, 8, 1).agora()).is_empty());
    }
}
