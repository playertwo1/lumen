// Limpeza proposta em grupos (J3.3, J3.4, D29): "37 promoções e newsletters: arquivar?". A parte
// pura e o núcleo assíncrono sobre um `Mailbox` (o MailCraft de verdade, ou um falso nos testes).
//
// - Os grupos saem **da triagem que já existe, por regra, sem modelo**: só a conta pessoal, só
//   `promocao` e `notificacao`, nunca com bandeira, nunca o que a triagem recomenda manter, nunca o
//   que o dono tirou de um grupo antes. Propor não move nada.
// - Arquivar é sempre o clique do dono, uma mensagem por vez, só dos ids marcados que pertencem ao
//   grupo atual. Cada tentativa é gravada antes do movimento; o Desfazer recupera também um lote interrompido.
// - Apagar não existe aqui: continua o Excluir com confirmação em dois cliques da página Mail.
//
// Privacidade: o diário do lote não leva remetente nem assunto. Nada daqui é logado.

use super::cartoes::{card_id, is_personal};
use super::classify::Item;
use super::outlook::Message;
use super::store::{JournalEntry, KanbanMail, Store};
use super::triage::{Action, Reason};

/// Um grupo proposto: (categoria da triagem, id do grupo).
const GROUPS: &[(&str, &str)] = &[("promocao", "promocoes"), ("notificacao", "avisos")];

/// Grupo com menos mensagens que isto não é proposto.
pub const MIN_GROUP: usize = 2;

/// Tamanho do lote de arquivamento/desfazer em paralelo limitado.
pub const CLEANUP_CHUNK_SIZE: usize = 10;

/// O nome da pasta do Outlook clássico no diário (o MailCraft usa a pasta Arquivo da conta).
const JOURNAL_FOLDER: &str = "Arquivo";
const JOURNAL_SUBJECT: &str = "Arquivado em lote";

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Group {
    pub id: &'static str,
    pub messages: Vec<Message>,
}

/// Os grupos propostos agora, a partir da última triagem.
pub fn propose(items: &[Item], km: &KanbanMail) -> Vec<Group> {
    let mut out = Vec::new();
    for (category, id) in GROUPS {
        let mut messages: Vec<Message> = items
            .iter()
            .filter(|i| i.category == *category && i.recommend != "manter" && !i.message.flagged)
            .filter(|i| is_personal(km, &i.message))
            .filter(|i| !km.kept.contains(&card_id(&i.message)))
            .map(|i| i.message.clone())
            .collect();
        if messages.len() < MIN_GROUP {
            continue;
        }
        messages.sort_by_key(|a| std::cmp::Reverse(a.date));
        out.push(Group { id, messages });
    }
    out
}

/// A caixa de e-mail que a limpeza usa. O de verdade fala com o MailCraft; os testes usam um falso.
#[allow(async_fn_in_trait)]
pub trait Mailbox {
    /// Move a mensagem para a pasta Arquivo da conta dela.
    async fn archive(
        &self,
        entry_id: &str,
        account: &str,
        before_move: impl FnOnce() -> Result<(), String> + Send,
    ) -> Result<(), String>;
    /// Devolve a mensagem à Entrada da conta dela.
    async fn restore(&self, entry_id: &str, account: &str) -> Result<(), String>;

    /// Arquiva um lote de mensagens `(entry_id, account)` na ordem recebida.
    /// Implementações com suporte a concorrência limitada ou pipeline sobrescrevem este método.
    async fn archive_batch(&self, items: &[(&str, &str)]) -> Vec<Result<(), String>> {
        let mut results = Vec::with_capacity(items.len());
        for &(entry_id, account) in items {
            results.push(self.archive(entry_id, account, || Ok(())).await);
        }
        results
    }

    /// Devolve um lote de mensagens `(entry_id, account)` à Entrada na ordem recebida.
    async fn restore_batch(&self, items: &[(&str, &str)]) -> Vec<Result<(), String>> {
        let mut results = Vec::with_capacity(items.len());
        for &(entry_id, account) in items {
            results.push(self.restore(entry_id, account).await);
        }
        results
    }
}

#[derive(Debug, Default, PartialEq, Eq)]
pub struct Archived {
    /// As que foram arquivadas, na ordem do grupo.
    pub done: Vec<Message>,
    /// Há ao menos uma tentativa gravada (pode ter sido interrompida sem resposta).
    pub recoverable: bool,
    /// A razão da parada, quando o lote parou antes do fim.
    pub failed: Option<String>,
}

/// Arquiva, uma por vez, as mensagens do grupo cujos ids o dono deixou marcados. Ids que não estão
/// no grupo são ignorados. Para no primeiro erro (o que já foi arquivado fica em `done`).
#[cfg(test)]
pub async fn archive_chosen<M: Mailbox>(
    mailbox: &M,
    group: &Group,
    chosen: &[String],
    mut record: impl FnMut(usize, &Message) -> Result<(), String> + Send,
) -> Archived {
    let chosen_set: std::collections::HashSet<&str> = chosen.iter().map(String::as_str).collect();
    let mut out = Archived::default();
    for (index, m) in group.messages.iter().enumerate() {
        if !chosen_set.contains(card_id(m).as_str()) {
            continue;
        }
        let result = mailbox
            .archive(&m.entry_id, &m.account, || {
                record(index, m)?;
                out.recoverable = true;
                Ok(())
            })
            .await;
        match result {
            Ok(()) => out.done.push(m.clone()),
            Err(e) => {
                out.failed = Some(e);
                break;
            }
        }
    }
    out
}

/// Arquiva em blocos de até `CLEANUP_CHUNK_SIZE` mensagens com uma única persistência de diário
/// por bloco antes dos movimentos remotos. Para no primeiro bloco que tiver erro (sem iniciar os
/// blocos seguintes), preservando todas as tentativas gravadas para o Desfazer.
pub async fn archive_chosen_batched<M: Mailbox>(
    mailbox: &M,
    group: &Group,
    chosen: &[String],
    mut record_chunk: impl FnMut(usize, &[&Message]) -> Result<(), String> + Send,
) -> Archived {
    let chosen_set: std::collections::HashSet<&str> = chosen.iter().map(String::as_str).collect();
    let selected: Vec<&Message> = group
        .messages
        .iter()
        .filter(|m| chosen_set.contains(card_id(m).as_str()))
        .collect();
    let mut out = Archived::default();
    let mut seq = 0usize;
    for chunk in selected.chunks(CLEANUP_CHUNK_SIZE) {
        if let Err(e) = record_chunk(seq, chunk) {
            out.failed = Some(e);
            break;
        }
        out.recoverable = true;
        seq += chunk.len();
        let targets: Vec<(&str, &str)> = chunk
            .iter()
            .map(|m| (m.entry_id.as_str(), m.account.as_str()))
            .collect();
        let results = mailbox.archive_batch(&targets).await;
        let mut chunk_failed = false;
        for (m, res) in chunk.iter().zip(results) {
            match res {
                Ok(()) => out.done.push((*m).clone()),
                Err(e) => {
                    chunk_failed = true;
                    out.failed.get_or_insert(e);
                }
            }
        }
        if chunk_failed {
            break;
        }
    }
    out
}

fn build_attempt_entry(batch: &str, now: i64, n: usize, m: &Message) -> JournalEntry {
    JournalEntry {
        id: format!("{batch}-{n}"),
        date: now,
        account: m.account.clone(),
        store_id: m.store_id.clone(),
        entry_id: m.entry_id.clone(),
        sender: String::new(),
        subject: JOURNAL_SUBJECT.to_string(),
        action: Action::Move(JOURNAL_FOLDER.to_string()),
        reason: Reason::Manual,
        undone: false,
        batch: Some(batch.to_string()),
    }
}

/// Registro local mínimo de uma tentativa, persistido antes de mover.
pub fn record_attempt(
    store: &mut Store,
    batch: &str,
    now: i64,
    n: usize,
    m: &Message,
) -> Result<(), String> {
    store.begin_batch_item(build_attempt_entry(batch, now, n, m))
}

/// Registra em bloco as tentativas de um lote no diário antes de iniciar os movimentos remotos.
pub fn record_attempts(
    store: &mut Store,
    batch: &str,
    now: i64,
    start_seq: usize,
    messages: &[&Message],
) -> Result<(), String> {
    let entries: Vec<JournalEntry> = messages
        .iter()
        .enumerate()
        .map(|(offset, m)| build_attempt_entry(batch, now, start_seq + offset, m))
        .collect();
    store.begin_batch_items(entries)
}

/// O lote mais recente que ainda tem mensagens a devolver: (id, quantas, quando).
pub fn pending_batch(store: &Store) -> Option<(String, usize, i64)> {
    let first = store
        .journal
        .iter()
        .find(|e| e.batch.is_some() && !e.undone)?;
    let batch = first.batch.clone()?;
    let count = store
        .journal
        .iter()
        .filter(|e| e.batch.as_deref() == Some(batch.as_str()) && !e.undone)
        .count();
    Some((batch, count, first.date))
}

/// As entradas do lote que ainda não foram devolvidas.
pub fn batch_entries(store: &Store, batch: &str) -> Vec<JournalEntry> {
    store
        .journal
        .iter()
        .filter(|e| e.batch.as_deref() == Some(batch) && !e.undone)
        .cloned()
        .collect()
}

#[derive(Debug, Default, PartialEq, Eq)]
pub struct Undone {
    /// Os ids do diário das que voltaram para a Entrada.
    pub restored: Vec<String>,
    /// Quantas não voltaram (continuam arquivadas e dá para tentar de novo).
    pub failed: usize,
    pub first_error: Option<String>,
}

/// Devolve todas as entradas à Entrada em blocos de até `CLEANUP_CHUNK_SIZE`. Uma falha não impede as outras.
pub async fn undo_batch<M: Mailbox>(mailbox: &M, entries: &[JournalEntry]) -> Undone {
    let mut out = Undone::default();
    for chunk in entries.chunks(CLEANUP_CHUNK_SIZE) {
        let targets: Vec<(&str, &str)> = chunk
            .iter()
            .map(|e| (e.entry_id.as_str(), e.account.as_str()))
            .collect();
        let results = mailbox.restore_batch(&targets).await;
        for (e, res) in chunk.iter().zip(results) {
            match res {
                Ok(()) => out.restored.push(e.id.clone()),
                Err(err) => {
                    out.failed += 1;
                    out.first_error.get_or_insert(err);
                }
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::super::cartoes::testing::item;
    use super::*;
    use std::cell::RefCell;
    use std::collections::BTreeSet;

    const P: &str = "pessoal@exemplo.test";
    const W: &str = "trabalho@exemplo.test";

    /// Uma caixa falsa: a Entrada e o Arquivo, por EntryID. Pode falhar numa mensagem.
    struct Fake {
        inbox: RefCell<BTreeSet<String>>,
        archive: RefCell<BTreeSet<String>>,
        fail_on: Option<String>,
        lose_ack_on: Option<String>,
        calls: RefCell<Vec<String>>,
    }

    impl Fake {
        fn with(ids: impl IntoIterator<Item = String>) -> Fake {
            Fake {
                inbox: RefCell::new(ids.into_iter().collect()),
                archive: RefCell::default(),
                fail_on: None,
                lose_ack_on: None,
                calls: RefCell::default(),
            }
        }
    }

    impl Mailbox for Fake {
        async fn archive(
            &self,
            entry_id: &str,
            _account: &str,
            before_move: impl FnOnce() -> Result<(), String> + Send,
        ) -> Result<(), String> {
            before_move()?;
            self.calls.borrow_mut().push(format!("archive {entry_id}"));
            if self.fail_on.as_deref() == Some(entry_id) {
                return Err("MailCraft não respondeu".into());
            }
            if self.inbox.borrow_mut().remove(entry_id) {
                self.archive.borrow_mut().insert(entry_id.to_string());
                if self.lose_ack_on.as_deref() == Some(entry_id) {
                    return Err("Resposta perdida após mover".into());
                }
                Ok(())
            } else {
                Err("não está na Entrada".into())
            }
        }
        async fn restore(&self, entry_id: &str, _account: &str) -> Result<(), String> {
            self.calls.borrow_mut().push(format!("restore {entry_id}"));
            if self.inbox.borrow().contains(entry_id) {
                Ok(())
            } else if self.archive.borrow_mut().remove(entry_id) {
                self.inbox.borrow_mut().insert(entry_id.to_string());
                Ok(())
            } else {
                Err("não está no Arquivo".into())
            }
        }
    }

    /// Uma caixa sintética de 60 mensagens em duas contas, já triadas.
    fn mailbox_of_sixty() -> Vec<Item> {
        let mut items = Vec::new();
        for n in 1..=60 {
            let (account, category, recommend, reason) = match n % 10 {
                0..=3 => (P, "promocao", "apagar", "oferta"),
                4 | 5 => (P, "notificacao", "ler", "aviso automático"),
                6 => (P, "importante", "manter", "pede resposta"),
                7 => (P, "conta", "manter", "boleto"),
                8 => (W, "promocao", "apagar", "oferta do trabalho"),
                _ => (P, "compra", "manter", "pedido"),
            };
            items.push(item(n, account, category, recommend, reason));
        }
        // Uma promoção marcada com bandeira e uma que a triagem manda manter.
        items[0].message.flagged = true;
        items[1].recommend = "manter".into();
        items
    }

    fn km() -> KanbanMail {
        KanbanMail {
            personal: Some(P.into()),
            ..Default::default()
        }
    }

    fn run<F: std::future::Future>(f: F) -> F::Output {
        tokio::runtime::Builder::new_current_thread()
            .build()
            .unwrap()
            .block_on(f)
    }

    fn ids(group: &Group) -> Vec<String> {
        group.messages.iter().map(card_id).collect()
    }

    #[test]
    fn the_groups_of_the_sixty_message_mailbox_are_coherent() {
        let items = mailbox_of_sixty();
        let groups = propose(&items, &km());
        assert_eq!(
            groups.iter().map(|g| g.id).collect::<Vec<_>>(),
            ["promocoes", "avisos"]
        );
        let promo = &groups[0];
        let avisos = &groups[1];
        // A triagem chamou 30 de promoção: 6 são da conta do trabalho, uma tem bandeira e uma a
        // triagem manda manter; sobram as 22 da conta pessoal sem esses dois.
        let expected_promo = items
            .iter()
            .filter(|i| {
                i.category == "promocao"
                    && i.message.account == P
                    && !i.message.flagged
                    && i.recommend != "manter"
            })
            .count();
        assert_eq!(promo.messages.len(), expected_promo);
        assert_eq!(expected_promo, 22);
        assert!(promo.messages.iter().all(|m| m.account == P && !m.flagged));
        let promo_entries: Vec<&str> = promo.messages.iter().map(|m| m.entry_id.as_str()).collect();
        assert!(
            !promo_entries.contains(&"1") && !promo_entries.contains(&"2"),
            "a com bandeira (1) e a que a triagem manda manter (2) ficam de fora"
        );
        assert!(avisos.messages.iter().all(|m| items
            .iter()
            .any(|i| i.message.entry_id == m.entry_id && i.category == "notificacao")));
        assert_eq!(avisos.messages.len(), 12);
        // Conta, importante, compra e a conta do trabalho nunca entram em grupo.
        let grouped: BTreeSet<&str> = groups
            .iter()
            .flat_map(|g| g.messages.iter().map(|m| m.entry_id.as_str()))
            .collect();
        for i in &items {
            if matches!(i.category.as_str(), "conta" | "importante" | "compra")
                || i.message.account == W
            {
                assert!(
                    !grouped.contains(i.message.entry_id.as_str()),
                    "{} não entra",
                    i.message.entry_id
                );
            }
        }
        // O mais recente primeiro.
        assert!(promo.messages.windows(2).all(|w| w[0].date >= w[1].date));
    }

    #[test]
    fn no_personal_account_no_group_and_a_small_group_is_not_proposed() {
        let items = mailbox_of_sixty();
        assert!(propose(&items, &KanbanMail::default()).is_empty());
        let one = vec![
            item(1, P, "promocao", "apagar", ""),
            item(2, P, "notificacao", "ler", ""),
        ];
        assert!(
            propose(&one, &km()).is_empty(),
            "um só em cada grupo: nada a propor"
        );
        let two = vec![
            item(1, P, "promocao", "apagar", ""),
            item(2, P, "promocao", "apagar", ""),
        ];
        assert_eq!(propose(&two, &km()).len(), 1);
    }

    #[test]
    fn nothing_leaves_the_inbox_without_the_click_and_archiving_moves_only_the_checked_ones() {
        let items = mailbox_of_sixty();
        let groups = propose(&items, &km());
        let promo = groups[0].clone();
        let fake = Fake::with(items.iter().map(|i| i.message.entry_id.clone()));
        // Propor e olhar a lista não chama a caixa nenhuma vez.
        let _ = propose(&items, &km());
        assert!(
            fake.calls.borrow().is_empty()
                && fake.archive.borrow().is_empty()
                && fake.inbox.borrow().len() == 60
        );
        // O dono tira um item do grupo e clica: só os outros saem.
        let mut chosen = ids(&promo);
        let kept_out = chosen.remove(3);
        let kept_entry = promo.messages[3].entry_id.clone();
        let out = run(archive_chosen(&fake, &promo, &chosen, |_, _| Ok(())));
        assert_eq!(
            (out.done.len(), out.failed),
            (promo.messages.len() - 1, None)
        );
        assert!(
            fake.inbox.borrow().contains(&kept_entry),
            "o item tirado do grupo continua na Entrada"
        );
        assert!(!fake
            .calls
            .borrow()
            .iter()
            .any(|c| c == &format!("archive {kept_entry}")));
        assert_eq!(fake.archive.borrow().len(), promo.messages.len() - 1);
        assert_eq!(
            fake.inbox.borrow().len(),
            60 - (promo.messages.len() - 1),
            "o resto da caixa não foi tocado"
        );
        // Esse item não volta nas próximas propostas.
        let mut store = Store::default();
        store.set_personal(Some(P.into()));
        store.keep_in_inbox(std::slice::from_ref(&kept_out));
        let next = propose(&items, &store.kanban);
        assert!(next[0].messages.iter().all(|m| m.entry_id != kept_entry));
        assert_eq!(next[0].messages.len(), promo.messages.len() - 1);
    }

    #[test]
    fn ids_outside_the_group_are_ignored() {
        let items = mailbox_of_sixty();
        let groups = propose(&items, &km());
        let fake = Fake::with(items.iter().map(|i| i.message.entry_id.clone()));
        // O id de uma conta (importante) e de outra conta: nem sendo pedidos saem.
        let stranger = items
            .iter()
            .find(|i| i.category == "importante")
            .map(|i| card_id(&i.message))
            .unwrap();
        let work = items
            .iter()
            .find(|i| i.message.account == W)
            .map(|i| card_id(&i.message))
            .unwrap();
        let out = run(archive_chosen(
            &fake,
            &groups[0],
            &[stranger, work, "mail-0000000000000000".into()],
            |_, _| Ok(()),
        ));
        assert!(out.done.is_empty() && fake.calls.borrow().is_empty());
    }

    #[test]
    fn undo_gives_back_every_message_of_the_batch() {
        let items = mailbox_of_sixty();
        let groups = propose(&items, &km());
        let promo = groups[0].clone();
        let fake = Fake::with(items.iter().map(|i| i.message.entry_id.clone()));
        let mut store = Store::default();
        let out = run(archive_chosen(&fake, &promo, &ids(&promo), |n, m| {
            record_attempt(&mut store, "lote-1", 5_000, n, m)
        }));
        assert!(out.recoverable && out.failed.is_none());
        assert_eq!(store.journal.len(), promo.messages.len());
        assert_eq!(
            pending_batch(&store),
            Some(("lote-1".to_string(), promo.messages.len(), 5_000))
        );
        // O diário do lote não leva remetente nem assunto.
        let json = serde_json::to_string(&store.journal).unwrap();
        assert!(
            !json.contains("Remetente")
                && !json.contains("Assunto sintetico")
                && !json.contains("exemplo.test/")
        );
        // Desfazer devolve todas.
        let entries = batch_entries(&store, "lote-1");
        let undone = run(undo_batch(&fake, &entries));
        assert_eq!(
            (undone.restored.len(), undone.failed),
            (promo.messages.len(), 0)
        );
        assert_eq!(fake.inbox.borrow().len(), 60);
        assert!(fake.archive.borrow().is_empty());
        for id in &undone.restored {
            store.mark_undone(id);
        }
        assert_eq!(pending_batch(&store), None);
        assert!(batch_entries(&store, "lote-1").is_empty());
    }

    #[test]
    fn a_failure_in_the_middle_keeps_what_was_done_and_a_failed_undo_can_be_retried() {
        let items = mailbox_of_sixty();
        let promo = propose(&items, &km())[0].clone();
        let mut fake = Fake::with(items.iter().map(|i| i.message.entry_id.clone()));
        fake.fail_on = Some(promo.messages[4].entry_id.clone());
        let mut store = Store::default();
        let out = run(archive_chosen(&fake, &promo, &ids(&promo), |n, m| {
            record_attempt(&mut store, "lote-2", 9, n, m)
        }));
        assert_eq!(out.done.len(), 4);
        assert_eq!(out.failed.as_deref(), Some("MailCraft não respondeu"));
        assert_eq!(fake.archive.borrow().len(), 4, "parou no primeiro erro");
        // Uma delas já não está no Arquivo (o dono a moveu): as outras voltam mesmo assim.
        let moved_by_owner = out.done[1].entry_id.clone();
        fake.archive.borrow_mut().remove(&moved_by_owner);
        let undone = run(undo_batch(&fake, &batch_entries(&store, "lote-2")));
        assert_eq!((undone.restored.len(), undone.failed), (4, 1));
        for id in &undone.restored {
            store.mark_undone(id);
        }
        assert_eq!(
            pending_batch(&store).map(|p| p.1),
            Some(1),
            "a que falhou continua no lote para tentar de novo"
        );
    }

    struct TestDir(std::path::PathBuf);
    impl TestDir {
        fn new() -> Self {
            let path =
                std::env::temp_dir().join(format!("lumen-cleanup-{}", crate::mail::new_id()));
            std::fs::create_dir(&path).unwrap();
            Self(path)
        }
    }
    impl Drop for TestDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn a_failed_journal_write_stops_before_the_move() {
        let items = mailbox_of_sixty();
        let group = propose(&items, &km()).remove(0);
        let fake = Fake::with(items.iter().map(|i| i.message.entry_id.clone()));
        let root = TestDir::new();
        let parent_is_file = root.0.join("not-a-directory");
        std::fs::write(&parent_is_file, b"fixture").unwrap();
        let mut store = Store::load(parent_is_file.join("mail"));
        let out = run(archive_chosen(&fake, &group, &ids(&group), |n, m| {
            record_attempt(&mut store, "blocked", 5, n, m)
        }));
        assert!(out.failed.is_some() && !out.recoverable);
        assert!(store.journal.is_empty() && fake.calls.borrow().is_empty());
        assert_eq!(fake.inbox.borrow().len(), 60);
    }

    #[test]
    fn restart_recovers_the_move_whose_ack_was_lost() {
        let items = mailbox_of_sixty();
        let group = propose(&items, &km()).remove(0);
        let mut fake = Fake::with(items.iter().map(|i| i.message.entry_id.clone()));
        fake.lose_ack_on = Some(group.messages[1].entry_id.clone());
        let root = TestDir::new();
        let dir = root.0.join("mail");
        let mut store = Store::load(dir.clone());
        let out = run(archive_chosen(&fake, &group, &ids(&group), |n, m| {
            record_attempt(&mut store, "interrupted", 5, n, m)
        }));
        assert!(out.recoverable && out.failed.is_some());
        assert_eq!(out.done.len(), 1);
        assert_eq!(fake.archive.borrow().len(), 2);
        drop(store);

        let mut loaded = Store::load(dir.clone());
        loaded.clear_journal(); // Clearing ordinary history cannot discard the recovery entries.
        assert_eq!(pending_batch(&loaded).map(|batch| batch.1), Some(2));
        let outcome = run(undo_batch(&fake, &batch_entries(&loaded, "interrupted")));
        assert_eq!((outcome.restored.len(), outcome.failed), (2, 0));
        loaded.finish_undo(&outcome.restored).unwrap();
        assert!(fake.archive.borrow().is_empty());
        assert!(pending_batch(&Store::load(dir)).is_none());
    }

    #[test]
    fn this_file_never_sends_deletes_or_logs() {
        let code = include_str!("limpeza.rs")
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
            "mail.delete",
            "mail.junk",
            "deletePermanently",
            ".Delete(",
            "discard(",
            "Transport",
            "outlook::run",
        ] {
            assert!(!code.contains(forbidden), "{forbidden}");
        }
    }

    #[test]
    fn archive_chosen_batched_chunks_and_stops_on_chunk_error() {
        struct BatchFake {
            fail_on_chunk: usize,
            calls: std::sync::atomic::AtomicUsize,
        }
        impl Mailbox for BatchFake {
            async fn archive(
                &self,
                _entry_id: &str,
                _account: &str,
                before_move: impl FnOnce() -> Result<(), String> + Send,
            ) -> Result<(), String> {
                before_move()
            }
            async fn restore(&self, _entry_id: &str, _account: &str) -> Result<(), String> {
                Ok(())
            }
            async fn archive_batch(&self, items: &[(&str, &str)]) -> Vec<Result<(), String>> {
                let n = self.calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
                if n == self.fail_on_chunk {
                    return items
                        .iter()
                        .map(|_| Err("falha de rede".to_string()))
                        .collect();
                }
                items.iter().map(|_| Ok(())).collect()
            }
        }

        let items: Vec<_> = (0..25)
            .map(|i| item(i, P, "promocao", "apagar", ""))
            .collect();
        let groups = propose(&items, &km());
        let group = groups[0].clone();
        let chosen = ids(&group);
        let fake = BatchFake {
            fail_on_chunk: 2,
            calls: std::sync::atomic::AtomicUsize::new(0),
        };
        let mut recorded_chunks = 0usize;
        let out = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(archive_chosen_batched(&fake, &group, &chosen, |_, _| {
                recorded_chunks += 1;
                Ok(())
            }));
        assert_eq!(
            fake.calls.load(std::sync::atomic::Ordering::SeqCst),
            2,
            "para no segundo bloco que falhou"
        );
        assert_eq!(recorded_chunks, 2, "grava 1 vez por bloco");
        assert_eq!(out.done.len(), 10, "primeiro bloco de 10 arquivado");
        assert!(out.failed.is_some());
    }
}
