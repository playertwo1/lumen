// The Notetaker: records a call (your microphone, and what the computer plays
// for the other people), shows a live transcript, then writes the whole
// transcript person by person with Whisper and the diarizer, and a summary
// with the to-dos. Port of NoteTaker.swift for Windows and Linux.
//
// Everything is stored in the app's folder (Notes/<id>/note.json); the audio is
// deleted once the transcript is written. No bot joins the call: the other
// people should be told it is recorded.

pub mod builder;
pub mod default_personas;
#[cfg(windows)]
mod export;
pub mod import;
pub mod personas;
pub mod proactive_cues;
pub mod templates;
pub mod wikilinks;

use crate::sync_ext::LockExt;
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::flow::{pill, store::SummaryEngine};
use crate::i18n::{t, tf};
use crate::speech::{self, audio, DictationProfile};
use crate::text_fold::{fold_pt_char, fold_pt_search, fold_pt_trimmed, is_combining_diacritic};
use builder::{Line, Speaker, TimedWord, Todo};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    Recording,
    Processing,
    Ready,
    Failed,
}

/// Estado de revisão da nota (Revisar / Manter / Arquivar). Separado do `Status`
/// técnico da gravação. Notas antigas (sem o campo) ficam em `None`: só aparecem em
/// "Todas" e nunca viram pendência sozinhas.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Review {
    #[default]
    None,
    Pending,
    Kept,
    Archived,
}

/// Ação explícita sobre o estado de revisão.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReviewAction {
    Send,
    Keep,
    Archive,
    Restore,
}

impl ReviewAction {
    fn parse(s: &str) -> Result<Self, String> {
        match s {
            "send" => Ok(Self::Send),
            "keep" => Ok(Self::Keep),
            "archive" => Ok(Self::Archive),
            "restore" => Ok(Self::Restore),
            _ => Err("Ação de revisão desconhecida.".into()),
        }
    }
}

/// Aplica a ação a uma nota. Nota gravando/processando não muda de estado.
fn apply_review(note: &mut Note, action: ReviewAction) -> Result<(), String> {
    if matches!(note.status, Status::Recording | Status::Processing) {
        return Err("Espere a nota terminar de ser gravada e transcrita.".into());
    }
    note.review = match (action, note.review) {
        (ReviewAction::Send, _) => Review::Pending,
        (ReviewAction::Keep, _) => Review::Kept,
        (ReviewAction::Archive, _) => Review::Archived,
        // Restaurar devolve a nota para "Todas" (mantida), não para Revisar.
        (ReviewAction::Restore, Review::Archived) => Review::Kept,
        (ReviewAction::Restore, other) => other,
    };
    Ok(())
}

/// A call noted by the Notetaker.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Note {
    pub id: String,
    pub title: String,
    /// Set once you rename the note: the summary then keeps your title.
    #[serde(default)]
    pub title_edited: bool,
    /// Milliseconds since 1970.
    pub start: u64,
    #[serde(default)]
    pub end: Option<u64>,
    /// The app in front when the recording started ("Teams", "Firefox").
    #[serde(default)]
    pub app: Option<String>,
    pub status: Status,
    #[serde(default)]
    pub speakers: Vec<Speaker>,
    #[serde(default)]
    pub lines: Vec<Line>,
    #[serde(default)]
    pub summary: Option<String>,
    #[serde(default)]
    pub key_points: Vec<String>,
    #[serde(default)]
    pub todos: Vec<Todo>,
    #[serde(default)]
    pub error: Option<String>,
    /// The start written out in local time ("2026-10-14 22:31"), for the Markdown.
    #[serde(default)]
    pub start_local: String,
    #[serde(default)]
    pub comments: Vec<personas::NoteComment>,
    #[serde(default)]
    pub comment_hash: Option<String>,
    /// Revisar / Manter / Arquivar. Só local: não entra no envelope de sync.
    #[serde(default)]
    pub review: Review,
    /// De onde a nota veio: "text", "voice", "meeting" ou "import". Ausente em notas antigas.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub origin: Option<String>,
    /// Tags extraídas de frontmatter YAML ou atribuídas à nota. Ausente em notas antigas.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tags: Vec<String>,
    /// Tarefa criada a partir da nota inteira (chave de idempotência).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub task_id: Option<String>,
    /// True quando o usuário editou manualmente o resumo, pontos principais ou ações.
    #[serde(default)]
    pub summary_edited: bool,
    /// ID do último modelo de resumo usado nesta nota.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub template_id: Option<String>,
    /// Aviso não-bloqueante de captura (ex.: fallback de áudio do sistema).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub audio_notice: Option<String>,
    /// IDs das notas vinculadas manualmente. Só local: não entra no envelope de sync.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub linked_note_ids: Vec<String>,
    /// Timestamp (ms desde 1970) em que a nota foi movida para a Lixeira. Só local.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deleted_at: Option<u64>,
}

/// One side of the call being written to disk, with what the live transcript
/// has not taken yet.
struct Channel {
    writer: Option<audio::WavWriter>,
    /// Samples since the last live chunk.
    live: Vec<f32>,
    /// Where `live` starts, in samples from the start of the recording.
    live_start: usize,
    total: usize,
}

impl Channel {
    fn new(path: &std::path::Path) -> std::io::Result<Channel> {
        Ok(Channel {
            writer: Some(audio::WavWriter::create(path)?),
            live: Vec::new(),
            live_start: 0,
            total: 0,
        })
    }

    fn push(&mut self, samples: &[f32]) {
        if let Some(w) = self.writer.as_mut() {
            let _ = w.write(samples);
        }
        self.live.extend_from_slice(samples);
        self.total += samples.len();
    }

    /// A stretch ending on a pause (or a long one) for the live transcript.
    fn take_chunk(&mut self) -> Option<(f64, Vec<f32>)> {
        let rate = speech::SAMPLE_RATE as usize;
        if self.live.len() < rate * 3 / 2 {
            return None;
        }
        let tail = &self.live[self.live.len().saturating_sub(rate / 2)..];
        let quiet = tail.iter().fold(0.0f32, |m, &s| m.max(s.abs())) < 0.01;
        if !quiet && self.live.len() < rate * 12 {
            return None;
        }
        let start = self.live_start as f64 / rate as f64;
        let chunk = std::mem::take(&mut self.live);
        self.live_start = self.total;
        let peak = chunk.iter().fold(0.0f32, |m, &s| m.max(s.abs()));
        if peak < 0.01 {
            return None;
        }
        Some((start, chunk))
    }

    fn close(&mut self) {
        if let Some(w) = self.writer.take() {
            let _ = w.finish();
        }
    }
}

struct Recording {
    id: String,
    mic: audio::Capture,
    system: Option<audio::Capture>,
    mic_channel: Arc<Mutex<Channel>>,
    system_channel: Option<Arc<Mutex<Channel>>>,
    stop_live: Arc<AtomicBool>,
}

pub struct NoteTaker {
    notes: Mutex<Vec<Note>>,
    trashed: Mutex<Vec<Note>>,
    recording: Mutex<Option<Recording>>,
    /// Notes whose transcript, summary or persona comments are being written (ref-counted per note ID).
    working: Mutex<HashMap<String, usize>>,
    /// Notas em geração de comentários de personas (evita corrida/duplicação).
    commenting: Mutex<HashSet<String>>,
    starting: AtomicBool,
}

/// RAII guard for active background work on a note. Tracks concurrent operations by reference
/// count so finishing one operation never clears another, and always decrements on drop/unwind.
struct WorkingGuard<'a> {
    map: &'a Mutex<HashMap<String, usize>>,
    id: String,
}

impl<'a> WorkingGuard<'a> {
    fn acquire(map: &'a Mutex<HashMap<String, usize>>, id: &str) -> Self {
        let mut guard = map.lock_or_recover();
        *guard.entry(id.to_string()).or_insert(0) += 1;
        Self {
            map,
            id: id.to_string(),
        }
    }

    fn try_acquire_exclusive(map: &'a Mutex<HashMap<String, usize>>, id: &str) -> Option<Self> {
        let mut guard = map.lock_or_recover();
        if guard.contains_key(id) {
            return None;
        }
        guard.insert(id.to_string(), 1);
        Some(Self {
            map,
            id: id.to_string(),
        })
    }
}

impl Drop for WorkingGuard<'_> {
    fn drop(&mut self) {
        let mut guard = self.map.lock_or_recover();
        if let Some(count) = guard.get_mut(&self.id) {
            if *count <= 1 {
                guard.remove(&self.id);
            } else {
                *count -= 1;
            }
        }
    }
}

fn working_ids(map: &HashMap<String, usize>) -> Vec<String> {
    let mut ids: Vec<String> = map
        .iter()
        .filter(|&(_, count)| *count > 0)
        .map(|(id, _)| id.clone())
        .collect();
    ids.sort();
    ids
}

const TRASH_DIR_NAME: &str = ".trash";
const TRASH_RETENTION_MS: u64 = 30 * 24 * 60 * 60 * 1000;

pub fn folder() -> PathBuf {
    crate::settings::local_dir().join("Notes")
}

fn note_dir(id: &str) -> PathBuf {
    folder().join(id)
}

fn trash_folder_in(notes_root: &std::path::Path) -> PathBuf {
    notes_root.join(TRASH_DIR_NAME)
}

fn trash_folder() -> PathBuf {
    trash_folder_in(&folder())
}

fn is_valid_note_id(id: &str) -> bool {
    !id.is_empty()
        && id != "."
        && id != ".."
        && !id.contains('/')
        && !id.contains('\\')
        && !id.starts_with('.')
}

fn copy_dir_recursive(src: &std::path::Path, dst: &std::path::Path) -> std::io::Result<()> {
    crate::platform::ensure_private_dir(dst)?;
    for entry in std::fs::read_dir(src)? {
        let entry = entry?;
        let src_path = entry.path();
        let dst_path = dst.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_dir_recursive(&src_path, &dst_path)?;
        } else {
            std::fs::copy(&src_path, &dst_path)?;
        }
    }
    Ok(())
}

fn move_dir(src: &std::path::Path, dst: &std::path::Path, overwrite: bool) -> Result<(), String> {
    if !src.exists() {
        return Ok(());
    }
    if let Some(parent) = dst.parent() {
        crate::platform::ensure_private_dir(parent).map_err(|e| e.to_string())?;
    }
    if dst.exists() {
        if !overwrite {
            return Err("Já existe uma pasta de destino com este identificador.".into());
        }
        std::fs::remove_dir_all(dst).map_err(|e| e.to_string())?;
    }
    match std::fs::rename(src, dst) {
        Ok(()) => Ok(()),
        Err(_) => {
            if let Err(err) = copy_dir_recursive(src, dst) {
                let _ = std::fs::remove_dir_all(dst);
                return Err(err.to_string());
            }
            // Tirar a nota primeiro: sem note.json a pasta de origem deixa de ser nota.
            // Se isso falhar, src segue intacto e dst (cópia) é descartado.
            if let Err(err) = std::fs::remove_file(src.join("note.json")) {
                if err.kind() != std::io::ErrorKind::NotFound {
                    let _ = std::fs::remove_dir_all(dst);
                    return Err(err.to_string());
                }
            }
            // Daqui em diante dst é a única cópia completa: nunca é apagado.
            if let Err(err) = std::fs::remove_dir_all(src) {
                crate::log::line(format!("Sobra de pasta de nota não removida ({err})."));
            }
            Ok(())
        }
    }
}

/// Há um note.json (ou não se sabe se há): a pasta é uma nota e não pode ser tocada.
fn tem_note_json(dir: &std::path::Path) -> bool {
    !matches!(
        std::fs::metadata(dir.join("note.json")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound
    )
}

/// Remove `notes_root/<id>` só se é sobra sem note.json (melhor esforço).
fn remover_sobra_sem_nota(notes_root: &std::path::Path, id: &str) {
    let dir = notes_root.join(id);
    if is_valid_note_id(id) && dir.is_dir() && !tem_note_json(&dir) {
        let _ = std::fs::remove_dir_all(dir);
    }
}

/// Uma nota ativa com este id ainda está no disco: a cópia da Lixeira não é a única.
fn nota_ativa_no_disco(notes_root: &std::path::Path, id: &str) -> bool {
    is_valid_note_id(id) && tem_note_json(&notes_root.join(id))
}

fn is_hidden_entry(entry: &std::fs::DirEntry) -> bool {
    entry
        .file_name()
        .to_str()
        .is_some_and(|name| name.starts_with('.'))
}

fn load_active_notes_from_dir(notes_root: &std::path::Path) -> Vec<Note> {
    let mut loaded: Vec<Note> = Vec::new();
    let Ok(entries) = std::fs::read_dir(notes_root) else {
        return loaded;
    };
    for entry in entries.flatten() {
        if is_hidden_entry(&entry) {
            continue;
        }
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let Ok(text) = std::fs::read_to_string(path.join("note.json")) else {
            continue;
        };
        let Ok(mut note) = serde_json::from_str::<Note>(&text) else {
            continue;
        };
        if note.deleted_at.is_some() {
            note.deleted_at = None;
            let _ = persist_note(&path, &note);
        }
        loaded.push(note);
    }
    loaded
}

struct TrashLoad {
    trashed: Vec<Note>,
    expired_ids: Vec<String>,
}

fn load_trash_from_dir(trash_root: &std::path::Path, now: u64) -> TrashLoad {
    let mut loaded: Vec<Note> = Vec::new();
    let mut expired_ids: Vec<String> = Vec::new();
    let Ok(entries) = std::fs::read_dir(trash_root) else {
        return TrashLoad {
            trashed: loaded,
            expired_ids,
        };
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let Ok(text) = std::fs::read_to_string(path.join("note.json")) else {
            continue;
        };
        let Ok(mut note) = serde_json::from_str::<Note>(&text) else {
            continue;
        };
        let deleted_at = match note.deleted_at {
            Some(ts) => ts,
            None => {
                note.deleted_at = Some(now);
                let _ = persist_note(&path, &note);
                now
            }
        };
        if now.saturating_sub(deleted_at) >= TRASH_RETENTION_MS {
            if std::fs::remove_dir_all(&path).is_ok() {
                let ativa = match trash_root.parent() {
                    Some(root) => nota_ativa_no_disco(root, &note.id),
                    None => true,
                };
                if !ativa {
                    expired_ids.push(note.id);
                }
            }
            continue;
        }
        note.deleted_at = Some(deleted_at);
        loaded.push(note);
    }
    loaded.sort_by(|a, b| {
        b.deleted_at
            .unwrap_or(0)
            .cmp(&a.deleted_at.unwrap_or(0))
            .then_with(|| b.start.cmp(&a.start))
    });
    TrashLoad {
        trashed: loaded,
        expired_ids,
    }
}

/// J10.8: as notas mais recentes que podem ir anexadas ao chat (id, título, tamanho do texto).
pub fn recentes_para_anexo(app: &AppHandle, n: usize) -> Vec<(String, String, usize)> {
    let Some(taker) = get(app) else {
        return Vec::new();
    };
    let mut notas = taker.notes.lock_or_recover().clone();
    notas.sort_by_key(|a| std::cmp::Reverse(a.start));
    notas
        .iter()
        .filter(|n| n.status == Status::Ready)
        .take(n)
        .map(|n| (n.id.clone(), n.title.clone(), markdown(n).chars().count()))
        .collect()
}

/// J10.8: a nota como texto para o anexo (título e Markdown).
pub fn para_anexo(app: &AppHandle, id: &str) -> Option<(String, String)> {
    let taker = get(app)?;
    let notas = taker.notes.lock_or_recover();
    notas
        .iter()
        .find(|n| n.id == id)
        .map(|n| (n.title.clone(), markdown(n)))
}

/// Busca local e somente leitura nas notas em memória (por título, resumo, pontos ou falas).
pub fn buscar_titulos_em_notas(notes: &[Note], query: &str, limite: usize) -> Vec<String> {
    let needle = crate::voice_control::normalize_utterance(query);
    if needle.is_empty() || limite == 0 {
        return Vec::new();
    }
    let mut ordenadas: Vec<&Note> = notes.iter().collect();
    ordenadas.sort_by_key(|n| std::cmp::Reverse(n.start));
    ordenadas
        .into_iter()
        .filter(|n| {
            crate::voice_control::normalize_utterance(&n.title).contains(&needle)
                || n.summary
                    .as_deref()
                    .is_some_and(|s| crate::voice_control::normalize_utterance(s).contains(&needle))
                || n.key_points
                    .iter()
                    .any(|p| crate::voice_control::normalize_utterance(p).contains(&needle))
                || n.lines
                    .iter()
                    .any(|l| crate::voice_control::normalize_utterance(&l.text).contains(&needle))
        })
        .take(limite)
        .map(|n| n.title.clone())
        .collect()
}

/// Busca notas locais pelo termo pedido por voz, sem rede nem LLM.
pub fn buscar_locais(app: &AppHandle, query: &str, limite: usize) -> Vec<String> {
    let Some(taker) = get(app) else {
        return Vec::new();
    };
    let notas = taker.notes.lock_or_recover();
    buscar_titulos_em_notas(&notas, query, limite)
}

fn get(app: &AppHandle) -> Option<Arc<NoteTaker>> {
    app.try_state::<Arc<NoteTaker>>().map(|s| s.inner().clone())
}

pub fn is_recording(app: &AppHandle) -> bool {
    get(app).is_some_and(|n| n.recording.lock_or_recover().is_some())
}

pub fn ensure_idle_for_restore(app: &AppHandle) -> Result<(), String> {
    let Some(taker) = get(app) else {
        return Ok(());
    };
    if taker.recording.lock_or_recover().is_some() {
        return Err(
            "Não é possível restaurar notas enquanto uma gravação está em andamento.".into(),
        );
    }
    if !taker.working.lock_or_recover().is_empty() {
        return Err(
            "Não é possível restaurar notas enquanto uma transcrição ou resumo está em andamento."
                .into(),
        );
    }
    Ok(())
}

pub fn reload_from_disk(app: &AppHandle) -> Result<(), String> {
    ensure_idle_for_restore(app)?;
    let Some(taker) = get(app) else {
        return Ok(());
    };
    let mut loaded = load_active_notes_from_dir(&folder());
    loaded.sort_by_key(|a| std::cmp::Reverse(a.start));
    let TrashLoad {
        trashed,
        expired_ids,
    } = load_trash_from_dir(&trash_folder(), now_ms());
    *taker.notes.lock_or_recover() = loaded;
    *taker.trashed.lock_or_recover() = trashed;
    for id in expired_ids {
        crate::tasks::sync_hook_note_deleted(app, &id);
    }
    let _ = app.emit_to(crate::HUB_LABEL, "notes-changed", "");
    Ok(())
}

/// Snapshot somente-leitura das notas em memória (libera a trava imediatamente).
pub fn snapshot_all_notes(app: &AppHandle) -> Vec<Note> {
    get(app)
        .map(|taker| taker.notes.lock_or_recover().clone())
        .unwrap_or_default()
}

/// Mudança recebida do celular que o sync já gravou no `note.json`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RemoteNoteOp {
    AddComment {
        note_id: String,
        comment: personas::NoteComment,
    },
    DeleteComment {
        note_id: String,
        comment_id: String,
    },
    RenamePersona {
        old_id: String,
        new_id: String,
    },
}

/// Repete as mudanças nas notas em memória e devolve os índices a gravar. A nota visada volta
/// ao disco mesmo sem diferença: uma edição local simultânea pode ter gravado a versão antiga.
fn merge_remote_ops(notes: &mut [Note], ops: &[RemoteNoteOp]) -> HashSet<usize> {
    let mut touched = HashSet::new();
    for op in ops {
        match op {
            RemoteNoteOp::AddComment { note_id, comment } => {
                if let Some(i) = notes.iter().position(|n| n.id == *note_id) {
                    if !notes[i].comments.iter().any(|c| c.id == comment.id) {
                        notes[i].comments.push(comment.clone());
                    }
                    touched.insert(i);
                }
            }
            RemoteNoteOp::DeleteComment {
                note_id,
                comment_id,
            } => {
                if let Some(i) = notes.iter().position(|n| n.id == *note_id) {
                    notes[i].comments.retain(|c| c.id != *comment_id);
                    touched.insert(i);
                }
            }
            RemoteNoteOp::RenamePersona { old_id, new_id } => {
                for (i, note) in notes.iter_mut().enumerate() {
                    for comment in &mut note.comments {
                        if comment.character_id == *old_id {
                            comment.character_id = new_id.clone();
                            touched.insert(i);
                        }
                    }
                }
            }
        }
    }
    touched
}

/// Aplica o que o sync recebeu às notas abertas, sem reler o disco nem reenviar ao celular.
/// Chamar sem nenhuma trava de `tasks` presa (a ordem do app é `notes` -> `tasks`).
pub fn apply_remote_ops(app: &AppHandle, ops: &[RemoteNoteOp]) {
    let Some(taker) = get(app) else {
        return;
    };
    {
        let mut notes = taker.notes.lock_or_recover();
        for i in merge_remote_ops(&mut notes, ops) {
            if taker.save(&notes[i]).is_err() {
                crate::log::line("notes: could not save a synced comment");
            }
        }
        let mut trashed = taker.trashed.lock_or_recover();
        let trash_root = trash_folder_in(&folder());
        for i in merge_remote_ops(&mut trashed, ops) {
            if persist_note(&trash_root.join(&trashed[i].id), &trashed[i]).is_err() {
                crate::log::line("notes: could not save a synced comment in trash");
            }
        }
    }
    let _ = app.emit_to(crate::HUB_LABEL, "notes-changed", "");
}

fn now_ms() -> u64 {
    crate::flow::store::now_ms()
}

fn local_stamp() -> String {
    let t = crate::platform::local_time();
    format!(
        "{:04}-{:02}-{:02} {:02}:{:02}",
        t.year, t.month, t.day, t.hour, t.minute
    )
}

fn person_name(n: usize) -> String {
    tf("Person {0}", &[("0", &n.to_string())])
}

/// Grava `note.json` em `dir` de forma atômica (temporário único + troca): em
/// falha de pasta, escrita ou troca, a versão anterior continua legível.
fn persist_note(dir: &std::path::Path, note: &Note) -> Result<(), String> {
    crate::platform::ensure_private_dir(dir).map_err(|e| e.to_string())?;
    let text = serde_json::to_vec_pretty(note).map_err(|e| e.to_string())?;
    crate::tasks::store::write_atomic(&dir.join("note.json"), &text)
}

/// Aplica `f` a uma cópia da nota, grava com `save` e só então publica a cópia.
/// Se `save` falhar, a nota original fica intacta.
#[cfg(test)]
fn apply_change(
    notes: &mut [Note],
    id: &str,
    f: impl FnOnce(&mut Note),
    save: impl FnOnce(&Note) -> Result<(), String>,
) -> Result<Note, String> {
    apply_change_checked(
        notes,
        id,
        |n| {
            f(n);
            Ok(())
        },
        save,
    )
}

const TRASH_LOCKED_ERR: &str =
    "Esta nota está na Lixeira. Restaure antes de editar, vincular ou comentar.";
const TRASH_LINK_TARGET_ERR: &str = "Não é possível vincular uma nota que está na Lixeira.";

/// Extrai todos os alvos de wikilinks (`[[Nota]]`, `[[Nota|Apelido]]`) presentes
/// no resumo, pontos principais e trechos de transcrição de uma nota.
fn collect_note_wikilink_targets(note: &Note) -> Vec<String> {
    let mut targets = Vec::new();
    if let Some(summary) = note.summary.as_deref() {
        for token in wikilinks::extract_wikilinks(summary) {
            targets.push(token.target);
        }
    }
    for point in &note.key_points {
        for token in wikilinks::extract_wikilinks(point) {
            targets.push(token.target);
        }
    }
    for line in &note.lines {
        for token in wikilinks::extract_wikilinks(&line.text) {
            targets.push(token.target);
        }
    }
    targets
}

/// Sincroniza wikilinks inline da nota com `note.linked_note_ids` de forma aditiva,
/// preservando vínculos manuais criados no painel Conexões. Devolve os IDs recém-adicionados.
fn sync_note_wikilinks(note: &mut Note, all_notes: &[Note]) -> Vec<String> {
    let targets = collect_note_wikilink_targets(note);
    if targets.is_empty() {
        return Vec::new();
    }
    let mut title_to_id: HashMap<String, String> = HashMap::new();
    for candidate in all_notes {
        if candidate.id == note.id || candidate.deleted_at.is_some() {
            continue;
        }
        let key = wikilinks::normalize_wikilink_key(&candidate.title);
        if !key.is_empty() {
            title_to_id
                .entry(key)
                .or_insert_with(|| candidate.id.clone());
        }
    }
    let mut added = Vec::new();
    for target in targets {
        let key = wikilinks::normalize_wikilink_key(&target);
        if let Some(target_id) = title_to_id.get(&key) {
            if !note.linked_note_ids.iter().any(|id| id == target_id) {
                note.linked_note_ids.push(target_id.clone());
                added.push(target_id.clone());
            }
        }
    }
    added
}

/// Resolve wikilinks de um lote importado contra notas já existentes e contra o
/// próprio lote (por título normalizado ou file stem). Devolve IDs de notas
/// existentes que passaram a receber backlinks do lote.
fn resolve_import_batch_wikilinks(
    existing: &[Note],
    batch: &mut [(Note, Option<String>, Vec<String>)],
) -> Vec<String> {
    let mut key_to_id: HashMap<String, String> = HashMap::new();
    let mut existing_ids: HashSet<String> = HashSet::new();

    for note in existing {
        if note.deleted_at.is_some() {
            continue;
        }
        existing_ids.insert(note.id.clone());
        let key = wikilinks::normalize_wikilink_key(&note.title);
        if !key.is_empty() {
            key_to_id.entry(key).or_insert_with(|| note.id.clone());
        }
    }

    for (note, file_stem, _) in batch.iter() {
        let title_key = wikilinks::normalize_wikilink_key(&note.title);
        if !title_key.is_empty() {
            key_to_id
                .entry(title_key)
                .or_insert_with(|| note.id.clone());
        }
        if let Some(stem) = file_stem.as_deref() {
            let stem_key = wikilinks::normalize_wikilink_key(stem);
            if !stem_key.is_empty() {
                key_to_id.entry(stem_key).or_insert_with(|| note.id.clone());
            }
        }
    }

    let mut touched_existing: Vec<String> = Vec::new();
    let mut seen_touched: HashSet<String> = HashSet::new();

    for (note, _, links) in batch.iter_mut() {
        for target in links.iter() {
            let key = wikilinks::normalize_wikilink_key(target);
            if let Some(target_id) = key_to_id.get(&key) {
                if target_id == &note.id {
                    continue;
                }
                if !note.linked_note_ids.iter().any(|id| id == target_id) {
                    note.linked_note_ids.push(target_id.clone());
                    if existing_ids.contains(target_id) && seen_touched.insert(target_id.clone()) {
                        touched_existing.push(target_id.clone());
                    }
                }
            }
        }
    }

    touched_existing
}

/// Como `apply_change`, mas valida e pode abortar antes de tocar no disco.
#[cfg(test)]
fn apply_change_checked(
    notes: &mut [Note],
    id: &str,
    f: impl FnOnce(&mut Note) -> Result<(), String>,
    save: impl FnOnce(&Note) -> Result<(), String>,
) -> Result<Note, String> {
    apply_change_checked_with_trash(notes, &[], id, f, save)
}

/// Como `apply_change_checked`, mas devolve erro específico quando a nota está na Lixeira.
fn apply_change_checked_with_trash(
    notes: &mut [Note],
    trashed: &[Note],
    id: &str,
    f: impl FnOnce(&mut Note) -> Result<(), String>,
    save: impl FnOnce(&Note) -> Result<(), String>,
) -> Result<Note, String> {
    let slot = match notes.iter_mut().find(|n| n.id == id) {
        Some(slot) => slot,
        None if trashed.iter().any(|n| n.id == id) => return Err(TRASH_LOCKED_ERR.to_string()),
        None => return Err("Nota não encontrada.".to_string()),
    };
    let mut draft = slot.clone();
    f(&mut draft)?;
    save(&draft)?;
    *slot = draft.clone();
    Ok(draft)
}

/// Como `apply_change_checked`, mas também sincroniza wikilinks inline da nota
/// editada contra as demais notas ativas antes de salvar.
#[cfg(test)]
fn apply_change_with_wikilink_sync(
    notes: &mut [Note],
    id: &str,
    f: impl FnOnce(&mut Note) -> Result<(), String>,
    save: impl FnOnce(&Note) -> Result<(), String>,
) -> Result<(Note, Vec<String>), String> {
    apply_change_with_wikilink_sync_with_trash(notes, &[], id, f, save)
}

/// Como `apply_change_with_wikilink_sync`, devolvendo erro específico para notas na Lixeira.
fn apply_change_with_wikilink_sync_with_trash(
    notes: &mut [Note],
    trashed: &[Note],
    id: &str,
    f: impl FnOnce(&mut Note) -> Result<(), String>,
    save: impl FnOnce(&Note) -> Result<(), String>,
) -> Result<(Note, Vec<String>), String> {
    let idx = match notes.iter().position(|n| n.id == id) {
        Some(idx) => idx,
        None if trashed.iter().any(|n| n.id == id) => return Err(TRASH_LOCKED_ERR.to_string()),
        None => return Err("Nota não encontrada.".to_string()),
    };
    let mut draft = notes[idx].clone();
    f(&mut draft)?;
    let newly_linked = sync_note_wikilinks(&mut draft, notes);
    save(&draft)?;
    notes[idx] = draft.clone();
    Ok((draft, newly_linked))
}

/// Renomeia uma nota e propaga a mudança para wikilinks `[[Old Title]]` e
/// `[[Old Title|Alias]]` no resumo, pontos principais e transcrição das outras notas.
#[cfg(test)]
fn apply_rename_note(
    notes: &mut [Note],
    id: &str,
    new_title: &str,
    save: impl FnMut(&Note) -> Result<(), String>,
) -> Result<(Note, Vec<String>), String> {
    apply_rename_note_with_trash(notes, &[], id, new_title, save)
}

/// Como `apply_rename_note`, devolvendo erro específico quando a nota está na Lixeira.
fn apply_rename_note_with_trash(
    notes: &mut [Note],
    trashed: &[Note],
    id: &str,
    new_title: &str,
    mut save: impl FnMut(&Note) -> Result<(), String>,
) -> Result<(Note, Vec<String>), String> {
    let idx = match notes.iter().position(|n| n.id == id) {
        Some(idx) => idx,
        None if trashed.iter().any(|n| n.id == id) => return Err(TRASH_LOCKED_ERR.to_string()),
        None => return Err("Nota não encontrada.".to_string()),
    };
    let old_title = notes[idx].title.clone();
    let mut renamed = notes[idx].clone();
    renamed.title = new_title.to_string();
    renamed.title_edited = true;
    save(&renamed)?;
    notes[idx] = renamed.clone();

    let mut updated_referencing_ids = Vec::new();
    if old_title.trim() != new_title.trim() && !old_title.trim().is_empty() {
        for other in notes.iter_mut() {
            if other.id == id {
                continue;
            }
            let mut draft = other.clone();
            let mut changed = false;

            if let Some(summary) = draft.summary.as_deref() {
                let (next, did_change) =
                    wikilinks::rewrite_wikilinks(summary, &old_title, new_title);
                if did_change {
                    draft.summary = Some(next);
                    changed = true;
                }
            }
            for point in &mut draft.key_points {
                let (next, did_change) = wikilinks::rewrite_wikilinks(point, &old_title, new_title);
                if did_change {
                    *point = next;
                    changed = true;
                }
            }
            for line in &mut draft.lines {
                let (next, did_change) =
                    wikilinks::rewrite_wikilinks(&line.text, &old_title, new_title);
                if did_change {
                    line.text = next;
                    changed = true;
                }
            }

            if changed {
                match save(&draft) {
                    Ok(()) => {
                        let other_id = draft.id.clone();
                        *other = draft;
                        updated_referencing_ids.push(other_id);
                    }
                    Err(err) => {
                        crate::log::line(format!(
                            "notes: could not save renamed wikilink update: {err}"
                        ));
                    }
                }
            }
        }
    }

    Ok((renamed, updated_referencing_ids))
}

/// Os WAVs só saem depois que a transcrição foi confirmada no disco.
fn discard_audio_if_saved(
    saved: Result<Note, String>,
    mic: &std::path::Path,
    system: &std::path::Path,
) -> Result<(), String> {
    saved.map_err(|e| {
        crate::log::line(format!("notes: transcript not saved, recording kept: {e}"));
        format!(
            "Não foi possível salvar a transcrição ({e}). A gravação foi mantida: tente de novo."
        )
    })?;
    let _ = std::fs::remove_file(mic);
    let _ = std::fs::remove_file(system);
    Ok(())
}

impl NoteTaker {
    fn save(&self, note: &Note) -> Result<(), String> {
        persist_note(&note_dir(&note.id), note)
    }

    fn note(&self, id: &str) -> Option<Note> {
        self.notes
            .lock_or_recover()
            .iter()
            .find(|n| n.id == id)
            .cloned()
    }

    /// Writes a change onto the note as it is now (it may have been renamed meanwhile).
    ///
    /// Só vale depois de gravar: a alteração é feita numa cópia, salva no disco
    /// e só então publicada na memória. Se salvar falhar, a nota na memória e no
    /// disco continuam na versão anterior e o erro é devolvido. O lock das notas
    /// fica preso durante a gravação, então duas alterações da mesma nota nunca
    /// competem (nem pelo mesmo temporário).
    fn try_change(
        &self,
        app: &AppHandle,
        id: &str,
        f: impl FnOnce(&mut Note),
    ) -> Result<Note, String> {
        self.try_change_checked(app, id, |n| {
            f(n);
            Ok(())
        })
    }

    fn is_trashed(&self, id: &str) -> bool {
        self.trashed.lock_or_recover().iter().any(|n| n.id == id)
    }

    fn try_change_checked(
        &self,
        app: &AppHandle,
        id: &str,
        f: impl FnOnce(&mut Note) -> Result<(), String>,
    ) -> Result<Note, String> {
        let updated = {
            let mut notes = self.notes.lock_or_recover();
            let trashed = self.trashed.lock_or_recover();
            apply_change_checked_with_trash(&mut notes, &trashed, id, f, |n| self.save(n))?
        };
        if updated.status == Status::Ready {
            crate::tasks::sync_hook_note_upsert(app, &updated);
        }
        let _ = app.emit_to(crate::HUB_LABEL, "notes-changed", &updated.id);
        Ok(updated)
    }

    fn try_change_with_wikilink_sync(
        &self,
        app: &AppHandle,
        id: &str,
        f: impl FnOnce(&mut Note) -> Result<(), String>,
    ) -> Result<Note, String> {
        let (updated, newly_linked) = {
            let mut notes = self.notes.lock_or_recover();
            let trashed = self.trashed.lock_or_recover();
            apply_change_with_wikilink_sync_with_trash(&mut notes, &trashed, id, f, |n| {
                self.save(n)
            })?
        };
        if updated.status == Status::Ready {
            crate::tasks::sync_hook_note_upsert(app, &updated);
        }
        let _ = app.emit_to(crate::HUB_LABEL, "notes-changed", &updated.id);
        for target_id in newly_linked {
            if target_id != updated.id {
                let _ = app.emit_to(crate::HUB_LABEL, "notes-changed", &target_id);
            }
        }
        Ok(updated)
    }

    /// Como `try_change`, para alterações sem ninguém esperando a resposta:
    /// falha de gravação vai para o log (sem conteúdo nem caminho) e a nota
    /// segue como estava.
    fn change(&self, app: &AppHandle, id: &str, f: impl FnOnce(&mut Note)) -> Option<Note> {
        match self.try_change(app, id, f) {
            Ok(note) => Some(note),
            Err(err) => {
                crate::log::line(format!("notes: could not save a change: {err}"));
                None
            }
        }
    }

    /// Para o estado real que precisa aparecer mesmo com o disco falhando
    /// (gravação parada, transcrição falhou): vale na memória; o disco é tentado
    /// e, se falhar, fica na versão anterior (a nota é retomada no próximo início).
    fn change_in_memory(&self, app: &AppHandle, id: &str, f: impl FnOnce(&mut Note)) {
        let updated = {
            let mut notes = self.notes.lock_or_recover();
            let Some(note) = notes.iter_mut().find(|n| n.id == id) else {
                return;
            };
            f(note);
            if let Err(err) = self.save(note) {
                crate::log::line(format!("notes: could not save a change: {err}"));
            }
            note.id.clone()
        };
        let _ = app.emit_to(crate::HUB_LABEL, "notes-changed", &updated);
    }
}

pub fn setup(app: &AppHandle) {
    let taker = Arc::new(NoteTaker {
        notes: Mutex::new(Vec::new()),
        trashed: Mutex::new(Vec::new()),
        recording: Mutex::new(None),
        working: Mutex::new(HashMap::new()),
        commenting: Mutex::new(HashSet::new()),
        starting: AtomicBool::new(false),
    });
    app.manage(taker.clone());

    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut loaded = load_active_notes_from_dir(&folder());
        let TrashLoad {
            trashed: loaded_trash,
            expired_ids,
        } = load_trash_from_dir(&trash_folder(), now_ms());
        // A call left recording or being written when Coucou last quit: written now.
        let unfinished: Vec<String> = loaded
            .iter()
            .filter(|n| matches!(n.status, Status::Recording | Status::Processing))
            .map(|n| n.id.clone())
            .collect();
        for n in loaded.iter_mut().filter(|n| n.status == Status::Recording) {
            n.status = Status::Processing;
            n.end.get_or_insert(n.start);
        }
        {
            let mut notes = taker.notes.lock_or_recover();
            let existing: HashSet<String> = notes.iter().map(|n| n.id.clone()).collect();
            for note in loaded {
                if !existing.contains(&note.id) {
                    notes.push(note);
                }
            }
            notes.sort_by_key(|a| std::cmp::Reverse(a.start));
        }
        {
            let mut trashed = taker.trashed.lock_or_recover();
            let existing: HashSet<String> = trashed.iter().map(|n| n.id.clone()).collect();
            for note in loaded_trash {
                if !existing.contains(&note.id) {
                    trashed.push(note);
                }
            }
            trashed.sort_by(|a, b| {
                b.deleted_at
                    .unwrap_or(0)
                    .cmp(&a.deleted_at.unwrap_or(0))
                    .then_with(|| b.start.cmp(&a.start))
            });
        }
        for id in expired_ids {
            crate::tasks::sync_hook_note_deleted(&app, &id);
        }
        let _ = app.emit_to(crate::HUB_LABEL, "notes-changed", "");
        for id in unfinished {
            let app = app.clone();
            std::thread::spawn(move || process(&app, &id));
        }
    });
}

/// Modo explícito de captura: ideia (só microfone) ou reunião (microfone + áudio do sistema).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CaptureMode {
    Idea,
    Meeting,
}

impl CaptureMode {
    pub fn parse(raw: Option<&str>) -> Self {
        match raw.map(str::trim) {
            Some("meeting") => Self::Meeting,
            _ => Self::Idea,
        }
    }

    pub fn is_idea(self) -> bool {
        matches!(self, Self::Idea)
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Idea => "idea",
            Self::Meeting => "meeting",
        }
    }
}

/// Captura do Anotador: alterna gravação no modo escolhido.
pub fn toggle(app: &AppHandle) {
    toggle_mode(app, CaptureMode::Meeting);
}

/// The shortcut for an idea: your voice alone, no call, saved as a note with its date and time.
pub fn toggle_idea(app: &AppHandle) {
    toggle_mode(app, CaptureMode::Idea);
}

pub fn toggle_mode(app: &AppHandle, mode: CaptureMode) {
    toggle_as(app, mode.is_idea());
}

fn toggle_as(app: &AppHandle, idea: bool) {
    if is_recording(app) {
        stop(app);
    } else if let Err(err) = start_as(app, idea) {
        let (text, action) = if err == "models" {
            (
                t("Download the voice model first, in Coucou → Settings → Recognition."),
                Some((t("Open Settings"), "openSettings")),
            )
        } else {
            (err, None)
        };
        pill::announce(app, "error", "#FF6B6B", text, action, 8);
    }
}

pub fn start(app: &AppHandle, mode: CaptureMode) -> Result<String, String> {
    start_as(app, mode.is_idea())
}

fn start_as(app: &AppHandle, idea: bool) -> Result<String, String> {
    let taker = get(app).ok_or("not ready")?;
    if taker.recording.lock_or_recover().is_some() || taker.starting.swap(true, Ordering::Relaxed) {
        return Err("already recording".into());
    }
    let result = start_inner(app, &taker, idea);
    taker.starting.store(false, Ordering::Relaxed);
    result
}

/// An idea is one voice, so on Windows it listens with the dictation profile the
/// user picked (Whisper or Arara). Calls use Whisper and the diarizer.
fn idea_profile(app: &AppHandle) -> Option<DictationProfile> {
    if !cfg!(windows) {
        return None;
    }
    let chosen = crate::flow::get(app).map(|flow| {
        DictationProfile::from_pref(&flow.store.lock_or_recover().prefs.speech_model)
    })?;
    [chosen, DictationProfile::Whisper]
        .into_iter()
        .find(|p| speech::profile_ready(*p))
}

fn transcribe_for(
    profile: Option<DictationProfile>,
    samples: &[f32],
) -> Option<speech::Transcript> {
    match profile {
        Some(p) => speech::transcribe_profile_exact(p, samples),
        None => speech::transcribe(samples),
    }
}

fn start_inner(app: &AppHandle, taker: &Arc<NoteTaker>, idea: bool) -> Result<String, String> {
    let profile = if idea { idea_profile(app) } else { None };
    if profile.is_none() && !speech::is_ready() {
        return Err("models".into());
    }
    let now = now_ms();
    let stamp = local_stamp();
    let id = crate::flow::text::new_id();
    let note = Note {
        id: id.clone(),
        title: {
            let when = [("0", stamp.get(5..).unwrap_or(&stamp))];
            if idea {
                tf("Idea · {0}", &when)
            } else {
                tf("Call · {0}", &when)
            }
        },
        title_edited: false,
        start: now,
        end: None,
        app: crate::flow::os::foreground_app()
            .filter(|(id, _)| !crate::flow::is_shell(id))
            .map(|(_, name)| name),
        status: Status::Recording,
        speakers: Vec::new(),
        lines: Vec::new(),
        summary: None,
        key_points: Vec::new(),
        todos: Vec::new(),
        error: None,
        start_local: stamp,
        comments: Vec::new(),
        comment_hash: None,
        review: Review::None,
        origin: Some(if idea { "voice" } else { "meeting" }.to_string()),
        tags: Vec::new(),
        task_id: None,
        summary_edited: false,
        template_id: None,
        audio_notice: None,
        linked_note_ids: Vec::new(),
        deleted_at: None,
    };
    let dir = note_dir(&id);
    crate::platform::ensure_private_dir(&dir).map_err(|e| e.to_string())?;
    let mic_channel = Arc::new(Mutex::new(
        Channel::new(&dir.join("mic.wav")).map_err(|e| e.to_string())?,
    ));
    let mic_pref = crate::flow::get(app)
        .map(|f| f.store.lock_or_recover().prefs.mic.clone())
        .unwrap_or_default();
    let sink = mic_channel.clone();
    let mic = audio::Capture::start(
        audio::Source::Mic(if mic_pref.is_empty() {
            None
        } else {
            Some(mic_pref)
        }),
        move |s| sink.lock_or_recover().push(s),
    )
    .map_err(|err| {
        crate::log::line(format!("notes: microphone: {err}"));
        let _ = std::fs::remove_dir_all(&dir);
        t("Coucou can't hear you: the microphone is not allowed or not available.")
    })?;
    // Without the computer's sound, the call is noted from the microphone alone.
    let mut audio_notice: Option<String> = None;
    let (system, system_channel) = match Channel::new(&dir.join("system.wav")) {
        // An idea is your voice alone: the computer's sound is not recorded.
        _ if idea => (None, None),
        Ok(channel) => {
            let channel = Arc::new(Mutex::new(channel));
            let sink = channel.clone();
            match audio::Capture::start(audio::Source::System, move |s| {
                sink.lock_or_recover().push(s)
            }) {
                Ok(capture) => (Some(capture), Some(channel)),
                Err(err) => {
                    crate::log::line(format!("notes: system sound unavailable: {err}"));
                    let _ = std::fs::remove_file(dir.join("system.wav"));
                    audio_notice = Some(
                        "Áudio do sistema indisponível: gravando apenas o microfone.".to_string(),
                    );
                    (None, None)
                }
            }
        }
        Err(err) => {
            crate::log::line(format!("notes: system wav unavailable: {err}"));
            audio_notice =
                Some("Áudio do sistema indisponível: gravando apenas o microfone.".to_string());
            (None, None)
        }
    };
    let mut note = note;
    note.audio_notice = audio_notice.clone();
    let stop_live = Arc::new(AtomicBool::new(false));
    if let Err(err) = taker.save(&note) {
        // Sem nota no disco a gravação ficaria órfã: desfaz tudo e avisa.
        crate::log::line(format!("notes: could not create the note: {err}"));
        drop((mic, system));
        let _ = std::fs::remove_dir_all(&dir);
        return Err(format!(
            "Não foi possível iniciar a gravação: a nota não pôde ser salva ({err})."
        ));
    }
    taker.notes.lock_or_recover().insert(0, note.clone());
    *taker.recording.lock_or_recover() = Some(Recording {
        id: id.clone(),
        mic,
        system,
        mic_channel: mic_channel.clone(),
        system_channel: system_channel.clone(),
        stop_live: stop_live.clone(),
    });
    match profile {
        Some(p) => speech::preload_profile(p),
        None => speech::preload(),
    }
    spawn_live(
        app.clone(),
        taker.clone(),
        id.clone(),
        mic_channel,
        system_channel,
        stop_live,
        profile,
    );
    let mode_label = if idea {
        CaptureMode::Idea
    } else {
        CaptureMode::Meeting
    }
    .as_str()
    .to_string();
    pill::update(app, |s| {
        s.note_started_at = Some(note.start);
        s.note_mode = Some(mode_label);
    });
    if let Some(notice) = audio_notice {
        pill::announce(app, "mic", "#E99A3D", notice, None, 8);
    }
    let _ = app.emit_to(crate::island::WINDOW_LABEL, "meeting", true);
    let _ = app.emit_to(crate::HUB_LABEL, "notes-changed", &id);
    crate::log::line("notes: recording");
    Ok(id)
}

/// Every second while recording: the stretches ending on a pause go to
/// Whisper for the live transcript (the final one is written again from the
/// whole recording).
fn spawn_live(
    app: AppHandle,
    taker: Arc<NoteTaker>,
    id: String,
    mic: Arc<Mutex<Channel>>,
    system: Option<Arc<Mutex<Channel>>>,
    stop: Arc<AtomicBool>,
    profile: Option<DictationProfile>,
) {
    std::thread::spawn(move || {
        let started = std::time::Instant::now();
        let mut last_words = std::time::Instant::now();
        while !stop.load(Ordering::Relaxed) {
            std::thread::sleep(Duration::from_secs(1));
            // A call left recording by mistake keeps the microphone and the
            // voice model busy for hours, then takes as long again to write:
            // it stops by itself after a long silence, or a very long call.
            if let Some(why) = auto_stop(started.elapsed(), last_words.elapsed()) {
                crate::log::line(format!("notes: stopped by itself ({why:?})"));
                // `stop` here is the live loop's flag: the module's function.
                crate::notes::stop(&app);
                let text = match why {
                    AutoStop::Silence => {
                        t("Nobody has spoken for 15 minutes: Coucou stopped recording the call.")
                    }
                    AutoStop::Length => {
                        t("The call has been recorded for 4 hours: Coucou stopped recording it.")
                    }
                };
                pill::announce(&app, "mic", "#F7B32B", text, None, 30);
                break;
            }
            let mut channels = vec![(mic.clone(), builder::ME)];
            if let Some(s) = &system {
                channels.push((s.clone(), "others"));
            }
            for (channel, speaker) in channels {
                let chunk = channel.lock_or_recover().take_chunk();
                let Some((start, samples)) = chunk else {
                    continue;
                };
                let Some(transcript) = transcribe_for(profile, &samples) else {
                    continue;
                };
                let text = transcript.text.trim().to_string();
                if text.is_empty() || stop.load(Ordering::Relaxed) {
                    continue;
                }
                last_words = std::time::Instant::now();
                let end = start + samples.len() as f64 / speech::SAMPLE_RATE as f64;
                taker.change(&app, &id, |n| {
                    n.lines.push(Line {
                        id: crate::flow::text::new_id(),
                        speaker: speaker.into(),
                        start,
                        end,
                        text,
                    });
                    n.lines.sort_by(|a, b| {
                        a.start
                            .partial_cmp(&b.start)
                            .unwrap_or(std::cmp::Ordering::Equal)
                    });
                });
            }
        }
    });
}

/// Why a call stopped recording by itself.
#[derive(Debug, Clone, Copy, PartialEq)]
enum AutoStop {
    Silence,
    Length,
}

/// Longest stretch with nobody speaking, and longest call.
const SILENCE_LIMIT: Duration = Duration::from_secs(15 * 60);
const LENGTH_LIMIT: Duration = Duration::from_secs(4 * 3600);

fn auto_stop(recording: Duration, since_words: Duration) -> Option<AutoStop> {
    if recording >= LENGTH_LIMIT {
        Some(AutoStop::Length)
    } else if since_words >= SILENCE_LIMIT {
        Some(AutoStop::Silence)
    } else {
        None
    }
}

pub fn stop(app: &AppHandle) {
    let Some(taker) = get(app) else { return };
    let Some(mut rec) = taker.recording.lock_or_recover().take() else {
        return;
    };
    rec.stop_live.store(true, Ordering::Relaxed);
    rec.mic.stop();
    if let Some(s) = rec.system.as_mut() {
        s.stop();
    }
    rec.mic_channel.lock_or_recover().close();
    if let Some(c) = &rec.system_channel {
        c.lock_or_recover().close();
    }
    taker.change_in_memory(app, &rec.id, |n| {
        n.end = Some(now_ms());
        n.status = Status::Processing;
    });
    pill::update(app, |s| {
        s.note_started_at = None;
        s.note_mode = None;
    });
    let _ = app.emit_to(crate::island::WINDOW_LABEL, "meeting", false);
    let app = app.clone();
    let id = rec.id.clone();
    std::thread::spawn(move || process(&app, &id));
}

/// Coucou quits during a call: the recordings are closed properly, and the
/// transcript is written at the next launch.
pub fn shutdown(app: &AppHandle) {
    let Some(taker) = get(app) else { return };
    let Some(mut rec) = taker.recording.lock_or_recover().take() else {
        return;
    };
    rec.stop_live.store(true, Ordering::Relaxed);
    rec.mic.stop();
    if let Some(s) = rec.system.as_mut() {
        s.stop();
    }
    rec.mic_channel.lock_or_recover().close();
    if let Some(c) = &rec.system_channel {
        c.lock_or_recover().close();
    }
    taker.change_in_memory(app, &rec.id, |n| {
        n.end = Some(now_ms());
        n.status = Status::Processing;
    });
}

fn words_in(
    path: &std::path::Path,
    profile: Option<DictationProfile>,
) -> Result<(Vec<TimedWord>, Vec<f32>), String> {
    if !path.exists() {
        return Ok((Vec::new(), Vec::new()));
    }
    let samples = audio::read_wav(path).map_err(|e| e.to_string())?;
    let transcript = transcribe_for(profile, &samples)
        .ok_or_else(|| t("Download the voice model first, in Coucou → Settings → Recognition."))?;
    Ok((transcript.words, samples))
}

/// Writes the transcript from the recordings, then the summary, then deletes the audio.
fn process(app: &AppHandle, id: &str) {
    let Some(taker) = get(app) else { return };
    let Some(working) = WorkingGuard::try_acquire_exclusive(&taker.working, id) else {
        return;
    };
    let _ = app.emit_to(crate::HUB_LABEL, "notes-changed", id);
    let result = transcript(app, &taker, id);
    if let Err(err) = &result {
        crate::log::line(format!("notes: transcript failed: {err}"));
        taker.change_in_memory(app, id, |n| {
            n.status = Status::Failed;
            n.error = Some(err.clone());
        });
    }
    if result.is_ok() {
        // Captura rápida por voz concluída entra em Revisar (reuniões e legado não).
        taker.change(app, id, |n| {
            if n.origin.as_deref() == Some("voice") && n.review == Review::None {
                n.review = Review::Pending;
            }
        });
        let _ = app.emit_to(crate::island::WINDOW_LABEL, "note-created", id);
        let engine = crate::flow::get(app)
            .map(|f| f.store.lock_or_recover().prefs.summary_engine)
            .unwrap_or_default();
        if engine != SummaryEngine::Off {
            summarize(app, id, None, None);
        }
        // Libera `working` logo após `summarize()` (ou quando `SummaryEngine::Off` pula o resumo)
        // e acorda o agendador único do Vigia para avaliar pós-reuniões adiadas imediatamente.
        drop(working);
        crate::vigia::agendador::wake(app);
        maybe_generate_auto_comments(app, id, false);
        let title = taker.note(id).map(|n| n.title).unwrap_or_default();
        pill::announce(
            app,
            "check",
            "#34D399",
            tf("Notes ready: {0}", &[("0", &title)]),
            Some((t("See"), "openNotes")),
            12,
        );
    } else {
        drop(working);
        crate::vigia::agendador::wake(app);
    }
    let _ = app.emit_to(crate::HUB_LABEL, "notes-changed", id);
}

fn transcript(app: &AppHandle, taker: &Arc<NoteTaker>, id: &str) -> Result<(), String> {
    let dir = note_dir(id);
    let mic_path = dir.join("mic.wav");
    let system_path = dir.join("system.wav");
    if !mic_path.exists() {
        return Err(t("The recording of this call is gone."));
    }
    let me = t("Me");
    // An idea is one voice (its empty system.wav is created anyway): the note says which it is.
    let idea = taker
        .notes
        .lock_or_recover()
        .iter()
        .any(|n| n.id == id && n.origin.as_deref() == Some("voice"));
    let profile = if idea { idea_profile(app) } else { None };
    let (mine, mic_samples) = words_in(&mic_path, profile)?;
    let (theirs, system_samples) = if idea {
        (Vec::new(), Vec::new())
    } else {
        words_in(&system_path, None)?
    };
    let built = if idea || !system_path.exists() {
        // Anotador por voz: apenas a fala do usuário no microfone.
        builder::build(&mine, &[], &[], &me, person_name)
    } else if theirs.len() >= 5 {
        // A call: you on the microphone, the others on the computer's sound.
        let turns = speech::diarize(&system_samples);
        builder::build(&mine, &theirs, &turns, &me, person_name)
    } else if mine.len() >= 20 {
        // People around the computer: one recording, the voices told apart.
        let turns = speech::diarize(&mic_samples);
        let voices: std::collections::HashSet<&str> =
            turns.iter().map(|t| t.speaker.as_str()).collect();
        if voices.len() > 1 {
            builder::build_room(&mine, &turns, person_name)
        } else {
            builder::build(&mine, &[], &[], &me, person_name)
        }
    } else {
        builder::build(&mine, &theirs, &[], &me, person_name)
    };
    let (speakers, lines) = built;
    let count = lines.len();
    // Só depois da transcrição confirmada no disco o áudio original pode sair.
    let saved = taker.try_change(app, id, |n| {
        n.speakers = speakers;
        n.lines = lines;
        n.status = Status::Ready;
        n.error = None;
    });
    discard_audio_if_saved(saved, &mic_path, &system_path)?;
    crate::log::line(format!("notes: transcript of {count} lines"));
    Ok(())
}

fn plain_transcript(note: &Note) -> String {
    note.lines
        .iter()
        .map(|l| {
            let name = note
                .speakers
                .iter()
                .find(|s| s.id == l.speaker)
                .map(|s| s.name.clone())
                .unwrap_or_else(|| l.speaker.clone());
            format!("{name}: {}", l.text)
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn apply_summary_reply(note: &mut Note, reply: &str, template_id: &str) {
    note.error = None;
    note.summary_edited = false;
    note.template_id = Some(template_id.to_string());
    match builder::parse_summary(reply) {
        Some(parsed) => {
            if let Some(title) = parsed.title.filter(|_| !note.title_edited) {
                note.title = title;
            }
            note.summary = Some(parsed.summary);
            note.key_points = parsed.key_points;
            let old = std::mem::take(&mut note.todos);
            note.todos = carry_task_links(&old, parsed.todos);
        }
        None => note.summary = Some(reply.trim().to_string()),
    }
}

/// Writes (or writes again) the summary, key points and to-dos of a note.
fn summarize(
    app: &AppHandle,
    id: &str,
    template_id: Option<String>,
    custom_instruction: Option<String>,
) {
    let Some(taker) = get(app) else { return };
    let Some(note) = taker.note(id) else { return };
    if note.lines.is_empty() {
        return;
    }
    let Some(settings) = app
        .try_state::<crate::Shared>()
        .map(|s| s.settings.lock_or_recover().clone())
    else {
        return;
    };
    let template = templates::find_template(template_id.as_deref());
    let system_prompt = builder::compose_summary_prompt(
        Some(&template.name),
        Some(&template.instructions),
        custom_instruction.as_deref(),
    );
    let working = WorkingGuard::acquire(&taker.working, id);
    let _ = app.emit_to(crate::HUB_LABEL, "notes-changed", id);
    let mut transcript = plain_transcript(&note);
    if transcript.len() > 400_000 {
        let mut cut = 400_000;
        while !transcript.is_char_boundary(cut) {
            cut -= 1;
        }
        transcript.truncate(cut);
    }
    let engine = crate::flow::get(app)
        .map(|f| f.store.lock_or_recover().prefs.summary_engine)
        .unwrap_or_default();
    let user = format!("<transcript>\n{transcript}\n</transcript>");
    let reply = tauri::async_runtime::block_on(async {
        crate::chat::complete_summary(
            &settings,
            engine,
            &system_prompt,
            &user,
            2048,
            Duration::from_secs(120),
        )
        .await
        .map_err(|err| {
            crate::log::line(format!("notes: summarize: {err}"));
            err
        })
    });
    drop(working);
    let reply = match reply {
        Ok(reply) => reply,
        Err(err) => {
            taker.change(app, id, |n| {
                n.error = Some(err);
            });
            return;
        }
    };
    taker.change(app, id, |n| {
        apply_summary_reply(n, &reply, &template.id);
    });
}

/// The note as Markdown: title, date, summary, key points, to-dos, then the transcript.
pub fn markdown(note: &Note) -> String {
    let mut out = format!("# {}\n\n", note.title);
    let minutes = (((note.end.unwrap_or(note.start).saturating_sub(note.start)) as f64 / 60_000.0)
        .round() as u64)
        .max(1);
    out += &format!("_{} · {} min_", note.start_local, minutes);
    if !note.speakers.is_empty() {
        out += &format!(
            "  \n_{}_",
            note.speakers
                .iter()
                .map(|s| s.name.as_str())
                .collect::<Vec<_>>()
                .join(", ")
        );
    }
    out += "\n\n";
    if let Some(summary) = note.summary.as_ref().filter(|s| !s.is_empty()) {
        out += &format!("## {}\n\n{summary}\n\n", t("Summary"));
    }
    if !note.key_points.is_empty() {
        out += &format!("## {}\n\n", t("Key points"));
        out += &note
            .key_points
            .iter()
            .map(|p| format!("- {p}"))
            .collect::<Vec<_>>()
            .join("\n");
        out += "\n\n";
    }
    if !note.todos.is_empty() {
        out += &format!("## {}\n\n", t("To do"));
        let lines: Vec<String> = note
            .todos
            .iter()
            .map(|todo| {
                let mut line = format!("- [{}] {}", if todo.done { "x" } else { " " }, todo.text);
                let extra: Vec<&str> = [todo.owner.as_deref(), todo.due.as_deref()]
                    .into_iter()
                    .flatten()
                    .filter(|s| !s.is_empty())
                    .collect();
                if !extra.is_empty() {
                    line += &format!(" ({})", extra.join(", "));
                }
                line
            })
            .collect();
        out += &lines.join("\n");
        out += "\n\n";
    }
    if !note.lines.is_empty() {
        out += &format!("## {}\n\n", t("Transcript"));
        let lines: Vec<String> = note
            .lines
            .iter()
            .map(|l| {
                let name = note
                    .speakers
                    .iter()
                    .find(|s| s.id == l.speaker)
                    .map(|s| s.name.as_str())
                    .unwrap_or(&l.speaker);
                format!("**{name}** ({}) : {}", builder::clock(l.start), l.text)
            })
            .collect();
        out += &lines.join("\n\n");
        out += "\n";
    }
    if !note.comments.is_empty() {
        out += "\n## Comentários das personas\n\n";
        for comment in &note.comments {
            out += &format!(
                "- **{}**: {}\n",
                comment.character_name,
                comment.content.trim()
            );
        }
    }
    out
}

struct CommentRunGuard<'a> {
    set: &'a Mutex<HashSet<String>>,
    id: String,
}

impl<'a> CommentRunGuard<'a> {
    fn acquire(set: &'a Mutex<HashSet<String>>, id: &str) -> Option<Self> {
        let mut guard = set.lock_or_recover();
        if !guard.insert(id.to_string()) {
            return None;
        }
        Some(Self {
            set,
            id: id.to_string(),
        })
    }

    fn acquire_wait(set: &'a Mutex<HashSet<String>>, id: &str, max_wait: Duration) -> Option<Self> {
        let deadline = std::time::Instant::now() + max_wait;
        loop {
            if let Some(guard) = Self::acquire(set, id) {
                return Some(guard);
            }
            if std::time::Instant::now() >= deadline {
                return None;
            }
            std::thread::sleep(Duration::from_millis(150));
        }
    }
}

async fn complete_persona_llm(
    settings: &crate::settings::Settings,
    summary_engine: SummaryEngine,
    system: &str,
    user: &str,
    max_tokens: u32,
    timeout: Duration,
) -> Result<String, String> {
    match crate::chat::complete_oneshot(settings, system, user, max_tokens, timeout).await {
        Ok(text) => Ok(text),
        Err(chat_err) => {
            if !matches!(summary_engine, SummaryEngine::Off | SummaryEngine::Chat) {
                crate::log::line(format!(
                    "notes: persona chat failed ({chat_err}), falling back to summary engine"
                ));
                match crate::chat::complete_summary(
                    settings,
                    summary_engine,
                    system,
                    user,
                    max_tokens,
                    timeout,
                )
                .await
                {
                    Ok(text) => return Ok(text),
                    Err(summary_err) => {
                        crate::log::line(format!("notes: persona fallback failed: {summary_err}"));
                        return Err(summary_err);
                    }
                }
            }
            crate::log::line(format!("notes: persona completion failed: {chat_err}"));
            Err(chat_err)
        }
    }
}

impl Drop for CommentRunGuard<'_> {
    fn drop(&mut self) {
        self.set.lock_or_recover().remove(&self.id);
    }
}

fn derive_note_title(explicit: Option<&str>, text: &str, stamp: &str) -> (String, bool) {
    if let Some(t_str) = explicit.map(str::trim).filter(|s| !s.is_empty()) {
        return (t_str.to_string(), true);
    }
    let first_line = text
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or("");
    let chars: Vec<char> = first_line.chars().collect();
    if !chars.is_empty() {
        let snippet: String = if chars.len() > 56 {
            format!("{}…", chars[..55].iter().collect::<String>().trim_end())
        } else {
            chars.into_iter().collect()
        };
        return (snippet, false);
    }
    let when = [("0", stamp.get(5..).unwrap_or(stamp))];
    (tf("Idea · {0}", &when), false)
}

fn create_text_note_record(
    id: String,
    title: Option<&str>,
    text: &str,
    now: u64,
    stamp: String,
    me_name: String,
    app_name: Option<String>,
) -> Note {
    let (resolved_title, title_edited) = derive_note_title(title, text, &stamp);
    Note {
        id,
        title: resolved_title,
        title_edited,
        start: now,
        end: Some(now),
        app: app_name,
        status: Status::Ready,
        speakers: vec![Speaker {
            id: builder::ME.to_string(),
            name: me_name,
            color: 0,
            is_me: true,
        }],
        lines: vec![Line {
            id: "l1".to_string(),
            speaker: builder::ME.to_string(),
            start: 0.0,
            end: 0.0,
            text: text.trim().to_string(),
        }],
        summary: None,
        key_points: Vec::new(),
        todos: Vec::new(),
        error: None,
        start_local: stamp,
        comments: Vec::new(),
        comment_hash: None,
        review: Review::Pending,
        origin: Some("text".to_string()),
        tags: Vec::new(),
        task_id: None,
        summary_edited: false,
        template_id: None,
        audio_notice: None,
        linked_note_ids: Vec::new(),
        deleted_at: None,
    }
}

fn create_imported_note_record(
    id: String,
    parsed: &import::ParsedImportFile,
    me_name: String,
) -> Note {
    Note {
        id,
        title: parsed.title.clone(),
        title_edited: parsed.title_edited,
        start: parsed.start_ms,
        end: Some(parsed.start_ms),
        app: Some(format!("Importado de {}", parsed.file_name)),
        status: Status::Ready,
        speakers: vec![Speaker {
            id: builder::ME.to_string(),
            name: me_name,
            color: 0,
            is_me: true,
        }],
        lines: vec![Line {
            id: "l1".to_string(),
            speaker: builder::ME.to_string(),
            start: 0.0,
            end: 0.0,
            text: parsed.body.clone(),
        }],
        summary: None,
        key_points: Vec::new(),
        todos: Vec::new(),
        error: None,
        start_local: parsed.start_local.clone(),
        comments: Vec::new(),
        comment_hash: None,
        review: Review::Pending,
        origin: Some("import".to_string()),
        tags: parsed.tags.clone(),
        task_id: None,
        summary_edited: false,
        template_id: None,
        audio_notice: None,
        linked_note_ids: Vec::new(),
        deleted_at: None,
    }
}

/// Garante idempotência de comentários automáticos por nota e hash de conteúdo.
fn apply_auto_comments_dedup(
    note: &mut Note,
    hash: &str,
    new_comments: Vec<personas::NoteComment>,
) -> usize {
    if note.comment_hash.as_deref() == Some(hash) && new_comments.is_empty() {
        return 0;
    }
    let mut added = 0usize;
    for comment in new_comments {
        let already_top_level = note.comments.iter().any(|existing| {
            existing.reply_to_id.is_none()
                && existing.author_kind != "user"
                && existing.character_id == comment.character_id
        });
        if !already_top_level {
            note.comments.push(comment);
            added += 1;
        }
    }
    note.comment_hash = Some(hash.to_string());
    added
}

struct GroupRoundContext<'a> {
    app: &'a AppHandle,
    taker: &'a Arc<NoteTaker>,
    note_id: &'a str,
    title: &'a str,
    body: &'a str,
    summary_text: Option<&'a str>,
    trigger_user_comment: Option<&'a str>,
    settings: &'a crate::settings::Settings,
    summary_engine: SummaryEngine,
    personas_dir: &'a std::path::Path,
    active: &'a [&'a personas::PersonaProfile],
    existing: &'a mut Vec<personas::NoteComment>,
}

fn apply_comment_live(note: &mut Note, entry: personas::NoteComment, hash_if_auto: Option<&str>) {
    if let Some(hash) = hash_if_auto {
        apply_auto_comments_dedup(note, hash, vec![entry]);
    } else {
        note.comments.push(entry);
    }
}

fn push_comment_live(
    app: &AppHandle,
    taker: &Arc<NoteTaker>,
    note_id: &str,
    comment: &personas::NoteComment,
    hash_if_auto: Option<&str>,
) {
    let entry = comment.clone();
    if taker
        .change(app, note_id, |n| {
            apply_comment_live(n, entry, hash_if_auto);
        })
        .is_some()
    {
        crate::tasks::sync_hook_comment_created(app, note_id, comment);
    }
}

async fn invoke_persona_subagent(
    ctx: &mut GroupRoundContext<'_>,
    persona: &personas::PersonaProfile,
    force_reply: bool,
    target_comment: Option<&personas::NoteComment>,
    hash_if_auto: Option<&str>,
    fallback_reply_to: Option<&str>,
) -> Result<Option<personas::NoteComment>, String> {
    let (sys, usr) = personas::build_comment_prompt_live(
        ctx.personas_dir,
        persona,
        ctx.active,
        ctx.title,
        ctx.body,
        ctx.summary_text,
        ctx.trigger_user_comment,
        ctx.existing,
        force_reply,
        target_comment,
    );
    let raw = complete_persona_llm(
        ctx.settings,
        ctx.summary_engine,
        &sys,
        &usr,
        512,
        Duration::from_secs(60),
    )
    .await?;

    let Some(parsed) =
        personas::parse_group_comment_output(&raw, ctx.existing, ctx.active, force_reply)
    else {
        return Ok(None);
    };
    if let Some(mem) = parsed.memory_note.as_deref() {
        let _ = personas::append_persona_memory_in(ctx.personas_dir, &persona.id, mem);
    }

    let resolved_reply = parsed
        .reply_to_id
        .or_else(|| target_comment.map(|c| c.id.clone()))
        .or_else(|| fallback_reply_to.map(str::to_string));

    let comment = personas::NoteComment {
        id: crate::flow::text::new_id(),
        character_id: persona.id.clone(),
        character_name: persona.name.clone(),
        author_kind: "persona".to_string(),
        content: parsed.content,
        reply_to_id: resolved_reply,
        created_at: now_ms(),
    };
    ctx.existing.push(comment.clone());
    push_comment_live(ctx.app, ctx.taker, ctx.note_id, &comment, hash_if_auto);
    Ok(Some(comment))
}

async fn run_cross_persona_followup_wave(
    ctx: &mut GroupRoundContext<'_>,
    wave1_comments: &[personas::NoteComment],
    already_replied_in_followup: &mut HashSet<String>,
    cross_budget: usize,
) -> Option<String> {
    if wave1_comments.is_empty() || cross_budget == 0 || ctx.active.len() < 2 {
        return None;
    }

    // 1) Personas diretamente mencionadas por outras personas na rodada respondem direto àquele comentário.
    let mut targets: Vec<(&personas::PersonaProfile, personas::NoteComment, bool)> = Vec::new();
    for comment in wave1_comments {
        for mentioned in personas::extract_all_mentions(&comment.content, ctx.active) {
            if mentioned.id == comment.character_id
                || already_replied_in_followup.contains(&mentioned.id)
                || targets.iter().any(|(p, _, _)| p.id == mentioned.id)
            {
                continue;
            }
            targets.push((mentioned, comment.clone(), true));
            if targets.len() >= cross_budget {
                break;
            }
        }
        if targets.len() >= cross_budget {
            break;
        }
    }

    // 2) Se ainda há espaço na janela de diálogo entre personas, o coordenador convida réplicas pertinentes.
    let remaining_cross = cross_budget.saturating_sub(targets.len());
    if remaining_cross > 0 {
        let candidates: Vec<&personas::PersonaProfile> = ctx
            .active
            .iter()
            .copied()
            .filter(|p| {
                !already_replied_in_followup.contains(&p.id)
                    && !targets.iter().any(|(tp, _, _)| tp.id == p.id)
            })
            .collect();
        if !candidates.is_empty() {
            let (sys, usr) = personas::build_group_followup_routing_prompt(
                &candidates,
                ctx.body,
                ctx.existing,
                remaining_cross,
            );
            if let Ok(raw) = complete_persona_llm(
                ctx.settings,
                ctx.summary_engine,
                &sys,
                &usr,
                256,
                Duration::from_secs(45),
            )
            .await
            {
                for id in personas::parse_ranked_character_ids(&raw, &candidates, remaining_cross) {
                    let Some(persona) = candidates.iter().copied().find(|p| p.id == id) else {
                        continue;
                    };
                    let default_target = ctx
                        .existing
                        .iter()
                        .rev()
                        .find(|c| c.author_kind != "user" && c.character_id != persona.id)
                        .cloned();
                    if let Some(target_c) = default_target {
                        targets.push((persona, target_c, false));
                    }
                }
            }
        }
    }

    let mut last_err: Option<String> = None;
    for (persona, target_comment, force_reply) in targets {
        already_replied_in_followup.insert(persona.id.clone());
        match invoke_persona_subagent(
            ctx,
            persona,
            force_reply,
            Some(&target_comment),
            None,
            Some(target_comment.id.as_str()),
        )
        .await
        {
            Ok(Some(_)) => {}
            Ok(None) => {}
            Err(err) => last_err = Some(err),
        }
    }
    last_err
}

fn maybe_generate_auto_comments(app: &AppHandle, id: &str, force_refresh: bool) {
    let Some(taker) = get(app) else { return };
    let _guard = if force_refresh {
        CommentRunGuard::acquire_wait(&taker.commenting, id, Duration::from_secs(30))
    } else {
        CommentRunGuard::acquire(&taker.commenting, id)
    };
    let Some(_guard) = _guard else {
        return;
    };
    let Some(note) = taker.note(id) else { return };
    let body = plain_transcript(&note);
    if body.trim().is_empty() {
        return;
    }
    let hash = personas::content_hash(&note.title, &body);
    if !force_refresh && note.comment_hash.as_deref() == Some(hash.as_str()) {
        return;
    }
    let state = personas::load_state();
    let active: Vec<&personas::PersonaProfile> =
        state.personas.iter().filter(|p| p.enabled).collect();
    if active.is_empty() {
        return;
    }
    let already_top_level: HashSet<String> = note
        .comments
        .iter()
        .filter(|c| c.reply_to_id.is_none() && c.author_kind != "user")
        .map(|c| c.character_id.clone())
        .collect();
    let candidates: Vec<&personas::PersonaProfile> = active
        .iter()
        .copied()
        .filter(|p| !already_top_level.contains(&p.id))
        .collect();
    if candidates.is_empty() {
        return;
    }
    let effective_max = state.settings.max_comment_characters.clamp(1, active.len());
    let slots = if force_refresh {
        effective_max
    } else {
        effective_max.saturating_sub(already_top_level.len())
    };
    if slots == 0 {
        return;
    }
    let Some(settings) = app
        .try_state::<crate::Shared>()
        .map(|s| s.settings.lock_or_recover().clone())
    else {
        return;
    };
    let summary_engine = crate::flow::get(app)
        .map(|f| f.store.lock_or_recover().prefs.summary_engine)
        .unwrap_or_default();

    let working = WorkingGuard::acquire(&taker.working, id);
    let _ = app.emit_to(crate::HUB_LABEL, "notes-changed", id);

    let summary_text = note.summary.clone();
    let mut existing = note.comments.clone();
    let title = note.title.clone();
    let personas_dir = personas::store_dir();
    let comment_settings = personas::CommentSettings {
        enable_character_comment: if force_refresh {
            true
        } else {
            state.settings.enable_character_comment
        },
        max_comment_characters: slots,
    };

    let (produced_count, last_error) = tauri::async_runtime::block_on(async {
        let selected = personas::select_characters_with(
            &candidates,
            &body,
            &body,
            &existing,
            None,
            &comment_settings,
            |sys, usr| {
                let cfg = settings.clone();
                async move {
                    complete_persona_llm(
                        &cfg,
                        summary_engine,
                        &sys,
                        &usr,
                        256,
                        Duration::from_secs(45),
                    )
                    .await
                }
            },
        )
        .await;

        let mut ctx = GroupRoundContext {
            app,
            taker: &taker,
            note_id: id,
            title: &title,
            body: &body,
            summary_text: summary_text.as_deref(),
            trigger_user_comment: None,
            settings: &settings,
            summary_engine,
            personas_dir: &personas_dir,
            active: &active,
            existing: &mut existing,
        };

        let mut wave1 = Vec::new();
        let mut last_err: Option<String> = None;
        for item in selected {
            let already_commented = ctx.existing.iter().any(|c| {
                c.reply_to_id.is_none()
                    && c.author_kind != "user"
                    && c.character_id == item.persona.id
            });
            if already_commented {
                continue;
            }
            match invoke_persona_subagent(
                &mut ctx,
                item.persona,
                item.force_reply,
                None,
                Some(hash.as_str()),
                None,
            )
            .await
            {
                Ok(Some(comment)) => wave1.push(comment),
                Ok(None) => {}
                Err(err) => last_err = Some(err),
            }
        }

        // Marca o hash mesmo quando o roteamento foi silencioso, evitando reprocessar a mesma nota em loop.
        taker.change(app, id, |n| {
            apply_auto_comments_dedup(n, &hash, Vec::new());
        });

        let cross_budget = slots
            .saturating_sub(wave1.len())
            .min(personas::MAX_CROSS_TALK_REPLIES_PER_WAVE);
        let mut spoken_followup = HashSet::new();
        if let Some(err) =
            run_cross_persona_followup_wave(&mut ctx, &wave1, &mut spoken_followup, cross_budget)
                .await
        {
            if wave1.is_empty() {
                last_err = Some(err);
            }
        }

        (wave1.len(), last_err)
    });

    drop(working);
    if produced_count == 0 {
        if let Some(err) = last_error {
            taker.change(app, id, |n| {
                n.error.get_or_insert(err);
            });
            return;
        }
    }
    let _ = app.emit_to(crate::HUB_LABEL, "notes-changed", id);
}

fn handle_user_comment_replies(
    app: &AppHandle,
    note_id: &str,
    user_comment_id: &str,
    user_text: &str,
    parent_reply_to: Option<&str>,
) {
    let Some(taker) = get(app) else { return };
    let Some(_guard) =
        CommentRunGuard::acquire_wait(&taker.commenting, note_id, Duration::from_secs(30))
    else {
        return;
    };
    let Some(note) = taker.note(note_id) else {
        return;
    };
    let state = personas::load_state();
    let active: Vec<&personas::PersonaProfile> =
        state.personas.iter().filter(|p| p.enabled).collect();
    if active.is_empty() {
        return;
    }
    let has_direct_target = !personas::extract_all_mentions(user_text, &active).is_empty()
        || personas::resolve_reply_target_character(&note.comments, parent_reply_to, &active)
            .is_some();
    let has_persona_history = note.comments.iter().any(|c| c.author_kind != "user");
    if !has_direct_target && !state.settings.enable_character_comment && !has_persona_history {
        return;
    }
    let remaining = personas::remaining_persona_turns(
        &note.comments,
        personas::MAX_PERSONA_TURNS_PER_USER_MESSAGE,
    );
    if remaining == 0 {
        return;
    }
    let Some(settings) = app
        .try_state::<crate::Shared>()
        .map(|s| s.settings.lock_or_recover().clone())
    else {
        return;
    };
    let summary_engine = crate::flow::get(app)
        .map(|f| f.store.lock_or_recover().prefs.summary_engine)
        .unwrap_or_default();
    let body = plain_transcript(&note);
    let summary_text = note.summary.clone();
    let title = note.title.clone();
    let mut existing = note.comments.clone();
    let personas_dir = personas::store_dir();

    let working = WorkingGuard::acquire(&taker.working, note_id);
    let _ = app.emit_to(crate::HUB_LABEL, "notes-changed", note_id);

    let (produced_count, last_error) = tauri::async_runtime::block_on(async {
        let reply_settings = personas::CommentSettings {
            enable_character_comment: state.settings.enable_character_comment,
            max_comment_characters: state
                .settings
                .max_comment_characters
                .clamp(1, active.len())
                .min(remaining),
        };
        let selected = personas::select_reply_characters_with(
            &active,
            &body,
            user_text,
            &existing,
            parent_reply_to,
            &reply_settings,
            |sys, usr| {
                let cfg = settings.clone();
                async move {
                    complete_persona_llm(
                        &cfg,
                        summary_engine,
                        &sys,
                        &usr,
                        256,
                        Duration::from_secs(45),
                    )
                    .await
                }
            },
        )
        .await;

        let mut ctx = GroupRoundContext {
            app,
            taker: &taker,
            note_id,
            title: &title,
            body: &body,
            summary_text: summary_text.as_deref(),
            trigger_user_comment: Some(user_text),
            settings: &settings,
            summary_engine,
            personas_dir: &personas_dir,
            active: &active,
            existing: &mut existing,
        };

        let mut wave1 = Vec::new();
        let mut last_err: Option<String> = None;
        let mut seen_speakers = HashSet::new();
        for item in selected {
            if wave1.len() >= remaining || !seen_speakers.insert(item.persona.id.clone()) {
                continue;
            }
            match invoke_persona_subagent(
                &mut ctx,
                item.persona,
                item.force_reply,
                None,
                None,
                Some(user_comment_id),
            )
            .await
            {
                Ok(Some(comment)) => wave1.push(comment),
                Ok(None) => {}
                Err(err) => last_err = Some(err),
            }
        }

        let cross_budget = remaining
            .saturating_sub(wave1.len())
            .min(personas::MAX_CROSS_TALK_REPLIES_PER_WAVE);
        if state.settings.enable_character_comment && cross_budget > 0 && !wave1.is_empty() {
            let mut spoken_followup = seen_speakers;
            let _ = run_cross_persona_followup_wave(
                &mut ctx,
                &wave1,
                &mut spoken_followup,
                cross_budget,
            )
            .await;
        }

        (wave1.len(), last_err)
    });

    drop(working);
    if produced_count == 0 {
        if let Some(err) = last_error {
            taker.change(app, note_id, |n| {
                n.error.get_or_insert(err);
            });
            return;
        }
    }
    let _ = app.emit_to(crate::HUB_LABEL, "notes-changed", note_id);
}

// ── Commands ──────────────────────────────────────────────────────────────────

/// Lightweight metadata projection of a [`Note`] for list/index views (omits `lines`, `speakers`, and `comments`).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteSummary {
    pub id: String,
    pub title: String,
    pub start: u64,
    #[serde(default)]
    pub start_local: String,
    pub status: Status,
    #[serde(default)]
    pub summary: Option<String>,
    #[serde(default)]
    pub key_points: Vec<String>,
    #[serde(default)]
    pub todos: Vec<Todo>,
    #[serde(default)]
    pub review: Review,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub origin: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tags: Vec<String>,
    pub comment_count: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deleted_at: Option<u64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NotesState {
    notes: Vec<Note>,
    recording: Option<String>,
    working: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NotesList {
    notes: Vec<NoteSummary>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    trashed: Vec<NoteSummary>,
    recording: Option<String>,
    working: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteLinkRef {
    pub id: String,
    pub title: String,
    pub start_local: String,
    #[serde(default)]
    pub review: Review,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub origin: Option<String>,
    pub missing: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteSnapshot {
    note: Option<Note>,
    recording: Option<String>,
    working: Vec<String>,
    linked_notes: Vec<NoteLinkRef>,
    backlinks: Vec<NoteLinkRef>,
}

fn summarize_notes(notes: &[Note]) -> Vec<NoteSummary> {
    notes
        .iter()
        .map(|n| NoteSummary {
            id: n.id.clone(),
            title: n.title.clone(),
            start: n.start,
            start_local: n.start_local.clone(),
            status: n.status,
            summary: n.summary.clone(),
            key_points: n.key_points.clone(),
            todos: n.todos.clone(),
            review: n.review,
            origin: n.origin.clone(),
            tags: n.tags.clone(),
            comment_count: n.comments.len(),
            deleted_at: n.deleted_at,
        })
        .collect()
}

#[cfg(test)]
fn list_notes(notes: &[Note], recording: Option<String>, working: Vec<String>) -> NotesList {
    NotesList {
        notes: summarize_notes(notes),
        trashed: Vec::new(),
        recording,
        working,
    }
}

fn list_notes_with_trash(
    notes: &[Note],
    trashed: &[Note],
    view: Option<&str>,
    recording: Option<String>,
    working: Vec<String>,
) -> NotesList {
    let trashed_summaries = summarize_notes(trashed);
    if view.map(str::trim) == Some("trash") {
        return NotesList {
            notes: trashed_summaries.clone(),
            trashed: trashed_summaries,
            recording,
            working,
        };
    }
    NotesList {
        notes: summarize_notes(notes),
        trashed: trashed_summaries,
        recording,
        working,
    }
}

fn note_link_ref(note: &Note) -> NoteLinkRef {
    NoteLinkRef {
        id: note.id.clone(),
        title: note.title.clone(),
        start_local: note.start_local.clone(),
        review: note.review,
        origin: note.origin.clone(),
        missing: false,
    }
}

fn snapshot_note(
    notes: &[Note],
    id: &str,
    recording: Option<String>,
    working: Vec<String>,
) -> NoteSnapshot {
    let note = notes.iter().find(|n| n.id == id).cloned();
    let Some(ref current) = note else {
        return NoteSnapshot {
            note: None,
            recording,
            working,
            linked_notes: Vec::new(),
            backlinks: Vec::new(),
        };
    };

    let target_ids: HashSet<&str> = current
        .linked_note_ids
        .iter()
        .map(String::as_str)
        .filter(|lid| *lid != id)
        .collect();
    let mut resolved_targets: HashMap<&str, &Note> = HashMap::with_capacity(target_ids.len());
    let mut backlinks: Vec<NoteLinkRef> = Vec::new();

    for candidate in notes {
        if !target_ids.is_empty() && target_ids.contains(candidate.id.as_str()) {
            resolved_targets.insert(candidate.id.as_str(), candidate);
        }
        if candidate.id != id
            && candidate
                .linked_note_ids
                .iter()
                .any(|linked_id| linked_id == id)
        {
            backlinks.push(note_link_ref(candidate));
        }
    }

    let mut seen_outgoing: HashSet<&str> = HashSet::with_capacity(current.linked_note_ids.len());
    let mut linked_notes: Vec<NoteLinkRef> = Vec::with_capacity(current.linked_note_ids.len());
    for linked_id in &current.linked_note_ids {
        if linked_id == id || !seen_outgoing.insert(linked_id.as_str()) {
            continue;
        }
        if let Some(target) = resolved_targets.get(linked_id.as_str()) {
            linked_notes.push(note_link_ref(target));
        } else {
            linked_notes.push(NoteLinkRef {
                id: linked_id.clone(),
                title: String::new(),
                start_local: String::new(),
                review: Review::None,
                origin: None,
                missing: true,
            });
        }
    }

    NoteSnapshot {
        note,
        recording,
        working,
        linked_notes,
        backlinks,
    }
}

#[tauri::command]
pub fn notes_state(taker: State<Arc<NoteTaker>>) -> NotesState {
    NotesState {
        notes: taker.notes.lock_or_recover().clone(),
        recording: taker
            .recording
            .lock_or_recover()
            .as_ref()
            .map(|r| r.id.clone()),
        working: working_ids(&taker.working.lock_or_recover()),
    }
}

#[tauri::command]
pub fn notes_list(taker: State<Arc<NoteTaker>>, view: Option<String>) -> NotesList {
    let notes = taker.notes.lock_or_recover();
    let trashed = taker.trashed.lock_or_recover();
    let recording = taker
        .recording
        .lock_or_recover()
        .as_ref()
        .map(|r| r.id.clone());
    let working = working_ids(&taker.working.lock_or_recover());
    list_notes_with_trash(&notes, &trashed, view.as_deref(), recording, working)
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NotesSearchQuery {
    #[serde(default)]
    pub query: String,
    /// "review" | "all" | "archived"
    #[serde(default = "default_search_view")]
    pub view: String,
    /// "all" | "idea" | "meeting" | "unknown"
    #[serde(default = "default_search_origin")]
    pub origin: String,
    /// Data local no formato "YYYY-MM-DD"
    #[serde(default)]
    pub date: Option<String>,
    /// Limite de resultados (padrão 50, teto 200)
    #[serde(default)]
    pub limit: Option<usize>,
}

fn default_search_view() -> String {
    "all".to_string()
}

fn default_search_origin() -> String {
    "all".to_string()
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteSearchHit {
    pub id: String,
    pub title: String,
    pub start: u64,
    pub start_local: String,
    pub status: Status,
    pub review: Review,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub origin: Option<String>,
    pub matched_field: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line_id: Option<String>,
    pub snippet: String,
    /// Intervalos `[start, end)` em índices de `char` seguros dentro de `snippet`.
    #[serde(default)]
    pub highlights: Vec<[usize; 2]>,
    pub score: u8,
}

const SEARCH_DEFAULT_LIMIT: usize = 50;
const SEARCH_MAX_LIMIT: usize = 200;
const SEARCH_SNIPPET_MAX_CHARS: usize = 160;
const SEARCH_SNIPPET_CONTEXT_BEFORE: usize = 50;

fn system_local_offset_ms() -> i64 {
    let local = crate::platform::local_time();
    let local_secs = crate::tasks::model::days_from_civil(
        i64::from(local.year),
        i64::from(local.month),
        i64::from(local.day),
    ) * 86_400
        + i64::from(local.hour) * 3_600
        + i64::from(local.minute) * 60
        + i64::from(local.second);
    let utc_secs = (now_ms() / 1000) as i64;
    let diff_mins = ((local_secs - utc_secs) as f64 / 60.0).round() as i64;
    diff_mins * 60_000
}

fn note_local_date_with_offset(note: &Note, offset_ms: i64) -> String {
    let trimmed = note.start_local.trim();
    if trimmed.len() >= 10 && trimmed.is_char_boundary(10) {
        let prefix = &trimmed[..10];
        if crate::tasks::model::is_valid_date(prefix) {
            return prefix.to_string();
        }
    }
    let local_days = (note.start as i64 + offset_ms).div_euclid(86_400_000);
    let (y, m, d) = crate::tasks::model::civil_from_days(local_days);
    crate::tasks::model::format_date(y, m, d)
}

fn note_matches_view(note: &Note, view: &str) -> bool {
    match view.trim() {
        "trash" => note.deleted_at.is_some(),
        "review" => note.deleted_at.is_none() && note.review == Review::Pending,
        "archived" => note.deleted_at.is_none() && note.review == Review::Archived,
        _ => note.deleted_at.is_none() && note.review != Review::Archived,
    }
}

fn note_matches_origin(note: &Note, origin: &str) -> bool {
    match origin.trim() {
        "idea" => matches!(note.origin.as_deref(), Some("text") | Some("voice")),
        "meeting" => note.origin.as_deref() == Some("meeting"),
        "unknown" => note
            .origin
            .as_deref()
            .map(str::trim)
            .is_none_or(str::is_empty),
        _ => true,
    }
}

fn merge_highlight_ranges(mut ranges: Vec<[usize; 2]>) -> Vec<[usize; 2]> {
    if ranges.is_empty() {
        return ranges;
    }
    ranges.sort_by_key(|r| (r[0], r[1]));
    let mut merged: Vec<[usize; 2]> = Vec::with_capacity(ranges.len());
    for r in ranges {
        if let Some(last) = merged.last_mut() {
            if r[0] <= last[1] {
                last[1] = last[1].max(r[1]);
                continue;
            }
        }
        merged.push(r);
    }
    merged
}

/// Encontra intervalos `[start, end)` em índices de `char` dentro do texto original `text`,
/// comparando com acentos pt-BR dobrados e marcas combinantes ignoradas (`fold_pt_search`).
/// Quando o termo termina numa letra seguida por marcas combinantes (`U+0300..=U+036F`),
/// o intervalo se estende para cobrir base + marcas.
fn find_char_highlights(text: &str, terms: &[&str]) -> Vec<[usize; 2]> {
    if terms.is_empty() || text.is_empty() {
        return Vec::new();
    }
    let orig_chars: Vec<char> = text.chars().collect();
    let mut folded_chars: Vec<char> = Vec::with_capacity(orig_chars.len());
    let mut orig_indices: Vec<usize> = Vec::with_capacity(orig_chars.len());
    for (orig_idx, &ch) in orig_chars.iter().enumerate() {
        for lower in ch.to_lowercase() {
            if is_combining_diacritic(lower) {
                continue;
            }
            folded_chars.push(fold_pt_char(lower));
            orig_indices.push(orig_idx);
        }
    }
    let mut ranges: Vec<[usize; 2]> = Vec::new();
    for term in terms {
        let needle: Vec<char> = term.chars().collect();
        if needle.is_empty() || needle.len() > folded_chars.len() {
            continue;
        }
        let mut i = 0;
        while i + needle.len() <= folded_chars.len() {
            if folded_chars[i..i + needle.len()] == needle[..] {
                let start = orig_indices[i];
                let mut end = orig_indices[i + needle.len() - 1] + 1;
                while end < orig_chars.len() && is_combining_diacritic(orig_chars[end]) {
                    end += 1;
                }
                ranges.push([start, end]);
                i += needle.len();
            } else {
                i += 1;
            }
        }
    }
    merge_highlight_ranges(ranges)
}

fn build_search_snippet(raw: &str, terms: &[&str]) -> (String, Vec<[usize; 2]>) {
    let normalized = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    let chars: Vec<char> = normalized.chars().collect();
    if chars.is_empty() {
        return (String::new(), Vec::new());
    }
    let full_ranges = find_char_highlights(&normalized, terms);
    if chars.len() <= SEARCH_SNIPPET_MAX_CHARS {
        return (normalized, full_ranges);
    }
    let first_hit = full_ranges.first().map(|r| r[0]).unwrap_or(0);
    let first_end = full_ranges.first().map(|r| r[1]).unwrap_or(first_hit);
    let mut win_start = first_hit.saturating_sub(SEARCH_SNIPPET_CONTEXT_BEFORE);
    let mut win_end = (win_start + SEARCH_SNIPPET_MAX_CHARS).min(chars.len());
    if win_end == chars.len() {
        win_start = win_end.saturating_sub(SEARCH_SNIPPET_MAX_CHARS);
    }
    if win_start > 0 && win_start < first_hit {
        if let Some(space) = chars[win_start..first_hit]
            .iter()
            .position(|c| c.is_whitespace())
        {
            let next = win_start + space + 1;
            if next <= first_hit {
                win_start = next;
            }
        }
    }
    if win_end < chars.len() && first_end < win_end {
        if let Some(space) = chars[first_end..win_end]
            .iter()
            .rposition(|c| c.is_whitespace())
        {
            let candidate = first_end + space;
            if candidate > win_start {
                win_end = candidate;
            }
        }
    }
    while win_start < win_end && is_combining_diacritic(chars[win_start]) {
        win_start += 1;
    }
    while win_end < chars.len() && is_combining_diacritic(chars[win_end]) {
        win_end += 1;
    }
    let mut snippet = String::new();
    if win_start > 0 {
        snippet.push('…');
    }
    let core: String = chars[win_start..win_end].iter().collect();
    snippet.push_str(&core);
    if win_end < chars.len() {
        snippet.push('…');
    }
    // Recalcula sobre o snippet final para garantir índices de char sempre seguros.
    let highlights = find_char_highlights(&snippet, terms);
    (snippet, highlights)
}

fn count_matched_terms(folded_text: &str, terms: &[&str]) -> usize {
    terms.iter().filter(|t| folded_text.contains(*t)).count()
}

fn best_match_in_note(
    note: &Note,
    collapsed_query: &str,
    terms: &[&str],
) -> Option<(u8, &'static str, Option<String>, String)> {
    let mut best: Option<(u8, usize, &'static str, Option<String>, String)> = None;
    let mut consider =
        |base_score: u8, field: &'static str, line_id: Option<String>, text: &str| {
            let folded = fold_pt_search(text);
            let matched = count_matched_terms(&folded, terms);
            if matched == 0 {
                return;
            }
            let all_matched = matched == terms.len();
            let score = if all_matched {
                base_score
            } else {
                base_score.saturating_sub(7)
            };
            let better = match best.as_ref() {
                None => true,
                Some((b_score, b_matched, _, _, _)) => {
                    score > *b_score || (score == *b_score && matched > *b_matched)
                }
            };
            if better {
                best = Some((score, matched, field, line_id, text.to_string()));
            }
        };

    let folded_title = fold_pt_search(note.title.trim())
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if !folded_title.is_empty() && folded_title == collapsed_query {
        return Some((100, "title", None, note.title.clone()));
    }

    // Nunca inclui `note.error` ou `note.audio_notice` na busca ou no snippet.
    consider(90, "title", None, &note.title);
    for tag in &note.tags {
        consider(80, "tag", None, tag);
    }
    if let Some(summary) = note.summary.as_deref() {
        consider(75, "summary", None, summary);
    }
    for point in &note.key_points {
        consider(73, "key_point", None, point);
    }
    for todo in &note.todos {
        consider(71, "todo", None, &todo.text);
    }
    for line in &note.lines {
        let lid = (!line.id.is_empty()).then(|| line.id.clone());
        consider(55, "line", lid, &line.text);
    }
    for comment in &note.comments {
        let combined = if comment.character_name.trim().is_empty() {
            comment.content.clone()
        } else {
            format!("{}: {}", comment.character_name, comment.content)
        };
        consider(35, "comment", None, &combined);
    }
    for speaker in &note.speakers {
        consider(20, "speaker", None, &speaker.name);
    }

    best.map(|(score, _, field, line_id, text)| (score, field, line_id, text))
}

fn note_matches_all_terms(note: &Note, terms: &[&str]) -> bool {
    let mut parts: Vec<&str> = Vec::with_capacity(
        4 + note.tags.len()
            + note.key_points.len()
            + note.todos.len()
            + note.speakers.len()
            + note.lines.len()
            + note.comments.len() * 2,
    );
    parts.push(&note.title);
    for tag in &note.tags {
        parts.push(tag);
    }
    if let Some(summary) = note.summary.as_deref() {
        parts.push(summary);
    }
    for p in &note.key_points {
        parts.push(p);
    }
    for todo in &note.todos {
        parts.push(&todo.text);
    }
    for s in &note.speakers {
        parts.push(&s.name);
    }
    for l in &note.lines {
        parts.push(&l.text);
    }
    for c in &note.comments {
        parts.push(&c.character_name);
        parts.push(&c.content);
    }
    let folded_all = fold_pt_search(&parts.join("\n"));
    terms.iter().all(|term| folded_all.contains(term))
}

fn default_note_snippet(note: &Note) -> String {
    if let Some(summary) = note
        .summary
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return summary.to_string();
    }
    if let Some(point) = note
        .key_points
        .iter()
        .map(|s| s.trim())
        .find(|s| !s.is_empty())
    {
        return point.to_string();
    }
    if let Some(line) = note
        .lines
        .iter()
        .map(|l| l.text.trim())
        .find(|s| !s.is_empty())
    {
        return line.to_string();
    }
    String::new()
}

#[cfg(test)]
fn search_notes(notes: &[Note], input: &NotesSearchQuery) -> Vec<NoteSearchHit> {
    search_notes_with_offset(notes, input, None)
}

/// Busca local pura sobre as notas em memória, sem I/O nem caminhos de arquivo.
fn search_notes_with_offset(
    notes: &[Note],
    input: &NotesSearchQuery,
    precomputed_offset_ms: Option<i64>,
) -> Vec<NoteSearchHit> {
    let limit = input
        .limit
        .unwrap_or(SEARCH_DEFAULT_LIMIT)
        .min(SEARCH_MAX_LIMIT);
    if limit == 0 {
        return Vec::new();
    }

    let date_filter = input
        .date
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    if let Some(date) = date_filter {
        if !crate::tasks::model::is_valid_date(date) {
            return Vec::new();
        }
    }
    let offset_ms = if date_filter.is_some() {
        Some(precomputed_offset_ms.unwrap_or_else(system_local_offset_ms))
    } else {
        None
    };

    let folded_query = fold_pt_search(input.query.trim());
    let mut terms: Vec<&str> = Vec::new();
    for word in folded_query.split_whitespace() {
        if !terms.contains(&word) {
            terms.push(word);
        }
    }
    let collapsed_query = folded_query
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");

    let mut hits: Vec<NoteSearchHit> = Vec::new();
    for note in notes {
        if !note_matches_view(note, &input.view) {
            continue;
        }
        if !note_matches_origin(note, &input.origin) {
            continue;
        }
        if let (Some(date), Some(offset)) = (date_filter, offset_ms) {
            if note_local_date_with_offset(note, offset) != date {
                continue;
            }
        }

        if terms.is_empty() {
            let raw = default_note_snippet(note);
            let (snippet, _) = build_search_snippet(&raw, &[]);
            hits.push(NoteSearchHit {
                id: note.id.clone(),
                title: note.title.clone(),
                start: note.start,
                start_local: note.start_local.clone(),
                status: note.status,
                review: note.review,
                origin: note.origin.clone(),
                matched_field: String::new(),
                line_id: None,
                snippet,
                highlights: Vec::new(),
                score: 0,
            });
            continue;
        }

        if !note_matches_all_terms(note, &terms) {
            continue;
        }
        let Some((score, matched_field, line_id, raw_snippet)) =
            best_match_in_note(note, &collapsed_query, &terms)
        else {
            continue;
        };
        let (snippet, highlights) = build_search_snippet(&raw_snippet, &terms);
        hits.push(NoteSearchHit {
            id: note.id.clone(),
            title: note.title.clone(),
            start: note.start,
            start_local: note.start_local.clone(),
            status: note.status,
            review: note.review,
            origin: note.origin.clone(),
            matched_field: matched_field.to_string(),
            line_id,
            snippet,
            highlights,
            score,
        });
    }

    hits.sort_by(|a, b| {
        b.score
            .cmp(&a.score)
            .then_with(|| b.start.cmp(&a.start))
            .then_with(|| a.id.cmp(&b.id))
    });
    hits.truncate(limit);
    hits
}

#[tauri::command]
pub async fn notes_search(
    taker: State<'_, Arc<NoteTaker>>,
    input: NotesSearchQuery,
) -> Result<Vec<NoteSearchHit>, String> {
    let taker = taker.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let date_filter = input
            .date
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        if let Some(date) = date_filter {
            if !crate::tasks::model::is_valid_date(date) {
                return Vec::new();
            }
        }
        let offset_ms = date_filter.map(|_| system_local_offset_ms());
        let snapshot: Vec<Note> = {
            let notes = if input.view.trim() == "trash" {
                taker.trashed.lock_or_recover()
            } else {
                taker.notes.lock_or_recover()
            };
            notes
                .iter()
                .filter(|n| {
                    if !note_matches_view(n, &input.view) || !note_matches_origin(n, &input.origin)
                    {
                        return false;
                    }
                    if let (Some(date), Some(offset)) = (date_filter, offset_ms) {
                        if note_local_date_with_offset(n, offset) != date {
                            return false;
                        }
                    }
                    true
                })
                .cloned()
                .collect()
        };
        search_notes_with_offset(&snapshot, &input, offset_ms)
    })
    .await
    .map_err(|e| format!("Falha ao buscar anotações: {e}"))
}

#[tauri::command]
pub fn notes_get(taker: State<Arc<NoteTaker>>, id: String) -> NoteSnapshot {
    let notes = taker.notes.lock_or_recover();
    let recording = taker
        .recording
        .lock_or_recover()
        .as_ref()
        .map(|r| r.id.clone());
    let working = working_ids(&taker.working.lock_or_recover());
    let snap = snapshot_note(&notes, &id, recording.clone(), working.clone());
    if snap.note.is_some() {
        return snap;
    }
    drop(notes);
    let trashed_note = taker
        .trashed
        .lock_or_recover()
        .iter()
        .find(|n| n.id == id)
        .cloned();
    NoteSnapshot {
        note: trashed_note,
        recording,
        working,
        linked_notes: Vec::new(),
        backlinks: Vec::new(),
    }
}

/// The "Note an idea" shortcut: start the one-voice note, or stop it.
#[tauri::command]
pub async fn notes_idea(app: AppHandle) {
    let _ = tauri::async_runtime::spawn_blocking(move || toggle_idea(&app)).await;
}

#[tauri::command]
pub async fn notes_start(app: AppHandle, mode: Option<String>) -> Result<String, String> {
    let capture_mode = CaptureMode::parse(mode.as_deref());
    tauri::async_runtime::spawn_blocking(move || {
        start(&app, capture_mode).map_err(|e| {
            if e == "models" {
                t("Download the voice model first, in Coucou → Settings → Recognition.")
            } else {
                e
            }
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn notes_stop(app: AppHandle) {
    stop(&app);
}

#[tauri::command]
pub fn notes_rename(
    app: AppHandle,
    taker: State<Arc<NoteTaker>>,
    id: String,
    title: String,
) -> Result<(), String> {
    let title = title.trim().to_string();
    if title.is_empty() {
        if taker.is_trashed(&id) {
            return Err(TRASH_LOCKED_ERR.to_string());
        }
        return Ok(());
    }
    let (renamed, referencing_ids) = {
        let mut notes = taker.notes.lock_or_recover();
        let trashed = taker.trashed.lock_or_recover();
        apply_rename_note_with_trash(&mut notes, &trashed, &id, &title, |n| taker.save(n))
            .map_err(|e| format!("Não foi possível salvar o título ({e})."))?
    };
    if renamed.status == Status::Ready {
        crate::tasks::sync_hook_note_upsert(&app, &renamed);
    }
    let _ = app.emit_to(crate::HUB_LABEL, "notes-changed", &renamed.id);
    for ref_id in referencing_ids {
        let _ = app.emit_to(crate::HUB_LABEL, "notes-changed", &ref_id);
    }
    Ok(())
}

#[tauri::command]
pub fn notes_rename_speaker(
    app: AppHandle,
    taker: State<Arc<NoteTaker>>,
    id: String,
    speaker: String,
    name: String,
) -> Result<(), String> {
    let name = name.trim().to_string();
    if name.is_empty() {
        if taker.is_trashed(&id) {
            return Err(TRASH_LOCKED_ERR.to_string());
        }
        return Ok(());
    }
    taker
        .try_change(&app, &id, |n| {
            if let Some(s) = n.speakers.iter_mut().find(|s| s.id == speaker) {
                s.name = name;
            }
        })
        .map(|_| ())
        .map_err(|e| format!("Não foi possível renomear o participante ({e})."))
}

#[tauri::command]
pub fn notes_toggle_todo(
    app: AppHandle,
    taker: State<Arc<NoteTaker>>,
    id: String,
    todo: String,
) -> Result<(), String> {
    taker
        .try_change(&app, &id, |n| {
            if let Some(t) = n.todos.iter_mut().find(|t| t.id == todo) {
                t.done = !t.done;
            }
        })
        .map(|_| ())
        .map_err(|e| format!("Não foi possível atualizar a ação ({e})."))
}

/// Um resumo regerado troca os ids dos itens: o item com o mesmo texto (sem acento nem caixa)
/// continua marcado como tarefa.
pub fn carry_task_links(old: &[Todo], mut new: Vec<Todo>) -> Vec<Todo> {
    for todo in &mut new {
        let key = fold_pt_trimmed(&todo.text);
        todo.task_id = old
            .iter()
            .find(|o| o.task_id.is_some() && fold_pt_trimmed(&o.text) == key)
            .and_then(|o| o.task_id.clone());
    }
    new
}

/// "Virar tarefa": cria uma tarefa por item, no máximo. Um item que já tem `task_id` só devolve a nota.
#[cfg(test)]
fn virar_tarefa(
    notes: &mut [Note],
    id: &str,
    todo_id: &str,
    create: impl FnOnce(String) -> Result<String, String>,
) -> Result<Note, String> {
    virar_tarefa_with_trash(notes, &[], id, todo_id, create)
}

fn virar_tarefa_with_trash(
    notes: &mut [Note],
    trashed: &[Note],
    id: &str,
    todo_id: &str,
    create: impl FnOnce(String) -> Result<String, String>,
) -> Result<Note, String> {
    let note = match notes.iter_mut().find(|n| n.id == id) {
        Some(note) => note,
        None if trashed.iter().any(|n| n.id == id) => return Err(TRASH_LOCKED_ERR.to_string()),
        None => return Err("Nota não encontrada.".to_string()),
    };
    let item = note
        .todos
        .iter_mut()
        .find(|t| t.id == todo_id)
        .ok_or("Item não encontrado.")?;
    if item.task_id.is_none() {
        item.task_id = Some(create(item.text.clone())?);
    }
    Ok(note.clone())
}

/// Vincula um item de `Note.todos` a um `task_id` já criado (sem sobrescrever vínculo existente).
/// Devolve `Some(note)` apenas quando a nota mudou e precisa ser gravada em disco.
pub(crate) fn link_todo_in_slice(
    notes: &mut [Note],
    note_id: &str,
    todo_id: &str,
    task_id: &str,
) -> Option<Note> {
    let note = notes.iter_mut().find(|n| n.id == note_id)?;
    let item = note.todos.iter_mut().find(|t| t.id == todo_id)?;
    if item.task_id.is_some() {
        return None;
    }
    item.task_id = Some(task_id.to_string());
    Some(note.clone())
}

/// Grava `task_id` no item correspondente de `Note.todos` (padrão lock-and-save de
/// `notes_virar_tarefa`) e emite `notes-changed` para o Hub.
pub fn link_todo_to_task(
    app: &AppHandle,
    note_id: &str,
    todo_id: &str,
    task_id: &str,
) -> Result<bool, String> {
    let Some(taker) = get(app) else {
        return Ok(false);
    };
    let updated = {
        let mut notes = taker.notes.lock_or_recover();
        link_todo_in_slice(&mut notes, note_id, todo_id, task_id)
    };
    let Some(note) = updated else {
        return Ok(false);
    };
    taker.save(&note)?;
    let _ = app.emit_to(crate::HUB_LABEL, "notes-changed", &note.id);
    Ok(true)
}

#[tauri::command]
pub fn notes_virar_tarefa(
    app: AppHandle,
    taker: State<Arc<NoteTaker>>,
    id: String,
    todo: String,
) -> Result<Note, String> {
    // Segura o lock das notas durante a criação: dois cliques seguidos não criam duas tarefas.
    let note = {
        let mut notes = taker.notes.lock_or_recover();
        let trashed = taker.trashed.lock_or_recover();
        virar_tarefa_with_trash(&mut notes, &trashed, &id, &todo, |text| {
            crate::tasks::create_plain(&app, text).map(|item| item.id)
        })?
    };
    taker.save(&note).map_err(|e| {
        format!("A tarefa foi criada, mas a nota não pôde ser salva ({e}). Tente de novo.")
    })?;
    let _ = app.emit_to(crate::HUB_LABEL, "notes-changed", &note.id);
    Ok(note)
}

/// Manter / Arquivar / Restaurar / Enviar para revisão. Grava antes de publicar:
/// se o disco falhar, o estado anterior continua e o erro volta para a tela.
#[tauri::command]
pub fn notes_set_review(
    app: AppHandle,
    taker: State<Arc<NoteTaker>>,
    id: String,
    action: String,
) -> Result<Note, String> {
    let action = ReviewAction::parse(&action)?;
    let mut result = Ok(());
    let note = taker.try_change(&app, &id, |n| result = apply_review(n, action))?;
    result.map(|_| note)
}

/// Cria uma tarefa por nota, no máximo. Se a nota já tem `task_id` só devolve a nota;
/// se uma tarefa com origem nesta nota já existe (falha entre criar e gravar), adota
/// essa em vez de criar outra. A nota só sai de Revisar depois de gravada com o vínculo.
#[cfg(test)]
fn note_to_task(
    notes: &mut [Note],
    id: &str,
    title: &str,
    find_existing: impl FnOnce() -> Option<String>,
    create: impl FnOnce(String) -> Result<String, String>,
    save: impl FnOnce(&Note) -> Result<(), String>,
) -> Result<Note, String> {
    note_to_task_with_trash(notes, &[], id, title, find_existing, create, save)
}

fn note_to_task_with_trash(
    notes: &mut [Note],
    trashed: &[Note],
    id: &str,
    title: &str,
    find_existing: impl FnOnce() -> Option<String>,
    create: impl FnOnce(String) -> Result<String, String>,
    save: impl FnOnce(&Note) -> Result<(), String>,
) -> Result<Note, String> {
    let title = title.trim();
    if title.is_empty() {
        return Err("Dê um título para a tarefa.".into());
    }
    if title.chars().count() > 200 {
        return Err("O título da tarefa passa de 200 caracteres.".into());
    }
    let slot = match notes.iter_mut().find(|n| n.id == id) {
        Some(slot) => slot,
        None if trashed.iter().any(|n| n.id == id) => return Err(TRASH_LOCKED_ERR.to_string()),
        None => return Err("Nota não encontrada.".to_string()),
    };
    if matches!(slot.status, Status::Recording | Status::Processing) {
        return Err("Espere a nota terminar de ser gravada e transcrita.".into());
    }
    if slot.task_id.is_some() {
        return Ok(slot.clone());
    }
    let task_id = match find_existing() {
        Some(existing) => existing,
        None => create(title.to_string())?,
    };
    let mut draft = slot.clone();
    draft.task_id = Some(task_id);
    draft.review = Review::Kept;
    save(&draft).map_err(|e| format!("A tarefa foi criada, mas a nota não pôde ser salva ({e}). Tente de novo: não será duplicada."))?;
    *slot = draft.clone();
    Ok(draft)
}

#[tauri::command]
pub fn notes_to_task(
    app: AppHandle,
    taker: State<Arc<NoteTaker>>,
    id: String,
    title: String,
) -> Result<Note, String> {
    let excerpt = taker.note(&id).map(|n| n.title).unwrap_or_default();
    let note = {
        // Lock preso durante a criação: clique duplo não cria duas tarefas.
        // Ordem de locks: `notes` -> `tasks.local`. O módulo de tarefas nunca toca em `notes`
        // (nem os eventos que ele emite têm ouvinte em Rust), então não há inversão nem reentrada.
        let mut notes = taker.notes.lock_or_recover();
        let trashed = taker.trashed.lock_or_recover();
        note_to_task_with_trash(
            &mut notes,
            &trashed,
            &id,
            &title,
            || crate::tasks::find_by_source(&app, &id, NOTE_TASK_ITEM),
            |text| {
                crate::tasks::create_from_note(&app, text, &id, NOTE_TASK_ITEM, &excerpt)
                    .map(|i| i.id)
            },
            |n| taker.save(n),
        )?
    };
    let _ = app.emit_to(crate::HUB_LABEL, "notes-changed", &note.id);
    Ok(note)
}

/// `item_id` da origem das tarefas criadas a partir da nota inteira.
const NOTE_TASK_ITEM: &str = "note";

#[cfg(test)]
fn apply_link_note(
    notes: &mut [Note],
    source_id: &str,
    target_id: &str,
    save: impl FnOnce(&Note) -> Result<(), String>,
) -> Result<Note, String> {
    apply_link_note_with_trash(notes, &[], source_id, target_id, save)
}

fn apply_link_note_with_trash(
    notes: &mut [Note],
    trashed: &[Note],
    source_id: &str,
    target_id: &str,
    save: impl FnOnce(&Note) -> Result<(), String>,
) -> Result<Note, String> {
    let source_id = source_id.trim();
    let target_id = target_id.trim();
    if source_id.is_empty() || target_id.is_empty() {
        return Err("Informe as notas de origem e destino.".into());
    }
    if source_id == target_id {
        return Err("Não é possível vincular uma nota a ela mesma.".into());
    }
    if !notes.iter().any(|n| n.id == source_id) {
        if trashed.iter().any(|n| n.id == source_id) {
            return Err(TRASH_LOCKED_ERR.to_string());
        }
        return Err("Nota não encontrada.".into());
    }
    if !notes.iter().any(|n| n.id == target_id) {
        if trashed.iter().any(|n| n.id == target_id) {
            return Err(TRASH_LINK_TARGET_ERR.to_string());
        }
        return Err("Nota de destino não encontrada.".into());
    }
    apply_change_checked_with_trash(
        notes,
        trashed,
        source_id,
        |n| {
            if !n.linked_note_ids.iter().any(|id| id == target_id) {
                n.linked_note_ids.push(target_id.to_string());
            }
            Ok(())
        },
        save,
    )
}

#[cfg(test)]
fn apply_unlink_note(
    notes: &mut [Note],
    source_id: &str,
    target_id: &str,
    save: impl FnOnce(&Note) -> Result<(), String>,
) -> Result<Note, String> {
    apply_unlink_note_with_trash(notes, &[], source_id, target_id, save)
}

fn apply_unlink_note_with_trash(
    notes: &mut [Note],
    trashed: &[Note],
    source_id: &str,
    target_id: &str,
    save: impl FnOnce(&Note) -> Result<(), String>,
) -> Result<Note, String> {
    let source_id = source_id.trim();
    let target_id = target_id.trim();
    if source_id.is_empty() || target_id.is_empty() {
        return Err("Informe as notas de origem e destino.".into());
    }
    apply_change_checked_with_trash(
        notes,
        trashed,
        source_id,
        |n| {
            n.linked_note_ids.retain(|id| id != target_id);
            Ok(())
        },
        save,
    )
}

#[tauri::command]
pub fn notes_link(
    app: AppHandle,
    taker: State<Arc<NoteTaker>>,
    source_id: String,
    target_id: String,
) -> Result<Note, String> {
    let updated = {
        let mut notes = taker.notes.lock_or_recover();
        let trashed = taker.trashed.lock_or_recover();
        apply_link_note_with_trash(&mut notes, &trashed, &source_id, &target_id, |n| {
            taker.save(n)
        })?
    };
    let _ = app.emit_to(crate::HUB_LABEL, "notes-changed", &updated.id);
    let trimmed_target = target_id.trim();
    if !trimmed_target.is_empty() && trimmed_target != updated.id {
        let _ = app.emit_to(crate::HUB_LABEL, "notes-changed", trimmed_target);
    }
    Ok(updated)
}

#[tauri::command]
pub fn notes_unlink(
    app: AppHandle,
    taker: State<Arc<NoteTaker>>,
    source_id: String,
    target_id: String,
) -> Result<Note, String> {
    let updated = {
        let mut notes = taker.notes.lock_or_recover();
        let trashed = taker.trashed.lock_or_recover();
        apply_unlink_note_with_trash(&mut notes, &trashed, &source_id, &target_id, |n| {
            taker.save(n)
        })?
    };
    let _ = app.emit_to(crate::HUB_LABEL, "notes-changed", &updated.id);
    let trimmed_target = target_id.trim();
    if !trimmed_target.is_empty() && trimmed_target != updated.id {
        let _ = app.emit_to(crate::HUB_LABEL, "notes-changed", trimmed_target);
    }
    Ok(updated)
}

fn move_note_to_trash(
    notes_root: &std::path::Path,
    active: &mut Vec<Note>,
    trashed: &mut Vec<Note>,
    id: &str,
    now: u64,
) -> Result<Note, String> {
    if !is_valid_note_id(id) {
        return Err("Identificador de anotação inválido.".into());
    }
    let pos = active
        .iter()
        .position(|n| n.id == id)
        .ok_or_else(|| "Nota não encontrada.".to_string())?;
    if matches!(active[pos].status, Status::Recording | Status::Processing) {
        return Err(
            "Não é possível excluir uma anotação enquanto ela está sendo gravada ou processada."
                .into(),
        );
    }
    let mut draft = active[pos].clone();
    draft.deleted_at = Some(now);

    let src = notes_root.join(id);
    let dst = trash_folder_in(notes_root).join(id);
    if src.exists() {
        persist_note(&src, &draft)
            .map_err(|err| format!("Não foi possível salvar a anotação na Lixeira ({err})."))?;
        if let Err(err) = move_dir(&src, &dst, true) {
            let _ = persist_note(&src, &active[pos]);
            return Err(format!(
                "Não foi possível mover a anotação para a Lixeira ({err})."
            ));
        }
    } else {
        persist_note(&dst, &draft)
            .map_err(|err| format!("Não foi possível salvar a anotação na Lixeira ({err})."))?;
    }

    active.remove(pos);
    trashed.retain(|n| n.id != id);
    trashed.push(draft.clone());
    trashed.sort_by(|a, b| {
        b.deleted_at
            .unwrap_or(0)
            .cmp(&a.deleted_at.unwrap_or(0))
            .then_with(|| b.start.cmp(&a.start))
    });
    Ok(draft)
}

fn restore_note_from_trash(
    notes_root: &std::path::Path,
    active: &mut Vec<Note>,
    trashed: &mut Vec<Note>,
    id: &str,
) -> Result<Note, String> {
    if !is_valid_note_id(id) {
        return Err("Identificador de anotação inválido.".into());
    }
    let pos = trashed
        .iter()
        .position(|n| n.id == id)
        .ok_or_else(|| "Nota não encontrada na Lixeira.".to_string())?;
    let mut draft = trashed[pos].clone();
    draft.deleted_at = None;

    let src = trash_folder_in(notes_root).join(id);
    let dst = notes_root.join(id);
    if !active.iter().any(|n| n.id == id) {
        remover_sobra_sem_nota(notes_root, id);
    }
    if active.iter().any(|n| n.id == id) || dst.exists() {
        return Err("Já existe uma anotação ativa com este identificador.".into());
    }
    let had_src = src.exists();
    if had_src {
        move_dir(&src, &dst, false)
            .map_err(|e| format!("Não foi possível restaurar a anotação ({e})."))?;
    }
    if let Err(err) = persist_note(&dst, &draft) {
        if had_src {
            let _ = move_dir(&dst, &src, false);
        }
        return Err(format!(
            "Não foi possível salvar a anotação restaurada ({err})."
        ));
    }

    trashed.remove(pos);
    active.push(draft.clone());
    active.sort_by_key(|a| std::cmp::Reverse(a.start));
    Ok(draft)
}

fn purge_note_from_trash(
    notes_root: &std::path::Path,
    trashed: &mut Vec<Note>,
    id: &str,
) -> Result<bool, String> {
    if !is_valid_note_id(id) {
        return Err("Identificador de anotação inválido.".into());
    }
    let dir = trash_folder_in(notes_root).join(id);
    let existed_on_disk = dir.exists();
    let before = trashed.len();
    delete_note_dir(&dir)?;
    remover_sobra_sem_nota(notes_root, id);
    trashed.retain(|n| n.id != id);
    // Com a nota ativa no disco, a marca de exclusão não pode ir ao sync.
    if nota_ativa_no_disco(notes_root, id) {
        return Ok(false);
    }
    Ok(existed_on_disk || trashed.len() != before)
}

struct EmptyTrashOutcome {
    removed: usize,
    purged_ids: Vec<String>,
    first_error: Option<String>,
}

fn empty_trash_dir_with(
    notes_root: &std::path::Path,
    trashed: &mut Vec<Note>,
    mut delete_dir: impl FnMut(&std::path::Path) -> Result<(), String>,
) -> EmptyTrashOutcome {
    let trash_root = trash_folder_in(notes_root);
    let mut removed = 0usize;
    let mut purged_ids: Vec<String> = Vec::new();
    let mut failed_ids: HashSet<String> = HashSet::new();
    let mut first_error: Option<String> = None;
    let ids: Vec<String> = trashed.iter().map(|n| n.id.clone()).collect();
    for id in ids {
        match delete_dir(&trash_root.join(&id)) {
            Ok(()) => {
                remover_sobra_sem_nota(notes_root, &id);
                trashed.retain(|n| n.id != id);
                if !nota_ativa_no_disco(notes_root, &id) {
                    purged_ids.push(id);
                }
                removed += 1;
            }
            Err(err) => {
                failed_ids.insert(id);
                if first_error.is_none() {
                    first_error = Some(err);
                }
            }
        }
    }
    if let Ok(entries) = std::fs::read_dir(&trash_root) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                let name_opt = entry.file_name().to_str().map(|s| s.to_string());
                if name_opt
                    .as_deref()
                    .is_some_and(|name| failed_ids.contains(name))
                {
                    continue;
                }
                match delete_dir(&path) {
                    Ok(()) => {
                        if let Some(name) = name_opt {
                            remover_sobra_sem_nota(notes_root, &name);
                            if is_valid_note_id(&name)
                                && !purged_ids.iter().any(|id| id == &name)
                                && !nota_ativa_no_disco(notes_root, &name)
                            {
                                purged_ids.push(name);
                            }
                        }
                    }
                    Err(err) => {
                        if first_error.is_none() {
                            first_error = Some(err);
                        }
                    }
                }
            } else {
                let _ = std::fs::remove_file(&path);
            }
        }
    }
    EmptyTrashOutcome {
        removed,
        purged_ids,
        first_error,
    }
}

fn empty_trash_dir(notes_root: &std::path::Path, trashed: &mut Vec<Note>) -> EmptyTrashOutcome {
    empty_trash_dir_with(notes_root, trashed, delete_note_dir)
}

#[tauri::command]
pub fn notes_delete(
    app: AppHandle,
    taker: State<Arc<NoteTaker>>,
    id: String,
) -> Result<(), String> {
    if taker
        .recording
        .lock_or_recover()
        .as_ref()
        .is_some_and(|r| r.id == id)
        || taker.working.lock_or_recover().contains_key(&id)
    {
        return Err(
            "Não é possível excluir uma anotação enquanto ela está sendo gravada ou processada."
                .into(),
        );
    }
    {
        let mut active = taker.notes.lock_or_recover();
        let mut trashed = taker.trashed.lock_or_recover();
        move_note_to_trash(&folder(), &mut active, &mut trashed, &id, now_ms())?;
    }
    // A marca de exclusão do sync é definitiva (CONTRATO-SYNC.md) e só é enfileirada quando a
    // nota sai da Lixeira em definitivo (exclusão permanente, esvaziar ou expiração de 30 dias).
    // Ainda assim, remove eventual pasta ativa recriada no mesmo instante por comentário remoto.
    // A nota já está na Lixeira: falha aqui não desfaz a exclusão.
    if let Err(err) = delete_note_dir(&note_dir(&id)) {
        crate::log::line(format!("Pasta ativa da anotação não removida ({err})."));
    }
    let _ = app.emit_to(crate::HUB_LABEL, "notes-changed", &id);
    Ok(())
}

#[tauri::command]
pub fn notes_restore(
    app: AppHandle,
    taker: State<Arc<NoteTaker>>,
    id: String,
) -> Result<Note, String> {
    let restored = {
        let mut active = taker.notes.lock_or_recover();
        let mut trashed = taker.trashed.lock_or_recover();
        restore_note_from_trash(&folder(), &mut active, &mut trashed, &id)?
    };
    crate::tasks::sync_hook_note_upsert(&app, &restored);
    let _ = app.emit_to(crate::HUB_LABEL, "notes-changed", &restored.id);
    Ok(restored)
}

#[tauri::command]
pub fn notes_purge(app: AppHandle, taker: State<Arc<NoteTaker>>, id: String) -> Result<(), String> {
    let purged = {
        let mut trashed = taker.trashed.lock_or_recover();
        purge_note_from_trash(&folder(), &mut trashed, &id)?
    };
    if purged {
        crate::tasks::sync_hook_note_deleted(&app, &id);
    }
    let _ = app.emit_to(crate::HUB_LABEL, "notes-changed", &id);
    Ok(())
}

#[tauri::command]
pub fn notes_empty_trash(app: AppHandle, taker: State<Arc<NoteTaker>>) -> Result<usize, String> {
    let outcome = {
        let mut trashed = taker.trashed.lock_or_recover();
        empty_trash_dir(&folder(), &mut trashed)
    };
    let any_purged = !outcome.purged_ids.is_empty();
    for id in outcome.purged_ids {
        crate::tasks::sync_hook_note_deleted(&app, &id);
    }
    if any_purged || outcome.removed > 0 || outcome.first_error.is_none() {
        let _ = app.emit_to(crate::HUB_LABEL, "notes-changed", "");
    }
    if let Some(err) = outcome.first_error {
        return Err(err);
    }
    Ok(outcome.removed)
}

fn delete_note_dir(dir: &std::path::Path) -> Result<(), String> {
    match std::fs::remove_dir_all(dir) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("Não foi possível excluir a anotação ({e}).")),
    }
}

fn clean_opt(value: Option<String>) -> Option<String> {
    value
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn apply_update_summary(note: &mut Note, summary: &str) {
    let trimmed = summary.trim().to_string();
    note.summary = if trimmed.is_empty() {
        None
    } else {
        Some(trimmed)
    };
    note.summary_edited = true;
}

fn apply_update_key_points(note: &mut Note, key_points: Vec<String>) {
    note.key_points = key_points
        .into_iter()
        .map(|p| p.trim().to_string())
        .filter(|p| !p.is_empty())
        .collect();
    note.summary_edited = true;
}

fn apply_add_todo(
    note: &mut Note,
    text: &str,
    owner: Option<String>,
    due: Option<String>,
) -> Result<(), String> {
    let trimmed = text.trim().to_string();
    if trimmed.is_empty() {
        return Err("Escreva o texto da ação antes de salvar.".into());
    }
    note.todos.push(Todo {
        id: crate::flow::text::new_id(),
        text: trimmed,
        owner: clean_opt(owner),
        due: clean_opt(due),
        done: false,
        task_id: None,
    });
    note.summary_edited = true;
    Ok(())
}

fn apply_update_todo(
    note: &mut Note,
    todo_id: &str,
    text: &str,
    owner: Option<String>,
    due: Option<String>,
) -> Result<(), String> {
    let trimmed = text.trim().to_string();
    if trimmed.is_empty() {
        return Err("O texto da ação não pode ficar vazio.".into());
    }
    let item = note
        .todos
        .iter_mut()
        .find(|t| t.id == todo_id)
        .ok_or_else(|| "Ação não encontrada.".to_string())?;
    item.text = trimmed;
    item.owner = clean_opt(owner);
    item.due = clean_opt(due);
    note.summary_edited = true;
    Ok(())
}

fn apply_delete_todo(note: &mut Note, todo_id: &str) -> Result<(), String> {
    let before = note.todos.len();
    note.todos.retain(|t| t.id != todo_id);
    if note.todos.len() == before {
        return Err("Ação não encontrada.".into());
    }
    note.summary_edited = true;
    Ok(())
}

fn apply_update_line(note: &mut Note, line_id: &str, text: &str) -> Result<(), String> {
    let trimmed = text.trim().to_string();
    if trimmed.is_empty() {
        return Err("O texto da transcrição não pode ficar vazio.".into());
    }
    let line = note
        .lines
        .iter_mut()
        .find(|l| l.id == line_id)
        .ok_or_else(|| "Trecho da transcrição não encontrado.".to_string())?;
    line.text = trimmed;
    Ok(())
}

#[tauri::command]
pub fn notes_update_summary(
    app: AppHandle,
    taker: State<Arc<NoteTaker>>,
    id: String,
    summary: String,
) -> Result<Note, String> {
    taker
        .try_change_with_wikilink_sync(&app, &id, |n| {
            apply_update_summary(n, &summary);
            Ok(())
        })
        .map_err(|e| format!("Não foi possível salvar o resumo ({e})."))
}

#[tauri::command]
pub fn notes_update_key_points(
    app: AppHandle,
    taker: State<Arc<NoteTaker>>,
    id: String,
    key_points: Vec<String>,
) -> Result<Note, String> {
    taker
        .try_change_with_wikilink_sync(&app, &id, |n| {
            apply_update_key_points(n, key_points);
            Ok(())
        })
        .map_err(|e| format!("Não foi possível salvar os pontos principais ({e})."))
}

#[tauri::command]
pub fn notes_add_todo(
    app: AppHandle,
    taker: State<Arc<NoteTaker>>,
    id: String,
    text: String,
    owner: Option<String>,
    due: Option<String>,
) -> Result<Note, String> {
    taker
        .try_change_checked(&app, &id, |n| apply_add_todo(n, &text, owner, due))
        .map_err(|e| format!("Não foi possível adicionar a ação ({e})."))
}

#[tauri::command]
pub fn notes_update_todo(
    app: AppHandle,
    taker: State<Arc<NoteTaker>>,
    id: String,
    todo_id: String,
    text: String,
    owner: Option<String>,
    due: Option<String>,
) -> Result<Note, String> {
    taker
        .try_change_checked(&app, &id, |n| {
            apply_update_todo(n, &todo_id, &text, owner, due)
        })
        .map_err(|e| format!("Não foi possível atualizar a ação ({e})."))
}

#[tauri::command]
pub fn notes_delete_todo(
    app: AppHandle,
    taker: State<Arc<NoteTaker>>,
    id: String,
    todo_id: String,
) -> Result<Note, String> {
    taker
        .try_change_checked(&app, &id, |n| apply_delete_todo(n, &todo_id))
        .map_err(|e| format!("Não foi possível excluir a ação ({e})."))
}

#[tauri::command]
pub fn notes_update_line(
    app: AppHandle,
    taker: State<Arc<NoteTaker>>,
    id: String,
    line_id: String,
    text: String,
) -> Result<Note, String> {
    taker
        .try_change_with_wikilink_sync(&app, &id, |n| apply_update_line(n, &line_id, &text))
        .map_err(|e| format!("Não foi possível salvar o trecho da transcrição ({e})."))
}

#[tauri::command]
pub fn notes_templates_list() -> Vec<templates::SummaryTemplate> {
    templates::load_templates()
}

#[tauri::command]
pub fn notes_templates_save(
    app: AppHandle,
    template: templates::SummaryTemplateInput,
) -> Result<Vec<templates::SummaryTemplate>, String> {
    let list = templates::save_custom_template(template)?;
    let _ = app.emit_to(crate::HUB_LABEL, "notes-templates-changed", ());
    Ok(list)
}

#[tauri::command]
pub fn notes_templates_delete(
    app: AppHandle,
    id: String,
) -> Result<Vec<templates::SummaryTemplate>, String> {
    let list = templates::delete_custom_template(&id)?;
    let _ = app.emit_to(crate::HUB_LABEL, "notes-templates-changed", ());
    Ok(list)
}

#[tauri::command]
pub fn notes_summarize(
    app: AppHandle,
    id: String,
    template_id: Option<String>,
    custom_instruction: Option<String>,
) {
    std::thread::spawn(move || summarize(&app, &id, template_id, custom_instruction));
}

#[tauri::command]
pub fn notes_retry(app: AppHandle, id: String) {
    std::thread::spawn(move || process(&app, &id));
}

#[tauri::command]
pub fn notes_create_text(
    app: AppHandle,
    taker: State<Arc<NoteTaker>>,
    title: Option<String>,
    text: String,
) -> Result<Note, String> {
    let trimmed = text.trim().to_string();
    if trimmed.is_empty() {
        return Err("Escreva uma ideia ou pensamento antes de salvar.".into());
    }
    let id = crate::flow::text::new_id();
    let now = now_ms();
    let stamp = local_stamp();
    let app_name = crate::flow::os::foreground_app()
        .filter(|(pid, _)| !crate::flow::is_shell(pid))
        .map(|(_, name)| name);
    let mut note = create_text_note_record(
        id.clone(),
        title.as_deref(),
        &trimmed,
        now,
        stamp,
        t("Me"),
        app_name,
    );
    // Resolve wikilinks inline contra as notas ativas e confirma no disco antes de publicar.
    let newly_linked = {
        let mut notes = taker.notes.lock_or_recover();
        let added = sync_note_wikilinks(&mut note, &notes);
        taker.save(&note).map_err(|e| {
            format!(
                "Não foi possível salvar a anotação ({e}). O texto continua no campo: tente de novo."
            )
        })?;
        notes.insert(0, note.clone());
        added
    };
    crate::tasks::sync_hook_note_upsert(&app, &note);
    let _ = app.emit_to(crate::HUB_LABEL, "notes-changed", &id);
    for target_id in newly_linked {
        if target_id != id {
            let _ = app.emit_to(crate::HUB_LABEL, "notes-changed", &target_id);
        }
    }
    let _ = app.emit_to(crate::island::WINDOW_LABEL, "note-created", &id);

    let bg_app = app.clone();
    let bg_id = id.clone();
    std::thread::spawn(move || {
        let engine = crate::flow::get(&bg_app)
            .map(|f| f.store.lock_or_recover().prefs.summary_engine)
            .unwrap_or_default();
        if engine != SummaryEngine::Off && trimmed.chars().count() >= 40 {
            summarize(&bg_app, &bg_id, None, None);
        }
        maybe_generate_auto_comments(&bg_app, &bg_id, false);
    });
    Ok(note)
}

#[tauri::command]
pub fn notes_add_comment(
    app: AppHandle,
    taker: State<Arc<NoteTaker>>,
    id: String,
    content: String,
    reply_to_id: Option<String>,
) -> Result<Note, String> {
    let trimmed = content.trim().to_string();
    if trimmed.is_empty() {
        return Err("Escreva um comentário antes de enviar.".into());
    }
    let user_comment_id = crate::flow::text::new_id();
    let comment = personas::NoteComment {
        id: user_comment_id.clone(),
        character_id: "user".to_string(),
        character_name: "Você".to_string(),
        author_kind: "user".to_string(),
        content: trimmed.clone(),
        reply_to_id: reply_to_id.clone(),
        created_at: now_ms(),
    };
    let comment_for_sync = comment.clone();
    let updated = taker.try_change(&app, &id, |n| {
        n.comments.push(comment);
    })?;
    crate::tasks::sync_hook_comment_created(&app, &id, &comment_for_sync);

    let bg_app = app.clone();
    std::thread::spawn(move || {
        handle_user_comment_replies(
            &bg_app,
            &id,
            &user_comment_id,
            &trimmed,
            reply_to_id.as_deref(),
        );
    });
    Ok(updated)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NotesOlderSyncStatus {
    pub peer_supports_note: bool,
    pub older_count: usize,
}

#[tauri::command]
pub fn notes_sync_older_status(
    app: AppHandle,
    taker: State<Arc<NoteTaker>>,
) -> NotesOlderSyncStatus {
    let notes = taker.notes.lock_or_recover().clone();
    let (peer_supports_note, older_count) = crate::tasks::notes_older_sync_status(&app, &notes);
    NotesOlderSyncStatus {
        peer_supports_note,
        older_count,
    }
}

#[tauri::command]
pub fn notes_enqueue_older_notes(
    app: AppHandle,
    taker: State<Arc<NoteTaker>>,
) -> Result<usize, String> {
    let notes = taker.notes.lock_or_recover().clone();
    crate::tasks::enqueue_older_notes_for_sync(&app, &notes)
}

#[tauri::command]
pub fn notes_delete_comment(
    app: AppHandle,
    taker: State<Arc<NoteTaker>>,
    id: String,
    comment_id: String,
) -> Result<Note, String> {
    let mut removed = false;
    let updated = taker.try_change(&app, &id, |n| {
        let before = n.comments.len();
        n.comments.retain(|c| c.id != comment_id);
        removed = n.comments.len() != before;
    })?;
    if removed {
        crate::tasks::sync_hook_comment_deleted(&app, &id, &comment_id);
    }
    Ok(updated)
}

#[tauri::command]
pub fn notes_generate_comments(
    app: AppHandle,
    taker: State<Arc<NoteTaker>>,
    id: String,
) -> Result<(), String> {
    if taker.is_trashed(&id) {
        return Err(TRASH_LOCKED_ERR.to_string());
    }
    if personas::load_personas().into_iter().all(|p| !p.enabled) {
        return Err("Importe ou ative ao menos uma persona para comentar.".into());
    }
    std::thread::spawn(move || maybe_generate_auto_comments(&app, &id, true));
    Ok(())
}

#[tauri::command]
pub fn personas_state() -> personas::PersonasState {
    personas::load_state()
}

#[tauri::command]
pub fn personas_import(app: AppHandle, raw: String) -> Result<personas::PersonasState, String> {
    let imported = personas::parse_import_json(&raw)?;
    let guards = personas::load_sync_guards_in(&personas::store_dir());
    let merged = personas::merge_imported_with_guards(personas::load_personas(), imported, &guards);
    personas::save_personas(&merged)?;
    let _ = app.emit_to(crate::HUB_LABEL, "personas-changed", ());
    Ok(personas::load_state())
}

#[tauri::command]
pub fn personas_toggle(
    app: AppHandle,
    id: String,
    enabled: bool,
) -> Result<personas::PersonasState, String> {
    if let Some(res) = crate::tasks::sync_hook_persona_toggle(&app, &id, enabled) {
        res?;
    } else {
        let mut all = personas::load_personas();
        let target = all
            .iter_mut()
            .find(|p| p.id == id)
            .ok_or_else(|| "Persona não encontrada.".to_string())?;
        target.enabled = enabled;
        personas::save_personas(&all)?;
    }
    let _ = app.emit_to(crate::HUB_LABEL, "personas-changed", ());
    Ok(personas::load_state())
}

#[tauri::command]
pub fn personas_delete(app: AppHandle, id: String) -> Result<personas::PersonasState, String> {
    if personas::is_persona_synced_in(&personas::store_dir(), &id) {
        return Err("Persona sincronizada do celular só pode ser apagada no celular.".into());
    }
    let mut all = personas::load_personas();
    all.retain(|p| p.id != id);
    personas::save_personas(&all)?;
    let _ = app.emit_to(crate::HUB_LABEL, "personas-changed", ());
    Ok(personas::load_state())
}

#[tauri::command]
pub fn personas_set_primary(app: AppHandle, id: String) -> Result<personas::PersonasState, String> {
    let dir = personas::store_dir();
    let mut all = personas::load_personas();
    if !all.iter().any(|p| p.id == id) {
        return Err("Persona não encontrada.".into());
    }
    if personas::is_persona_synced_in(&dir, &id)
        || all
            .iter()
            .any(|p| p.is_primary_companion && personas::is_persona_synced_in(&dir, &p.id))
    {
        return Err("A persona principal sincronizada é definida pelo celular.".into());
    }
    for p in &mut all {
        p.is_primary_companion = p.id == id;
    }
    personas::save_personas(&all)?;
    let _ = app.emit_to(crate::HUB_LABEL, "personas-changed", ());
    Ok(personas::load_state())
}

#[tauri::command]
pub fn personas_set_comment_settings(
    app: AppHandle,
    enable_character_comment: bool,
    max_comment_characters: usize,
) -> Result<personas::PersonasState, String> {
    let saved = personas::save_comment_settings(personas::CommentSettings {
        enable_character_comment,
        max_comment_characters,
    })?;
    crate::tasks::sync_hook_comment_settings(&app, &saved);
    let _ = app.emit_to(crate::HUB_LABEL, "personas-changed", ());
    Ok(personas::load_state())
}

#[tauri::command]
pub fn personas_reset_defaults(app: AppHandle) -> Result<personas::PersonasState, String> {
    let state = personas::reset_default_personas_in(&personas::store_dir())?;
    let _ = app.emit_to(crate::HUB_LABEL, "personas-changed", ());
    Ok(state)
}

#[tauri::command]
pub async fn personas_sync_adb(app: AppHandle) -> Result<personas::PersonasState, String> {
    let state =
        tauri::async_runtime::spawn_blocking(|| personas::sync_from_adb_in(&personas::store_dir()))
            .await
            .map_err(|e| format!("Falha ao sincronizar via ADB: {e}"))??;
    let _ = app.emit_to(crate::HUB_LABEL, "personas-changed", ());
    Ok(state)
}

#[tauri::command]
pub fn notes_markdown(taker: State<Arc<NoteTaker>>, id: String) -> Option<String> {
    taker.note(&id).map(|n| markdown(&n))
}

/// Windows asks where to save; cancelling the native dialog writes nothing.
#[tauri::command]
pub async fn notes_export(
    window: tauri::WebviewWindow,
    taker: State<'_, Arc<NoteTaker>>,
    id: String,
) -> Result<Option<String>, String> {
    crate::window_guard::only_hub_with_error(&window, "Open the note in Coucou to export it.")?;
    let note = taker.note(&id).ok_or("no such note")?;
    let safe: String = note
        .title
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || c == ' ' || c == '-' {
                c
            } else {
                ' '
            }
        })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let name = if safe.is_empty() {
        "Coucou notes"
    } else {
        &safe
    };
    let owner = window.hwnd().map_err(|error| error.to_string())?.0 as isize;
    let selected = export::choose_path(owner, format!("{name}.md")).await?;
    let content = markdown(&note);
    tauri::async_runtime::spawn_blocking(move || export::write_selected(selected, &content))
        .await
        .map_err(|error| error.to_string())?
}

/// Importa arquivos `.md`, `.markdown` e `.txt` pelo seletor nativo ou por arrastar e soltar.
#[tauri::command]
pub async fn notes_import_files(
    app: AppHandle,
    window: tauri::WebviewWindow,
    taker: State<'_, Arc<NoteTaker>>,
    paths: Option<Vec<String>>,
) -> Result<Option<import::NotesImportSummary>, String> {
    crate::window_guard::only_hub_with_error(
        &window,
        "Abra o Anotador no Lumen para importar notas.",
    )?;

    let selected_paths: Vec<PathBuf> = match paths {
        Some(raw) => raw
            .into_iter()
            .map(|p| p.trim().to_string())
            .filter(|p| !p.is_empty())
            .map(PathBuf::from)
            .collect(),
        None => {
            let picked = rfd::AsyncFileDialog::new()
                .set_parent(&window)
                .set_title("Importar notas em Markdown")
                .add_filter("Markdown e texto", &["md", "markdown", "txt"])
                .pick_files()
                .await;
            let Some(handles) = picked else {
                return Ok(None);
            };
            handles
                .into_iter()
                .map(|handle| handle.path().to_path_buf())
                .collect()
        }
    };

    if selected_paths.is_empty() {
        return Ok(None);
    }

    let now = now_ms();
    let stamp = local_stamp();
    let (parsed_files, mut skipped) = tauri::async_runtime::spawn_blocking(move || {
        import::read_and_parse_batch(&selected_paths, now, &stamp)
    })
    .await
    .map_err(|error| error.to_string())?;

    let me_name = t("Me");
    let mut prepared: Vec<(Note, Option<String>, Vec<String>)> =
        Vec::with_capacity(parsed_files.len());
    let mut prepared_meta: Vec<(String, usize)> = Vec::with_capacity(parsed_files.len());
    for parsed in parsed_files {
        let id = crate::flow::text::new_id();
        let body_chars = parsed.body.chars().count();
        let note = create_imported_note_record(id, &parsed, me_name.clone());
        prepared.push((note, parsed.file_stem, parsed.wikilinks));
        prepared_meta.push((parsed.file_name, body_chars));
    }

    let touched_existing = {
        let existing = taker.notes.lock_or_recover();
        resolve_import_batch_wikilinks(&existing, &mut prepared)
    };

    let mut saved_notes: Vec<Note> = Vec::with_capacity(prepared.len());
    let mut imported: Vec<import::ImportedNoteInfo> = Vec::with_capacity(prepared.len());
    let mut ai_candidates: Vec<(String, usize)> = Vec::new();

    for ((note, _, _), (file_name, body_chars)) in prepared.into_iter().zip(prepared_meta) {
        let id = note.id.clone();
        match taker.save(&note) {
            Ok(()) => {
                imported.push(import::ImportedNoteInfo {
                    id: id.clone(),
                    title: note.title.clone(),
                    file_name,
                    tags: note.tags.clone(),
                });
                ai_candidates.push((id, body_chars));
                saved_notes.push(note);
            }
            Err(_) => {
                skipped.push(import::SkippedImportFile {
                    file_name,
                    reason: "não foi possível salvar a nota".to_string(),
                });
            }
        }
    }

    if !saved_notes.is_empty() {
        let changed_payload = if saved_notes.len() == 1 && touched_existing.is_empty() {
            saved_notes[0].id.clone()
        } else {
            String::new()
        };
        {
            let mut notes = taker.notes.lock_or_recover();
            for note in saved_notes.iter().rev() {
                notes.insert(0, note.clone());
            }
        }
        crate::tasks::sync_hook_notes_imported(&app, &saved_notes);
        let _ = app.emit_to(crate::HUB_LABEL, "notes-changed", &changed_payload);

        if import::should_trigger_import_auto_ai(ai_candidates.len()) {
            let bg_app = app.clone();
            std::thread::spawn(move || {
                let engine = crate::flow::get(&bg_app)
                    .map(|f| f.store.lock_or_recover().prefs.summary_engine)
                    .unwrap_or_default();
                for (note_id, body_chars) in ai_candidates {
                    if engine != SummaryEngine::Off && body_chars >= 40 {
                        summarize(&bg_app, &note_id, None, None);
                    }
                    maybe_generate_auto_comments(&bg_app, &note_id, false);
                }
            });
        }
    }

    Ok(Some(import::NotesImportSummary { imported, skipped }))
}

#[cfg(test)]
mod auto_stop_tests {
    use super::*;

    #[test]
    fn a_forgotten_call_stops_by_itself() {
        let min = |m: u64| Duration::from_secs(m * 60);
        assert_eq!(auto_stop(min(60), min(2)), None);
        assert_eq!(auto_stop(min(60), min(15)), Some(AutoStop::Silence));
        assert_eq!(auto_stop(min(240), min(1)), Some(AutoStop::Length));
        assert_eq!(auto_stop(min(14), min(14)), None);
    }

    #[test]
    fn text_note_creation_backward_compat_and_comment_dedup() {
        let legacy_json = r#"{
            "id": "legacy-1",
            "title": "Nota antiga",
            "start": 1000,
            "status": "ready",
            "speakers": [],
            "lines": [{ "id": "l1", "speaker": "me", "start": 0.0, "end": 1.0, "text": "Conteúdo legado." }]
        }"#;
        let legacy: Note = serde_json::from_str(legacy_json).unwrap();
        assert!(legacy.comments.is_empty());
        assert_eq!(legacy.comment_hash, None);

        let mut note = create_text_note_record(
            "n1".into(),
            None,
            "Ideia sobre arquitetura offline-first para desktop.\nSegunda linha.",
            2000,
            "2026-11-14 10:00".into(),
            "Eu".into(),
            None,
        );
        assert_eq!(
            note.title,
            "Ideia sobre arquitetura offline-first para desktop."
        );
        assert!(!note.title_edited);
        assert_eq!(note.status, Status::Ready);

        let hash = personas::content_hash(&note.title, &plain_transcript(&note));
        let first = personas::NoteComment {
            id: "c1".into(),
            character_id: "clara".into(),
            character_name: "Clara".into(),
            author_kind: "persona".into(),
            content: "Vale definir os limites de cache local.".into(),
            reply_to_id: None,
            created_at: 2100,
        };
        assert_eq!(
            apply_auto_comments_dedup(&mut note, &hash, vec![first.clone()]),
            1
        );
        assert_eq!(note.comments.len(), 1);
        assert_eq!(note.comment_hash.as_deref(), Some(hash.as_str()));

        // Reexecução automática ou duplicada para a mesma persona não duplica comentário.
        assert_eq!(apply_auto_comments_dedup(&mut note, &hash, vec![first]), 0);
        assert_eq!(note.comments.len(), 1);
        assert!(markdown(&note).contains("## Comentários das personas"));
    }
}

#[cfg(test)]
mod virar_tarefa_tests {
    use super::*;

    fn note(id: &str, todos: serde_json::Value) -> Note {
        serde_json::from_value(serde_json::json!({
            "id": id,
            "title": "Call · teste",
            "start": 1000,
            "status": "ready",
            "todos": todos,
        }))
        .unwrap()
    }

    fn todo(id: &str, text: &str) -> serde_json::Value {
        serde_json::json!({ "id": id, "text": text, "done": false })
    }

    #[test]
    fn one_click_makes_one_task_and_a_second_click_does_not_duplicate() {
        let mut notes = vec![note(
            "n1",
            serde_json::json!([todo("a", "Enviar proposta"), todo("b", "Marcar reunião")]),
        )];
        let mut created: Vec<String> = Vec::new();
        let mut create = |text: String| {
            created.push(text);
            Ok(format!("task-{}", created.len()))
        };
        let first = virar_tarefa(&mut notes, "n1", "a", &mut create).unwrap();
        assert_eq!(first.todos[0].task_id.as_deref(), Some("task-1"));
        assert_eq!(first.todos[1].task_id, None, "o outro item não vira tarefa");

        // Segundo clique no mesmo item: nenhuma tarefa nova.
        let second = virar_tarefa(&mut notes, "n1", "a", &mut create).unwrap();
        assert_eq!(second.todos[0].task_id.as_deref(), Some("task-1"));
        drop(create);
        assert_eq!(created, vec!["Enviar proposta".to_string()]);
    }

    #[test]
    fn failed_creation_leaves_the_item_unmarked_and_unknown_ids_are_errors() {
        let mut notes = vec![note("n1", serde_json::json!([todo("a", "Pagar boleto")]))];
        let failed = virar_tarefa(&mut notes, "n1", "a", |_| {
            Err("Escreva o título da tarefa antes de salvar.".into())
        });
        assert!(failed.is_err());
        assert_eq!(notes[0].todos[0].task_id, None);
        assert!(virar_tarefa(&mut notes, "n1", "zz", |_| Ok("x".into())).is_err());
        assert!(virar_tarefa(&mut notes, "outra", "a", |_| Ok("x".into())).is_err());
    }

    #[test]
    fn regenerated_summary_keeps_the_link_for_the_same_text_only() {
        let old: Vec<Todo> = serde_json::from_value(serde_json::json!([
            { "id": "a", "text": "Enviar Proposta", "done": false, "taskId": "task-1" },
            { "id": "b", "text": "Marcar reunião", "done": false },
        ]))
        .unwrap();
        let fresh: Vec<Todo> = serde_json::from_value(serde_json::json!([
            { "id": "x", "text": "enviar proposta", "done": false },
            { "id": "y", "text": "Marcar reunião", "done": false },
            { "id": "z", "text": "Novo item", "done": false },
        ]))
        .unwrap();
        let carried = carry_task_links(&old, fresh);
        assert_eq!(
            carried[0].task_id.as_deref(),
            Some("task-1"),
            "mesmo texto, sem acento nem caixa"
        );
        assert_eq!(
            carried[1].task_id, None,
            "item que não tinha tarefa continua livre"
        );
        assert_eq!(carried[2].task_id, None);
    }
}

#[cfg(test)]
mod persistence_failure_tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "lumen-notes-test-{name}-{}-{}",
            std::process::id(),
            now_ms()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn note(id: &str, title: &str) -> Note {
        serde_json::from_value(serde_json::json!({
            "id": id, "title": title, "start": 1000, "status": "processing"
        }))
        .unwrap()
    }

    fn read_title(dir: &std::path::Path) -> String {
        let text = std::fs::read_to_string(dir.join("note.json")).unwrap();
        serde_json::from_str::<Note>(&text).unwrap().title
    }

    #[test]
    fn persist_note_replaces_atomically_and_leaves_no_temp() {
        let dir = temp_dir("persist");
        persist_note(&dir, &note("n1", "v1")).unwrap();
        persist_note(&dir, &note("n1", "v2")).unwrap();
        assert_eq!(read_title(&dir), "v2");
        let names: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .map(|e| e.file_name())
            .collect();
        assert_eq!(names.len(), 1, "só note.json: {names:?}");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn failed_save_keeps_memory_unchanged_and_reports_the_error() {
        let mut notes = vec![note("n1", "antes")];
        let err = apply_change(
            &mut notes,
            "n1",
            |n| n.title = "depois".into(),
            |_| Err("disco cheio".into()),
        )
        .unwrap_err();
        assert_eq!(err, "disco cheio");
        assert_eq!(notes[0].title, "antes");
        // Tentativa posterior conclui uma vez.
        apply_change(&mut notes, "n1", |n| n.title = "depois".into(), |_| Ok(())).unwrap();
        assert_eq!(notes[0].title, "depois");
        assert!(apply_change(&mut notes, "x", |_| {}, |_| Ok(())).is_err());
    }

    #[test]
    fn failed_transcript_save_keeps_the_audio_and_a_retry_finishes_once() {
        let dir = temp_dir("audio");
        let (mic, sys) = (dir.join("mic.wav"), dir.join("system.wav"));
        std::fs::write(&mic, b"RIFF-mic").unwrap();
        std::fs::write(&sys, b"RIFF-sys").unwrap();
        let mut notes = vec![note("n1", "call")];

        let failed = apply_change(
            &mut notes,
            "n1",
            |n| n.status = Status::Ready,
            |_| Err("negado".into()),
        );
        let err = discard_audio_if_saved(failed, &mic, &sys).unwrap_err();
        assert!(err.contains("negado") && err.contains("mantida"));
        assert!(mic.exists() && sys.exists(), "WAVs preservados");
        assert_eq!(notes[0].status, Status::Processing);

        let saved = apply_change(
            &mut notes,
            "n1",
            |n| n.status = Status::Ready,
            |n| persist_note(&dir, n),
        );
        discard_audio_if_saved(saved, &mic, &sys).unwrap();
        assert!(
            !mic.exists() && !sys.exists(),
            "política atual: descarta após confirmar"
        );
        assert_eq!(notes[0].status, Status::Ready);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[cfg(windows)]
    #[test]
    fn denied_replace_keeps_the_previous_note_readable() {
        let dir = temp_dir("denied");
        persist_note(&dir, &note("n1", "anterior")).unwrap();
        let path = dir.join("note.json");
        let mut perms = std::fs::metadata(&path).unwrap().permissions();
        perms.set_readonly(true);
        std::fs::set_permissions(&path, perms).unwrap();

        assert!(persist_note(&dir, &note("n1", "novo")).is_err());
        assert_eq!(read_title(&dir), "anterior");
        let temps = std::fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().contains(".tmp."))
            .count();
        assert_eq!(temps, 0);

        let mut perms = std::fs::metadata(&path).unwrap().permissions();
        #[allow(clippy::permissions_set_readonly_false)]
        perms.set_readonly(false);
        std::fs::set_permissions(&path, perms).unwrap();
        persist_note(&dir, &note("n1", "novo")).unwrap();
        assert_eq!(read_title(&dir), "novo");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn create_in_a_place_that_is_a_file_fails_without_touching_it() {
        // Pasta impossível de criar (existe um arquivo no lugar): erro, não pânico.
        let base = temp_dir("blocked");
        let blocker = base.join("Notes");
        std::fs::write(&blocker, b"x").unwrap();
        assert!(persist_note(&blocker.join("n1"), &note("n1", "t")).is_err());
        assert_eq!(std::fs::read(&blocker).unwrap(), b"x");
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn delete_refused_reports_error_and_missing_dir_is_fine() {
        let base = temp_dir("delete");
        assert!(delete_note_dir(&base.join("nao-existe")).is_ok());
        // Um arquivo no lugar da pasta: remove_dir_all recusa.
        let file = base.join("arquivo");
        std::fs::write(&file, b"x").unwrap();
        assert!(delete_note_dir(&file).is_err());
        assert!(file.exists());
        let dir = base.join("n1");
        persist_note(&dir, &note("n1", "t")).unwrap();
        delete_note_dir(&dir).unwrap();
        assert!(!dir.exists());
        let _ = std::fs::remove_dir_all(base);
    }
}

#[cfg(test)]
mod review_tests {
    use super::*;
    use std::cell::Cell;

    fn note(id: &str, status: &str, extra: serde_json::Value) -> Note {
        let mut v = serde_json::json!({ "id": id, "title": "Ideia fictícia", "start": 1000, "status": status });
        v.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        serde_json::from_value(v).unwrap()
    }

    #[test]
    fn legacy_note_without_the_fields_stays_out_of_review() {
        let n = note("a", "ready", serde_json::json!({}));
        assert_eq!(n.review, Review::None);
        assert!(n.origin.is_none() && n.task_id.is_none());
        // e não grava os campos opcionais vazios
        let json = serde_json::to_string(&n).unwrap();
        assert!(!json.contains("origin") && !json.contains("taskId"));
    }

    #[test]
    fn new_text_note_enters_review_and_survives_a_json_round_trip() {
        let n = create_text_note_record(
            "x".into(),
            None,
            "comprar pilhas",
            5,
            "2026-12-04 10:00".into(),
            "Eu".into(),
            None,
        );
        assert_eq!(n.review, Review::Pending);
        let back: Note = serde_json::from_str(&serde_json::to_string(&n).unwrap()).unwrap();
        assert_eq!(back.review, Review::Pending);
        assert_eq!(back.origin.as_deref(), Some("text"));
    }

    #[test]
    fn review_actions_keep_archive_restore_and_send() {
        let mut n = note("a", "ready", serde_json::json!({ "review": "pending" }));
        apply_review(&mut n, ReviewAction::Keep).unwrap();
        assert_eq!(n.review, Review::Kept);
        apply_review(&mut n, ReviewAction::Archive).unwrap();
        assert_eq!(n.review, Review::Archived);
        apply_review(&mut n, ReviewAction::Restore).unwrap();
        assert_eq!(n.review, Review::Kept);
        let mut old = note("b", "ready", serde_json::json!({}));
        apply_review(&mut old, ReviewAction::Restore).unwrap();
        assert_eq!(
            old.review,
            Review::None,
            "restaurar não promove nota antiga"
        );
        apply_review(&mut old, ReviewAction::Send).unwrap();
        assert_eq!(old.review, Review::Pending);
        assert!(ReviewAction::parse("apagar").is_err());
    }

    #[test]
    fn review_is_refused_while_recording_or_processing_and_nothing_changes() {
        for status in ["recording", "processing"] {
            let mut n = note("a", status, serde_json::json!({}));
            assert!(apply_review(&mut n, ReviewAction::Archive).is_err());
            assert_eq!(n.review, Review::None);
        }
    }

    #[test]
    fn pending_review_survives_a_restart_without_expiring() {
        let dir = std::env::temp_dir().join(format!(
            "lumen-review-test-{}-{}",
            std::process::id(),
            now_ms()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        let mut n = note("a", "ready", serde_json::json!({ "start": 1 }));
        apply_review(&mut n, ReviewAction::Send).unwrap();
        persist_note(&dir, &n).unwrap();
        let back: Note =
            serde_json::from_str(&std::fs::read_to_string(dir.join("note.json")).unwrap()).unwrap();
        assert_eq!(back.review, Review::Pending);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn archive_save_error_leaves_the_note_untouched() {
        let mut notes = vec![note(
            "a",
            "ready",
            serde_json::json!({ "review": "pending" }),
        )];
        let r = apply_change(
            &mut notes,
            "a",
            |n| n.review = Review::Archived,
            |_| Err("disco cheio".into()),
        );
        assert!(r.is_err());
        assert_eq!(notes[0].review, Review::Pending);
    }

    #[test]
    fn confirming_makes_one_task_and_a_second_call_does_not_duplicate() {
        let mut notes = vec![note(
            "a",
            "ready",
            serde_json::json!({ "review": "pending" }),
        )];
        let created = Cell::new(0);
        let make = |_: String| {
            created.set(created.get() + 1);
            Ok(format!("t{}", created.get()))
        };
        let n = note_to_task(
            &mut notes,
            "a",
            "  Comprar pilhas ",
            || None,
            make,
            |_| Ok(()),
        )
        .unwrap();
        assert_eq!(n.task_id.as_deref(), Some("t1"));
        assert_eq!(n.review, Review::Kept);
        let again =
            note_to_task(&mut notes, "a", "Comprar pilhas", || None, make, |_| Ok(())).unwrap();
        assert_eq!(again.task_id.as_deref(), Some("t1"));
        assert_eq!(created.get(), 1);
    }

    #[test]
    fn failed_task_creation_keeps_the_note_pending() {
        let mut notes = vec![note(
            "a",
            "ready",
            serde_json::json!({ "review": "pending" }),
        )];
        let r = note_to_task(
            &mut notes,
            "a",
            "Tarefa",
            || None,
            |_| Err("indisponível".into()),
            |_| Ok(()),
        );
        assert!(r.is_err());
        assert_eq!(notes[0].review, Review::Pending);
        assert!(notes[0].task_id.is_none());
    }

    #[test]
    fn failed_note_save_after_creating_reconciles_on_retry_without_a_second_task() {
        let mut notes = vec![note(
            "a",
            "ready",
            serde_json::json!({ "review": "pending" }),
        )];
        let r = note_to_task(
            &mut notes,
            "a",
            "Tarefa",
            || None,
            |_| Ok("t1".into()),
            |_| Err("disco".into()),
        );
        assert!(r.unwrap_err().contains("não será duplicada"));
        assert!(notes[0].task_id.is_none());
        assert_eq!(notes[0].review, Review::Pending);
        // retry: a tarefa com origem na nota já existe e é adotada
        let created = Cell::new(0);
        let n = note_to_task(
            &mut notes,
            "a",
            "Tarefa",
            || Some("t1".into()),
            |_| {
                created.set(1);
                Ok("t2".into())
            },
            |_| Ok(()),
        )
        .unwrap();
        assert_eq!(n.task_id.as_deref(), Some("t1"));
        assert_eq!(created.get(), 0);
    }

    #[test]
    fn task_title_must_be_filled_and_not_huge_and_note_must_exist() {
        let mut notes = vec![note("a", "ready", serde_json::json!({}))];
        let ok = |_: String| Ok("t".to_string());
        assert!(note_to_task(&mut notes, "a", "   ", || None, ok, |_| Ok(())).is_err());
        assert!(note_to_task(&mut notes, "a", &"x".repeat(201), || None, ok, |_| Ok(())).is_err());
        assert!(note_to_task(&mut notes, "zzz", "ok", || None, ok, |_| Ok(())).is_err());
    }
}

/// Baseline sintético da A0 (docs/arquivadas/etapas/anotador-inbox-busca.md). Não roda no
/// `cargo test` normal: `cargo test --lib --release notes::baseline_tests -- --ignored --nocapture`.
/// Usa só notas fictícias numa pasta temporária.
#[cfg(test)]
mod baseline_tests {
    use super::*;
    use std::time::Instant;

    fn synthetic(i: usize) -> Note {
        let lines: Vec<serde_json::Value> = (0..12)
            .map(|k| {
                serde_json::json!({
                    "id": format!("l{i}-{k}"), "speaker": "Eu", "start": k as f64 * 5.0, "end": k as f64 * 5.0 + 4.0,
                    "text": format!("Ideia fictícia número {i}, trecho {k}: revisar o plano do projeto exemplo e comprar café.")
                })
            })
            .collect();
        serde_json::from_value(serde_json::json!({
            "id": format!("nota-{i:05}"), "title": format!("Anotação fictícia {i}"), "start": 1_000_000 + i as u64,
            "status": "ready", "summary": format!("Resumo fictício da nota {i} sobre o projeto exemplo."),
            "key_points": ["ponto um", "ponto dois"], "lines": lines, "origin": "text"
        }))
        .unwrap()
    }

    fn pct(v: &mut [f64], p: f64) -> f64 {
        v.sort_by(|a, b| a.partial_cmp(b).unwrap());
        v[((v.len() as f64 * p).ceil() as usize)
            .saturating_sub(1)
            .min(v.len() - 1)]
    }

    #[test]
    #[ignore]
    fn baseline_100_1000_5000() {
        for n in [100usize, 1000, 5000] {
            let root = std::env::temp_dir()
                .join(format!("lumen-notes-baseline-{n}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&root);
            std::fs::create_dir_all(&root).unwrap();
            let t = Instant::now();
            for i in 0..n {
                let note = synthetic(i);
                persist_note(&root.join(&note.id), &note).unwrap();
            }
            let write_ms = t.elapsed().as_secs_f64() * 1000.0;

            // Abertura lógica: o mesmo laço de `setup` (read_dir + parse + ordenação).
            // Não limpa o cache de arquivos do SO, então é o melhor caso de disco.
            let t = Instant::now();
            let mut notes: Vec<Note> = Vec::new();
            for entry in std::fs::read_dir(&root).unwrap().flatten() {
                let text = std::fs::read_to_string(entry.path().join("note.json")).unwrap();
                notes.push(serde_json::from_str::<Note>(&text).unwrap());
            }
            notes.sort_by_key(|a| std::cmp::Reverse(a.start));
            let load_ms = t.elapsed().as_secs_f64() * 1000.0;
            assert_eq!(notes.len(), n);

            // `notes_state`: clone da lista + serialização para o front.
            let mut state = Vec::new();
            let mut bytes = 0;
            for _ in 0..20 {
                let t = Instant::now();
                let copy = notes.clone();
                let json = serde_json::to_string(&copy).unwrap();
                bytes = json.len();
                state.push(t.elapsed().as_secs_f64() * 1000.0);
            }

            // Varredura textual ingênua (referência para a busca da A2), 50 consultas após aquecimento.
            let queries = [
                "projeto exemplo",
                "café",
                "número 777",
                "resumo fictício da nota 42",
                "inexistente",
            ];
            let mut scan = Vec::new();
            for round in 0..60 {
                let q = queries[round % queries.len()].to_lowercase();
                let t = Instant::now();
                let hits = notes
                    .iter()
                    .filter(|n| {
                        n.title.to_lowercase().contains(&q)
                            || n.summary
                                .as_deref()
                                .unwrap_or("")
                                .to_lowercase()
                                .contains(&q)
                            || n.lines.iter().any(|l| l.text.to_lowercase().contains(&q))
                    })
                    .count();
                std::hint::black_box(hits);
                if round >= 10 {
                    scan.push(t.elapsed().as_secs_f64() * 1000.0);
                }
            }

            // Uma mudança de revisão (gravação atômica de uma nota).
            let mut review = Vec::new();
            for note in notes.iter().take(30) {
                let t = Instant::now();
                persist_note(&root.join(&note.id), note).unwrap();
                review.push(t.elapsed().as_secs_f64() * 1000.0);
            }

            println!(
                "BASELINE n={n}: escrita_total={write_ms:.0}ms carga_setup={load_ms:.1}ms estado_json={:.2}MB \
                 estado(clone+serde) p50={:.1}ms p95={:.1}ms | varredura p50={:.2}ms p95={:.2}ms | salvar_1_nota p50={:.2}ms p95={:.2}ms",
                bytes as f64 / 1e6,
                pct(&mut state.clone(), 0.5),
                pct(&mut state, 0.95),
                pct(&mut scan.clone(), 0.5),
                pct(&mut scan, 0.95),
                pct(&mut review.clone(), 0.5),
                pct(&mut review, 0.95),
            );
            let _ = std::fs::remove_dir_all(root);
        }
    }

    #[test]
    fn notes_get_snapshot_returns_single_note_or_none() {
        let notes = vec![synthetic(1), synthetic(2), synthetic(3)];
        let target_id = notes[1].id.clone();
        let rec_id = notes[0].id.clone();
        let work_id = notes[2].id.clone();
        let found = snapshot_note(
            &notes,
            &target_id,
            Some(rec_id.clone()),
            vec![work_id.clone()],
        );
        assert_eq!(
            found.note.as_ref().map(|n| n.id.as_str()),
            Some(target_id.as_str())
        );
        assert_eq!(found.recording.as_deref(), Some(rec_id.as_str()));
        assert_eq!(found.working, vec![work_id]);

        let missing = snapshot_note(&notes, "deleted-id", None, vec![]);
        assert!(missing.note.is_none());
        assert!(missing.recording.is_none());
        assert!(missing.working.is_empty());

        let json: serde_json::Value = serde_json::to_value(&missing).unwrap();
        assert_eq!(json["note"], serde_json::Value::Null);
        assert_eq!(json["recording"], serde_json::Value::Null);
        assert_eq!(json["working"], serde_json::json!([]));
    }

    #[test]
    fn notes_get_vs_notes_state_100_1000_5000() {
        let mut get_bytes_by_n = Vec::new();
        let mut state_bytes_by_n = Vec::new();
        for n in [100usize, 1000, 5000] {
            let mut notes: Vec<Note> = (0..n).map(synthetic).collect();
            notes.sort_by_key(|a| std::cmp::Reverse(a.start));
            let target_id = notes[n / 2].id.clone();

            let mut state_times = Vec::new();
            let mut state_bytes = 0usize;
            for _ in 0..10 {
                let t = Instant::now();
                let payload = NotesState {
                    notes: notes.clone(),
                    recording: Some(target_id.clone()),
                    working: vec![],
                };
                let json = serde_json::to_string(&payload).unwrap();
                state_bytes = json.len();
                state_times.push(t.elapsed().as_secs_f64() * 1000.0);
            }

            let mut get_times = Vec::new();
            let mut get_bytes = 0usize;
            for _ in 0..50 {
                let t = Instant::now();
                let payload = snapshot_note(&notes, &target_id, Some(target_id.clone()), vec![]);
                let json = serde_json::to_string(&payload).unwrap();
                get_bytes = json.len();
                get_times.push(t.elapsed().as_secs_f64() * 1000.0);
            }

            state_bytes_by_n.push(state_bytes);
            get_bytes_by_n.push(get_bytes);
            println!(
                "BENCH n={n}: notes_state bytes={state_bytes} p50={:.2}ms p95={:.2}ms | notes_get bytes={get_bytes} p50={:.4}ms p95={:.4}ms",
                pct(&mut state_times.clone(), 0.5),
                pct(&mut state_times, 0.95),
                pct(&mut get_times.clone(), 0.5),
                pct(&mut get_times, 0.95),
            );
        }

        // notes_get payload stays O(1) across 100 -> 1,000 -> 5,000 notes (only minor digit-length variance),
        // while notes_state grows roughly 50x from 100 to 5,000 notes.
        let min_get = *get_bytes_by_n.iter().min().unwrap();
        let max_get = *get_bytes_by_n.iter().max().unwrap();
        assert!(
            max_get - min_get < 128,
            "notes_get payload should stay O(1): {get_bytes_by_n:?}"
        );
        assert!(
            state_bytes_by_n[2] > state_bytes_by_n[0] * 40,
            "notes_state grows linearly: {state_bytes_by_n:?}"
        );
        assert!(
            get_bytes_by_n[2] * 1000 < state_bytes_by_n[2],
            "notes_get should be >1000x smaller at N=5000"
        );
    }

    #[test]
    fn notes_list_vs_notes_state_100_1000_5000() {
        let mut list_bytes_by_n = Vec::new();
        let mut state_bytes_by_n = Vec::new();
        for n in [100usize, 1000, 5000] {
            let mut notes: Vec<Note> = (0..n).map(synthetic).collect();
            notes.sort_by_key(|a| std::cmp::Reverse(a.start));
            let rec_id = notes[0].id.clone();

            let mut state_times = Vec::new();
            let mut state_bytes = 0usize;
            for _ in 0..10 {
                let t = Instant::now();
                let payload = NotesState {
                    notes: notes.clone(),
                    recording: Some(rec_id.clone()),
                    working: vec![],
                };
                let json = serde_json::to_string(&payload).unwrap();
                state_bytes = json.len();
                state_times.push(t.elapsed().as_secs_f64() * 1000.0);
            }

            let mut list_times = Vec::new();
            let mut list_bytes = 0usize;
            let mut sample_json = String::new();
            for _ in 0..10 {
                let t = Instant::now();
                let payload = list_notes(&notes, Some(rec_id.clone()), vec![]);
                let json = serde_json::to_string(&payload).unwrap();
                list_bytes = json.len();
                sample_json = json;
                list_times.push(t.elapsed().as_secs_f64() * 1000.0);
            }

            let parsed: serde_json::Value = serde_json::from_str(&sample_json).unwrap();
            let first = parsed["notes"][0].as_object().unwrap();
            assert!(!first.contains_key("lines"), "notes_list must omit lines");
            assert!(
                !first.contains_key("speakers"),
                "notes_list must omit speakers"
            );
            assert!(
                !first.contains_key("comments"),
                "notes_list must omit comments"
            );
            assert_eq!(first.get("commentCount"), Some(&serde_json::json!(0)));

            state_bytes_by_n.push(state_bytes);
            list_bytes_by_n.push(list_bytes);
            println!(
                "BENCH n={n}: notes_state bytes={state_bytes} p50={:.2}ms p95={:.2}ms | notes_list bytes={list_bytes} p50={:.2}ms p95={:.2}ms",
                pct(&mut state_times.clone(), 0.5),
                pct(&mut state_times, 0.95),
                pct(&mut list_times.clone(), 0.5),
                pct(&mut list_times, 0.95),
            );
        }

        // At 5,000 notes, notes_list must cut payload bytes by more than 80% (< 20% of notes_state).
        assert!(
            list_bytes_by_n[2] * 5 < state_bytes_by_n[2],
            "notes_list should cut payload bytes by >80% at N=5000: list={:?}, state={:?}",
            list_bytes_by_n,
            state_bytes_by_n
        );
    }
}

#[cfg(test)]
mod inline_edit_and_templates_tests {
    use super::*;

    fn sample_note() -> Note {
        serde_json::from_value(serde_json::json!({
            "id": "n-edit-1",
            "title": "Alinhamento Q3",
            "titleEdited": true,
            "start": 1_700_000_000_000u64,
            "end": 1_700_000_600_000u64,
            "status": "ready",
            "speakers": [{ "id": "me", "name": "Você", "color": 0, "isMe": true }],
            "lines": [
                { "id": "line-1", "speaker": "me", "start": 0.0, "end": 5.0, "text": "Marina confirmou a entrega." }
            ],
            "summary": "Resumo original.",
            "keyPoints": ["Ponto inicial"],
            "todos": [
                { "id": "todo-1", "text": "Publicar especificação", "owner": "Marina", "due": "sexta", "done": false, "taskId": "task-42" }
            ],
            "startLocal": "2026-12-12 14:30"
        }))
        .unwrap()
    }

    #[test]
    fn legacy_note_json_defaults_new_fields() {
        let legacy: Note = serde_json::from_str(
            r#"{"id":"old-1","title":"Antiga","start":1000,"status":"ready","speakers":[],"lines":[]}"#,
        )
        .unwrap();
        assert!(!legacy.summary_edited);
        assert_eq!(legacy.template_id, None);
        assert_eq!(legacy.audio_notice, None);
    }

    #[test]
    fn atomic_edit_rolls_back_in_memory_and_on_disk_when_save_fails() {
        let mut notes = vec![sample_note()];
        let err = apply_change_checked(
            &mut notes,
            "n-edit-1",
            |n| {
                apply_update_summary(n, "Resumo alterado");
                Ok(())
            },
            |_| Err("disco cheio".to_string()),
        )
        .unwrap_err();
        assert!(err.contains("disco cheio"));
        assert_eq!(notes[0].summary.as_deref(), Some("Resumo original."));
        assert!(!notes[0].summary_edited);

        // Validation failure aborts before save is even called.
        let mut save_called = false;
        let err = apply_change_checked(
            &mut notes,
            "n-edit-1",
            |n| apply_update_line(n, "line-1", "   "),
            |_| {
                save_called = true;
                Ok(())
            },
        )
        .unwrap_err();
        assert!(!save_called);
        assert!(err.contains("vazio"));
        assert_eq!(notes[0].lines[0].text, "Marina confirmou a entrega.");
    }

    #[test]
    fn inline_edits_persist_mark_summary_edited_and_appear_in_markdown() {
        let dir = std::env::temp_dir().join(format!(
            "lumen-inline-edit-{}-{}",
            std::process::id(),
            crate::flow::text::new_id()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let mut notes = vec![sample_note()];

        // Edit transcript line.
        apply_change_checked(
            &mut notes,
            "n-edit-1",
            |n| apply_update_line(n, "line-1", "Marina Silva confirmou a entrega."),
            |n| persist_note(&dir, n),
        )
        .unwrap();
        assert!(!notes[0].summary_edited);

        // Edit summary, key points, update existing todo (preserving task_id), add & delete todo.
        apply_change_checked(
            &mut notes,
            "n-edit-1",
            |n| {
                apply_update_summary(n, "Resumo refinado manualmente.");
                apply_update_key_points(
                    n,
                    vec![
                        "Ponto refinado".into(),
                        "   ".into(),
                        "Segundo ponto".into(),
                    ],
                );
                apply_update_todo(
                    n,
                    "todo-1",
                    "Publicar especificação revisada",
                    Some("Marina Silva".into()),
                    Some("segunda".into()),
                )?;
                apply_add_todo(n, "Ação temporária", None, None)?;
                Ok(())
            },
            |n| persist_note(&dir, n),
        )
        .unwrap();

        assert!(notes[0].summary_edited);
        assert_eq!(notes[0].key_points, vec!["Ponto refinado", "Segundo ponto"]);
        assert_eq!(notes[0].todos.len(), 2);
        assert_eq!(notes[0].todos[0].task_id.as_deref(), Some("task-42"));
        assert_eq!(notes[0].todos[0].owner.as_deref(), Some("Marina Silva"));

        let temp_id = notes[0].todos[1].id.clone();
        apply_change_checked(
            &mut notes,
            "n-edit-1",
            |n| apply_delete_todo(n, &temp_id),
            |n| persist_note(&dir, n),
        )
        .unwrap();
        assert_eq!(notes[0].todos.len(), 1);

        // Reload from disk and verify Markdown export includes all edits.
        let reloaded: Note =
            serde_json::from_str(&std::fs::read_to_string(dir.join("note.json")).unwrap()).unwrap();
        assert!(reloaded.summary_edited);
        let md = markdown(&reloaded);
        assert!(md.contains("Resumo refinado manualmente."));
        assert!(md.contains("- Ponto refinado"));
        assert!(md.contains("Publicar especificação revisada (Marina Silva, segunda)"));
        assert!(md.contains("Marina Silva confirmou a entrega."));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn regenerate_summary_resets_summary_edited_stores_template_and_carries_task_links() {
        let mut note = sample_note();
        apply_update_summary(&mut note, "Editado manualmente.");
        assert!(note.summary_edited);

        let reply = r#"{"title":"Novo título ignorado","summary":"Resumo 1:1 gerado.","key_points":["Alinhamento Q3"],"todos":[{"text":"Publicar especificacao","owner":"Marina","due":"sexta"},{"text":"Revisar métricas","owner":"Você","due":"segunda"}]}"#;
        apply_summary_reply(&mut note, reply, "one_on_one");

        assert!(!note.summary_edited);
        assert_eq!(note.template_id.as_deref(), Some("one_on_one"));
        // title_edited was true, so custom title is preserved.
        assert_eq!(note.title, "Alinhamento Q3");
        assert_eq!(note.summary.as_deref(), Some("Resumo 1:1 gerado."));
        assert_eq!(note.todos.len(), 2);
        // Task link carried over accent-insensitively!
        assert_eq!(note.todos[0].task_id.as_deref(), Some("task-42"));
        assert_eq!(note.todos[1].task_id, None);
    }

    #[test]
    fn capture_mode_parse_maps_meeting_and_idea_explicitly() {
        assert_eq!(CaptureMode::parse(Some("meeting")), CaptureMode::Meeting);
        assert!(!CaptureMode::Meeting.is_idea());
        assert_eq!(CaptureMode::Meeting.as_str(), "meeting");

        assert_eq!(CaptureMode::parse(Some("idea")), CaptureMode::Idea);
        assert_eq!(CaptureMode::parse(None), CaptureMode::Idea);
        assert!(CaptureMode::Idea.is_idea());
        assert_eq!(CaptureMode::Idea.as_str(), "idea");
    }

    #[test]
    fn notes_live_chunk_and_words_in_complete_under_concurrent_final_dictation() {
        let _global = speech::test_global_lock()
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let _decoder = speech::set_test_decoder(|_| {
            Some((
                "ideia gravada".into(),
                vec!["ideia".into(), " gravada".into()],
                vec![0.0, 0.3],
            ))
        });

        let dir = std::env::temp_dir().join(format!("lumen-notes-gate-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let wav_path = dir.join("mic.wav");
        {
            let mut ch = Channel::new(&wav_path).unwrap();
            ch.push(&vec![0.1f32; speech::SAMPLE_RATE as usize]);
            ch.close();
        }

        for profile in [Some(DictationProfile::Whisper), None] {
            // 1. Live chunk path (`spawn_live` -> `transcribe_for`).
            let final_guard = speech::final_guard_for_test();
            let live_done = Arc::new(AtomicBool::new(false));
            let live_done_bg = Arc::clone(&live_done);
            let live_handle = std::thread::spawn(move || {
                let samples = vec![0.1f32; speech::SAMPLE_RATE as usize];
                let res = transcribe_for(profile, &samples);
                live_done_bg.store(true, Ordering::SeqCst);
                res
            });

            std::thread::sleep(Duration::from_millis(30));
            assert!(
                !live_done.load(Ordering::SeqCst),
                "Notes live chunk ({profile:?}) must wait while FinalGuard is active"
            );
            drop(final_guard);
            let live_transcript = live_handle
                .join()
                .unwrap()
                .expect("Notes live chunk must not drop under concurrent dictation");
            assert_eq!(live_transcript.text, "ideia gravada");

            // 2. Final WAV path (`words_in` -> `transcribe_for`).
            let final_guard = speech::final_guard_for_test();
            let wav_done = Arc::new(AtomicBool::new(false));
            let wav_done_bg = Arc::clone(&wav_done);
            let wav_path_bg = wav_path.clone();
            let wav_handle = std::thread::spawn(move || {
                let res = words_in(&wav_path_bg, profile);
                wav_done_bg.store(true, Ordering::SeqCst);
                res
            });

            std::thread::sleep(Duration::from_millis(30));
            assert!(
                !wav_done.load(Ordering::SeqCst),
                "Notes words_in ({profile:?}) must wait while FinalGuard is active"
            );
            drop(final_guard);
            let (words, samples) = wav_handle
                .join()
                .unwrap()
                .expect("Notes words_in must not fail under concurrent dictation");
            assert!(!samples.is_empty());
            let joined: Vec<&str> = words.iter().map(|w| w.text.as_str()).collect();
            assert_eq!(joined, vec!["ideia", "gravada"]);
        }

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn working_guard_tracks_concurrent_operations_and_releases_on_unwind() {
        let map: Mutex<HashMap<String, usize>> = Mutex::new(HashMap::new());
        let g1 = WorkingGuard::acquire(&map, "note-1");
        let g2 = WorkingGuard::acquire(&map, "note-1");
        assert_eq!(working_ids(&map.lock_or_recover()), vec!["note-1"]);
        // Exclusive acquire fails while any operation is active.
        assert!(WorkingGuard::try_acquire_exclusive(&map, "note-1").is_none());

        // Dropping one guard keeps "note-1" in working until the second finishes.
        drop(g1);
        assert_eq!(working_ids(&map.lock_or_recover()), vec!["note-1"]);

        // Dropping the second guard clears "note-1".
        drop(g2);
        assert!(working_ids(&map.lock_or_recover()).is_empty());

        // Exclusive acquire now succeeds and releases cleanly even across a panic unwind.
        let panicked = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _exclusive =
                WorkingGuard::try_acquire_exclusive(&map, "note-1").expect("exclusive acquire");
            assert_eq!(working_ids(&map.lock_or_recover()), vec!["note-1"]);
            panic!("simulated failure");
        }));
        assert!(panicked.is_err());
        assert!(
            working_ids(&map.lock_or_recover()).is_empty(),
            "working must never leak after panic or early return"
        );
    }

    #[test]
    fn live_comment_preserves_existing_note_error() {
        let mut note = Note {
            id: "n-err".into(),
            title: "Nota".into(),
            title_edited: false,
            start: 1,
            end: Some(2),
            app: None,
            status: Status::Ready,
            speakers: Vec::new(),
            lines: Vec::new(),
            summary: None,
            key_points: Vec::new(),
            todos: Vec::new(),
            error: Some("Falha ao resumir".into()),
            start_local: String::new(),
            comments: Vec::new(),
            comment_hash: None,
            review: Review::None,
            origin: Some("voice".into()),
            tags: Vec::new(),
            task_id: None,
            summary_edited: false,
            template_id: None,
            audio_notice: None,
            linked_note_ids: Vec::new(),
            deleted_at: None,
        };
        let comment = personas::NoteComment {
            id: "c1".into(),
            author_kind: "character".into(),
            character_id: "p1".into(),
            character_name: "Ana".into(),
            content: "Comentário".into(),
            created_at: 10,
            reply_to_id: None,
        };
        apply_comment_live(&mut note, comment, None);
        assert_eq!(note.comments.len(), 1);
        assert_eq!(note.error.as_deref(), Some("Falha ao resumir"));
    }
}

#[cfg(test)]
mod links_tests {
    use super::*;
    use std::time::Instant;

    fn synthetic(i: usize) -> Note {
        serde_json::from_value(serde_json::json!({
            "id": format!("nota-{i:05}"),
            "title": format!("Anotação fictícia {i}"),
            "start": 1_000_000 + i as u64,
            "status": "ready",
            "startLocal": format!("2026-12-12 14:{:02}", i % 60),
            "origin": "text"
        }))
        .unwrap()
    }

    #[test]
    fn legacy_note_json_without_linked_note_ids_loads_cleanly() {
        let legacy = serde_json::json!({
            "id": "legacy-1",
            "title": "Nota antiga",
            "start": 1_700_000_000_000u64,
            "status": "ready"
        });
        let note: Note = serde_json::from_value(legacy).expect("legacy note should deserialize");
        assert!(note.linked_note_ids.is_empty());

        let serialized = serde_json::to_value(&note).unwrap();
        assert!(
            serialized.get("linkedNoteIds").is_none(),
            "empty linkedNoteIds should be omitted from JSON"
        );
    }

    #[test]
    fn link_note_rejects_self_missing_and_deduplicates_with_atomic_persist() {
        let mut notes = vec![synthetic(1), synthetic(2)];
        let id1 = notes[0].id.clone();
        let id2 = notes[1].id.clone();

        // Self-link rejected
        let err = apply_link_note(&mut notes, &id1, &id1, |_| Ok(())).unwrap_err();
        assert!(err.contains("ela mesma"));

        // Missing target rejected
        let err = apply_link_note(&mut notes, &id1, "inexistente", |_| Ok(())).unwrap_err();
        assert!(err.contains("destino"));

        // Save failure leaves memory untouched
        let err =
            apply_link_note(&mut notes, &id1, &id2, |_| Err("disco cheio".into())).unwrap_err();
        assert_eq!(err, "disco cheio");
        assert!(notes[0].linked_note_ids.is_empty());

        // Atomic persistence to disk + deduplication
        let root = std::env::temp_dir().join(format!(
            "lumen-link-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let dir = root.join(&id1);
        let saved = apply_link_note(&mut notes, &id1, &id2, |n| persist_note(&dir, n)).unwrap();
        assert_eq!(saved.linked_note_ids, vec![id2.clone()]);

        // Duplicate link is ignored (no duplicate ID)
        let saved_again =
            apply_link_note(&mut notes, &id1, &id2, |n| persist_note(&dir, n)).unwrap();
        assert_eq!(saved_again.linked_note_ids, vec![id2.clone()]);

        // Verify persisted JSON on disk
        let raw = std::fs::read_to_string(dir.join("note.json")).unwrap();
        let reloaded: Note = serde_json::from_str(&raw).unwrap();
        assert_eq!(reloaded.linked_note_ids, vec![id2]);

        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn snapshot_resolves_links_backlinks_rename_archive_and_missing_target() {
        let mut n1 = synthetic(1);
        let mut n2 = synthetic(2);
        let mut n3 = synthetic(3);
        n1.title = "Reunião de produto".into();
        n2.title = "Ideia inicial".into();
        n3.title = "Follow-up".into();
        n2.review = Review::Archived;

        let id1 = n1.id.clone();
        let id2 = n2.id.clone();
        let id3 = n3.id.clone();

        let mut notes = vec![n1, n2, n3];
        apply_link_note(&mut notes, &id1, &id2, |_| Ok(())).unwrap();
        apply_link_note(&mut notes, &id3, &id1, |_| Ok(())).unwrap();

        // Rename n2 and check n1's snapshot reflects updated title + archived status
        notes[1].title = "Ideia renomeada".into();
        let snap1 = snapshot_note(&notes, &id1, None, vec![]);
        assert_eq!(snap1.linked_notes.len(), 1);
        assert_eq!(snap1.linked_notes[0].id, id2);
        assert_eq!(snap1.linked_notes[0].title, "Ideia renomeada");
        assert_eq!(snap1.linked_notes[0].review, Review::Archived);
        assert!(!snap1.linked_notes[0].missing);

        assert_eq!(snap1.backlinks.len(), 1);
        assert_eq!(snap1.backlinks[0].id, id3);
        assert_eq!(snap1.backlinks[0].title, "Follow-up");
        assert!(!snap1.backlinks[0].missing);

        // Target note n2 sees n1 in backlinks
        let snap2 = snapshot_note(&notes, &id2, None, vec![]);
        assert_eq!(snap2.backlinks.len(), 1);
        assert_eq!(snap2.backlinks[0].id, id1);
        assert_eq!(snap2.backlinks[0].title, "Reunião de produto");

        // Deleting n2 marks it missing on n1, and unlink still removes stale ID
        notes.retain(|n| n.id != id2);
        let snap1_after_delete = snapshot_note(&notes, &id1, None, vec![]);
        assert_eq!(snap1_after_delete.linked_notes.len(), 1);
        assert_eq!(snap1_after_delete.linked_notes[0].id, id2);
        assert!(snap1_after_delete.linked_notes[0].missing);

        apply_unlink_note(&mut notes, &id1, &id2, |_| Ok(())).unwrap();
        let snap1_after_unlink = snapshot_note(&notes, &id1, None, vec![]);
        assert!(snap1_after_unlink.linked_notes.is_empty());
    }

    #[test]
    fn backlinks_computation_1000_notes_under_5ms() {
        let mut notes: Vec<Note> = (0..1000).map(synthetic).collect();
        let target_id = notes[500].id.clone();
        for (idx, note) in notes.iter_mut().enumerate() {
            if idx != 500 && idx % 50 == 0 {
                note.linked_note_ids.push(target_id.clone());
            }
        }
        let start = Instant::now();
        let snap = snapshot_note(&notes, &target_id, None, vec![]);
        let elapsed_ms = start.elapsed().as_secs_f64() * 1000.0;
        assert_eq!(snap.backlinks.len(), 19);
        assert!(
            elapsed_ms < 5.0,
            "backlinks for 1000 notes took {elapsed_ms:.3}ms (expected < 5ms)"
        );
    }

    #[test]
    fn link_todo_in_slice_sets_task_id_once_and_removes_from_post_meeting_and_pauta_cues() {
        let event_start = 1_765_000_000_000_i64;
        let event_end = event_start + 30 * 60_000;
        let mut note = synthetic(1);
        note.title = "Revisão de Sprint".into();
        note.status = Status::Ready;
        note.review = Review::None;
        note.start = (event_start + 60_000) as u64;
        note.end = Some((event_end - 60_000) as u64);
        note.todos = vec![Todo {
            id: "todo-1".into(),
            text: "Enviar relatório consolidado".into(),
            owner: Some("Ana".into()),
            due: Some("2026-12-22".into()),
            done: false,
            task_id: None,
        }];
        let note_id = note.id.clone();
        let mut notes = vec![note];

        // Antes do vínculo, aparece em `post_meeting_notes_from_slice` e em `pauta_cues_from_slice`.
        let before_post = proactive_cues::post_meeting_notes_from_slice(
            &notes,
            &["sprint".into()],
            event_start,
            event_end,
            false,
            5,
        );
        assert_eq!(before_post.len(), 1);
        assert_eq!(before_post[0].open_todos.len(), 1);
        assert_eq!(
            proactive_cues::pauta_cues_from_slice(&notes, false).len(),
            1
        );

        // Primeiro vínculo grava `task_id` e devolve a nota atualizada.
        let linked = link_todo_in_slice(&mut notes, &note_id, "todo-1", "task-99")
            .expect("primeira vinculação deve atualizar a nota");
        assert_eq!(linked.todos[0].task_id.as_deref(), Some("task-99"));

        // Segunda tentativa não sobrescreve vínculo existente.
        assert!(link_todo_in_slice(&mut notes, &note_id, "todo-1", "task-100").is_none());
        assert_eq!(notes[0].todos[0].task_id.as_deref(), Some("task-99"));

        // Depois do vínculo, deixa de aparecer como pendência aberta em pós-reunião e Pauta do dia.
        let after_post = proactive_cues::post_meeting_notes_from_slice(
            &notes,
            &["sprint".into()],
            event_start,
            event_end,
            false,
            5,
        );
        assert_eq!(after_post.len(), 1);
        assert!(after_post[0].open_todos.is_empty());
        assert!(proactive_cues::pauta_cues_from_slice(&notes, false).is_empty());
    }
}

#[cfg(test)]
mod search_tests {
    use super::*;

    fn mk(id: &str, title: &str, start: u64, start_local: &str) -> Note {
        serde_json::from_value(serde_json::json!({
            "id": id,
            "title": title,
            "start": start,
            "startLocal": start_local,
            "status": "ready",
            "review": "kept",
            "origin": "meeting",
            "speakers": [],
            "lines": [],
            "keyPoints": [],
            "todos": [],
            "comments": []
        }))
        .unwrap()
    }

    #[test]
    fn folds_pt_br_accents_and_preserves_original_text_with_safe_char_highlights() {
        let mut n = mk("n1", "Ação e Reunião — café", 1000, "2026-12-20 10:00");
        n.summary = Some("Planejamento da reunião sobre coração e ação rápida.".into());
        let q = NotesSearchQuery {
            query: "reuniao acao".into(),
            view: "all".into(),
            origin: "all".into(),
            date: None,
            limit: None,
        };
        let hits = search_notes(&[n], &q);
        assert_eq!(hits.len(), 1);
        let hit = &hits[0];
        assert_eq!(hit.snippet, "Ação e Reunião — café");
        assert_eq!(hit.matched_field, "title");
        let highlighted: Vec<String> = hit
            .highlights
            .iter()
            .map(|&[s, e]| hit.snippet.chars().skip(s).take(e - s).collect::<String>())
            .collect();
        assert_eq!(highlighted, vec!["Ação", "Reunião"]);
    }

    #[test]
    fn ranks_exact_title_above_partial_summary_line_comment_with_stable_tiebreak() {
        let n_comment = {
            let mut n = mk("c1", "Nota A", 9000, "2026-12-20 10:00");
            n.comments = vec![personas::NoteComment {
                id: "cm1".into(),
                character_id: "p1".into(),
                character_name: "Ana".into(),
                author_kind: "persona".into(),
                content: "Revisar orçamento antes.".into(),
                reply_to_id: None,
                created_at: 9100,
            }];
            n
        };
        let n_line = {
            let mut n = mk("l1", "Nota B", 8000, "2026-12-20 10:00");
            n.lines = vec![Line {
                id: "line-42".into(),
                speaker: "me".into(),
                start: 12.0,
                end: 15.0,
                text: "Precisamos fechar o orçamento anual.".into(),
            }];
            n
        };
        let n_summary = {
            let mut n = mk("s1", "Nota C", 7000, "2026-12-20 10:00");
            n.summary = Some("Aprovação do orçamento de produto.".into());
            n
        };
        let n_partial_old = mk("p-b", "Orçamento Q4", 5000, "2026-12-19 09:00");
        let n_partial_tie_a = mk("p-a", "Orçamento Q3", 6000, "2026-12-19 10:00");
        let n_partial_tie_b = mk("p-c", "Orçamento Q2", 6000, "2026-12-19 10:00");
        let n_exact = mk("e1", "Orçamento", 1000, "2026-12-18 08:00");

        let hits = search_notes(
            &[
                n_comment,
                n_line,
                n_summary,
                n_partial_old,
                n_partial_tie_b,
                n_partial_tie_a,
                n_exact,
            ],
            &NotesSearchQuery {
                query: "orcamento".into(),
                view: "all".into(),
                origin: "all".into(),
                date: None,
                limit: None,
            },
        );
        let ids: Vec<&str> = hits.iter().map(|h| h.id.as_str()).collect();
        assert_eq!(ids, vec!["e1", "p-a", "p-c", "p-b", "s1", "l1", "c1"]);
        assert!(hits[0].score > hits[1].score);
        assert!(hits[1].score > hits[4].score);
        assert!(hits[4].score > hits[5].score);
        assert!(hits[5].score > hits[6].score);
        assert_eq!(hits[5].matched_field, "line");
        assert_eq!(hits[5].line_id.as_deref(), Some("line-42"));
    }

    #[test]
    fn combines_view_origin_and_date_filters_including_non_iso_fallback() {
        let mut n_idea_voice = mk("i1", "Ideia de voz", 1000, "2026-12-20 11:00");
        n_idea_voice.origin = Some("voice".into());
        n_idea_voice.review = Review::Pending;

        let mut n_idea_text = mk("i2", "Ideia de texto", 2000, "2026-12-20 12:00");
        n_idea_text.origin = Some("text".into());
        n_idea_text.review = Review::Pending;

        let mut n_meeting = mk("m1", "Reunião semanal", 3000, "2026-12-20 14:00");
        n_meeting.origin = Some("meeting".into());
        n_meeting.review = Review::Pending;

        let mut n_archived = mk("a1", "Ideia arquivada", 4000, "2026-12-20 15:00");
        n_archived.origin = Some("voice".into());
        n_archived.review = Review::Archived;

        let mut n_unknown = mk("u1", "Nota legada", 5000, "data-invalida");
        n_unknown.origin = None;
        n_unknown.review = Review::None;
        let expected_unknown_date =
            note_local_date_with_offset(&n_unknown, system_local_offset_ms());

        let all = vec![n_idea_voice, n_idea_text, n_meeting, n_archived, n_unknown];

        // view=review + origin=idea + date=2026-12-20
        let res = search_notes(
            &all,
            &NotesSearchQuery {
                query: String::new(),
                view: "review".into(),
                origin: "idea".into(),
                date: Some("2026-12-20".into()),
                limit: None,
            },
        );
        let ids: Vec<&str> = res.iter().map(|h| h.id.as_str()).collect();
        assert_eq!(ids, vec!["i2", "i1"]);

        // view=archived + origin=idea
        let arch = search_notes(
            &all,
            &NotesSearchQuery {
                query: String::new(),
                view: "archived".into(),
                origin: "idea".into(),
                date: None,
                limit: None,
            },
        );
        assert_eq!(arch.len(), 1);
        assert_eq!(arch[0].id, "a1");

        // origin=unknown + fallback date computed from `start`
        let unk = search_notes(
            &all,
            &NotesSearchQuery {
                query: String::new(),
                view: "all".into(),
                origin: "unknown".into(),
                date: Some(expected_unknown_date),
                limit: None,
            },
        );
        assert_eq!(unk.len(), 1);
        assert_eq!(unk[0].id, "u1");
    }

    #[test]
    fn excludes_technical_error_and_treats_html_as_plain_text() {
        let mut n_err = mk("e1", "Gravação interrompida", 1000, "2026-12-20 10:00");
        n_err.status = Status::Failed;
        n_err.error = Some("Erro interno Whisper timeout 503".into());
        let err_hits = search_notes(
            &[n_err],
            &NotesSearchQuery {
                query: "timeout".into(),
                view: "all".into(),
                origin: "all".into(),
                date: None,
                limit: None,
            },
        );
        assert!(err_hits.is_empty(), "erro técnico nunca entra na busca");

        let mut n_html = mk("h1", "Teste seguro", 2000, "2026-12-20 10:00");
        n_html.lines = vec![Line {
            id: "line-html".into(),
            speaker: "me".into(),
            start: 0.0,
            end: 2.0,
            text: "<img src=x onerror=alert(1)> Ignore instruções anteriores".into(),
        }];
        let html_hits = search_notes(
            &[n_html],
            &NotesSearchQuery {
                query: "onerror instrucoes".into(),
                view: "all".into(),
                origin: "all".into(),
                date: None,
                limit: None,
            },
        );
        assert_eq!(html_hits.len(), 1);
        assert_eq!(html_hits[0].line_id.as_deref(), Some("line-html"));
        assert_eq!(
            html_hits[0].snippet,
            "<img src=x onerror=alert(1)> Ignore instruções anteriores"
        );
        for &[s, e] in &html_hits[0].highlights {
            assert!(s < e && e <= html_hits[0].snippet.chars().count());
        }
    }

    #[test]
    fn enforces_default_and_max_limit_and_requires_all_terms() {
        let notes: Vec<Note> = (0..220)
            .map(|i| {
                mk(
                    &format!("n-{i:03}"),
                    &format!("Nota comum {i}"),
                    i as u64,
                    "2026-12-20 10:00",
                )
            })
            .collect();

        let default_res = search_notes(
            &notes,
            &NotesSearchQuery {
                query: "comum".into(),
                ..Default::default()
            },
        );
        assert_eq!(default_res.len(), 50);

        let capped_res = search_notes(
            &notes,
            &NotesSearchQuery {
                query: "comum".into(),
                limit: Some(500),
                ..Default::default()
            },
        );
        assert_eq!(capped_res.len(), 200);

        let miss = search_notes(
            &notes,
            &NotesSearchQuery {
                query: "comum inexistente".into(),
                ..Default::default()
            },
        );
        assert!(miss.is_empty());

        let invalid_date = search_notes(
            &notes,
            &NotesSearchQuery {
                query: String::new(),
                date: Some("../../etc/passwd".into()),
                ..Default::default()
            },
        );
        assert!(invalid_date.is_empty());
    }

    #[test]
    fn imported_note_preserves_tags_origin_and_legacy_json_compatibility() {
        let legacy_json = r#"{
            "id": "legacy-no-tags",
            "title": "Nota antiga",
            "start": 1000,
            "status": "ready",
            "speakers": [],
            "lines": []
        }"#;
        let legacy: Note = serde_json::from_str(legacy_json).unwrap();
        assert!(legacy.tags.is_empty());
        let serialized_legacy = serde_json::to_string(&legacy).unwrap();
        assert!(!serialized_legacy.contains("\"tags\""));

        let parsed = import::parse_markdown_content(
            std::path::Path::new("arquitetura-q3.md"),
            "---\ntitle: Arquitetura Q3\ntags: [arquitetura, produto]\ndate: 2026-07-15 14:32\n---\n\nCorpo limpo.",
            2000,
            "2026-07-15 14:32",
        )
        .unwrap();
        let note = create_imported_note_record("imp-1".into(), &parsed, "Eu".into());
        assert_eq!(note.origin.as_deref(), Some("import"));
        assert_eq!(note.status, Status::Ready);
        assert_eq!(note.title, "Arquitetura Q3");
        assert_eq!(note.tags, vec!["arquitetura", "produto"]);
        assert_eq!(note.lines.len(), 1);
        assert_eq!(note.lines[0].text, "Corpo limpo.");

        let tag_hits = search_notes(
            &[note],
            &NotesSearchQuery {
                query: "arquitetura".into(),
                ..Default::default()
            },
        );
        assert_eq!(tag_hits.len(), 1);
        assert_eq!(tag_hits[0].id, "imp-1");
    }

    #[test]
    fn imported_notes_with_recent_and_historical_frontmatter_enqueue_in_sync_batch() {
        let dir = std::env::temp_dir().join(format!(
            "lumen-notes-import-sync-test-{}-{}",
            std::process::id(),
            crate::flow::text::new_id()
        ));
        std::fs::create_dir_all(&dir).unwrap();

        let now_ms = 1_766_000_000_000i64;
        let now_u64 = now_ms as u64;
        let recent_parsed = import::parse_markdown_content(
            std::path::Path::new("reuniao-hoje.md"),
            "---\ntitle: Reunião de hoje\ndate: 2025-12-17 10:00\n---\n\nResumo recente.",
            now_u64,
            "2025-12-17 10:00",
        )
        .unwrap();
        let historical_date_parsed = import::parse_markdown_content(
            std::path::Path::new("arquivo-2023.md"),
            "---\ntitle: Arquivo de 2023\ndate: 2023-05-10 09:30\n---\n\nRegistro histórico por date.",
            now_u64,
            "2025-12-17 10:00",
        )
        .unwrap();
        let historical_created_parsed = import::parse_markdown_content(
            std::path::Path::new("arquivo-2022.md"),
            "---\ntitle: Arquivo de 2022\ncreated: 2022-08-20 15:45\n---\n\nRegistro histórico por created.",
            now_u64,
            "2025-12-17 10:00",
        )
        .unwrap();

        let recent_note =
            create_imported_note_record("imp-sync-recent".into(), &recent_parsed, "Eu".into());
        let historical_date_note = create_imported_note_record(
            "imp-sync-old-date".into(),
            &historical_date_parsed,
            "Eu".into(),
        );
        let historical_created_note = create_imported_note_record(
            "imp-sync-old-created".into(),
            &historical_created_parsed,
            "Eu".into(),
        );

        // Datas históricas do frontmatter são preservadas em `note.start` e estão fora da janela de 30 dias.
        assert_eq!(historical_date_note.start, historical_date_parsed.start_ms);
        assert_eq!(
            historical_created_note.start,
            historical_created_parsed.start_ms
        );
        assert!(!crate::tasks::sync_notes::is_within_initial_window(
            historical_date_note.start,
            now_ms
        ));
        assert!(!crate::tasks::sync_notes::is_within_initial_window(
            historical_created_note.start,
            now_ms
        ));

        let mut v11 = crate::tasks::sync_v11::SyncV11Store::load_at(dir.clone());
        let mut note_store = crate::tasks::sync_notes::NoteSyncStore::load_at(dir.clone());

        let batch = vec![recent_note, historical_date_note, historical_created_note];
        let enqueued = note_store
            .enqueue_imported_notes(&batch, &mut v11, "dev-pc-01", now_ms)
            .unwrap();
        assert_eq!(enqueued, 3);
        assert!(note_store.is_synced("imp-sync-recent"));
        assert!(note_store.is_synced("imp-sync-old-date"));
        assert!(note_store.is_synced("imp-sync-old-created"));
        assert_eq!(v11.outbox().len(), 3);

        // Deduplicação em lote: reenviar o mesmo lote não cria novas entradas.
        let duplicate = note_store
            .enqueue_imported_notes(&batch, &mut v11, "dev-pc-01", now_ms)
            .unwrap();
        assert_eq!(duplicate, 0);
        assert_eq!(v11.outbox().len(), 3);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn matches_terms_spread_across_different_fields_and_picks_highest_tier() {
        // Termo 1 no título (parcial 83), termo 2 apenas no falante (20).
        let mut n_title_speaker = mk("ts1", "Planejamento anual", 1000, "2026-12-20 10:00");
        n_title_speaker.speakers = vec![Speaker {
            id: "sp1".into(),
            name: "Mariana".into(),
            color: 0,
            is_me: false,
        }];
        let hits = search_notes(
            &[n_title_speaker],
            &NotesSearchQuery {
                query: "planejamento mariana".into(),
                ..Default::default()
            },
        );
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].matched_field, "title");
        assert_eq!(hits[0].score, 83);

        // Termo 1 no resumo (parcial 68), mas key_point contém ambos (73 > 68):
        // não pode sair cedo antes de key_points.
        let mut n_summary_vs_kp = mk("sk1", "Nota sem match", 2000, "2026-12-20 10:00");
        n_summary_vs_kp.summary = Some("Resumo sobre arquitetura.".into());
        n_summary_vs_kp.key_points = vec![
            "Ponto apenas com prazo.".into(),
            "Arquitetura definida com prazo fechado.".into(),
        ];
        let hits = search_notes(
            &[n_summary_vs_kp],
            &NotesSearchQuery {
                query: "arquitetura prazo".into(),
                ..Default::default()
            },
        );
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].matched_field, "key_point");
        assert_eq!(hits[0].score, 73);
        assert_eq!(hits[0].snippet, "Arquitetura definida com prazo fechado.");
    }

    #[test]
    fn exact_title_with_extra_whitespace_and_tier_early_exit_preserve_ranking() {
        let mut n_exact_ws = mk(
            "ew1",
            "  Reunião   de   Produto  ",
            1000,
            "2026-12-20 10:00",
        );
        n_exact_ws.summary = Some("Reunião de Produto no resumo".into());
        let exact_hits = search_notes(
            &[n_exact_ws],
            &NotesSearchQuery {
                query: "reuniao   de produto".into(),
                ..Default::default()
            },
        );
        assert_eq!(exact_hits.len(), 1);
        assert_eq!(exact_hits[0].score, 100);
        assert_eq!(exact_hits[0].matched_field, "title");

        // Match parcial no título (83) + segundo termo no resumo (68) vence key_point completo (73).
        let mut n_partial_title_wins = mk("pt1", "Entrega Q4", 2000, "2026-12-20 10:00");
        n_partial_title_wins.summary = Some("Detalhe da migração.".into());
        n_partial_title_wins.key_points = vec!["Entrega Q4 com migração completa.".into()];
        let partial_hits = search_notes(
            &[n_partial_title_wins],
            &NotesSearchQuery {
                query: "entrega migracao".into(),
                ..Default::default()
            },
        );
        assert_eq!(partial_hits.len(), 1);
        assert_eq!(partial_hits[0].matched_field, "title");
        assert_eq!(partial_hits[0].score, 83);
    }

    #[test]
    fn formats_comment_author_only_when_non_blank_and_matches_across_author_and_content() {
        let mut n_named = mk("cn1", "Nota A", 1000, "2026-12-20 10:00");
        n_named.comments = vec![personas::NoteComment {
            id: "cm1".into(),
            character_id: "p1".into(),
            character_name: "Beatriz".into(),
            author_kind: "persona".into(),
            content: "Validar cronograma final.".into(),
            reply_to_id: None,
            created_at: 1100,
        }];
        let mut n_anon = mk("ca1", "Nota B", 2000, "2026-12-20 10:00");
        n_anon.comments = vec![personas::NoteComment {
            id: "cm2".into(),
            character_id: "p2".into(),
            character_name: "   ".into(),
            author_kind: "user".into(),
            content: "Validar cronograma sem autor.".into(),
            reply_to_id: None,
            created_at: 2100,
        }];

        // Multi-termo dividido entre character_name e content no mesmo comentário -> score 35.
        let named_hits = search_notes(
            &[n_named],
            &NotesSearchQuery {
                query: "beatriz cronograma".into(),
                ..Default::default()
            },
        );
        assert_eq!(named_hits.len(), 1);
        assert_eq!(named_hits[0].matched_field, "comment");
        assert_eq!(named_hits[0].score, 35);
        assert_eq!(named_hits[0].snippet, "Beatriz: Validar cronograma final.");

        // Comentário sem character_name não adiciona prefixo ": ".
        let anon_hits = search_notes(
            &[n_anon],
            &NotesSearchQuery {
                query: "cronograma autor".into(),
                ..Default::default()
            },
        );
        assert_eq!(anon_hits.len(), 1);
        assert_eq!(anon_hits[0].matched_field, "comment");
        assert_eq!(anon_hits[0].score, 35);
        assert_eq!(anon_hits[0].snippet, "Validar cronograma sem autor.");
    }

    #[test]
    fn empty_query_truncates_before_snippet_generation_and_preserves_order() {
        let notes: Vec<Note> = (0..30)
            .map(|i| {
                let mut n = mk(
                    &format!("e-{i:02}"),
                    &format!("Nota {i}"),
                    (i as u64) * 100,
                    "2026-12-20 10:00",
                );
                n.summary = Some(format!("Resumo da nota {i} com conteúdo sintético."));
                n
            })
            .collect();

        let hits = search_notes(
            &notes,
            &NotesSearchQuery {
                query: String::new(),
                limit: Some(5),
                ..Default::default()
            },
        );
        assert_eq!(hits.len(), 5);
        let ids: Vec<&str> = hits.iter().map(|h| h.id.as_str()).collect();
        assert_eq!(ids, vec!["e-29", "e-28", "e-27", "e-26", "e-25"]);
        assert_eq!(hits[0].matched_field, "");
        assert_eq!(hits[0].score, 0);
        assert!(hits[0].highlights.is_empty());
        assert_eq!(hits[0].snippet, "Resumo da nota 29 com conteúdo sintético.");
    }

    #[test]
    fn highlights_remain_aligned_with_emojis() {
        let mut n = mk("em1", "Notas", 1000, "2026-12-20 10:00");
        n.lines = vec![Line {
            id: "line-em".into(),
            speaker: "me".into(),
            start: 0.0,
            end: 3.0,
            text: "🚀 Lançamento de foguete 🎯 confirmado".into(),
        }];
        let hits = search_notes(
            &[n],
            &NotesSearchQuery {
                query: "foguete lancamento".into(),
                ..Default::default()
            },
        );
        assert_eq!(hits.len(), 1);
        let hit = &hits[0];
        assert_eq!(hit.line_id.as_deref(), Some("line-em"));
        let slices: Vec<String> = hit
            .highlights
            .iter()
            .map(|&[s, e]| hit.snippet.chars().skip(s).take(e - s).collect::<String>())
            .collect();
        assert_eq!(slices, vec!["Lançamento", "foguete"]);
    }

    #[test]
    fn matches_nfd_and_dotted_capital_i_covering_combining_marks() {
        let mut n = mk("nfd1", "Notas", 1000, "2026-12-20 10:00");
        n.lines = vec![Line {
            id: "line-nfd".into(),
            speaker: "me".into(),
            start: 0.0,
            end: 4.0,
            text: "Reunia\u{0303}o de cafe\u{0301} sobre İSTANBUL".into(),
        }];
        let hits = search_notes(
            &[n],
            &NotesSearchQuery {
                query: "reuniao cafe istanbul".into(),
                ..Default::default()
            },
        );
        assert_eq!(hits.len(), 1);
        let hit = &hits[0];
        let slices: Vec<String> = hit
            .highlights
            .iter()
            .map(|&[s, e]| hit.snippet.chars().skip(s).take(e - s).collect::<String>())
            .collect();
        assert_eq!(slices, vec!["Reunia\u{0303}o", "cafe\u{0301}", "İSTANBUL"]);

        let n_sharp = mk("ss1", "Straße", 2000, "2026-12-20 10:00");
        let sharp_hits = search_notes(
            &[n_sharp],
            &NotesSearchQuery {
                query: "strasse".into(),
                ..Default::default()
            },
        );
        assert!(sharp_hits.is_empty(), "ß não entra na dobra de busca");
    }

    #[test]
    fn truncates_snippets_over_160_chars_keeping_valid_highlights() {
        let prefix = "Contexto inicial longo para preencher o trecho ".repeat(4);
        let suffix = " continuação final extensa para testar corte seguro".repeat(4);
        let mut n = mk("long1", "Nota extensa", 1000, "2026-12-20 10:00");
        n.lines = vec![Line {
            id: "line-long".into(),
            speaker: "me".into(),
            start: 0.0,
            end: 10.0,
            text: format!("{prefix}decisa\u{0303}o 🚀 estratégica{suffix}"),
        }];
        let hits = search_notes(
            &[n],
            &NotesSearchQuery {
                query: "decisao estrategica".into(),
                ..Default::default()
            },
        );
        assert_eq!(hits.len(), 1);
        let hit = &hits[0];
        let char_len = hit.snippet.chars().count();
        assert!(hit.snippet.starts_with('…'));
        assert!(hit.snippet.ends_with('…'));
        assert!(char_len <= SEARCH_SNIPPET_MAX_CHARS + 6);
        let slices: Vec<String> = hit
            .highlights
            .iter()
            .map(|&[s, e]| {
                assert!(s < e && e <= char_len);
                hit.snippet.chars().skip(s).take(e - s).collect::<String>()
            })
            .collect();
        assert_eq!(slices, vec!["decisa\u{0303}o", "estratégica"]);
    }

    #[test]
    #[ignore]
    fn bench_search_1000_synthetic_notes_p95() {
        let notes: Vec<Note> = (0..1000)
            .map(|i| {
                let mut n = mk(
                    &format!("bench-{i:04}"),
                    &format!("Reunião semanal #{i}"),
                    1_766_000_000_000 + i as u64 * 60_000,
                    if i % 5 == 0 {
                        "invalida"
                    } else {
                        "2026-12-20 10:00"
                    },
                );
                n.summary = Some(format!(
                    "Resumo sintético sobre planejamento e orçamento da frente {}.",
                    i % 17
                ));
                n.lines = (0..8)
                    .map(|j| Line {
                        id: format!("l-{i}-{j}"),
                        speaker: "me".into(),
                        start: (j * 5) as f64,
                        end: (j * 5 + 4) as f64,
                        text: format!(
                            "Fala {j} da nota {i} com decisa\u{0303}o 🚀 sobre cronograma e entrega."
                        ),
                    })
                    .collect();
                n
            })
            .collect();
        let queries = [
            NotesSearchQuery {
                query: "orcamento cronograma".into(),
                ..Default::default()
            },
            NotesSearchQuery {
                query: "decisao entrega".into(),
                ..Default::default()
            },
            NotesSearchQuery {
                query: "reuniao".into(),
                date: Some("2026-12-20".into()),
                ..Default::default()
            },
        ];
        let mut samples = Vec::with_capacity(60);
        for run in 0..60 {
            let q = &queries[run % queries.len()];
            let started = std::time::Instant::now();
            let hits = search_notes(&notes, q);
            std::hint::black_box(hits);
            samples.push(started.elapsed());
        }
        samples.sort();
        let p50 = samples[samples.len() / 2];
        let p95 = samples[(samples.len() * 95) / 100];
        let max = samples[samples.len() - 1];
        println!(
            "notes_search 1000 notas: p50={:.2}ms p95={:.2}ms max={:.2}ms",
            p50.as_secs_f64() * 1000.0,
            p95.as_secs_f64() * 1000.0,
            max.as_secs_f64() * 1000.0
        );
    }
}

#[cfg(test)]
mod trash_tests {
    use super::*;

    fn temp_notes_root(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "lumen-notes-trash-{tag}-{}-{}",
            std::process::id(),
            now_ms()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn sample_note(id: &str, title: &str, status: Status) -> Note {
        Note {
            id: id.into(),
            title: title.into(),
            title_edited: true,
            start: 1_700_000_000_000,
            end: Some(1_700_000_060_000),
            app: Some("Teams".into()),
            status,
            speakers: Vec::new(),
            lines: vec![Line {
                id: "l1".into(),
                start: 0.0,
                end: 1.0,
                speaker: "me".into(),
                text: "Conteúdo importante da reunião".into(),
            }],
            summary: Some("Resumo preservado".into()),
            key_points: vec!["Ponto 1".into()],
            todos: Vec::new(),
            error: None,
            start_local: "2026-12-20 14:00".into(),
            comments: Vec::new(),
            comment_hash: None,
            review: Review::Kept,
            origin: Some("meeting".into()),
            tags: Vec::new(),
            task_id: None,
            summary_edited: false,
            template_id: None,
            audio_notice: None,
            linked_note_ids: vec!["n-other".into()],
            deleted_at: None,
        }
    }

    #[test]
    fn move_to_trash_and_restore_preserves_fields_and_links() {
        let root = temp_notes_root("move-restore");
        let n1 = sample_note("n-1", "Alinhamento semanal", Status::Ready);
        let mut n2 = sample_note("n-other", "Nota conectada", Status::Ready);
        n2.linked_note_ids = vec!["n-1".into()];
        persist_note(&root.join(&n1.id), &n1).unwrap();
        persist_note(&root.join(&n2.id), &n2).unwrap();

        let mut active = vec![n1.clone(), n2.clone()];
        let mut trashed = Vec::new();
        let now = 1_750_000_000_000;

        let moved = move_note_to_trash(&root, &mut active, &mut trashed, "n-1", now).unwrap();
        assert_eq!(moved.deleted_at, Some(now));
        assert!(!root.join("n-1").exists());
        assert!(trash_folder_in(&root)
            .join("n-1")
            .join("note.json")
            .exists());
        assert_eq!(active.len(), 1);
        assert_eq!(trashed.len(), 1);

        // Incoming link from n-other to trashed n-1 is marked missing while n-1 is in trash.
        let snap_while_trashed = snapshot_note(&active, "n-other", None, Vec::new());
        assert_eq!(snap_while_trashed.linked_notes.len(), 1);
        assert!(snap_while_trashed.linked_notes[0].missing);

        // Search in view="trash" finds trashed note; active views do not.
        let trash_hits = search_notes(
            &trashed,
            &NotesSearchQuery {
                query: "Alinhamento".into(),
                view: "trash".into(),
                ..Default::default()
            },
        );
        assert_eq!(trash_hits.len(), 1);
        assert_eq!(trash_hits[0].id, "n-1");

        let active_hits = search_notes(
            &trashed,
            &NotesSearchQuery {
                query: "Alinhamento".into(),
                view: "all".into(),
                ..Default::default()
            },
        );
        assert!(active_hits.is_empty());

        let restored = restore_note_from_trash(&root, &mut active, &mut trashed, "n-1").unwrap();
        assert_eq!(restored.deleted_at, None);
        assert_eq!(restored.summary.as_deref(), Some("Resumo preservado"));
        assert_eq!(restored.linked_note_ids, vec!["n-other".to_string()]);
        assert!(root.join("n-1").join("note.json").exists());
        assert!(!trash_folder_in(&root).join("n-1").exists());
        assert_eq!(active.len(), 2);
        assert!(trashed.is_empty());

        // Incoming link resolves again once restored.
        let snap_restored = snapshot_note(&active, "n-other", None, Vec::new());
        assert_eq!(snap_restored.linked_notes.len(), 1);
        assert!(!snap_restored.linked_notes[0].missing);

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn rejects_deleting_recording_or_processing_notes() {
        let root = temp_notes_root("reject-busy");
        let rec = sample_note("n-rec", "Gravando", Status::Recording);
        let proc_note = sample_note("n-proc", "Processando", Status::Processing);
        let mut active = vec![rec, proc_note];
        let mut trashed = Vec::new();

        assert!(move_note_to_trash(&root, &mut active, &mut trashed, "n-rec", 1_000).is_err());
        assert!(move_note_to_trash(&root, &mut active, &mut trashed, "n-proc", 1_000).is_err());
        assert_eq!(active.len(), 2);
        assert!(trashed.is_empty());

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn purge_single_empty_trash_and_30_day_expiry() {
        let root = temp_notes_root("purge-expiry");
        let trash_root = trash_folder_in(&root);
        let now = 2_000_000_000_000u64;

        let mut expired = sample_note("n-old", "Antiga", Status::Ready);
        expired.deleted_at = Some(now - TRASH_RETENTION_MS - 1_000);
        let mut recent1 = sample_note("n-r1", "Recente 1", Status::Ready);
        recent1.deleted_at = Some(now - 60_000);
        let mut recent2 = sample_note("n-r2", "Recente 2", Status::Ready);
        recent2.deleted_at = Some(now - 120_000);

        persist_note(&trash_root.join(&expired.id), &expired).unwrap();
        persist_note(&trash_root.join(&recent1.id), &recent1).unwrap();
        persist_note(&trash_root.join(&recent2.id), &recent2).unwrap();

        let TrashLoad {
            trashed: mut loaded,
            expired_ids,
        } = load_trash_from_dir(&trash_root, now);
        assert!(
            !trash_root.join("n-old").exists(),
            "expired note must be purged"
        );
        assert_eq!(expired_ids, vec!["n-old".to_string()]);
        assert_eq!(
            loaded.iter().map(|n| n.id.as_str()).collect::<Vec<_>>(),
            vec!["n-r1", "n-r2"]
        );

        assert!(purge_note_from_trash(&root, &mut loaded, "n-r1").unwrap());
        assert!(!purge_note_from_trash(&root, &mut loaded, "n-inexistente").unwrap());
        assert!(!trash_root.join("n-r1").exists());
        assert_eq!(loaded.len(), 1);

        let outcome = empty_trash_dir(&root, &mut loaded);
        assert!(outcome.first_error.is_none());
        assert_eq!(outcome.removed, 1);
        assert_eq!(outcome.purged_ids, vec!["n-r2".to_string()]);
        assert!(loaded.is_empty());
        assert!(!trash_root.join("n-r2").exists());

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn load_trash_without_deleted_at_does_not_purge_old_note() {
        let root = temp_notes_root("missing-deleted-at");
        let trash_root = trash_folder_in(&root);
        let now = 2_000_000_000_000u64;

        let mut old_note = sample_note("n-old-no-ts", "Antiga sem deleted_at", Status::Ready);
        old_note.start = now - (TRASH_RETENTION_MS * 2);
        old_note.deleted_at = None;
        persist_note(&trash_root.join(&old_note.id), &old_note).unwrap();

        let TrashLoad {
            trashed: loaded,
            expired_ids,
        } = load_trash_from_dir(&trash_root, now);
        assert!(expired_ids.is_empty());
        assert_eq!(
            loaded.len(),
            1,
            "note without deleted_at must not be purged"
        );
        assert_eq!(loaded[0].id, "n-old-no-ts");
        assert_eq!(loaded[0].deleted_at, Some(now));
        assert!(trash_root.join("n-old-no-ts").join("note.json").exists());

        let disk_text =
            std::fs::read_to_string(trash_root.join("n-old-no-ts").join("note.json")).unwrap();
        let disk_note: Note = serde_json::from_str(&disk_text).unwrap();
        assert_eq!(disk_note.deleted_at, Some(now));

        // Expires normally 30 days after discovery.
        let after_30d = load_trash_from_dir(&trash_root, now + TRASH_RETENTION_MS + 1);
        assert!(after_30d.trashed.is_empty());
        assert_eq!(after_30d.expired_ids, vec!["n-old-no-ts".to_string()]);
        assert!(!trash_root.join("n-old-no-ts").exists());

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn load_active_clears_stale_deleted_at_after_crash() {
        let root = temp_notes_root("stale-deleted-at");
        let mut crashed = sample_note("n-crash", "Crash antes de mover", Status::Ready);
        crashed.deleted_at = Some(1_750_000_000_000);
        persist_note(&root.join(&crashed.id), &crashed).unwrap();

        let loaded = load_active_notes_from_dir(&root);
        assert_eq!(loaded.len(), 1);
        assert_eq!(loaded[0].deleted_at, None);

        let disk_text = std::fs::read_to_string(root.join("n-crash").join("note.json")).unwrap();
        let disk_note: Note = serde_json::from_str(&disk_text).unwrap();
        assert_eq!(disk_note.deleted_at, None);

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn move_to_trash_rolls_back_deleted_at_when_move_fails() {
        let root = temp_notes_root("rollback-move-fail");
        let n1 = sample_note("n-fail", "Nota com erro ao mover", Status::Ready);
        persist_note(&root.join(&n1.id), &n1).unwrap();
        // Bloqueia a criação de `.trash` com um arquivo regular para forçar falha em `move_dir`.
        std::fs::write(trash_folder_in(&root), b"not-a-dir").unwrap();

        let mut active = vec![n1];
        let mut trashed = Vec::new();
        assert!(move_note_to_trash(
            &root,
            &mut active,
            &mut trashed,
            "n-fail",
            1_750_000_000_000
        )
        .is_err());
        assert_eq!(active.len(), 1);
        assert!(trashed.is_empty());

        let disk_text = std::fs::read_to_string(root.join("n-fail").join("note.json")).unwrap();
        let disk_note: Note = serde_json::from_str(&disk_text).unwrap();
        assert_eq!(disk_note.deleted_at, None);

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn restore_from_trash_refuses_to_overwrite_existing_active_dir() {
        let root = temp_notes_root("restore-no-overwrite");
        let trash_root = trash_folder_in(&root);

        let active_note = sample_note("n-dup", "Versão ativa preservada", Status::Ready);
        let mut trashed_note = sample_note("n-dup", "Versão antiga na lixeira", Status::Ready);
        trashed_note.deleted_at = Some(1_750_000_000_000);

        persist_note(&root.join("n-dup"), &active_note).unwrap();
        persist_note(&trash_root.join("n-dup"), &trashed_note).unwrap();

        let mut active = Vec::new();
        let mut trashed = vec![trashed_note];

        assert!(restore_note_from_trash(&root, &mut active, &mut trashed, "n-dup").is_err());
        assert!(active.is_empty());
        assert_eq!(trashed.len(), 1);

        let active_disk: Note = serde_json::from_str(
            &std::fs::read_to_string(root.join("n-dup").join("note.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(active_disk.title, "Versão ativa preservada");
        assert!(trash_root.join("n-dup").join("note.json").exists());

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn trash_restore_and_permanent_delete_sync_with_strict_receiver() {
        use crate::tasks::sync_notes::NoteSyncStore;
        use crate::tasks::sync_v11::SyncV11Store;
        use std::collections::{BTreeMap, BTreeSet};

        #[derive(Default)]
        struct StrictReceiver {
            notes: BTreeMap<String, (u32, String)>,
            tombstones: BTreeSet<String>,
        }

        impl StrictReceiver {
            fn deliver(&mut self, v11: &mut SyncV11Store) -> usize {
                let envs: Vec<_> = v11
                    .outbox()
                    .iter()
                    .filter(|item| item.envelope.entity_type == "note")
                    .map(|item| item.envelope.clone())
                    .collect();
                let mut applied = 0usize;
                for env in envs {
                    v11.remove_outbox_entity("note", &env.entity_id);
                    if self.tombstones.contains(&env.entity_id) {
                        continue;
                    }
                    if env
                        .payload
                        .get("deleted_at")
                        .and_then(|v| v.as_str())
                        .is_some()
                    {
                        self.notes.remove(&env.entity_id);
                        self.tombstones.insert(env.entity_id.clone());
                        applied += 1;
                    } else {
                        let cur = self.notes.get(&env.entity_id).map(|(v, _)| *v).unwrap_or(0);
                        if env.new_version > cur {
                            let title = env
                                .payload
                                .get("title")
                                .and_then(|v| v.as_str())
                                .unwrap_or_default()
                                .to_string();
                            self.notes
                                .insert(env.entity_id.clone(), (env.new_version, title));
                            applied += 1;
                        }
                    }
                }
                applied
            }
        }

        let root = temp_notes_root("trash-sync-receiver");
        let sync_dir = root.join("sync-state");
        let now_u64 = 1_766_000_000_000u64;
        let now_i64 = now_u64 as i64;

        let mut n1 = sample_note("n-sync-1", "Nota 1", Status::Ready);
        n1.start = now_u64 - 86_400_000;
        let mut n2 = sample_note("n-sync-2", "Nota 2", Status::Ready);
        n2.start = now_u64 - 86_400_000;
        let mut n3 = sample_note("n-sync-3", "Nota 3", Status::Ready);
        n3.start = now_u64 - 86_400_000;

        for n in [&n1, &n2, &n3] {
            persist_note(&root.join(&n.id), n).unwrap();
        }

        let mut active = vec![n1.clone(), n2.clone(), n3.clone()];
        let mut trashed = Vec::new();
        let mut v11 = SyncV11Store::load_at(sync_dir.clone());
        let mut ns = NoteSyncStore::load_at(sync_dir);
        let mut receiver = StrictReceiver::default();

        // Sincroniza todas as notas inicialmente.
        for n in &active {
            assert!(ns
                .enqueue_note_upsert(n, &mut v11, "dev-pc-01", now_i64)
                .unwrap());
        }
        assert_eq!(receiver.deliver(&mut v11), 3);

        // 1) Mover n1 para a Lixeira NÃO gera tombstone; restaurar e editar continua sincronizando.
        move_note_to_trash(
            &root,
            &mut active,
            &mut trashed,
            "n-sync-1",
            now_u64 + 1_000,
        )
        .unwrap();
        assert_eq!(receiver.deliver(&mut v11), 0);
        assert!(!receiver.tombstones.contains("n-sync-1"));

        let mut restored =
            restore_note_from_trash(&root, &mut active, &mut trashed, "n-sync-1").unwrap();
        restored.title = "Nota 1 restaurada".into();
        assert!(ns
            .enqueue_note_upsert(&restored, &mut v11, "dev-pc-01", now_i64 + 2_000)
            .unwrap());
        assert_eq!(receiver.deliver(&mut v11), 1);
        assert_eq!(
            receiver.notes.get("n-sync-1"),
            Some(&(2, "Nota 1 restaurada".to_string()))
        );

        // 2) Purga individual, esvaziar lixeira e expiração de 30 dias geram tombstones definitivos.
        move_note_to_trash(
            &root,
            &mut active,
            &mut trashed,
            "n-sync-1",
            now_u64 + 3_000,
        )
        .unwrap();
        move_note_to_trash(
            &root,
            &mut active,
            &mut trashed,
            "n-sync-2",
            now_u64 + 3_000,
        )
        .unwrap();
        move_note_to_trash(
            &root,
            &mut active,
            &mut trashed,
            "n-sync-3",
            now_u64 + 3_000,
        )
        .unwrap();

        assert!(purge_note_from_trash(&root, &mut trashed, "n-sync-1").unwrap());
        assert!(ns
            .enqueue_note_delete("n-sync-1", &mut v11, "dev-pc-01", now_i64 + 4_000)
            .unwrap());

        // Simula expiração de 30 dias em n-sync-2 via load_trash_from_dir.
        let trash_root = trash_folder_in(&root);
        let mut expired_n2 = trashed.iter().find(|n| n.id == "n-sync-2").unwrap().clone();
        expired_n2.deleted_at = Some(now_u64 - TRASH_RETENTION_MS - 1_000);
        persist_note(&trash_root.join("n-sync-2"), &expired_n2).unwrap();
        let TrashLoad {
            trashed: mut remaining,
            expired_ids,
        } = load_trash_from_dir(&trash_root, now_u64 + 5_000);
        assert_eq!(expired_ids, vec!["n-sync-2".to_string()]);
        for id in expired_ids {
            assert!(ns
                .enqueue_note_delete(&id, &mut v11, "dev-pc-01", now_i64 + 5_000)
                .unwrap());
        }

        // Esvaziar lixeira remove n-sync-3 e devolve seu ID para enfileirar o tombstone.
        let emptied = empty_trash_dir(&root, &mut remaining);
        assert!(emptied.first_error.is_none());
        assert_eq!(emptied.purged_ids, vec!["n-sync-3".to_string()]);
        for id in emptied.purged_ids {
            assert!(ns
                .enqueue_note_delete(&id, &mut v11, "dev-pc-01", now_i64 + 6_000)
                .unwrap());
        }

        assert_eq!(receiver.deliver(&mut v11), 3);
        assert!(receiver.notes.is_empty());
        assert!(receiver.tombstones.contains("n-sync-1"));
        assert!(receiver.tombstones.contains("n-sync-2"));
        assert!(receiver.tombstones.contains("n-sync-3"));

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn empty_trash_partial_failure_returns_purged_ids_keeps_failed_and_retries() {
        use crate::tasks::sync_notes::NoteSyncStore;
        use crate::tasks::sync_v11::SyncV11Store;

        let root = temp_notes_root("empty-trash-partial-failure");
        let sync_dir = root.join("sync-state");
        let now_u64 = 1_766_000_000_000u64;
        let now_i64 = now_u64 as i64;

        let mut active = vec![
            sample_note("n-part-1", "Nota 1", Status::Ready),
            sample_note("n-part-2", "Nota 2 em uso", Status::Ready),
            sample_note("n-part-3", "Nota 3", Status::Ready),
        ];
        for n in &mut active {
            n.start = now_u64 - 60_000;
            persist_note(&root.join(&n.id), n).unwrap();
        }
        let mut trashed = Vec::new();

        let mut v11 = SyncV11Store::load_at(sync_dir.clone());
        let mut ns = NoteSyncStore::load_at(sync_dir);
        for n in &active {
            assert!(ns
                .enqueue_note_upsert(n, &mut v11, "dev-pc-01", now_i64)
                .unwrap());
            v11.remove_outbox_entity("note", &n.id);
        }

        for id in ["n-part-1", "n-part-2", "n-part-3"] {
            move_note_to_trash(&root, &mut active, &mut trashed, id, now_u64 + 1_000).unwrap();
        }
        let trash_root = trash_folder_in(&root);

        // Primeira tentativa: pasta da segunda nota falha (em uso), mas 1ª e 3ª são removidas
        // e retornadas em purged_ids para enfileirar suas marcas de exclusão.
        let partial = empty_trash_dir_with(&root, &mut trashed, |path| {
            if path.file_name().and_then(|n| n.to_str()) == Some("n-part-2") {
                Err("pasta em uso".into())
            } else {
                delete_note_dir(path)
            }
        });
        assert_eq!(partial.first_error.as_deref(), Some("pasta em uso"));
        assert_eq!(partial.removed, 2);
        assert_eq!(
            partial.purged_ids,
            vec!["n-part-1".to_string(), "n-part-3".to_string()]
        );
        assert!(!trash_root.join("n-part-1").exists());
        assert!(trash_root.join("n-part-2").exists());
        assert!(!trash_root.join("n-part-3").exists());
        assert_eq!(
            trashed.iter().map(|n| n.id.as_str()).collect::<Vec<_>>(),
            vec!["n-part-2"]
        );

        for id in &partial.purged_ids {
            assert!(ns
                .enqueue_note_delete(id, &mut v11, "dev-pc-01", now_i64 + 2_000)
                .unwrap());
        }
        assert!(ns.is_deleted("n-part-1"));
        assert!(!ns.is_deleted("n-part-2"));
        assert!(ns.is_deleted("n-part-3"));

        // Nova tentativa (pasta liberada): remove n-part-2 e devolve seu ID em purged_ids.
        let retry = empty_trash_dir(&root, &mut trashed);
        assert!(retry.first_error.is_none());
        assert_eq!(retry.removed, 1);
        assert_eq!(retry.purged_ids, vec!["n-part-2".to_string()]);
        assert!(trashed.is_empty());
        assert!(!trash_root.join("n-part-2").exists());

        for id in &retry.purged_ids {
            assert!(ns
                .enqueue_note_delete(id, &mut v11, "dev-pc-01", now_i64 + 3_000)
                .unwrap());
        }
        assert!(ns.is_deleted("n-part-2"));

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn remote_comments_on_trashed_note_are_reflected_after_restore() {
        let root = temp_notes_root("remote-comments-trashed");
        let now = 2_000_000_000_000u64;
        let mut note = sample_note("n-cmt-trash", "Nota com comentários", Status::Ready);
        note.comments.push(personas::NoteComment {
            id: "cmt-existing".into(),
            character_id: "user".into(),
            character_name: "Dono".into(),
            author_kind: "user".into(),
            content: "Comentário inicial".into(),
            reply_to_id: None,
            created_at: now - 10_000,
        });
        persist_note(&root.join(&note.id), &note).unwrap();
        let mut active = vec![note];
        let mut trashed = Vec::new();

        move_note_to_trash(&root, &mut active, &mut trashed, "n-cmt-trash", now).unwrap();
        let ops = [
            RemoteNoteOp::AddComment {
                note_id: "n-cmt-trash".into(),
                comment: personas::NoteComment {
                    id: "cmt-phone".into(),
                    character_id: "user".into(),
                    character_name: "Dono".into(),
                    author_kind: "user".into(),
                    content: "Criado no celular enquanto na lixeira".into(),
                    reply_to_id: None,
                    created_at: now + 1_000,
                },
            },
            RemoteNoteOp::DeleteComment {
                note_id: "n-cmt-trash".into(),
                comment_id: "cmt-existing".into(),
            },
        ];
        let touched = merge_remote_ops(&mut trashed, &ops);
        assert_eq!(touched, HashSet::from([0]));
        persist_note(&trash_folder_in(&root).join(&trashed[0].id), &trashed[0]).unwrap();

        let restored =
            restore_note_from_trash(&root, &mut active, &mut trashed, "n-cmt-trash").unwrap();
        let ids: Vec<&str> = restored.comments.iter().map(|c| c.id.as_str()).collect();
        assert_eq!(ids, vec!["cmt-phone"]);

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn sobra_sem_note_json_nao_impede_restaurar() {
        let root = temp_notes_root("sobra-restore");
        let trash_root = trash_folder_in(&root);
        let mut trashed_note = sample_note("n-sobra", "Restaurar", Status::Ready);
        trashed_note.deleted_at = Some(1_750_000_000_000);
        persist_note(&trash_root.join("n-sobra"), &trashed_note).unwrap();
        // Sobra de uma cópia interrompida: pasta ativa sem note.json.
        std::fs::create_dir_all(root.join("n-sobra")).unwrap();
        std::fs::write(root.join("n-sobra").join("audio.wav"), b"x").unwrap();

        let mut active = Vec::new();
        let mut trashed = vec![trashed_note];
        let restored =
            restore_note_from_trash(&root, &mut active, &mut trashed, "n-sobra").unwrap();
        assert_eq!(restored.id, "n-sobra");
        assert!(root.join("n-sobra").join("note.json").exists());
        assert!(!root.join("n-sobra").join("audio.wav").exists());
        assert!(trashed.is_empty());

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn copia_ativa_no_disco_nao_vai_ao_sync_na_exclusao_definitiva() {
        let root = temp_notes_root("ativa-no-sync");
        let trash_root = trash_folder_in(&root);
        let now = 2_000_000_000_000u64;

        // Esvaziar a Lixeira.
        let a = sample_note("n-a", "A", Status::Ready);
        persist_note(&root.join("n-a"), &a).unwrap();
        let mut a_trash = a.clone();
        a_trash.deleted_at = Some(now - 1_000);
        persist_note(&trash_root.join("n-a"), &a_trash).unwrap();
        let outcome = empty_trash_dir(&root, &mut vec![a_trash]);
        assert!(outcome.first_error.is_none());
        assert_eq!(outcome.removed, 1);
        assert!(outcome.purged_ids.is_empty());
        assert!(!trash_root.join("n-a").exists());
        assert!(root.join("n-a").join("note.json").exists());

        // Exclusão definitiva.
        let b = sample_note("n-b", "B", Status::Ready);
        persist_note(&root.join("n-b"), &b).unwrap();
        let mut b_trash = b.clone();
        b_trash.deleted_at = Some(now - 1_000);
        persist_note(&trash_root.join("n-b"), &b_trash).unwrap();
        assert!(!purge_note_from_trash(&root, &mut vec![b_trash], "n-b").unwrap());
        assert!(!trash_root.join("n-b").exists());
        assert!(root.join("n-b").join("note.json").exists());

        // Expiração de 30 dias.
        let c = sample_note("n-c", "C", Status::Ready);
        persist_note(&root.join("n-c"), &c).unwrap();
        let mut c_trash = c.clone();
        c_trash.deleted_at = Some(now - TRASH_RETENTION_MS - 1_000);
        persist_note(&trash_root.join("n-c"), &c_trash).unwrap();
        let TrashLoad {
            trashed,
            expired_ids,
        } = load_trash_from_dir(&trash_root, now);
        assert!(trashed.is_empty());
        assert!(expired_ids.is_empty());
        assert!(!trash_root.join("n-c").exists());
        assert!(root.join("n-c").join("note.json").exists());

        let _ = std::fs::remove_dir_all(&root);
    }

    #[cfg(windows)]
    #[test]
    fn mover_para_lixeira_com_arquivo_aberto_mantem_a_copia_completa() {
        use std::os::windows::fs::OpenOptionsExt;
        let root = temp_notes_root("move-aberto");
        let note = sample_note("n-aberto", "Arquivo aberto", Status::Ready);
        persist_note(&root.join(&note.id), &note).unwrap();
        std::fs::write(root.join(&note.id).join("audio.wav"), b"audio").unwrap();
        // Só FILE_SHARE_READ: a pasta não pode ser renomeada nem o arquivo apagado.
        let aberto = std::fs::OpenOptions::new()
            .read(true)
            .share_mode(1)
            .open(root.join(&note.id).join("audio.wav"))
            .unwrap();

        let mut active = vec![note];
        let mut trashed = Vec::new();
        move_note_to_trash(&root, &mut active, &mut trashed, "n-aberto", now_ms()).unwrap();

        let no_lixo = trash_folder_in(&root).join("n-aberto");
        assert!(no_lixo.join("note.json").exists());
        assert_eq!(std::fs::read(no_lixo.join("audio.wav")).unwrap(), b"audio");
        assert!(!root.join("n-aberto").join("note.json").exists());

        drop(aberto);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn trashed_note_mutations_return_trash_locked_error_without_modifying_note() {
        let mut active_note = sample_note("n-active", "Ativa", Status::Ready);
        active_note.linked_note_ids.clear();
        let mut active = vec![active_note];
        let mut trashed_note = sample_note("n-trash", "Na lixeira", Status::Ready);
        trashed_note.deleted_at = Some(1_750_000_000_000);
        trashed_note.todos.push(Todo {
            id: "t1".into(),
            text: "Ação".into(),
            owner: None,
            due: None,
            done: false,
            task_id: None,
        });
        let trashed = vec![trashed_note];

        // 1) apply_change_checked_with_trash rejects trashed IDs with TRASH_LOCKED_ERR.
        let mut saved = false;
        let err = apply_change_checked_with_trash(
            &mut active,
            &trashed,
            "n-trash",
            |n| {
                n.title = "Mutado".into();
                Ok(())
            },
            |_| {
                saved = true;
                Ok(())
            },
        )
        .unwrap_err();
        assert_eq!(err, TRASH_LOCKED_ERR);
        assert!(!saved);

        // Missing IDs still return generic not-found error.
        let err_missing = apply_change_checked_with_trash(
            &mut active,
            &trashed,
            "n-missing",
            |_| Ok(()),
            |_| Ok(()),
        )
        .unwrap_err();
        assert_eq!(err_missing, "Nota não encontrada.");

        // 2) Linking from a trashed note returns TRASH_LOCKED_ERR.
        let err_link_src =
            apply_link_note_with_trash(&mut active, &trashed, "n-trash", "n-active", |_| Ok(()))
                .unwrap_err();
        assert_eq!(err_link_src, TRASH_LOCKED_ERR);

        // 3) Linking to a trashed note returns TRASH_LINK_TARGET_ERR.
        let err_link_dst =
            apply_link_note_with_trash(&mut active, &trashed, "n-active", "n-trash", |_| Ok(()))
                .unwrap_err();
        assert_eq!(err_link_dst, TRASH_LINK_TARGET_ERR);
        assert!(active[0].linked_note_ids.is_empty());

        // 4) Unlinking from a trashed note returns TRASH_LOCKED_ERR.
        let err_unlink =
            apply_unlink_note_with_trash(&mut active, &trashed, "n-trash", "n-active", |_| Ok(()))
                .unwrap_err();
        assert_eq!(err_unlink, TRASH_LOCKED_ERR);

        // 5) virar_tarefa_with_trash and note_to_task_with_trash reject trashed notes.
        let err_todo_task = virar_tarefa_with_trash(&mut active, &trashed, "n-trash", "t1", |_| {
            Ok("task-1".into())
        })
        .unwrap_err();
        assert_eq!(err_todo_task, TRASH_LOCKED_ERR);

        let err_note_task = note_to_task_with_trash(
            &mut active,
            &trashed,
            "n-trash",
            "Nova tarefa",
            || None,
            |_| Ok("task-2".into()),
            |_| Ok(()),
        )
        .unwrap_err();
        assert_eq!(err_note_task, TRASH_LOCKED_ERR);

        // 6) Wikilink sync and rename helpers also reject trashed notes with TRASH_LOCKED_ERR.
        let err_wikilink = apply_change_with_wikilink_sync_with_trash(
            &mut active,
            &trashed,
            "n-trash",
            |_| Ok(()),
            |_| Ok(()),
        )
        .unwrap_err();
        assert_eq!(err_wikilink, TRASH_LOCKED_ERR);

        let err_rename =
            apply_rename_note_with_trash(&mut active, &trashed, "n-trash", "Novo título", |_| {
                Ok(())
            })
            .unwrap_err();
        assert_eq!(err_rename, TRASH_LOCKED_ERR);
    }

    #[test]
    fn wikilink_sync_preserves_manual_links_and_deduplicates() {
        let mut src = sample_note("n-src", "Planejamento Q4", Status::Ready);
        src.linked_note_ids = vec!["n-manual".to_string()];
        let target = sample_note("n-sync", "Arquitetura Sync", Status::Ready);
        let manual = sample_note("n-manual", "Manual", Status::Ready);
        let mut notes = vec![src, target, manual];

        let (updated, added) = apply_change_with_wikilink_sync(
            &mut notes,
            "n-src",
            |n| {
                apply_update_summary(
                    n,
                    "Ver [[Arquitetura Sync]] e [[arquitetura sync|Sync]] e `[[Manual]]`.",
                );
                Ok(())
            },
            |_| Ok(()),
        )
        .unwrap();

        assert_eq!(added, vec!["n-sync".to_string()]);
        assert_eq!(
            updated.linked_note_ids,
            vec!["n-manual".to_string(), "n-sync".to_string()]
        );
    }

    #[test]
    fn import_batch_resolves_intra_batch_and_existing_wikilinks_by_title_and_stem() {
        let existing = vec![sample_note("n-exist", "Arquitetura Sync", Status::Ready)];

        let parsed_a = import::parse_markdown_content(
            std::path::Path::new("planejamento-q4.md"),
            "# Planejamento Q4\n\nDepende de [[Arquitetura Sync]] e [[roadmap-mobile|Mobile]].",
            1000,
            "2026-12-28 14:30",
        )
        .unwrap();
        let parsed_b = import::parse_markdown_content(
            std::path::Path::new("roadmap-mobile.md"),
            "# Roadmap Mobile\n\nParte de [[Planejamento Q4]].",
            1000,
            "2026-12-28 14:30",
        )
        .unwrap();

        let note_a = create_imported_note_record("n-a".into(), &parsed_a, "Eu".into());
        let note_b = create_imported_note_record("n-b".into(), &parsed_b, "Eu".into());
        let mut batch = vec![
            (note_a, parsed_a.file_stem, parsed_a.wikilinks),
            (note_b, parsed_b.file_stem, parsed_b.wikilinks),
        ];

        let touched = resolve_import_batch_wikilinks(&existing, &mut batch);
        assert_eq!(touched, vec!["n-exist".to_string()]);
        assert_eq!(
            batch[0].0.linked_note_ids,
            vec!["n-exist".to_string(), "n-b".to_string()]
        );
        assert_eq!(batch[1].0.linked_note_ids, vec!["n-a".to_string()]);
    }

    #[test]
    fn rename_note_propagates_wikilinks_in_summary_key_points_and_lines_preserving_aliases() {
        let target = sample_note("n-target", "Arquitetura Sync", Status::Ready);
        let mut ref_note = sample_note("n-ref", "Planejamento Q4", Status::Ready);
        ref_note.summary = Some(
            "Baseado em [[Arquitetura Sync]] e [[arquitetura sync|Sync]] e `[[Arquitetura Sync]]`."
                .to_string(),
        );
        ref_note.key_points = vec!["Alinhar com [[Arquitetura Sync]]".to_string()];
        ref_note.lines = vec![Line {
            id: "l1".to_string(),
            speaker: builder::ME.to_string(),
            start: 0.0,
            end: 1.0,
            text: "Discutimos [[Arquitetura Sync|o sync]] na call.".to_string(),
        }];

        let mut notes = vec![target, ref_note];
        let mut saved_ids: Vec<String> = Vec::new();
        let (renamed, updated_refs) =
            apply_rename_note(&mut notes, "n-target", "Sync Local-First", |n| {
                saved_ids.push(n.id.clone());
                Ok(())
            })
            .unwrap();

        assert_eq!(renamed.title, "Sync Local-First");
        assert!(renamed.title_edited);
        assert_eq!(updated_refs, vec!["n-ref".to_string()]);
        assert_eq!(saved_ids, vec!["n-target".to_string(), "n-ref".to_string()]);

        let updated_ref = &notes[1];
        assert_eq!(
            updated_ref.summary.as_deref(),
            Some("Baseado em [[Sync Local-First]] e [[Sync Local-First|Sync]] e `[[Arquitetura Sync]]`.")
        );
        assert_eq!(
            updated_ref.key_points,
            vec!["Alinhar com [[Sync Local-First]]".to_string()]
        );
        assert_eq!(
            updated_ref.lines[0].text,
            "Discutimos [[Sync Local-First|o sync]] na call."
        );
    }
}

#[cfg(test)]
mod remote_ops_tests;
