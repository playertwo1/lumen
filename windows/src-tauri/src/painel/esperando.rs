// Projeção somente leitura da aba "Esperando você" (L-DU3): reúne numa única leitura a pergunta
// parada de `perguntar_ao_dono`, os cartões de ação do piloto em `Awaiting`, os cartões de
// WhatsApp e e-mail do quadro com rascunho pronto ou na coluna `precisa`, e as propostas de
// ajudantes aguardando decisão.
//
// Privacidade e CPU: nenhum log, nenhuma escrita em disco e nenhum timer. Só projeta o que já
// está em memória quando o painel grande pede.

use serde::Serialize;

use crate::action_cards::{CardState, CardView};
use crate::ajudantes::fila::Proposta;
use crate::mochi::chat_bridge::SuspendedQuestion;
use crate::whatsapp::kanban::{Board, Card, CardKind, CardStatus, Column};

/// Retrato tipado de tudo que espera decisão do dono no backend Rust.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EsperandoSnapshot {
    pub pergunta: Option<SuspendedQuestion>,
    pub action_cards: Vec<CardView>,
    pub rascunhos: Vec<Card>,
    pub propostas: Vec<Proposta>,
}

fn is_open_column(column: Column) -> bool {
    matches!(column, Column::NeedsYou | Column::ToDo | Column::Waiting)
}

fn has_ready_draft(card: &Card) -> bool {
    card.status == CardStatus::Ready
        && card
            .draft
            .as_deref()
            .is_some_and(|text| !text.trim().is_empty())
}

fn is_waiting_draft_card(card: &Card) -> bool {
    if !is_open_column(card.column) {
        return false;
    }
    let is_wa_or_mail = match card.kind {
        CardKind::Conversation => true,
        CardKind::Email => card.mail.is_some(),
        _ => false,
    };
    is_wa_or_mail && (card.column == Column::NeedsYou || has_ready_draft(card))
}

/// Filtra e monta o retrato somente leitura a partir das fontes já lidas em memória.
pub fn build_snapshot(
    pergunta: Option<SuspendedQuestion>,
    action_cards: Vec<CardView>,
    board: Board,
    propostas: Vec<Proposta>,
) -> EsperandoSnapshot {
    let action_cards = action_cards
        .into_iter()
        .filter(|card| card.state == CardState::Awaiting)
        .collect();
    let rascunhos = board
        .cards
        .into_iter()
        .filter(is_waiting_draft_card)
        .collect();
    let propostas = propostas
        .into_iter()
        .filter(|item| item.estado == CardState::Awaiting)
        .collect();
    EsperandoSnapshot {
        pergunta,
        action_cards,
        rascunhos,
        propostas,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::action_cards::{ActionCardStore, Scenario, SimulatedExecutor, TOOL_SIM_RERUN};
    use crate::ajudantes::config::Ajudante;
    use crate::ajudantes::fila::Fila;
    use crate::whatsapp::kanban::MailInfo;
    use std::sync::Arc;

    fn card(id: &str, kind: CardKind, column: Column, draft: Option<&str>) -> Card {
        Card {
            id: id.into(),
            kind,
            column,
            title: format!("Cartão {id}"),
            group: false,
            summary: Some("Resumo sintético".into()),
            summary_parts: Vec::new(),
            sources: Vec::new(),
            draft: draft.map(str::to_string),
            draft_expires_at: None,
            receipt: None,
            last_ts: 1_700_000_000_000,
            status: CardStatus::Ready,
            move_token: "tok".into(),
            mail: if kind == CardKind::Email {
                Some(MailInfo {
                    sender: "Ana Sintética".into(),
                    subject: "Assunto sintético".into(),
                })
            } else {
                None
            },
        }
    }

    #[test]
    fn build_snapshot_filters_drafts_precisa_awaiting_cards_and_proposals() {
        let pergunta = Some(SuspendedQuestion {
            text: "Qual horário prefere?".into(),
            options: vec!["09:00".into(), "14:00".into()],
            at_ms: 1_700_000_000_000,
        });

        let store = ActionCardStore::new(Box::new(|| 1_000), Arc::new(SimulatedExecutor));
        let awaiting_ac = store
            .propose(
                TOOL_SIM_RERUN,
                "exemplo-org/app-demo/ci.yml#9001",
                "Reexecutar CI sintético",
                Scenario::Success,
            )
            .unwrap();
        let decided_ac = store
            .propose(
                TOOL_SIM_RERUN,
                "exemplo-org/app-demo/ci.yml#9002",
                "Outro CI sintético",
                Scenario::Success,
            )
            .unwrap();
        let decided_ac = store
            .decide(
                &decided_ac.id,
                decided_ac.decision_token.as_deref().unwrap(),
                crate::action_cards::Decision::Deny,
                &decided_ac.target,
            )
            .unwrap();
        assert_eq!(store.list_awaiting().len(), 1);
        assert_eq!(store.list_awaiting()[0].id, awaiting_ac.id);

        let board = Board {
            available: true,
            brain: "ok",
            mail_personal: true,
            cards: vec![
                card("wa-precisa", CardKind::Conversation, Column::NeedsYou, None),
                card(
                    "wa-draft",
                    CardKind::Conversation,
                    Column::ToDo,
                    Some("Oi, tudo bem?"),
                ),
                card("wa-sem-draft", CardKind::Conversation, Column::ToDo, None),
                card(
                    "wa-feito",
                    CardKind::Conversation,
                    Column::Done,
                    Some("Rascunho antigo"),
                ),
                card(
                    "mail-draft",
                    CardKind::Email,
                    Column::Waiting,
                    Some("Segue confirmação."),
                ),
                card("orbit-1", CardKind::Orbit, Column::NeedsYou, None),
            ],
        };

        let mut fila = Fila::default();
        let p_wait = fila.propor(
            Ajudante::Revisor,
            "exemplo-org/app-demo",
            42,
            "PR sintético",
            "Comentário sintético",
            true,
            "claude",
            1_000,
        );
        let p_drop = fila.propor(
            Ajudante::Triagem,
            "exemplo-org/app-demo",
            43,
            "Issue sintética",
            "Triagem sintética",
            true,
            "claude",
            1_001,
        );
        fila.descartar(&p_drop, 1_002).unwrap();

        let snap = build_snapshot(
            pergunta.clone(),
            vec![awaiting_ac.clone(), decided_ac],
            board,
            fila.lista(1_003),
        );

        assert_eq!(snap.pergunta, pergunta);
        assert_eq!(snap.action_cards.len(), 1);
        assert_eq!(snap.action_cards[0].id, awaiting_ac.id);
        let draft_ids: Vec<&str> = snap.rascunhos.iter().map(|c| c.id.as_str()).collect();
        assert_eq!(draft_ids, vec!["wa-precisa", "wa-draft", "mail-draft"]);
        assert_eq!(snap.propostas.len(), 1);
        assert_eq!(snap.propostas[0].id, p_wait);
    }
}
