#![allow(dead_code)] // F3a: chamadores viviam em vigia/.
                     // Índice somente leitura de pistas do Anotador para superfícies proativas (avisos antes de
                     // compromissos e Pauta do dia). Lê apenas o estado em memória do `NoteTaker`, sem E/S em disco,
                     // sem chamadas a modelo e sem temporizadores. Respeita o modo privado (`silencio::modos_no_app`).

use tauri::AppHandle;

use crate::sealed_store::hash_id;
use crate::sync_ext::LockExt;
use crate::text_fold::fold_pt;

use super::builder::Todo;
use super::{get, Note, Review, Status};

/// Resumo enxuto de uma nota ligada a um compromisso próximo (nunca leva transcrição crua).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RelatedNoteCue {
    pub title: String,
    pub summary: Option<String>,
    pub open_todos: usize,
}

/// Pendência derivada de uma nota pronta para entrar na Pauta do dia (id opaco, sem corpo cru).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PautaNoteCue {
    pub id_opaco: String,
    pub titulo: String,
}

/// Item de tarefa aberto e ainda não convertido extraído de uma nota pronta (sem transcrição crua).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PostMeetingNoteTodo {
    pub todo_id: String,
    pub text: String,
    pub owner: Option<String>,
    pub due: Option<String>,
}

/// Nota pronta e não arquivada correlacionada a uma reunião encerrada.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PostMeetingNoteCue {
    pub note_id: String,
    pub title: String,
    pub summary: Option<String>,
    pub open_todos: Vec<PostMeetingNoteTodo>,
}

/// Margem em milissegundos antes e depois da reunião para casar gravações iniciadas/encerradas próximo do horário.
const POST_MEETING_OVERLAP_SLACK_MS: i64 = 15 * 60_000;

fn is_eligible(note: &Note) -> bool {
    note.status == Status::Ready && note.review != Review::Archived
}

fn open_unconverted_todos(note: &Note) -> impl Iterator<Item = &Todo> {
    note.todos.iter().filter(|t| !t.done && t.task_id.is_none())
}

fn normalize_space(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn short_summary(note: &Note) -> Option<String> {
    note.summary
        .as_deref()
        .map(normalize_space)
        .filter(|s| !s.is_empty())
        .or_else(|| {
            note.key_points
                .iter()
                .map(|p| normalize_space(p))
                .find(|p| !p.is_empty())
        })
}

/// Busca notas prontas e não arquivadas cujo título ou nomes de participantes casem com
/// `match_words` (após `fold_pt`). Retorna vazio em modo privado ou sem palavras de busca.
pub fn matching_notes_from_slice(
    notes: &[Note],
    match_words: &[String],
    privado: bool,
    limit: usize,
) -> Vec<RelatedNoteCue> {
    if privado || limit == 0 {
        return Vec::new();
    }
    let folded_words: Vec<String> = match_words
        .iter()
        .map(|w| fold_pt(w.trim()))
        .filter(|w| !w.is_empty())
        .collect();
    if folded_words.is_empty() {
        return Vec::new();
    }

    let mut eligible: Vec<&Note> = notes.iter().filter(|n| is_eligible(n)).collect();
    eligible.sort_by(|a, b| b.start.cmp(&a.start).then_with(|| a.id.cmp(&b.id)));

    let mut out = Vec::new();
    for note in eligible {
        if out.len() >= limit {
            break;
        }
        let folded_title = fold_pt(&note.title);
        let matches_title = folded_words
            .iter()
            .any(|w| folded_title.contains(w.as_str()));
        let matches_speaker = !matches_title
            && note.speakers.iter().any(|s| {
                let folded_name = fold_pt(&s.name);
                !folded_name.is_empty()
                    && folded_words
                        .iter()
                        .any(|w| folded_name.contains(w.as_str()))
            });
        if !matches_title && !matches_speaker {
            continue;
        }
        let title = normalize_space(&note.title);
        out.push(RelatedNoteCue {
            title: if title.is_empty() {
                "Nota sem título".to_string()
            } else {
                title
            },
            summary: short_summary(note),
            open_todos: open_unconverted_todos(note).count(),
        });
    }
    out
}

/// Versão ligada ao `AppHandle`: lê `NoteTaker` em memória e respeita o modo privado.
pub fn matching_notes(
    app: &AppHandle,
    match_words: &[String],
    limit: usize,
) -> Vec<RelatedNoteCue> {
    if crate::avisos::silencio::modos_no_app().privado {
        return Vec::new();
    }
    let Some(taker) = get(app) else {
        return Vec::new();
    };
    let notes = taker.notes.lock_or_recover();
    matching_notes_from_slice(&notes, match_words, false, limit)
}

/// Títulos higienizados das notas prontas e não arquivadas mais recentes (apenas em memória;
/// nunca lê transcrição crua e retorna vazio em modo privado).
pub fn recent_ready_note_titles_from_slice(
    notes: &[Note],
    privado: bool,
    limit: usize,
) -> Vec<String> {
    if privado || limit == 0 {
        return Vec::new();
    }
    let mut eligible: Vec<&Note> = notes.iter().filter(|n| is_eligible(n)).collect();
    eligible.sort_by(|a, b| b.start.cmp(&a.start).then_with(|| a.id.cmp(&b.id)));
    eligible
        .into_iter()
        .filter_map(|note| {
            let title = normalize_space(&note.title);
            (!title.is_empty()).then_some(title)
        })
        .take(limit)
        .collect()
}

/// Versão ligada ao `AppHandle`: retorna títulos de notas prontas em memória, respeitando modo privado.
pub fn recent_ready_note_titles(app: &AppHandle, limit: usize) -> Vec<String> {
    if crate::avisos::silencio::modos_no_app().privado {
        return Vec::new();
    }
    let Some(taker) = get(app) else {
        return Vec::new();
    };
    let notes = taker.notes.lock_or_recover();
    recent_ready_note_titles_from_slice(&notes, false, limit)
}

/// Coleta notas com `Review::Pending` e itens abertos não convertidos de `Note.todos` para a Pauta.
/// Usa IDs opacos (`hash_id`) e nunca inclui corpo de transcrição (`Note.lines`).
pub fn pauta_cues_from_slice(notes: &[Note], privado: bool) -> Vec<PautaNoteCue> {
    if privado {
        return Vec::new();
    }
    let mut eligible: Vec<&Note> = notes.iter().filter(|n| is_eligible(n)).collect();
    eligible.sort_by(|a, b| b.start.cmp(&a.start).then_with(|| a.id.cmp(&b.id)));

    let mut out = Vec::new();
    for note in eligible {
        let note_title = normalize_space(&note.title);
        if note.review == Review::Pending {
            let titulo = if note_title.is_empty() {
                "Revisar nota".to_string()
            } else {
                format!("Revisar nota: {note_title}")
            };
            out.push(PautaNoteCue {
                id_opaco: hash_id("nt", &format!("review|{}", note.id)),
                titulo,
            });
        }
        for todo in open_unconverted_todos(note) {
            let todo_text = normalize_space(&todo.text);
            if todo_text.is_empty() {
                continue;
            }
            let titulo = if note_title.is_empty() {
                format!("Nota: {todo_text}")
            } else {
                format!("{todo_text} · {note_title}")
            };
            out.push(PautaNoteCue {
                id_opaco: hash_id("nt", &format!("todo|{}|{}", note.id, todo.id)),
                titulo,
            });
        }
    }
    out
}

/// Versão ligada ao `AppHandle` para `coletar_pauta`. Retorna `Some(vec![])` em modo privado e
/// `None` quando o `NoteTaker` não está disponível no estado do app.
pub fn pauta_cues(app: &AppHandle) -> Option<Vec<PautaNoteCue>> {
    if crate::avisos::silencio::modos_no_app().privado {
        return Some(Vec::new());
    }
    let taker = get(app)?;
    let notes = taker.notes.lock_or_recover();
    Some(pauta_cues_from_slice(&notes, false))
}

fn note_overlaps_window(note: &Note, event_start_ms: i64, event_end_ms: i64) -> bool {
    if event_start_ms <= 0 || event_end_ms <= event_start_ms {
        return false;
    }
    let note_start = note.start as i64;
    let note_end = note.end.unwrap_or(note.start).max(note.start) as i64;
    let window_start = event_start_ms.saturating_sub(POST_MEETING_OVERLAP_SLACK_MS);
    let window_end = event_end_ms.saturating_add(POST_MEETING_OVERLAP_SLACK_MS);
    note_start <= window_end && note_end >= window_start
}

/// Busca notas prontas e não arquivadas que casem com uma reunião encerrada por título, nome de
/// participante ou janela de horário sobreposta, retornando apenas pendências abertas ainda não
/// convertidas em tarefa (`Note.todos`). Nunca inclui transcrição crua (`Note.lines`) e retorna
/// vazio em modo privado.
pub fn post_meeting_notes_from_slice(
    notes: &[Note],
    match_words: &[String],
    event_start_ms: i64,
    event_end_ms: i64,
    privado: bool,
    limit: usize,
) -> Vec<PostMeetingNoteCue> {
    if privado || limit == 0 {
        return Vec::new();
    }
    let folded_words: Vec<String> = match_words
        .iter()
        .map(|w| fold_pt(w.trim()))
        .filter(|w| !w.is_empty())
        .collect();

    let mut eligible: Vec<&Note> = notes.iter().filter(|n| is_eligible(n)).collect();
    eligible.sort_by(|a, b| b.start.cmp(&a.start).then_with(|| a.id.cmp(&b.id)));

    let mut out = Vec::new();
    for note in eligible {
        if out.len() >= limit {
            break;
        }
        let folded_title = fold_pt(&note.title);
        let matches_title = !folded_words.is_empty()
            && folded_words
                .iter()
                .any(|w| folded_title.contains(w.as_str()));
        let matches_speaker = !matches_title
            && !folded_words.is_empty()
            && note.speakers.iter().any(|s| {
                let folded_name = fold_pt(&s.name);
                !folded_name.is_empty()
                    && folded_words
                        .iter()
                        .any(|w| folded_name.contains(w.as_str()))
            });
        let matches_time = !matches_title
            && !matches_speaker
            && note_overlaps_window(note, event_start_ms, event_end_ms);
        if !matches_title && !matches_speaker && !matches_time {
            continue;
        }
        let title = normalize_space(&note.title);
        let open_todos: Vec<PostMeetingNoteTodo> = open_unconverted_todos(note)
            .filter_map(|t| {
                let text = normalize_space(&t.text);
                if text.is_empty() {
                    return None;
                }
                Some(PostMeetingNoteTodo {
                    todo_id: t.id.clone(),
                    text,
                    owner: t
                        .owner
                        .as_deref()
                        .map(normalize_space)
                        .filter(|s| !s.is_empty()),
                    due: t
                        .due
                        .as_deref()
                        .map(normalize_space)
                        .filter(|s| !s.is_empty()),
                })
            })
            .collect();
        out.push(PostMeetingNoteCue {
            note_id: note.id.clone(),
            title: if title.is_empty() {
                "Nota sem título".to_string()
            } else {
                title
            },
            summary: short_summary(note),
            open_todos,
        });
    }
    out
}

fn note_overlaps_window_in_flight(note: &Note, event_start_ms: i64, event_end_ms: i64) -> bool {
    if event_start_ms <= 0 || event_end_ms <= event_start_ms {
        return false;
    }
    let note_start = note.start as i64;
    let note_end = match note.end {
        Some(end) => end.max(note.start) as i64,
        None if matches!(note.status, Status::Recording | Status::Processing) => {
            event_end_ms.max(note_start)
        }
        None => note_start,
    };
    let window_start = event_start_ms.saturating_sub(POST_MEETING_OVERLAP_SLACK_MS);
    let window_end = event_end_ms.saturating_add(POST_MEETING_OVERLAP_SLACK_MS);
    note_start <= window_end && note_end >= window_start
}

/// Verifica, apenas em memória e sem expor `Note.lines`, se há uma nota não arquivada sobreposta
/// à janela da reunião que ainda esteja gravando, transcrevendo (`Status::Processing`) ou
/// resumindo (`Status::Ready` enquanto o ID segue em `NoteTaker.working`). Retorna `false` em
/// modo privado.
pub fn has_in_flight_meeting_note_from_slice(
    notes: &[Note],
    working_ids: &std::collections::HashSet<String>,
    event_start_ms: i64,
    event_end_ms: i64,
    privado: bool,
) -> bool {
    if privado {
        return false;
    }
    notes.iter().any(|note| {
        if note.review == Review::Archived {
            return false;
        }
        let in_flight = matches!(note.status, Status::Recording | Status::Processing)
            || (note.status == Status::Ready && working_ids.contains(&note.id));
        in_flight && note_overlaps_window_in_flight(note, event_start_ms, event_end_ms)
    })
}

/// Versão ligada ao `AppHandle`: lê `NoteTaker` em memória (sem E/S nem transcrição crua) e
/// respeita o modo privado.
pub fn has_in_flight_meeting_note(app: &AppHandle, event_start_ms: i64, event_end_ms: i64) -> bool {
    if crate::avisos::silencio::modos_no_app().privado {
        return false;
    }
    let Some(taker) = get(app) else {
        return false;
    };
    let working_ids: std::collections::HashSet<String> = {
        let working = taker.working.lock_or_recover();
        working
            .iter()
            .filter(|&(_, count)| *count > 0)
            .map(|(id, _)| id.clone())
            .collect()
    };
    let notes = taker.notes.lock_or_recover();
    has_in_flight_meeting_note_from_slice(&notes, &working_ids, event_start_ms, event_end_ms, false)
}

/// Versão ligada ao `AppHandle` para pós-reunião: lê `NoteTaker` em memória e respeita o modo privado.
pub fn post_meeting_notes(
    app: &AppHandle,
    match_words: &[String],
    event_start_ms: i64,
    event_end_ms: i64,
    limit: usize,
) -> Vec<PostMeetingNoteCue> {
    if crate::avisos::silencio::modos_no_app().privado {
        return Vec::new();
    }
    let Some(taker) = get(app) else {
        return Vec::new();
    };
    let notes = taker.notes.lock_or_recover();
    post_meeting_notes_from_slice(
        &notes,
        match_words,
        event_start_ms,
        event_end_ms,
        false,
        limit,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::notes::builder::{Line, Speaker, Todo};

    fn sample_note(id: &str, title: &str, status: Status, review: Review, start: u64) -> Note {
        Note {
            id: id.to_string(),
            title: title.to_string(),
            title_edited: false,
            start,
            end: Some(start + 60_000),
            app: None,
            status,
            speakers: Vec::new(),
            lines: vec![Line {
                id: "l1".into(),
                speaker: "me".into(),
                start: 0.0,
                end: 1.0,
                text: "TRANSCRICAO_CRUA_SECRETA".into(),
            }],
            summary: Some("Resumo curto da reunião".into()),
            key_points: vec!["Ponto principal 1".into()],
            todos: Vec::new(),
            error: None,
            start_local: "2026-12-15 09:00".into(),
            comments: Vec::new(),
            comment_hash: None,
            review,
            origin: Some("meeting".into()),
            tags: Vec::new(),
            task_id: None,
            summary_edited: false,
            template_id: None,
            audio_notice: None,
            linked_note_ids: Vec::new(),
            deleted_at: None,
        }
    }

    fn todo(id: &str, text: &str, done: bool, task_id: Option<&str>) -> Todo {
        Todo {
            id: id.to_string(),
            text: text.to_string(),
            owner: None,
            due: None,
            done,
            task_id: task_id.map(str::to_string),
        }
    }

    #[test]
    fn excludes_non_ready_and_archived_notes() {
        let notes = vec![
            sample_note(
                "n1",
                "Reunião Orçamento",
                Status::Recording,
                Review::Pending,
                100,
            ),
            sample_note(
                "n2",
                "Reunião Orçamento",
                Status::Processing,
                Review::Pending,
                200,
            ),
            sample_note(
                "n3",
                "Reunião Orçamento",
                Status::Failed,
                Review::Pending,
                300,
            ),
            sample_note(
                "n4",
                "Reunião Orçamento",
                Status::Ready,
                Review::Archived,
                400,
            ),
            sample_note("n5", "Reunião Orçamento", Status::Ready, Review::Kept, 500),
        ];
        let matched = matching_notes_from_slice(&notes, &["orcamento".into()], false, 5);
        assert_eq!(matched.len(), 1);
        assert_eq!(matched[0].title, "Reunião Orçamento");

        let pauta = pauta_cues_from_slice(&notes, false);
        assert!(
            pauta.is_empty(),
            "apenas notas prontas e não arquivadas entram na pauta"
        );
    }

    #[test]
    fn private_mode_returns_no_cues() {
        let mut n = sample_note("n1", "Alinhamento Ana", Status::Ready, Review::Pending, 100);
        n.todos.push(todo("t1", "Enviar proposta", false, None));
        let notes = vec![n];

        assert!(matching_notes_from_slice(&notes, &["ana".into()], true, 3).is_empty());
        assert!(pauta_cues_from_slice(&notes, true).is_empty());
    }

    #[test]
    fn matches_by_title_or_speaker_with_portuguese_folding_and_counts_open_unconverted_todos() {
        let mut by_speaker = sample_note(
            "n1",
            "Alinhamento trimestral",
            Status::Ready,
            Review::Kept,
            100,
        );
        by_speaker.summary = None;
        by_speaker.key_points = vec!["Fechar escopo da fase 2".into()];
        by_speaker.speakers = vec![Speaker {
            id: "s1".into(),
            name: "João Conceição".into(),
            color: 1,
            is_me: false,
        }];
        by_speaker.todos = vec![
            todo("t1", "Aberto sem tarefa", false, None),
            todo("t2", "Já concluído", true, None),
            todo("t3", "Já virou tarefa", false, Some("task-1")),
            todo("t4", "Outro aberto", false, None),
        ];

        let mut by_title = sample_note(
            "n2",
            "Revisão Orçamentária",
            Status::Ready,
            Review::None,
            200,
        );
        by_title.summary = Some("  Cortar custos de nuvem  ".into());

        let notes = vec![by_speaker, by_title];

        let speaker_hits = matching_notes_from_slice(&notes, &["conceicao".into()], false, 3);
        assert_eq!(speaker_hits.len(), 1);
        assert_eq!(speaker_hits[0].title, "Alinhamento trimestral");
        assert_eq!(
            speaker_hits[0].summary.as_deref(),
            Some("Fechar escopo da fase 2")
        );
        assert_eq!(speaker_hits[0].open_todos, 2);

        let title_hits = matching_notes_from_slice(&notes, &["orcamentaria".into()], false, 3);
        assert_eq!(title_hits.len(), 1);
        assert_eq!(title_hits[0].title, "Revisão Orçamentária");
        assert_eq!(
            title_hits[0].summary.as_deref(),
            Some("Cortar custos de nuvem")
        );
        assert_eq!(title_hits[0].open_todos, 0);
    }

    #[test]
    fn pauta_cues_include_pending_notes_and_open_unconverted_todos_with_opaque_ids_and_no_transcript(
    ) {
        let mut n = sample_note(
            "note-secret-id-42",
            "Kickoff Produto",
            Status::Ready,
            Review::Pending,
            500,
        );
        n.todos = vec![
            todo("td-1", "Validar cronograma", false, None),
            todo("td-2", "Concluído", true, None),
            todo("td-3", "Convertido", false, Some("task-9")),
        ];

        let cues = pauta_cues_from_slice(&[n], false);
        assert_eq!(cues.len(), 2);
        assert!(cues[0].id_opaco.starts_with("nt-"));
        assert!(!cues[0].id_opaco.contains("note-secret-id-42"));
        assert_eq!(cues[0].titulo, "Revisar nota: Kickoff Produto");

        assert!(cues[1].id_opaco.starts_with("nt-"));
        assert!(!cues[1].id_opaco.contains("td-1"));
        assert_eq!(cues[1].titulo, "Validar cronograma · Kickoff Produto");

        for cue in &cues {
            assert!(!cue.titulo.contains("TRANSCRICAO_CRUA_SECRETA"));
        }
    }

    #[test]
    fn post_meeting_notes_match_by_title_speaker_and_overlap_and_respect_privado() {
        let event_start: i64 = 1_765_000_000_000;
        let event_end: i64 = event_start + 30 * 60_000;

        let mut by_title = sample_note(
            "n-title",
            "Revisão Orçamento Q4",
            Status::Ready,
            Review::Pending,
            (event_start - 5 * 3_600_000) as u64,
        );
        by_title.todos = vec![
            todo("t1", "Enviar planilha revisada", false, None),
            todo("t2", "Já concluída", true, None),
            todo("t3", "Já convertida", false, Some("task-1")),
        ];

        let mut by_speaker = sample_note(
            "n-speaker",
            "Anotação rápida",
            Status::Ready,
            Review::Kept,
            (event_start - 4 * 3_600_000) as u64,
        );
        by_speaker.speakers = vec![Speaker {
            id: "sp1".into(),
            name: "Carla Mendes".into(),
            color: 1,
            is_me: false,
        }];
        by_speaker.todos = vec![todo("t4", "Confirmar agenda com Carla", false, None)];

        let mut by_time = sample_note(
            "n-time",
            "Gravação sem título específico",
            Status::Ready,
            Review::Pending,
            (event_start + 5 * 60_000) as u64,
        );
        by_time.end = Some((event_end + 2 * 60_000) as u64);
        by_time.todos = vec![todo("t5", "Publicar ata", false, None)];

        let archived = sample_note(
            "n-arch",
            "Revisão Orçamento Q4",
            Status::Ready,
            Review::Archived,
            (event_start + 1_000) as u64,
        );

        let notes = vec![by_title, by_speaker, by_time, archived];
        let words = vec!["orcamento".to_string(), "carla".to_string()];

        // Modo privado nunca devolve pistas nem pendências.
        assert!(
            post_meeting_notes_from_slice(&notes, &words, event_start, event_end, true, 5)
                .is_empty()
        );

        let cues = post_meeting_notes_from_slice(&notes, &words, event_start, event_end, false, 5);
        assert_eq!(cues.len(), 3);
        let ids: Vec<&str> = cues.iter().map(|c| c.note_id.as_str()).collect();
        assert!(ids.contains(&"n-title"));
        assert!(ids.contains(&"n-speaker"));
        assert!(ids.contains(&"n-time"));
        assert!(!ids.contains(&"n-arch"));

        let title_cue = cues.iter().find(|c| c.note_id == "n-title").unwrap();
        assert_eq!(title_cue.open_todos.len(), 1);
        assert_eq!(title_cue.open_todos[0].todo_id, "t1");
        assert_eq!(title_cue.open_todos[0].text, "Enviar planilha revisada");
    }

    #[test]
    fn in_flight_meeting_note_detects_recording_processing_and_summarizing_respecting_privacy() {
        use std::collections::HashSet;

        let event_start = 1_765_000_000_000_i64;
        let event_end = event_start + 30 * 60_000;
        let empty_working: HashSet<String> = HashSet::new();

        // 1. Nota gravando (sem `end` ainda) sobreposta à reunião conta como em andamento.
        let mut recording = sample_note(
            "n-rec",
            "Reunião Projeto",
            Status::Recording,
            Review::None,
            (event_start - 5 * 60_000) as u64,
        );
        recording.end = None;
        assert!(has_in_flight_meeting_note_from_slice(
            std::slice::from_ref(&recording),
            &empty_working,
            event_start,
            event_end,
            false
        ));
        // Em modo privado nunca sinaliza nota em andamento.
        assert!(!has_in_flight_meeting_note_from_slice(
            &[recording],
            &empty_working,
            event_start,
            event_end,
            true
        ));

        // 2. Nota transcrevendo (`Status::Processing`) sobreposta conta como em andamento.
        let processing = sample_note(
            "n-proc",
            "Reunião Projeto",
            Status::Processing,
            Review::Pending,
            (event_start + 2 * 60_000) as u64,
        );
        assert!(has_in_flight_meeting_note_from_slice(
            &[processing],
            &empty_working,
            event_start,
            event_end,
            false
        ));

        // 3. Nota `Status::Ready` ainda resumindo (ID em `working_ids`) conta como em andamento;
        // quando sai de `working_ids`, fica pronta.
        let ready = sample_note(
            "n-sum",
            "Reunião Projeto",
            Status::Ready,
            Review::Pending,
            (event_start + 2 * 60_000) as u64,
        );
        let mut working = HashSet::new();
        working.insert("n-sum".to_string());
        assert!(has_in_flight_meeting_note_from_slice(
            std::slice::from_ref(&ready),
            &working,
            event_start,
            event_end,
            false
        ));
        assert!(!has_in_flight_meeting_note_from_slice(
            &[ready],
            &empty_working,
            event_start,
            event_end,
            false
        ));

        // 4. Arquivada, com falha ou fora da janela não bloqueia pós-reunião.
        let archived = sample_note(
            "n-arch",
            "Reunião Projeto",
            Status::Processing,
            Review::Archived,
            (event_start + 2 * 60_000) as u64,
        );
        let failed = sample_note(
            "n-fail",
            "Reunião Projeto",
            Status::Failed,
            Review::Pending,
            (event_start + 2 * 60_000) as u64,
        );
        let far = sample_note(
            "n-far",
            "Outra Reunião",
            Status::Processing,
            Review::Pending,
            (event_end + 45 * 60_000) as u64,
        );
        assert!(!has_in_flight_meeting_note_from_slice(
            &[archived, failed, far],
            &empty_working,
            event_start,
            event_end,
            false
        ));
    }

    #[test]
    fn proactive_cues_never_calls_llm_or_timers() {
        let code = include_str!("proactive_cues.rs")
            .split("#[cfg(test)]")
            .next()
            .unwrap();
        for forbidden in [
            "SystemBrain",
            "falas::",
            "claude::",
            "chatgpt::",
            "openai_compat::",
            "sleep(",
            "thread::spawn",
            "log::line",
        ] {
            assert!(
                !code.contains(forbidden),
                "proactive_cues.rs must not use {forbidden}"
            );
        }
    }
}
