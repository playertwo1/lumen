// Ferramenta `email_preparar_rascunho`: prepara um rascunho de e-mail na pasta Rascunhos da conta
// conectada a partir de uma referência opaca (`thread_id` + `msg_id`) presente no snapshot em
// memória de e-mails pessoais.
//
// Invariantes de privacidade e segurança (D2, D3, D23, D28):
// - Nunca envia e-mail: chama apenas `mail::nativo::rascunho`, que salva em Rascunhos para revisão.
// - Recebe apenas identificadores opacos (`thread_id` e `msg_id`), nunca endereço de e-mail nem
//   corpo de mensagem, para que `rotinas.json`, propostas e logs não guardem dados pessoais.
// - `dry_run`, saída JSON e `audit_summary` usam apenas frases fixas e flags booleanas.
// - Risco baixo fixo no registro; indisponível quando nenhuma conta pessoal está conectada.

use std::future::Future;
use std::time::Duration;

use serde_json::{json, Value};

use super::mailcraft::{DraftRequest, DraftResult};
use super::nativo;
use super::nativo::followup::{PersonalMailSnapshot, SentEmailPreview};
use crate::mochi::registry::{
    Availability, ExecutionContext, RiskLevel, ToolContext, ToolDefinition, ToolError, ToolFuture,
};

/// O id da ferramenta no registro de ferramentas.
pub const TOOL_ID: &str = "email_preparar_rascunho";
/// Capacidade presente no `ToolContext` quando há pelo menos uma conta pessoal de e-mail conectada.
pub const MAIL_CAPABILITY: &str = "mail_nativo";

#[allow(dead_code)]
const PREVIEW_EXCERPT_CHARS: usize = 100;

fn schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "thread_id": { "type": "string", "minLength": 1, "maxLength": 64 },
            "msg_id": { "type": "string", "minLength": 1, "maxLength": 128 },
            "assunto": { "type": "string", "minLength": 1, "maxLength": 120 }
        },
        "required": ["thread_id", "msg_id"],
        "additionalProperties": false
    })
}

fn check_availability(ctx: &ToolContext) -> Availability {
    if ctx.has_capability(MAIL_CAPABILITY) {
        Availability::Available
    } else {
        Availability::Unavailable {
            reason: "nenhuma conta pessoal de e-mail está conectada".to_string(),
        }
    }
}

pub(crate) fn clean_single_line(raw: &str, max_chars: usize) -> String {
    let cleaned: String = raw
        .chars()
        .filter(|c| !c.is_control())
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

fn find_reference<'a>(
    snapshot: &'a PersonalMailSnapshot,
    thread_id: &str,
    msg_id: &str,
) -> Option<&'a SentEmailPreview> {
    snapshot
        .sent
        .iter()
        .find(|m| m.thread_opaque_id == thread_id && m.msg_opaque_id == msg_id)
        .or_else(|| {
            snapshot
                .sent
                .iter()
                .rev()
                .find(|m| m.thread_opaque_id == thread_id)
        })
}

/// Resolve uma prévia somente leitura em pt-BR para exibição no Hub (nunca expõe endereço de e-mail).
#[allow(dead_code)]
pub fn preview_for_reference(
    snapshot: Option<&PersonalMailSnapshot>,
    thread_id: &str,
    msg_id: &str,
    subject_override: Option<&str>,
) -> String {
    let custom_subject = subject_override
        .map(|s| clean_single_line(s, PREVIEW_EXCERPT_CHARS))
        .filter(|s| !s.is_empty());
    let Some(snapshot) = snapshot else {
        return match custom_subject {
            Some(subj) => format!("Rascunho de e-mail: “{subj}”"),
            None => "Rascunho de e-mail (a prévia aparece após a leitura da caixa).".to_string(),
        };
    };
    let Some(sent) = find_reference(snapshot, thread_id, msg_id) else {
        return match custom_subject {
            Some(subj) => format!("Rascunho de e-mail: “{subj}”"),
            None => "E-mail de referência não está mais na leitura recente.".to_string(),
        };
    };
    let subject = custom_subject.unwrap_or_else(|| {
        let s = clean_single_line(&sent.subject, PREVIEW_EXCERPT_CHARS);
        if s.is_empty() {
            "Assunto recorrente".to_string()
        } else {
            s
        }
    });
    let recipient = clean_single_line(&sent.recipient_name, 40);
    if recipient.is_empty() || recipient.contains('@') {
        format!("Rascunho de e-mail: “{subject}”")
    } else {
        format!("Rascunho para {recipient}: “{subject}”")
    }
}

/// Monta um `DraftRequest` exclusivamente de rascunho (nunca envia) a partir do snapshot em memória.
pub fn build_draft_request_from_snapshot(
    snapshot: &PersonalMailSnapshot,
    thread_id: &str,
    msg_id: &str,
    subject_override: Option<&str>,
) -> Result<DraftRequest, ToolError> {
    let sent = find_reference(snapshot, thread_id, msg_id).ok_or_else(|| {
        ToolError::ExecutionFailed(
            "O e-mail de referência não está disponível na leitura recente. Nenhum rascunho foi preparado."
                .to_string(),
        )
    })?;
    let to = sent.recipient_address.trim().to_string();
    if to.is_empty() {
        return Err(ToolError::ExecutionFailed(
            "Destinatário indisponível na leitura recente. Nenhum rascunho foi preparado."
                .to_string(),
        ));
    }
    let subject = subject_override
        .map(|s| clean_single_line(s, 120))
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| {
            let s = clean_single_line(&sent.subject, 120);
            if s.is_empty() {
                "Atualização semanal".to_string()
            } else {
                s
            }
        });
    let body = "Olá!\n\nSegue a atualização desta semana para revisão antes do envio.".to_string();
    Ok(DraftRequest {
        reply_to_id: None,
        to,
        subject,
        body,
    })
}

/// Executa a preparação de rascunho usando um criador injetável (produção ou teste).
pub async fn execute_with_drafter<F, Fut>(
    snapshot: Option<&PersonalMailSnapshot>,
    input: &Value,
    drafter: F,
) -> Result<Value, ToolError>
where
    F: FnOnce(DraftRequest) -> Fut,
    Fut: Future<Output = Result<DraftResult, String>>,
{
    let thread_id = input
        .get("thread_id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| ToolError::InvalidInput("thread_id ausente".to_string()))?;
    let msg_id = input
        .get("msg_id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| ToolError::InvalidInput("msg_id ausente".to_string()))?;
    let subject_override = input.get("assunto").and_then(Value::as_str);

    let snapshot = snapshot.ok_or_else(|| {
        ToolError::ExecutionFailed(
            "A leitura recente do e-mail pessoal não está disponível. Nenhum rascunho foi preparado."
                .to_string(),
        )
    })?;
    let req = build_draft_request_from_snapshot(snapshot, thread_id, msg_id, subject_override)?;
    let res = drafter(req).await.map_err(ToolError::ExecutionFailed)?;
    if !res.saved {
        return Err(ToolError::VerificationFailed(
            "o rascunho de e-mail não foi confirmado em Rascunhos".to_string(),
        ));
    }
    Ok(json!({
        "ok": true,
        "saved": true,
        "provider": res.provider,
    }))
}

fn execute_tool(input: Value, _ctx: ExecutionContext) -> ToolFuture {
    Box::pin(async move {
        let snapshot = nativo::followup::cached_snapshot();
        execute_with_drafter(snapshot.as_ref(), &input, |req| async move {
            nativo::rascunho(&req).await
        })
        .await
    })
}

fn verify(_input: &Value, output: &Value) -> Result<(), ToolError> {
    if output.get("ok").and_then(Value::as_bool) == Some(true)
        && output.get("saved").and_then(Value::as_bool) == Some(true)
    {
        Ok(())
    } else {
        Err(ToolError::VerificationFailed(
            "o rascunho de e-mail não foi confirmado".to_string(),
        ))
    }
}

fn audit_summary(_input: &Value, result: &Result<Value, ToolError>) -> String {
    match result {
        Ok(_) => "rascunho de e-mail preparado para revisão".to_string(),
        Err(_) => "rascunho de e-mail: falhou".to_string(),
    }
}

/// Definição da ferramenta `email_preparar_rascunho` para o registro.
pub fn tool() -> ToolDefinition {
    ToolDefinition {
        id: TOOL_ID,
        description: "Prepara um rascunho de e-mail na pasta Rascunhos da conta pessoal a partir de uma referência opaca (thread_id e msg_id). Nunca envia e-mail sozinho.",
        input_schema: schema(),
        risk: RiskLevel::Low,
        timeout: Duration::from_secs(15),
        check_availability,
        dry_run: |_| {
            Ok(
                "Preparar um rascunho de e-mail em Rascunhos para sua revisão (nada é enviado sem seu clique)."
                    .to_string(),
            )
        },
        execute: execute_tool,
        verify,
        audit_summary,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mail::nativo::Provedor;
    use crate::mochi::registry::{validate_schema, ToolRegistry};

    fn sample_snapshot() -> PersonalMailSnapshot {
        PersonalMailSnapshot {
            followups: Vec::new(),
            sent: vec![SentEmailPreview {
                thread_opaque_id: "em-1111222233334444".to_string(),
                msg_opaque_id: "em-aaaabbbbccccdddd".to_string(),
                entry_id: "gm:0123456789abcdef:m1".to_string(),
                conta_id: "0123456789abcdef".to_string(),
                provedor: Provedor::Gmail,
                recipient_name: "Ana Sintética".to_string(),
                recipient_address: "ana@sintetico.test".to_string(),
                subject: "Relatório semanal de métricas".to_string(),
                preview: "Segue o resumo desta semana.".to_string(),
                sent_ms: 1_800_000_000_000,
                has_attachment: false,
            }],
        }
    }

    #[test]
    fn tool_is_registered_low_risk_and_validates_schema() {
        let reg = ToolRegistry::with_default_tools();
        let def = reg
            .definition(TOOL_ID)
            .expect("email_preparar_rascunho deve estar registrada no registro padrão");
        assert_eq!(def.risk, RiskLevel::Low);

        let valid = json!({
            "thread_id": "em-1111222233334444",
            "msg_id": "em-aaaabbbbccccdddd"
        });
        assert!(validate_schema(&def.input_schema, &valid).is_ok());

        let missing = json!({ "thread_id": "em-1111222233334444" });
        assert!(validate_schema(&def.input_schema, &missing).is_err());

        let extra = json!({
            "thread_id": "em-1111222233334444",
            "msg_id": "em-aaaabbbbccccdddd",
            "to": "proibido@sintetico.test"
        });
        assert!(
            validate_schema(&def.input_schema, &extra).is_err(),
            "esquema não deve aceitar endereço cru"
        );
    }

    #[test]
    fn preview_never_exposes_raw_email_address() {
        let mut snap = sample_snapshot();
        let p = preview_for_reference(
            Some(&snap),
            "em-1111222233334444",
            "em-aaaabbbbccccdddd",
            None,
        );
        assert!(p.contains("Ana Sintética"));
        assert!(p.contains("Relatório semanal"));
        assert!(!p.contains("ana@sintetico.test"));

        snap.sent[0].recipient_name = "ana@sintetico.test".to_string();
        let redacted = preview_for_reference(
            Some(&snap),
            "em-1111222233334444",
            "em-aaaabbbbccccdddd",
            None,
        );
        assert!(!redacted.contains('@'));
    }

    #[tokio::test]
    async fn execute_with_drafter_stages_draft_only_and_redacts_output() {
        let snap = sample_snapshot();
        let input = json!({
            "thread_id": "em-1111222233334444",
            "msg_id": "em-aaaabbbbccccdddd"
        });
        let captured = std::sync::Arc::new(std::sync::Mutex::new(None));
        let captured_clone = std::sync::Arc::clone(&captured);
        let out = execute_with_drafter(Some(&snap), &input, move |req| async move {
            *captured_clone.lock().unwrap() = Some(req);
            Ok(DraftResult {
                saved: true,
                provider: "nativo".to_string(),
                compose_id: None,
                opened_window: false,
                note: "Rascunho salvo em Rascunhos.".to_string(),
                web_url: None,
            })
        })
        .await
        .expect("deve preparar rascunho");

        assert!(verify(&input, &out).is_ok());
        let serialized = serde_json::to_string(&out).unwrap();
        assert!(!serialized.contains("ana@sintetico.test"));
        assert!(!serialized.contains("Relatório semanal"));

        let req = captured.lock().unwrap().clone().expect("drafter chamado");
        assert_eq!(req.to, "ana@sintetico.test");
        assert_eq!(req.subject, "Relatório semanal de métricas");
        assert!(req.reply_to_id.is_none());

        let summary = audit_summary(&input, &Ok(out));
        assert!(!summary.contains("ana@sintetico.test"));
        assert!(!summary.contains("Relatório"));
    }
}
