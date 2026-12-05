// O e-mail no painel grande: o corpo do e-mail escolhido, o estado ("por que não há e-mails") e as
// duas ações que a pílula de e-mail já tem (Responder abre o rascunho do MailCraft, Abrir mostra a
// mensagem). Nada aqui envia e-mail. O texto do e-mail só vai para a janela do painel; nenhum log
// nem arquivo o recebe. Todo comando só atende a janela do painel (`painel::only_painel`).

use serde::Serialize;
use tauri::WebviewWindow;

use super::{active_backend, cartoes, detail, mailcraft, rt, Message};
use crate::painel::only_painel;

/// O corpo que a tela mostra, em caracteres (a pílula de e-mail mostra 1.200).
const BODY_CHARS: usize = 6000;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MailBody {
    pub text: String,
    pub attachments: Vec<String>,
}

/// Por que pode não haver e-mails: "ok", "semMailCraft", "semConta" ou "semTriagem". A mesma regra
/// da limpeza em grupos (`kanban_mail_cleanup`).
pub fn state_of(mailcraft_active: bool, personal_chosen: bool, triaged: bool) -> &'static str {
    if !mailcraft_active {
        "semMailCraft"
    } else if !personal_chosen {
        "semConta"
    } else if !triaged {
        "semTriagem"
    } else {
        "ok"
    }
}

#[tauri::command]
pub fn painel_mail_state(window: WebviewWindow) -> Result<&'static str, String> {
    only_painel(&window)?;
    let backend_ok = active_backend().is_mailcraft();
    let r = rt();
    Ok(state_of(backend_ok, r.store.kanban.personal.is_some(), !r.classified.is_empty()))
}

/// A mensagem de um cartão, quando ele ainda está no quadro. Solta a trava do estado antes de qualquer espera.
fn message_of(id: &str) -> Result<Message, String> {
    if id.len() > 64 {
        return Err("pedido inválido".into());
    }
    let r = rt();
    cartoes::find(&r.classified, &r.store.kanban, id).cloned().ok_or_else(|| "E-mail não encontrado. Ele pode ter saído do quadro.".to_string())
}

/// O corpo do e-mail do cartão `id`: o que o MailCraft (ou o Outlook clássico) já lê para a pílula.
#[tauri::command]
pub async fn painel_mail_detail(window: WebviewWindow, id: String) -> Result<MailBody, String> {
    only_painel(&window)?;
    let message = message_of(&id)?;
    if message.store_id == "mailcraft" {
        let backend = active_backend();
        let d = mailcraft::message_detail(&backend, &message.entry_id, BODY_CHARS).await?;
        return Ok(MailBody { text: d.text, attachments: d.attachments });
    }
    let d = detail(&message, BODY_CHARS).await.ok_or_else(|| "Outlook did not answer".to_string())?;
    Ok(MailBody { text: d.text, attachments: d.attachments })
}

/// "Responder": abre o rascunho de resposta (o dono envia, se quiser, pelo próprio cliente).
#[tauri::command]
pub async fn painel_mail_reply(window: WebviewWindow, id: String) -> Result<(), String> {
    only_painel(&window)?;
    let message = message_of(&id)?;
    super::mail_open(message, true).await
}

/// "Abrir": mostra a mensagem no MailCraft ou no Outlook.
#[tauri::command]
pub async fn painel_mail_open(window: WebviewWindow, id: String) -> Result<(), String> {
    only_painel(&window)?;
    let message = message_of(&id)?;
    super::mail_open(message, false).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_reason_for_an_empty_mail_area_follows_the_cleanup_rule() {
        assert_eq!(state_of(false, true, true), "semMailCraft");
        assert_eq!(state_of(true, false, true), "semConta");
        assert_eq!(state_of(true, true, false), "semTriagem");
        assert_eq!(state_of(true, true, true), "ok");
        // O primeiro que falta é o que se diz.
        assert_eq!(state_of(false, false, false), "semMailCraft");
        assert_eq!(state_of(true, false, false), "semConta");
    }

    #[test]
    fn the_body_has_the_shape_the_page_reads() {
        let json = serde_json::to_value(MailBody { text: "corpo sintetico".into(), attachments: vec!["a.pdf".into()] }).unwrap();
        assert_eq!(json["text"], "corpo sintetico");
        assert_eq!(json["attachments"][0], "a.pdf");
    }

    #[test]
    fn a_long_id_is_refused_before_the_mail_state_is_even_read() {
        assert!(message_of(&"x".repeat(65)).is_err());
    }

    #[test]
    fn this_file_never_sends_never_logs_and_never_writes() {
        let code = include_str!("painel.rs").split("#[cfg(test)]").next().unwrap();
        for forbidden in ["send_script", "compose.send", ".Send(", "log::line", "fs::write", "File::create", "println!", "eprintln!"] {
            assert!(!code.contains(forbidden), "{forbidden}");
        }
    }
}
