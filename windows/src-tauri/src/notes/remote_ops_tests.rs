use super::*;

fn comment(id: &str, character_id: &str) -> personas::NoteComment {
    personas::NoteComment {
        id: id.into(),
        character_id: character_id.into(),
        character_name: "Pessoa A".into(),
        author_kind: "user".into(),
        content: "texto sintético".into(),
        reply_to_id: None,
        created_at: 1,
    }
}

fn note(id: &str, comments: Vec<personas::NoteComment>) -> Note {
    let mut note: Note = serde_json::from_value(serde_json::json!({
        "id": id, "title": "Nota sintética", "start": 1, "status": "ready"
    }))
    .unwrap();
    note.comments = comments;
    note
}

#[test]
fn resposta_do_celular_e_comentario_local_simultaneo_sobrevivem() {
    // A persona comentou na memória enquanto o sync gravava a resposta no disco.
    let mut notes = vec![note("n1", vec![comment("local", "p1")]), note("n2", vec![])];
    let ops = [RemoteNoteOp::AddComment {
        note_id: "n1".into(),
        comment: comment("celular", "user"),
    }];
    assert_eq!(merge_remote_ops(&mut notes, &ops), HashSet::from([0]));
    let ids: Vec<&str> = notes[0].comments.iter().map(|c| c.id.as_str()).collect();
    assert_eq!(ids, ["local", "celular"]);

    // Repetir não duplica, mas ainda manda regravar o disco.
    assert_eq!(merge_remote_ops(&mut notes, &ops), HashSet::from([0]));
    assert_eq!(notes[0].comments.len(), 2);
}

#[test]
fn exclusao_e_troca_de_persona_valem_na_memoria() {
    let mut notes = vec![note("n1", vec![comment("a", "p1"), comment("b", "p2")])];
    let touched = merge_remote_ops(
        &mut notes,
        &[
            RemoteNoteOp::DeleteComment {
                note_id: "n1".into(),
                comment_id: "a".into(),
            },
            RemoteNoteOp::RenamePersona {
                old_id: "p2".into(),
                new_id: "pc-1".into(),
            },
            RemoteNoteOp::DeleteComment {
                note_id: "nota-que-nao-existe".into(),
                comment_id: "x".into(),
            },
        ],
    );
    assert_eq!(touched, HashSet::from([0]));
    assert_eq!(notes[0].comments.len(), 1);
    assert_eq!(notes[0].comments[0].character_id, "pc-1");
}
