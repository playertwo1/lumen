// Os gatilhos de uma rotina (J9.6): o pedido por frase fechada e a ligação com o vigia.
// Puro: a gramática é uma função de texto, e o vigia só escolhe quais rotinas rodar; quem roda é
// quem chama (o `mod.rs` no app, uma função falsa nos testes). Nenhum log aqui.

use std::future::Future;

use super::executor::Relato;
use super::modelo::{Loja, MAX_NOME};
use crate::text_fold::fold_pt;

/// "rodar NOME", "rodar a rotina NOME" ou "rodar rotina NOME": o nome (sem acento, minúsculo), ou
/// `None` quando o texto não tem essa forma. Linha única e curta. Não abre texto livre: só vira
/// pedido quando existe uma rotina com esse nome (o chamador confere).
pub fn parse_pedido(texto: &str) -> Option<String> {
    let t = texto.trim();
    if t.is_empty() || t.chars().count() > MAX_NOME + 20 || t.contains('\n') || t.contains('\r') {
        return None;
    }
    let dobrado = fold_pt(t);
    let miolo = dobrado.trim_end_matches(['?', '!', '.', ' ']).trim();
    for prefixo in ["rodar a rotina ", "rodar rotina ", "rodar "] {
        if let Some(nome) = miolo.strip_prefix(prefixo) {
            let nome = nome.trim();
            if !nome.is_empty() && nome.chars().count() <= MAX_NOME {
                return Some(nome.to_string());
            }
        }
    }
    None
}

/// Os ids das rotinas **aprovadas** ligadas a este vigia, na ordem em que foram salvas.
pub fn rotinas_do_vigia(loja: &Loja, vigia_id: &str) -> Vec<String> {
    loja.rotinas
        .iter()
        .filter(|r| r.vigia.as_deref() == Some(vigia_id) && r.aprovada())
        .map(|r| r.id.clone())
        .collect()
}

/// O ponto de ligação genérico para o vigia: quando um vigia dispara, roda (em ordem) cada rotina
/// aprovada ligada a ele, com a função `rodar` de quem chama, e devolve o relato de cada uma.
/// `livre` é falso com execução em andamento ou com o Lumen em pausa: então nada roda.
/// O vigia não passa argumento nenhum para a rotina: ela roda exatamente como o dono a aprovou.
pub async fn disparar<F, Fut>(
    livre: bool,
    vigia_id: &str,
    loja: &Loja,
    mut rodar: F,
) -> Vec<(String, Relato)>
where
    F: FnMut(String) -> Fut,
    Fut: Future<Output = Relato>,
{
    let mut relatos = Vec::new();
    if !livre {
        return relatos;
    }
    for id in rotinas_do_vigia(loja, vigia_id) {
        let relato = rodar(id.clone()).await;
        relatos.push((id, relato));
    }
    relatos
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;

    use serde_json::json;

    use super::super::executor::Fim;
    use super::super::modelo::testes::registro;
    use super::super::modelo::{Entrada, Passo};
    use super::*;

    #[test]
    fn the_request_phrase_is_closed() {
        assert_eq!(
            parse_pedido("rodar modo programar").as_deref(),
            Some("modo programar")
        );
        assert_eq!(
            parse_pedido("Rodar a rotina Preparação!").as_deref(),
            Some("preparacao")
        );
        assert_eq!(parse_pedido("rodar rotina X.").as_deref(), Some("x"));
        for fora in [
            "",
            "rodar",
            "rodar ",
            "roda o modo programar",
            "por favor rodar x",
            "rodar x\ncomprar y",
            &format!("rodar {}", "n".repeat(41)),
            "o que é rodar?",
        ] {
            assert_eq!(parse_pedido(fora), None, "{fora:?}");
        }
    }

    fn loja_com_vigias() -> Loja {
        let mut loja = Loja::default();
        let agora = 1_796_000_000_000;
        let passo = Passo {
            ferramenta: "t_baixo".into(),
            argumentos: json!({ "etiqueta": "v" }),
        };
        for (nome, vigia, aprovar) in [
            ("a", Some("ci_falhou"), true),
            ("b", Some("ci_falhou"), false),
            ("c", Some("tarefa_vence"), true),
            ("d", None, true),
            ("e", Some("ci_falhou"), true),
        ] {
            let id = loja
                .salvar(
                    Entrada {
                        id: None,
                        nome: nome.into(),
                        passos: vec![passo.clone()],
                        horario: None,
                        vigia: vigia.map(String::from),
                    },
                    &registro(),
                    agora + nome.len() as i64 + nome.as_bytes()[0] as i64,
                )
                .unwrap();
            if aprovar {
                let imp = loja.achar(&id).unwrap().impressao();
                loja.aprovar(&id, &imp, &registro(), agora).unwrap();
            }
        }
        loja
    }

    #[test]
    fn a_fake_watch_runs_only_the_approved_routines_linked_to_it_in_order() {
        let loja = loja_com_vigias();
        let rodadas = RefCell::new(Vec::new());
        let relatos = tokio::runtime::Builder::new_current_thread()
            .build()
            .unwrap()
            .block_on(disparar(true, "ci_falhou", &loja, |id| {
                rodadas
                    .borrow_mut()
                    .push(loja.achar(&id).unwrap().nome.clone());
                async {
                    Relato {
                        fim: Fim::Concluida,
                        motivo: None,
                        passos: Vec::new(),
                        resumos: Vec::new(),
                        pendente: None,
                    }
                }
            }));
        assert_eq!(
            *rodadas.borrow(),
            vec!["a".to_string(), "e".to_string()],
            "a ordem de salvamento; a não aprovada fica de fora"
        );
        assert_eq!(relatos.len(), 2);
        // Outro vigia, outro conjunto; um vigia que ninguém usa não roda nada.
        assert_eq!(rotinas_do_vigia(&loja, "tarefa_vence").len(), 1);
        assert!(rotinas_do_vigia(&loja, "nenhum").is_empty());
    }

    #[test]
    fn a_watch_runs_nothing_while_busy_or_paused() {
        let loja = loja_com_vigias();
        let rodadas = RefCell::new(0);
        let relatos = tokio::runtime::Builder::new_current_thread()
            .build()
            .unwrap()
            .block_on(disparar(false, "ci_falhou", &loja, |_| {
                *rodadas.borrow_mut() += 1;
                async {
                    Relato {
                        fim: Fim::Concluida,
                        motivo: None,
                        passos: Vec::new(),
                        resumos: Vec::new(),
                        pendente: None,
                    }
                }
            }));
        assert!(relatos.is_empty());
        assert_eq!(*rodadas.borrow(), 0);
    }

    #[test]
    fn a_routine_changed_after_approval_is_not_triggered_by_the_watch() {
        let mut loja = loja_com_vigias();
        let id = loja.achar_por_nome("a").unwrap().id.clone();
        loja.achar_mut(&id).unwrap().passos[0].argumentos = json!({ "etiqueta": "outra" });
        assert_eq!(rotinas_do_vigia(&loja, "ci_falhou").len(), 1);
    }
}
