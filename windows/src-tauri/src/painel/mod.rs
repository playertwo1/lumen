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
use crate::orbit::dados as orbit_dados;
use crate::whatsapp::kanban::{self, Board, Card, CardKind, CardStatus, Column, SummaryPart};
use crate::whatsapp::{self, aprovar, pessoal, resposta};

/// Quantas mensagens de uma conversa o painel mostra (a cópia da J1 já guarda no máximo isso).
const MAX_MESSAGES: usize = 50;

// ── Quem pode chamar ──────────────────────────────────────────────────────────

/// Os comandos do painel só atendem a janela da ilha: é nela que o painel vive.
pub(crate) fn only_island(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == island::WINDOW_LABEL {
        Ok(())
    } else {
        Err("not from this window".into())
    }
}

// ── Comandos: crescer e encolher ──────────────────────────────────────────────

/// O clique no personagem abre o painel: a janela da ilha passa a ter o tamanho do painel grande,
/// presa ao topo do monitor dela, e devolve o tamanho da forma preta (px lógicos) para a ilha animar
/// até ele. A área fora da forma continua deixando o clique passar (o vigia do cursor usa a forma).
#[tauri::command]
pub fn painel_expandir(
    window: WebviewWindow,
    app: AppHandle,
    shared: State<crate::Shared>,
) -> Result<BigSize, String> {
    only_island(&window)?;
    let pref = shared.settings.lock().unwrap().screen.clone();
    island::set_big(true);
    island::apply_geometry(&app, &pref, None);
    island::refresh_click_through(&app, &shared.gate);
    Ok(island::big_size_for(&app, &pref))
}

/// Só o tamanho, de novo (o monitor mudou de escala ou de lugar com o painel aberto).
#[tauri::command]
pub fn painel_tamanho(
    window: WebviewWindow,
    shared: State<crate::Shared>,
    app: AppHandle,
) -> Result<BigSize, String> {
    only_island(&window)?;
    let pref = shared.settings.lock().unwrap().screen.clone();
    Ok(island::big_size_for(&app, &pref))
}

/// O painel encolheu (a ilha já voltou ao tamanho de antes): a janela volta ao tamanho de sempre.
#[tauri::command]
pub fn painel_recolher(
    window: WebviewWindow,
    app: AppHandle,
    shared: State<crate::Shared>,
) -> Result<(), String> {
    only_island(&window)?;
    island::set_big(false);
    crate::mail::painel::forget();
    let pref = shared.settings.lock().unwrap().screen.clone();
    let collapsed = shared
        .gate
        .collapsed
        .load(std::sync::atomic::Ordering::Relaxed);
    let size = *shared.gate.collapsed_size.lock().unwrap();
    island::apply_geometry(&app, &pref, collapsed.then_some(size));
    island::refresh_click_through(&app, &shared.gate);
    Ok(())
}

// ── Comandos: WhatsApp e e-mail ───────────────────────────────────────────────

/// Formata `aaaa-mm-dd` como `dd/mm` para o resumo de um cartão do Orbit.
fn short_iso_date(iso: &str) -> Option<String> {
    let head = iso.get(..10)?;
    let mut parts = head.split('-');
    let year = parts.next()?;
    let month = parts.next()?;
    let day = parts.next()?;
    if year.len() != 4 || month.len() != 2 || day.len() != 2 {
        return None;
    }
    if !year
        .bytes()
        .chain(month.bytes())
        .chain(day.bytes())
        .all(|b| b.is_ascii_digit())
    {
        return None;
    }
    Some(format!("{day}/{month}"))
}

/// Projeta uma pendência do Orbit como cartão somente leitura do quadro da Ilha (sem token de escrita).
pub fn orbit_card_to_kanban(card: &orbit_dados::Card) -> Card {
    let mut parts: Vec<String> = Vec::new();
    let client = card.client_name.trim();
    if !client.is_empty() {
        parts.push(client.to_string());
    }
    if let Some(date) = card.due_on.as_deref().and_then(short_iso_date) {
        let due = match card
            .due_time
            .as_deref()
            .map(str::trim)
            .filter(|t| !t.is_empty())
        {
            Some(time) => format!("Prazo {date} {time}"),
            None => format!("Prazo {date}"),
        };
        parts.push(due);
    }
    if card.overdue && !card.done {
        parts.push("Atrasada".to_string());
    }
    let summary = (!parts.is_empty()).then(|| parts.join(" · "));
    let summary_parts = summary
        .iter()
        .map(|text| SummaryPart::Text { text: text.clone() })
        .collect();
    Card {
        id: card.id.clone(),
        kind: CardKind::Orbit,
        column: Column::from_slug(card.column).unwrap_or(Column::ToDo),
        title: card.title.clone(),
        group: false,
        summary,
        summary_parts,
        sources: Vec::new(),
        draft: None,
        draft_expires_at: None,
        receipt: None,
        last_ts: 0,
        status: CardStatus::Ready,
        // Somente leitura na Ilha: nunca expõe token mutável do Orbit.
        move_token: String::new(),
        mail: None,
    }
}

/// Acrescenta os cartões do Orbit (somente leitura) ao quadro da Ilha, preservando a ordem dos cartões.
pub fn merge_orbit_cards(mut board: Board, orbit_cards: &[orbit_dados::Card]) -> Board {
    board
        .cards
        .extend(orbit_cards.iter().map(orbit_card_to_kanban));
    board
}

/// As pendências do Orbit com o token de cada uma, para Concluir e Prazo no painel. Só da ilha.
#[tauri::command]
pub async fn painel_orbit_cards(window: WebviewWindow) -> Result<Vec<orbit_dados::Card>, String> {
    only_island(&window)?;
    Ok(crate::orbit::island_cards().await)
}

/// "Concluir" num cartão do Orbit na ilha: o mesmo caminho do Hub (token de uso único e o clique
/// de aprovação da M1), só da ilha.
#[tauri::command]
pub async fn painel_orbit_complete(
    window: WebviewWindow,
    app: AppHandle,
    runtime: State<'_, MochiRuntime>,
    id: String,
    token: String,
) -> Result<crate::orbit::ActionResult, String> {
    only_island(&window)?;
    crate::orbit::complete_card(&app, runtime.inner(), id, token).await
}

/// "Prazo" num cartão do Orbit na ilha: remarca data e hora no Orbit (sem data, tira o prazo).
#[tauri::command]
pub async fn painel_orbit_reschedule(
    window: WebviewWindow,
    app: AppHandle,
    runtime: State<'_, MochiRuntime>,
    id: String,
    token: String,
    due_on: Option<String>,
    due_time: Option<String>,
) -> Result<crate::orbit::ActionResult, String> {
    only_island(&window)?;
    crate::orbit::reschedule_card(&app, runtime.inner(), id, token, due_on, due_time).await
}

async fn board_with_orbit() -> Board {
    let board = kanban::board();
    let orbit_cards = crate::orbit::read_only_cards().await;
    merge_orbit_cards(board, &orbit_cards)
}

/// O quadro (o mesmo do Hub, com os tokens de uso único e os cartões do Orbit somente leitura).
#[tauri::command]
pub async fn painel_board(window: WebviewWindow) -> Result<Board, String> {
    only_island(&window)?;
    Ok(board_with_orbit().await)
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
    /// "image", "sticker", "audio", "voice", "video" ou "document" quando há mídia; vazio senão.
    pub media: String,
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
    let chat = store
        .chat_ids()
        .into_iter()
        .find(|c| kanban::card_id(c) == id)?;
    let copy = store.chat(&chat)?;
    let skip = copy.messages.len().saturating_sub(MAX_MESSAGES);
    let mut more = copy.more;
    more.add(crate::whatsapp::store::More {
        count: skip as u32,
        unknown: false,
    });
    Some(MessagesView {
        messages: copy
            .messages
            .iter()
            .skip(skip)
            .map(|m| MessageView {
                id: m.id.clone(),
                from_me: m.from_me,
                from: if m.from_me {
                    String::new()
                } else {
                    m.sender_name.clone()
                },
                text: m.text.clone(),
                ts: m.ts,
                media: m.media.clone(),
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

/// Tetos do que se lê da ponte: foto ou figurinha, áudio, vídeo e documento.
const MAX_IMAGE_BYTES: u64 = 8 * 1024 * 1024;
const MAX_AUDIO_BYTES: u64 = 16 * 1024 * 1024;
const MAX_VIDEO_BYTES: u64 = 32 * 1024 * 1024;
const MAX_DOCUMENT_BYTES: u64 = 64 * 1024 * 1024;

/// A mídia de uma mensagem, pronta para a página: o tipo (pelo cabeçalho dos bytes) e o conteúdo.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct MediaData {
    pub mime: String,
    pub base64: String,
}

/// O tipo de uma imagem, áudio ou vídeo pelos primeiros bytes; `None` quando não é um formato conhecido.
pub fn sniff_mime(b: &[u8]) -> Option<&'static str> {
    let at = |n: usize, s: &[u8]| b.len() >= n + s.len() && &b[n..n + s.len()] == s;
    if at(0, &[0xFF, 0xD8, 0xFF]) {
        Some("image/jpeg")
    } else if at(0, b"\x89PNG\r\n\x1a\n") {
        Some("image/png")
    } else if at(0, b"RIFF") && at(8, b"WEBP") {
        Some("image/webp")
    } else if at(0, b"GIF87a") || at(0, b"GIF89a") {
        Some("image/gif")
    } else if at(0, b"OggS") {
        Some("audio/ogg")
    } else if at(0, b"ID3") || (b.len() >= 2 && b[0] == 0xFF && b[1] & 0xE0 == 0xE0) {
        Some("audio/mpeg")
    } else if at(4, b"ftyp") {
        Some(if at(8, b"M4A ") || at(8, b"M4B ") {
            "audio/mp4"
        } else if at(8, b"qt  ") {
            "video/quicktime"
        } else if at(8, b"3g") {
            "video/3gpp"
        } else {
            "video/mp4"
        })
    } else if at(0, &[0x1A, 0x45, 0xDF, 0xA3]) {
        Some("video/webm")
    } else {
        None
    }
}

/// Lê (só leitura) a mídia pelo GOWA ou pela ponte pessoal. Qualquer outro provedor, ou nenhum,
/// recusa; o Lumen não grava nada em disco (o que o GOWA grava para atender o pedido é apagado).
pub async fn media_data(
    provider: Option<&crate::whatsapp::provider::Provider>,
    chat: &str,
    message_id: &str,
    kind: &str,
) -> Result<MediaData, String> {
    use crate::whatsapp::provider::Provider;
    use base64::Engine;
    let Some(provider @ (Provider::Pessoal { .. } | Provider::Gowa { .. })) = provider else {
        return Err(
            "A mídia só aparece com a ligação do WhatsApp (GOWA) ou a ponte pessoal.".into(),
        );
    };
    let (max, want) = match kind {
        "image" | "sticker" => (MAX_IMAGE_BYTES, "image/"),
        "audio" | "voice" => (MAX_AUDIO_BYTES, "audio/"),
        "video" => (MAX_VIDEO_BYTES, "video/"),
        _ => return Err("Este tipo de mídia não aparece no painel.".into()),
    };
    let bytes = provider.media(chat, message_id, max).await.map_err(|_| {
        "Não consegui carregar. A mídia pode ter expirado no WhatsApp ou ser grande demais."
            .to_string()
    })?;
    if bytes.len() as u64 > max {
        return Err("A mídia é grande demais para o painel.".into());
    }
    let mime = sniff_mime(&bytes)
        // Um áudio em MP4 genérico (marca "isom") só se distingue do vídeo pelo tipo da mensagem.
        .map(|m| match m {
            "video/mp4" if want == "audio/" => "audio/mp4",
            m => m,
        })
        .filter(|m| m.starts_with(want))
        .ok_or_else(|| "Formato de mídia não reconhecido.".to_string())?;
    Ok(MediaData {
        mime: mime.into(),
        base64: base64::engine::general_purpose::STANDARD.encode(&bytes),
    })
}

/// A foto ou o áudio de uma mensagem da conversa do cartão `id`, sob demanda e só leitura. O chat e
/// o tipo vêm da cópia cifrada, nunca da página.
#[tauri::command]
pub async fn painel_wa_media(
    window: WebviewWindow,
    id: String,
    message_id: String,
) -> Result<MediaData, String> {
    only_island(&window)?;
    if id.len() > 64 || message_id.len() > 200 {
        return Err("pedido inválido".into());
    }
    let found = pessoal::with_store(|store| {
        let chat = store
            .chat_ids()
            .into_iter()
            .find(|c| kanban::card_id(c) == id)?;
        let m = store
            .chat(&chat)?
            .messages
            .iter()
            .find(|m| m.id == message_id)?;
        Some((chat, m.media.clone()))
    })
    .flatten();
    let Some((chat, kind)) = found else {
        return Err("Mensagem não encontrada.".into());
    };
    let provider = pessoal::provider();
    media_data(provider.as_deref(), &chat, &message_id, &kind).await
}

/// A foto ou o áudio de uma mensagem da conversa ao vivo (a ligação do WhatsApp), sob demanda e só
/// leitura. O chat e o tipo da mídia vêm da caixa em memória, nunca da página; sem a ligação ao
/// vivo, tenta a ponte pessoal.
#[tauri::command]
pub async fn painel_wa_live_media(
    window: WebviewWindow,
    chat: String,
    message_id: String,
) -> Result<MediaData, String> {
    only_island(&window)?;
    if chat.len() > 200 || message_id.len() > 200 {
        return Err("pedido inválido".into());
    }
    if let Some((provider, key, kind)) = whatsapp::panel_media_target(&chat, &message_id) {
        if matches!(
            provider.as_ref(),
            crate::whatsapp::provider::Provider::Gowa { .. }
        ) {
            return media_data(Some(provider.as_ref()), &key, &message_id, kind).await;
        }
        let bridge = pessoal::provider();
        return media_data(bridge.as_deref(), &key, &message_id, kind).await;
    }
    Err("Mensagem não encontrada.".into())
}

/// A foto de perfil de uma conversa da lista; `None` quando não há (ficam as iniciais).
#[tauri::command]
pub async fn painel_wa_avatar(
    window: WebviewWindow,
    chat: String,
) -> Result<Option<MediaData>, String> {
    use base64::Engine;
    only_island(&window)?;
    if chat.len() > 200 {
        return Err("pedido inválido".into());
    }
    Ok(whatsapp::panel_avatar(&chat).await.and_then(|bytes| {
        let mime = sniff_mime(&bytes).filter(|m| m.starts_with("image/"))?;
        Some(MediaData {
            mime: mime.into(),
            base64: base64::engine::general_purpose::STANDARD.encode(bytes.as_slice()),
        })
    }))
}

/// "Salvar como" de um documento recebido (só no clique do dono): baixa pela ponte, pergunta onde
/// gravar e grava lá. O chat e o nome vêm do Rust, nunca da página. `false` quando o dono cancela.
#[tauri::command]
pub async fn painel_wa_save_document(
    window: WebviewWindow,
    chat: Option<String>,
    card: Option<String>,
    message_id: String,
) -> Result<bool, String> {
    only_island(&window)?;
    if message_id.len() > 200 {
        return Err("pedido inválido".into());
    }
    let (provider, chat, name) = match (chat, card) {
        (Some(chat), None) if chat.len() <= 200 => {
            let (provider, key, kind) = whatsapp::panel_media_target(&chat, &message_id)
                .ok_or("Mensagem não encontrada.")?;
            if kind != "document" {
                return Err("Só documentos podem ser salvos.".into());
            }
            let name = whatsapp::panel_document_name(&key, &message_id);
            (Some(provider), key, name)
        }
        (None, Some(card)) if card.len() <= 64 => {
            let chat = pessoal::with_store(|store| {
                let chat = store
                    .chat_ids()
                    .into_iter()
                    .find(|c| kanban::card_id(c) == card)?;
                let m = store
                    .chat(&chat)?
                    .messages
                    .iter()
                    .find(|m| m.id == message_id && m.media == "document")?;
                Some((chat, m.id.clone()))
            })
            .flatten()
            .ok_or("Mensagem não encontrada.")?
            .0;
            (pessoal::provider(), chat, None)
        }
        _ => return Err("pedido inválido".into()),
    };
    let provider = provider.ok_or("O WhatsApp não está ligado.")?;
    let bytes = provider
        .media(&chat, &message_id, MAX_DOCUMENT_BYTES)
        .await
        .map_err(|_| {
            "Não consegui baixar. O documento pode ter expirado no WhatsApp ou passar de 64 MB."
                .to_string()
        })?;
    crate::whatsapp::documento::save_as(&window, name.as_deref(), bytes).await
}

/// Todas as conversas do WhatsApp (até 100), da ligação ao vivo, com a última mensagem e as não lidas.
#[tauri::command]
pub async fn painel_wa_chats(window: WebviewWindow) -> Result<Vec<whatsapp::ChatRow>, String> {
    only_island(&window)?;
    whatsapp::panel_chats().await
}

/// A conversa aberta, lida de novo do gateway (as últimas 50 mensagens, inclusive o que o dono
/// mandou do celular).
#[tauri::command]
pub async fn painel_wa_conversation(
    window: WebviewWindow,
    chat: String,
) -> Result<whatsapp::ConversationView, String> {
    only_island(&window)?;
    if chat.is_empty() || chat.len() > 200 {
        return Err("pedido inválido".into());
    }
    whatsapp::panel_conversation(&chat).await
}

/// "Gerar resposta": o texto que o modelo sugere para a conversa ao vivo, a partir das últimas 30
/// mensagens da caixa. Só devolve o texto: quem edita e envia é o dono, pelo clique em Enviar.
#[tauri::command]
pub async fn painel_wa_generate(
    window: WebviewWindow,
    app: AppHandle,
    chat: String,
) -> Result<String, String> {
    only_island(&window)?;
    if chat.is_empty() || chat.len() > 200 {
        return Err("pedido inválido".into());
    }
    let messages: Vec<_> = whatsapp::panel_thread(&chat, resposta::REPLY_MESSAGES)
        .iter()
        .map(resposta::stored_for_prompt)
        .collect();
    resposta::generate_for_app(app, &messages).await
}

/// "Aprovar" no cartão da conversa: o mesmo caminho do Hub (cria o rascunho na ponte e abre o
/// Approval Gate; quem envia é o Gate, depois que o dono aprova lá). Devolve o quadro novo.
#[tauri::command]
pub async fn painel_approve(
    window: WebviewWindow,
    runtime: tauri::State<'_, MochiRuntime>,
    id: String,
    token: String,
    text: String,
) -> Result<Board, String> {
    only_island(&window)?;
    if id.len() > 64 || token.len() > 128 || text.len() > aprovar::MAX_SEND_CHARS * 4 {
        return Err("pedido inválido".into());
    }
    aprovar::click(runtime.inner(), &id, &token, &text).await?;
    kanban::notify_board_changed();
    Ok(board_with_orbit().await)
}

/// "Mover" na aba Quadro da ilha grande: o mesmo caminho do Hub (token de uso único), só da ilha.
/// Devolve o quadro já com os tokens novos.
#[tauri::command]
pub async fn painel_move(
    window: WebviewWindow,
    id: String,
    token: String,
    to: Column,
) -> Result<Board, String> {
    only_island(&window)?;
    let board = kanban::move_any(&id, &token, to)?;
    let orbit_cards = crate::orbit::read_only_cards().await;
    Ok(merge_orbit_cards(board, &orbit_cards))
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
        let path = std::env::temp_dir().join(format!(
            "lumen-painel-{}-{}.lumen",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::SeqCst)
        ));
        let _ = std::fs::remove_file(&path);
        Store::open(&path, [7u8; 32]).unwrap()
    }

    fn msg(n: usize, from_me: bool) -> StoredMessage {
        StoredMessage {
            id: format!("m{n}"),
            sender: A.into(),
            sender_name: "Ana Sintetica".into(),
            text: format!("mensagem sintetica {n}"),
            ts: 1000 + n as i64,
            from_me,
            media: String::new(),
        }
    }

    #[test]
    fn the_messages_come_oldest_first_with_who_wrote_and_the_marker_of_what_was_left_out() {
        let mut store = store();
        store.upsert(
            A,
            "Ana Sintetica",
            (1..=3).map(|n| msg(n, n == 2)).collect(),
        );
        let view = messages_view(&store, &kanban::card_id(A)).unwrap();
        assert_eq!(
            view.messages
                .iter()
                .map(|m| m.id.as_str())
                .collect::<Vec<_>>(),
            ["m1", "m2", "m3"]
        );
        assert_eq!(view.messages[0].from, "Ana Sintetica");
        assert!(!view.messages[0].from_me);
        assert!(
            view.messages[1].from_me && view.messages[1].from.is_empty(),
            "o dono não leva nome"
        );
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
        store.upsert(
            A,
            "Ana Sintetica",
            (1..=53).map(|n| msg(n, false)).collect(),
        );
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
    fn orbit_cards_enter_the_island_board_as_read_only_without_write_tokens() {
        let orbit_cards = vec![
            orbit_dados::Card {
                id: "orbit-10".into(),
                orbit_id: 10,
                column: "precisa",
                title: "Enviar contrato sintético".into(),
                client_id: Some("cli-1".into()),
                client_name: "Empresa Sintética".into(),
                due_on: Some("2026-12-10".into()),
                due_time: Some("14:00".into()),
                priority: Some("alta".into()),
                overdue: true,
                days_overdue: 3,
                done: false,
                can_complete: true,
                move_token: "segredo-nao-deve-vazar".into(),
            },
            orbit_dados::Card {
                id: "orbit-11".into(),
                orbit_id: 11,
                column: "feito",
                title: "Fechar proposta".into(),
                client_id: None,
                client_name: String::new(),
                due_on: None,
                due_time: None,
                priority: None,
                overdue: false,
                days_overdue: 0,
                done: true,
                can_complete: false,
                move_token: String::new(),
            },
        ];
        let base = Board {
            available: false,
            brain: "ok",
            mail_personal: false,
            cards: Vec::new(),
        };
        let merged = merge_orbit_cards(base, &orbit_cards);
        assert_eq!(merged.cards.len(), 2);
        let first = &merged.cards[0];
        assert_eq!(first.id, "orbit-10");
        assert_eq!(first.kind, CardKind::Orbit);
        assert_eq!(first.column, Column::NeedsYou);
        assert_eq!(first.title, "Enviar contrato sintético");
        assert_eq!(
            first.summary.as_deref(),
            Some("Empresa Sintética · Prazo 10/12 14:00 · Atrasada")
        );
        assert!(
            first.move_token.is_empty(),
            "token de escrita do Orbit nunca vai para a Ilha"
        );
        let json = serde_json::to_value(first).unwrap();
        assert_eq!(json["kind"], "orbit");
        assert_eq!(json["moveToken"], "");

        let second = &merged.cards[1];
        assert_eq!(second.column, Column::Done);
        assert!(second.summary.is_none());
    }

    fn block_on<T>(f: impl std::future::Future<Output = T>) -> T {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(f)
    }

    #[test]
    fn the_mime_comes_from_the_first_bytes() {
        assert_eq!(
            sniff_mime(&[0xFF, 0xD8, 0xFF, 0xE0, 0, 0]),
            Some("image/jpeg")
        );
        assert_eq!(sniff_mime(b"\x89PNG\r\n\x1a\nxxxx"), Some("image/png"));
        assert_eq!(sniff_mime(b"RIFF\x10\0\0\0WEBPVP8 "), Some("image/webp"));
        assert_eq!(
            sniff_mime(b"RIFF\x10\0\0\0WAVEfmt "),
            None,
            "RIFF que não é WEBP"
        );
        assert_eq!(sniff_mime(b"GIF89a\x01\0"), Some("image/gif"));
        assert_eq!(sniff_mime(b"OggS\0\x02"), Some("audio/ogg"));
        assert_eq!(sniff_mime(b"ID3\x04\0\0"), Some("audio/mpeg"));
        assert_eq!(sniff_mime(&[0xFF, 0xFB, 0x90, 0x00]), Some("audio/mpeg"));
        assert_eq!(sniff_mime(b"\0\0\0\x20ftypM4A "), Some("audio/mp4"));
        assert_eq!(sniff_mime(b"\0\0\0\x20ftypisom"), Some("video/mp4"));
        assert_eq!(sniff_mime(b"\0\0\0\x14ftypqt  "), Some("video/quicktime"));
        assert_eq!(sniff_mime(b"\0\0\0\x14ftyp3gp4"), Some("video/3gpp"));
        assert_eq!(sniff_mime(b"<html>"), None);
        assert_eq!(sniff_mime(&[]), None);
        assert_eq!(sniff_mime(&[0xFF]), None);
    }

    #[test]
    fn media_is_refused_unless_the_bridge_is_the_personal_one() {
        use crate::whatsapp::gateway::Kind;
        use crate::whatsapp::provider::{parse_base, Provider};
        let orbit =
            Provider::new(Kind::Orbit, parse_base("http://127.0.0.1:9").unwrap(), None).unwrap();
        let err = block_on(media_data(Some(&orbit), A, "m1", "image")).unwrap_err();
        assert!(err.contains("ponte pessoal"), "{err}");
        let none = block_on(media_data(None, A, "m1", "voice")).unwrap_err();
        assert!(none.contains("ponte pessoal"), "{none}");
        let pessoal = Provider::new(
            Kind::Pessoal,
            parse_base("http://127.0.0.1:9").unwrap(),
            None,
        )
        .unwrap();
        let kind = block_on(media_data(Some(&pessoal), A, "m1", "location")).unwrap_err();
        assert!(kind.contains("não aparece"), "{kind}");
    }

    /// Um GOWA falso na porta de loopback: responde pelo caminho, com o corpo dado.
    fn fake_gowa(routes: Vec<(&'static str, &'static str)>) -> crate::whatsapp::provider::Provider {
        use crate::whatsapp::gateway::Kind;
        use crate::whatsapp::provider::{parse_base, Provider};
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = parse_base(&format!("http://{}", listener.local_addr().unwrap())).unwrap();
        std::thread::spawn(move || {
            for mut conn in listener.incoming().flatten().take(3) {
                let mut buf = [0u8; 4096];
                let n = conn.read(&mut buf).unwrap_or(0);
                let target = String::from_utf8_lossy(&buf[..n])
                    .split_whitespace()
                    .nth(1)
                    .unwrap_or("")
                    .to_string();
                let path = target.split('?').next().unwrap_or("");
                let body = routes
                    .iter()
                    .find(|r| r.0 == path)
                    .map(|r| r.1)
                    .unwrap_or("{}");
                let head = format!(
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = conn.write_all(head.as_bytes());
                let _ = conn.write_all(body.as_bytes());
            }
        });
        Provider::new(Kind::Gowa, base, None).unwrap()
    }

    #[test]
    fn gowa_media_is_read_and_typed_by_its_first_bytes_and_the_kind_must_match() {
        let gowa = fake_gowa(vec![
            (
                "/devices",
                r#"{"results":[{"id":"d1","state":"logged_in","jid":"5500000000002@s.whatsapp.net"}]}"#,
            ),
            (
                "/message/m1/download",
                r#"{"results":{"file_path":"statics/media/a.ogg"}}"#,
            ),
            ("/statics/media/a.ogg", "OggS\0\x02abc"),
        ]);
        let ok = block_on(media_data(Some(&gowa), A, "m1", "voice")).unwrap();
        assert_eq!(ok.mime, "audio/ogg");
        assert!(!ok.base64.is_empty());
        // Vídeo e documento continuam como rótulo: nem chega ao gateway.
        // Documento não vira mídia da página: é "Salvar como".
        let doc = block_on(media_data(Some(&gowa), A, "m1", "document")).unwrap_err();
        assert!(doc.contains("não aparece"), "{doc}");
    }

    #[test]
    fn gowa_audio_is_not_taken_for_a_photo() {
        let gowa = fake_gowa(vec![
            (
                "/devices",
                r#"{"results":[{"id":"d1","state":"logged_in","jid":"5500000000002@s.whatsapp.net"}]}"#,
            ),
            (
                "/message/m1/download",
                r#"{"results":{"file_path":"statics/media/a.ogg"}}"#,
            ),
            ("/statics/media/a.ogg", "OggS\0\x02abc"),
        ]);
        let err = block_on(media_data(Some(&gowa), A, "m1", "image")).unwrap_err();
        assert!(err.contains("não reconhecido"), "{err}");
    }

    #[test]
    fn the_live_media_kind_comes_from_the_message_type() {
        use crate::whatsapp::model::Media;
        assert_eq!(whatsapp::panel_media_kind(&Media::Image), Some("image"));
        assert_eq!(whatsapp::panel_media_kind(&Media::Sticker), Some("sticker"));
        assert_eq!(
            whatsapp::panel_media_kind(&Media::Voice { seconds: None }),
            Some("voice")
        );
        assert_eq!(
            whatsapp::panel_media_kind(&Media::Audio { seconds: Some(3) }),
            Some("audio")
        );
        assert_eq!(whatsapp::panel_media_kind(&Media::Video), Some("video"));
        assert_eq!(
            whatsapp::panel_media_kind(&Media::Document { name: None }),
            Some("document")
        );
        for other in [Media::None, Media::Location, Media::Contact, Media::Other] {
            assert_eq!(whatsapp::panel_media_kind(&other), None);
        }
        // Sem a ligação ao vivo no teste, o chat e a mensagem não existem: nada a ler.
        assert!(whatsapp::panel_media_target(A, "m1").is_none());
    }

    #[test]
    fn the_media_kind_reaches_the_page() {
        let mut store = store();
        store.upsert(
            A,
            "Ana Sintetica",
            vec![
                StoredMessage {
                    media: "image".into(),
                    ..msg(1, false)
                },
                msg(2, false),
            ],
        );
        let view = messages_view(&store, &kanban::card_id(A)).unwrap();
        let json = serde_json::to_value(&view).unwrap();
        assert_eq!(json["messages"][0]["media"], "image");
        assert_eq!(json["messages"][1]["media"], "");
    }

    /// Os corpos dos comandos de cada arquivo, a partir do `#[tauri::command]`, sem os testes.
    fn command_bodies(source: &str) -> Vec<String> {
        let normalized = source.replace("\r\n", "\n");
        let code = normalized.split("#[cfg(test)]").next().unwrap();
        code.split("#[tauri::command]")
            .skip(1)
            .map(|part| part.split("\n}\n").next().unwrap_or(part).to_string())
            .collect()
    }

    #[test]
    fn every_new_command_refuses_a_window_that_is_not_its_own() {
        let files = [
            ("painel/mod.rs", include_str!("mod.rs")),
            ("mail/painel.rs", include_str!("../mail/painel.rs")),
        ];
        let mut seen = 0;
        for (name, source) in files {
            for body in command_bodies(source) {
                seen += 1;
                let after_sig = body.split_once('{').map(|(_, rest)| rest).unwrap_or(&body);
                let head: String = after_sig.lines().take(8).collect::<Vec<_>>().join("\n");
                assert!(
                    head.contains("only_island(&window)?"),
                    "{name}: um comando sem a conferência da janela:\n{head}"
                );
            }
        }
        assert!(
            seen >= 10,
            "só {seen} comandos achados: a varredura quebrou?"
        );
    }

    #[test]
    fn only_the_island_window_is_let_in() {
        assert_eq!(crate::island::WINDOW_LABEL, "island");
        for other in [
            "settings", "mochi", "pill", "painel", "", "Island", "island ", "main",
        ] {
            assert_ne!(other, crate::island::WINDOW_LABEL, "{other:?}");
        }
    }

    #[test]
    fn this_file_never_logs_or_writes_what_it_shows() {
        let code = include_str!("mod.rs").split("#[cfg(test)]").next().unwrap();
        // Nenhum log: nenhum texto de conversa ou e-mail pode entrar num.
        assert_eq!(
            code.matches("log::line(").count(),
            0,
            "um log novo precisa ser revisto: nenhum texto de conversa ou e-mail pode entrar nele"
        );
        for forbidden in [
            "fs::write",
            "File::create",
            "OpenOptions",
            "println!",
            "eprintln!",
            "dbg!",
        ] {
            assert!(!code.contains(forbidden), "{forbidden}");
        }
    }
}
