// Quando uma rotina com horário deve rodar (J9.6). Só a conta: o relógio entra como argumento
// (milissegundos UTC), então os testes usam um relógio falso. Quem cria a tarefa de espera é o
// `mod.rs`, e só quando `precisa_tarefa` diz que existe rotina aprovada com horário a cumprir:
// sem isso não há timer nenhum (0 % de CPU, D10).
//
// Regras: todo dia, no horário, até a data de fim (inclusive); no máximo uma vez por dia; a janela
// perdida (o Lumen desligado ou ocupado por mais de 5 minutos) é pulada, nunca recuperada.

use std::sync::{Mutex, PoisonError};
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

/// A última execução terminou com falha dentro da janela que começa em `s` e a rotina não foi
/// aprovada de novo depois dela. O laço pode ser recriado (rearmar), e `falhas_hoje` só vive na
/// memória: sem isto, uma rotina que falhou roda de novo e repete os passos já feitos. "pausada" e
/// "nao_rodou" não entram: nenhum passo pode ter rodado, ou a janela segue valendo.
fn falhou_na_janela(r: &Rotina, s: i64) -> bool {
    let Some(u) = r.ultima.as_ref() else {
        return false;
    };
    matches!(
        u.fim.as_str(),
        "falhou" | "cancelada" | "prazo" | "iguais" | "teto"
    ) && u.em_ms >= s
        && r.aprovada_em_ms.is_none_or(|a| a <= u.em_ms)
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
            if r.ultimo_dia.as_deref() == Some(hoje.as_str())
                || r.tem_pendente_no_dia(&hoje, agora_ms)
                || !vale_no_dia(h, &hoje)
            {
                return false;
            }
            instante(h, &hoje).is_some_and(|s| {
                s <= agora_ms && agora_ms < s + JANELA_MS && !falhou_na_janela(r, s)
            })
        })
        .map(|r| r.id.clone())
        .collect()
}

/// Os ids das rotinas aprovadas cuja janela de `JANELA_MS` já passou hoje sem que o dono tenha
/// hoje um resultado: não rodou, não está com ponto de retomada ativo, não foi rodada à mão nem
/// aprovada depois do horário.
pub fn perdidas(loja: &Loja, agora_ms: i64) -> Vec<String> {
    let hoje = dia_de(agora_ms);
    loja.rotinas
        .iter()
        .filter(|r| {
            let Some(h) = com_horario(r) else {
                return false;
            };
            if r.ultimo_dia.as_deref() == Some(hoje.as_str())
                || r.tem_pendente_no_dia(&hoje, agora_ms)
                || !vale_no_dia(h, &hoje)
            {
                return false;
            }
            let Some(s) = instante(h, &hoje) else {
                return false;
            };
            if agora_ms < s + JANELA_MS {
                return false;
            }
            // Rodou hoje (à mão ou já marcada como perdida): o dono já tem o resultado de hoje.
            if r.ultima.as_ref().is_some_and(|u| dia_de(u.em_ms) == hoje) {
                return false;
            }
            // Aprovada hoje depois do horário: não havia como rodar a tempo. Sem a hora (versões
            // antigas), conta como aprovada antes, para não sumir com a recuperação.
            if r.aprovada_em_ms.is_some_and(|a| a >= s) {
                return false;
            }
            true
        })
        .map(|r| r.id.clone())
        .collect()
}

/// Rotinas rodando agora (desacompanhada ou retomada). O horário de uma rotina em execução ainda não
/// é perdido: o resultado de hoje só é gravado no fim (`ultima` e `ultimo_dia`).
static EM_EXECUCAO: Mutex<Vec<String>> = Mutex::new(Vec::new());

/// Mantém a rotina marcada como em execução até sair de escopo, também em erro ou pânico.
pub struct EmExecucao(String);

pub fn marcar_em_execucao(id: &str) -> EmExecucao {
    EM_EXECUCAO
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .push(id.to_string());
    EmExecucao(id.to_string())
}

impl Drop for EmExecucao {
    fn drop(&mut self) {
        let mut rodando = EM_EXECUCAO.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(i) = rodando.iter().position(|x| *x == self.0) {
            rodando.remove(i);
        }
    }
}

/// `perdidas` sem as rotinas que estão rodando agora.
pub fn perdidas_sem_em_execucao(loja: &Loja, agora_ms: i64) -> Vec<String> {
    let rodando = EM_EXECUCAO
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .clone();
    perdidas(loja, agora_ms)
        .into_iter()
        .filter(|id| !rodando.contains(id))
        .collect()
}

fn candidato_no_dia(r: &Rotina, h: &Horario, dia: &str, agora_ms: i64) -> Option<i64> {
    if !vale_no_dia(h, dia)
        || r.ultimo_dia.as_deref() == Some(dia)
        || r.tem_pendente_no_dia(dia, agora_ms)
    {
        return None;
    }
    let s = instante(h, dia)?;
    if agora_ms >= s + JANELA_MS || falhou_na_janela(r, s) {
        return None;
    }
    Some(s.max(agora_ms))
}

/// O próximo instante em que vale acordar (agora, se a janela de alguma está aberta); `None` quando
/// não há rotina aprovada com horário futuro a cumprir.
pub fn proximo(loja: &Loja, agora_ms: i64) -> Option<i64> {
    let hoje = dia_de(agora_ms);
    let mut melhor: Option<i64> = None;
    for r in &loja.rotinas {
        let Some(h) = com_horario(r) else { continue };
        let proximo_da_rotina = if let Some(em) = h.em.as_deref() {
            if em < hoje.as_str() {
                None
            } else {
                candidato_no_dia(r, h, em, agora_ms)
            }
        } else {
            let mut encontrado = None;
            let mut dia = hoje.clone();
            for passo in 0..=7 {
                if passo > 0 {
                    let Some(seguinte) = dia_seguinte(&dia) else {
                        break;
                    };
                    dia = seguinte;
                }
                if h.ate.as_deref().is_some_and(|ate| dia.as_str() > ate) {
                    break;
                }
                if let Some(candidato) = candidato_no_dia(r, h, &dia, agora_ms) {
                    encontrado = Some(candidato);
                    break;
                }
            }
            encontrado
        };
        if let Some(candidato) = proximo_da_rotina {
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
    use super::super::modelo::{Entrada, Passo, UltimaExecucao};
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

    fn loja_com_horario(horario: Horario) -> Loja {
        let mut l = loja(None);
        l.rotinas[0].horario = Some(horario);
        l.rotinas[0].aprovacao = Some(l.rotinas[0].impressao());
        l
    }

    #[test]
    fn weekday_schedule_stays_armed_across_the_weekend() {
        // 2026-12-11 é sexta, 2026-12-12 sábado, 2026-12-14 segunda.
        let mut l = loja_com_horario(Horario {
            hora: 18,
            minuto: 0,
            dias: vec![0, 1, 2, 3, 4],
            ..Horario::default()
        });
        let esperado = Some(utc_ms_from_local(2026, 12, 14, 18, 0, ZONA));

        // Sexta depois da janela de 5 min: próximo é segunda às 18:00.
        let sexta_noite = Relogio::em(2026, 12, 11, 18, 10).agora();
        assert_eq!(proximo(&l, sexta_noite), esperado);
        assert!(precisa_tarefa(&l, sexta_noite));
        assert_eq!(dormir(&l, sexta_noite), Some(FATIA_MAX));

        // Sexta logo após rodar dentro da janela: próximo também é segunda às 18:00.
        l.rotinas[0].ultimo_dia = Some("2026-12-11".into());
        let sexta_rodou = Relogio::em(2026, 12, 11, 18, 1).agora();
        assert_eq!(proximo(&l, sexta_rodou), esperado);
        assert!(precisa_tarefa(&l, sexta_rodou));
        assert_eq!(dormir(&l, sexta_rodou), Some(FATIA_MAX));

        // Sábado de manhã: continua armada aguardando segunda.
        let sabado = Relogio::em(2026, 12, 12, 10, 0).agora();
        assert_eq!(proximo(&l, sabado), esperado);
        assert!(precisa_tarefa(&l, sabado));
        assert_eq!(dormir(&l, sabado), Some(FATIA_MAX));
    }

    #[test]
    fn single_weekday_schedule_looks_seven_days_ahead_after_running_or_missing() {
        // 2026-12-08 é terça; a próxima terça é 2026-12-15 (+7 dias).
        let mut l = loja_com_horario(Horario {
            hora: 8,
            minuto: 0,
            dias: vec![1],
            ..Horario::default()
        });
        let proxima_terca = Some(utc_ms_from_local(2026, 12, 15, 8, 0, ZONA));

        let terca_passou = Relogio::em(2026, 12, 8, 8, 5).agora();
        assert_eq!(proximo(&l, terca_passou), proxima_terca);
        assert!(precisa_tarefa(&l, terca_passou));
        assert_eq!(dormir(&l, terca_passou), Some(FATIA_MAX));

        l.rotinas[0].ultimo_dia = Some("2026-12-08".into());
        let terca_rodou = Relogio::em(2026, 12, 8, 8, 1).agora();
        assert_eq!(proximo(&l, terca_rodou), proxima_terca);
        assert!(precisa_tarefa(&l, terca_rodou));
    }

    #[test]
    fn weekday_schedule_stops_when_end_date_precedes_next_matching_weekday() {
        // Só segunda (0), mas `ate` termina no domingo 2026-12-13 (antes da próxima segunda 12-14).
        let l = loja_com_horario(Horario {
            hora: 8,
            minuto: 0,
            dias: vec![0],
            ate: Some("2026-12-13".into()),
            ..Horario::default()
        });
        let terca = Relogio::em(2026, 12, 8, 9, 0).agora();
        assert_eq!(proximo(&l, terca), None);
        assert!(!precisa_tarefa(&l, terca));
        assert_eq!(dormir(&l, terca), None);

        // Na segunda 2026-12-07 antes da hora, ainda agenda hoje.
        let segunda_cedo = Relogio::em(2026, 12, 7, 7, 0).agora();
        assert_eq!(
            proximo(&l, segunda_cedo),
            Some(utc_ms_from_local(2026, 12, 7, 8, 0, ZONA))
        );
        assert!(precisa_tarefa(&l, segunda_cedo));
    }

    #[test]
    fn one_off_schedule_arms_days_ahead_and_disarms_when_past_or_executed() {
        let mut l = loja_com_horario(Horario {
            hora: 15,
            minuto: 30,
            em: Some("2026-12-20".into()),
            ..Horario::default()
        });
        let alvo = utc_ms_from_local(2026, 12, 20, 15, 30, ZONA);

        // 13 dias antes: continua armada.
        let muito_antes = Relogio::em(2026, 12, 7, 9, 0).agora();
        assert_eq!(proximo(&l, muito_antes), Some(alvo));
        assert!(precisa_tarefa(&l, muito_antes));
        assert_eq!(dormir(&l, muito_antes), Some(FATIA_MAX));

        // No dia, dentro da janela: acorda imediatamente (clamp de 1s).
        let na_janela = Relogio::em(2026, 12, 20, 15, 32).agora();
        assert_eq!(proximo(&l, na_janela), Some(na_janela));
        assert_eq!(dormir(&l, na_janela), Some(Duration::from_secs(1)));

        // Já executou nesse dia: desarma.
        l.rotinas[0].ultimo_dia = Some("2026-12-20".into());
        assert_eq!(proximo(&l, na_janela), None);
        assert!(!precisa_tarefa(&l, na_janela));
        assert_eq!(dormir(&l, na_janela), None);

        // Sem `ultimo_dia`, mas janela expirada no próprio dia ou dia seguinte: desarma.
        l.rotinas[0].ultimo_dia = None;
        let janela_expirada = Relogio::em(2026, 12, 20, 15, 35).agora();
        assert_eq!(proximo(&l, janela_expirada), None);
        assert!(!precisa_tarefa(&l, janela_expirada));

        let dia_seguinte_ms = Relogio::em(2026, 12, 21, 8, 0).agora();
        assert_eq!(proximo(&l, dia_seguinte_ms), None);
        assert!(!precisa_tarefa(&l, dia_seguinte_ms));
        assert_eq!(dormir(&l, dia_seguinte_ms), None);
    }

    #[test]
    fn malformed_weekdays_outside_range_return_none_without_looping() {
        let l = loja_com_horario(Horario {
            hora: 8,
            minuto: 0,
            dias: vec![7, 99],
            ..Horario::default()
        });
        let agora = Relogio::em(2026, 12, 7, 7, 0).agora();
        assert_eq!(proximo(&l, agora), None);
        assert!(!precisa_tarefa(&l, agora));
        assert_eq!(dormir(&l, agora), None);
    }

    #[test]
    fn perdidas_detects_approved_routines_past_window_and_skips_completed_or_recorded() {
        let mut l = loja(None);
        let antes = Relogio::em(2026, 12, 7, 7, 59).agora();
        let dentro = Relogio::em(2026, 12, 7, 8, 4).agora();
        let depois = Relogio::em(2026, 12, 7, 8, 5).agora();

        // Antes ou dentro da janela de 5 min: ainda não foi perdida.
        assert!(perdidas(&l, antes).is_empty());
        assert!(perdidas(&l, dentro).is_empty());

        // Passou da janela de 5 min sem rodar: detectada como perdida.
        let achadas = perdidas(&l, depois);
        assert_eq!(achadas, vec![l.rotinas[0].id.clone()]);

        // Já marcada como perdida hoje: não repete no mesmo dia.
        l.rotinas[0].ultima = Some(super::super::modelo::UltimaExecucao {
            em_ms: depois,
            fim: "perdida".into(),
            passo: None,
            erro_categoria: None,
        });
        assert!(perdidas(&l, depois + 60_000).is_empty());

        // Se tentou e falhou após o horário agendado hoje, não conta como janela perdida.
        l.rotinas[0].ultima = Some(super::super::modelo::UltimaExecucao {
            em_ms: Relogio::em(2026, 12, 7, 8, 1).agora(),
            fim: "falhou".into(),
            passo: Some(1),
            erro_categoria: Some("tempo_esgotado".into()),
        });
        assert!(perdidas(&l, depois + 60_000).is_empty());

        // Se concluiu hoje (`ultimo_dia`), também não conta como perdida.
        l.rotinas[0].ultima = None;
        l.rotinas[0].ultimo_dia = Some("2026-12-07".into());
        assert!(perdidas(&l, depois + 60_000).is_empty());

        // No dia seguinte, após a janela, volta a detectar se não rodou.
        let amanha_depois = Relogio::em(2026, 12, 8, 8, 10).agora();
        assert_eq!(perdidas(&l, amanha_depois), vec![l.rotinas[0].id.clone()]);

        // Rotina não aprovada nunca aparece em `perdidas`.
        l.rotinas[0].aprovacao = None;
        assert!(perdidas(&l, amanha_depois).is_empty());
    }

    #[test]
    fn active_pending_checkpoint_for_today_skips_devidas_within_window() {
        let mut l = loja(None);
        let agora = Relogio::em(2026, 12, 7, 8, 1).agora();
        let hoje = dia_de(agora);
        assert_eq!(devidas(&l, agora).len(), 1);

        let imp = l.rotinas[0].impressao();
        l.rotinas[0].pendente = Some(super::super::modelo::CheckpointPendente {
            origem: crate::prepared_actions::ActionSource::ScheduledCheck,
            escopo_gatilho: hoje.clone(),
            dia: hoje,
            impressao_aprovada: imp,
            indice: 0,
            ferramenta: "t_baixo".into(),
            argumentos: json!({ "etiqueta": "x" }),
            risco: crate::mochi::registry::RiskLevel::Low,
            resumo_simulacao: "Ação de teste".into(),
            resumos_anteriores: Vec::new(),
            criado_em_ms: agora,
            expira_em_ms: agora + crate::prepared_actions::DRAFT_TTL_MS,
        });

        // Ainda dentro da janela de 5 min (`JANELA_MS`), não dispara de novo.
        let dois_min_depois = Relogio::em(2026, 12, 7, 8, 3).agora();
        assert!(devidas(&l, dois_min_depois).is_empty());
        assert_eq!(
            proximo(&l, dois_min_depois),
            Some(utc_ms_from_local(2026, 12, 8, 8, 0, ZONA))
        );

        // No dia seguinte, dispara normalmente.
        let amanha = Relogio::em(2026, 12, 8, 8, 1).agora();
        assert_eq!(devidas(&l, amanha).len(), 1);
    }

    #[test]
    fn perdidas_ignora_aprovada_depois_do_horario_checkpoint_ativo_e_rodada_a_mao() {
        use super::super::modelo::{CheckpointPendente, UltimaExecucao};
        let depois = Relogio::em(2026, 12, 7, 15, 0).agora();

        // Aprovada hoje às 15h com horário 8h: não havia como rodar a tempo, não perdeu nada.
        let mut l = loja(None);
        l.rotinas[0].aprovada_em_ms = Some(depois);
        assert!(perdidas(&l, depois).is_empty());

        // Aprovada ontem: a janela de hoje passou sem rodar, então conta como perdida.
        l.rotinas[0].aprovada_em_ms = Some(Relogio::em(2026, 12, 6, 15, 0).agora());
        assert_eq!(perdidas(&l, depois), vec![l.rotinas[0].id.clone()]);

        // Ponto de retomada ativo hoje: o passo já está em "Esperando você", não é perda.
        let imp = l.rotinas[0].impressao();
        l.rotinas[0].pendente = Some(CheckpointPendente {
            origem: crate::prepared_actions::ActionSource::ScheduledCheck,
            escopo_gatilho: "2026-12-07".into(),
            dia: "2026-12-07".into(),
            impressao_aprovada: imp,
            indice: 0,
            ferramenta: "t_baixo".into(),
            argumentos: json!({ "etiqueta": "x" }),
            risco: crate::mochi::registry::RiskLevel::Low,
            resumo_simulacao: "Ação de teste".into(),
            resumos_anteriores: Vec::new(),
            criado_em_ms: depois,
            expira_em_ms: depois + crate::prepared_actions::DRAFT_TTL_MS,
        });
        assert!(perdidas(&l, depois).is_empty());

        // Rodada à mão hoje, antes do horário: o dono já tem o resultado de hoje.
        l.rotinas[0].pendente = None;
        l.rotinas[0].ultima = Some(UltimaExecucao {
            em_ms: Relogio::em(2026, 12, 7, 7, 30).agora(),
            fim: "concluida".into(),
            passo: None,
            erro_categoria: None,
        });
        assert!(perdidas(&l, depois).is_empty());
    }

    #[test]
    fn rotina_em_execucao_nao_e_perdida_ate_soltar_a_guarda() {
        let l = loja(None);
        let id = l.rotinas[0].id.clone();
        let depois = Relogio::em(2026, 12, 7, 8, 5).agora();
        assert_eq!(perdidas_sem_em_execucao(&l, depois), vec![id.clone()]);

        let guarda = marcar_em_execucao(&id);
        assert!(perdidas_sem_em_execucao(&l, depois).is_empty());

        drop(guarda);
        assert_eq!(perdidas_sem_em_execucao(&l, depois), vec![id]);
    }

    fn falha_em(em_ms: i64, fim: &str) -> UltimaExecucao {
        UltimaExecucao {
            em_ms,
            fim: fim.into(),
            passo: Some(1),
            erro_categoria: None,
        }
    }

    #[test]
    fn falha_na_janela_nao_roda_de_novo_hoje_e_volta_amanha() {
        let mut l = loja(None);
        let falha = Relogio::em(2026, 12, 7, 8, 2).agora();
        l.rotinas[0].ultima = Some(falha_em(falha, "falhou"));
        // O laço foi recriado logo depois, ainda dentro da janela.
        let depois = Relogio::em(2026, 12, 7, 8, 3).agora();
        assert!(devidas(&l, depois).is_empty());
        assert_eq!(
            proximo(&l, depois),
            Some(utc_ms_from_local(2026, 12, 8, 8, 0, ZONA))
        );
        assert_eq!(devidas(&l, Relogio::em(2026, 12, 8, 8, 1).agora()).len(), 1);
    }

    #[test]
    fn pausada_e_nao_rodou_na_janela_continuam_valendo() {
        let mut l = loja(None);
        let em = Relogio::em(2026, 12, 7, 8, 2).agora();
        let depois = Relogio::em(2026, 12, 7, 8, 3).agora();
        for fim in ["pausada", "nao_rodou"] {
            l.rotinas[0].ultima = Some(falha_em(em, fim));
            assert_eq!(devidas(&l, depois).len(), 1, "{fim}");
            assert_eq!(proximo(&l, depois), Some(depois), "{fim}");
        }
    }

    #[test]
    fn falha_na_janela_volta_a_valer_se_reaprovada_depois() {
        let mut l = loja(None);
        let falha = Relogio::em(2026, 12, 7, 8, 2).agora();
        l.rotinas[0].ultima = Some(falha_em(falha, "falhou"));
        let depois = Relogio::em(2026, 12, 7, 8, 3).agora();
        assert!(devidas(&l, depois).is_empty());
        // Aprovada de novo depois da falha: o dono quer rodar outra vez.
        l.rotinas[0].aprovada_em_ms = Some(depois);
        assert_eq!(devidas(&l, depois).len(), 1);
        assert_eq!(proximo(&l, depois), Some(depois));
    }
}
