// The Mail section's settings, the journal of what Coucou sorted, what it sent for the chat,
// and the messages the automatic sorting already looked at. Small JSON files in
// %APPDATA%\Coucou\mail, on this computer only (MailTriageStore.swift on the Mac).

use std::path::PathBuf;

use serde::{de::DeserializeOwned, Deserialize, Serialize};

use super::triage::{Action, Reason, Settings};

/// One thing Coucou did to a message: shown in the Mail section, with its Undo.
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
pub struct JournalEntry {
    pub id: String,
    pub date: i64,
    pub account: String,
    pub store_id: String,
    /// The message's EntryID after the action (a moved message gets a new one).
    pub entry_id: String,
    pub sender: String,
    pub subject: String,
    pub action: Action,
    pub reason: Reason,
    #[serde(default)]
    pub undone: bool,
    /// O lote de limpeza (J3.3) a que a entrada pertence; `None` nas entradas de uma mensagem só.
    #[serde(default)]
    pub batch: Option<String>,
}

/// O que o quadro guarda do e-mail (J3.1, J3.5): a conta pessoal, a coluna de cada cartão e os
/// itens que o dono tirou de um grupo. **Só ids que são hash e o nome da conta pessoal**: nenhum
/// remetente, assunto, corpo ou resumo vai para este arquivo.
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct KanbanMail {
    /// A conta pessoal (`Message.account`). Sem ela, nada de e-mail entra no quadro.
    pub personal: Option<String>,
    /// Id do cartão (hash) → (coluna, hora do movimento em ms).
    pub columns: std::collections::HashMap<String, (String, i64)>,
    /// Ids (hash) que o dono tirou de um grupo de limpeza: nunca mais são propostos.
    pub kept: Vec<String>,
}

const KEEP_KANBAN: usize = 2000;

/// A mail Coucou sent for the chat (a plan the user ran).
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SentEntry {
    pub id: String,
    pub date: i64,
    pub to: Vec<String>,
    pub subject: String,
    pub attachments: Vec<String>,
}

#[derive(Default)]
pub struct Store {
    pub settings: Settings,
    pub backend: super::mailcraft::BackendConfig,
    pub journal: Vec<JournalEntry>,
    pub sent: Vec<SentEntry>,
    pub kanban: KanbanMail,
    pub classified: Vec<super::classify::Item>,
    seen: Vec<String>,
    seen_set: std::collections::HashSet<String>,
    dir: Option<PathBuf>,
    #[cfg(test)]
    settings_writes: std::sync::atomic::AtomicUsize,
    #[cfg(test)]
    journal_writes: std::sync::atomic::AtomicUsize,
}

const KEEP: usize = 500;
const SEEN: usize = 4000;

fn pending(entry: &JournalEntry) -> bool {
    entry.batch.is_some() && !entry.undone
}

impl Store {
    pub fn load(dir: PathBuf) -> Store {
        let seen: Vec<String> = read(&dir, "seen.json").unwrap_or_default();
        let backend = read::<super::mailcraft::BackendConfig>(&dir, "backend.json")
            .unwrap_or_default()
            .normalized();
        Store {
            settings: read(&dir, "settings.json").unwrap_or_default(),
            backend,
            journal: read(&dir, "journal.json").unwrap_or_default(),
            sent: read(&dir, "sent.json").unwrap_or_default(),
            kanban: read(&dir, "kanban.json").unwrap_or_default(),
            classified: read(&dir, "classified.json").unwrap_or_default(),
            seen_set: seen.iter().cloned().collect(),
            seen,
            dir: Some(dir),
            #[cfg(test)]
            settings_writes: std::sync::atomic::AtomicUsize::new(0),
            #[cfg(test)]
            journal_writes: std::sync::atomic::AtomicUsize::new(0),
        }
    }

    #[cfg(test)]
    pub(crate) fn settings_write_count(&self) -> usize {
        self.settings_writes
            .load(std::sync::atomic::Ordering::SeqCst)
    }

    #[cfg(test)]
    pub(crate) fn journal_write_count(&self) -> usize {
        self.journal_writes
            .load(std::sync::atomic::Ordering::SeqCst)
    }

    pub fn set_backend(
        &mut self,
        config: super::mailcraft::BackendConfig,
    ) -> super::mailcraft::BackendConfig {
        let normalized = config.normalized();
        self.backend = normalized.clone();
        self.write("backend.json", &self.backend);
        normalized
    }

    pub fn set_settings(&mut self, mut s: Settings, now: i64) {
        // Only what arrives from now on: Coucou never goes through the old messages.
        if s.auto_sort && !self.settings.auto_sort {
            s.auto_sort_since = Some(now);
        }
        self.settings = s;
        self.write("settings.json", &self.settings);
    }

    pub fn add_banned(&mut self, word: &str) {
        let w = word.trim();
        if w.is_empty()
            || self
                .settings
                .banned
                .iter()
                .any(|b| super::triage::normalize(b) == super::triage::normalize(w))
        {
            return;
        }
        self.settings.banned.push(w.to_string());
        self.write("settings.json", &self.settings);
    }

    pub fn add_vip(&mut self, entry: &str) {
        let e = entry.trim();
        if e.is_empty()
            || self
                .settings
                .vip
                .iter()
                .any(|v| super::triage::normalize(v) == super::triage::normalize(e))
        {
            return;
        }
        self.settings.vip.push(e.to_string());
        self.write("settings.json", &self.settings);
    }

    fn insert_auto_archive_rule_in_memory(&mut self, address: &str) -> bool {
        let addr = super::unsubscribe::normalize_address(address);
        if addr.is_empty() || !addr.contains('@') {
            return false;
        }
        if super::unsubscribe::has_auto_archive_rule_for(&self.settings, &addr) {
            return false;
        }
        let rule = super::triage::Rule {
            id: format!(
                "auto-archive-{}",
                crate::proativo::estado::hash_id("nl", &addr)
            ),
            name: format!("Auto-arquivar {addr}"),
            enabled: true,
            conditions: vec![super::triage::Condition {
                field: super::triage::Field::Sender,
                value: addr,
            }],
            action: Action::Move("Arquivo".to_string()),
        };
        self.settings.rules.push(rule);
        true
    }

    /// Salva uma regra de auto-arquivamento para um remetente específico (idempotente).
    /// Retorna `true` se uma nova regra foi adicionada, ou `false` se já existia.
    #[allow(dead_code)]
    pub fn add_auto_archive_rule(&mut self, address: &str) -> bool {
        if self.insert_auto_archive_rule_in_memory(address) {
            self.write("settings.json", &self.settings);
            true
        } else {
            false
        }
    }

    /// Salva em lote regras de auto-arquivamento para múltiplos remetentes (idempotente),
    /// gravando `settings.json` no máximo uma vez se ao menos uma regra nova for adicionada.
    pub fn add_auto_archive_rules<S: AsRef<str>>(&mut self, addresses: &[S]) -> Vec<bool> {
        let mut saved = Vec::with_capacity(addresses.len());
        let mut any_saved = false;
        for address in addresses {
            let added = self.insert_auto_archive_rule_in_memory(address.as_ref());
            any_saved |= added;
            saved.push(added);
        }
        if any_saved {
            self.write("settings.json", &self.settings);
        }
        saved
    }

    pub fn is_seen(&self, id: &str) -> bool {
        self.seen_set.contains(id)
    }

    pub fn mark_seen(&mut self, ids: &[String]) {
        let fresh: Vec<String> = ids
            .iter()
            .filter(|i| !self.seen_set.contains(*i))
            .cloned()
            .collect();
        if fresh.is_empty() {
            return;
        }
        for id in &fresh {
            self.seen_set.insert(id.clone());
        }
        self.seen.extend(fresh);
        if self.seen.len() > SEEN {
            let drop = self.seen.len() - SEEN;
            self.seen.drain(..drop);
            self.seen_set = self.seen.iter().cloned().collect();
        }
        self.write("seen.json", &self.seen);
    }

    fn replace_journal(&mut self, journal: Vec<JournalEntry>) -> Result<(), String> {
        match &self.dir {
            Some(dir) => {
                let bytes = serde_json::to_vec_pretty(&journal).map_err(|e| e.to_string())?;
                crate::tasks::store::write_atomic(&dir.join("journal.json"), &bytes)?;
                #[cfg(test)]
                self.journal_writes
                    .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            }
            None if !cfg!(test) => return Err("Diário local indisponível.".into()),
            None => {}
        }
        self.journal = journal;
        Ok(())
    }

    fn trim_journal(journal: &mut Vec<JournalEntry>) {
        // The newest routine history fills the space left by outstanding batch recoveries.
        let mut room = KEEP.saturating_sub(journal.iter().filter(|e| pending(e)).count());
        journal.retain(|e| {
            if pending(e) {
                return true;
            }
            if room == 0 {
                return false;
            }
            room -= 1;
            true
        });
    }

    pub fn record(&mut self, entry: JournalEntry) {
        let mut journal = self.journal.clone();
        journal.insert(0, entry);
        Self::trim_journal(&mut journal);
        if self.replace_journal(journal).is_err() {
            crate::log::line("[mail] could not save journal.json");
        }
    }

    /// Persist the recovery entry before attempting a remote move.
    pub fn begin_batch_item(&mut self, entry: JournalEntry) -> Result<(), String> {
        self.begin_batch_items(vec![entry])
    }

    /// Persist a chunk of recovery entries atomically before attempting remote moves.
    pub fn begin_batch_items(&mut self, entries: Vec<JournalEntry>) -> Result<(), String> {
        if entries.is_empty() {
            return Ok(());
        }
        let current_pending = self.journal.iter().filter(|e| pending(e)).count();
        let incoming_pending = entries.iter().filter(|e| pending(e)).count();
        if current_pending.saturating_add(incoming_pending) > KEEP {
            return Err(
                "Diário cheio de itens pendentes. Desfaça um lote antes de arquivar mais.".into(),
            );
        }
        let mut seen_incoming: Vec<(&str, &str)> = Vec::with_capacity(entries.len());
        for entry in &entries {
            if !pending(entry) {
                continue;
            }
            let dup_existing = self.journal.iter().any(|e| {
                pending(e)
                    && e.entry_id == entry.entry_id
                    && e.account.eq_ignore_ascii_case(&entry.account)
            });
            let dup_incoming = seen_incoming.iter().any(|(eid, acc)| {
                *eid == entry.entry_id && acc.eq_ignore_ascii_case(&entry.account)
            });
            if dup_existing || dup_incoming {
                return Err(
                    "Esta mensagem já tem uma tentativa registrada. Use Desfazer antes de tentar de novo."
                        .into(),
                );
            }
            seen_incoming.push((entry.entry_id.as_str(), entry.account.as_str()));
        }
        let mut journal = self.journal.clone();
        for entry in entries {
            journal.insert(0, entry);
        }
        Self::trim_journal(&mut journal);
        self.replace_journal(journal).map_err(|_| {
            "Não foi possível salvar o Desfazer. A próxima mensagem não foi movida.".into()
        })
    }

    pub fn finish_undo(&mut self, ids: &[String]) -> Result<(), String> {
        if ids.is_empty() {
            return Ok(());
        }
        let mut journal = self.journal.clone();
        for entry in &mut journal {
            if ids.contains(&entry.id) {
                entry.undone = true;
            }
        }
        self.replace_journal(journal)
            .map_err(|_| "Mensagens devolvidas, mas sem salvar o resultado do Desfazer. O lote continua disponível.".into())
    }

    pub fn mark_undone(&mut self, id: &str) {
        if self.finish_undo(&[id.to_string()]).is_err() {
            crate::log::line("[mail] could not save journal.json");
        }
    }

    pub fn clear_journal(&mut self) {
        let journal = self
            .journal
            .iter()
            .filter(|e| pending(e))
            .cloned()
            .collect();
        if self.replace_journal(journal).is_err() {
            crate::log::line("[mail] could not clear journal.json");
        }
    }

    /// Escolhe (ou tira, com `None`) a conta pessoal. Trocar de conta esquece as colunas e os
    /// itens mantidos da anterior.
    pub fn set_personal(&mut self, account: Option<String>) {
        let account = account
            .map(|a| a.trim().to_string())
            .filter(|a| !a.is_empty());
        let same = match (&self.kanban.personal, &account) {
            (Some(a), Some(b)) => super::triage::normalize(a) == super::triage::normalize(b),
            (None, None) => true,
            _ => false,
        };
        if same && self.kanban.personal == account {
            return;
        }
        if !same {
            self.kanban.columns.clear();
            self.kanban.kept.clear();
        }
        self.kanban.personal = account;
        self.write("kanban.json", &self.kanban);
    }

    pub fn set_card_column(&mut self, id: &str, column: &str, now: i64) {
        self.kanban
            .columns
            .insert(id.to_string(), (column.to_string(), now));
        if self.kanban.columns.len() > KEEP_KANBAN {
            let mut by_age: Vec<(String, i64)> = self
                .kanban
                .columns
                .iter()
                .map(|(k, v)| (k.clone(), v.1))
                .collect();
            by_age.sort_by_key(|(_, ts)| *ts);
            for (k, _) in by_age
                .into_iter()
                .take(self.kanban.columns.len() - KEEP_KANBAN)
            {
                self.kanban.columns.remove(&k);
            }
        }
        self.write("kanban.json", &self.kanban);
    }

    pub fn keep_in_inbox(&mut self, ids: &[String]) {
        let fresh: Vec<String> = ids
            .iter()
            .filter(|i| !self.kanban.kept.contains(i))
            .cloned()
            .collect();
        if fresh.is_empty() {
            return;
        }
        self.kanban.kept.extend(fresh);
        if self.kanban.kept.len() > KEEP_KANBAN {
            let drop = self.kanban.kept.len() - KEEP_KANBAN;
            self.kanban.kept.drain(..drop);
        }
        self.write("kanban.json", &self.kanban);
    }

    pub fn save_classified(&mut self, items: &[super::classify::Item]) {
        self.classified = items.iter().take(KEEP).cloned().collect();
        self.write("classified.json", &self.classified);
    }

    pub fn record_sent(&mut self, entry: SentEntry) {
        self.sent.insert(0, entry);
        self.sent.truncate(KEEP);
        self.write("sent.json", &self.sent);
    }

    fn write<T: Serialize>(&self, name: &str, value: &T) {
        let Some(dir) = &self.dir else { return };
        let result = serde_json::to_vec_pretty(value)
            .map_err(|e| e.to_string())
            .and_then(|bytes| crate::tasks::store::write_atomic(&dir.join(name), &bytes));
        if let Err(e) = result {
            crate::log::line(format!("[mail] could not save {name}: {e}"));
        } else {
            #[cfg(test)]
            if name == "settings.json" {
                self.settings_writes
                    .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            }
        }
    }
}

fn read<T: DeserializeOwned>(dir: &std::path::Path, name: &str) -> Option<T> {
    serde_json::from_slice(&std::fs::read(dir.join(name)).ok()?).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn turning_sorting_on_starts_from_now_and_files_survive() {
        let dir = std::env::temp_dir().join(format!("coucou-mail-store-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let mut s = Store::load(dir.clone());
        s.set_settings(
            Settings {
                auto_sort: true,
                ..Default::default()
            },
            1234,
        );
        assert_eq!(s.settings.auto_sort_since, Some(1234));
        s.set_settings(
            Settings {
                auto_sort: true,
                auto_sort_since: Some(1234),
                banned: vec!["promo".into()],
                ..Default::default()
            },
            9999,
        );
        assert_eq!(
            s.settings.auto_sort_since,
            Some(1234),
            "already on: the start stays"
        );
        s.add_banned("PROMO");
        assert_eq!(
            s.settings.banned.len(),
            1,
            "no duplicate, whatever the case"
        );
        s.mark_seen(&["a".into(), "b".into()]);
        s.record(JournalEntry {
            id: "j".into(),
            date: 1,
            account: "a".into(),
            store_id: "s".into(),
            entry_id: "e".into(),
            sender: "x".into(),
            subject: "y".into(),
            action: Action::Junk,
            reason: Reason::Manual,
            undone: false,
            batch: None,
        });
        let again = Store::load(dir.clone());
        assert!(again.is_seen("a") && !again.is_seen("c"));
        assert_eq!(again.journal.len(), 1);
        assert_eq!(again.settings.banned, vec!["promo"]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn classified_triage_survives_restart_and_rebuilds_kanban_cards() {
        let dir =
            std::env::temp_dir().join(format!("coucou-mail-classified-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let mut s = Store::load(dir.clone());
        assert!(s.classified.is_empty());
        s.set_personal(Some("pessoal@sintetico.test".into()));
        let item = super::super::classify::Item {
            message: super::super::outlook::Message {
                entry_id: "e-1".into(),
                store_id: "mailcraft".into(),
                account: "pessoal@sintetico.test".into(),
                sender_name: "Ana Sintetica".into(),
                address: "ana@sintetico.test".into(),
                subject: "Boleto sintetico".into(),
                date: 1_700_000_000_000,
                unread: true,
                flagged: false,
                local: "2026-12-13 10:00".into(),
            },
            category: "conta".into(),
            recommend: "manter".into(),
            reason: "Conta a pagar".into(),
        };
        s.save_classified(std::slice::from_ref(&item));

        let reloaded = Store::load(dir.clone());
        assert_eq!(reloaded.classified, vec![item]);
        let cards = super::super::cartoes::build_with_drafts(
            &reloaded.classified,
            &reloaded.kanban,
            &mut std::collections::HashMap::new(),
            &std::collections::HashMap::new(),
            0,
            true,
        );
        assert_eq!(cards.len(), 1);
        assert_eq!(cards[0].title, "Ana Sintetica");

        // Limpar também persiste em disco.
        let mut cleared = reloaded;
        cleared.save_classified(&[]);
        assert!(Store::load(dir.clone()).classified.is_empty());

        // Arquivo corrompido cai em lista vazia sem quebrar a inicialização.
        std::fs::write(dir.join("classified.json"), b"{invalido").unwrap();
        assert!(Store::load(dir.clone()).classified.is_empty());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn add_auto_archive_rules_batches_single_write_and_tracks_flags() {
        let dir = std::env::temp_dir().join(format!(
            "coucou-mail-auto-archive-batch-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        let mut s = Store::load(dir.clone());

        // Pre-seed 5 rules so we test both pre-existing and newly added rules in one batch.
        let pre: Vec<String> = (0..5).map(|i| format!("news{i}@sintetico.test")).collect();
        assert_eq!(s.add_auto_archive_rules(&pre), vec![true; 5]);
        assert_eq!(s.settings_write_count(), 1);

        // 25 senders: 5 pre-existing, 18 new, 2 duplicates of new ones within the same batch.
        let mut batch: Vec<String> = (0..23).map(|i| format!("news{i}@sintetico.test")).collect();
        batch.push("NEWS5@sintetico.test".to_string());
        batch.push("news10@sintetico.test".to_string());
        assert_eq!(batch.len(), 25);

        let before_writes = s.settings_write_count();
        let flags = s.add_auto_archive_rules(&batch);
        assert_eq!(
            s.settings_write_count() - before_writes,
            1,
            "25 senders with new rules must perform exactly 1 atomic write to settings.json"
        );
        for (i, saved) in flags.iter().enumerate() {
            let expected = (5..23).contains(&i);
            assert_eq!(*saved, expected, "unexpected rule_saved at index {i}");
        }

        // Re-running with only existing rules must perform 0 writes.
        let before_noop = s.settings_write_count();
        let noop_flags = s.add_auto_archive_rules(&batch);
        assert!(noop_flags.iter().all(|f| !f));
        assert_eq!(s.settings_write_count(), before_noop);

        let reloaded = Store::load(dir.clone());
        assert_eq!(reloaded.settings.rules.len(), 23);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn begin_batch_items_writes_once_and_enforces_limits_and_duplicates() {
        let dir =
            std::env::temp_dir().join(format!("coucou-mail-journal-batch-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let mut s = Store::load(dir.clone());

        let make_entry = |id: &str, entry_id: &str, batch: &str| JournalEntry {
            id: id.to_string(),
            date: 1_700_000_000_000,
            account: "pessoal@sintetico.test".to_string(),
            store_id: "nativo".to_string(),
            entry_id: entry_id.to_string(),
            sender: String::new(),
            subject: "Arquivado em lote".to_string(),
            action: Action::Move("Arquivo".to_string()),
            reason: Reason::Manual,
            undone: false,
            batch: Some(batch.to_string()),
        };

        let chunk: Vec<JournalEntry> = (0..10)
            .map(|i| make_entry(&format!("b1-{i}"), &format!("g:acc:m{i}"), "b1"))
            .collect();
        s.begin_batch_items(chunk).unwrap();
        assert_eq!(
            s.journal_write_count(),
            1,
            "a 10-item chunk must perform exactly 1 atomic write to journal.json"
        );
        assert_eq!(s.journal.len(), 10);
        assert_eq!(s.journal[0].entry_id, "g:acc:m9");
        assert_eq!(s.journal[9].entry_id, "g:acc:m0");

        // Duplicate against existing pending entry is rejected with 0 writes.
        let dup_existing = vec![make_entry("b2-0", "g:acc:m0", "b2")];
        assert!(s.begin_batch_items(dup_existing).is_err());
        assert_eq!(s.journal_write_count(), 1);

        // Duplicate within incoming chunk is rejected with 0 writes.
        let dup_in_chunk = vec![
            make_entry("b2-0", "g:acc:m99", "b2"),
            make_entry("b2-1", "g:acc:m99", "b2"),
        ];
        assert!(s.begin_batch_items(dup_in_chunk).is_err());
        assert_eq!(s.journal_write_count(), 1);

        // Exceeding KEEP = 500 pending entries is rejected with 0 writes.
        let overflow: Vec<JournalEntry> = (0..KEEP)
            .map(|i| make_entry(&format!("b3-{i}"), &format!("g:acc:ov{i}"), "b3"))
            .collect();
        assert!(s.begin_batch_items(overflow).is_err());
        assert_eq!(s.journal_write_count(), 1);

        let reloaded = Store::load(dir.clone());
        assert_eq!(reloaded.journal.len(), 10);

        let _ = std::fs::remove_dir_all(&dir);
    }
}
