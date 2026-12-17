// Os e-mails no quadro (J3.1, J3.2, J3.5): os itens da última triagem da conta **pessoal** que pedem
// ação viram cartões do mesmo quadro das conversas (`whatsapp/kanban.rs`). A parte pura: que item
// entra, o id do cartão, a coluna e o movimento com token de uso único. A leitura da triagem e os
// comandos ficam em `mail/mod.rs`.
//
// O que entra: a categoria `importante` ("pessoal, trabalho, banco, governo, segurança da conta,
// algo que pede ação") e `conta` (contas e boletos a pagar), da triagem que já existe, sem modelo
// novo. A linha de resumo é o motivo curto que a triagem devolveu.
//
// Privacidade (D2, D24): remetente, assunto e motivo só vão para a janela do Hub, na visão do
// quadro. Em disco fica só `id do cartão (hash) → coluna` (`store::KanbanMail`); nada é logado. O
// id do cartão é um hash de `loja/EntryID`: o EntryID cru nunca é gravado nem mostrado.

use std::collections::HashMap;

use super::classify::Item;
use super::outlook::Message;
use super::store::{KanbanMail, Store};
use super::triage::normalize;
use crate::action_cards::random_hex;
use crate::whatsapp::kanban::{
    self, Card, CardKind, CardStatus, Column, MailInfo, MoveError, SummaryPart,
};

/// As categorias da triagem que pedem resposta ou ação do dono.
pub const ACTION_CATEGORIES: &[&str] = &["importante", "conta"];

/// O prefixo dos ids de cartão de e-mail; os de conversa são só hexadecimal e nunca o têm.
pub const ID_PREFIX: &str = "mail-";

/// O id do cartão (e do item numa proposta de limpeza): `mail-` + 8 bytes do SHA-256 de
/// `loja/EntryID`, em hexadecimal.
pub fn card_id(m: &Message) -> String {
    let digest = ring::digest::digest(&ring::digest::SHA256, m.id().as_bytes());
    let hex: String = digest.as_ref()[..8]
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    format!("{ID_PREFIX}{hex}")
}

pub fn is_mail_id(id: &str) -> bool {
    id.starts_with(ID_PREFIX)
}

/// A mensagem é da conta pessoal escolhida? Sem escolha, nunca.
pub fn is_personal(km: &KanbanMail, m: &Message) -> bool {
    km.personal
        .as_deref()
        .is_some_and(|p| !normalize(p).is_empty() && normalize(p) == normalize(&m.account))
}

/// Os itens que viram cartão: conta pessoal, categoria que pede ação.
pub fn eligible<'a>(items: &'a [Item], km: &KanbanMail) -> Vec<&'a Item> {
    items
        .iter()
        .filter(|i| is_personal(km, &i.message) && ACTION_CATEGORIES.contains(&i.category.as_str()))
        .collect()
}

fn column_of(km: &KanbanMail, id: &str) -> Column {
    km.columns
        .get(id)
        .and_then(|(slug, _)| Column::from_slug(slug))
        .unwrap_or(Column::NeedsYou)
}

/// Conta os cartões de e-mail abertos (`precisa`, `afazer`, `esperando`) sem montar `Card` nem tokens.
pub fn open_count(items: &[Item], km: &KanbanMail) -> usize {
    eligible(items, km)
        .into_iter()
        .filter(|item| {
            let id = card_id(&item.message);
            matches!(
                column_of(km, &id),
                Column::NeedsYou | Column::ToDo | Column::Waiting
            )
        })
        .count()
}

/// Os cartões de e-mail, mais recentes primeiro. Cada um leva o token de uso único (o que já existe
/// é mantido até ser usado); os tokens de cartões de e-mail que saíram são esquecidos.
pub fn build(items: &[Item], km: &KanbanMail, tokens: &mut HashMap<String, String>) -> Vec<Card> {
    let mut cards: Vec<Card> = Vec::new();
    for item in eligible(items, km) {
        let m = &item.message;
        let id = card_id(m);
        let token = match tokens.get(&id) {
            Some(t) => t.clone(),
            None => match random_hex(16) {
                Ok(t) => {
                    tokens.insert(id.clone(), t.clone());
                    t
                }
                // Sem sorteio não há token: o cartão fica visível, mas não se move.
                Err(_) => String::new(),
            },
        };
        let sender = if m.sender_name.trim().is_empty() {
            m.address.clone()
        } else {
            m.sender_name.clone()
        };
        let summary = Some(item.reason.trim().to_string()).filter(|s| !s.is_empty());
        cards.push(Card {
            column: column_of(km, &id),
            id,
            kind: CardKind::Email,
            title: sender.clone(),
            group: false,
            summary_parts: summary
                .iter()
                .map(|text| SummaryPart::Text { text: text.clone() })
                .collect(),
            summary,
            sources: Vec::new(),
            draft: None,
            draft_expires_at: None,
            receipt: None,
            last_ts: m.date,
            status: CardStatus::Ready,
            move_token: token,
            mail: Some(MailInfo {
                sender,
                subject: m.subject.clone(),
            }),
        });
    }
    cards.sort_by_key(|a| std::cmp::Reverse(a.last_ts));
    let alive: Vec<&str> = cards.iter().map(|c| c.id.as_str()).collect();
    tokens.retain(|id, _| !is_mail_id(id) || alive.contains(&id.as_str()));
    cards
}

/// A mensagem do cartão, quando ele ainda está no quadro (conta pessoal, categoria que entra).
pub fn find<'a>(items: &'a [Item], km: &KanbanMail, id: &str) -> Option<&'a Message> {
    eligible(items, km)
        .into_iter()
        .map(|i| &i.message)
        .find(|m| card_id(m) == id)
}

/// Move o cartão para outra coluna, com as regras da J2: token de uso único consumido na primeira
/// tentativa que o confere, nunca para a mesma coluna. Grava só `id → coluna`.
pub fn move_card(
    items: &[Item],
    store: &mut Store,
    tokens: &mut HashMap<String, String>,
    id: &str,
    token: &str,
    to: Column,
    now: i64,
) -> Result<(), MoveError> {
    let from = match find(items, &store.kanban, id) {
        Some(_) => column_of(&store.kanban, id),
        None => return Err(MoveError::NotFound),
    };
    kanban::take_token(tokens, id, token)?;
    if !Column::can_move(from, to) {
        return Err(MoveError::SameColumn);
    }
    store.set_card_column(id, to.slug(), now);
    Ok(())
}

#[cfg(test)]
pub mod testing {
    use super::*;

    /// Um item sintético da triagem.
    pub fn item(n: usize, account: &str, category: &str, recommend: &str, reason: &str) -> Item {
        Item {
            message: Message {
                entry_id: n.to_string(),
                store_id: "mailcraft".into(),
                account: account.into(),
                sender_name: format!("Remetente Sintetico {n}"),
                address: format!("r{n}@exemplo.test"),
                subject: format!("Assunto sintetico {n}"),
                date: 1_000_000 + n as i64 * 1_000,
                unread: true,
                flagged: false,
                local: String::new(),
            },
            category: category.into(),
            recommend: recommend.into(),
            reason: reason.into(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::testing::item;
    use super::*;

    fn token_ok(tokens: &HashMap<String, String>, id: &str, token: &str) -> bool {
        tokens
            .get(id)
            .is_some_and(|t| !token.is_empty() && crate::action_cards::tokens_match(t, token))
    }

    const P: &str = "pessoal@exemplo.test";
    const W: &str = "trabalho@exemplo.test";

    fn km(personal: Option<&str>) -> KanbanMail {
        KanbanMail {
            personal: personal.map(str::to_string),
            ..Default::default()
        }
    }

    fn items() -> Vec<Item> {
        vec![
            item(
                1,
                P,
                "importante",
                "manter",
                "pede resposta sobre o orçamento",
            ),
            item(2, P, "conta", "manter", "boleto de luz"),
            item(3, P, "promocao", "apagar", "oferta"),
            item(4, P, "assinatura", "ler", "renovação"),
            item(5, W, "importante", "manter", "do trabalho"),
            item(6, P, "importante", "manter", ""),
        ]
    }

    #[test]
    fn without_a_personal_account_there_is_no_email_card() {
        let cards = build(&items(), &km(None), &mut HashMap::new());
        assert!(cards.is_empty());
        let cards = build(&items(), &km(Some("  ")), &mut HashMap::new());
        assert!(cards.is_empty());
    }

    #[test]
    fn only_the_personal_account_and_the_action_categories_become_cards() {
        let mut tokens = HashMap::new();
        let cards = build(&items(), &km(Some(" Pessoal@Exemplo.test ")), &mut tokens);
        assert_eq!(cards.len(), 3, "importante (2) e conta (1) da conta pessoal; promoção, assinatura e a conta do trabalho não");
        assert!(cards.iter().all(|c| c.kind == CardKind::Email
            && c.column == Column::NeedsYou
            && c.status == CardStatus::Ready));
        assert_eq!(cards[0].last_ts, 1_006_000, "o mais recente primeiro");
        let one = cards
            .iter()
            .find(|c| c.title == "Remetente Sintetico 1")
            .unwrap();
        assert_eq!(one.mail.as_ref().unwrap().subject, "Assunto sintetico 1");
        assert_eq!(
            one.summary.as_deref(),
            Some("pede resposta sobre o orçamento")
        );
        let empty = cards
            .iter()
            .find(|c| c.title == "Remetente Sintetico 6")
            .unwrap();
        assert!(
            empty.summary.is_none() && empty.summary_parts.is_empty(),
            "sem motivo, sem linha de resumo"
        );
        // Outra conta pessoal: os cartões da primeira não vazam.
        let other = build(&items(), &km(Some(W)), &mut tokens);
        assert_eq!(other.len(), 1);
        assert_eq!(other[0].title, "Remetente Sintetico 5");
        assert_eq!(
            tokens.len(),
            1,
            "os tokens dos cartões que saíram são esquecidos"
        );
    }

    #[test]
    fn the_card_id_is_a_hash_and_never_the_entry_id_and_does_not_collide_with_chats() {
        let all = items();
        let id = card_id(&all[0].message);
        assert!(is_mail_id(&id) && id.len() == ID_PREFIX.len() + 16);
        assert!(
            !id.contains("mailcraft")
                && id
                    .trim_start_matches(ID_PREFIX)
                    .chars()
                    .all(|c| c.is_ascii_hexdigit())
        );
        assert!(
            !is_mail_id(&kanban::card_id("5500000000001@s.whatsapp.net")),
            "id de conversa é só hexadecimal"
        );
        let mut a = all[0].message.clone();
        a.store_id = "outra-loja".into();
        assert_ne!(card_id(&a), id, "a loja entra no hash");
    }

    #[test]
    fn moving_follows_the_j2_rules_and_persists_only_ids() {
        let mut store = Store::default();
        store.set_personal(Some(P.into()));
        let all = items();
        let mut tokens = HashMap::new();
        let cards = build(&all, &store.kanban, &mut tokens);
        let c = cards
            .iter()
            .find(|c| c.title == "Remetente Sintetico 1")
            .unwrap()
            .clone();
        let other = cards
            .iter()
            .find(|c| c.title == "Remetente Sintetico 2")
            .unwrap()
            .clone();
        // Token de outro cartão, vazio e id desconhecido não movem nem gastam o token.
        assert_eq!(
            move_card(
                &all,
                &mut store,
                &mut tokens,
                &c.id,
                &other.move_token,
                Column::Done,
                10
            ),
            Err(MoveError::TokenMismatch)
        );
        assert_eq!(
            move_card(&all, &mut store, &mut tokens, &c.id, "", Column::Done, 10),
            Err(MoveError::TokenMismatch)
        );
        assert_eq!(
            move_card(
                &all,
                &mut store,
                &mut tokens,
                "mail-0000000000000000",
                "x",
                Column::Done,
                10
            ),
            Err(MoveError::NotFound)
        );
        assert!(
            token_ok(&tokens, &c.id, &c.move_token),
            "o token continua valendo"
        );
        // A mesma coluna é recusada, mas o token foi consumido (como na J2).
        assert_eq!(
            move_card(
                &all,
                &mut store,
                &mut tokens,
                &c.id,
                &c.move_token,
                Column::NeedsYou,
                10
            ),
            Err(MoveError::SameColumn)
        );
        let again = build(&all, &store.kanban, &mut tokens);
        let c2 = again.iter().find(|x| x.id == c.id).unwrap().clone();
        assert!(move_card(
            &all,
            &mut store,
            &mut tokens,
            &c2.id,
            &c2.move_token,
            Column::Waiting,
            20
        )
        .is_ok());
        assert_eq!(
            move_card(
                &all,
                &mut store,
                &mut tokens,
                &c2.id,
                &c2.move_token,
                Column::Done,
                21
            ),
            Err(MoveError::TokenMismatch),
            "uso único"
        );
        assert_eq!(
            build(&all, &store.kanban, &mut tokens)
                .iter()
                .find(|x| x.id == c.id)
                .unwrap()
                .column,
            Column::Waiting
        );
        // O que foi para o disco é só o id (hash) e a coluna.
        let json = serde_json::to_string(&store.kanban).unwrap();
        for secret in ["Remetente", "Assunto", "exemplo.test/", "orçamento"] {
            assert!(!json.contains(secret), "{secret}");
        }
        assert!(json.contains(&c.id) && json.contains("esperando") && json.contains(P));
        // A mensagem que saiu da triagem leva o cartão junto.
        let left: Vec<Item> = all
            .into_iter()
            .filter(|i| i.message.entry_id != "1")
            .collect();
        assert!(build(&left, &store.kanban, &mut tokens)
            .iter()
            .all(|x| x.id != c.id));
    }

    #[test]
    fn changing_the_personal_account_forgets_the_old_columns() {
        let mut store = Store::default();
        store.set_personal(Some(P.into()));
        store.set_card_column("mail-aaaaaaaaaaaaaaaa", "feito", 1);
        store.keep_in_inbox(&["mail-bbbbbbbbbbbbbbbb".to_string()]);
        store.set_personal(Some(" PESSOAL@exemplo.test".into()));
        assert_eq!(
            store.kanban.columns.len(),
            1,
            "mesma conta, só a caixa mudou: nada se perde"
        );
        store.set_personal(Some(W.into()));
        assert!(store.kanban.columns.is_empty() && store.kanban.kept.is_empty());
        store.set_personal(None);
        assert_eq!(store.kanban.personal, None);
    }

    #[test]
    fn this_file_never_sends_and_never_logs() {
        let code = include_str!("cartoes.rs")
            .split("#[cfg(test)]")
            .next()
            .unwrap();
        for forbidden in [
            "log::",
            "println!",
            "eprintln!",
            "dbg!",
            "send_script",
            "compose.send",
            "mail.send",
            ".Send(",
            "Transport",
            "outlook::run",
        ] {
            assert!(!code.contains(forbidden), "{forbidden}");
        }
    }
}
