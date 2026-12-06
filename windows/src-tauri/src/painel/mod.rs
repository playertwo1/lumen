// O painel grande: a PRÓPRIA ilha cresce (até 70 % da largura e 63 % da altura do monitor dela, presa
// ao topo, centralizada) com o clique no personagem, para ver melhor as conversas do WhatsApp, os
// e-mails e o que os agentes estão fazendo. Não há janela separada: o Rust só redimensiona e
// reposiciona a janela da ilha (`island::apply_geometry`, com o monitor, a escala e a barra de tarefas
// de sempre) e atende os comandos de dados; quem desenha é a ilha (src/painel/painel.ts).
// Spec: docs/superpowers/specs/2026-12-05-painel-grande.md.
//
// Nada aqui envia nada nem cria um caminho novo de envio: o WhatsApp só chama `aprovar::click` (o
// mesmo do Hub, que cria o rascunho e abre o Approval Gate) e o e-mail só `mail_open` (rascunho ou
// abrir) e `mail_act` (Excluídos, reversível). A aprovação de um agente é o clique no cartão da ilha.
//
// Privacidade: o texto de mensagem e de e-mail vai da memória do Rust só para a ilha; nenhum log e
// nenhum arquivo daqui o recebe. Todo comando confere o rótulo da janela (um teste varre o arquivo e
// falha se faltar).
//
// CPU: nenhum timer nem vigia aqui. O painel só existe enquanto a ilha está aberta nele; fechado, o
// Rust volta ao tamanho de sempre e nada mais roda.

use serde::Serialize;
use tauri::{AppHandle, State, WebviewWindow};

use crate::island::{self, BigSize};
use crate::mochi::MochiRuntime;
use crate::whatsapp::kanban::{self, Board, CardKind, Column};
use crate::whatsapp::{aprovar, pessoal};

/// Quantas mensagens de uma conversa o painel mostra (a cópia da J1 já guarda no máximo isso).
const MAX_MESSAGES: usize = 50;

// ── Quem pode chamar ──────────────────────────────────────────────────────────

/// Os comandos do painel só atendem a janela da ilha: é nela que o painel vive.
pub(crate) fn only_island(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == island::WINDOW_LABEL { Ok(()) } else { Err("not from this window".into()) }
}

// ── Comandos: crescer e encolher ──────────────────────────────────────────────

/// O clique no personagem abre o painel: a janela da ilha passa a ter o tamanho do painel grande,
/// presa ao topo do monitor dela, e devolve o tamanho da forma preta (px lógicos) para a ilha animar
/// até ele. A área fora da forma continua deixando o clique passar (o vigia do cursor usa a forma).
#[tauri::command]
pub fn painel_expandir(window: WebviewWindow, app: AppHandle, shared: State<crate::Shared>) -> Result<BigSize, String> {
    only_island(&window)?;
    let pref = shared.settings.lock().unwrap().screen.clone();
    island::set_big(true);
    island::apply_geometry(&app, &pref, None);
    island::refresh_click_through(&app, &shared.gate);
    Ok(island::big_size_for(&app, &pref))
}

/// Só o tamanho, de novo (o monitor mudou de escala ou de lugar com o painel aberto).
#[tauri::command]
pub fn painel_tamanho(window: WebviewWindow, shared: State<crate::Shared>, app: AppHandle) -> Result<BigSize, String> {
    only_island(&window)?;
    let pref = shared.settings.lock().unwrap().screen.clone();
    Ok(island::big_size_for(&app, &pref))
}

/// O painel encolheu (a ilha já voltou ao tamanho de antes): a janela volta ao tamanho de sempre.
#[tauri::command]
pub fn painel_recolher(window: WebviewWindow, app: AppHandle, shared: State<crate::Shared>) -> Result<(), String> {
    only_island(&window)?;
    island::set_big(false);
    crate::mail::painel::forget();
    let pref = shared.settings.lock().unwrap().screen.clone();
    let collapsed = shared.gate.collapsed.load(std::sync::atomic::Ordering::Relaxed);
    let size = *shared.gate.collapsed_size.lock().unwrap();
    island::apply_geometry(&app, &pref, collapsed.then_some(size));
    island::refresh_click_through(&app, &shared.gate);
    Ok(())
}

// ── Comandos: WhatsApp e e-mail ───────────────────────────────────────────────

/// O quadro (o mesmo do Hub, com os tokens de uso único). A página separa conversas e e-mails.
#[tauri::command]
pub fn painel_board(window: WebviewWindow) -> Result<Board, String> {
    only_island(&window)?;
    Ok(kanban::board())
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MessageView {
    pub id: String,
    pub from_me: bool,
    /// Quem escreveu (vazio quando é o dono).
    pub from: String,
    pub text: String,
    pub ts: i64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MessagesView {
    /// As mais antigas primeiro.
    pub messages: Vec<MessageView>,
    /// "e mais N mensagens", quando a janela de leitura deixou algo de fora; vazio senão.
    pub more: String,
}

/// As mensagens recentes da conversa do cartão `id`, da cópia cifrada. `None` quando o cartão não
/// é de uma conversa da cópia. Só leitura.
pub fn messages_view(store: &crate::whatsapp::store::Store, id: &str) -> Option<MessagesView> {
    let chat = store.chat_ids().into_iter().find(|c| kanban::card_id(c) == id)?;
    let copy = store.chat(&chat)?;
    let skip = copy.messages.len().saturating_sub(MAX_MESSAGES);
    let mut more = copy.more;
    more.add(crate::whatsapp::store::More { count: skip as u32, unknown: false });
    Some(MessagesView {
        messages: copy
            .messages
            .iter()
            .skip(skip)
            .map(|m| MessageView {
                id: m.id.clone(),
                from_me: m.from_me,
                from: if m.from_me { String::new() } else { m.sender_name.clone() },
                text: m.text.clone(),
                ts: m.ts,
            })
            .collect(),
        more: more.label(),
    })
}

#[tauri::command]
pub fn painel_messages(window: WebviewWindow, id: String) -> Result<MessagesView, String> {
    only_island(&window)?;
    if id.len() > 64 {
        return Err("pedido inválido".into());
    }
    pessoal::with_store(|store| messages_view(store, &id))
        .flatten()
        .ok_or_else(|| "Conversa não encontrada. Ela pode ter saído do quadro.".to_string())
}

/// "Aprovar" no cartão da conversa: o mesmo caminho do Hub (cria o rascunho na ponte e abre o
/// Approval Gate; quem envia é o Gate, depois que o dono aprova lá). Devolve o quadro novo.
#[tauri::command]
pub async fn painel_approve(window: WebviewWindow, runtime: tauri::State<'_, MochiRuntime>, id: String, token: String, text: String) -> Result<Board, String> {
    only_island(&window)?;
    if id.len() > 64 || token.len() > 128 || text.len() > aprovar::MAX_SEND_CHARS * 4 {
        return Err("pedido inválido".into());
    }
    aprovar::click(runtime.inner(), &id, &token, &text).await?;
    Ok(kanban::board())
}

/// Só cartões de conversa e de e-mail têm tela no painel; o resto do quadro (tarefa, promessa) fica no Hub.
pub fn is_shown_kind(kind: CardKind, column: Column) -> bool {
    matches!(kind, CardKind::Conversation | CardKind::Email) && matches!(column, Column::NeedsYou | Column::ToDo | Column::Waiting)
}


#[cfg(test)]
mod tests {
    use super::*;
    use crate::whatsapp::store::{Store, StoredMessage};
    use std::sync::atomic::Ordering;

    const A: &str = "5500000000001@s.whatsapp.net";

    fn store() -> Store {
        use std::sync::atomic::AtomicUsize;
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let path = std::env::temp_dir().join(format!("lumen-painel-{}-{}.lumen", std::process::id(), NEXT.fetch_add(1, Ordering::SeqCst)));
        let _ = std::fs::remove_file(&path);
        Store::open(&path, [7u8; 32]).unwrap()
    }

    fn msg(n: usize, from_me: bool) -> StoredMessage {
        StoredMessage { id: format!("m{n}"), sender: A.into(), sender_name: "Ana Sintetica".into(), text: format!("mensagem sintetica {n}"), ts: 1000 + n as i64, from_me }
    }

    #[test]
    fn the_messages_come_oldest_first_with_who_wrote_and_the_marker_of_what_was_left_out() {
        let mut store = store();
        store.upsert(A, "Ana Sintetica", (1..=3).map(|n| msg(n, n == 2)).collect());
        let view = messages_view(&store, &kanban::card_id(A)).unwrap();
        assert_eq!(view.messages.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), ["m1", "m2", "m3"]);
        assert_eq!(view.messages[0].from, "Ana Sintetica");
        assert!(!view.messages[0].from_me);
        assert!(view.messages[1].from_me && view.messages[1].from.is_empty(), "o dono não leva nome");
        assert_eq!(view.messages[2].text, "mensagem sintetica 3");
        assert_eq!(view.more, "");
        // O formato que a página recebe.
        let json = serde_json::to_value(&view).unwrap();
        assert_eq!(json["messages"][0]["fromMe"], false);
        assert_eq!(json["messages"][0]["ts"], 1001);
        assert_eq!(json["more"], "");
    }

    #[test]
    fn only_the_last_50_messages_are_shown_and_the_rest_is_counted() {
        let mut store = store();
        store.upsert(A, "Ana Sintetica", (1..=53).map(|n| msg(n, false)).collect());
        let view = messages_view(&store, &kanban::card_id(A)).unwrap();
        assert_eq!(view.messages.len(), 50);
        assert_eq!(view.messages[0].id, "m4");
        assert_eq!(view.messages[49].id, "m53");
        assert_eq!(view.more, "e mais 3 mensagens");
    }

    #[test]
    fn an_unknown_card_has_no_messages() {
        let mut store = store();
        store.upsert(A, "Ana Sintetica", vec![msg(1, false)]);
        assert!(messages_view(&store, "0000000000000000").is_none());
        assert!(messages_view(&store, "").is_none());
    }

    #[test]
    fn only_conversation_and_email_cards_in_the_open_columns_have_a_screen() {
        assert!(is_shown_kind(CardKind::Conversation, Column::NeedsYou));
        assert!(is_shown_kind(CardKind::Email, Column::Waiting));
        assert!(!is_shown_kind(CardKind::Conversation, Column::Done));
        assert!(!is_shown_kind(CardKind::Email, Column::WontDo));
        assert!(!is_shown_kind(CardKind::Task, Column::NeedsYou));
        assert!(!is_shown_kind(CardKind::Promise, Column::ToDo));
    }

    /// Os corpos dos comandos de cada arquivo, a partir do `#[tauri::command]`, sem os testes.
    fn command_bodies(source: &str) -> Vec<String> {
        let code = source.split("#[cfg(test)]").next().unwrap();
        code.split("#[tauri::command]").skip(1).map(|part| part.split("\n}\n").next().unwrap_or(part).to_string()).collect()
    }

    #[test]
    fn every_new_command_refuses_a_window_that_is_not_its_own() {
        let files = [("painel/mod.rs", include_str!("mod.rs")), ("mail/painel.rs", include_str!("../mail/painel.rs"))];
        let mut seen = 0;
        for (name, source) in files {
            for body in command_bodies(source) {
                seen += 1;
                let head: String = body.lines().take(8).collect::<Vec<_>>().join("\n");
                assert!(head.contains("only_island(&window)?"), "{name}: um comando sem a conferência da janela:\n{head}");
            }
        }
        assert!(seen >= 10, "só {seen} comandos achados: a varredura quebrou?");
    }

    #[test]
    fn only_the_island_window_is_let_in() {
        assert_eq!(crate::island::WINDOW_LABEL, "island");
        for other in ["settings", "mochi", "pill", "painel", "", "Island", "island ", "main"] {
            assert_ne!(other, crate::island::WINDOW_LABEL, "{other:?}");
        }
    }

    #[test]
    fn this_file_never_logs_or_writes_what_it_shows() {
        let code = include_str!("mod.rs").split("#[cfg(test)]").next().unwrap();
        // Nenhum log: nenhum texto de conversa ou e-mail pode entrar num.
        assert_eq!(code.matches("log::line(").count(), 0, "um log novo precisa ser revisto: nenhum texto de conversa ou e-mail pode entrar nele");
        for forbidden in ["fs::write", "File::create", "OpenOptions", "println!", "eprintln!", "dbg!"] {
            assert!(!code.contains(forbidden), "{forbidden}");
        }
    }
}
