// Gmail pela Gmail API v1, com o token do login Google que o Lumen já tem (`google.rs`), somado do
// escopo `gmail.modify`.
//
// `gmail.modify` também permitiria enviar, então a trava é aqui: `chamada_permitida` só deixa sair
// listar, ler, mudar os rótulos UNREAD/STARRED/INBOX/SPAM, Lixeira (e tirar da Lixeira) e criar
// rascunho. `messages/send`, `drafts/send`, DELETE (apagar de vez), `batchDelete`, `import`,
// `insert` e `settings` nunca são montados nem passam.

use std::time::Duration;

use base64::engine::general_purpose::{STANDARD, URL_SAFE, URL_SAFE_NO_PAD};
use base64::Engine;
use reqwest::{Method, Url};
use serde_json::{json, Value};

use super::graph::Chamada;
use crate::mail::mailcraft::DetailData;
use crate::mail::outlook::Message;
use crate::mail::triage::Filter;
use crate::net;

pub const GMAIL: &str = "https://gmail.googleapis.com/gmail/v1";
const TIMEOUT: Duration = Duration::from_secs(20);
const MAX_RESPOSTA: usize = 16 * 1024 * 1024;
const ROTULOS_PERMITIDOS: &[&str] = &["UNREAD", "STARRED", "INBOX", "SPAM"];

fn seg(id: &str) -> String {
    // Ids do Gmail são hexadecimais; qualquer outra coisa é escapada.
    id.bytes()
        .map(|b| if b.is_ascii_alphanumeric() { (b as char).to_string() } else { format!("%{b:02X}") })
        .collect()
}

fn esc(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

fn get(caminho: String) -> Chamada {
    Chamada { metodo: Method::GET, caminho, corpo: None, texto_puro: false }
}

fn post(caminho: String, corpo: Value) -> Chamada {
    Chamada { metodo: Method::POST, caminho, corpo: Some(corpo), texto_puro: false }
}

/// Os ids da Entrada (a lista do Gmail não traz cabeçalhos).
pub fn listar_ids(limite: usize, busca: &str) -> Chamada {
    let mut c = format!("/users/me/messages?labelIds=INBOX&maxResults={}", limite.clamp(1, 100));
    let busca = busca.trim();
    if !busca.is_empty() {
        c.push_str(&format!("&q={}", esc(busca)));
    }
    get(c)
}

/// A busca do dono com o recorte da lista: Não lidas, Sinalizadas (estrela) ou Hoje (desde
/// `corte_ms`, a meia-noite UTC que a lista do Outlook também usa).
pub fn busca_com_recorte(busca: &str, filtro: Filter, corte_ms: i64) -> String {
    let extra = match filtro {
        Filter::All => String::new(),
        Filter::Unread => "is:unread".into(),
        Filter::Flagged => "is:starred".into(),
        Filter::Today => format!("after:{}", corte_ms / 1000),
    };
    [busca.trim(), extra.as_str()].iter().filter(|s| !s.is_empty()).copied().collect::<Vec<_>>().join(" ")
}

pub fn cabecalhos(id: &str) -> Chamada {
    get(format!(
        "/users/me/messages/{}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Message-ID",
        seg(id)
    ))
}

pub fn ler(id: &str) -> Chamada {
    get(format!("/users/me/messages/{}?format=full", seg(id)))
}

pub fn contagem_entrada() -> Chamada {
    get("/users/me/labels/INBOX".into())
}

pub fn rotulos(id: &str, por: &[&str], tirar: &[&str]) -> Chamada {
    post(format!("/users/me/messages/{}/modify", seg(id)), json!({ "addLabelIds": por, "removeLabelIds": tirar }))
}

pub fn lixeira(id: &str) -> Chamada {
    post(format!("/users/me/messages/{}/trash", seg(id)), json!({}))
}

pub fn tirar_da_lixeira(id: &str) -> Chamada {
    post(format!("/users/me/messages/{}/untrash", seg(id)), json!({}))
}

/// Rascunho (novo ou resposta na mesma conversa). Só `drafts.create`: quem envia é o dono.
pub fn rascunho(raw_rfc822: &str, thread_id: Option<&str>) -> Chamada {
    let mut msg = json!({ "raw": URL_SAFE_NO_PAD.encode(raw_rfc822.as_bytes()) });
    if let Some(t) = thread_id.filter(|t| !t.is_empty()) {
        msg["threadId"] = json!(t);
    }
    post("/users/me/drafts".into(), json!({ "message": msg }))
}

pub fn chamada_permitida(c: &Chamada) -> Result<(), String> {
    let caminho = c.caminho.split('?').next().unwrap_or("");
    let partes: Vec<&str> = caminho.trim_start_matches('/').split('/').collect();
    let ok = match (c.metodo.as_str(), partes.as_slice()) {
        ("GET", ["users", "me", "messages"]) => true,
        ("GET", ["users", "me", "messages", id]) => !id.is_empty(),
        ("GET", ["users", "me", "labels", "INBOX"]) => true,
        ("POST", ["users", "me", "messages", _, "modify"]) => c.corpo.as_ref().is_some_and(rotulos_seguros),
        ("POST", ["users", "me", "messages", _, "trash"]) => true,
        ("POST", ["users", "me", "messages", _, "untrash"]) => true,
        ("POST", ["users", "me", "drafts"]) => true,
        _ => false,
    };
    if ok {
        Ok(())
    } else {
        Err(format!("Chamada bloqueada pelo Lumen: {} {caminho}", c.metodo))
    }
}

fn rotulos_seguros(corpo: &Value) -> bool {
    let Some(o) = corpo.as_object() else { return false };
    if o.keys().any(|k| k != "addLabelIds" && k != "removeLabelIds") {
        return false;
    }
    o.values().all(|v| {
        v.as_array().is_some_and(|a| a.iter().all(|x| x.as_str().is_some_and(|s| ROTULOS_PERMITIDOS.contains(&s))))
    })
}

// ── Leitura das respostas ─────────────────────────────────────────────────────

pub fn ids(v: &Value) -> Vec<String> {
    v.get("messages")
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(|m| m.get("id").and_then(Value::as_str)).map(str::to_string).collect())
        .unwrap_or_default()
}

pub fn cabecalho<'a>(m: &'a Value, nome: &str) -> Option<&'a str> {
    m.pointer("/payload/headers")?
        .as_array()?
        .iter()
        .find(|h| h.get("name").and_then(Value::as_str).is_some_and(|n| n.eq_ignore_ascii_case(nome)))?
        .get("value")?
        .as_str()
}

/// "Ana <ana@x>" → ("Ana", "ana@x").
pub fn remetente(raw: &str) -> (String, String) {
    let raw = raw.trim();
    if let (Some(a), Some(b)) = (raw.rfind('<'), raw.rfind('>')) {
        if a < b {
            let nome = raw[..a].trim().trim_matches('"').trim().to_string();
            return (nome, raw[a + 1..b].trim().to_string());
        }
    }
    (String::new(), raw.to_string())
}

pub fn mensagem(m: &Value, conta_id: &str, email: &str, offset_min: i64) -> Option<Message> {
    let id = m.get("id").and_then(Value::as_str).filter(|s| !s.is_empty())?;
    let rotulos: Vec<&str> = m.get("labelIds").and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).collect()).unwrap_or_default();
    let date = m.get("internalDate").and_then(Value::as_str).and_then(|s| s.parse::<i64>().ok()).unwrap_or(0);
    let (sender_name, address) = remetente(cabecalho(m, "From").unwrap_or(""));
    Some(Message {
        entry_id: super::id_composto(super::Provedor::Gmail, conta_id, id),
        store_id: super::STORE.to_string(),
        account: email.to_string(),
        sender_name,
        address,
        subject: cabecalho(m, "Subject").unwrap_or("").to_string(),
        date,
        unread: rotulos.contains(&"UNREAD"),
        flagged: rotulos.contains(&"STARRED"),
        local: super::hora_local(date, offset_min),
    })
}

pub fn nao_lidas(v: &Value) -> i64 {
    v.get("messagesUnread").and_then(Value::as_i64).unwrap_or(-1)
}

fn decodificar(data: &str) -> String {
    let limpo: String = data.chars().filter(|c| !c.is_whitespace()).collect();
    URL_SAFE
        .decode(limpo.as_bytes())
        .or_else(|_| URL_SAFE_NO_PAD.decode(limpo.trim_end_matches('=').as_bytes()))
        .map(|b| String::from_utf8_lossy(&b).into_owned())
        .unwrap_or_default()
}

/// Texto puro do e-mail (ou o HTML sem as tags) e os nomes dos anexos.
pub fn detalhe(m: &Value, max_chars: usize) -> DetailData {
    let mut texto = None;
    let mut html = None;
    let mut anexos = Vec::new();
    if let Some(p) = m.get("payload") {
        percorrer(p, &mut texto, &mut html, &mut anexos, 0);
    }
    let corpo = texto.or_else(|| html.map(|h| sem_tags(&h))).unwrap_or_default();
    DetailData { text: corpo.chars().take(max_chars.max(1)).collect(), attachments: anexos, warnings: Vec::new() }
}

fn percorrer(p: &Value, texto: &mut Option<String>, html: &mut Option<String>, anexos: &mut Vec<String>, nivel: usize) {
    if nivel > 12 {
        return;
    }
    let mime = p.get("mimeType").and_then(Value::as_str).unwrap_or("");
    let arquivo = p.get("filename").and_then(Value::as_str).unwrap_or("");
    if !arquivo.is_empty() {
        anexos.push(arquivo.to_string());
    } else if let Some(data) = p.pointer("/body/data").and_then(Value::as_str) {
        if mime.eq_ignore_ascii_case("text/plain") && texto.is_none() {
            *texto = Some(decodificar(data));
        } else if mime.eq_ignore_ascii_case("text/html") && html.is_none() {
            *html = Some(decodificar(data));
        }
    }
    if let Some(partes) = p.get("parts").and_then(Value::as_array) {
        for parte in partes {
            percorrer(parte, texto, html, anexos, nivel + 1);
        }
    }
}

fn sem_tags(html: &str) -> String {
    let mut out = String::with_capacity(html.len());
    let mut dentro = false;
    let lower = html.to_ascii_lowercase();
    let mut i = 0;
    let bytes = html.as_bytes();
    while i < bytes.len() {
        // Pula <style> e <script> inteiros.
        for tag in ["<style", "<script"] {
            if lower[i..].starts_with(tag) {
                let fim = format!("</{}>", &tag[1..]);
                i = lower[i..].find(&fim).map(|j| i + j + fim.len()).unwrap_or(bytes.len());
            }
        }
        if i >= bytes.len() {
            break;
        }
        let c = html[i..].chars().next().unwrap_or(' ');
        match c {
            '<' => {
                dentro = true;
                out.push(' ');
            }
            '>' => dentro = false,
            _ if !dentro => out.push(c),
            _ => {}
        }
        i += c.len_utf8();
    }
    let out = out.replace("&nbsp;", " ").replace("&amp;", "&").replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&#39;", "'");
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Cabeçalho com acento vai em RFC 2047 (`=?UTF-8?B?…?=`).
fn cabecalho_mime(v: &str) -> String {
    let limpo: String = v.chars().filter(|c| *c != '\r' && *c != '\n').collect();
    if limpo.is_ascii() {
        limpo
    } else {
        format!("=?UTF-8?B?{}?=", STANDARD.encode(limpo.as_bytes()))
    }
}

/// A mensagem do rascunho em RFC 822, com corpo em base64 (UTF-8 seguro).
pub fn montar_rfc822(para: &str, assunto: &str, corpo: &str, em_resposta_a: Option<&str>) -> String {
    let mut s = String::new();
    if !para.trim().is_empty() {
        s.push_str(&format!("To: {}\r\n", cabecalho_mime(para.trim())));
    }
    s.push_str(&format!("Subject: {}\r\n", cabecalho_mime(assunto.trim())));
    if let Some(id) = em_resposta_a.map(str::trim).filter(|i| !i.is_empty() && !i.contains(['\r', '\n'])) {
        s.push_str(&format!("In-Reply-To: {id}\r\nReferences: {id}\r\n"));
    }
    s.push_str("MIME-Version: 1.0\r\nContent-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n");
    let b64 = STANDARD.encode(corpo.as_bytes());
    for linha in b64.as_bytes().chunks(76) {
        s.push_str(std::str::from_utf8(linha).unwrap_or(""));
        s.push_str("\r\n");
    }
    s
}

pub fn link(email: &str, id: &str) -> String {
    format!("https://mail.google.com/mail/u/{}/#all/{}", esc(email), seg(id))
}

// ── HTTP ──────────────────────────────────────────────────────────────────────

pub async fn executar(token: &str, c: &Chamada) -> Result<Value, String> {
    chamada_permitida(c)?;
    let url = Url::parse(&format!("{GMAIL}{}", c.caminho)).map_err(|_| "Endereço da Gmail API inválido.".to_string())?;
    let http = net::client(&url, TIMEOUT)?;
    let mut req = http.request(c.metodo.clone(), url).bearer_auth(token);
    if let Some(corpo) = &c.corpo {
        req = req.json(corpo);
    }
    let resp = req.send().await.map_err(|e| format!("Sem resposta do Google: {e}"))?;
    let status = resp.status();
    let body = net::read_capped(resp, MAX_RESPOSTA).await?;
    if status.as_u16() == 401 {
        return Err("O Google recusou o acesso ao Gmail. Ligue o Gmail de novo em E-mail → Contas conectadas.".into());
    }
    if status.as_u16() == 403 {
        return Err(format!("O Google negou o Gmail ({}). Confira se a Gmail API está ativada no seu projeto do Google Cloud.", net::error_detail(&body)));
    }
    if !status.is_success() {
        return Err(format!("Gmail API ({status}): {}", net::error_detail(&body)));
    }
    if body.is_empty() {
        return Ok(Value::Null);
    }
    serde_json::from_slice(&body).map_err(|_| "Resposta da Gmail API ilegível.".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lista_e_busca() {
        let c = listar_ids(500, "from:ana boleto");
        assert_eq!(c.caminho, "/users/me/messages?labelIds=INBOX&maxResults=100&q=from%3Aana%20boleto");
        assert!(chamada_permitida(&c).is_ok());
        assert!(chamada_permitida(&cabecalhos("18c2a")).is_ok());
        assert!(chamada_permitida(&ler("18c2a")).is_ok());
        assert!(chamada_permitida(&contagem_entrada()).is_ok());
    }

    #[test]
    fn trava_recusa_envio_apagar_e_ajustes() {
        let casos = [
            (Method::POST, "/users/me/messages/send"),
            (Method::POST, "/users/me/drafts/send"),
            (Method::POST, "/users/me/messages/batchDelete"),
            (Method::POST, "/users/me/messages/import"),
            (Method::POST, "/users/me/messages"),
            (Method::DELETE, "/users/me/messages/18c2a"),
            (Method::GET, "/users/me/settings/forwardingAddresses"),
            (Method::PUT, "/users/me/drafts/abc"),
        ];
        for (m, caminho) in casos {
            let c = Chamada { metodo: m.clone(), caminho: caminho.into(), corpo: Some(json!({})), texto_puro: false };
            assert!(chamada_permitida(&c).is_err(), "{m} {caminho} deveria ser recusado");
        }
    }

    #[test]
    fn rotulos_so_os_quatro() {
        assert!(chamada_permitida(&rotulos("a", &[], &["UNREAD"])).is_ok());
        assert!(chamada_permitida(&rotulos("a", &["SPAM"], &["INBOX"])).is_ok());
        assert!(chamada_permitida(&rotulos("a", &["TRASH"], &[])).is_err());
        assert!(chamada_permitida(&rotulos("a", &["Label_123"], &[])).is_err());
        assert!(chamada_permitida(&lixeira("a")).is_ok());
        assert!(chamada_permitida(&tirar_da_lixeira("a")).is_ok());
    }

    #[test]
    fn rascunho_de_resposta_na_mesma_conversa() {
        let raw = montar_rfc822("ana@sintetico.test", "Re: Orçamento", "Olá, tudo bem?", Some("<abc@sintetico.test>"));
        assert!(raw.contains("Subject: =?UTF-8?B?"));
        assert!(raw.contains("In-Reply-To: <abc@sintetico.test>\r\nReferences: <abc@sintetico.test>\r\n"));
        assert!(raw.contains(&STANDARD.encode("Olá, tudo bem?".as_bytes())));
        let c = rascunho(&raw, Some("t1"));
        assert_eq!(c.caminho, "/users/me/drafts");
        assert_eq!(c.corpo.as_ref().unwrap()["message"]["threadId"], "t1");
        assert!(chamada_permitida(&c).is_ok());
        // Quebra de linha num cabeçalho não injeta outro cabeçalho.
        let injetado = montar_rfc822("ana@x\r\nBcc: b@x", "a", "b", Some("<x>\r\nBcc: c@x"));
        assert!(!injetado.contains("\r\nBcc:"));
    }

    #[test]
    fn le_mensagem_do_gmail() {
        let m = json!({
            "id": "18c2a", "threadId": "t1", "labelIds": ["INBOX", "UNREAD", "STARRED"],
            "internalDate": "1765505725000",
            "payload": { "headers": [
                { "name": "From", "value": "\"Ana Sintética\" <ana@sintetico.test>" },
                { "name": "Subject", "value": "Assunto sintético" }
            ]}
        });
        let msg = mensagem(&m, "0123456789abcdef", "eu@sintetico.test", -180).unwrap();
        assert_eq!(msg.entry_id, "gm:0123456789abcdef:18c2a");
        assert_eq!(msg.sender_name, "Ana Sintética");
        assert_eq!(msg.address, "ana@sintetico.test");
        assert!(msg.unread && msg.flagged);
        assert_eq!(msg.date, 1765505725000);
        assert_eq!(ids(&json!({ "messages": [{ "id": "a" }, { "id": "b" }] })), vec!["a", "b"]);
        assert_eq!(nao_lidas(&json!({ "messagesUnread": 7 })), 7);
    }

    #[test]
    fn detalhe_prefere_texto_e_lista_anexos() {
        let texto = URL_SAFE.encode("Olá mundo".as_bytes());
        let html = URL_SAFE.encode("<style>p{}</style><p>Olá&nbsp;<b>HTML</b></p>".as_bytes());
        let m = json!({ "payload": { "mimeType": "multipart/mixed", "parts": [
            { "mimeType": "multipart/alternative", "parts": [
                { "mimeType": "text/plain", "body": { "data": texto } },
                { "mimeType": "text/html", "body": { "data": html } }
            ]},
            { "mimeType": "application/pdf", "filename": "nota.pdf", "body": { "attachmentId": "x" } }
        ]}});
        let d = detalhe(&m, 100);
        assert_eq!(d.text, "Olá mundo");
        assert_eq!(d.attachments, vec!["nota.pdf"]);
        let so_html = json!({ "payload": { "mimeType": "text/html", "body": { "data": html } } });
        assert_eq!(detalhe(&so_html, 100).text, "Olá HTML");
    }

    #[test]
    fn recorte_vira_busca_do_gmail() {
        assert_eq!(busca_com_recorte("", Filter::All, 0), "");
        assert_eq!(busca_com_recorte(" boleto ", Filter::Unread, 0), "boleto is:unread");
        assert_eq!(busca_com_recorte("", Filter::Flagged, 0), "is:starred");
        assert_eq!(busca_com_recorte("", Filter::Today, 1_765_497_600_000), "after:1765497600");
    }

    #[test]
    fn link_do_gmail() {
        assert_eq!(link("eu@gmail.test", "18c2a"), "https://mail.google.com/mail/u/eu%40gmail.test/#all/18c2a");
    }
}
