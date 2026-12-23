// Outlook pessoal (Outlook.com, Hotmail, Live) pela Microsoft Graph v1.0.
//
// A montagem das chamadas e a leitura das respostas são puras e testadas; `Cliente` só faz o HTTP.
// O app pede `Mail.ReadWrite` e nunca `Mail.Send`: a própria conta recusa qualquer envio. Mesmo
// assim, `chamada_permitida` recusa antes de sair do processo tudo que envia (`/send`, `/sendMail`,
// `/reply`, `/replyAll`, `/forward`) e todo DELETE (apagar de vez).
//
// Todas as chamadas levam `Prefer: IdType="ImmutableId"`: o id da mensagem não muda quando ela
// troca de pasta, então o Desfazer acha a mesma mensagem.

use std::sync::LazyLock;
use std::time::Duration;

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use reqwest::{Method, Url};
use serde_json::{json, Value};

use crate::mail::mailcraft::DetailData;
use crate::mail::outlook::Message;
use crate::net;
use crate::tasks::model::civil_from_days;

pub const GRAPH: &str = "https://graph.microsoft.com/v1.0";
pub(crate) const ERRO_401: &str =
    "A Microsoft recusou o acesso. Conecte a conta de novo em E-mail → Contas conectadas.";
const TIMEOUT: Duration = Duration::from_secs(20);
const MAX_RESPOSTA: usize = 8 * 1024 * 1024;
const CAMPOS_LISTA: &str = "id,subject,from,receivedDateTime,isRead,flag,internetMessageHeaders";

/// Pastas conhecidas da Graph para onde o Lumen move uma mensagem, sempre a pedido de um clique.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Pasta {
    Entrada,
    Excluidos,
    Spam,
    Arquivo,
}

impl Pasta {
    pub fn nome_graph(self) -> &'static str {
        match self {
            Pasta::Entrada => "inbox",
            Pasta::Excluidos => "deleteditems",
            Pasta::Spam => "junkemail",
            Pasta::Arquivo => "archive",
        }
    }
}

/// Uma chamada à Graph, montada sem rede.
#[derive(Clone, Debug, PartialEq)]
pub struct Chamada {
    pub metodo: Method,
    /// Caminho depois de `/v1.0`, com a consulta (`/me/messages/…?$select=…`).
    pub caminho: String,
    pub corpo: Option<Value>,
    /// `Prefer: outlook.body-content-type="text"` para ler o corpo em texto puro.
    pub texto_puro: bool,
}

fn seg(id: &str) -> String {
    // Ids imutáveis da Graph usam base64 (com `/`, `+`, `=`): vão como um segmento só.
    url_escape(id)
}

fn url_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char)
            }
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

/// Recorte da caixa de entrada que a própria Graph aplica (`$filter`), para as N mensagens pedidas
/// já virem do recorte e não de um pedaço das mais recentes.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Recorte {
    Tudo,
    NaoLidas,
    Sinalizadas,
    /// Recebidas a partir desta data/hora UTC (`AAAA-MM-DDTHH:MM:SSZ`).
    DesdeHoje(String),
}

/// A Graph exige que toda propriedade de `$orderby` apareça também no `$filter`, na mesma ordem e
/// antes das outras; senão responde `InefficientFilter`. A listagem ordena por `receivedDateTime`,
/// então todo recorte com filtro começa por ele. Esta data é um piso que não exclui nada.
const DATA_MINIMA_FILTRO: &str = "1900-01-01T00:00:00Z";

impl Recorte {
    fn expressao(&self) -> Option<String> {
        match self {
            Recorte::Tudo => None,
            Recorte::NaoLidas => Some(format!(
                "receivedDateTime ge {DATA_MINIMA_FILTRO} and isRead eq false"
            )),
            Recorte::Sinalizadas => Some(format!(
                "receivedDateTime ge {DATA_MINIMA_FILTRO} and flag/flagStatus eq 'flagged'"
            )),
            Recorte::DesdeHoje(desde) => Some(format!("receivedDateTime ge {desde}")),
        }
    }
}

/// Meia-noite UTC do dia de `ms`, em ms.
#[cfg(test)]
pub fn meia_noite_utc(ms: i64) -> i64 {
    ms.div_euclid(86_400_000) * 86_400_000
}

/// Meia-noite no fuso local (`offset_min` em minutos, ex.: -180 para Brasília), devolvida em ms UTC.
pub fn meia_noite_local(ms: i64, offset_min: i64) -> i64 {
    let off_ms = offset_min * 60_000;
    let local_ms = ms + off_ms;
    local_ms.div_euclid(86_400_000) * 86_400_000 - off_ms
}

/// `AAAA-MM-DDTHH:MM:SSZ` para um instante em ms (usado no `$filter` de "Hoje").
pub fn desde_utc(ms: i64) -> String {
    let secs = ms.div_euclid(1000);
    let (y, m, d) = civil_from_days(secs.div_euclid(86_400));
    let s = secs.rem_euclid(86_400);
    format!(
        "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z",
        s / 3600,
        (s % 3600) / 60,
        s % 60
    )
}

pub fn listar_entrada(limite: usize, busca: &str, recorte: &Recorte) -> Chamada {
    let top = limite.clamp(1, 100);
    let busca = busca.trim().replace('"', " ");
    let caminho = if busca.is_empty() {
        let filtro = recorte
            .expressao()
            .map(|e| format!("&$filter={}", url_escape(&e)))
            .unwrap_or_default();
        format!("/me/mailFolders/inbox/messages?$top={top}&$select={CAMPOS_LISTA}{filtro}&$orderby=receivedDateTime%20desc")
    } else {
        // `$search` não aceita `$orderby` nem `$filter`: a ordem por data e o recorte ficam
        // com o Lumen, depois da resposta.
        format!(
            "/me/mailFolders/inbox/messages?$top={top}&$select={CAMPOS_LISTA}&$search=%22{}%22",
            url_escape(&busca)
        )
    };
    Chamada {
        metodo: Method::GET,
        caminho,
        corpo: None,
        texto_puro: false,
    }
}

pub fn contagem_entrada() -> Chamada {
    Chamada {
        metodo: Method::GET,
        caminho: "/me/mailFolders/inbox?$select=unreadItemCount,totalItemCount".into(),
        corpo: None,
        texto_puro: false,
    }
}

/// Mensagens enviadas recentes (cabeçalhos, `conversationId`, `bodyPreview` curto e `hasAttachments`; nunca corpo inteiro).
pub fn listar_enviadas(limite: usize, desde: &str) -> Chamada {
    let top = limite.clamp(1, 100);
    let filtro = url_escape(&format!("sentDateTime ge {desde}"));
    Chamada {
        metodo: Method::GET,
        caminho: format!(
            "/me/mailFolders/sentitems/messages?$top={top}&$select=id,conversationId,subject,toRecipients,from,sentDateTime,receivedDateTime,isDraft,bodyPreview,hasAttachments&$filter={filtro}&$orderby=sentDateTime%20desc"
        ),
        corpo: None,
        texto_puro: false,
    }
}

/// Mensagens recentes da Entrada para conferir se houve resposta no mesmo `conversationId`.
pub fn listar_entrada_conversas(limite: usize, desde: &str) -> Chamada {
    let top = limite.clamp(1, 100);
    let filtro = url_escape(&format!("receivedDateTime ge {desde}"));
    Chamada {
        metodo: Method::GET,
        caminho: format!(
            "/me/mailFolders/inbox/messages?$top={top}&$select=id,conversationId,from,receivedDateTime,isDraft,internetMessageHeaders&$filter={filtro}&$orderby=receivedDateTime%20desc"
        ),
        corpo: None,
        texto_puro: false,
    }
}

/// Conversas arquivadas recentes para não cobrar o que o dono já arquivou.
pub fn listar_arquivadas_conversas(limite: usize, desde: &str) -> Chamada {
    let top = limite.clamp(1, 100);
    let filtro = url_escape(&format!("receivedDateTime ge {desde}"));
    Chamada {
        metodo: Method::GET,
        caminho: format!(
            "/me/mailFolders/archive/messages?$top={top}&$select=id,conversationId,receivedDateTime&$filter={filtro}&$orderby=receivedDateTime%20desc"
        ),
        corpo: None,
        texto_puro: false,
    }
}

pub fn eu() -> Chamada {
    Chamada {
        metodo: Method::GET,
        caminho: "/me?$select=displayName,mail,userPrincipalName".into(),
        corpo: None,
        texto_puro: false,
    }
}

pub fn ler(id: &str) -> Chamada {
    Chamada {
        metodo: Method::GET,
        caminho: format!(
            "/me/messages/{}?$select=body,hasAttachments,webLink",
            seg(id)
        ),
        corpo: None,
        texto_puro: true,
    }
}

pub fn anexos(id: &str) -> Chamada {
    Chamada {
        metodo: Method::GET,
        caminho: format!("/me/messages/{}/attachments?$select=name", seg(id)),
        corpo: None,
        texto_puro: false,
    }
}

pub fn link(id: &str) -> Chamada {
    Chamada {
        metodo: Method::GET,
        caminho: format!("/me/messages/{}?$select=webLink", seg(id)),
        corpo: None,
        texto_puro: false,
    }
}

pub fn marcar_lida(id: &str, lida: bool) -> Chamada {
    Chamada {
        metodo: Method::PATCH,
        caminho: format!("/me/messages/{}", seg(id)),
        corpo: Some(json!({ "isRead": lida })),
        texto_puro: false,
    }
}

pub fn sinalizar(id: &str, on: bool) -> Chamada {
    let status = if on { "flagged" } else { "notFlagged" };
    Chamada {
        metodo: Method::PATCH,
        caminho: format!("/me/messages/{}", seg(id)),
        corpo: Some(json!({ "flag": { "flagStatus": status } })),
        texto_puro: false,
    }
}

pub fn mover(id: &str, pasta: Pasta) -> Chamada {
    Chamada {
        metodo: Method::POST,
        caminho: format!("/me/messages/{}/move", seg(id)),
        corpo: Some(json!({ "destinationId": pasta.nome_graph() })),
        texto_puro: false,
    }
}

/// Rascunho de resposta na pasta Rascunhos da conta. `createReply` só cria; quem envia é o dono.
pub fn rascunho_resposta(id: &str, texto: &str) -> Chamada {
    Chamada {
        metodo: Method::POST,
        caminho: format!("/me/messages/{}/createReply", seg(id)),
        corpo: Some(json!({ "comment": texto })),
        texto_puro: false,
    }
}

/// Rascunho novo: `POST /me/messages` cria a mensagem em Rascunhos, sem enviar.
pub fn rascunho_novo(para: &str, assunto: &str, texto: &str) -> Chamada {
    let destinatarios: Vec<Value> = para
        .split([',', ';'])
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|a| json!({ "emailAddress": { "address": a } }))
        .collect();
    Chamada {
        metodo: Method::POST,
        caminho: "/me/messages".into(),
        corpo: Some(json!({
            "subject": assunto,
            "body": { "contentType": "Text", "content": texto },
            "toRecipients": destinatarios,
        })),
        texto_puro: false,
    }
}

/// Rascunho novo com anexo embutido (`#microsoft.graph.fileAttachment`), sem enviar.
pub fn rascunho_novo_com_anexo(
    para: &str,
    assunto: &str,
    texto: &str,
    nome_anexo: &str,
    mime: &str,
    conteudo: &[u8],
) -> Chamada {
    let destinatarios: Vec<Value> = para
        .split([',', ';'])
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|a| json!({ "emailAddress": { "address": a } }))
        .collect();
    Chamada {
        metodo: Method::POST,
        caminho: "/me/messages".into(),
        corpo: Some(json!({
            "subject": assunto,
            "body": { "contentType": "Text", "content": texto },
            "toRecipients": destinatarios,
            "attachments": [{
                "@odata.type": "#microsoft.graph.fileAttachment",
                "name": nome_anexo,
                "contentType": mime,
                "contentBytes": STANDARD.encode(conteudo),
            }],
        })),
        texto_puro: false,
    }
}

/// A trava: só estas formas de chamada saem do Lumen. Envio e apagar de vez nunca.
pub fn chamada_permitida(c: &Chamada) -> Result<(), String> {
    let caminho = c.caminho.split('?').next().unwrap_or("");
    let partes: Vec<&str> = caminho.trim_start_matches('/').split('/').collect();
    let ok = match (c.metodo.as_str(), partes.as_slice()) {
        ("GET", ["me"]) => true,
        ("GET", ["me", "mailFolders", "inbox"]) => true,
        ("GET", ["me", "mailFolders", "inbox", "messages"]) => true,
        ("GET", ["me", "mailFolders", "sentitems", "messages"]) => true,
        ("GET", ["me", "mailFolders", "archive", "messages"]) => true,
        ("GET", ["me", "messages", _]) => true,
        ("GET", ["me", "messages", _, "attachments"]) => true,
        ("PATCH", ["me", "messages", _]) => c.corpo.as_ref().is_some_and(patch_seguro),
        ("POST", ["me", "messages", _, "move"]) => true,
        ("POST", ["me", "messages", _, "createReply"]) => true,
        ("POST", ["me", "messages"]) => true,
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

/// Um PATCH só muda lida/não lida e a sinalização.
fn patch_seguro(corpo: &Value) -> bool {
    corpo
        .as_object()
        .is_some_and(|o| !o.is_empty() && o.keys().all(|k| k == "isRead" || k == "flag"))
}

// ── Leitura das respostas ─────────────────────────────────────────────────────

/// Lê um cabeçalho de `internetMessageHeaders` de uma mensagem da Microsoft Graph.
pub fn cabecalho<'a>(m: &'a Value, nome: &str) -> Option<&'a str> {
    m.get("internetMessageHeaders")?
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

/// Extrai e valida os cabeçalhos RFC 2369 / RFC 8058 de uma mensagem da Microsoft Graph.
pub fn unsubscribe_de(m: &Value) -> crate::mail::unsubscribe::ParsedUnsubscribe {
    crate::mail::unsubscribe::parse_headers(
        cabecalho(m, "List-Unsubscribe"),
        cabecalho(m, "List-Unsubscribe-Post"),
    )
}

/// Lê as mensagens da Entrada com seus cabeçalhos de descadastro analisados.
pub fn mensagens_com_descadastro(
    v: &Value,
    conta_id: &str,
    email: &str,
    offset_min: i64,
) -> Vec<crate::mail::unsubscribe::SenderMessage> {
    v.get("value")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|m| {
                    let msg = mensagem(m, conta_id, email, offset_min)?;
                    Some(crate::mail::unsubscribe::SenderMessage {
                        message: msg,
                        unsubscribe: unsubscribe_de(m),
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

#[cfg(test)]
pub fn mensagens(v: &Value, conta_id: &str, email: &str, offset_min: i64) -> Vec<Message> {
    v.get("value")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|m| mensagem(m, conta_id, email, offset_min))
                .collect()
        })
        .unwrap_or_default()
}

fn mensagem(m: &Value, conta_id: &str, email: &str, offset_min: i64) -> Option<Message> {
    let id = m
        .get("id")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())?;
    let from = m.pointer("/from/emailAddress");
    let quando = m
        .get("receivedDateTime")
        .and_then(Value::as_str)
        .unwrap_or("");
    let date = super::iso_para_ms(quando).unwrap_or(0);
    Some(Message {
        entry_id: super::id_composto(super::Provedor::Outlook, conta_id, id),
        store_id: super::STORE.to_string(),
        account: email.to_string(),
        sender_name: from
            .and_then(|f| f.get("name"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        address: from
            .and_then(|f| f.get("address"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        subject: m
            .get("subject")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        date,
        unread: !m.get("isRead").and_then(Value::as_bool).unwrap_or(true),
        flagged: m
            .pointer("/flag/flagStatus")
            .and_then(Value::as_str)
            .is_some_and(|s| s.eq_ignore_ascii_case("flagged")),
        local: super::hora_local(date, offset_min),
    })
}

pub fn nao_lidas(v: &Value) -> i64 {
    v.get("unreadItemCount")
        .and_then(Value::as_i64)
        .unwrap_or(-1)
}

pub fn detalhe(corpo: &Value, anexos: &Value, max_chars: usize) -> DetailData {
    let texto = corpo
        .pointer("/body/content")
        .and_then(Value::as_str)
        .unwrap_or("");
    let text = texto.chars().take(max_chars.max(1)).collect();
    let attachments = anexos
        .get("value")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(|x| x.get("name").and_then(Value::as_str))
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    DetailData {
        text,
        attachments,
        warnings: Vec::new(),
    }
}

pub fn email_de(v: &Value) -> Option<String> {
    v.get("mail")
        .and_then(Value::as_str)
        .filter(|s| s.contains('@'))
        .or_else(|| {
            v.get("userPrincipalName")
                .and_then(Value::as_str)
                .filter(|s| s.contains('@'))
        })
        .map(str::to_string)
}

// ── HTTP ──────────────────────────────────────────────────────────────────────

static CLIENTE: LazyLock<Result<reqwest::Client, String>> = LazyLock::new(|| {
    let url = Url::parse(GRAPH).map_err(|_| "Endereço da Microsoft Graph inválido.".to_string())?;
    net::client(&url, TIMEOUT)
});

pub async fn executar(token: &str, c: &Chamada) -> Result<Value, String> {
    let http = CLIENTE.as_ref().map_err(Clone::clone)?;
    executar_em(http, GRAPH, token, c).await
}

pub(crate) async fn executar_em(
    http: &reqwest::Client,
    base_url: &str,
    token: &str,
    c: &Chamada,
) -> Result<Value, String> {
    chamada_permitida(c)?;
    let url = Url::parse(&format!("{}{}", base_url.trim_end_matches('/'), c.caminho))
        .map_err(|_| "Endereço da Microsoft Graph inválido.".to_string())?;
    let mut prefer = "IdType=\"ImmutableId\"".to_string();
    if c.texto_puro {
        prefer.push_str(", outlook.body-content-type=\"text\"");
    }
    let mut req = http
        .request(c.metodo.clone(), url)
        .bearer_auth(token)
        .header("Prefer", prefer);
    if let Some(corpo) = &c.corpo {
        req = req.json(corpo);
    }
    let resp = req
        .send()
        .await
        .map_err(|e| format!("Sem resposta da Microsoft: {e}"))?;
    let status = resp.status();
    let body = net::read_capped(resp, MAX_RESPOSTA).await?;
    if status.as_u16() == 401 {
        return Err(ERRO_401.into());
    }
    if !status.is_success() {
        return Err(format!(
            "Microsoft Graph ({status}): {}",
            net::error_detail(&body)
        ));
    }
    if body.is_empty() {
        return Ok(Value::Null);
    }
    serde_json::from_slice(&body).map_err(|_| "Resposta da Microsoft Graph ilegível.".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lista_pede_so_os_campos_e_ordem_por_data() {
        let c = listar_entrada(500, "", &Recorte::Tudo);
        assert_eq!(c.metodo, Method::GET);
        assert!(c
            .caminho
            .starts_with("/me/mailFolders/inbox/messages?$top=100&"));
        assert!(c.caminho.contains("internetMessageHeaders"));
        assert!(c.caminho.contains("$orderby=receivedDateTime%20desc"));
        assert!(chamada_permitida(&c).is_ok());
    }

    #[test]
    fn extrai_cabecalhos_descadastro_do_graph() {
        let msg = json!({
            "id": "m1",
            "subject": "Boletim semanal",
            "from": { "emailAddress": { "name": "Boletim", "address": "news@example.com" } },
            "receivedDateTime": "2026-12-18T12:00:00Z",
            "isRead": false,
            "flag": { "flagStatus": "notFlagged" },
            "internetMessageHeaders": [
                { "name": "List-Unsubscribe", "value": "<https://news.example.com/unsub/1>" },
                { "name": "List-Unsubscribe-Post", "value": "List-Unsubscribe=One-Click" }
            ]
        });
        let parsed = unsubscribe_de(&msg);
        assert_eq!(
            parsed.capability(),
            crate::mail::unsubscribe::UnsubscribeCapability::OneClick
        );
        assert_eq!(
            parsed.https_url.as_deref(),
            Some("https://news.example.com/unsub/1")
        );
    }

    /// Lê de volta o `$filter` da URL montada, como a Graph vai ler.
    fn filtro_da_url(c: &Chamada) -> Option<String> {
        let url = Url::parse(&format!("{GRAPH}{}", c.caminho)).expect("url");
        url.query_pairs()
            .find(|(k, _)| k == "$filter")
            .map(|(_, v)| v.into_owned())
    }

    #[test]
    fn filtros_vao_para_a_graph_e_a_url_e_permitida() {
        let nao_lidas = listar_entrada(100, "", &Recorte::NaoLidas);
        assert_eq!(
            filtro_da_url(&nao_lidas).as_deref(),
            Some("receivedDateTime ge 1900-01-01T00:00:00Z and isRead eq false")
        );
        assert!(chamada_permitida(&nao_lidas).is_ok());

        let sinalizadas = listar_entrada(100, "", &Recorte::Sinalizadas);
        assert_eq!(
            filtro_da_url(&sinalizadas).as_deref(),
            Some("receivedDateTime ge 1900-01-01T00:00:00Z and flag/flagStatus eq 'flagged'")
        );
        assert!(chamada_permitida(&sinalizadas).is_ok());

        // 2026-12-12T02:15:25Z: "hoje" começa à meia-noite UTC.
        let hoje = listar_entrada(
            100,
            "",
            &Recorte::DesdeHoje(desde_utc(meia_noite_utc(1_797_041_725_000))),
        );
        assert_eq!(
            filtro_da_url(&hoje).as_deref(),
            Some("receivedDateTime ge 2026-12-12T00:00:00Z")
        );
        assert!(chamada_permitida(&hoje).is_ok());

        let tudo = listar_entrada(100, "", &Recorte::Tudo);
        assert_eq!(filtro_da_url(&tudo), None);
        assert!(tudo.caminho.contains("$orderby=receivedDateTime%20desc"));

        let enviadas = listar_enviadas(50, "2026-12-01T00:00:00Z");
        assert!(enviadas
            .caminho
            .starts_with("/me/mailFolders/sentitems/messages?"));
        assert_eq!(
            filtro_da_url(&enviadas).as_deref(),
            Some("sentDateTime ge 2026-12-01T00:00:00Z")
        );
        assert!(chamada_permitida(&enviadas).is_ok());

        let entrada = listar_entrada_conversas(100, "2026-12-01T00:00:00Z");
        assert!(chamada_permitida(&entrada).is_ok());

        let arquivo = listar_arquivadas_conversas(50, "2026-12-01T00:00:00Z");
        assert!(arquivo
            .caminho
            .starts_with("/me/mailFolders/archive/messages?"));
        assert!(chamada_permitida(&arquivo).is_ok());
    }

    #[test]
    fn todo_filtro_comeca_por_receiveddatetime_como_o_orderby() {
        // Regra da Graph: a propriedade de `$orderby` precisa abrir o `$filter`.
        let recortes = [
            Recorte::NaoLidas,
            Recorte::Sinalizadas,
            Recorte::DesdeHoje(desde_utc(meia_noite_utc(1_797_041_725_000))),
        ];
        for recorte in &recortes {
            let c = listar_entrada(100, "", recorte);
            let filtro = filtro_da_url(&c).expect("recorte com filtro");
            assert!(
                filtro.starts_with("receivedDateTime "),
                "{recorte:?}: {filtro}"
            );
            assert!(c.caminho.contains("$orderby=receivedDateTime%20desc"));
        }
    }

    #[test]
    fn busca_nao_leva_filtro_junto() {
        let c = listar_entrada(10, "boleto", &Recorte::NaoLidas);
        assert_eq!(filtro_da_url(&c), None);
        assert!(c.caminho.contains("$search="));
    }

    #[test]
    fn inicio_do_dia_utc() {
        // 2026-12-12T02:15:25Z
        let ms = 1_797_041_725_000;
        assert_eq!(desde_utc(meia_noite_utc(ms)), "2026-12-12T00:00:00Z");
        assert_eq!(meia_noite_utc(ms), 1_797_033_600_000);
    }

    #[test]
    fn inicio_do_dia_local() {
        // 2026-12-12T02:15:25Z == 2026-12-11 23:15:25 em UTC-3 (-180 min)
        let ms = 1_797_041_725_000;
        let corte_brt = meia_noite_local(ms, -180);
        assert_eq!(desde_utc(corte_brt), "2026-12-11T03:00:00Z");
        // Em UTC+3 (+180 min), 2026-12-12T22:00:00Z já é 2026-12-13 01:00 -> meia-noite em 2026-12-12T21:00:00Z
        let ms_leste = 1_797_112_800_000;
        assert_eq!(
            desde_utc(meia_noite_local(ms_leste, 180)),
            "2026-12-12T21:00:00Z"
        );
        // Offset 0 coincide com meia_noite_utc
        assert_eq!(meia_noite_local(ms, 0), meia_noite_utc(ms));
    }

    #[test]
    fn busca_escapa_o_texto() {
        let c = listar_entrada(10, "nota \"fiscal\"&x", &Recorte::Tudo);
        assert!(c.caminho.contains("$search=%22nota%20%20fiscal%20%26x%22"));
        assert!(!c.caminho.contains("$orderby"));
    }

    #[test]
    fn id_com_barra_vai_num_segmento_so() {
        let c = mover("AAk/ALg+x=", Pasta::Excluidos);
        assert_eq!(c.caminho, "/me/messages/AAk%2FALg%2Bx%3D/move");
        assert_eq!(c.corpo, Some(json!({ "destinationId": "deleteditems" })));
        assert!(chamada_permitida(&c).is_ok());
    }

    #[test]
    fn trava_recusa_envio_e_apagar_de_vez() {
        for caminho in [
            "/me/sendMail",
            "/me/messages/abc/send",
            "/me/messages/abc/reply",
            "/me/messages/abc/replyAll",
            "/me/messages/abc/forward",
            "/me/messages/abc/createForward",
        ] {
            let c = Chamada {
                metodo: Method::POST,
                caminho: caminho.into(),
                corpo: Some(json!({})),
                texto_puro: false,
            };
            assert!(
                chamada_permitida(&c).is_err(),
                "{caminho} deveria ser recusado"
            );
        }
        let apagar = Chamada {
            metodo: Method::DELETE,
            caminho: "/me/messages/abc".into(),
            corpo: None,
            texto_puro: false,
        };
        assert!(chamada_permitida(&apagar).is_err());
        let regras = Chamada {
            metodo: Method::GET,
            caminho: "/me/mailFolders/inbox/messageRules".into(),
            corpo: None,
            texto_puro: false,
        };
        assert!(chamada_permitida(&regras).is_err());
    }

    #[test]
    fn patch_so_muda_lida_e_sinal() {
        assert!(chamada_permitida(&marcar_lida("a", true)).is_ok());
        assert!(chamada_permitida(&sinalizar("a", false)).is_ok());
        let outro = Chamada {
            metodo: Method::PATCH,
            caminho: "/me/messages/a".into(),
            corpo: Some(json!({ "toRecipients": [] })),
            texto_puro: false,
        };
        assert!(chamada_permitida(&outro).is_err());
    }

    #[test]
    fn rascunhos_sao_permitidos_e_nao_enviam() {
        let r = rascunho_resposta("a", "oi");
        assert!(r.caminho.ends_with("/createReply"));
        assert!(chamada_permitida(&r).is_ok());
        let n = rascunho_novo("ana@sintetico.test; bia@sintetico.test", "Assunto", "Texto");
        assert_eq!(n.caminho, "/me/messages");
        assert_eq!(
            n.corpo.as_ref().unwrap()["toRecipients"]
                .as_array()
                .unwrap()
                .len(),
            2
        );
        assert!(chamada_permitida(&n).is_ok());

        let com_anexo = rascunho_novo_com_anexo(
            "",
            "relatorio.pdf",
            "",
            "relatorio.pdf",
            "application/pdf",
            b"PDF-DATA",
        );
        assert_eq!(com_anexo.caminho, "/me/messages");
        assert!(chamada_permitida(&com_anexo).is_ok());
        let anexo = &com_anexo.corpo.as_ref().unwrap()["attachments"][0];
        assert_eq!(anexo["@odata.type"], "#microsoft.graph.fileAttachment");
        assert_eq!(anexo["name"], "relatorio.pdf");
        assert_eq!(anexo["contentType"], "application/pdf");
        assert_eq!(anexo["contentBytes"], STANDARD.encode(b"PDF-DATA"));
    }

    #[test]
    fn le_mensagens_da_graph() {
        let v = json!({ "value": [{
            "id": "AAMk1",
            "subject": "Assunto sintético",
            "from": { "emailAddress": { "name": "Ana Sintética", "address": "ana@sintetico.test" } },
            "receivedDateTime": "2026-12-12T02:15:25Z",
            "isRead": false,
            "flag": { "flagStatus": "flagged" }
        }, { "subject": "sem id" }]});
        let ms = mensagens(&v, "c1", "eu@sintetico.test", -180);
        assert_eq!(ms.len(), 1);
        let m = &ms[0];
        assert_eq!(m.entry_id, "ms:c1:AAMk1");
        assert_eq!(m.store_id, crate::mail::nativo::STORE);
        assert_eq!(m.account, "eu@sintetico.test");
        assert_eq!(m.address, "ana@sintetico.test");
        assert!(m.unread && m.flagged);
        assert_eq!(m.local, "2026-12-11 23:15");
    }

    #[test]
    fn detalhe_e_email() {
        let d = detalhe(
            &json!({ "body": { "content": "olá mundo" } }),
            &json!({ "value": [{ "name": "a.pdf" }] }),
            3,
        );
        assert_eq!(d.text, "olá");
        assert_eq!(d.attachments, vec!["a.pdf"]);
        assert_eq!(
            email_de(&json!({ "mail": null, "userPrincipalName": "eu@sintetico.test" })).as_deref(),
            Some("eu@sintetico.test")
        );
        assert_eq!(nao_lidas(&json!({ "unreadItemCount": 4 })), 4);
    }
}
