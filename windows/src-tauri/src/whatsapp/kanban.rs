// O kanban das conversas (J2.3, D30): Precisa de você / A fazer / Esperando alguém / Feito / Não vou
// fazer. O estado do cartão mora aqui, no Rust: a página só recebe uma visão e devolve (cartão,
// token de uso único, coluna de destino). Mover um cartão é sempre ação do dono, nunca do modelo.
//
// De onde vêm os cartões: das conversas da cópia cifrada (store.rs). Uma conversa que precisa de
// resposta (resposta.rs) aparece em "Precisa de você" sozinha. Quando o dono move um cartão, a
// coluna fica gravada na cópia (um `Item` "coluna"); se depois chega mensagem nova da outra pessoa
// que pede resposta, o cartão volta para "Precisa de você". Conversa que o dono respondeu e nunca
// moveu simplesmente sai do quadro. Apagar a conversa apaga o cartão (os itens vão junto).
//
// O que reaproveita de `action_cards.rs` (OpenBot 01): o token de uso único e sua conferência em
// tempo constante (`random_hex`, `tokens_match`) e as regras de decisão: o token é de um cartão só,
// é consumido na primeira tentativa que o confere (clique duplo e token alheio não mudam nada) e
// cada visão do quadro entrega um token novo. A máquina `CardState` de lá modela a execução de uma
// ação (aguardando → permitido → executando → confirmado, com verificação e recibo); este quadro só
// muda de coluna, então tem a sua tabela de movimentos (`Column::can_move`). A execução volta a
// ser da máquina de lá na J2.4, quando "Aprovar" enviar o rascunho.
//
// Privacidade (D2, D24): a visão leva o nome da conversa, o resumo e o rascunho só para a janela do
// Hub; o id do cartão é um hash curto, nunca o número. O log (`pessoal::audit`) recebe só a
// etiqueta opaca da conversa. Um teste confere que este arquivo não escreve em outro lugar.

use std::collections::HashMap;
use std::fmt;
use std::sync::{LazyLock, Mutex, PoisonError};

use serde::{Deserialize, Serialize};
use tauri::WebviewWindow;

use super::aprovar;
use super::citacao::{self, Part};
use super::model;
use super::pessoal;
use super::resposta::{self, Status, KIND_CITES, KIND_COLUMN, KIND_RECEIPT, KIND_SUMMARY};
use super::store::Store;
use crate::action_cards::{random_hex, tokens_match};
use crate::mochi::MochiRuntime;

/// No máximo tantos cartões por coluna na visão (os mais recentes).
const MAX_PER_COLUMN: usize = 50;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum Column {
    #[serde(rename = "precisa")]
    NeedsYou,
    #[serde(rename = "afazer")]
    ToDo,
    #[serde(rename = "esperando")]
    Waiting,
    #[serde(rename = "feito")]
    Done,
    #[serde(rename = "nao")]
    WontDo,
}

impl Column {
    pub const ALL: [Column; 5] = [
        Column::NeedsYou,
        Column::ToDo,
        Column::Waiting,
        Column::Done,
        Column::WontDo,
    ];

    /// O texto gravado na cópia (o mesmo que a página usa).
    pub fn slug(self) -> &'static str {
        match self {
            Column::NeedsYou => "precisa",
            Column::ToDo => "afazer",
            Column::Waiting => "esperando",
            Column::Done => "feito",
            Column::WontDo => "nao",
        }
    }

    pub fn from_slug(slug: &str) -> Option<Column> {
        Column::ALL.into_iter().find(|c| c.slug() == slug)
    }

    /// Colunas abertas aguardando ação (as mesmas contadas nos badges da barra lateral).
    pub fn is_open(self) -> bool {
        matches!(self, Column::NeedsYou | Column::ToDo | Column::Waiting)
    }

    /// A tabela dos movimentos: de qualquer coluna para qualquer outra (reabrir um "Feito" também
    /// vale), nunca para a mesma.
    pub fn can_move(from: Column, to: Column) -> bool {
        Column::ALL.contains(&from) && Column::ALL.contains(&to) && from != to
    }
}

/// O tipo do cartão: conversa (J2), e-mail (J3), sessão de código (J11.4) ou Orbit (read-only na Ilha).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum CardKind {
    #[serde(rename = "conversa")]
    Conversation,
    #[serde(rename = "email")]
    Email,
    /// Uma sessão aberta pelo `delegar_codigo` (J11.4).
    #[serde(rename = "sessao")]
    Session,
    /// Uma pendência do Orbit em modo somente leitura (J5.2, exibida no painel da Ilha).
    #[serde(rename = "orbit")]
    #[allow(dead_code)]
    Orbit,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum CardStatus {
    /// Resumo e rascunho são da última mensagem.
    Ready,
    /// Há resumo, mas chegou mensagem depois: o rascunho não é mostrado.
    Stale,
    /// O resumo é da última mensagem, mas o rascunho passou de 24 h ou já foi usado (J2.5).
    Expired,
    /// Ainda não foi resumida.
    Pending,
    /// As duas assinaturas abaixo de 10 %: ninguém foi chamado (D23).
    NoQuota,
    /// Nem Claude nem ChatGPT/Codex têm login ou CLI.
    NoBrain,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum SummaryPart {
    Text { text: String },
    Cite { number: usize },
    Unverified,
}

/// A mensagem a que uma citação conferida aponta.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CardSource {
    pub number: usize,
    pub message_id: String,
    /// O nome de quem escreveu (vazio quando é o dono).
    pub from: String,
    pub from_me: bool,
    pub text: String,
    pub ts: i64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Receipt {
    pub ts: i64,
    pub draft_id: String,
}

/// O que só um cartão de e-mail tem (J3.1): remetente e assunto, só para a janela do Hub.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MailInfo {
    pub sender: String,
    pub subject: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Card {
    pub id: String,
    pub kind: CardKind,
    pub column: Column,
    pub title: String,
    pub group: bool,
    /// O resumo em texto puro (citações como `[1]` e `[?]`).
    pub summary: Option<String>,
    /// O mesmo resumo em pedaços: texto, citação conferida (número) e citação não verificada (J2.7).
    pub summary_parts: Vec<SummaryPart>,
    /// As mensagens de origem das citações conferidas, para a página abri-las.
    pub sources: Vec<CardSource>,
    pub draft: Option<String>,
    /// Até quando o rascunho vale (ms), quando está à mostra (J2.5).
    pub draft_expires_at: Option<i64>,
    /// O recibo do último "Aprovar": hora e id do rascunho da ponte, nunca texto (J2.4).
    pub receipt: Option<Receipt>,
    /// Hora (ms) da última mensagem da conversa.
    pub last_ts: i64,
    pub status: CardStatus,
    /// De uso único: a página o devolve ao mover o cartão e recebe outro na visão seguinte.
    pub move_token: String,
    /// Remetente e assunto, só nos cartões de e-mail.
    pub mail: Option<MailInfo>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Board {
    /// A cópia cifrada está aberta (WhatsApp pessoal ligado e com chave).
    pub available: bool,
    /// "ok", "semCota" ou "semCerebro": o que o último ciclo do modelo encontrou.
    pub brain: &'static str,
    /// O dono escolheu a conta pessoal do e-mail (J3.5); sem ela nenhum e-mail entra no quadro.
    pub mail_personal: bool,
    pub cards: Vec<Card>,
}

/// O id do cartão: 8 bytes do SHA-256 do id da conversa, em hexadecimal. Não revela o número.
pub fn card_id(chat: &str) -> String {
    let digest = ring::digest::digest(&ring::digest::SHA256, chat.as_bytes());
    digest.as_ref()[..8]
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// A coluna em que a conversa está agora, ou `None` quando ela não tem cartão.
pub(crate) fn column_of(store: &Store, chat: &str) -> Option<Column> {
    let want = resposta::effective(store, chat);
    let last_ts = store.chat(chat)?.messages.last()?.ts;
    let moved = resposta::get(store, KIND_COLUMN, chat)
        .and_then(|i| Column::from_slug(&i.text).map(|c| (c, i.ts)));
    match moved {
        // Mensagem nova que pede resposta, depois de o dono mover o cartão: volta para "Precisa de você".
        Some((_, moved_at)) if want.wants_reply() && last_ts > moved_at => Some(Column::NeedsYou),
        Some((column, _)) => Some(column),
        None => want.wants_reply().then_some(Column::NeedsYou),
    }
}

fn status_of(store: &Store, chat: &str, brain: Status, now: i64) -> CardStatus {
    if resposta::is_fresh(store, chat) {
        if resposta::live_draft(store, chat, now).is_some() {
            CardStatus::Ready
        } else {
            CardStatus::Expired
        }
    } else if resposta::get(store, KIND_SUMMARY, chat).is_some() {
        CardStatus::Stale
    } else {
        match brain {
            Status::NoQuota => CardStatus::NoQuota,
            Status::NoBrain => CardStatus::NoBrain,
            Status::Idle | Status::Ok => CardStatus::Pending,
        }
    }
}

/// Os cartões de conversa da cópia, mais recentes primeiro em cada coluna. Cada cartão leva o token
/// de uso único dele (o que já existe é mantido até ser usado); os tokens de cartões que sumiram
/// são esquecidos.
pub fn build(
    store: &Store,
    brain: Status,
    tokens: &mut HashMap<String, String>,
    now: i64,
) -> Vec<Card> {
    let mut cards: Vec<Card> = Vec::new();
    for chat in store.chat_ids() {
        let Some(column) = column_of(store, &chat) else {
            continue;
        };
        let Some(copy) = store.chat(&chat) else {
            continue;
        };
        let id = card_id(&chat);
        let token = match tokens.get(&id) {
            Some(t) => t.clone(),
            None => match random_hex(16) {
                Ok(t) => {
                    tokens.insert(id.clone(), t.clone());
                    t
                }
                // Sem sorteio não há token: sem token o cartão não se move, mas continua visível.
                Err(_) => String::new(),
            },
        };
        let status = status_of(store, &chat, brain, now);
        let stored_summary = resposta::get(store, KIND_SUMMARY, &chat).map(|i| i.text.as_str());
        let summary_parts: Vec<SummaryPart> = stored_summary
            .map(|t| {
                citacao::parts(t)
                    .into_iter()
                    .map(|p| match p {
                        Part::Text(text) => SummaryPart::Text { text },
                        Part::Cite(number) => SummaryPart::Cite { number },
                        Part::Unverified => SummaryPart::Unverified,
                    })
                    .collect()
            })
            .unwrap_or_default();
        let sources: Vec<CardSource> = resposta::get(store, KIND_CITES, &chat)
            .map(|i| citacao::read_record(&i.text))
            .unwrap_or_default()
            .into_iter()
            .filter_map(|(number, message_id)| {
                let m = copy.messages.iter().find(|m| m.id == message_id)?;
                Some(CardSource {
                    number,
                    message_id,
                    from: if m.from_me {
                        String::new()
                    } else {
                        m.sender_name.clone()
                    },
                    from_me: m.from_me,
                    text: m.text.clone(),
                    ts: m.ts,
                })
            })
            .collect();
        let live = (status == CardStatus::Ready)
            .then(|| resposta::live_draft(store, &chat, now))
            .flatten();
        let receipt = (column == Column::Waiting)
            .then(|| resposta::get(store, KIND_RECEIPT, &chat))
            .flatten()
            .filter(|r| resposta::get(store, KIND_COLUMN, &chat).is_none_or(|c| r.ts >= c.ts))
            .map(|r| Receipt {
                ts: r.ts,
                draft_id: r.text.clone(),
            });
        let title = if copy.name.trim().is_empty() {
            model::display_number(&chat)
        } else {
            copy.name.clone()
        };
        cards.push(Card {
            id,
            kind: CardKind::Conversation,
            column,
            title,
            group: model::is_group(&chat),
            summary: stored_summary.map(citacao::plain),
            summary_parts,
            sources,
            draft: live.map(|i| i.text.clone()),
            draft_expires_at: live.map(|i| i.ts.saturating_add(resposta::DRAFT_TTL_MS)),
            receipt,
            last_ts: copy.messages.last().map_or(0, |m| m.ts),
            status,
            move_token: token,
            mail: None,
        });
    }
    cards.sort_by_key(|a| std::cmp::Reverse(a.last_ts));
    let mut per_column: HashMap<&'static str, usize> = HashMap::new();
    cards.retain(|c| {
        let n = per_column.entry(c.column.slug()).or_default();
        *n += 1;
        *n <= MAX_PER_COLUMN
    });
    let alive: Vec<String> = cards.iter().map(|c| c.id.clone()).collect();
    // Os tokens dos cartões de e-mail são do módulo `mail` (J3), que os esquece quando o cartão sai.
    tokens.retain(|id, _| {
        crate::mail::cartoes::is_mail_id(id)
            || crate::delegar_quadro::is_sessao_id(id)
            || alive.contains(id)
    });
    cards
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MoveError {
    NotFound,
    TokenMismatch,
    SameColumn,
    Unavailable,
}

impl fmt::Display for MoveError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::NotFound => "Cartão não encontrado. Ele pode ter saído do quadro.",
            Self::TokenMismatch => {
                "O pedido não pertence a este cartão (ou já foi usado). Nada foi movido."
            }
            Self::SameColumn => "O cartão já está nessa coluna.",
            Self::Unavailable => "A cópia das conversas não está aberta.",
        })
    }
}

/// Consome o token de uso único do cartão: só a primeira tentativa que o confere vale; token alheio,
/// vazio ou já usado não muda nada e não gasta o token do cartão.
pub(crate) fn take_token(
    tokens: &mut HashMap<String, String>,
    id: &str,
    token: &str,
) -> Result<(), MoveError> {
    match tokens.get(id) {
        Some(expected) if !token.is_empty() && tokens_match(expected, token) => {
            tokens.remove(id);
            Ok(())
        }
        _ => Err(MoveError::TokenMismatch),
    }
}

/// Move o cartão para outra coluna. O token é de uso único: é consumido na primeira tentativa que o
/// confere, então um segundo clique com o mesmo token não faz nada. Devolve o id da conversa.
pub fn move_card(
    store: &mut Store,
    tokens: &mut HashMap<String, String>,
    id: &str,
    token: &str,
    to: Column,
    now: i64,
) -> Result<String, MoveError> {
    let chat = store
        .chat_ids()
        .into_iter()
        .find(|c| card_id(c) == id)
        .ok_or(MoveError::NotFound)?;
    let from = column_of(store, &chat).ok_or(MoveError::NotFound)?;
    take_token(tokens, id, token)?;
    if !Column::can_move(from, to) {
        return Err(MoveError::SameColumn);
    }
    resposta::put(store, KIND_COLUMN, &chat, to.slug().to_string(), now);
    Ok(chat)
}

// ── Os comandos da página ─────────────────────────────────────────────────────

static TOKENS: LazyLock<Mutex<HashMap<String, String>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// Os tokens de uso único dos cartões: o mesmo para mover (`kanban_move`) e para aprovar (`aprovar`).
pub(crate) fn tokens() -> &'static Mutex<HashMap<String, String>> {
    &TOKENS
}

pub(crate) fn board() -> Board {
    let brain = resposta::status();
    let now = super::gateway::now_ms();
    let cards = pessoal::with_store(|store| {
        build(
            store,
            brain,
            &mut TOKENS.lock().unwrap_or_else(PoisonError::into_inner),
            now,
        )
    });
    // O e-mail (J3) entra no mesmo quadro, sem depender de o WhatsApp estar ligado.
    let (mail_cards, mail_personal) = crate::mail::quadro::kanban_cards(
        &mut TOKENS.lock().unwrap_or_else(PoisonError::into_inner),
    );
    let available = cards.is_some();
    let mut cards = cards.unwrap_or_default();
    cards.extend(mail_cards);
    // As sessões delegadas (J11.4) também entram no quadro, sem depender do WhatsApp.
    cards.extend(crate::delegar_quadro::cartoes(
        &mut TOKENS.lock().unwrap_or_else(PoisonError::into_inner),
    ));
    cards.sort_by_key(|a| std::cmp::Reverse(a.last_ts));
    Board {
        available,
        mail_personal,
        brain: match brain {
            Status::NoQuota => "semCota",
            Status::NoBrain => "semCerebro",
            Status::Idle | Status::Ok => "ok",
        },
        cards,
    }
}

/// Conta cartões abertos de conversa do WhatsApp na cópia sem gerar tokens nem montar resumos,
/// respeitando o limite `MAX_PER_COLUMN` por coluna aberta de `build`.
pub(crate) fn count_open_whatsapp(store: &Store) -> usize {
    let mut needs_you = 0usize;
    let mut todo = 0usize;
    let mut waiting = 0usize;
    for chat in store.chat_ids() {
        let Some(column) = column_of(store, &chat) else {
            continue;
        };
        if store.chat(&chat).is_none() {
            continue;
        }
        match column {
            Column::NeedsYou => needs_you = (needs_you + 1).min(MAX_PER_COLUMN),
            Column::ToDo => todo = (todo + 1).min(MAX_PER_COLUMN),
            Column::Waiting => waiting = (waiting + 1).min(MAX_PER_COLUMN),
            Column::Done | Column::WontDo => {}
        }
    }
    needs_you + todo + waiting
}

/// Conta os cartões abertos de conversa do WhatsApp para a barra lateral do Hub. Só leitura.
pub(crate) fn open_whatsapp_card_count() -> usize {
    pessoal::with_store(|store| count_open_whatsapp(store)).unwrap_or(0)
}

/// Os cartões da coluna "A fazer", do que espera há mais tempo para o mais novo, como (id, rótulo):
/// o insumo do plano do dia (J4.4). O rótulo é o assunto, no e-mail, ou o nome da conversa. Só leitura.
pub(crate) fn todo_cards() -> Vec<(String, String)> {
    // Sessão em andamento não é tarefa do dia (J11.4).
    let mut cards: Vec<Card> = board()
        .cards
        .into_iter()
        .filter(|c| c.column == Column::ToDo && c.kind != CardKind::Session)
        .collect();
    cards.sort_by_key(|c| c.last_ts);
    cards
        .into_iter()
        .map(|c| {
            let label = c
                .mail
                .as_ref()
                .map(|m| m.subject.clone())
                .filter(|s| !s.trim().is_empty())
                .unwrap_or(c.title);
            (c.id, label)
        })
        .collect()
}

#[tauri::command]
pub fn kanban_board(window: WebviewWindow) -> Result<Board, String> {
    crate::window_guard::only_hub(&window)?;
    Ok(board())
}

/// Move um cartão e devolve o quadro já com os tokens novos. Em erro a página relê o quadro.
#[tauri::command]
pub fn kanban_move(
    window: WebviewWindow,
    id: String,
    token: String,
    to: Column,
) -> Result<Board, String> {
    crate::window_guard::only_hub(&window)?;
    move_any(&id, &token, to)
}

/// Notifica Hub e Ilha que o quadro mudou.
pub(crate) fn notify_board_changed() {
    pessoal::changed();
}

/// O mesmo mover do Hub, para quem já conferiu a janela (o Hub em `kanban_move`, a ilha grande em
/// `painel_move`): o token de uso único é a garantia de que o dono viu o cartão.
pub(crate) fn move_any(id: &str, token: &str, to: Column) -> Result<Board, String> {
    if id.len() > 64 || token.len() > 128 {
        return Err("pedido inválido".into());
    }
    if crate::delegar_quadro::is_sessao_id(id) {
        let moved = crate::delegar_quadro::mover(
            &mut TOKENS.lock().unwrap_or_else(PoisonError::into_inner),
            id,
            token,
            to,
        );
        return moved
            .map(|()| {
                pessoal::changed();
                board()
            })
            .map_err(|e| e.to_string());
    }
    if crate::mail::cartoes::is_mail_id(id) {
        let moved = crate::mail::quadro::kanban_move(
            &mut TOKENS.lock().unwrap_or_else(PoisonError::into_inner),
            id,
            token,
            to,
        );
        return moved
            .map(|()| {
                pessoal::changed();
                board()
            })
            .map_err(|e| e.to_string());
    }
    let moved = pessoal::with_store_saved(|store| {
        move_card(
            store,
            &mut TOKENS.lock().unwrap_or_else(PoisonError::into_inner),
            id,
            token,
            to,
            super::gateway::now_ms(),
        )
    })
    .unwrap_or(Err(MoveError::Unavailable));
    match moved {
        Ok(chat) => {
            pessoal::audit("cartao-movido", Some(&chat), 1);
            pessoal::changed();
            Ok(board())
        }
        Err(e) => Err(e.to_string()),
    }
}

/// "Aprovar" no cartão: cria o rascunho da resposta na ponte pessoal e abre o Approval Gate no
/// navegador (J2.4). Não envia: o envio acontece lá, quando o dono aprova. Passa pelo registro de
/// ferramentas da M1 como ação de risco alto. Devolve o quadro já com os tokens novos.
#[tauri::command]
pub async fn kanban_approve(
    window: WebviewWindow,
    runtime: tauri::State<'_, MochiRuntime>,
    id: String,
    token: String,
    text: String,
) -> Result<Board, String> {
    crate::window_guard::only_hub(&window)?;
    if id.len() > 64 || token.len() > 128 || text.len() > aprovar::MAX_SEND_CHARS * 4 {
        return Err("pedido inválido".into());
    }
    aprovar::click(runtime.inner(), &id, &token, &text).await?;
    pessoal::changed();
    Ok(board())
}

// ── Testes ────────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;
    use crate::whatsapp::store::StoredMessage;

    const A: &str = "5500000000001@s.whatsapp.net";
    const B: &str = "5500000000002@s.whatsapp.net";
    const G: &str = "120363000000000002@g.us";
    const C: &str = "5500000000003@s.whatsapp.net";
    const NOW: i64 = 1_000;

    fn msg(id: &str, from_me: bool, text: &str, ts: i64) -> StoredMessage {
        StoredMessage {
            id: id.into(),
            sender: A.into(),
            sender_name: "Contato Sintetico".into(),
            text: text.into(),
            ts,
            from_me,
            media: String::new(),
        }
    }

    fn store() -> Store {
        use std::sync::atomic::{AtomicUsize, Ordering};
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let path = std::env::temp_dir().join(format!(
            "lumen-kanban-{}-{}.lumen",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::SeqCst)
        ));
        let _ = std::fs::remove_file(&path);
        let mut store = Store::open(&path, [5u8; 32]).unwrap();
        store.upsert(
            A,
            "Ana Sintetica",
            vec![
                msg("a1", true, "Mando hoje", 100),
                msg("a2", false, "Pode mandar o contrato até sexta?", 200),
            ],
        );
        store.upsert(
            B,
            "Bruno Sintetico",
            vec![
                msg("b1", false, "Combinado", 300),
                msg("b2", true, "Fechado", 400),
            ],
        );
        store.upsert(
            G,
            "Grupo Sintetico",
            vec![msg("g1", false, "Quem leva o projetor", 250)],
        );
        store.upsert(C, "", vec![msg("c1", false, "valeu", 500)]);
        store
    }

    fn column(store: &Store, chat: &str) -> Option<Column> {
        column_of(store, chat)
    }

    fn card<'a>(cards: &'a [Card], chat: &str) -> &'a Card {
        cards.iter().find(|c| c.id == card_id(chat)).unwrap()
    }

    #[test]
    fn conversations_that_need_an_answer_start_in_needs_you_and_the_others_have_no_card() {
        let store = store();
        let mut tokens = HashMap::new();
        let cards = build(&store, Status::Ok, &mut tokens, NOW);
        let ids: Vec<&str> = cards.iter().map(|c| c.id.as_str()).collect();
        assert_eq!(
            cards.len(),
            2,
            "A (última do outro) e o grupo; B (última do dono) e C (só 'valeu') não"
        );
        assert!(ids.contains(&card_id(A).as_str()) && ids.contains(&card_id(G).as_str()));
        assert!(cards
            .iter()
            .all(|c| c.column == Column::NeedsYou && c.kind == CardKind::Conversation));
        assert_eq!(card(&cards, A).title, "Ana Sintetica");
        assert!(card(&cards, G).group);
        assert_eq!(cards[0].id, card_id(G), "o mais recente primeiro");
        // O id não revela o número.
        assert!(cards
            .iter()
            .all(|c| !c.id.contains("5500") && c.id.len() == 16));
    }

    #[test]
    fn moving_a_card_changes_its_state_in_rust_and_keeps_it_in_the_encrypted_copy() {
        let mut store = store();
        let mut tokens = HashMap::new();
        let cards = build(&store, Status::Ok, &mut tokens, NOW);
        let a = card(&cards, A).clone();
        assert_eq!(column(&store, A), Some(Column::NeedsYou));
        let chat = move_card(
            &mut store,
            &mut tokens,
            &a.id,
            &a.move_token,
            Column::Waiting,
            1_000,
        )
        .unwrap();
        assert_eq!(chat, A);
        assert_eq!(column(&store, A), Some(Column::Waiting));
        assert_eq!(
            resposta::get(&store, KIND_COLUMN, A).unwrap().text,
            "esperando"
        );
        // A visão seguinte já mostra a coluna nova e um token novo.
        let again = build(&store, Status::Ok, &mut tokens, NOW);
        let a2 = card(&again, A);
        assert_eq!(a2.column, Column::Waiting);
        assert_ne!(a2.move_token, a.move_token, "o token foi consumido");
        // A conversa B (a última é do dono) não tem cartão, então não há como movê-la.
        assert!(again.iter().all(|c| c.id != card_id(B)));
        assert_eq!(
            move_card(&mut store, &mut tokens, &card_id(B), "x", Column::Done, 1),
            Err(MoveError::NotFound)
        );
    }

    #[test]
    fn the_one_time_token_is_not_accepted_twice_nor_for_another_card() {
        let mut store = store();
        let mut tokens = HashMap::new();
        let cards = build(&store, Status::Ok, &mut tokens, NOW);
        let a = card(&cards, A).clone();
        let g = card(&cards, G).clone();
        // O token de outro cartão não move este e não gasta o dele.
        assert_eq!(
            move_card(
                &mut store,
                &mut tokens,
                &a.id,
                &g.move_token,
                Column::Done,
                10_001
            ),
            Err(MoveError::TokenMismatch)
        );
        assert_eq!(
            move_card(&mut store, &mut tokens, &a.id, "", Column::Done, 10_001),
            Err(MoveError::TokenMismatch)
        );
        assert_eq!(column(&store, A), Some(Column::NeedsYou));
        // O primeiro uso vale; o clique duplo não faz nada.
        assert!(move_card(
            &mut store,
            &mut tokens,
            &a.id,
            &a.move_token,
            Column::Done,
            10_002
        )
        .is_ok());
        assert_eq!(
            move_card(
                &mut store,
                &mut tokens,
                &a.id,
                &a.move_token,
                Column::WontDo,
                10_003
            ),
            Err(MoveError::TokenMismatch)
        );
        assert_eq!(
            column(&store, A),
            Some(Column::Done),
            "o segundo pedido não mexeu em nada"
        );
        // Sem ter visto o quadro não há token nenhum.
        assert_eq!(
            move_card(
                &mut store,
                &mut HashMap::new(),
                &g.id,
                &g.move_token,
                Column::Done,
                10_004
            ),
            Err(MoveError::TokenMismatch)
        );
    }

    #[test]
    fn moving_to_the_same_column_is_refused_and_the_table_allows_everything_else() {
        let mut store = store();
        let mut tokens = HashMap::new();
        let cards = build(&store, Status::Ok, &mut tokens, NOW);
        let a = card(&cards, A).clone();
        assert_eq!(
            move_card(
                &mut store,
                &mut tokens,
                &a.id,
                &a.move_token,
                Column::NeedsYou,
                1
            ),
            Err(MoveError::SameColumn)
        );
        for from in Column::ALL {
            for to in Column::ALL {
                assert_eq!(Column::can_move(from, to), from != to, "{from:?} -> {to:?}");
            }
        }
        assert_eq!(Column::from_slug("nao"), Some(Column::WontDo));
        assert_eq!(Column::from_slug("qualquer"), None);
        for c in Column::ALL {
            assert_eq!(Column::from_slug(c.slug()), Some(c));
        }
    }

    #[test]
    fn a_new_message_that_wants_an_answer_brings_a_moved_card_back_but_a_thank_you_does_not() {
        let mut store = store();
        let mut tokens = HashMap::new();
        let cards = build(&store, Status::Ok, &mut tokens, NOW);
        let a = card(&cards, A).clone();
        move_card(
            &mut store,
            &mut tokens,
            &a.id,
            &a.move_token,
            Column::Done,
            1_000,
        )
        .unwrap();
        assert_eq!(column(&store, A), Some(Column::Done));
        // "obrigado!" depois de movido: continua em Feito.
        store.upsert(A, "", vec![msg("a3", false, "obrigado!", 2_000)]);
        assert_eq!(column(&store, A), Some(Column::Done));
        // Uma pergunta nova: volta.
        store.upsert(A, "", vec![msg("a4", false, "E o prazo?", 3_000)]);
        assert_eq!(column(&store, A), Some(Column::NeedsYou));
        // Mensagem anterior ao movimento não traz de volta.
        let mut tokens = HashMap::new();
        let cards = build(&store, Status::Ok, &mut tokens, NOW);
        let a = card(&cards, A).clone();
        move_card(
            &mut store,
            &mut tokens,
            &a.id,
            &a.move_token,
            Column::WontDo,
            9_000,
        )
        .unwrap();
        assert_eq!(column(&store, A), Some(Column::WontDo));
    }

    #[test]
    fn the_card_shows_the_summary_and_draft_only_while_they_belong_to_the_last_message() {
        let mut store = store();
        resposta::put(
            &mut store,
            KIND_SUMMARY,
            A,
            "Quer o contrato até sexta.".into(),
            10,
        );
        resposta::put(
            &mut store,
            resposta::KIND_DRAFT,
            A,
            "Mando até sexta.".into(),
            10,
        );
        resposta::put(&mut store, resposta::KIND_SEEN, A, "a2".into(), 10);
        let mut tokens = HashMap::new();
        let cards = build(&store, Status::Ok, &mut tokens, NOW);
        let a = card(&cards, A);
        assert_eq!(
            (a.status, a.summary.as_deref(), a.draft.as_deref()),
            (
                CardStatus::Ready,
                Some("Quer o contrato até sexta."),
                Some("Mando até sexta.")
            )
        );
        // Chegou mensagem nova: o resumo antigo fica (desatualizado) e o rascunho some.
        store.upsert(A, "", vec![msg("a5", false, "Ah, e o orçamento?", 600)]);
        let cards = build(&store, Status::Ok, &mut tokens, NOW);
        let a = card(&cards, A);
        assert_eq!((a.status, a.draft.as_deref()), (CardStatus::Stale, None));
        assert!(a.summary.is_some());
        // O grupo ainda não foi resumido: o estado do cérebro explica por quê.
        assert_eq!(card(&cards, G).status, CardStatus::Pending);
        assert_eq!(
            card(&build(&store, Status::NoQuota, &mut tokens, NOW), G).status,
            CardStatus::NoQuota
        );
        assert_eq!(
            card(&build(&store, Status::NoBrain, &mut tokens, NOW), G).status,
            CardStatus::NoBrain
        );
    }

    #[test]
    fn the_view_has_the_names_the_page_reads_and_a_prepared_type_for_tasks_and_promises() {
        let store = store();
        let cards = build(&store, Status::Ok, &mut HashMap::new(), NOW);
        let json = serde_json::to_value(Board {
            available: true,
            brain: "ok",
            mail_personal: false,
            cards,
        })
        .unwrap();
        let first = &json["cards"][0];
        for key in [
            "id",
            "kind",
            "column",
            "title",
            "group",
            "summary",
            "summaryParts",
            "sources",
            "draft",
            "draftExpiresAt",
            "receipt",
            "lastTs",
            "status",
            "moveToken",
            "mail",
        ] {
            assert!(first.get(key).is_some(), "falta {key}");
        }
        assert_eq!(first["kind"], "conversa");
        assert_eq!(first["column"], "precisa");
        assert_eq!(serde_json::to_value(CardKind::Email).unwrap(), "email");
        assert!(
            first["mail"].is_null(),
            "conversa não tem remetente nem assunto"
        );
        assert_eq!(
            serde_json::to_value(CardStatus::NoQuota).unwrap(),
            "noQuota"
        );
        assert_eq!(
            serde_json::from_value::<Column>(serde_json::json!("esperando")).unwrap(),
            Column::Waiting
        );
    }

    #[test]
    fn deleting_the_chat_deletes_its_card_and_its_column() {
        let mut store = store();
        let mut tokens = HashMap::new();
        let cards = build(&store, Status::Ok, &mut tokens, NOW);
        let a = card(&cards, A).clone();
        move_card(
            &mut store,
            &mut tokens,
            &a.id,
            &a.move_token,
            Column::ToDo,
            1_000,
        )
        .unwrap();
        store.delete_chat(A);
        let cards = build(&store, Status::Ok, &mut tokens, NOW);
        assert!(cards.iter().all(|c| c.id != a.id));
        assert!(resposta::get(&store, KIND_COLUMN, A).is_none());
        assert!(
            !tokens.contains_key(&a.id),
            "o token de um cartão que sumiu é esquecido"
        );
    }

    #[test]
    fn the_lumen_draft_goes_away_after_24_hours_or_a_new_message_and_the_sweep_erases_it() {
        let mut store = store();
        resposta::put(
            &mut store,
            KIND_SUMMARY,
            A,
            "Quer o contrato até sexta.".into(),
            10,
        );
        resposta::put(
            &mut store,
            resposta::KIND_DRAFT,
            A,
            "Mando até sexta.".into(),
            10,
        );
        resposta::put(&mut store, resposta::KIND_SEEN, A, "a2".into(), 10);
        let mut tokens = HashMap::new();
        let at = |now: i64, store: &Store, tokens: &mut HashMap<String, String>| {
            card(&build(store, Status::Ok, tokens, now), A).clone()
        };
        // No último instante das 24 h ainda vale; um milissegundo depois, não.
        let last = at(10 + resposta::DRAFT_TTL_MS, &store, &mut tokens);
        assert_eq!(
            (last.status, last.draft.as_deref(), last.draft_expires_at),
            (
                CardStatus::Ready,
                Some("Mando até sexta."),
                Some(10 + resposta::DRAFT_TTL_MS)
            )
        );
        let late = at(10 + resposta::DRAFT_TTL_MS + 1, &store, &mut tokens);
        assert_eq!(
            (late.status, late.draft, late.draft_expires_at),
            (CardStatus::Expired, None, None)
        );
        assert!(late.summary.is_some(), "o resumo fica; só o rascunho some");
        // A varredura apaga de vez; uma conversa com rascunho vivo não é tocada.
        assert_eq!(
            resposta::expire_drafts(&mut store, 10 + resposta::DRAFT_TTL_MS),
            0
        );
        assert_eq!(
            resposta::expire_drafts(&mut store, 10 + resposta::DRAFT_TTL_MS + 1),
            1
        );
        assert!(resposta::get(&store, resposta::KIND_DRAFT, A).is_none());
        // Mensagem nova: o rascunho velho também é apagado, mesmo dentro das 24 h.
        let mut store = self::store();
        resposta::put(&mut store, KIND_SUMMARY, A, "x".into(), 10);
        resposta::put(&mut store, resposta::KIND_DRAFT, A, "y".into(), 10);
        resposta::put(&mut store, resposta::KIND_SEEN, A, "a2".into(), 10);
        store.upsert(A, "", vec![msg("a9", false, "E o prazo?", 600)]);
        assert!(resposta::live_draft(&store, A, 20).is_none());
        assert_eq!(resposta::expire_drafts(&mut store, 20), 1);
    }

    #[test]
    fn the_summary_comes_with_its_citations_and_the_messages_they_point_to() {
        let mut store = store();
        let stored = format!(
            "Ela pede {}{}{} até {}?{}.",
            citacao::MARK_OPEN,
            1,
            citacao::MARK_CLOSE,
            citacao::MARK_OPEN,
            citacao::MARK_CLOSE
        );
        resposta::put(&mut store, KIND_SUMMARY, A, stored, 10);
        resposta::put(
            &mut store,
            KIND_CITES,
            A,
            "1\ta2\n2\tmensagem-que-saiu".into(),
            10,
        );
        let cards = build(&store, Status::Ok, &mut HashMap::new(), NOW);
        let a = card(&cards, A);
        assert_eq!(a.summary.as_deref(), Some("Ela pede [1] até [?]."));
        assert_eq!(
            a.summary_parts,
            vec![
                SummaryPart::Text {
                    text: "Ela pede ".into()
                },
                SummaryPart::Cite { number: 1 },
                SummaryPart::Text {
                    text: " até ".into()
                },
                SummaryPart::Unverified,
                SummaryPart::Text { text: ".".into() },
            ]
        );
        // Só a citação cuja mensagem ainda está na cópia leva a mensagem de origem.
        assert_eq!(a.sources.len(), 1);
        assert_eq!(
            (
                a.sources[0].number,
                a.sources[0].message_id.as_str(),
                a.sources[0].text.as_str(),
                a.sources[0].from_me
            ),
            (1, "a2", "Pode mandar o contrato até sexta?", false)
        );
        let json = serde_json::to_value(a).unwrap();
        assert_eq!(
            json["summaryParts"][1],
            serde_json::json!({"kind": "cite", "number": 1})
        );
        assert_eq!(
            json["summaryParts"][3],
            serde_json::json!({"kind": "unverified"})
        );
        assert_eq!(
            json["summaryParts"][0],
            serde_json::json!({"kind": "text", "text": "Ela pede "})
        );
        // Um resumo de antes das citações é um pedaço só.
        resposta::put(&mut store, KIND_SUMMARY, A, "Quer o contrato.".into(), 10);
        let cards = build(&store, Status::Ok, &mut HashMap::new(), NOW);
        assert_eq!(
            card(&cards, A).summary_parts,
            vec![SummaryPart::Text {
                text: "Quer o contrato.".into()
            }]
        );
    }

    #[test]
    fn the_receipt_shows_while_the_card_waits_and_goes_when_the_owner_moves_it_again() {
        let mut store = store();
        resposta::put(&mut store, KIND_COLUMN, A, "esperando".into(), 2_000);
        resposta::put(&mut store, KIND_RECEIPT, A, "d-123".into(), 2_000);
        let mut tokens = HashMap::new();
        let cards = build(&store, Status::Ok, &mut tokens, NOW);
        let a = card(&cards, A);
        assert_eq!(
            (a.column, a.receipt.clone()),
            (
                Column::Waiting,
                Some(Receipt {
                    ts: 2_000,
                    draft_id: "d-123".into()
                })
            )
        );
        let json = serde_json::to_value(a).unwrap();
        assert_eq!(
            json["receipt"],
            serde_json::json!({"ts": 2_000, "draftId": "d-123"})
        );
        // Movido de novo pelo dono (depois do recibo): sem recibo.
        let a = card(&cards, A).clone();
        move_card(
            &mut store,
            &mut tokens,
            &a.id,
            &a.move_token,
            Column::ToDo,
            3_000,
        )
        .unwrap();
        let again = build(&store, Status::Ok, &mut tokens, NOW);
        let token = card(&again, A).move_token.clone();
        move_card(
            &mut store,
            &mut tokens,
            &a.id,
            &token,
            Column::Waiting,
            4_000,
        )
        .unwrap();
        let cards = build(&store, Status::Ok, &mut tokens, NOW);
        assert_eq!(
            (card(&cards, A).column, card(&cards, A).receipt.clone()),
            (Column::Waiting, None)
        );
        // Os outros cartões não têm recibo.
        assert!(card(&cards, G).receipt.is_none());
    }

    #[test]
    fn this_file_only_logs_through_the_audit() {
        let code = include_str!("kanban.rs")
            .split("#[cfg(test)]")
            .next()
            .unwrap();
        for forbidden in ["log::", "println!", "eprintln!", "dbg!", "tracing::"] {
            assert!(!code.contains(forbidden), "{forbidden}");
        }
        assert_eq!(code.matches("pessoal::audit(").count(), 1);
    }
}
