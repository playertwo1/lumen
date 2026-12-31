// Ferramenta `whatsapp_preparar_rascunho`: prepara um rascunho local no quadro de conversas a
// partir de uma mensagem de referência (chat_id + msg_id opacos) já guardada na cópia cifrada.
//
// Invariantes de privacidade e segurança (D2, D3, D23, D24):
// - Nunca envia mensagem e nunca chama a ponte pessoal: só escreve o rascunho local no quadro em
//   `Column::NeedsYou` para revisão e clique explícito do dono.
// - Recebe apenas identificadores opacos (`chat_id` e `msg_id`), nunca texto pessoal de conversa,
//   para que `rotinas.json`, propostas e logs permaneçam 100 % livres de texto privado.
// - `dry_run`, saída JSON, `audit_summary` e `pessoal::audit` usam apenas frases fixas e ids/contagens.
// - Risco baixo fixo no registro; indisponível quando a cópia cifrada não está aberta.

use std::time::Duration;

use serde_json::{json, Value};

use super::citacao::{self, Piece};
use super::kanban::{self, Column};
use super::pessoal;
use super::resposta::{
    self, StoreAccess, KIND_CITES, KIND_COLUMN, KIND_DRAFT, KIND_RECEIPT, KIND_SEEN, KIND_SUMMARY,
};
use super::store::Store;
use crate::mochi::registry::{
    Availability, RiskLevel, ToolContext, ToolDefinition, ToolError, ToolFuture,
};

/// O id da ferramenta no registro da M1.
pub const TOOL_ID: &str = "whatsapp_preparar_rascunho";
/// Capacidade presente no `ToolContext` quando a cópia cifrada das conversas está aberta.
pub const STORE_CAPABILITY: &str = "whatsapp_store";

#[allow(dead_code)]
const PREVIEW_EXCERPT_CHARS: usize = 120;

fn schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "chat_id": { "type": "string", "minLength": 1, "maxLength": 64 },
            "msg_id": { "type": "string", "minLength": 1, "maxLength": 128 }
        },
        "required": ["chat_id", "msg_id"],
        "additionalProperties": false
    })
}

fn check_availability(ctx: &ToolContext) -> Availability {
    if ctx.has_capability(STORE_CAPABILITY) {
        Availability::Available
    } else {
        Availability::Unavailable {
            reason: "a cópia cifrada das conversas não está aberta".to_string(),
        }
    }
}

pub(crate) fn clean_single_line(raw: &str, max_chars: usize) -> String {
    let cleaned: String = raw
        .chars()
        .filter(|c| !c.is_control() && *c != citacao::MARK_OPEN && *c != citacao::MARK_CLOSE)
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let count = cleaned.chars().count();
    if count <= max_chars {
        cleaned
    } else {
        let mut out: String = cleaned.chars().take(max_chars.saturating_sub(1)).collect();
        while out.ends_with(' ') {
            out.pop();
        }
        out.push('…');
        out
    }
}

/// Resolve uma prévia somente leitura para exibição no Hub (nunca gravada em `rotinas.json`).
#[allow(dead_code)]
pub fn preview_for_reference(store: Option<&Store>, chat_id: &str, msg_id: &str) -> String {
    let Some(store) = store else {
        return "Cópia cifrada fechada: a prévia aparece quando o WhatsApp pessoal estiver aberto."
            .to_string();
    };
    let Some(chat) = store
        .chat_ids()
        .into_iter()
        .find(|c| kanban::card_id(c) == chat_id)
    else {
        return "Conversa não encontrada na cópia local.".to_string();
    };
    let Some(copy) = store.chat(&chat) else {
        return "Conversa não encontrada na cópia local.".to_string();
    };
    let Some(msg) = copy.messages.iter().find(|m| m.id == msg_id) else {
        return "A mensagem de referência não está mais na cópia local.".to_string();
    };
    let excerpt = clean_single_line(&msg.text, PREVIEW_EXCERPT_CHARS);
    if excerpt.is_empty() {
        return "A mensagem de referência está vazia.".to_string();
    }
    let name = if copy.name.trim().is_empty() {
        super::model::display_number(&chat)
    } else {
        clean_single_line(&copy.name, 40)
    };
    if name.is_empty() {
        format!("Rascunho: “{excerpt}”")
    } else {
        format!("Para {name}: “{excerpt}”")
    }
}

/// Grava um rascunho local citado na cópia cifrada, move o cartão para `NeedsYou`
/// e limpa qualquer recibo anterior de aprovação.
pub(crate) fn stage_cited_draft(
    store: &mut Store,
    chat: &str,
    last_id: String,
    cited_message_id: String,
    summary_prefix: String,
    draft_text: String,
    now: i64,
) {
    let pieces = vec![
        Piece::Text(summary_prefix),
        Piece::Cite {
            number: 1,
            message_id: cited_message_id,
        },
        Piece::Text(".".to_string()),
    ];
    let summary = citacao::to_stored(&pieces);
    let cites = citacao::to_record(&pieces);

    resposta::put(store, KIND_SEEN, chat, last_id, now);
    resposta::put(store, KIND_SUMMARY, chat, summary, now);
    resposta::put(store, KIND_CITES, chat, cites, now);
    resposta::put(store, KIND_DRAFT, chat, draft_text, now);
    resposta::put(
        store,
        KIND_COLUMN,
        chat,
        Column::NeedsYou.slug().to_string(),
        now,
    );
    store.remove_item(&format!("{KIND_RECEIPT}:{chat}"));
}

/// Prepara o rascunho local dentro da cópia cifrada e verifica logo após gravar.
/// Devolve o JID da conversa em caso de sucesso (usado só para o código opaco de auditoria).
pub fn stage_draft_in_store(
    store: &mut Store,
    chat_id: &str,
    msg_id: &str,
    now: i64,
) -> Result<String, ToolError> {
    let chat = store
        .chat_ids()
        .into_iter()
        .find(|c| kanban::card_id(c) == chat_id)
        .ok_or_else(|| {
            ToolError::ExecutionFailed(
                "A conversa de referência não está disponível na cópia local. Nenhum rascunho foi preparado."
                    .to_string(),
            )
        })?;
    let (draft_text, last_id, found_msg_id) = {
        let copy = store.chat(&chat).ok_or_else(|| {
            ToolError::ExecutionFailed(
                "A conversa de referência não está disponível na cópia local. Nenhum rascunho foi preparado."
                    .to_string(),
            )
        })?;
        let msg = copy
            .messages
            .iter()
            .find(|m| m.id == msg_id)
            .ok_or_else(|| {
                ToolError::ExecutionFailed(
                    "A mensagem de referência não está mais disponível na cópia local. Nenhum rascunho foi preparado."
                        .to_string(),
                )
            })?;
        let text = msg.text.trim().to_string();
        if text.is_empty() {
            return Err(ToolError::ExecutionFailed(
                "A mensagem de referência está vazia. Nenhum rascunho foi preparado.".to_string(),
            ));
        }
        let last_id = copy
            .messages
            .last()
            .map(|m| m.id.clone())
            .unwrap_or_else(|| msg.id.clone());
        (text, last_id, msg.id.clone())
    };

    stage_cited_draft(
        store,
        &chat,
        last_id,
        found_msg_id,
        "Rascunho semanal preparado a partir da resposta anterior ".to_string(),
        draft_text.clone(),
        now,
    );

    // Verificação imediata pós-gravação na própria cópia cifrada.
    let stored = resposta::live_draft(store, &chat, now);
    if stored.map(|i| i.text.as_str()) != Some(draft_text.as_str())
        || kanban::column_of(store, &chat) != Some(Column::NeedsYou)
    {
        return Err(ToolError::VerificationFailed(
            "o rascunho não pôde ser confirmado na cópia local".to_string(),
        ));
    }

    Ok(chat)
}

/// Executa a preparação usando um `StoreAccess` injetável (produção ou teste).
pub fn execute_with_access<A: StoreAccess>(
    access: &A,
    input: &Value,
    now: i64,
) -> Result<(String, Value), ToolError> {
    let chat_id = input
        .get("chat_id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| ToolError::InvalidInput("chat_id ausente".to_string()))?;
    let msg_id = input
        .get("msg_id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| ToolError::InvalidInput("msg_id ausente".to_string()))?;

    let result = access
        .with(|store| stage_draft_in_store(store, chat_id, msg_id, now))
        .ok_or_else(|| {
            ToolError::ExecutionFailed(
                "A cópia cifrada das conversas não está aberta. Nenhum rascunho foi preparado."
                    .to_string(),
            )
        })?;

    let chat = result?;
    Ok((chat, json!({ "ok": true, "staged": true })))
}

struct SavedStore;

impl StoreAccess for SavedStore {
    fn with<R>(&self, f: impl FnOnce(&mut Store) -> R) -> Option<R> {
        pessoal::with_store_saved(f)
    }
}

async fn run_from_input(input: Value) -> Result<Value, ToolError> {
    match execute_with_access(&SavedStore, &input, super::gateway::now_ms()) {
        Ok((chat, out)) => {
            pessoal::audit("rascunho-rotina-preparado", Some(&chat), 1);
            Ok(out)
        }
        Err(e) => {
            pessoal::audit("rascunho-rotina-falhou", None, 0);
            Err(e)
        }
    }
}

pub fn verify_with_access<A: StoreAccess>(
    access: &A,
    input: &Value,
    output: &Value,
    now: i64,
) -> Result<(), ToolError> {
    if output.get("ok") != Some(&json!(true)) || output.get("staged") != Some(&json!(true)) {
        return Err(ToolError::VerificationFailed(
            "a preparação do rascunho não confirmou gravação".to_string(),
        ));
    }
    let chat_id = input
        .get("chat_id")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            ToolError::VerificationFailed("chat_id ausente na verificação".to_string())
        })?;
    let confirmed = access
        .with(|store| {
            let Some(chat) = store
                .chat_ids()
                .into_iter()
                .find(|c| kanban::card_id(c) == chat_id)
            else {
                return false;
            };
            resposta::live_draft(store, &chat, now).is_some()
                && kanban::column_of(store, &chat) == Some(Column::NeedsYou)
        })
        .ok_or_else(|| {
            ToolError::VerificationFailed(
                "a cópia cifrada das conversas não está aberta para verificação".to_string(),
            )
        })?;
    if !confirmed {
        return Err(ToolError::VerificationFailed(
            "o rascunho não foi encontrado no quadro após a execução".to_string(),
        ));
    }
    Ok(())
}

fn verify_result(input: &Value, output: &Value) -> Result<(), ToolError> {
    verify_with_access(&SavedStore, input, output, super::gateway::now_ms())
}

/// Definição da ferramenta `whatsapp_preparar_rascunho` para o registro padrão da M1.
pub fn tool() -> ToolDefinition {
    ToolDefinition {
        id: TOOL_ID,
        description: "Prepara um rascunho local no quadro de conversas a partir de uma mensagem de referência na cópia cifrada. Nunca envia nenhuma mensagem.",
        input_schema: schema(),
        risk: RiskLevel::Low,
        timeout: Duration::from_secs(10),
        check_availability,
        dry_run: |_| {
            Ok(
                "Preparar um rascunho local no quadro de conversas a partir da mensagem de referência. Nada será enviado."
                    .to_string(),
            )
        },
        execute: |input, _ctx| -> ToolFuture { Box::pin(run_from_input(input)) },
        verify: verify_result,
        audit_summary: |_, result| match result {
            Ok(_) => "Rascunho local preparado no quadro de conversas (nada enviado).".to_string(),
            Err(_) => "Não foi possível preparar o rascunho local no quadro de conversas.".to_string(),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mochi::registry::{validate_schema, ToolRegistry};
    use crate::whatsapp::store::StoredMessage;
    use std::collections::HashMap;
    use std::sync::Mutex;

    const CHAT_A: &str = "5500000000001@s.whatsapp.net";
    const NOW: i64 = 1_800_000_000_000;

    fn test_store() -> Store {
        Store::open(
            &std::env::temp_dir().join("lumen-rascunho-tool-never-written.enc"),
            [7u8; 32],
        )
        .unwrap()
    }

    fn msg(id: &str, from_me: bool, text: &str, ts: i64) -> StoredMessage {
        StoredMessage {
            id: id.into(),
            sender: CHAT_A.into(),
            sender_name: "Ana Sintetica".into(),
            text: text.into(),
            ts,
            from_me,
            media: String::new(),
        }
    }

    struct MemAccess(Mutex<Option<Store>>);

    impl StoreAccess for MemAccess {
        fn with<R>(&self, f: impl FnOnce(&mut Store) -> R) -> Option<R> {
            let mut guard = self.0.lock().unwrap();
            guard.as_mut().map(f)
        }
    }

    #[test]
    fn tool_is_registered_low_risk_and_strict_schema() {
        let reg = ToolRegistry::with_default_tools();
        let def = reg
            .definition(TOOL_ID)
            .expect("whatsapp_preparar_rascunho deve estar habilitada no registro padrão");
        assert_eq!(def.risk, RiskLevel::Low);

        // Sem capacidade de cópia cifrada, fica indisponível (regra Understudy).
        assert!(matches!(
            (def.check_availability)(&ToolContext::new()),
            Availability::Unavailable { .. }
        ));
        let ready = ToolContext::new().with_capability(STORE_CAPABILITY);
        assert_eq!((def.check_availability)(&ready), Availability::Available);

        // Schema estrito: só chat_id e msg_id opacos, sem campos extras.
        assert!(validate_schema(
            &def.input_schema,
            &json!({ "chat_id": "abc123", "msg_id": "m1" })
        )
        .is_ok());
        assert!(validate_schema(&def.input_schema, &json!({ "chat_id": "abc123" })).is_err());
        assert!(validate_schema(&def.input_schema, &json!({ "msg_id": "m1" })).is_err());
        assert!(
            validate_schema(&def.input_schema, &json!({ "chat_id": "", "msg_id": "m1" })).is_err()
        );
        assert!(validate_schema(
            &def.input_schema,
            &json!({ "chat_id": "abc123", "msg_id": "m1", "text": "nao pode" })
        )
        .is_err());
    }

    #[test]
    fn stages_referenced_reply_in_needs_you_with_citation_and_redacts_privacy() {
        let mut store = test_store();
        let reply_text = "Bom dia! Segue o link da reunião semanal.";
        store.upsert(
            CHAT_A,
            "Ana Sintetica",
            vec![msg("r3", true, reply_text, NOW - 7 * 86_400_000)],
        );
        let chat_id = kanban::card_id(CHAT_A);
        let access = MemAccess(Mutex::new(Some(store)));
        let input = json!({ "chat_id": chat_id, "msg_id": "r3" });

        let (resolved_chat, out) = execute_with_access(&access, &input, NOW).unwrap();
        assert_eq!(resolved_chat, CHAT_A);
        assert_eq!(out, json!({ "ok": true, "staged": true }));

        // Saída, dry-run e audit_summary nunca contêm texto privado nem nome do contato.
        let def = tool();
        let dry = (def.dry_run)(&input).unwrap();
        let audit_ok = (def.audit_summary)(&input, &Ok(out.clone()));
        let audit_err =
            (def.audit_summary)(&input, &Err(ToolError::ExecutionFailed("erro".into())));
        for surface in [dry, audit_ok, audit_err, out.to_string()] {
            assert!(!surface.contains(reply_text));
            assert!(!surface.contains("Ana Sintetica"));
        }
        assert!(verify_with_access(&access, &input, &out, NOW).is_ok());
        assert!(verify_with_access(&access, &input, &json!({ "ok": false }), NOW).is_err());

        // Verifica que o cartão foi preparado no quadro em NeedsYou com citação verificada.
        let guard = access.0.lock().unwrap();
        let store = guard.as_ref().unwrap();
        assert_eq!(kanban::column_of(store, CHAT_A), Some(Column::NeedsYou));
        assert_eq!(
            resposta::live_draft(store, CHAT_A, NOW).map(|i| i.text.as_str()),
            Some(reply_text)
        );
        assert_eq!(
            resposta::get(store, KIND_CITES, CHAT_A).map(|i| i.text.as_str()),
            Some("1\tr3")
        );
        let mut tokens = HashMap::new();
        let cards = kanban::build(store, resposta::Status::Ok, &mut tokens, NOW);
        assert_eq!(cards.len(), 1);
        assert_eq!(cards[0].column, Column::NeedsYou);
        assert_eq!(cards[0].draft.as_deref(), Some(reply_text));
        assert_eq!(cards[0].sources.len(), 1);
        assert_eq!(cards[0].sources[0].message_id, "r3");
    }

    #[test]
    fn fails_cleanly_when_store_is_locked_or_message_was_pruned() {
        // Cópia fechada / trancada.
        let locked = MemAccess(Mutex::new(None));
        let input = json!({ "chat_id": "abc", "msg_id": "m1" });
        let err_locked = execute_with_access(&locked, &input, NOW).unwrap_err();
        assert!(
            matches!(err_locked, ToolError::ExecutionFailed(ref msg) if msg.contains("cópia cifrada")),
            "erro esperado de cópia fechada, veio: {err_locked:?}"
        );

        // Mensagem removida da janela MAX_PER_CHAT.
        let mut store = test_store();
        store.upsert(
            CHAT_A,
            "Ana Sintetica",
            vec![msg("m2", true, "Outra mensagem mais recente", NOW)],
        );
        let chat_id = kanban::card_id(CHAT_A);
        let pruned_access = MemAccess(Mutex::new(Some(store)));
        let err_pruned = execute_with_access(
            &pruned_access,
            &json!({ "chat_id": chat_id, "msg_id": "m1-antiga" }),
            NOW,
        )
        .unwrap_err();
        assert!(
            matches!(err_pruned, ToolError::ExecutionFailed(ref msg) if msg.contains("não está mais disponível")),
            "erro esperado de mensagem ausente, veio: {err_pruned:?}"
        );
    }

    #[test]
    fn preview_resolves_read_only_from_store_and_handles_missing() {
        let mut store = test_store();
        store.upsert(
            CHAT_A,
            "Ana Sintetica",
            vec![msg(
                "r3",
                true,
                "Bom dia! Segue o link da reunião semanal.",
                NOW,
            )],
        );
        let chat_id = kanban::card_id(CHAT_A);
        let ok = preview_for_reference(Some(&store), &chat_id, "r3");
        assert!(ok.contains("Ana Sintetica"));
        assert!(ok.contains("Bom dia! Segue o link da reunião semanal."));

        let locked = preview_for_reference(None, &chat_id, "r3");
        assert!(locked.contains("Cópia cifrada fechada"));

        let missing = preview_for_reference(Some(&store), &chat_id, "sumiu");
        assert!(missing.contains("não está mais na cópia local"));
    }

    #[test]
    fn clean_single_line_strips_controls_and_markers_collapses_spaces_and_truncates() {
        // Remove caracteres de controle e marcadores internos de citação, e colapsa espaços.
        let raw = format!(
            "  Olá\x00   {}1{}mundo\x07\n   bonito  ",
            citacao::MARK_OPEN,
            citacao::MARK_CLOSE
        );
        assert_eq!(clean_single_line(&raw, 64), "Olá 1mundo bonito");

        // Limite exato não trunca nem acrescenta reticências.
        assert_eq!(clean_single_line("abcde", 5), "abcde");

        // Ao truncar, remove espaços finais antes da reticência.
        assert_eq!(clean_single_line("abc   def", 5), "abc…");
        assert_eq!(clean_single_line("abcdef", 5), "abcd…");

        // max_chars == 0 usa saturating_sub(1): vazio continua vazio, não-vazio vira "…".
        assert_eq!(clean_single_line("", 0), "");
        assert_eq!(clean_single_line("abc", 0), "…");
    }

    #[test]
    fn stage_cited_draft_writes_all_five_items_and_clears_stale_receipt() {
        let mut store = test_store();
        store.upsert(
            CHAT_A,
            "Ana Sintetica",
            vec![
                msg("m-cited", false, "Oi, tudo bem?", NOW - 3 * 86_400_000),
                msg("m-last", true, "Tudo ótimo!", NOW - 2 * 86_400_000),
            ],
        );
        resposta::put(
            &mut store,
            KIND_RECEIPT,
            CHAT_A,
            "recibo-antigo".to_string(),
            NOW - 1000,
        );
        assert!(resposta::get(&store, KIND_RECEIPT, CHAT_A).is_some());

        let prefix = "Sem resposta há 3 dias ".to_string();
        let draft = "Olá! Passando para retomar nossa conversa.".to_string();
        stage_cited_draft(
            &mut store,
            CHAT_A,
            "m-last".to_string(),
            "m-cited".to_string(),
            prefix.clone(),
            draft.clone(),
            NOW,
        );

        let seen = resposta::get(&store, KIND_SEEN, CHAT_A).expect("KIND_SEEN gravado");
        assert_eq!(seen.text, "m-last");
        assert_eq!(seen.ts, NOW);

        let summary = resposta::get(&store, KIND_SUMMARY, CHAT_A).expect("KIND_SUMMARY gravado");
        assert_eq!(
            summary.text,
            format!("{prefix}{}1{}.", citacao::MARK_OPEN, citacao::MARK_CLOSE)
        );
        assert_eq!(summary.ts, NOW);

        let cites = resposta::get(&store, KIND_CITES, CHAT_A).expect("KIND_CITES gravado");
        assert_eq!(cites.text, "1\tm-cited");
        assert_eq!(cites.ts, NOW);

        let stored_draft = resposta::get(&store, KIND_DRAFT, CHAT_A).expect("KIND_DRAFT gravado");
        assert_eq!(stored_draft.text, draft);
        assert_eq!(stored_draft.ts, NOW);

        let column = resposta::get(&store, KIND_COLUMN, CHAT_A).expect("KIND_COLUMN gravado");
        assert_eq!(column.text, Column::NeedsYou.slug());
        assert_eq!(column.ts, NOW);
        assert_eq!(kanban::column_of(&store, CHAT_A), Some(Column::NeedsYou));

        assert!(
            resposta::get(&store, KIND_RECEIPT, CHAT_A).is_none(),
            "recibo anterior deve ser removido ao preparar novo rascunho"
        );
    }
}
