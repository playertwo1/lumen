// Gmail pela Gmail API v1, com o token do login Google que o Lumen já tem (`google.rs`), somado do
// escopo `gmail.modify`.
//
// `gmail.modify` também permitiria enviar, então a trava é aqui: `chamada_permitida` só deixa sair
// listar, ler, mudar os rótulos UNREAD/STARRED/INBOX/SPAM, Lixeira (e tirar da Lixeira), criar
// rascunho e, para o aviso de e-mail novo, ler o perfil e o histórico (só GET). `messages/send`,
// `drafts/send`, DELETE (apagar de vez), `batchDelete`, `import`, `insert`, `watch` e `settings`
// nunca são montados nem passam.

use std::sync::LazyLock;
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
pub(crate) const ERRO_401: &str =
    "O Google recusou o acesso ao Gmail. Ligue o Gmail de novo em E-mail → Contas conectadas.";
const TIMEOUT: Duration = Duration::from_secs(20);
const MAX_RESPOSTA: usize = 16 * 1024 * 1024;
const ROTULOS_PERMITIDOS: &[&str] = &["UNREAD", "STARRED", "INBOX", "SPAM"];
/// Começo da mensagem de erro de um 404 (`executar_em` escreve `Gmail API (404 Not Found): …`).
const PREFIXO_404: &str = "Gmail API (404 ";

fn seg(id: &str) -> String {
    // Ids do Gmail são hexadecimais; qualquer outra coisa é escapada.
    id.bytes()
        .map(|b| {
            if b.is_ascii_alphanumeric() {
                (b as char).to_string()
            } else {
                format!("%{b:02X}")
            }
        })
        .collect()
}

fn esc(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                (b as char).to_string()
            }
            _ => format!("%{b:02X}"),
        })
        .collect()
}

fn get(caminho: String) -> Chamada {
    Chamada {
        metodo: Method::GET,
        caminho,
        corpo: None,
        texto_puro: false,
    }
}

fn post(caminho: String, corpo: Value) -> Chamada {
    Chamada {
        metodo: Method::POST,
        caminho,
        corpo: Some(corpo),
        texto_puro: false,
    }
}

/// Os ids da Entrada (a lista do Gmail não traz cabeçalhos).
pub fn listar_ids(limite: usize, busca: &str) -> Chamada {
    let mut c = format!(
        "/users/me/messages?labelIds=INBOX&maxResults={}",
        limite.clamp(1, 100)
    );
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
    [busca.trim(), extra.as_str()]
        .iter()
        .filter(|s| !s.is_empty())
        .copied()
        .collect::<Vec<_>>()
        .join(" ")
}

pub fn cabecalhos(id: &str) -> Chamada {
    get(format!(
        "/users/me/messages/{}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Message-ID&metadataHeaders=List-Unsubscribe&metadataHeaders=List-Unsubscribe-Post",
        seg(id)
    ))
}

/// Mensagens enviadas recentes (só leitura, para detectar conversas sem resposta).
pub fn listar_enviadas_ids(limite: usize, depois_seg: i64) -> Chamada {
    let mut c = format!(
        "/users/me/messages?labelIds=SENT&maxResults={}",
        limite.clamp(1, 100)
    );
    if depois_seg > 0 {
        c.push_str(&format!("&q={}", esc(&format!("after:{depois_seg}"))));
    }
    get(c)
}

/// Cabeçalhos e prévia curta (`snippet`) das mensagens de uma conversa do Gmail (nunca o corpo inteiro).
pub fn ler_conversa_cabecalhos(thread_id: &str) -> Chamada {
    get(format!(
        "/users/me/threads/{}?format=metadata&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Subject&metadataHeaders=Message-ID&metadataHeaders=List-Unsubscribe&metadataHeaders=List-Unsubscribe-Post&metadataHeaders=Auto-Submitted&metadataHeaders=Content-Type",
        seg(thread_id)
    ))
}

/// Decodifica entidades HTML comuns presentes no campo `snippet` da Gmail API.
pub fn decodificar_snippet(raw: &str) -> String {
    let mut out = raw
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
        .replace("&nbsp;", " ");
    // Entidades numéricas decimais simples (ex.: `&#8217;`).
    while let Some(start) = out.find("&#") {
        let rest = &out[start + 2..];
        let Some(end_rel) = rest.find(';') else {
            break;
        };
        let digits = &rest[..end_rel];
        let decoded = if let Some(hex) = digits
            .strip_prefix('x')
            .or_else(|| digits.strip_prefix('X'))
        {
            u32::from_str_radix(hex, 16).ok().and_then(char::from_u32)
        } else {
            digits.parse::<u32>().ok().and_then(char::from_u32)
        };
        if let Some(ch) = decoded {
            out.replace_range(start..start + 2 + end_rel + 1, &ch.to_string());
        } else {
            break;
        }
    }
    out
}

pub fn ler(id: &str) -> Chamada {
    get(format!("/users/me/messages/{}?format=full", seg(id)))
}

pub fn contagem_entrada() -> Chamada {
    get("/users/me/labels/INBOX".into())
}

/// O `historyId` atual da conta (para começar a acompanhar a caixa sem anunciar nada antigo).
pub fn perfil() -> Chamada {
    get("/users/me/profile".into())
}

/// Mudanças da caixa desde `desde` (um `historyId`): só mensagens que chegaram na Entrada.
/// Só dígitos entram na consulta. Um `historyId` velho responde 404.
pub fn historico(desde: &str) -> Chamada {
    let desde: String = desde.chars().filter(char::is_ascii_digit).collect();
    get(format!(
        "/users/me/history?startHistoryId={desde}&historyTypes=messageAdded&labelId=INBOX&maxResults=100"
    ))
}

/// `true` quando o erro de `executar_em` é um 404 (no Gmail, um `historyId` que já expirou).
pub(crate) fn e_erro_404(erro: &str) -> bool {
    erro.starts_with(PREFIXO_404)
}

pub fn rotulos(id: &str, por: &[&str], tirar: &[&str]) -> Chamada {
    post(
        format!("/users/me/messages/{}/modify", seg(id)),
        json!({ "addLabelIds": por, "removeLabelIds": tirar }),
    )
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
        ("GET", ["users", "me", "threads", id]) => !id.is_empty(),
        ("GET", ["users", "me", "labels", "INBOX"]) => true,
        ("GET", ["users", "me", "profile"]) => true,
        ("GET", ["users", "me", "history"]) => true,
        ("POST", ["users", "me", "messages", _, "modify"]) => {
            c.corpo.as_ref().is_some_and(rotulos_seguros)
        }
        ("POST", ["users", "me", "messages", _, "trash"]) => true,
        ("POST", ["users", "me", "messages", _, "untrash"]) => true,
        ("POST", ["users", "me", "drafts"]) => true,
        _ => false,
    };
    if ok {
        Ok(())
    } else {
        Err(format!(
            "Chamada bloqueada pelo Lumen: {} {caminho}",
            c.metodo
        ))
    }
}

fn rotulos_seguros(corpo: &Value) -> bool {
    let Some(o) = corpo.as_object() else {
        return false;
    };
    if o.keys()
        .any(|k| k != "addLabelIds" && k != "removeLabelIds")
    {
        return false;
    }
    o.values().all(|v| {
        v.as_array().is_some_and(|a| {
            a.iter()
                .all(|x| x.as_str().is_some_and(|s| ROTULOS_PERMITIDOS.contains(&s)))
        })
    })
}

// ── Leitura das respostas ─────────────────────────────────────────────────────

pub fn ids(v: &Value) -> Vec<String> {
    v.get("messages")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(|m| m.get("id").and_then(Value::as_str))
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

/// Ids de conversa (`threadId`) únicos vindos de `/users/me/messages`, preservando a ordem.
pub fn thread_ids(v: &Value) -> Vec<String> {
    let mut vistos = std::collections::HashSet::new();
    v.get("messages")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(|m| m.get("threadId").and_then(Value::as_str))
                .filter(|t| !t.is_empty() && vistos.insert(*t))
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

pub fn cabecalho<'a>(m: &'a Value, nome: &str) -> Option<&'a str> {
    m.pointer("/payload/headers")?
        .as_array()?
        .iter()
        .find(|h| {
            h.get("name")
                .and_then(Value::as_str)
                .is_some_and(|n| n.eq_ignore_ascii_case(nome))
        })?
        .get("value")?
        .as_str()
}

/// Extrai e analisa `List-Unsubscribe` e `List-Unsubscribe-Post` de uma mensagem do Gmail.
pub fn unsubscribe_de(m: &Value) -> crate::mail::unsubscribe::ParsedUnsubscribe {
    crate::mail::unsubscribe::parse_headers(
        cabecalho(m, "List-Unsubscribe"),
        cabecalho(m, "List-Unsubscribe-Post"),
    )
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
    let id = m
        .get("id")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())?;
    let rotulos: Vec<&str> = m
        .get("labelIds")
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(Value::as_str).collect())
        .unwrap_or_default();
    let date = m
        .get("internalDate")
        .and_then(Value::as_str)
        .and_then(|s| s.parse::<i64>().ok())
        .unwrap_or(0);
    let (sender_name, address) =
        remetente(&decodificar_cabecalho(cabecalho(m, "From").unwrap_or("")));
    Some(Message {
        entry_id: super::id_composto(super::Provedor::Gmail, conta_id, id),
        store_id: super::STORE.to_string(),
        account: email.to_string(),
        sender_name,
        address,
        subject: decodificar_cabecalho(cabecalho(m, "Subject").unwrap_or("")),
        date,
        unread: rotulos.contains(&"UNREAD"),
        flagged: rotulos.contains(&"STARRED"),
        local: super::hora_local(date, offset_min),
    })
}

pub fn nao_lidas(v: &Value) -> i64 {
    v.get("messagesUnread")
        .and_then(Value::as_i64)
        .unwrap_or(-1)
}

fn decodificar(data: &str, charset: &str) -> String {
    let limpo: String = data.chars().filter(|c| !c.is_whitespace()).collect();
    URL_SAFE
        .decode(limpo.as_bytes())
        .or_else(|_| URL_SAFE_NO_PAD.decode(limpo.trim_end_matches('=').as_bytes()))
        .map(|b| texto_do_charset(&b, charset))
        .unwrap_or_default()
}

/// Texto de bytes no charset da parte: UTF-8, ISO-8859-1 (latin1, byte a byte) e Windows-1252.
/// Charset desconhecido (ou sem charset) segue com UTF-8 e troca o que não couber.
pub fn texto_do_charset(bytes: &[u8], charset: &str) -> String {
    match charset
        .trim()
        .trim_matches('"')
        .to_ascii_lowercase()
        .as_str()
    {
        "iso-8859-1" | "iso8859-1" | "iso_8859-1" | "latin1" | "latin-1" => {
            bytes.iter().map(|&b| char::from(b)).collect()
        }
        "windows-1252" | "cp1252" | "x-cp1252" => bytes.iter().map(|&b| windows_1252(b)).collect(),
        _ => String::from_utf8_lossy(bytes).into_owned(),
    }
}

/// Windows-1252: só a faixa 0x80–0x9F difere do latin1. Os cinco códigos não usados ficam como controle.
const CP1252_80_9F: [char; 32] = [
    '\u{20AC}', '\u{81}', '\u{201A}', '\u{0192}', '\u{201E}', '\u{2026}', '\u{2020}', '\u{2021}',
    '\u{02C6}', '\u{2030}', '\u{0160}', '\u{2039}', '\u{0152}', '\u{8D}', '\u{017D}', '\u{8F}',
    '\u{90}', '\u{2018}', '\u{2019}', '\u{201C}', '\u{201D}', '\u{2022}', '\u{2013}', '\u{2014}',
    '\u{02DC}', '\u{2122}', '\u{0161}', '\u{203A}', '\u{0153}', '\u{9D}', '\u{017E}', '\u{0178}',
];

fn windows_1252(b: u8) -> char {
    if (0x80..=0x9F).contains(&b) {
        CP1252_80_9F[usize::from(b - 0x80)]
    } else {
        char::from(b)
    }
}

/// O `charset` do `Content-Type` de uma parte (vazio se não houver).
fn charset_da_parte(p: &Value) -> String {
    let ct = p
        .get("headers")
        .and_then(Value::as_array)
        .and_then(|hs| {
            hs.iter().find(|h| {
                h.get("name")
                    .and_then(Value::as_str)
                    .is_some_and(|n| n.eq_ignore_ascii_case("Content-Type"))
            })
        })
        .and_then(|h| h.get("value").and_then(Value::as_str))
        .unwrap_or("");
    for parte in ct.split(';').skip(1) {
        if let Some((chave, valor)) = parte.trim().split_once('=') {
            if chave.trim().eq_ignore_ascii_case("charset") {
                return valor.trim().trim_matches('"').to_string();
            }
        }
    }
    String::new()
}

/// RFC 2047 no cabeçalho: `=?charset?Q?…?=` e `=?charset?B?…?=` viram texto. Sem encoded-word, volta igual.
/// Espaço só entre duas encoded-words some (RFC 2047, 6.2).
pub fn decodificar_cabecalho(valor: &str) -> String {
    if !valor.contains("=?") {
        return valor.to_string();
    }
    let mut out = String::new();
    let mut resto = valor;
    let mut logo_depois_de_palavra = false;
    while let Some(i) = resto.find("=?") {
        let (antes, depois) = resto.split_at(i);
        match encoded_word(depois) {
            Some((texto, tamanho)) => {
                if !(logo_depois_de_palavra && antes.trim().is_empty()) {
                    out.push_str(antes);
                }
                out.push_str(&texto);
                resto = &depois[tamanho..];
                logo_depois_de_palavra = true;
            }
            None => {
                out.push_str(antes);
                out.push_str("=?");
                resto = &depois[2..];
                logo_depois_de_palavra = false;
            }
        }
    }
    out.push_str(resto);
    out
}

/// Uma encoded-word no começo de `s` (que começa com `=?`): o texto e quantos bytes ocupa.
fn encoded_word(s: &str) -> Option<(String, usize)> {
    let corpo = &s[2..];
    let fim = corpo.find("?=")?;
    let partes: Vec<&str> = corpo[..fim].splitn(3, '?').collect();
    if partes.len() != 3 || partes[0].is_empty() {
        return None;
    }
    let (charset, codigo, texto) = (partes[0], partes[1], partes[2]);
    let bytes = match codigo.to_ascii_uppercase().as_str() {
        "Q" => q_bytes(texto)?,
        "B" => STANDARD.decode(texto.as_bytes()).ok()?,
        _ => return None,
    };
    Some((texto_do_charset(&bytes, charset), 2 + fim + 2))
}

/// O texto Q do RFC 2047: `_` é espaço e `=XX` é um byte em hexadecimal.
fn q_bytes(texto: &str) -> Option<Vec<u8>> {
    let b = texto.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        match b[i] {
            b'_' => {
                out.push(b' ');
                i += 1;
            }
            b'=' => {
                out.push(u8::from_str_radix(texto.get(i + 1..i + 3)?, 16).ok()?);
                i += 3;
            }
            c => {
                out.push(c);
                i += 1;
            }
        }
    }
    Some(out)
}

/// Texto puro do e-mail (ou o HTML sem as tags) e os nomes dos anexos.
pub fn detalhe(m: &Value, max_chars: usize) -> DetailData {
    let mut texto = None;
    let mut html = None;
    let mut anexos = Vec::new();
    if let Some(p) = m.get("payload") {
        percorrer(p, &mut texto, &mut html, &mut anexos, 0);
    }
    let corpo = texto
        .or_else(|| html.map(|h| sem_tags(&h)))
        .unwrap_or_default();
    DetailData {
        text: corpo.chars().take(max_chars.max(1)).collect(),
        attachments: anexos,
        warnings: Vec::new(),
    }
}

fn percorrer(
    p: &Value,
    texto: &mut Option<String>,
    html: &mut Option<String>,
    anexos: &mut Vec<String>,
    nivel: usize,
) {
    if nivel > 12 {
        return;
    }
    let mime = p.get("mimeType").and_then(Value::as_str).unwrap_or("");
    let arquivo = p.get("filename").and_then(Value::as_str).unwrap_or("");
    if !arquivo.is_empty() {
        anexos.push(arquivo.to_string());
    } else if let Some(data) = p.pointer("/body/data").and_then(Value::as_str) {
        if mime.eq_ignore_ascii_case("text/plain") && texto.is_none() {
            *texto = Some(decodificar(data, &charset_da_parte(p)));
        } else if mime.eq_ignore_ascii_case("text/html") && html.is_none() {
            *html = Some(decodificar(data, &charset_da_parte(p)));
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
                i = lower[i..]
                    .find(&fim)
                    .map(|j| i + j + fim.len())
                    .unwrap_or(bytes.len());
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
    // `&amp;` por último: `&amp;lt;` tem de virar `&lt;` (texto), não `<`.
    let out = out
        .replace("&nbsp;", " ")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&amp;", "&");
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
pub fn montar_rfc822(
    para: &str,
    assunto: &str,
    corpo: &str,
    em_resposta_a: Option<&str>,
) -> String {
    let mut s = String::new();
    if !para.trim().is_empty() {
        s.push_str(&format!("To: {}\r\n", cabecalho_mime(para.trim())));
    }
    s.push_str(&format!("Subject: {}\r\n", cabecalho_mime(assunto.trim())));
    if let Some(id) = em_resposta_a
        .map(str::trim)
        .filter(|i| !i.is_empty() && !i.contains(['\r', '\n']))
    {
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

/// Rascunho RFC 822 `multipart/mixed` com um arquivo anexado em base64 (nunca envia).
pub fn montar_rfc822_com_anexo(
    para: &str,
    assunto: &str,
    corpo: &str,
    nome_anexo: &str,
    mime: &str,
    conteudo: &[u8],
) -> String {
    const BOUNDARY: &str = "----=_Lumen_Draft_7f3a9c2e";
    let nome_limpo: String = nome_anexo
        .chars()
        .filter(|c| !matches!(c, '\r' | '\n' | '"' | '\\'))
        .collect();
    let nome_limpo = if nome_limpo.trim().is_empty() {
        "anexo".to_string()
    } else {
        nome_limpo
    };
    let nome_header = cabecalho_mime(&nome_limpo);
    let mime_limpo: String = mime
        .chars()
        .filter(|c| !matches!(c, '\r' | '\n' | ';'))
        .collect();
    let mime_limpo = if mime_limpo.trim().is_empty() {
        "application/octet-stream".to_string()
    } else {
        mime_limpo
    };

    let mut s = String::new();
    if !para.trim().is_empty() {
        s.push_str(&format!("To: {}\r\n", cabecalho_mime(para.trim())));
    }
    s.push_str(&format!("Subject: {}\r\n", cabecalho_mime(assunto.trim())));
    s.push_str(&format!(
        "MIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=\"{BOUNDARY}\"\r\n\r\n"
    ));

    // Parte 1: texto
    s.push_str(&format!(
        "--{BOUNDARY}\r\nContent-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n"
    ));
    let corpo_b64 = STANDARD.encode(corpo.as_bytes());
    for linha in corpo_b64.as_bytes().chunks(76) {
        s.push_str(std::str::from_utf8(linha).unwrap_or(""));
        s.push_str("\r\n");
    }

    // Parte 2: anexo
    s.push_str(&format!(
        "--{BOUNDARY}\r\nContent-Type: {mime_limpo}; name=\"{nome_header}\"\r\nContent-Disposition: attachment; filename=\"{nome_header}\"\r\nContent-Transfer-Encoding: base64\r\n\r\n"
    ));
    let anexo_b64 = STANDARD.encode(conteudo);
    for linha in anexo_b64.as_bytes().chunks(76) {
        s.push_str(std::str::from_utf8(linha).unwrap_or(""));
        s.push_str("\r\n");
    }
    s.push_str(&format!("--{BOUNDARY}--\r\n"));
    s
}

pub fn link(email: &str, id: &str) -> String {
    format!(
        "https://mail.google.com/mail/u/{}/#all/{}",
        esc(email),
        seg(id)
    )
}

pub fn link_caixa(email: &str) -> String {
    if email.trim().is_empty() {
        "https://mail.google.com/mail/".to_string()
    } else {
        format!("https://mail.google.com/mail/u/{}/", esc(email.trim()))
    }
}

pub fn link_rascunho(email: &str, thread_id: Option<&str>, message_id: Option<&str>) -> String {
    if let Some(tid) = thread_id.map(str::trim).filter(|s| !s.is_empty()) {
        return format!(
            "https://mail.google.com/mail/u/{}/#all/{}",
            esc(email),
            seg(tid)
        );
    }
    if let Some(mid) = message_id.map(str::trim).filter(|s| !s.is_empty()) {
        return format!(
            "https://mail.google.com/mail/u/{}/#drafts/{}",
            esc(email),
            seg(mid)
        );
    }
    format!("https://mail.google.com/mail/u/{}/#drafts", esc(email))
}

// ── HTTP ──────────────────────────────────────────────────────────────────────

static CLIENTE: LazyLock<Result<reqwest::Client, String>> = LazyLock::new(|| {
    let url = Url::parse(GMAIL).map_err(|_| "Endereço da Gmail API inválido.".to_string())?;
    net::client(&url, TIMEOUT)
});

pub async fn executar(token: &str, c: &Chamada) -> Result<Value, String> {
    let http = CLIENTE.as_ref().map_err(Clone::clone)?;
    executar_em(http, GMAIL, token, c).await
}

pub(crate) async fn executar_em(
    http: &reqwest::Client,
    base_url: &str,
    token: &str,
    c: &Chamada,
) -> Result<Value, String> {
    chamada_permitida(c)?;
    let url = Url::parse(&format!("{}{}", base_url.trim_end_matches('/'), c.caminho))
        .map_err(|_| "Endereço da Gmail API inválido.".to_string())?;
    let mut req = http.request(c.metodo.clone(), url).bearer_auth(token);
    if let Some(corpo) = &c.corpo {
        req = req.json(corpo);
    }
    let resp = req
        .send()
        .await
        .map_err(|e| format!("Sem resposta do Google: {e}"))?;
    let status = resp.status();
    let body = net::read_capped(resp, MAX_RESPOSTA).await?;
    if status.as_u16() == 401 {
        return Err(ERRO_401.into());
    }
    if status.as_u16() == 403 {
        return Err(format!("O Google negou o Gmail ({}). Confira se a Gmail API está ativada no seu projeto do Google Cloud.", net::error_detail(&body)));
    }
    if !status.is_success() {
        return Err(format!(
            "Gmail API ({status}): {}",
            net::error_detail(&body)
        ));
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
        assert_eq!(
            c.caminho,
            "/users/me/messages?labelIds=INBOX&maxResults=100&q=from%3Aana%20boleto"
        );
        assert!(chamada_permitida(&c).is_ok());
        let cab = cabecalhos("18c2a");
        assert!(cab.caminho.contains("metadataHeaders=List-Unsubscribe"));
        assert!(cab
            .caminho
            .contains("metadataHeaders=List-Unsubscribe-Post"));
        assert!(chamada_permitida(&cab).is_ok());
        assert!(chamada_permitida(&ler("18c2a")).is_ok());
        assert!(chamada_permitida(&contagem_entrada()).is_ok());
        let env = listar_enviadas_ids(50, 1_765_000_000);
        assert!(env.caminho.contains("labelIds=SENT"));
        assert!(env.caminho.contains("after%3A1765000000"));
        assert!(chamada_permitida(&env).is_ok());
        let conv = ler_conversa_cabecalhos("t18c2a");
        assert!(conv.caminho.starts_with("/users/me/threads/t18c2a?"));
        assert!(conv
            .caminho
            .contains("metadataHeaders=List-Unsubscribe-Post"));
        assert!(chamada_permitida(&conv).is_ok());
        assert_eq!(
            thread_ids(&json!({
                "messages": [
                    { "id": "m1", "threadId": "t1" },
                    { "id": "m2", "threadId": "t1" },
                    { "id": "m3", "threadId": "t2" }
                ]
            })),
            vec!["t1", "t2"]
        );
    }

    #[test]
    fn perfil_e_historico_so_leitura() {
        let p = perfil();
        assert_eq!(p.caminho, "/users/me/profile");
        assert!(chamada_permitida(&p).is_ok());
        let h = historico("12345");
        assert_eq!(
            h.caminho,
            "/users/me/history?startHistoryId=12345&historyTypes=messageAdded&labelId=INBOX&maxResults=100"
        );
        assert!(chamada_permitida(&h).is_ok());
        // Só dígitos no historyId: nada de caractere estranho na consulta.
        assert!(historico("1&x=2")
            .caminho
            .contains("startHistoryId=12&historyTypes"));
        for m in [Method::POST, Method::DELETE, Method::PUT] {
            for caminho in ["/users/me/profile", "/users/me/history", "/users/me/watch"] {
                let c = Chamada {
                    metodo: m.clone(),
                    caminho: caminho.into(),
                    corpo: None,
                    texto_puro: false,
                };
                assert!(
                    chamada_permitida(&c).is_err(),
                    "{m} {caminho} deveria ser recusado"
                );
            }
        }
        let watch = get("/users/me/watch".into());
        assert!(chamada_permitida(&watch).is_err());
    }

    #[test]
    fn erro_404_reconhecido_sem_mudar_a_mensagem() {
        assert!(e_erro_404("Gmail API (404 Not Found): {}"));
        assert!(!e_erro_404("Gmail API (500 Internal Server Error): x"));
        assert!(!e_erro_404("O Google negou o Gmail (403 Forbidden)."));
        assert!(!e_erro_404(ERRO_401));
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
            let c = Chamada {
                metodo: m.clone(),
                caminho: caminho.into(),
                corpo: Some(json!({})),
                texto_puro: false,
            };
            assert!(
                chamada_permitida(&c).is_err(),
                "{m} {caminho} deveria ser recusado"
            );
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
        let raw = montar_rfc822(
            "ana@sintetico.test",
            "Re: Orçamento",
            "Olá, tudo bem?",
            Some("<abc@sintetico.test>"),
        );
        assert!(raw.contains("Subject: =?UTF-8?B?"));
        assert!(raw
            .contains("In-Reply-To: <abc@sintetico.test>\r\nReferences: <abc@sintetico.test>\r\n"));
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
    fn rascunho_com_anexo_multipart_mixed() {
        let raw = montar_rfc822_com_anexo(
            "",
            "relatorio.pdf",
            "",
            "relatorio.pdf",
            "application/pdf",
            b"conteudo-pdf",
        );
        assert!(raw.contains("Subject: relatorio.pdf\r\n"));
        assert!(raw.contains("Content-Type: multipart/mixed; boundary="));
        assert!(raw.contains("Content-Type: application/pdf; name=\"relatorio.pdf\""));
        assert!(raw.contains("Content-Disposition: attachment; filename=\"relatorio.pdf\""));
        assert!(raw.contains(&STANDARD.encode(b"conteudo-pdf")));
        let c = rascunho(&raw, None);
        assert_eq!(c.caminho, "/users/me/drafts");
        assert!(chamada_permitida(&c).is_ok());

        // Nome malicioso não injeta cabeçalho MIME.
        let ruim = montar_rfc822_com_anexo(
            "",
            "a.txt",
            "",
            "a.txt\"\r\nBcc: x@y",
            "text/plain\r\nBcc: z@w",
            b"ok",
        );
        assert!(!ruim.contains("\r\nBcc:"));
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
        assert_eq!(
            ids(&json!({ "messages": [{ "id": "a" }, { "id": "b" }] })),
            vec!["a", "b"]
        );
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
    fn corpo_no_charset_da_parte() {
        let b64 = |bytes: &[u8]| URL_SAFE.encode(bytes);
        // latin1: "Olá" com á = 0xE1, byte a byte.
        let latin1 = json!({ "mimeType": "text/plain", "headers": [
            { "name": "Content-Type", "value": "text/plain; charset=\"ISO-8859-1\"" }
        ], "body": { "data": b64(&[0x4F, 0x6C, 0xE1]) } });
        assert_eq!(detalhe(&json!({ "payload": latin1 }), 100).text, "Olá");
        // Windows-1252: 0x80 é €, 0x93/0x94 são aspas curvas, 0x96 é travessão.
        let cp = json!({ "mimeType": "text/plain", "headers": [
            { "name": "Content-Type", "value": "text/plain; charset=windows-1252" }
        ], "body": { "data": b64(&[0x80, b' ', 0x93, b'o', b'i', 0x94, b' ', 0x96, b' ', 0xE7, 0xE3]) } });
        assert_eq!(detalhe(&json!({ "payload": cp }), 100).text, "€ “oi” – çã");
        // UTF-8 segue igual; charset desconhecido cai no UTF-8 com troca.
        let utf8 = json!({ "mimeType": "text/plain", "headers": [
            { "name": "Content-Type", "value": "text/plain; charset=UTF-8" }
        ], "body": { "data": b64("Olá".as_bytes()) } });
        assert_eq!(detalhe(&json!({ "payload": utf8 }), 100).text, "Olá");
        let raro = json!({ "mimeType": "text/plain", "headers": [
            { "name": "Content-Type", "value": "text/plain; charset=koi8-r" }
        ], "body": { "data": b64(&[b'a', 0xFF]) } });
        assert_eq!(detalhe(&json!({ "payload": raro }), 100).text, "a\u{FFFD}");
        assert_eq!(texto_do_charset(&[0x80], "windows-1252"), "€");
        assert_eq!(texto_do_charset(&[0x80], "iso-8859-1"), "\u{80}");
    }

    #[test]
    fn cabecalho_rfc2047_q_b_e_normal() {
        // Q: `_` é espaço, `=C3=A7` é ç.
        assert_eq!(
            decodificar_cabecalho("=?UTF-8?Q?Or=C3=A7amento_de_maio?="),
            "Orçamento de maio"
        );
        // B: base64 de "Olá, tudo bem?".
        assert_eq!(
            decodificar_cabecalho("=?UTF-8?B?T2zDoSwgdHVkbyBiZW0/?="),
            "Olá, tudo bem?"
        );
        // ISO-8859-1 em Q: é = 0xE9.
        assert_eq!(decodificar_cabecalho("=?ISO-8859-1?Q?caf=E9?="), "café");
        // Duas encoded-words coladas: o espaço entre elas some; texto em volta fica.
        assert_eq!(
            decodificar_cabecalho("Re: =?UTF-8?Q?Ol=C3=A1?= =?UTF-8?Q?_mundo?= fim"),
            "Re: Olá mundo fim"
        );
        // Valor sem encoded-word fica como está, e encoded-word quebrada também.
        assert_eq!(
            decodificar_cabecalho("Assunto normal, com vírgula"),
            "Assunto normal, com vírgula"
        );
        assert_eq!(
            decodificar_cabecalho("=?UTF-8?X?abc?= ok"),
            "=?UTF-8?X?abc?= ok"
        );
        // Na mensagem, o assunto e o remetente saem decodificados.
        let m = json!({
            "id": "18c2a", "labelIds": ["INBOX"], "internalDate": "0",
            "payload": { "headers": [
                { "name": "From", "value": "=?UTF-8?B?QW5hIFNpbnTDqXRpY2E=?= <ana@sintetico.test>" },
                { "name": "Subject", "value": "=?UTF-8?Q?Or=C3=A7amento?=" }
            ]}
        });
        let msg = mensagem(&m, "0123456789abcdef", "eu@sintetico.test", 0).unwrap();
        assert_eq!(msg.sender_name, "Ana Sintética");
        assert_eq!(msg.address, "ana@sintetico.test");
        assert_eq!(msg.subject, "Orçamento");
    }

    #[test]
    fn sem_tags_decodifica_amp_por_ultimo() {
        assert_eq!(
            sem_tags("<p>&amp;lt;b&gt; &lt;i&gt;&amp;nbsp;</p>"),
            "&lt;b> <i>&nbsp;"
        );
        assert_eq!(
            sem_tags("Preço&nbsp;R$&nbsp;5 &amp; frete"),
            "Preço R$ 5 & frete"
        );
    }

    #[test]
    fn recorte_vira_busca_do_gmail() {
        assert_eq!(busca_com_recorte("", Filter::All, 0), "");
        assert_eq!(
            busca_com_recorte(" boleto ", Filter::Unread, 0),
            "boleto is:unread"
        );
        assert_eq!(busca_com_recorte("", Filter::Flagged, 0), "is:starred");
        assert_eq!(
            busca_com_recorte("", Filter::Today, 1_765_497_600_000),
            "after:1765497600"
        );
    }

    #[test]
    fn link_do_gmail() {
        assert_eq!(
            link("eu@gmail.test", "18c2a"),
            "https://mail.google.com/mail/u/eu%40gmail.test/#all/18c2a"
        );
        assert_eq!(
            link_caixa("eu@gmail.test"),
            "https://mail.google.com/mail/u/eu%40gmail.test/"
        );
        assert_eq!(link_caixa("  "), "https://mail.google.com/mail/");
        assert_eq!(
            link_rascunho("eu@gmail.test", Some("t1"), Some("m1")),
            "https://mail.google.com/mail/u/eu%40gmail.test/#all/t1"
        );
        assert_eq!(
            link_rascunho("eu@gmail.test", None, Some("m1")),
            "https://mail.google.com/mail/u/eu%40gmail.test/#drafts/m1"
        );
        assert_eq!(
            link_rascunho("eu@gmail.test", None, None),
            "https://mail.google.com/mail/u/eu%40gmail.test/#drafts"
        );
    }
}
