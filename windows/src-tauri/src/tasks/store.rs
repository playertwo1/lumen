//! Persistência atômica de tarefas (`todo.json`, schema v2), quarentena de corrupção,
//! subtarefas, recorrência e configurações de atalhos.

use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::model::{
    is_valid_date, is_valid_time, known_time_zone, next_upcoming_occurrence_date, normalize_tags,
    now_utc_ms, TodoItem, TodoPriority, TodoRecurrence, TodoShortcutSettings, TodoSource,
    TodoSubtask, TODO_ALARM_SNOOZE_MINUTES, TODO_DEFAULT_ALERT_MINUTES, TODO_SCHEMA_VERSION,
};
use crate::whatsapp::gateway::iso_utc;

#[derive(Debug, Clone, Serialize, Deserialize)]
struct TodoEnvelope {
    #[serde(default = "default_schema_version")]
    schema_version: u32,
    #[serde(default)]
    items: Vec<TodoItem>,
}

#[derive(Serialize)]
struct TodoEnvelopeRef<'a> {
    schema_version: u32,
    items: &'a [TodoItem],
}

fn default_schema_version() -> u32 {
    TODO_SCHEMA_VERSION
}

#[derive(Debug, Clone, Deserialize)]
pub struct CreateTaskInput {
    pub text: String,
    #[serde(default)]
    pub due: Option<String>,
    #[serde(default)]
    pub due_date: Option<String>,
    #[serde(default)]
    pub due_time: Option<String>,
    #[serde(default)]
    pub time_zone: Option<String>,
    #[serde(default)]
    pub alert_minutes: Option<i32>,
    #[serde(default)]
    pub priority: Option<TodoPriority>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub subtasks: Vec<String>,
    #[serde(default)]
    pub recurrence: Option<TodoRecurrence>,
    #[serde(default)]
    pub source: Option<TodoSource>,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
pub struct RolloverSnapshot {
    #[serde(default)]
    pub original_due_date: Option<String>,
    #[serde(default)]
    pub rollover_count: u32,
    #[serde(default)]
    pub last_rollover_at: Option<String>,
}

/// Registra adiamento determinístico quando uma tarefa aberta e não recorrente tem sua data
/// empurrada para frente (`new_date > old_date`).
fn apply_rollover_tracking(prev: &TodoItem, next: &mut TodoItem, now_ms: i64) {
    if prev.done || prev.recurrence.is_some() || next.recurrence.is_some() {
        return;
    }
    let (Some(old_d), Some(new_d)) = (prev.due_date.as_deref(), next.due_date.as_deref()) else {
        return;
    };
    if new_d > old_d {
        if next.original_due_date.is_none() {
            next.original_due_date = Some(old_d.to_string());
        }
        next.rollover_count = next.rollover_count.saturating_add(1);
        next.last_rollover_at = Some(iso_utc(now_ms));
    }
}

fn deserialize_double_option<'de, T, D>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    T: Deserialize<'de>,
    D: serde::Deserializer<'de>,
{
    Deserialize::deserialize(deserializer).map(Some)
}

#[derive(Debug, Clone, Deserialize)]
pub struct UpdateTaskInput {
    pub id: String,
    #[serde(default)]
    pub text: Option<String>,
    #[serde(default)]
    pub due: Option<String>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub due_date: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub due_time: Option<Option<String>>,
    #[serde(default)]
    pub time_zone: Option<String>,
    #[serde(default)]
    pub alert_minutes: Option<i32>,
    #[serde(default)]
    pub priority: Option<TodoPriority>,
    #[serde(default)]
    pub tags: Option<Vec<String>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub recurrence: Option<Option<TodoRecurrence>>,
    #[serde(default)]
    pub clear_snooze: bool,
    #[serde(default)]
    pub restore_rollover: Option<RolloverSnapshot>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ToggleDoneOutcome {
    pub item: TodoItem,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub next_occurrence: Option<TodoItem>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct BulkRescheduleEntry {
    pub id: String,
    #[serde(default)]
    pub due_date: Option<String>,
    #[serde(default)]
    pub due_time: Option<String>,
    #[serde(default)]
    pub clear_snooze: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct UndoCompleteOutcome {
    pub item: TodoItem,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub removed_occurrence: Option<TodoItem>,
}

#[derive(Debug, Clone)]
pub struct UndoCompleteRecord {
    pub prev_version: u32,
    pub item: TodoItem,
    pub removed_occurrence: Option<(u32, TodoItem)>,
}

pub struct TaskStore {
    dir: PathBuf,
    items: Vec<TodoItem>,
    /// Última lista confirmada em disco: se salvar falhar, voltamos a ela
    /// para a memória nunca divergir do que foi gravado.
    committed: Vec<TodoItem>,
    shortcuts: TodoShortcutSettings,
    quarantined_file: Option<String>,
    #[cfg(test)]
    persist_count: usize,
}

impl TaskStore {
    pub fn load_at(dir: PathBuf) -> Self {
        let _ = fs::create_dir_all(&dir);
        let (items, quarantined_file) = load_todo_items(&dir);
        let shortcuts = load_shortcut_settings(&dir);
        Self {
            dir,
            committed: items.clone(),
            items,
            shortcuts,
            quarantined_file,
            #[cfg(test)]
            persist_count: 0,
        }
    }

    pub fn active_items(&self) -> Vec<TodoItem> {
        let mut out: Vec<TodoItem> = self
            .items
            .iter()
            .filter(|item| !item.is_tombstoned())
            .cloned()
            .collect();
        out.sort_by(|a, b| {
            a.done
                .cmp(&b.done)
                .then_with(|| a.created_at.cmp(&b.created_at))
        });
        out
    }

    pub fn get(&self, id: &str) -> Option<&TodoItem> {
        self.items
            .iter()
            .find(|item| item.id == id && !item.is_tombstoned())
    }

    pub fn all_items(&self) -> &[TodoItem] {
        &self.items
    }

    pub fn find_any(&self, id: &str) -> Option<&TodoItem> {
        self.items.iter().find(|item| item.id == id)
    }

    #[cfg(test)]
    pub fn upsert_remote(&mut self, item: TodoItem) -> Result<(), String> {
        if let Some(idx) = self
            .items
            .iter()
            .position(|existing| existing.id == item.id)
        {
            self.items[idx] = item;
        } else {
            self.items.push(item);
        }
        self.persist_items()
    }

    /// Stages a remote item update or insertion in memory without writing to disk.
    /// When `index` is `Some(idx)`, replaces `self.items[idx]` in O(1); when `None`,
    /// pushes the new item and returns its index. Call `persist_staged` once after
    /// staging a batch to flush `todo.json` atomically (or roll back on error).
    pub(crate) fn stage_remote_upsert(&mut self, index: Option<usize>, item: TodoItem) -> usize {
        if let Some(idx) = index {
            debug_assert!(
                self.items
                    .get(idx)
                    .is_some_and(|existing| existing.id == item.id),
                "stage_remote_upsert index mismatch"
            );
            if let Some(slot) = self.items.get_mut(idx) {
                *slot = item;
                return idx;
            }
        }
        let idx = self.items.len();
        self.items.push(item);
        idx
    }

    pub(crate) fn persist_staged(&mut self) -> Result<(), String> {
        self.persist_items()
    }

    #[cfg(test)]
    pub(crate) fn persist_count(&self) -> usize {
        self.persist_count
    }

    /// Aplica a escolha humana em um conflito de texto (`"text"` ou `"subtasks.<id>.text"`).
    /// Retorna `Ok(Some((prev_version, updated_item)))` ou `Ok(None)` se o alvo já não existir.
    pub fn apply_conflict_choice(
        &mut self,
        entity_id: &str,
        field: &str,
        chosen_text: &str,
    ) -> Result<Option<(u32, TodoItem)>, String> {
        if chosen_text.trim().is_empty() {
            return Err("O texto escolhido não pode ficar vazio.".into());
        }
        let Some(idx) = self
            .items
            .iter()
            .position(|i| i.id == entity_id && !i.is_tombstoned())
        else {
            return Ok(None);
        };
        let prev_version = self.items[idx].version;
        if field == "text" {
            self.items[idx].text = chosen_text.to_string();
        } else if let Some(sub_id) = field
            .strip_prefix("subtasks.")
            .and_then(|rest| rest.strip_suffix(".text"))
        {
            let Some(sub) = self.items[idx].subtasks.iter_mut().find(|s| s.id == sub_id) else {
                return Ok(None);
            };
            sub.text = chosen_text.to_string();
        } else {
            return Err("Campo de conflito desconhecido.".into());
        }
        self.items[idx].version = prev_version.saturating_add(1);
        let updated = self.items[idx].clone();
        self.persist_items()?;
        Ok(Some((prev_version, updated)))
    }

    pub fn shortcut_settings(&self) -> &TodoShortcutSettings {
        &self.shortcuts
    }

    pub fn quarantined_file(&self) -> Option<&str> {
        self.quarantined_file.as_deref()
    }

    pub fn set_shortcut_settings(&mut self, settings: TodoShortcutSettings) -> Result<(), String> {
        self.shortcuts = settings.normalized()?;
        self.persist_shortcuts()
    }

    pub fn create(&mut self, input: CreateTaskInput, now_ms: i64) -> Result<TodoItem, String> {
        let text = input.text.trim().to_string();
        if text.is_empty() {
            return Err("Escreva o título da tarefa antes de salvar.".into());
        }
        let due_date = clean_opt(input.due_date);
        if let Some(ref d) = due_date {
            if !is_valid_date(d) {
                return Err("Data inválida (use YYYY-MM-DD).".into());
            }
        }
        let due_time = clean_opt(input.due_time);
        if let Some(ref t) = due_time {
            if !is_valid_time(t) {
                return Err("Horário inválido (use HH:mm).".into());
            }
            if due_date.is_none() {
                return Err("Escolha uma data antes de definir um horário.".into());
            }
        }
        let recurrence = match input.recurrence {
            Some(rec) => Some(rec.normalized()?),
            None => None,
        };
        let alert_minutes = input
            .alert_minutes
            .unwrap_or(self.shortcuts.default_alert_minutes)
            .max(0);
        let time_zone = known_time_zone(input.time_zone.as_deref());
        let subtasks: Vec<TodoSubtask> = input
            .subtasks
            .into_iter()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .map(|text| TodoSubtask {
                id: crate::flow::text::new_id(),
                text,
                done: false,
            })
            .collect();

        let id = crate::flow::text::new_id();
        let series_id = recurrence.as_ref().map(|_| id.clone());
        let due_label = input
            .due
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| format_due_label(due_date.as_deref(), due_time.as_deref()));

        let tags = normalize_tags(input.tags);
        let item = TodoItem {
            id,
            text,
            due: due_label,
            due_date,
            due_time,
            time_zone,
            alert_minutes,
            priority: input.priority.unwrap_or(TodoPriority::Normal),
            tags,
            subtasks,
            recurrence,
            series_id,
            done: false,
            created_at: iso_utc(now_ms),
            done_at: None,
            snoozed_until: None,
            source: input.source,
            source_stale: false,
            original_due_date: None,
            rollover_count: 0,
            last_rollover_at: None,
            version: 1,
            deleted_at: None,
        };
        self.items.push(item.clone());
        self.persist_items()?;
        Ok(item)
    }

    pub fn update(&mut self, input: UpdateTaskInput) -> Result<TodoItem, String> {
        let Some(idx) = self
            .items
            .iter()
            .position(|i| i.id == input.id && !i.is_tombstoned())
        else {
            return Err("Tarefa não encontrada.".into());
        };
        let mut next = self.items[idx].clone();
        if let Some(text) = input.text {
            let trimmed = text.trim().to_string();
            if trimmed.is_empty() {
                return Err("O título da tarefa não pode ficar vazio.".into());
            }
            next.text = trimmed;
        }
        if let Some(due_date) = input.due_date {
            match clean_opt(due_date) {
                Some(d) if is_valid_date(&d) => next.due_date = Some(d),
                Some(_) => return Err("Data inválida (use YYYY-MM-DD).".into()),
                None => {
                    next.due_date = None;
                    next.due_time = None;
                }
            }
        }
        if let Some(due_time) = input.due_time {
            match clean_opt(due_time) {
                Some(t) if is_valid_time(&t) => {
                    if next.due_date.is_none() {
                        return Err("Escolha uma data antes de definir um horário.".into());
                    }
                    next.due_time = Some(t);
                }
                Some(_) => return Err("Horário inválido (use HH:mm).".into()),
                None => next.due_time = None,
            }
        }
        if let Some(zone) = input.time_zone {
            next.time_zone = known_time_zone(Some(&zone));
        }
        if let Some(alert) = input.alert_minutes {
            next.alert_minutes = alert.max(0);
        }
        if let Some(priority) = input.priority {
            next.priority = priority;
        }
        if let Some(tags) = input.tags {
            next.tags = normalize_tags(tags);
        }
        if let Some(recurrence) = input.recurrence {
            next.recurrence = match recurrence {
                Some(rec) => {
                    if next.series_id.is_none() {
                        next.series_id = Some(next.id.clone());
                    }
                    Some(rec.normalized()?)
                }
                None => None,
            };
        }
        if let Some(due) = input.due {
            let d = due.trim().to_string();
            next.due = if d.is_empty() {
                format_due_label(next.due_date.as_deref(), next.due_time.as_deref())
            } else {
                d
            };
        } else {
            next.due = format_due_label(next.due_date.as_deref(), next.due_time.as_deref());
        }
        if input.clear_snooze {
            next.snoozed_until = None;
        }
        if let Some(snap) = input.restore_rollover {
            next.original_due_date = snap.original_due_date;
            next.rollover_count = snap.rollover_count;
            next.last_rollover_at = snap.last_rollover_at;
        } else {
            apply_rollover_tracking(&self.items[idx], &mut next, crate::tasks::now_utc_ms());
        }
        next.version = next.version.saturating_add(1);
        self.items[idx] = next.clone();
        self.persist_items()?;
        Ok(next)
    }

    pub fn toggle_done(
        &mut self,
        id: &str,
        force_done: Option<bool>,
        now_ms: i64,
    ) -> Result<ToggleDoneOutcome, String> {
        let Some(idx) = self
            .items
            .iter()
            .position(|i| i.id == id && !i.is_tombstoned())
        else {
            return Err("Tarefa não encontrada.".into());
        };
        let mut current = self.items[idx].clone();
        let next_done = force_done.unwrap_or(!current.done);
        if next_done == current.done {
            return Ok(ToggleDoneOutcome {
                item: current,
                next_occurrence: None,
            });
        }
        current.done = next_done;
        current.done_at = if next_done {
            Some(iso_utc(now_ms))
        } else {
            None
        };
        current.snoozed_until = None;
        current.version = current.version.saturating_add(1);
        self.items[idx] = current.clone();

        let mut next_occurrence = None;
        if next_done {
            if let (Some(rec), Some(after_date)) =
                (&current.recurrence, current.due_date.as_deref())
            {
                let series = current
                    .series_id
                    .clone()
                    .unwrap_or_else(|| current.id.clone());
                let already_open = self.items.iter().any(|other| {
                    !other.is_tombstoned()
                        && !other.done
                        && other.series_id.as_deref() == Some(series.as_str())
                });
                if !already_open {
                    if let Some(next_date) = next_upcoming_occurrence_date(
                        rec,
                        after_date,
                        now_ms,
                        &current.time_zone,
                        current.due_time.as_deref(),
                    ) {
                        let next_item = TodoItem {
                            id: crate::flow::text::new_id(),
                            text: current.text.clone(),
                            due: format_due_label(Some(&next_date), current.due_time.as_deref()),
                            due_date: Some(next_date),
                            due_time: current.due_time.clone(),
                            time_zone: current.time_zone.clone(),
                            alert_minutes: current.alert_minutes,
                            priority: current.priority,
                            tags: current.tags.clone(),
                            subtasks: current
                                .subtasks
                                .iter()
                                .map(|s| TodoSubtask {
                                    id: crate::flow::text::new_id(),
                                    text: s.text.clone(),
                                    done: false,
                                })
                                .collect(),
                            recurrence: Some(rec.clone()),
                            series_id: Some(series),
                            done: false,
                            created_at: iso_utc(now_ms),
                            done_at: None,
                            snoozed_until: None,
                            source: current.source.clone(),
                            source_stale: current.source_stale,
                            original_due_date: None,
                            rollover_count: 0,
                            last_rollover_at: None,
                            version: 1,
                            deleted_at: None,
                        };
                        self.items.push(next_item.clone());
                        next_occurrence = Some(next_item);
                    }
                }
            }
        }

        self.persist_items()?;
        Ok(ToggleDoneOutcome {
            item: current,
            next_occurrence,
        })
    }

    pub fn snooze(
        &mut self,
        id: &str,
        minutes: Option<i64>,
        now_ms: i64,
    ) -> Result<TodoItem, String> {
        let Some(idx) = self
            .items
            .iter()
            .position(|i| i.id == id && !i.is_tombstoned())
        else {
            return Err("Tarefa não encontrada.".into());
        };
        let mins = minutes.unwrap_or(TODO_ALARM_SNOOZE_MINUTES).max(1);
        let until_ms = now_ms + mins * 60_000;
        let mut item = self.items[idx].clone();
        if item.done {
            return Err("Tarefa concluída não pode ser adiada.".into());
        }
        item.snoozed_until = Some(iso_utc(until_ms));
        item.version = item.version.saturating_add(1);
        self.items[idx] = item.clone();
        self.persist_items()?;
        Ok(item)
    }

    pub fn delete(&mut self, id: &str, now_ms: i64) -> Result<TodoItem, String> {
        let Some(idx) = self
            .items
            .iter()
            .position(|i| i.id == id && !i.is_tombstoned())
        else {
            return Err("Tarefa não encontrada.".into());
        };
        let mut item = self.items[idx].clone();
        item.deleted_at = Some(iso_utc(now_ms));
        item.version = item.version.saturating_add(1);
        self.items[idx] = item.clone();
        self.persist_items()?;
        Ok(item)
    }

    pub fn restore(&mut self, id: &str) -> Result<TodoItem, String> {
        let Some(idx) = self.items.iter().position(|i| i.id == id) else {
            return Err("Tarefa não encontrada para restauração.".into());
        };
        let mut item = self.items[idx].clone();
        item.deleted_at = None;
        item.version = item.version.saturating_add(1);
        self.items[idx] = item.clone();
        self.persist_items()?;
        Ok(item)
    }

    /// Reagenda várias tarefas em uma única escrita atômica de `todo.json`.
    /// Valida todas as entradas antes de alterar a memória.
    pub fn bulk_reschedule(
        &mut self,
        entries: Vec<BulkRescheduleEntry>,
    ) -> Result<Vec<(u32, TodoItem)>, String> {
        if entries.is_empty() {
            return Ok(Vec::new());
        }

        let mut prepared: Vec<(usize, Option<String>, Option<String>, bool)> = Vec::new();
        for entry in entries {
            let due_date = clean_opt(entry.due_date);
            if let Some(ref d) = due_date {
                if !is_valid_date(d) {
                    return Err("Data inválida (use YYYY-MM-DD).".into());
                }
            }
            let due_time = clean_opt(entry.due_time);
            if let Some(ref t) = due_time {
                if !is_valid_time(t) {
                    return Err("Horário inválido (use HH:mm).".into());
                }
                if due_date.is_none() {
                    return Err("Escolha uma data antes de definir um horário.".into());
                }
            }
            let Some(idx) = self
                .items
                .iter()
                .position(|i| i.id == entry.id && !i.is_tombstoned())
            else {
                continue;
            };
            prepared.push((idx, due_date, due_time, entry.clear_snooze));
        }

        if prepared.is_empty() {
            return Ok(Vec::new());
        }

        let now_ms = crate::tasks::now_utc_ms();
        let mut updated: Vec<(u32, TodoItem)> = Vec::with_capacity(prepared.len());
        for (idx, due_date, due_time, clear_snooze) in prepared {
            let prev_version = self.items[idx].version;
            let mut next = self.items[idx].clone();
            match due_date {
                Some(d) => {
                    next.due_date = Some(d);
                    if let Some(t) = due_time {
                        next.due_time = Some(t);
                    }
                }
                None => {
                    next.due_date = None;
                    next.due_time = None;
                }
            }
            apply_rollover_tracking(&self.items[idx], &mut next, now_ms);
            next.due = format_due_label(next.due_date.as_deref(), next.due_time.as_deref());
            if clear_snooze {
                next.snoozed_until = None;
            }
            next.version = prev_version.saturating_add(1);
            self.items[idx] = next.clone();
            updated.push((prev_version, next));
        }

        self.persist_items()?;
        Ok(updated)
    }

    /// Marca várias tarefas como excluídas (lápide) em uma única escrita atômica.
    pub fn bulk_delete(
        &mut self,
        ids: &[String],
        now_ms: i64,
    ) -> Result<Vec<(u32, TodoItem)>, String> {
        if ids.is_empty() {
            return Ok(Vec::new());
        }
        let stamp = iso_utc(now_ms);
        let mut deleted: Vec<(u32, TodoItem)> = Vec::new();
        for id in ids {
            let Some(idx) = self
                .items
                .iter()
                .position(|i| i.id == *id && !i.is_tombstoned())
            else {
                continue;
            };
            let prev_version = self.items[idx].version;
            let mut item = self.items[idx].clone();
            item.deleted_at = Some(stamp.clone());
            item.version = prev_version.saturating_add(1);
            self.items[idx] = item.clone();
            deleted.push((prev_version, item));
        }
        if deleted.is_empty() {
            return Ok(deleted);
        }
        self.persist_items()?;
        Ok(deleted)
    }

    /// Restaura várias tarefas excluídas em uma única escrita atômica.
    pub fn bulk_restore(&mut self, ids: &[String]) -> Result<Vec<(u32, TodoItem)>, String> {
        if ids.is_empty() {
            return Ok(Vec::new());
        }
        let mut restored: Vec<(u32, TodoItem)> = Vec::new();
        for id in ids {
            let Some(idx) = self
                .items
                .iter()
                .position(|i| i.id == *id && i.is_tombstoned())
            else {
                continue;
            };
            let prev_version = self.items[idx].version;
            let mut item = self.items[idx].clone();
            item.deleted_at = None;
            item.version = prev_version.saturating_add(1);
            self.items[idx] = item.clone();
            restored.push((prev_version, item));
        }
        if restored.is_empty() {
            return Ok(restored);
        }
        self.persist_items()?;
        Ok(restored)
    }

    /// Desfaz a conclusão de uma tarefa e remove atomicamente a próxima ocorrência
    /// gerada por recorrência (se informada), em uma única gravação de `todo.json`.
    pub fn undo_complete(
        &mut self,
        id: &str,
        spawned_occurrence_id: Option<&str>,
        now_ms: i64,
    ) -> Result<UndoCompleteRecord, String> {
        let Some(idx) = self
            .items
            .iter()
            .position(|i| i.id == id && !i.is_tombstoned())
        else {
            return Err("Tarefa não encontrada.".into());
        };

        let prev_version = self.items[idx].version;
        let mut item = self.items[idx].clone();
        let mut changed = false;
        if item.done {
            item.done = false;
            item.done_at = None;
            item.snoozed_until = None;
            item.version = prev_version.saturating_add(1);
            self.items[idx] = item.clone();
            changed = true;
        }

        let mut removed_occurrence: Option<(u32, TodoItem)> = None;
        if let Some(next_id) = spawned_occurrence_id.filter(|s| !s.trim().is_empty()) {
            if let Some(next_idx) = self
                .items
                .iter()
                .position(|i| i.id == next_id && !i.is_tombstoned())
            {
                let next_prev_version = self.items[next_idx].version;
                let mut next_item = self.items[next_idx].clone();
                next_item.deleted_at = Some(iso_utc(now_ms));
                next_item.version = next_prev_version.saturating_add(1);
                self.items[next_idx] = next_item.clone();
                removed_occurrence = Some((next_prev_version, next_item));
                changed = true;
            }
        }

        if changed {
            self.persist_items()?;
        }

        Ok(UndoCompleteRecord {
            prev_version,
            item,
            removed_occurrence,
        })
    }

    pub fn add_subtask(&mut self, task_id: &str, text: &str) -> Result<TodoItem, String> {
        let trimmed = text.trim();
        if trimmed.is_empty() {
            return Err("Escreva a subtarefa antes de adicionar.".into());
        }
        let Some(idx) = self
            .items
            .iter()
            .position(|i| i.id == task_id && !i.is_tombstoned())
        else {
            return Err("Tarefa não encontrada.".into());
        };
        self.items[idx].subtasks.push(TodoSubtask {
            id: crate::flow::text::new_id(),
            text: trimmed.to_string(),
            done: false,
        });
        self.items[idx].version = self.items[idx].version.saturating_add(1);
        let updated = self.items[idx].clone();
        self.persist_items()?;
        Ok(updated)
    }

    pub fn toggle_subtask(&mut self, task_id: &str, subtask_id: &str) -> Result<TodoItem, String> {
        let Some(idx) = self
            .items
            .iter()
            .position(|i| i.id == task_id && !i.is_tombstoned())
        else {
            return Err("Tarefa não encontrada.".into());
        };
        let Some(sub) = self.items[idx]
            .subtasks
            .iter_mut()
            .find(|s| s.id == subtask_id)
        else {
            return Err("Subtarefa não encontrada.".into());
        };
        sub.done = !sub.done;
        self.items[idx].version = self.items[idx].version.saturating_add(1);
        let updated = self.items[idx].clone();
        self.persist_items()?;
        Ok(updated)
    }

    pub fn remove_subtask(&mut self, task_id: &str, subtask_id: &str) -> Result<TodoItem, String> {
        let Some(idx) = self
            .items
            .iter()
            .position(|i| i.id == task_id && !i.is_tombstoned())
        else {
            return Err("Tarefa não encontrada.".into());
        };
        let before = self.items[idx].subtasks.len();
        self.items[idx].subtasks.retain(|s| s.id != subtask_id);
        if self.items[idx].subtasks.len() == before {
            return Err("Subtarefa não encontrada.".into());
        }
        self.items[idx].version = self.items[idx].version.saturating_add(1);
        let updated = self.items[idx].clone();
        self.persist_items()?;
        Ok(updated)
    }

    /// Grava `todo.json`. Em falha, desfaz a alteração em memória (volta à
    /// última lista confirmada) e devolve o erro, para o chamador não anunciar
    /// sucesso nem sincronizar algo que não foi salvo.
    /// J10.7: tira as lápides apagadas há `idade_ms` ou mais, menos as que `manter` segura (na
    /// outbox ou com conflito aberto). Tarefa viva nunca sai. Devolve os ids que saíram.
    pub fn purge_tombstones(
        &mut self,
        now_ms: i64,
        idade_ms: i64,
        manter: impl Fn(&str) -> bool,
    ) -> Result<Vec<String>, String> {
        let velha = |item: &TodoItem| {
            item.is_tombstoned()
                && crate::whatsapp::gateway::rfc3339_ms(item.deleted_at.as_deref())
                    .is_some_and(|del| now_ms.saturating_sub(del) >= idade_ms)
                && !manter(&item.id)
        };
        let saem: Vec<String> = self
            .items
            .iter()
            .filter(|i| velha(i))
            .map(|i| i.id.clone())
            .collect();
        if saem.is_empty() {
            return Ok(saem);
        }
        self.items.retain(|i| !saem.contains(&i.id));
        self.persist_items()?;
        Ok(saem)
    }

    fn persist_items(&mut self) -> Result<(), String> {
        #[cfg(test)]
        {
            self.persist_count += 1;
        }
        let envelope = TodoEnvelopeRef {
            schema_version: TODO_SCHEMA_VERSION,
            items: &self.items,
        };
        let result = serde_json::to_vec_pretty(&envelope)
            .map_err(|e| e.to_string())
            .and_then(|data| write_atomic(&self.dir.join("todo.json"), &data));
        match &result {
            Ok(()) => self.committed = self.items.clone(),
            Err(_) => self.items = self.committed.clone(),
        }
        result
    }

    fn persist_shortcuts(&self) -> Result<(), String> {
        let data = serde_json::to_vec_pretty(&self.shortcuts).map_err(|e| e.to_string())?;
        write_atomic(&self.dir.join("shortcut_settings.json"), &data)
    }
}

fn clean_opt(value: Option<String>) -> Option<String> {
    value
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

pub fn format_due_label(due_date: Option<&str>, due_time: Option<&str>) -> String {
    match (due_date, due_time) {
        (Some(d), Some(t)) => format!("{d} {t}"),
        (Some(d), None) => d.to_string(),
        (None, _) => String::new(),
    }
}

fn load_todo_items(dir: &Path) -> (Vec<TodoItem>, Option<String>) {
    let path = dir.join("todo.json");
    let Ok(bytes) = fs::read(&path) else {
        return (Vec::new(), None);
    };
    if let Ok(envelope) = serde_json::from_slice::<TodoEnvelope>(&bytes) {
        let mut items = envelope.items;
        for item in &mut items {
            item.sanitize();
        }
        return (items, None);
    }
    if let Ok(mut legacy) = serde_json::from_slice::<Vec<TodoItem>>(&bytes) {
        for item in &mut legacy {
            if item.alert_minutes <= 0 {
                item.alert_minutes = TODO_DEFAULT_ALERT_MINUTES;
            }
            item.sanitize();
        }
        return (legacy, None);
    }
    let quarantine_name = format!("todo.corrupted.{}.json", now_utc_ms());
    let _ = fs::rename(&path, dir.join(&quarantine_name));
    (Vec::new(), Some(quarantine_name))
}

fn load_shortcut_settings(dir: &Path) -> TodoShortcutSettings {
    let path = dir.join("shortcut_settings.json");
    let Ok(bytes) = fs::read(path) else {
        return TodoShortcutSettings::default();
    };
    let Ok(parsed) = serde_json::from_slice::<TodoShortcutSettings>(&bytes) else {
        return TodoShortcutSettings::default();
    };
    if parsed.validate().is_ok() {
        parsed
    } else {
        TodoShortcutSettings::default()
    }
}

/// Guarda um arquivo que não lê (JSON inválido) ao lado, como `<nome>.ilegivel-<ms>`, para que a
/// próxima gravação, que parte de vazio, não o apague sem volta. Só o nome vai para o log.
#[allow(dead_code)]
pub(crate) fn guardar_ilegivel(path: &Path) {
    let Some(nome) = path.file_name().and_then(|n| n.to_str()) else {
        return;
    };
    let destino = path.with_file_name(format!("{nome}.ilegivel-{}", now_utc_ms()));
    // Se a troca de nome falhar, pelo menos a cópia fica para o dono recuperar.
    let guardado = fs::rename(path, &destino).is_ok() || fs::copy(path, &destino).is_ok();
    if guardado {
        crate::log::line(format!("Arquivo ilegível guardado: {nome}"));
    } else {
        crate::log::line(format!("Arquivo ilegível não pôde ser guardado: {nome}"));
    }
}

/// Substitui `path` sem janela em que o destino some: grava um temporário
/// único ao lado, força para o disco e troca por renomeação (no Windows e no
/// Unix o `rename` do Rust já substitui o destino existente). Em qualquer
/// falha o arquivo anterior fica intacto e o temporário é removido.
pub(crate) fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    write_atomic_with(path, bytes, write_synced, |from, to| fs::rename(from, to))
}

fn write_synced(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    let mut file = fs::File::create(path)?;
    file.write_all(bytes)?;
    file.sync_all()
}

fn write_atomic_with(
    path: &Path,
    bytes: &[u8],
    write: impl Fn(&Path, &[u8]) -> std::io::Result<()>,
    rename: impl Fn(&Path, &Path) -> std::io::Result<()>,
) -> Result<(), String> {
    use std::sync::atomic::{AtomicU64, Ordering};
    static SEQ: AtomicU64 = AtomicU64::new(0);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let tmp = path.with_extension(format!(
        "tmp.{}.{}",
        std::process::id(),
        SEQ.fetch_add(1, Ordering::Relaxed)
    ));
    if let Err(e) = write(&tmp, bytes) {
        let _ = fs::remove_file(&tmp);
        return Err(e.to_string());
    }
    if let Err(e) = rename(&tmp, path) {
        let _ = fs::remove_file(&tmp);
        return Err(e.to_string());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tasks::model::{TodoRepeatFrequency, TODO_TIME_ZONE};
    use crate::tasks::utc_ms_from_local;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "lumen-tasks-test-{name}-{}-{}",
            std::process::id(),
            now_utc_ms()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn creates_updates_snoozes_and_tombstones_tasks() {
        let dir = temp_dir("crud");
        let now = 1_794_668_400_000;
        let mut store = TaskStore::load_at(dir.clone());
        let created = store
            .create(
                CreateTaskInput {
                    text: "Enviar relatório".into(),
                    due: None,
                    due_date: Some("2026-11-15".into()),
                    due_time: Some("14:00".into()),
                    time_zone: None,
                    alert_minutes: None,
                    priority: Some(TodoPriority::High),
                    tags: Vec::new(),
                    subtasks: vec!["Revisar números".into()],
                    recurrence: None,
                    source: None,
                },
                now,
            )
            .unwrap();
        assert_eq!(created.alert_minutes, 20);
        assert_eq!(created.subtasks.len(), 1);
        assert_eq!(created.priority, TodoPriority::High);

        let snoozed = store.snooze(&created.id, Some(10), now).unwrap();
        assert!(snoozed.snoozed_until.is_some());
        assert_eq!(snoozed.version, 2);

        store.delete(&created.id, now).unwrap();
        assert!(store.active_items().is_empty());

        let restored = store.restore(&created.id).unwrap();
        assert_eq!(restored.deleted_at, None);
        assert_eq!(store.active_items().len(), 1);

        let reloaded = TaskStore::load_at(dir.clone());
        assert_eq!(reloaded.active_items().len(), 1);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn completing_recurring_task_schedules_next_occurrence_once() {
        let dir = temp_dir("recur");
        let now = crate::tasks::model::utc_ms_from_local(2026, 11, 14, 10, 0, TODO_TIME_ZONE);
        let mut store = TaskStore::load_at(dir.clone());
        let first = store
            .create(
                CreateTaskInput {
                    text: "Tomar água".into(),
                    due: None,
                    due_date: Some("2026-11-14".into()),
                    due_time: Some("09:00".into()),
                    time_zone: None,
                    alert_minutes: Some(20),
                    priority: None,
                    tags: Vec::new(),
                    subtasks: vec!["Copo cheio".into()],
                    recurrence: Some(TodoRecurrence {
                        frequency: TodoRepeatFrequency::Daily,
                        weekdays: Vec::new(),
                        day_of_month: None,
                    }),
                    source: None,
                },
                now,
            )
            .unwrap();

        let outcome = store.toggle_done(&first.id, Some(true), now).unwrap();
        assert!(outcome.item.done);
        let next = outcome.next_occurrence.expect("próxima ocorrência criada");
        assert_eq!(next.due_date.as_deref(), Some("2026-11-15"));
        assert_eq!(next.series_id, first.series_id);
        assert!(!next.done);
        assert!(!next.subtasks[0].done);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn corrupted_todo_json_is_quarantined_without_crash() {
        let dir = temp_dir("corrupt");
        fs::write(dir.join("todo.json"), b"{not valid json").unwrap();
        let store = TaskStore::load_at(dir.clone());
        assert!(store.active_items().is_empty());
        assert!(store
            .quarantined_file()
            .is_some_and(|n| n.starts_with("todo.corrupted.")));
        let _ = fs::remove_dir_all(dir);
    }

    fn leftovers(dir: &Path) -> Vec<String> {
        fs::read_dir(dir)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().to_string())
            .filter(|n| n.contains(".tmp."))
            .collect()
    }

    #[test]
    fn write_atomic_replaces_existing_file_and_leaves_no_temp() {
        let dir = temp_dir("atomic-ok");
        let path = dir.join("todo.json");
        write_atomic(&path, b"v1").unwrap();
        write_atomic(&path, b"v2").unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"v2");
        assert!(leftovers(&dir).is_empty());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn disk_full_while_writing_keeps_previous_version_and_cleans_temp() {
        let dir = temp_dir("atomic-full");
        let path = dir.join("todo.json");
        write_atomic(&path, b"anterior").unwrap();
        // Disco cheio simulado: escreve só uma parte e falha.
        let err = write_atomic_with(
            &path,
            b"novo conteudo grande",
            |tmp, bytes| {
                fs::write(tmp, &bytes[..4])?;
                Err(std::io::Error::new(
                    std::io::ErrorKind::StorageFull,
                    "disco cheio",
                ))
            },
            |from, to| fs::rename(from, to),
        )
        .unwrap_err();
        assert!(err.contains("disco cheio"));
        assert_eq!(fs::read(&path).unwrap(), b"anterior");
        assert!(leftovers(&dir).is_empty());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn denied_swap_keeps_previous_version_and_cleans_temp() {
        let dir = temp_dir("atomic-denied");
        let path = dir.join("sync.json");
        write_atomic(&path, b"anterior").unwrap();
        let err = write_atomic_with(&path, b"novo", write_synced, |_, _| {
            Err(std::io::Error::new(
                std::io::ErrorKind::PermissionDenied,
                "negado",
            ))
        })
        .unwrap_err();
        assert!(err.contains("negado"));
        // O destino nunca é apagado antes da troca.
        assert_eq!(fs::read(&path).unwrap(), b"anterior");
        assert!(leftovers(&dir).is_empty());
        let _ = fs::remove_dir_all(dir);
    }

    #[cfg(windows)]
    #[test]
    fn failed_save_rolls_back_memory_and_keeps_file_readable() {
        let dir = temp_dir("rollback");
        let now = 1_794_668_400_000;
        let new_task = |text: &str, recurrence| CreateTaskInput {
            text: text.into(),
            due: None,
            due_date: Some("2026-11-15".into()),
            due_time: None,
            time_zone: None,
            alert_minutes: None,
            priority: None,
            tags: Vec::new(),
            subtasks: vec![],
            recurrence,
            source: None,
        };
        let mut store = TaskStore::load_at(dir.clone());
        let a = store.create(new_task("A", None), now).unwrap();
        let rec = TodoRecurrence {
            frequency: TodoRepeatFrequency::Daily,
            weekdays: vec![],
            day_of_month: None,
        };
        let r = store.create(new_task("R", Some(rec)), now).unwrap();

        // Arquivo somente leitura: a troca é recusada pelo sistema.
        let path = dir.join("todo.json");
        let mut perms = fs::metadata(&path).unwrap().permissions();
        perms.set_readonly(true);
        fs::set_permissions(&path, perms).unwrap();

        assert!(store.create(new_task("B", None), now).is_err());
        assert!(store.toggle_done(&r.id, Some(true), now).is_err());
        assert!(store.toggle_done(&a.id, Some(true), now).is_err());
        // Memória igual ao disco: nada de B, nada de próxima ocorrência, A e R abertas.
        let active = store.active_items();
        assert_eq!(active.len(), 2);
        assert!(active.iter().all(|i| !i.done));
        assert!(leftovers(&dir).is_empty());

        // Novo arranque lê a lista anterior inteira, não uma lista vazia.
        let reloaded = TaskStore::load_at(dir.clone());
        assert_eq!(reloaded.active_items().len(), 2);

        // Depois que o problema passa, a mesma operação conclui uma vez.
        let mut perms = fs::metadata(&path).unwrap().permissions();
        #[allow(clippy::permissions_set_readonly_false)]
        perms.set_readonly(false);
        fs::set_permissions(&path, perms).unwrap();
        store.create(new_task("B", None), now).unwrap();
        assert_eq!(TaskStore::load_at(dir.clone()).active_items().len(), 3);
        let _ = fs::remove_dir_all(dir);
    }

    fn sample_remote_item(id: &str, text: &str, version: u32) -> TodoItem {
        TodoItem {
            id: id.into(),
            text: text.into(),
            due: String::new(),
            due_date: Some("2026-11-20".into()),
            due_time: Some("10:00".into()),
            time_zone: TODO_TIME_ZONE.into(),
            alert_minutes: 20,
            priority: TodoPriority::Normal,
            tags: Vec::new(),
            subtasks: Vec::new(),
            recurrence: None,
            series_id: None,
            done: false,
            created_at: "2026-11-14T10:00:00Z".into(),
            done_at: None,
            snoozed_until: None,
            source: None,
            source_stale: false,
            original_due_date: None,
            rollover_count: 0,
            last_rollover_at: None,
            version,
            deleted_at: None,
        }
    }

    #[test]
    fn todo_envelope_ref_matches_todo_envelope_json_bytes() {
        let dir = temp_dir("envelope-ref");
        let mut store = TaskStore::load_at(dir.clone());
        let item_a = sample_remote_item("a", "Tarefa A", 1);
        let item_b = sample_remote_item("b", "Tarefa B", 2);
        store.upsert_remote(item_a.clone()).unwrap();
        store.upsert_remote(item_b.clone()).unwrap();

        let owned = TodoEnvelope {
            schema_version: TODO_SCHEMA_VERSION,
            items: vec![item_a, item_b],
        };
        let borrowed = TodoEnvelopeRef {
            schema_version: TODO_SCHEMA_VERSION,
            items: store.all_items(),
        };
        let owned_bytes = serde_json::to_vec_pretty(&owned).unwrap();
        let borrowed_bytes = serde_json::to_vec_pretty(&borrowed).unwrap();
        assert_eq!(borrowed_bytes, owned_bytes);
        assert_eq!(fs::read(dir.join("todo.json")).unwrap(), owned_bytes);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn stage_remote_upsert_and_persist_staged_writes_once_and_rolls_back_on_error() {
        let dir = temp_dir("staged-batch");
        let mut store = TaskStore::load_at(dir.clone());
        assert_eq!(store.persist_count(), 0);

        // Stage two inserts and one in-place update without writing to disk.
        let idx_a = store.stage_remote_upsert(None, sample_remote_item("a", "A v1", 1));
        let idx_b = store.stage_remote_upsert(None, sample_remote_item("b", "B v1", 1));
        let idx_a2 = store.stage_remote_upsert(Some(idx_a), sample_remote_item("a", "A v2", 2));
        assert_eq!(idx_a, idx_a2);
        assert_eq!(idx_b, 1);
        assert_eq!(store.persist_count(), 0);
        assert!(!dir.join("todo.json").exists());

        // Flush once and verify disk and memory match.
        store.persist_staged().unwrap();
        assert_eq!(store.persist_count(), 1);
        let reloaded = TaskStore::load_at(dir.clone());
        assert_eq!(reloaded.all_items().len(), 2);
        assert_eq!(reloaded.find_any("a").unwrap().text, "A v2");
        assert_eq!(reloaded.find_any("b").unwrap().text, "B v1");

        // Force a cross-platform rename error by replacing todo.json with a non-empty directory.
        let todo_path = dir.join("todo.json");
        fs::remove_file(&todo_path).unwrap();
        fs::create_dir(&todo_path).unwrap();
        fs::write(todo_path.join("block"), b"x").unwrap();

        store.stage_remote_upsert(None, sample_remote_item("c", "C v1", 1));
        store.stage_remote_upsert(Some(idx_b), sample_remote_item("b", "B v2", 2));
        assert!(store.persist_staged().is_err());

        // Memory rolled back to last committed state (a v2, b v1; no c).
        assert_eq!(store.all_items().len(), 2);
        assert!(store.find_any("c").is_none());
        assert_eq!(store.find_any("b").unwrap().text, "B v1");
        assert!(leftovers(&dir).is_empty());

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn bulk_reschedule_delete_restore_and_undo_complete_persist_once() {
        let dir = temp_dir("bulk-atomic");
        let now = crate::tasks::model::utc_ms_from_local(2026, 11, 14, 10, 0, TODO_TIME_ZONE);
        let mut store = TaskStore::load_at(dir.clone());
        let t1 = store
            .create(
                CreateTaskInput {
                    text: "Atrasada 1".into(),
                    due: None,
                    due_date: Some("2026-11-10".into()),
                    due_time: Some("09:00".into()),
                    time_zone: None,
                    alert_minutes: None,
                    priority: None,
                    tags: Vec::new(),
                    subtasks: vec![],
                    recurrence: None,
                    source: None,
                },
                now,
            )
            .unwrap();
        let t2 = store
            .create(
                CreateTaskInput {
                    text: "Atrasada 2".into(),
                    due: None,
                    due_date: Some("2026-11-11".into()),
                    due_time: None,
                    time_zone: None,
                    alert_minutes: None,
                    priority: None,
                    tags: Vec::new(),
                    subtasks: vec![],
                    recurrence: Some(TodoRecurrence {
                        frequency: TodoRepeatFrequency::Daily,
                        weekdays: vec![],
                        day_of_month: None,
                    }),
                    source: None,
                },
                now,
            )
            .unwrap();
        let before_reschedule = store.persist_count();

        let rescheduled = store
            .bulk_reschedule(vec![
                BulkRescheduleEntry {
                    id: t1.id.clone(),
                    due_date: Some("2026-11-14".into()),
                    due_time: None,
                    clear_snooze: true,
                },
                BulkRescheduleEntry {
                    id: t2.id.clone(),
                    due_date: Some("2026-11-14".into()),
                    due_time: None,
                    clear_snooze: true,
                },
            ])
            .unwrap();
        assert_eq!(rescheduled.len(), 2);
        assert_eq!(store.persist_count(), before_reschedule + 1);
        assert_eq!(
            store.get(&t1.id).unwrap().due_date.as_deref(),
            Some("2026-11-14")
        );
        assert_eq!(
            store.get(&t1.id).unwrap().due_time.as_deref(),
            Some("09:00")
        );

        // Complete recurring task t2, then undo atomically.
        let outcome = store.toggle_done(&t2.id, Some(true), now).unwrap();
        let next = outcome.next_occurrence.expect("spawned occurrence");
        let before_undo = store.persist_count();
        let undone = store
            .undo_complete(&t2.id, Some(&next.id), now + 1000)
            .unwrap();
        assert_eq!(store.persist_count(), before_undo + 1);
        assert!(!undone.item.done);
        assert!(undone.removed_occurrence.is_some());
        assert!(store.get(&next.id).is_none());

        // Bulk delete and bulk restore each persist once.
        let before_del = store.persist_count();
        let deleted = store
            .bulk_delete(&[t1.id.clone(), t2.id.clone()], now + 2000)
            .unwrap();
        assert_eq!(deleted.len(), 2);
        assert_eq!(store.persist_count(), before_del + 1);
        assert!(store.active_items().is_empty());

        let before_rest = store.persist_count();
        let restored = store.bulk_restore(&[t1.id.clone(), t2.id.clone()]).unwrap();
        assert_eq!(restored.len(), 2);
        assert_eq!(store.persist_count(), before_rest + 1);
        assert_eq!(store.active_items().len(), 2);

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn rollover_tracking_increments_on_forward_postponement_and_reverts_on_restore() {
        let dir = temp_dir("rollover-tracking");
        let mut store = TaskStore::load_at(dir.clone());
        let now = utc_ms_from_local(2026, 12, 10, 10, 0, TODO_TIME_ZONE);
        let created = store
            .create(
                CreateTaskInput {
                    text: "Enviar proposta".into(),
                    due: None,
                    due_date: Some("2026-12-10".into()),
                    due_time: Some("15:00".into()),
                    time_zone: None,
                    alert_minutes: None,
                    priority: None,
                    tags: Vec::new(),
                    subtasks: Vec::new(),
                    recurrence: None,
                    source: None,
                },
                now,
            )
            .unwrap();
        assert_eq!(created.original_due_date, None);
        assert_eq!(created.rollover_count, 0);

        let moved = store
            .update(UpdateTaskInput {
                id: created.id.clone(),
                text: None,
                due: None,
                due_date: Some(Some("2026-12-11".into())),
                due_time: None,
                time_zone: None,
                alert_minutes: None,
                priority: None,
                tags: None,
                recurrence: None,
                clear_snooze: true,
                restore_rollover: None,
            })
            .unwrap();
        assert_eq!(moved.original_due_date.as_deref(), Some("2026-12-10"));
        assert_eq!(moved.rollover_count, 1);
        assert!(moved.last_rollover_at.is_some());

        let reverted = store
            .update(UpdateTaskInput {
                id: created.id.clone(),
                text: None,
                due: None,
                due_date: Some(Some("2026-12-10".into())),
                due_time: None,
                time_zone: None,
                alert_minutes: None,
                priority: None,
                tags: None,
                recurrence: None,
                clear_snooze: false,
                restore_rollover: Some(RolloverSnapshot {
                    original_due_date: None,
                    rollover_count: 0,
                    last_rollover_at: None,
                }),
            })
            .unwrap();
        assert_eq!(reverted.original_due_date, None);
        assert_eq!(reverted.rollover_count, 0);
        assert_eq!(reverted.last_rollover_at, None);

        // Backward-compatible JSON without rollover fields deserializes cleanly.
        let legacy: TodoItem = serde_json::from_str(
            r#"{"id":"legacy-1","text":"Legado","due":"","created_at":"2026-12-01T10:00:00Z"}"#,
        )
        .unwrap();
        assert_eq!(legacy.original_due_date, None);
        assert_eq!(legacy.rollover_count, 0);
        assert_eq!(legacy.last_rollover_at, None);

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn update_task_input_json_null_clears_due_time_while_omitted_preserves_it() {
        let dir = temp_dir("clear-due-time");
        let mut store = TaskStore::load_at(dir.clone());
        let created = store
            .create(
                CreateTaskInput {
                    text: "PONTE 5".into(),
                    due: None,
                    due_date: Some("2026-12-28".into()),
                    due_time: Some("14:30".into()),
                    time_zone: None,
                    alert_minutes: Some(20),
                    priority: None,
                    tags: vec![],
                    subtasks: vec![],
                    recurrence: None,
                    source: None,
                },
                1_767_000_000_000,
            )
            .unwrap();

        // Omitting due_time keeps existing value.
        let omit_input: UpdateTaskInput = serde_json::from_str(&format!(
            r#"{{"id":"{}","text":"PONTE 5 edit"}}"#,
            created.id
        ))
        .unwrap();
        assert_eq!(omit_input.due_time, None);
        let kept = store.update(omit_input).unwrap();
        assert_eq!(kept.due_time.as_deref(), Some("14:30"));

        // Explicit JSON null clears due_time.
        let clear_input: UpdateTaskInput =
            serde_json::from_str(&format!(r#"{{"id":"{}","due_time":null}}"#, created.id)).unwrap();
        assert_eq!(clear_input.due_time, Some(None));
        let cleared = store.update(clear_input).unwrap();
        assert_eq!(cleared.due_time, None);

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn guardar_ilegivel_renomeia_com_sufixo_e_preserva_o_conteudo() {
        let dir = temp_dir("ilegivel");
        let path = dir.join("exemplo.json");
        fs::write(&path, b"conteudo original").unwrap();
        guardar_ilegivel(&path);
        assert!(!path.exists());
        let achados = leftovers_com(&dir, "exemplo.json.ilegivel-");
        assert_eq!(achados.len(), 1);
        assert_eq!(
            fs::read(dir.join(&achados[0])).unwrap(),
            b"conteudo original"
        );
        // Sem arquivo, não faz nada.
        guardar_ilegivel(&path);
        assert_eq!(leftovers_com(&dir, "exemplo.json.ilegivel-").len(), 1);
        let _ = fs::remove_dir_all(dir);
    }

    fn leftovers_com(dir: &Path, prefixo: &str) -> Vec<String> {
        fs::read_dir(dir)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().to_string())
            .filter(|n| n.starts_with(prefixo))
            .collect()
    }
}
