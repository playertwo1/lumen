// Os comandos do e-mail no quadro (J3): a conta pessoal, "Responder" no cartão e a limpeza em grupos.
// Cola o estado do `mail/` (`rt()`) com a parte pura de `cartoes.rs` e `limpeza.rs`. Todo comando
// só atende a janela do Hub. Nada daqui envia e-mail; nada é logado além de contagens.

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex, PoisonError};

use serde::Serialize;
use tauri::{AppHandle, Manager, WebviewWindow};

use super::cartoes;
use super::limpeza::{self, Mailbox};
use super::mailcraft;
use super::{active_backend, emit_card, new_id, now_ms, rt};
use crate::whatsapp::kanban::{self, Card, Column, MoveError};

/// Os cartões de e-mail do quadro e se a conta pessoal foi escolhida.
pub fn kanban_cards(tokens: &mut HashMap<String, String>) -> (Vec<Card>, bool) {
    let r = rt();
    (
        cartoes::build(&r.classified, &r.store.kanban, tokens),
        r.store.kanban.personal.is_some(),
    )
}

/// Os assuntos da última triagem da conta pessoal, para a agenda propor eventos (J4.2): (id do cartão,
/// remetente, assunto, hora). Só leitura, só a conta pessoal escolhida (J3.5), sem promoção nem spam,
/// e só o assunto: o corpo da mensagem nunca é lido.
pub fn personal_subjects() -> Vec<(String, String, String, i64)> {
    let r = rt();
    r.classified
        .iter()
        .filter(|i| {
            cartoes::is_personal(&r.store.kanban, &i.message)
                && !matches!(i.category.as_str(), "promocao" | "spam")
        })
        .map(|i| {
            let m = &i.message;
            let sender = if m.sender_name.trim().is_empty() {
                m.address.clone()
            } else {
                m.sender_name.clone()
            };
            (cartoes::card_id(m), sender, m.subject.clone(), m.date)
        })
        .collect()
}

/// J9.2: os e-mails não lidos da última leitura da caixa que vieram de um remetente (trecho do
/// endereço, em minúsculas), como ids em hash. Só leitura; a conta pessoal quando ela foi escolhida.
/// `None` quando a caixa ainda não foi lida (o vigia conta isso como falha de leitura).
pub fn unread_from(needle: &str) -> Option<Vec<String>> {
    let r = rt();
    if r.last.is_empty() {
        return None;
    }
    let personal = r.store.kanban.personal.is_some();
    Some(
        r.last
            .iter()
            .filter(|m| {
                m.unread
                    && (!personal || cartoes::is_personal(&r.store.kanban, m))
                    && m.address.to_lowercase().contains(needle)
            })
            .map(cartoes::card_id)
            .collect(),
    )
}

/// Metadados somente leitura da última leitura de e-mail para o teste de 7 dias do vigia (O5).
/// Devolve apenas ids em hash e timestamps (nunca assunto ou corpo).
pub struct MailCacheSnapshot {
    pub matches: Vec<(String, i64)>,
    pub oldest_ms: i64,
}

/// Mesmo filtro de `unread_from`, devolvendo também a data de cada e-mail e o timestamp mais
/// antigo presente no cache atual do MailCraft. `None` quando a caixa ainda não foi lida.
pub fn unread_from_with_dates(needle: &str) -> Option<MailCacheSnapshot> {
    let r = rt();
    if r.last.is_empty() {
        return None;
    }
    let personal = r.store.kanban.personal.is_some();
    let oldest_ms = r
        .last
        .iter()
        .filter(|m| !personal || cartoes::is_personal(&r.store.kanban, m))
        .map(|m| m.date)
        .filter(|&d| d > 0)
        .min()
        .unwrap_or(0);
    let matches = r
        .last
        .iter()
        .filter(|m| {
            m.unread
                && (!personal || cartoes::is_personal(&r.store.kanban, m))
                && m.address.to_lowercase().contains(needle)
        })
        .map(|m| (cartoes::card_id(m), m.date))
        .collect();
    Some(MailCacheSnapshot { matches, oldest_ms })
}

/// J9.1: quantos e-mails não lidos há na última leitura (da conta pessoal, se escolhida).
pub fn unread_count() -> Option<usize> {
    let r = rt();
    if r.last.is_empty() {
        return None;
    }
    let personal = r.store.kanban.personal.is_some();
    Some(
        r.last
            .iter()
            .filter(|m| m.unread && (!personal || cartoes::is_personal(&r.store.kanban, m)))
            .count(),
    )
}

/// Move um cartão de e-mail (as regras da J2 estão em `cartoes::move_card`).
pub fn kanban_move(
    tokens: &mut HashMap<String, String>,
    id: &str,
    token: &str,
    to: Column,
) -> Result<(), MoveError> {
    let mut guard = rt();
    let r = &mut *guard;
    cartoes::move_card(&r.classified, &mut r.store, tokens, id, token, to, now_ms())
}

/// O MailCraft como a caixa da limpeza.
struct MailCraftBox(mailcraft::BackendConfig);

impl Mailbox for MailCraftBox {
    async fn archive(
        &self,
        entry_id: &str,
        account: &str,
        before_move: impl FnOnce() -> Result<(), String> + Send,
    ) -> Result<(), String> {
        mailcraft::archive(&self.0, entry_id, account, before_move).await
    }
    async fn restore(&self, entry_id: &str, account: &str) -> Result<(), String> {
        mailcraft::restore_archived(&self.0, entry_id, account).await
    }
}

// ── A conta pessoal (J3.5) ────────────────────────────────────────────────────

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MailAccounts {
    /// As contas que o Lumen conhece (e-mail da conta no MailCraft, nome da loja no Outlook).
    pub accounts: Vec<String>,
    pub personal: Option<String>,
    /// O provedor ativo é o MailCraft (a triagem e a limpeza só existem nele).
    pub mailcraft: bool,
    /// Há uma triagem em memória (sem ela não há cartões nem grupos).
    pub triaged: bool,
}

fn push_unique(list: &mut Vec<String>, account: &str) {
    let a = account.trim();
    if !a.is_empty() && !list.iter().any(|x| x.eq_ignore_ascii_case(a)) {
        list.push(a.to_string());
    }
}

#[tauri::command]
pub async fn kanban_mail_accounts(window: WebviewWindow) -> Result<MailAccounts, String> {
    crate::window_guard::only_hub(&window)?;
    let backend = active_backend();
    let mut accounts: Vec<String> = Vec::new();
    {
        let r = rt();
        for (_, email) in &r.accounts {
            push_unique(&mut accounts, email);
        }
        for i in &r.classified {
            push_unique(&mut accounts, &i.message.account);
        }
        for m in &r.last {
            push_unique(&mut accounts, &m.account);
        }
    }
    if accounts.is_empty() && backend.is_mailcraft() {
        // Só leitura, sem modelo: a lista de contas do MailCraft.
        if let Ok(listing) = mailcraft::list_inbox_with_meta(&backend, 1).await {
            for (_, email) in &listing.accounts {
                push_unique(&mut accounts, email);
            }
            for m in &listing.messages {
                push_unique(&mut accounts, &m.account);
            }
        }
    }
    let r = rt();
    if let Some(p) = &r.store.kanban.personal {
        push_unique(&mut accounts, p);
    }
    Ok(MailAccounts {
        accounts,
        personal: r.store.kanban.personal.clone(),
        mailcraft: backend.is_mailcraft(),
        triaged: !r.classified.is_empty(),
    })
}

#[tauri::command]
pub fn kanban_mail_set_personal(
    window: WebviewWindow,
    account: Option<String>,
) -> Result<(), String> {
    crate::window_guard::only_hub(&window)?;
    if account.as_ref().is_some_and(|a| a.len() > 200) {
        return Err("pedido inválido".into());
    }
    rt().store.set_personal(account);
    super::emit_board_changed(window.app_handle());
    Ok(())
}

// ── Responder (J3.2) ──────────────────────────────────────────────────────────

/// "Responder" no cartão: abre o rascunho de resposta do MailCraft (ou a resposta do Outlook). O
/// Lumen não envia: o dono envia, se quiser, pelo próprio cliente.
#[tauri::command]
pub async fn kanban_mail_reply(window: WebviewWindow, id: String) -> Result<(), String> {
    crate::window_guard::only_hub(&window)?;
    if id.len() > 64 {
        return Err("pedido inválido".into());
    }
    let message = {
        let r = rt();
        cartoes::find(&r.classified, &r.store.kanban, &id).cloned()
    };
    let Some(message) = message else {
        return Err("Cartão não encontrado. Ele pode ter saído do quadro.".into());
    };
    super::mail_open(message, true).await
}

// ── Limpeza em grupos (J3.3, J3.4) ────────────────────────────────────────────

/// Os tokens de uso único dos botões "Arquivar", um por grupo.
// Prevent another request from undoing a recorded attempt before its remote move completes.
pub(super) static CLEANUP_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
const BUSY: &str = "Aguarde a operação de limpeza em andamento.";
static GROUP_TOKENS: LazyLock<Mutex<HashMap<String, String>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ItemView {
    pub id: String,
    pub sender: String,
    pub subject: String,
    pub date: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupView {
    /// "promocoes" ou "avisos".
    pub id: &'static str,
    pub token: String,
    pub items: Vec<ItemView>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UndoView {
    pub batch: String,
    pub count: usize,
    pub ts: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CleanupView {
    /// "ok", "semMailCraft", "semConta" ou "semTriagem": por que não há grupos.
    pub state: &'static str,
    pub groups: Vec<GroupView>,
    pub undo: Option<UndoView>,
}

/// Os grupos propostos agora. Só leitura: nada é movido.
#[tauri::command]
pub fn kanban_mail_cleanup(window: WebviewWindow) -> Result<CleanupView, String> {
    crate::window_guard::only_hub(&window)?;
    let backend_ok = active_backend().is_mailcraft();
    // A mesma ordem dos outros comandos: primeiro os tokens do grupo, depois o estado do mail.
    let mut tokens = GROUP_TOKENS.lock().unwrap_or_else(PoisonError::into_inner);
    let r = rt();
    let state = if !backend_ok {
        "semMailCraft"
    } else if r.store.kanban.personal.is_none() {
        "semConta"
    } else if r.classified.is_empty() {
        "semTriagem"
    } else {
        "ok"
    };
    let groups: Vec<GroupView> = if state == "ok" {
        limpeza::propose(&r.classified, &r.store.kanban)
            .into_iter()
            .map(|g| {
                let token = tokens
                    .entry(g.id.to_string())
                    .or_insert_with(|| crate::action_cards::random_hex(16).unwrap_or_default())
                    .clone();
                let items = g
                    .messages
                    .iter()
                    .map(|m| ItemView {
                        id: cartoes::card_id(m),
                        sender: if m.sender_name.trim().is_empty() {
                            m.address.clone()
                        } else {
                            m.sender_name.clone()
                        },
                        subject: m.subject.clone(),
                        date: m.date,
                    })
                    .collect();
                GroupView {
                    id: g.id,
                    token,
                    items,
                }
            })
            .collect()
    } else {
        Vec::new()
    };
    let alive: Vec<&str> = groups.iter().map(|g| g.id).collect();
    tokens.retain(|id, _| alive.contains(&id.as_str()));
    let undo =
        limpeza::pending_batch(&r.store).map(|(batch, count, ts)| UndoView { batch, count, ts });
    Ok(CleanupView {
        state,
        groups,
        undo,
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveResult {
    pub archived: usize,
    /// O que parou o lote antes do fim, quando parou.
    pub error: Option<String>,
    pub batch: Option<String>,
}

/// Forgets what the inbox lists held about messages that left (archived).
fn forget(r: &mut super::Runtime, messages: &[super::Message]) {
    let gone: Vec<String> = messages.iter().map(super::Message::id).collect();
    r.last.retain(|m| !gone.contains(&m.id()));
    let before = r.classified.len();
    r.classified.retain(|c| !gone.contains(&c.message.id()));
    if r.classified.len() != before {
        let snapshot = r.classified.clone();
        r.store.save_classified(&snapshot);
    }
    r.inbox_cache = None;
}

/// O clique em "Arquivar N": arquiva, uma por vez, os itens marcados do grupo atual. `keep` são os
/// que o dono tirou da lista: ficam na Entrada e não voltam a ser propostos. Não apaga nada.
#[tauri::command]
pub async fn kanban_mail_archive(
    app: AppHandle,
    window: WebviewWindow,
    group: String,
    token: String,
    ids: Vec<String>,
    keep: Vec<String>,
) -> Result<ArchiveResult, String> {
    crate::window_guard::only_hub(&window)?;
    if group.len() > 32 || token.len() > 128 || ids.len() > 500 || keep.len() > 500 {
        return Err("pedido inválido".into());
    }
    let backend = active_backend();
    if !backend.is_mailcraft() {
        return Err(
            "A limpeza em grupos usa o MailCraft: escolha o MailCraft como provedor ativo.".into(),
        );
    }
    let _operation = CLEANUP_LOCK.try_lock().map_err(|_| BUSY.to_string())?;
    let proposal = {
        let mut tokens = GROUP_TOKENS.lock().unwrap_or_else(PoisonError::into_inner);
        let mut r = rt();
        if r.store.kanban.personal.is_none() {
            return Err("Escolha a conta pessoal antes de limpar a caixa.".into());
        }
        let found = limpeza::propose(&r.classified, &r.store.kanban)
            .into_iter()
            .find(|g| g.id == group);
        let Some(found) = found else {
            return Err("Esse grupo não está mais proposto. Refaça a triagem.".into());
        };
        kanban::take_token(&mut tokens, &group, &token).map_err(|e| e.to_string())?;
        let in_group: Vec<String> = found.messages.iter().map(cartoes::card_id).collect();
        let keep: Vec<String> = keep.into_iter().filter(|k| in_group.contains(k)).collect();
        r.store.keep_in_inbox(&keep);
        (found, keep)
    };
    let (found, keep) = proposal;
    let chosen: Vec<String> = ids.into_iter().filter(|i| !keep.contains(i)).collect();
    let batch = new_id();
    let now = now_ms();
    let out = limpeza::archive_chosen(&MailCraftBox(backend), &found, &chosen, |index, message| {
        limpeza::record_attempt(&mut rt().store, &batch, now, index, message)
    })
    .await;
    let archived = out.done.len();
    if archived > 0 {
        let mut r = rt();
        forget(&mut r, &out.done);
        drop(r);
        emit_card(&app, true);
        super::emit_board_changed(&app);
    }
    crate::log::line(format!("[mail] limpeza: {archived} arquivadas"));
    Ok(ArchiveResult {
        archived,
        error: out.failed,
        batch: out.recoverable.then_some(batch),
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UndoResult {
    pub restored: usize,
    pub failed: usize,
    pub error: Option<String>,
}

/// "Desfazer" do lote: devolve todas as mensagens do lote à Entrada da conta delas.
#[tauri::command]
pub async fn kanban_mail_undo(
    app: AppHandle,
    window: WebviewWindow,
    batch: String,
) -> Result<UndoResult, String> {
    crate::window_guard::only_hub(&window)?;
    if batch.len() > 64 {
        return Err("pedido inválido".into());
    }
    let backend = active_backend();
    if !backend.is_mailcraft() {
        return Err(
            "O Desfazer da limpeza usa o MailCraft: escolha o MailCraft como provedor ativo."
                .into(),
        );
    }
    let _operation = CLEANUP_LOCK.try_lock().map_err(|_| BUSY.to_string())?;
    let entries = limpeza::batch_entries(&rt().store, &batch);
    if entries.is_empty() {
        return Err("Esse lote não tem mais nada a desfazer.".into());
    }
    let out = limpeza::undo_batch(&MailCraftBox(backend), &entries).await;
    let saved = {
        let mut r = rt();
        r.inbox_cache = None;
        r.store.finish_undo(&out.restored)
    };
    emit_card(&app, true);
    saved?;
    crate::log::line(format!(
        "[mail] limpeza: {} devolvidas, {} falhas",
        out.restored.len(),
        out.failed
    ));
    Ok(UndoResult {
        restored: out.restored.len(),
        failed: out.failed,
        error: out.first_error,
    })
}
