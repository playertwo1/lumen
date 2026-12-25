// The two local WhatsApp gateways Coucou can talk to (port of WhatsAppProvider.swift). Each call
// goes to the URL set in Settings (127.0.0.1 by default) and nowhere else: no redirect, no proxy,
// no cookie, every answer read with a ceiling. Nothing of a message is logged.

use std::path::Path;
use std::sync::LazyLock;
use std::time::{Duration, SystemTime};

use reqwest::{Method, Url};
use serde_json::{json, Value};

use super::gateway::{self, gowa, openwa, Kind, Link, Status};
use super::model::{self, Message};

/// Ceiling for one answer of the gateway (a QR PNG is about 2 KB, a page of messages a few).
const MAX_ANSWER: usize = 2 * 1024 * 1024;

/// Maximum concurrent per-chat HTTP requests issued in a batch to the local gateway or bridge.
/// Keeps latency low across multi-chat refreshes without saturating local SQLite-backed gateways.
pub(crate) const BATCH_CONCURRENCY: usize = 4;

/// Runs `items` through `fetch` with at most `limit` futures in flight at once, preserving the
/// original input order in the returned `Vec<Result<T, E>>`.
///
/// When `should_abort(&err)` returns `true`, all remaining in-flight futures are dropped
/// immediately (cancelling their requests), queued items are never started, and that error is
/// returned. Otherwise, both `Ok(value)` and non-aborting `Err(err)` results are returned in
/// original input index order.
pub(crate) async fn fetch_bounded<I, T, E, F, Fut, A>(
    items: Vec<I>,
    limit: usize,
    mut fetch: F,
    mut should_abort: A,
) -> Result<Vec<Result<T, E>>, E>
where
    F: FnMut(I) -> Fut,
    Fut: std::future::Future<Output = Result<T, E>>,
    A: FnMut(&E) -> bool,
{
    let total = items.len();
    if total == 0 {
        return Ok(Vec::new());
    }
    let cap = limit.max(1);
    let mut pending = items.into_iter().enumerate();
    let mut active: Vec<(usize, std::pin::Pin<Box<Fut>>)> = Vec::with_capacity(cap.min(total));
    let mut results: Vec<Option<Result<T, E>>> = (0..total).map(|_| None).collect();

    std::future::poll_fn(|cx| loop {
        while active.len() < cap {
            let Some((idx, item)) = pending.next() else {
                break;
            };
            active.push((idx, Box::pin(fetch(item))));
        }
        if active.is_empty() {
            return std::task::Poll::Ready(Ok(()));
        }
        let mut progressed = false;
        let mut i = 0;
        while i < active.len() {
            match active[i].1.as_mut().poll(cx) {
                std::task::Poll::Ready(res) => {
                    let (idx, _) = active.swap_remove(i);
                    match res {
                        Err(e) if should_abort(&e) => {
                            active.clear();
                            return std::task::Poll::Ready(Err(e));
                        }
                        other => {
                            results[idx] = Some(other);
                        }
                    }
                    progressed = true;
                }
                std::task::Poll::Pending => {
                    i += 1;
                }
            }
        }
        if !progressed {
            return std::task::Poll::Pending;
        }
    })
    .await?;

    Ok(results
        .into_iter()
        .map(|r| r.expect("every batch slot filled"))
        .collect())
}

/// A única rota que não é GET e que a ponte pessoal pode chamar (J1.6): `POST /api/media/content`
/// da ponte, que **lê** um anexo já recebido (baixa do WhatsApp para a pasta de mídia da própria
/// ponte) e devolve os bytes, sem caminho de arquivo. Não envia nada a ninguém: o corpo é só
/// `{chat_jid, message_id, max_bytes}`. Lido em `whatsapp-bridge/media_download.go`
/// (`handleMediaContent`). Qualquer outro caminho, ou outro método, continua recusado.
pub const MEDIA_CONTENT_PATH: &str = "/api/media/content";

/// A segunda e última rota POST liberada à ponte pessoal (J2.4): `POST /api/sends`, que só **cria
/// um rascunho** no Approval Gate da ponte (`handleCreateDraft`, `whatsapp-bridge/sends.go`) e
/// devolve `draft_id`, `expires_at` e `approval_url`. Nada sai por ela: quem envia é o Approval Gate,
/// depois que um humano aprova lá. Só o caminho exato, sem query.
pub const SENDS_PATH: &str = "/api/sends";

/// A terceira e última rota POST liberada à ponte pessoal (J7.1): `POST /api/self-send`, que a
/// ponte (`whatsapp-bridge/self_send.go`, só com `WHATSAPP_SELF_SEND=1`) aceita **apenas** com o
/// número da própria conta como destino; qualquer outro destino ela recusa. É como o Lumen fala com
/// o dono no chat "Mensagem para você mesmo" (D3). Só o caminho exato, sem query.
pub const SELF_SEND_PATH: &str = "/api/self-send";

/// O que a ponte devolve ao criar um rascunho de envio. Só o que o Lumen usa: nunca o texto.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BridgeDraft {
    pub draft_id: String,
    /// Onde o Approval Gate espera o clique do dono (vazio se a ponte não tem Gate).
    pub approval_url: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum WaError {
    /// Nothing answers at that URL.
    Unreachable,
    /// Wrong user:pass (GOWA) or API key (OpenWA).
    Unauthorized,
    /// The gateway answered with an error (its own message, never a message's content).
    Refused(String),
    /// WhatsApp isn't linked yet.
    NotLoggedIn,
}

/// Percent-encodes one path segment (letters, digits and `-._~@` kept).
pub fn path_component(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b"-._~@".contains(&b) {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// O GOWA grava em claro o que baixa sob demanda. Apaga o arquivo que este pedido acabou de criar:
/// só dentro de `statics/media` da pasta dele, e só se for de agora (os antigos ficam).
fn drop_downloaded(root: &Path, file: &str, since: SystemTime) {
    let (Ok(media), Ok(path)) = (
        root.join("statics").join("media").canonicalize(),
        root.join(file).canonicalize(),
    ) else {
        return;
    };
    let fresh = std::fs::metadata(&path)
        .and_then(|m| m.modified())
        .is_ok_and(|t| t + Duration::from_secs(2) >= since);
    if fresh && path.starts_with(&media) {
        let _ = std::fs::remove_file(&path);
    }
}

/// Teto da foto de perfil (a prévia tem poucos KB).
const MAX_AVATAR: usize = 512 * 1024;

/// Cliente HTTP compartilhado para baixar fotos de perfil do CDN do WhatsApp (sem redirecionamento).
static AVATAR_CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(15))
        .build()
        .expect("cliente HTTP de avatar")
});

/// Resultado da busca da foto de perfil no gateway/CDN.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum AvatarFetch {
    /// Foto baixada com sucesso.
    Found(Vec<u8>),
    /// A conversa definitivamente não tem foto (ou o provedor não oferece avatar).
    Missing,
    /// Falha transitória de rede/gateway/CDN: não deve ser fixada no cache.
    Transient,
}

fn is_missing_avatar_error(code: &str) -> bool {
    matches!(code, "NOT_FOUND" | "HTTP 404" | "HTTP 410")
}

async fn fetch_avatar_url(client: &reqwest::Client, url: Url) -> AvatarFetch {
    let Ok(response) = client.get(url).send().await else {
        return AvatarFetch::Transient;
    };
    match response.status().as_u16() {
        200 => match crate::net::read_capped(response, MAX_AVATAR).await {
            Ok(bytes) => AvatarFetch::Found(bytes),
            Err(_) => AvatarFetch::Transient,
        },
        404 | 410 => AvatarFetch::Missing,
        _ => AvatarFetch::Transient,
    }
}

/// O endereço de foto que o GOWA devolve só vale se for `https://*.whatsapp.net`, sem porta nem
/// usuário: o Lumen não vai a nenhum outro lugar por causa dele.
fn avatar_url(raw: &str) -> Option<Url> {
    let url = Url::parse(raw).ok()?;
    (url.scheme() == "https"
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && url.host_str().is_some_and(|h| h.ends_with(".whatsapp.net")))
    .then_some(url)
}

/// The gateway's address as typed: http(s), a host, no `user:pass@`, nothing after the path.
pub fn parse_base(raw: &str) -> Option<Url> {
    let url = Url::parse(raw.trim()).ok()?;
    if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none_or(str::is_empty) {
        return None;
    }
    if !url.username().is_empty() || url.password().is_some() {
        return None;
    }
    Some(url)
}

/// `base`'s path + `path`, the query added; None when the result left the gateway.
pub fn endpoint(base: &Url, path: &str, query: &[(&str, String)]) -> Option<Url> {
    let mut url = base.clone();
    let prefix = base.path().trim_matches('/');
    let full = if prefix.is_empty() {
        path.to_string()
    } else {
        format!("/{prefix}{path}")
    };
    url.set_path(&full);
    url.set_query(None);
    url.set_fragment(None);
    if !query.is_empty() {
        let mut pairs = url.query_pairs_mut();
        for (k, v) in query {
            pairs.append_pair(k, v);
        }
    }
    (url.host_str() == base.host_str()
        && url.port_or_known_default() == base.port_or_known_default())
    .then_some(url)
}

/// HTTP to the gateway: never a redirect, never a proxy, nothing kept between calls.
pub struct Http {
    base: Url,
    headers: Vec<(&'static str, String)>,
    client: reqwest::Client,
    /// A ponte pessoal só lê: qualquer método diferente de GET é recusado aqui, antes da rede. A
    /// única exceção é o POST da rota de leitura de mídia (`MEDIA_CONTENT_PATH`).
    read_only: bool,
}

impl Http {
    pub fn new(base: Url, headers: Vec<(&'static str, String)>) -> Result<Http, WaError> {
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .no_proxy()
            .connect_timeout(Duration::from_secs(5))
            .build()
            .map_err(|_| WaError::Unreachable)?;
        Ok(Http {
            base,
            headers,
            client,
            read_only: false,
        })
    }

    /// Só GET: o que a ponte pessoal usa (J1, "nenhum envio").
    pub fn read_only(base: Url) -> Result<Http, WaError> {
        let mut http = Http::new(base, vec![])?;
        http.read_only = true;
        Ok(http)
    }

    /// Num `Http` só leitura passam o GET e o POST de três rotas exatas, sem query: a leitura de
    /// mídia, a criação de rascunho de envio (que só cria o rascunho) e o envio ao próprio dono.
    fn allows(&self, method: &Method, path: &str, query: &[(&str, String)]) -> bool {
        !self.read_only
            || *method == Method::GET
            || (*method == Method::POST
                && (path == MEDIA_CONTENT_PATH || path == SENDS_PATH || path == SELF_SEND_PATH)
                && query.is_empty())
    }

    pub async fn call(
        &self,
        method: Method,
        path: &str,
        query: &[(&str, String)],
        body: Option<Value>,
        timeout: Duration,
    ) -> Result<(Vec<u8>, u16), WaError> {
        self.call_capped(method, path, query, body, timeout, MAX_ANSWER)
            .await
    }

    /// Como `call`, com outro teto para a resposta (a mídia é maior que uma página de mensagens).
    async fn call_capped(
        &self,
        method: Method,
        path: &str,
        query: &[(&str, String)],
        body: Option<Value>,
        timeout: Duration,
        cap: usize,
    ) -> Result<(Vec<u8>, u16), WaError> {
        if !self.allows(&method, path, query) {
            return Err(WaError::Refused("A ponte pessoal só lê.".into()));
        }
        let url = endpoint(&self.base, path, query).ok_or(WaError::Unreachable)?;
        let mut req = self
            .client
            .request(method, url.clone())
            .timeout(timeout)
            .header("Accept", "application/json");
        for (k, v) in &self.headers {
            req = req.header(*k, v);
        }
        if let Some(body) = body {
            req = req
                .header("Content-Type", "application/json")
                .body(body.to_string());
        }
        let response = req.send().await.map_err(|_| WaError::Unreachable)?;
        // Second lock: an answer from anywhere but the gateway is not one.
        if response.url().host_str() != url.host_str()
            || response.url().port_or_known_default() != url.port_or_known_default()
        {
            return Err(WaError::Unreachable);
        }
        let code = response.status().as_u16();
        let data = crate::net::read_capped(response, cap)
            .await
            .map_err(|_| WaError::Unreachable)?;
        Ok((data, code))
    }

    async fn get(&self, path: &str, query: &[(&str, String)]) -> Result<(Vec<u8>, u16), WaError> {
        self.call(Method::GET, path, query, None, Duration::from_secs(10))
            .await
    }
}

fn basic_auth(credential: &str) -> String {
    format!("Basic {}", gateway::base64(credential.as_bytes()))
}

/// Either gateway, or the Orbit bridge, behind one face.
pub enum Provider {
    Gowa {
        http: Http,
        device: tokio::sync::Mutex<Option<String>>,
    },
    Openwa {
        http: Http,
        session: tokio::sync::Mutex<Option<String>>,
    },
    /// Read-only: no token (the bridge has none), no QR, no webhook, no send, no receipt.
    Orbit { http: Http },
    /// A ponte pessoal: as mesmas rotas de leitura do Orbit, em outra instância, e com um `Http`
    /// que não deixa passar nada além de GET.
    Pessoal { http: Http },
}

/// A QR to show: a `data:image/png;base64,…` URL and how long it stays valid.
pub struct Qr {
    pub data_url: String,
    pub seconds: u64,
}

impl Provider {
    pub fn new(kind: Kind, base: Url, credential: Option<String>) -> Result<Provider, WaError> {
        let credential = credential.filter(|c| !c.is_empty());
        Ok(match kind {
            Kind::Gowa => {
                let headers = credential
                    .filter(|c| c.contains(':'))
                    .map(|c| vec![("Authorization", basic_auth(&c))])
                    .unwrap_or_default();
                Provider::Gowa {
                    http: Http::new(base, headers)?,
                    device: Default::default(),
                }
            }
            Kind::Openwa => {
                let headers = credential
                    .map(|c| vec![("X-API-Key", c)])
                    .unwrap_or_default();
                Provider::Openwa {
                    http: Http::new(base, headers)?,
                    session: Default::default(),
                }
            }
            // The bridge takes no credential: a stored one is not sent anywhere.
            Kind::Orbit => Provider::Orbit {
                http: Http::new(base, vec![])?,
            },
            Kind::Pessoal => Provider::Pessoal {
                http: Http::read_only(base)?,
            },
        })
    }

    // ── Orbit's bridge ──

    fn orbit_check(data: &[u8], code: u16) -> Result<(), WaError> {
        if (200..300).contains(&code) {
            return Ok(());
        }
        // Its `error` text only ("query failed"…), never a message's content.
        let why = serde_json::from_slice::<Value>(data)
            .ok()
            .and_then(|v| v.get("error").and_then(Value::as_str).map(str::to_string));
        Err(WaError::Refused(
            why.unwrap_or_else(|| format!("HTTP {code}")),
        ))
    }

    // ── GOWA ──

    fn gowa_check(data: &[u8], code: u16) -> Result<(), WaError> {
        if code == 401 && gowa::error_code(data).as_deref() != Some("AUTHENTICATION_ERROR") {
            return Err(WaError::Unauthorized);
        }
        if code == 401 {
            return Err(WaError::NotLoggedIn);
        }
        if !(200..300).contains(&code) {
            return Err(WaError::Refused(
                gowa::error_code(data).unwrap_or_else(|| format!("HTTP {code}")),
            ));
        }
        Ok(())
    }

    async fn gowa_device(
        http: &Http,
        slot: &tokio::sync::Mutex<Option<String>>,
    ) -> Result<(String, Status), WaError> {
        let (data, code) = http.get("/devices", &[]).await?;
        Self::gowa_check(&data, code)?;
        if let Some((id, status)) = gowa::device(&data) {
            *slot.lock().await = Some(id.clone());
            return Ok((id, status));
        }
        let (made, made_code) = http
            .call(
                Method::POST,
                "/devices",
                &[],
                Some(json!({"device_id": "coucou"})),
                Duration::from_secs(10),
            )
            .await?;
        Self::gowa_check(&made, made_code)?;
        *slot.lock().await = Some("coucou".into());
        Ok((
            "coucou".into(),
            Status {
                link: Link::NeedsQr,
                me: None,
            },
        ))
    }

    async fn gowa_id(
        http: &Http,
        slot: &tokio::sync::Mutex<Option<String>>,
    ) -> Result<String, WaError> {
        if let Some(id) = slot.lock().await.clone() {
            return Ok(id);
        }
        Ok(Self::gowa_device(http, slot).await?.0)
    }

    async fn gowa_scoped(
        http: &Http,
        slot: &tokio::sync::Mutex<Option<String>>,
        method: Method,
        path: &str,
        query: &[(&str, String)],
        body: Option<Value>,
    ) -> Result<Vec<u8>, WaError> {
        let id = Self::gowa_id(http, slot).await?;
        let mut q: Vec<(&str, String)> = query.to_vec();
        q.push(("device_id", id));
        let (data, code) = http
            .call(method, path, &q, body, Duration::from_secs(10))
            .await?;
        Self::gowa_check(&data, code)?;
        Ok(data)
    }

    // ── OpenWA ──

    fn openwa_check(data: &[u8], code: u16) -> Result<(), WaError> {
        if code == 401 || code == 403 {
            return Err(WaError::Unauthorized);
        }
        if !(200..300).contains(&code) {
            return Err(WaError::Refused(
                openwa::error_message(data).unwrap_or_else(|| format!("HTTP {code}")),
            ));
        }
        Ok(())
    }

    async fn openwa_start(
        http: &Http,
        id: &str,
        fallback: openwa::Session,
    ) -> Result<openwa::Session, WaError> {
        let (started, code) = http
            .call(
                Method::POST,
                &format!("/api/sessions/{}/start", path_component(id)),
                &[],
                None,
                Duration::from_secs(10),
            )
            .await?;
        Self::openwa_check(&started, code)?;
        Ok(serde_json::from_slice::<Value>(&started)
            .ok()
            .as_ref()
            .and_then(openwa::session)
            .unwrap_or(fallback))
    }

    async fn openwa_session(
        http: &Http,
        slot: &tokio::sync::Mutex<Option<String>>,
    ) -> Result<openwa::Session, WaError> {
        let (data, code) = http.get("/api/sessions", &[]).await?;
        Self::openwa_check(&data, code)?;
        let all = openwa::sessions(&data);
        let known = slot.lock().await.clone();
        let pick = all
            .iter()
            .find(|s| s.status == "ready")
            .or_else(|| all.iter().find(|s| Some(&s.id) == known.as_ref()))
            .or_else(|| all.iter().find(|s| s.name == "coucou"))
            .or(all.first())
            .cloned();
        if let Some(s) = pick {
            *slot.lock().await = Some(s.id.clone());
            if openwa::needs_start(&s.status) {
                return Self::openwa_start(http, &s.id.clone(), s).await;
            }
            return Ok(s);
        }
        let (made, made_code) = http
            .call(
                Method::POST,
                "/api/sessions",
                &[],
                Some(json!({"name": "coucou"})),
                Duration::from_secs(10),
            )
            .await?;
        Self::openwa_check(&made, made_code)?;
        let s = serde_json::from_slice::<Value>(&made)
            .ok()
            .as_ref()
            .and_then(openwa::session)
            .ok_or_else(|| WaError::Refused("session".into()))?;
        *slot.lock().await = Some(s.id.clone());
        Self::openwa_start(http, &s.id.clone(), s).await
    }

    async fn openwa_id(
        http: &Http,
        slot: &tokio::sync::Mutex<Option<String>>,
    ) -> Result<String, WaError> {
        if let Some(id) = slot.lock().await.clone() {
            return Ok(id);
        }
        Ok(Self::openwa_session(http, slot).await?.id)
    }

    async fn openwa_scoped(
        http: &Http,
        slot: &tokio::sync::Mutex<Option<String>>,
        method: Method,
        path: &str,
        query: &[(&str, String)],
        body: Option<Value>,
    ) -> Result<Vec<u8>, WaError> {
        let id = Self::openwa_id(http, slot).await?;
        let (data, code) = http
            .call(
                method,
                &format!("/api/sessions/{}{path}", path_component(&id)),
                query,
                body,
                Duration::from_secs(10),
            )
            .await?;
        Self::openwa_check(&data, code)?;
        Ok(data)
    }

    // ── The face ──

    /// The link to WhatsApp (sets up the gateway's device or session the first time).
    pub async fn status(&self) -> Result<Status, WaError> {
        match self {
            Provider::Gowa { http, device } => Ok(Self::gowa_device(http, device).await?.1),
            Provider::Openwa { http, session } => {
                Ok(openwa::status(&Self::openwa_session(http, session).await?))
            }
            Provider::Orbit { http } | Provider::Pessoal { http } => {
                let (data, code) = http.get("/api/status", &[]).await?;
                Self::orbit_check(&data, code)?;
                gateway::orbit::status(&data).ok_or(WaError::Refused("resposta da ponte".into()))
            }
        }
    }

    /// The QR to scan; None when there is none to show (already linked, not ready yet).
    pub async fn qr(&self) -> Result<Option<Qr>, WaError> {
        match self {
            Provider::Gowa { http, device } => {
                let id = Self::gowa_id(http, device).await?;
                // GOWA answers once WhatsApp has handed it the first code: a few seconds.
                let (data, code) = http
                    .call(
                        Method::GET,
                        &format!("/devices/{}/login", path_component(&id)),
                        &[],
                        None,
                        Duration::from_secs(45),
                    )
                    .await?;
                if gowa::error_code(&data).as_deref() == Some("ALREADY_LOGGED_IN") {
                    return Ok(None);
                }
                Self::gowa_check(&data, code)?;
                let Some((path, seconds)) = gowa::qr_path(&data) else {
                    return Ok(None);
                };
                // The PNG is served by the gateway itself: fetched from the configured URL,
                // whatever host the link names.
                let (png, png_code) = http.get(&path, &[]).await?;
                if png_code != 200 || !png.starts_with(&[0x89, 0x50, 0x4E, 0x47]) {
                    return Ok(None);
                }
                // qr_duration is half the code's life: asking again sooner restarts the pairing.
                Ok(Some(Qr {
                    data_url: gateway::png_data_url(&png),
                    seconds: (seconds * 2).saturating_sub(5).max(20),
                }))
            }
            Provider::Openwa { http, session } => {
                let id = Self::openwa_id(http, session).await?;
                let (data, code) = http
                    .get(&format!("/api/sessions/{}/qr", path_component(&id)), &[])
                    .await?;
                if code == 400 {
                    return Ok(None); // not started, already linked, or not ready yet
                }
                Self::openwa_check(&data, code)?;
                Ok(openwa::qr_data_url(&data).map(|data_url| Qr {
                    data_url,
                    seconds: 15,
                }))
            }
            // Linked in Orbit, not here: nothing to show.
            Provider::Orbit { .. } | Provider::Pessoal { .. } => Ok(None),
        }
    }

    /// The pairing code of the personal bridge (`GET /api/auth/qr`): its text and when it expires
    /// (epoch ms, when the bridge says). Only the personal bridge is asked: Orbit's is never read
    /// for it. None when there is no code to show (already linked, not ready yet, other answer).
    pub async fn bridge_qr(&self) -> Result<Option<(String, Option<i64>)>, WaError> {
        let Provider::Pessoal { http } = self else {
            return Ok(None);
        };
        let (data, code) = http.get("/api/auth/qr", &[]).await?;
        if code == 404 || code == 409 || code == 400 {
            return Ok(None);
        }
        Self::orbit_check(&data, code)?;
        Ok(gateway::orbit::qr(&data))
    }

    /// Tells the gateway to post new messages to Coucou's local webhook, signed with `secret`.
    pub async fn register_webhook(&self, url: &str, secret: &str) -> Result<(), WaError> {
        match self {
            Provider::Gowa { http, device } => {
                let id = Self::gowa_id(http, device).await?;
                let body = json!({"webhook_url": url, "webhook_secret": secret, "webhook_events": "message"});
                let (data, code) = http
                    .call(
                        Method::PATCH,
                        &format!("/devices/{}/webhook", path_component(&id)),
                        &[],
                        Some(body),
                        Duration::from_secs(10),
                    )
                    .await?;
                Self::gowa_check(&data, code)
            }
            Provider::Openwa { http, session } => {
                let id = path_component(&Self::openwa_id(http, session).await?);
                let body = json!({"url": url, "events": ["message.received", "message.sent"], "secret": secret});
                let (list, list_code) = http
                    .get(&format!("/api/sessions/{id}/webhooks"), &[])
                    .await?;
                Self::openwa_check(&list, list_code)?;
                let hooks: Vec<Value> = serde_json::from_slice(&list).unwrap_or_default();
                let mine = hooks
                    .iter()
                    .find(|h| h.get("url").and_then(Value::as_str) == Some(url))
                    .and_then(|h| h.get("id"))
                    .and_then(Value::as_str);
                let (data, code) = match mine {
                    Some(hook) => {
                        http.call(
                            Method::PUT,
                            &format!("/api/sessions/{id}/webhooks/{}", path_component(hook)),
                            &[],
                            Some(body),
                            Duration::from_secs(10),
                        )
                        .await?
                    }
                    None => {
                        http.call(
                            Method::POST,
                            &format!("/api/sessions/{id}/webhooks"),
                            &[],
                            Some(body),
                            Duration::from_secs(10),
                        )
                        .await?
                    }
                };
                Self::openwa_check(&data, code)
            }
            // The bridge posts nothing: Coucou polls it (every 20 s, as the fallback does).
            Provider::Orbit { .. } | Provider::Pessoal { .. } => Ok(()),
        }
    }

    /// Messages of every chat since `since_ms` (the polling fallback), oldest first.
    pub async fn recent_messages(
        &self,
        since_ms: i64,
        me: Option<&str>,
    ) -> Result<Vec<Message>, WaError> {
        let mut out = match self {
            Provider::Gowa { http, device } => {
                let chats = gowa::chats(
                    &Self::gowa_scoped(
                        http,
                        device,
                        Method::GET,
                        "/chats",
                        &[("limit", "20".into())],
                        None,
                    )
                    .await?,
                );
                // Only the chats that moved since then (newest first from the gateway).
                let active: Vec<(String, String)> = chats
                    .into_iter()
                    .take(8)
                    .filter(|c| c.2 > since_ms)
                    .map(|(jid, name, _)| (jid, name))
                    .collect();
                let start_time = gateway::iso_utc(since_ms);
                let batches = fetch_bounded(
                    active,
                    BATCH_CONCURRENCY,
                    |(jid, name)| {
                        let start_time = start_time.clone();
                        async move {
                            let path = format!("/chat/{}/messages", path_component(&jid));
                            let data = Self::gowa_scoped(
                                http,
                                device,
                                Method::GET,
                                &path,
                                &[("limit", "10".into()), ("start_time", start_time)],
                                None,
                            )
                            .await?;
                            Ok::<Vec<Message>, WaError>(
                                gowa::messages(&data, me)
                                    .into_iter()
                                    .map(|mut m| {
                                        if m.chat_name.is_none()
                                            && !name.is_empty()
                                            && model::is_group(&jid)
                                        {
                                            m.chat_name = Some(name.clone());
                                        }
                                        m
                                    })
                                    .collect(),
                            )
                        }
                    },
                    |_| true,
                )
                .await?;
                let mut out = Vec::new();
                for batch in batches {
                    out.extend(batch?);
                }
                out
            }
            Provider::Openwa { http, session } => {
                let q = [
                    ("since", since_ms.to_string()),
                    ("limit", "50".into()),
                    ("inlineMedia", "false".into()),
                ];
                openwa::messages(
                    &Self::openwa_scoped(http, session, Method::GET, "/messages", &q, None).await?,
                    me,
                )
            }
            Provider::Orbit { http } | Provider::Pessoal { http } => {
                // The bridge reads one chat at a time, and `since` is in seconds.
                let (data, code) = http.get("/api/chats", &[("limit", "20".into())]).await?;
                Self::orbit_check(&data, code)?;
                let active: Vec<(String, String)> = gateway::orbit::chats(&data)
                    .into_iter()
                    .take(8)
                    .filter(|c| c.2 > since_ms)
                    .map(|(jid, name, _)| (jid, name))
                    .collect();
                let since_secs = (since_ms / 1000).to_string();
                let batches = fetch_bounded(
                    active,
                    BATCH_CONCURRENCY,
                    |(jid, name)| {
                        let since_secs = since_secs.clone();
                        async move {
                            let q = [
                                ("chat_jid", jid.clone()),
                                ("limit", "10".into()),
                                ("since", since_secs),
                            ];
                            let (data, code) = http.get("/api/messages", &q).await?;
                            Self::orbit_check(&data, code)?;
                            Ok::<Vec<Message>, WaError>(
                                gateway::orbit::messages(&data, me)
                                    .into_iter()
                                    .map(|mut m| {
                                        if m.chat_name.is_none()
                                            && !name.is_empty()
                                            && model::is_group(&jid)
                                        {
                                            m.chat_name = Some(name.clone());
                                        }
                                        m
                                    })
                                    .collect(),
                            )
                        }
                    },
                    |_| true,
                )
                .await?;
                let mut out = Vec::new();
                for batch in batches {
                    out.extend(batch?);
                }
                out
            }
        };
        out.sort_by_key(|m| m.date);
        Ok(out)
    }

    /// The latest `limit` messages of one chat, oldest first.
    pub async fn messages(
        &self,
        chat: &str,
        limit: usize,
        me: Option<&str>,
    ) -> Result<Vec<Message>, WaError> {
        let mut out = match self {
            Provider::Gowa { http, device } => {
                let path = format!("/chat/{}/messages", path_component(chat));
                gowa::messages(
                    &Self::gowa_scoped(
                        http,
                        device,
                        Method::GET,
                        &path,
                        &[("limit", limit.to_string())],
                        None,
                    )
                    .await?,
                    me,
                )
            }
            Provider::Openwa { http, session } => {
                let q = [
                    ("chatId", openwa::chat_id(chat)),
                    ("limit", limit.to_string()),
                    ("inlineMedia", "false".into()),
                ];
                openwa::messages(
                    &Self::openwa_scoped(http, session, Method::GET, "/messages", &q, None).await?,
                    me,
                )
            }
            Provider::Orbit { http } | Provider::Pessoal { http } => {
                let (data, code) = http
                    .get(
                        "/api/messages",
                        &[("chat_jid", chat.to_string()), ("limit", limit.to_string())],
                    )
                    .await?;
                Self::orbit_check(&data, code)?;
                gateway::orbit::messages(&data, me)
            }
        };
        out.sort_by_key(|m| m.date);
        Ok(out)
    }

    /// The bridge's chats (jid, name, last message in ms), newest first, up to `limit` (the bridge
    /// caps it at 200). Only the Orbit and personal bridges have this list.
    pub async fn bridge_chats(&self, limit: usize) -> Result<Vec<(String, String, i64)>, WaError> {
        match self {
            Provider::Orbit { http } | Provider::Pessoal { http } => {
                let (data, code) = http
                    .get("/api/chats", &[("limit", limit.min(200).to_string())])
                    .await?;
                Self::orbit_check(&data, code)?;
                Ok(gateway::orbit::chats(&data))
            }
            _ => Err(WaError::Refused("sem lista de conversas".into())),
        }
    }

    /// The latest `limit` messages of one chat of the bridge, newer than `since_ms` when given.
    pub async fn bridge_messages(
        &self,
        chat: &str,
        limit: usize,
        since_ms: Option<i64>,
        me: Option<&str>,
    ) -> Result<Vec<Message>, WaError> {
        match self {
            Provider::Orbit { http } | Provider::Pessoal { http } => {
                let mut q = vec![
                    ("chat_jid", chat.to_string()),
                    ("limit", limit.min(500).to_string()),
                ];
                if let Some(ms) = since_ms.filter(|ms| *ms > 0) {
                    q.push(("since", (ms / 1000).to_string()));
                }
                let (data, code) = http.get("/api/messages", &q).await?;
                Self::orbit_check(&data, code)?;
                let mut out = gateway::orbit::messages(&data, me);
                out.sort_by_key(|m| m.date);
                Ok(out)
            }
            _ => Err(WaError::Refused("sem leitura por conversa".into())),
        }
    }

    /// Os bytes do anexo de uma mensagem já recebida (J1.6), até `max_bytes` (a ponte aceita no
    /// máximo 25 MiB). É a única chamada não-GET da ponte pessoal e só lê: a ponte baixa o anexo do
    /// WhatsApp e devolve o conteúdo; nada é enviado a ninguém.
    pub async fn bridge_media(
        &self,
        chat: &str,
        message_id: &str,
        max_bytes: u64,
    ) -> Result<Vec<u8>, WaError> {
        match self {
            Provider::Pessoal { http } => {
                let body =
                    json!({"chat_jid": chat, "message_id": message_id, "max_bytes": max_bytes});
                let cap = usize::try_from(max_bytes).unwrap_or(usize::MAX).max(4096);
                let (data, code) = http
                    .call_capped(
                        Method::POST,
                        MEDIA_CONTENT_PATH,
                        &[],
                        Some(body),
                        Duration::from_secs(70),
                        cap,
                    )
                    .await?;
                Self::orbit_check(&data, code)?;
                Ok(data)
            }
            _ => Err(WaError::Refused("sem leitura de mídia".into())),
        }
    }

    /// Os bytes da foto, figurinha ou áudio de uma mensagem para o painel, até `max_bytes`. GOWA:
    /// `GET /message/{id}/download?phone={chat}` manda o gateway baixar a mídia (para a pasta
    /// `statics` dele, não para o disco do Lumen) e dizer onde; o arquivo é então lido do próprio
    /// gateway, em `/statics/…`. A ponte pessoal usa a rota de leitura de mídia dela. Orbit e
    /// OpenWA recusam. Só leitura: nada é enviado a ninguém.
    pub async fn media(
        &self,
        chat: &str,
        message_id: &str,
        max_bytes: u64,
    ) -> Result<Vec<u8>, WaError> {
        match self {
            Provider::Pessoal { .. } => self.bridge_media(chat, message_id, max_bytes).await,
            Provider::Gowa { http, device } => {
                let path = format!("/message/{}/download", path_component(message_id));
                // Não é o `gowa_scoped`: um vídeo leva mais que os 10 s dele para o GOWA baixar.
                let id = Self::gowa_id(http, device).await?;
                let since = SystemTime::now();
                let (data, code) = http
                    .call(
                        Method::GET,
                        &path,
                        &[("phone", chat.to_string()), ("device_id", id)],
                        None,
                        Duration::from_secs(60),
                    )
                    .await?;
                Self::gowa_check(&data, code)?;
                let file = gowa::media_path(&data)
                    .ok_or_else(|| WaError::Refused("sem arquivo de mídia".into()))?;
                let cap = usize::try_from(max_bytes).unwrap_or(usize::MAX).max(4096);
                let read = http
                    .call_capped(Method::GET, &file, &[], None, Duration::from_secs(60), cap)
                    .await;
                let saved = gowa::results(&data)
                    .and_then(|r| Some(r.get("file_path")?.as_str()?.replace('\\', "/")))
                    .unwrap_or_else(|| file.trim_start_matches('/').to_string());
                drop_downloaded(&super::process::working_dir(), &saved, since);
                let (bytes, code) = read?;
                if code != 200 {
                    return Err(WaError::Refused(format!("HTTP {code}")));
                }
                Ok(bytes)
            }
            _ => Err(WaError::Refused("sem leitura de mídia".into())),
        }
    }

    /// As conversas do gateway (jid, nome, última mensagem em ms), até `limit` (GOWA aceita 100,
    /// a ponte 200), sem filtro de idade. OpenWA não tem a lista.
    /// A foto de perfil (prévia) de uma conversa, só pelo GOWA: ele devolve o endereço no CDN do
    /// WhatsApp, e o arquivo é baixado de lá sem seguir redirecionamento. Distingue ausência
    /// definitiva (`Missing`) de falha transitória (`Transient`) para não envenenar o cache.
    pub async fn avatar(&self, chat: &str) -> AvatarFetch {
        let Provider::Gowa { http, device } = self else {
            return AvatarFetch::Missing;
        };
        let data = match Self::gowa_scoped(
            http,
            device,
            Method::GET,
            "/user/avatar",
            &[("phone", chat.to_string()), ("is_preview", "true".into())],
            None,
        )
        .await
        {
            Ok(data) => data,
            Err(WaError::Refused(code)) if is_missing_avatar_error(&code) => {
                return AvatarFetch::Missing;
            }
            Err(_) => return AvatarFetch::Transient,
        };
        let Some(results) = gowa::results(&data) else {
            return AvatarFetch::Missing;
        };
        let Some(raw_url) = results
            .get("url")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
        else {
            return AvatarFetch::Missing;
        };
        let Some(url) = avatar_url(raw_url) else {
            return AvatarFetch::Missing;
        };
        fetch_avatar_url(&AVATAR_CLIENT, url).await
    }

    pub async fn chat_list(&self, limit: usize) -> Result<Vec<(String, String, i64)>, WaError> {
        match self {
            Provider::Gowa { http, device } => {
                let data = Self::gowa_scoped(
                    http,
                    device,
                    Method::GET,
                    "/chats",
                    &[("limit", limit.clamp(1, 100).to_string())],
                    None,
                )
                .await?;
                Ok(gowa::chats(&data))
            }
            Provider::Orbit { .. } | Provider::Pessoal { .. } => self.bridge_chats(limit).await,
            Provider::Openwa { .. } => Err(WaError::Refused("sem lista de conversas".into())),
        }
    }

    /// Cria na ponte pessoal o **rascunho** de uma mensagem de texto (J2.4): `POST /api/sends`. Não
    /// envia nada: a ponte guarda o rascunho por 1 h e o Approval Gate manda só depois que o dono
    /// aprova lá. `rationale` é um texto fixo do Lumen, nunca conteúdo de conversa.
    pub async fn create_send_draft(
        &self,
        recipient_jid: &str,
        text: &str,
        rationale: &str,
    ) -> Result<BridgeDraft, WaError> {
        match self {
            Provider::Pessoal { http } => {
                let body = json!({"send_type": "text", "recipient_jid": recipient_jid, "text": text, "rationale": rationale});
                let (data, code) = http
                    .call(
                        Method::POST,
                        SENDS_PATH,
                        &[],
                        Some(body),
                        Duration::from_secs(15),
                    )
                    .await?;
                Self::orbit_check(&data, code)?;
                let value: Value = serde_json::from_slice(&data)
                    .map_err(|_| WaError::Refused("resposta inesperada da ponte".into()))?;
                let draft_id = value
                    .get("draft_id")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                if draft_id.is_empty() {
                    return Err(WaError::Refused(
                        "a ponte não devolveu o id do rascunho".into(),
                    ));
                }
                let approval_url = value
                    .get("approval_url")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                Ok(BridgeDraft {
                    draft_id,
                    approval_url,
                })
            }
            _ => Err(WaError::Refused("rascunho só pela ponte pessoal".into())),
        }
    }

    /// Envia um texto ao **próprio dono** (J7.1): `POST /api/self-send` na ponte pessoal. `me` é o
    /// número da conta vinculada; a ponte compara com o dela e recusa qualquer outro destino, então
    /// nem um erro aqui consegue mandar algo a outra pessoa. Devolve o id da mensagem enviada, que o
    /// chamador guarda para nunca relê-la como pedido.
    pub async fn send_to_self(&self, me: &str, text: &str) -> Result<String, WaError> {
        match self {
            Provider::Pessoal { http } => {
                let body = json!({"recipient_jid": me, "text": text});
                let (data, code) = http
                    .call(
                        Method::POST,
                        SELF_SEND_PATH,
                        &[],
                        Some(body),
                        Duration::from_secs(35),
                    )
                    .await?;
                Self::orbit_check(&data, code)?;
                let value: Value = serde_json::from_slice(&data)
                    .map_err(|_| WaError::Refused("resposta inesperada da ponte".into()))?;
                let id = value
                    .get("message_id")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                if id.is_empty() {
                    return Err(WaError::Refused(
                        "a ponte não devolveu o id da mensagem".into(),
                    ));
                }
                Ok(id)
            }
            _ => Err(WaError::Refused("envio a si só pela ponte pessoal".into())),
        }
    }

    /// Sends a text to an existing chat; the new message's id when the gateway gives it.
    pub async fn send(&self, text: &str, chat: &str) -> Result<Option<String>, WaError> {
        match self {
            Provider::Gowa { http, device } => {
                let data = Self::gowa_scoped(
                    http,
                    device,
                    Method::POST,
                    "/send/message",
                    &[],
                    Some(json!({"phone": chat, "message": text})),
                )
                .await?;
                Ok(gowa::sent_id(&data))
            }
            Provider::Openwa { http, session } => {
                let data = Self::openwa_scoped(
                    http,
                    session,
                    Method::POST,
                    "/messages/send-text",
                    &[],
                    Some(json!({"chatId": openwa::chat_id(chat), "text": text})),
                )
                .await?;
                Ok(serde_json::from_slice::<Value>(&data).ok().and_then(|v| {
                    v.get("messageId")
                        .and_then(Value::as_str)
                        .map(str::to_string)
                }))
            }
            // Never from here: the bridge only takes drafts a person approves in Orbit.
            Provider::Orbit { .. } => Err(WaError::Refused(
                "A ponte do Orbit só lê aqui. Responda pelo Orbit.".into(),
            )),
            Provider::Pessoal { .. } => Err(WaError::Refused(
                "A ponte pessoal só lê nesta etapa.".into(),
            )),
        }
    }

    /// Marks the chat read up to `last_incoming` (the newest message received in it).
    pub async fn mark_read(&self, chat: &str, last_incoming: Option<&str>) -> Result<(), WaError> {
        match self {
            Provider::Gowa { http, device } => {
                let Some(id) = last_incoming else {
                    return Ok(());
                };
                let path = format!("/message/{}/read", path_component(id));
                Self::gowa_scoped(
                    http,
                    device,
                    Method::POST,
                    &path,
                    &[],
                    Some(json!({"phone": chat})),
                )
                .await
                .map(|_| ())
            }
            Provider::Openwa { http, session } => Self::openwa_scoped(
                http,
                session,
                Method::POST,
                "/chats/read",
                &[],
                Some(json!({"chatId": openwa::chat_id(chat)})),
            )
            .await
            .map(|_| ()),
            // The bridge has no receipt route, and Coucou never writes to WhatsApp from here.
            Provider::Orbit { .. } | Provider::Pessoal { .. } => Ok(()),
        }
    }

    /// A group's name, when the messages don't carry it.
    pub async fn group_name(&self, chat: &str) -> Option<String> {
        if !model::is_group(chat) {
            return None;
        }
        match self {
            Provider::Gowa { http, device } => {
                let data = Self::gowa_scoped(
                    http,
                    device,
                    Method::GET,
                    "/group/info",
                    &[("group_id", chat.to_string())],
                    None,
                )
                .await
                .ok()?;
                gowa::group_name(&data)
            }
            Provider::Openwa { http, session } => {
                let data = Self::openwa_scoped(
                    http,
                    session,
                    Method::GET,
                    &format!("/groups/{}", path_component(chat)),
                    &[],
                    None,
                )
                .await
                .ok()?;
                let v: Value = serde_json::from_slice(&data).ok()?;
                v.get("name")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
            }
            // The names come with the chat list in the polling and with each conversation's messages.
            Provider::Orbit { .. } | Provider::Pessoal { .. } => None,
        }
    }
}

/// Porta de teste que recusa conexão sempre. Fica fora da faixa dinâmica do SO (Windows 49152+,
/// Linux 32768+), então nenhum `bind("127.0.0.1:0")` de teste em paralelo a recebe; soltar um
/// listener de porta 0 deixava a porta livre para outro teste reaproveitar.
#[cfg(test)]
pub(crate) const CLOSED_PORT: u16 = 1;

#[cfg(test)]
pub(crate) mod test_support {
    use std::io::{Read, Write};
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;
    use std::time::Duration;

    use reqwest::Url;

    use super::parse_base;

    pub(crate) enum MockReply {
        Json {
            status: &'static str,
            body: String,
            delay: Duration,
        },
        DropConnection {
            delay: Duration,
        },
    }

    pub(crate) struct MockStats {
        in_flight: AtomicUsize,
        max_in_flight: AtomicUsize,
        message_requests: AtomicUsize,
    }

    impl MockStats {
        fn new() -> Self {
            Self {
                in_flight: AtomicUsize::new(0),
                max_in_flight: AtomicUsize::new(0),
                message_requests: AtomicUsize::new(0),
            }
        }

        pub(crate) fn max_in_flight(&self) -> usize {
            self.max_in_flight.load(Ordering::SeqCst)
        }

        pub(crate) fn message_requests(&self) -> usize {
            self.message_requests.load(Ordering::SeqCst)
        }
    }

    /// Concurrent loopback HTTP server extending `fake_bridge`: spawns a thread per connection so
    /// parallel requests overlap, tracks peak in-flight message requests, and supports per-request
    /// delays or abrupt connection drops.
    pub(crate) fn concurrent_fake_bridge<F>(handler: F) -> (Url, Arc<MockStats>)
    where
        F: Fn(&str, &str) -> MockReply + Send + Sync + 'static,
    {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = parse_base(&format!("http://{}", listener.local_addr().unwrap())).unwrap();
        let stats = Arc::new(MockStats::new());
        let stats_bg = stats.clone();
        let handler = Arc::new(handler);
        std::thread::spawn(move || {
            for mut conn in listener.incoming().flatten() {
                let stats = stats_bg.clone();
                let handler = handler.clone();
                std::thread::spawn(move || {
                    let mut buf = [0u8; 8192];
                    let n = conn.read(&mut buf).unwrap_or(0);
                    if n == 0 {
                        return;
                    }
                    let head = String::from_utf8_lossy(&buf[..n]);
                    let mut parts = head.split_whitespace();
                    let method = parts.next().unwrap_or("").to_string();
                    let target = parts.next().unwrap_or("").to_string();
                    let is_msg_req =
                        target.starts_with("/api/messages") || target.contains("/messages");
                    if is_msg_req {
                        stats.message_requests.fetch_add(1, Ordering::SeqCst);
                        let now = stats.in_flight.fetch_add(1, Ordering::SeqCst) + 1;
                        stats.max_in_flight.fetch_max(now, Ordering::SeqCst);
                    }
                    let reply = handler(&method, &target);
                    match reply {
                        MockReply::Json {
                            status,
                            body,
                            delay,
                        } => {
                            if !delay.is_zero() {
                                std::thread::sleep(delay);
                            }
                            // Decrement before sending the response so the client cannot observe
                            // completion and open the next bounded request before this thread
                            // updates `in_flight`.
                            if is_msg_req {
                                stats.in_flight.fetch_sub(1, Ordering::SeqCst);
                            }
                            let head = format!(
                                "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                                body.len()
                            );
                            let _ = conn.write_all(head.as_bytes());
                            let _ = conn.write_all(body.as_bytes());
                        }
                        MockReply::DropConnection { delay } => {
                            if !delay.is_zero() {
                                std::thread::sleep(delay);
                            }
                            if is_msg_req {
                                stats.in_flight.fetch_sub(1, Ordering::SeqCst);
                            }
                            drop(conn);
                        }
                    }
                });
            }
        });
        (base, stats)
    }
}

#[cfg(test)]
mod tests {
    use super::test_support::{concurrent_fake_bridge, MockReply};
    use super::*;

    #[test]
    fn the_avatar_is_only_fetched_from_whatsapp_over_https() {
        assert!(avatar_url("https://pps.whatsapp.net/v/x.jpg?oh=1").is_some());
        for bad in [
            "http://pps.whatsapp.net/x",
            "https://whatsapp.net.example.com/x",
            "https://evilwhatsapp.net/x",
            "https://pps.whatsapp.net:8443/x",
            "https://127.0.0.1/x",
            "file:///c:/x",
        ] {
            assert!(avatar_url(bad).is_none(), "{bad}");
        }
        let mut with_user = Url::parse("https://pps.whatsapp.net/x").unwrap();
        with_user.set_username("u").unwrap();
        assert!(avatar_url(with_user.as_str()).is_none());
    }

    #[test]
    fn only_the_file_just_downloaded_inside_statics_media_is_deleted() {
        let root = std::env::temp_dir().join(format!("lumen-gowa-drop-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("statics/media/x")).unwrap();
        let file = |p: &str| {
            std::fs::write(root.join(p), b"sintetico").unwrap();
            root.join(p)
        };
        let fresh = file("statics/media/x/novo.jpg");
        let old = file("statics/media/x/antigo.jpg");
        let outside = file("statics/fora.jpg");
        let since = SystemTime::now() - Duration::from_secs(1);
        std::fs::File::options()
            .write(true)
            .open(&old)
            .unwrap()
            .set_modified(since - Duration::from_secs(3600))
            .unwrap();
        drop_downloaded(&root, "statics/media/x/novo.jpg", since);
        drop_downloaded(&root, "statics/media/x/antigo.jpg", since);
        drop_downloaded(&root, "statics/media/../fora.jpg", since);
        assert!(!fresh.exists());
        assert!(old.exists() && outside.exists());
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn addresses_stay_on_the_gateway() {
        assert_eq!(path_component("1203@g.us"), "1203@g.us");
        assert_eq!(path_component("a/b?c#d e"), "a%2Fb%3Fc%23d%20e");
        assert_eq!(path_component("../x"), "..%2Fx");
        let base = parse_base("http://127.0.0.1:3000").unwrap();
        assert_eq!(
            endpoint(&base, "/devices", &[]).unwrap().as_str(),
            "http://127.0.0.1:3000/devices"
        );
        let q = endpoint(
            &base,
            "/chats",
            &[("limit", "20".into()), ("device_id", "a&b=c".into())],
        )
        .unwrap();
        assert_eq!(
            q.as_str(),
            "http://127.0.0.1:3000/chats?limit=20&device_id=a%26b%3Dc"
        );
        let prefixed = parse_base("http://127.0.0.1:3000/gowa/").unwrap();
        assert_eq!(
            endpoint(&prefixed, "/devices", &[]).unwrap().as_str(),
            "http://127.0.0.1:3000/gowa/devices"
        );
        assert!(parse_base("ftp://127.0.0.1").is_none());
        assert!(parse_base("http://user:pass@127.0.0.1:3000").is_none());
        assert!(parse_base("not a url").is_none());
        assert_eq!(basic_auth("user:pass"), "Basic dXNlcjpwYXNz");
    }

    #[test]
    fn credentials_go_where_each_gateway_wants_them() {
        let base = parse_base("http://127.0.0.1:3000").unwrap();
        let Provider::Gowa { http, .. } =
            Provider::new(Kind::Gowa, base.clone(), Some("admin:secret".into())).unwrap()
        else {
            panic!()
        };
        assert_eq!(
            http.headers,
            vec![("Authorization", "Basic YWRtaW46c2VjcmV0".to_string())]
        );
        // A GOWA credential without "user:" is not basic auth: nothing is sent.
        let Provider::Gowa { http, .. } =
            Provider::new(Kind::Gowa, base.clone(), Some("justakey".into())).unwrap()
        else {
            panic!()
        };
        assert!(http.headers.is_empty());
        let Provider::Openwa { http, .. } =
            Provider::new(Kind::Openwa, base, Some("k-123".into())).unwrap()
        else {
            panic!()
        };
        assert_eq!(http.headers, vec![("X-API-Key", "k-123".to_string())]);
    }

    #[test]
    fn errors_are_read_like_the_mac() {
        assert_eq!(
            Provider::gowa_check(br#"{"code":"x"}"#, 401),
            Err(WaError::Unauthorized)
        );
        assert_eq!(
            Provider::gowa_check(br#"{"code":"AUTHENTICATION_ERROR"}"#, 401),
            Err(WaError::NotLoggedIn)
        );
        assert_eq!(
            Provider::gowa_check(br#"{"code":"INVALID_JID"}"#, 400),
            Err(WaError::Refused("INVALID_JID".into()))
        );
        assert_eq!(
            Provider::gowa_check(b"", 500),
            Err(WaError::Refused("HTTP 500".into()))
        );
        assert_eq!(Provider::gowa_check(b"", 200), Ok(()));
        assert_eq!(Provider::openwa_check(b"", 403), Err(WaError::Unauthorized));
        assert_eq!(
            Provider::openwa_check(br#"{"message":"Session not found"}"#, 404),
            Err(WaError::Refused("Session not found".into()))
        );
    }

    /// A fake bridge on loopback: answers the first `count` requests by path (`routes`: path, status,
    /// JSON body) and reports each request target (path and query) on the returned channel.
    fn fake_bridge(
        routes: Vec<(&'static str, &'static str, &'static str)>,
        count: usize,
    ) -> (Url, std::sync::mpsc::Receiver<String>) {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = parse_base(&format!("http://{}", listener.local_addr().unwrap())).unwrap();
        let (seen, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            for mut conn in listener.incoming().flatten().take(count) {
                let mut buf = [0u8; 4096];
                let n = conn.read(&mut buf).unwrap_or(0);
                let target = String::from_utf8_lossy(&buf[..n])
                    .split_whitespace()
                    .nth(1)
                    .unwrap_or("")
                    .to_string();
                let _ = seen.send(target.clone());
                let path = target.split('?').next().unwrap_or("");
                let (status, body) = routes
                    .iter()
                    .find(|r| r.0 == path)
                    .map(|r| (r.1, r.2))
                    .unwrap_or(("404 Not Found", r#"{"error":"not found"}"#));
                let head = format!("HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len());
                let _ = conn.write_all(head.as_bytes());
                let _ = conn.write_all(body.as_bytes());
            }
        });
        (base, rx)
    }

    /// A port nothing listens on: any call there fails as Unreachable.
    fn closed_port() -> Url {
        parse_base(&format!("http://127.0.0.1:{CLOSED_PORT}")).unwrap()
    }

    fn block_on<T>(f: impl std::future::Future<Output = T>) -> T {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(f)
    }

    #[test]
    fn orbit_reads_status_chats_and_messages_and_the_polling_asks_in_seconds() {
        let (base, seen) = fake_bridge(
            vec![
                (
                    "/api/status",
                    "200 OK",
                    r#"{"connected":true,"authenticated":true,"device_jid":"5500000000002@s.whatsapp.net"}"#,
                ),
                (
                    "/api/chats",
                    "200 OK",
                    r#"{"chats":[{"jid":"5500000000001@s.whatsapp.net","name":"Contato Teste","last_message_time":1700000500}],"count":1}"#,
                ),
                (
                    "/api/messages",
                    "200 OK",
                    r#"{"messages":[{"id":"M1","chat_jid":"5500000000001@s.whatsapp.net","sender_jid":"5500000000001@s.whatsapp.net","timestamp":1700000500,"type":"text","content_text":"oi","is_from_me":false}],"count":1}"#,
                ),
            ],
            3,
        );
        let provider = Provider::new(Kind::Orbit, base, None).unwrap();
        let status = block_on(provider.status()).unwrap();
        assert_eq!(
            status,
            Status {
                link: Link::Connected,
                me: Some("5500000000002@s.whatsapp.net".into())
            }
        );
        let msgs = block_on(provider.recent_messages(1_700_000_000_000, None)).unwrap();
        assert_eq!(msgs.len(), 1);
        assert_eq!(
            (msgs[0].id.as_str(), msgs[0].date),
            ("M1", 1_700_000_500_000)
        );
        // The polling asks for the chat's messages since that time, in seconds, one chat at a time.
        let targets: Vec<String> = seen.try_iter().collect();
        assert_eq!(targets[0], "/api/status");
        assert_eq!(targets[1], "/api/chats?limit=20");
        assert!(
            targets[2].starts_with(
                "/api/messages?chat_jid=5500000000001%40s.whatsapp.net&limit=10&since=1700000000"
            ),
            "{}",
            targets[2]
        );
    }

    #[test]
    fn orbit_says_no_when_it_cannot_send_and_never_calls_the_bridge_for_it() {
        let provider =
            Provider::new(Kind::Orbit, closed_port(), Some("ignored-token".into())).unwrap();
        // Any network call would be Unreachable: these answers come without one.
        assert_eq!(
            block_on(provider.send("oi", "5500000000001@s.whatsapp.net")),
            Err(WaError::Refused(
                "A ponte do Orbit só lê aqui. Responda pelo Orbit.".into()
            ))
        );
        assert_eq!(
            block_on(provider.mark_read("5500000000001@s.whatsapp.net", Some("M1"))),
            Ok(())
        );
        assert_eq!(
            block_on(provider.register_webhook("http://127.0.0.1:47823/whatsapp", "s")),
            Ok(())
        );
        assert!(block_on(provider.qr()).unwrap().is_none());
        assert!(block_on(provider.group_name("120363000000000001@g.us")).is_none());
        // The bridge is down: that is what the status says.
        assert_eq!(block_on(provider.status()), Err(WaError::Unreachable));
    }

    #[test]
    fn the_personal_bridge_only_ever_gets_a_get() {
        // Nada ouve nesta porta: um GET falharia como Unreachable, e um POST nem chega à rede.
        let Provider::Pessoal { http } = Provider::new(Kind::Pessoal, closed_port(), None).unwrap()
        else {
            panic!()
        };
        // PUT, PATCH e DELETE nunca passam, nem nas duas rotas liberadas ao POST.
        for method in [Method::PUT, Method::PATCH, Method::DELETE] {
            let answer = block_on(http.call(
                method,
                "/api/sends",
                &[],
                Some(json!({"text": "x"})),
                Duration::from_secs(1),
            ));
            assert_eq!(
                answer.unwrap_err(),
                WaError::Refused("A ponte pessoal só lê.".into())
            );
        }
        assert_eq!(
            block_on(http.call(
                Method::GET,
                "/api/status",
                &[],
                None,
                Duration::from_secs(1)
            ))
            .unwrap_err(),
            WaError::Unreachable
        );
        // A exceção da J1.6 é só o POST da rota exata de leitura de mídia: ele chega à rede
        // (porta fechada: Unreachable); nenhuma outra rota, variante do caminho ou outro método.
        let media = block_on(http.call(
            Method::POST,
            MEDIA_CONTENT_PATH,
            &[],
            Some(json!({})),
            Duration::from_secs(1),
        ));
        assert_eq!(media.unwrap_err(), WaError::Unreachable);
        let refused = WaError::Refused("A ponte pessoal só lê.".into());
        for path in [
            "/api/media/download",
            "/api/media/content/",
            "/api/media/content/x",
            "/api/media",
            "/api/sends/",
            "/api/sends/file",
            "/api/sends/abc/confirm",
            "/api/send",
            "/API/sends",
            "//api/sends",
            "/api/sends%2f",
            "/api/sends?x=1",
            "/api/auth/reconnect",
            "/api/admin/request-history",
            "/API/media/content",
            "//api/media/content",
        ] {
            let answer = block_on(http.call(
                Method::POST,
                path,
                &[],
                Some(json!({})),
                Duration::from_secs(1),
            ));
            assert_eq!(answer.unwrap_err(), refused, "{path}");
        }
        let with_query = block_on(http.call(
            Method::POST,
            MEDIA_CONTENT_PATH,
            &[("x", "1".into())],
            Some(json!({})),
            Duration::from_secs(1),
        ));
        assert_eq!(with_query.unwrap_err(), refused);
        // POST /api/sends exato chega à rede (porta fechada: Unreachable); com query, não.
        let sends = block_on(http.call(
            Method::POST,
            SENDS_PATH,
            &[],
            Some(json!({})),
            Duration::from_secs(1),
        ));
        assert_eq!(sends.unwrap_err(), WaError::Unreachable);
        let sends_query = block_on(http.call(
            Method::POST,
            SENDS_PATH,
            &[("x", "1".into())],
            Some(json!({})),
            Duration::from_secs(1),
        ));
        assert_eq!(sends_query.unwrap_err(), refused);
        // Rascunho de envio só existe na ponte pessoal.
        let orbit = Provider::new(Kind::Orbit, closed_port(), None).unwrap();
        assert!(matches!(
            block_on(orbit.create_send_draft("5500000000001@s.whatsapp.net", "oi", "r")),
            Err(WaError::Refused(_))
        ));
        for method in [Method::PUT, Method::PATCH, Method::DELETE] {
            let answer = block_on(http.call(
                method,
                MEDIA_CONTENT_PATH,
                &[],
                Some(json!({})),
                Duration::from_secs(1),
            ));
            assert_eq!(answer.unwrap_err(), refused);
        }
        // O Orbit continua como era: o mesmo POST chegaria à rede (aqui, porta fechada).
        let Provider::Orbit { http } = Provider::new(Kind::Orbit, closed_port(), None).unwrap()
        else {
            panic!()
        };
        assert_eq!(
            block_on(http.call(Method::POST, "/x", &[], None, Duration::from_secs(1))).unwrap_err(),
            WaError::Unreachable
        );
    }

    #[test]
    fn the_self_send_route_is_the_third_post_and_only_that_exact_path() {
        let Provider::Pessoal { http } = Provider::new(Kind::Pessoal, closed_port(), None).unwrap()
        else {
            panic!()
        };
        // Exata e sem query: chega à rede (porta fechada: Unreachable).
        let exact = block_on(http.call(
            Method::POST,
            SELF_SEND_PATH,
            &[],
            Some(json!({})),
            Duration::from_secs(1),
        ));
        assert_eq!(exact.unwrap_err(), WaError::Unreachable);
        let refused = WaError::Refused("A ponte pessoal só lê.".into());
        let with_query = block_on(http.call(
            Method::POST,
            SELF_SEND_PATH,
            &[("x", "1".into())],
            Some(json!({})),
            Duration::from_secs(1),
        ));
        assert_eq!(with_query.unwrap_err(), refused);
        for path in [
            "/api/self-send/",
            "/api/self-send/x",
            "/api/self_send",
            "/API/self-send",
            "//api/self-send",
            "/api/self-send%2f",
            "/api/self-sends",
            "/api/self-send/file",
        ] {
            let answer = block_on(http.call(
                Method::POST,
                path,
                &[],
                Some(json!({})),
                Duration::from_secs(1),
            ));
            assert_eq!(answer.unwrap_err(), refused, "{path}");
        }
        for method in [Method::PUT, Method::PATCH, Method::DELETE] {
            let answer = block_on(http.call(
                method,
                SELF_SEND_PATH,
                &[],
                Some(json!({})),
                Duration::from_secs(1),
            ));
            assert_eq!(answer.unwrap_err(), refused);
        }
        // Só a ponte pessoal envia a si; as outras recusam sem tocar a rede.
        let orbit = Provider::new(Kind::Orbit, closed_port(), None).unwrap();
        assert!(matches!(
            block_on(orbit.send_to_self("5500000000099@s.whatsapp.net", "oi")),
            Err(WaError::Refused(_))
        ));
    }

    /// Uma ponte falsa que guarda o pedido inteiro (linha, cabeçalho e corpo) e responde um JSON.
    fn capturing_bridge(
        status: &'static str,
        body: &'static str,
    ) -> (Url, std::sync::mpsc::Receiver<String>) {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = parse_base(&format!("http://{}", listener.local_addr().unwrap())).unwrap();
        let (seen, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            if let Some(mut conn) = listener.incoming().flatten().next() {
                let mut buf = [0u8; 8192];
                let n = conn.read(&mut buf).unwrap_or(0);
                let _ = seen.send(String::from_utf8_lossy(&buf[..n]).to_string());
                let head = format!("HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len());
                let _ = conn.write_all(head.as_bytes());
                let _ = conn.write_all(body.as_bytes());
            }
        });
        (base, rx)
    }

    #[test]
    fn send_to_self_posts_the_owner_number_and_returns_the_message_id() {
        let (base, rx) = capturing_bridge("200 OK", r#"{"message_id":"WA-1"}"#);
        let provider = Provider::new(Kind::Pessoal, base, None).unwrap();
        let id = block_on(
            provider.send_to_self("5500000000099@s.whatsapp.net", "◆ Lumen: teste sintético"),
        )
        .unwrap();
        assert_eq!(id, "WA-1");
        let request = rx.recv_timeout(Duration::from_secs(5)).unwrap();
        assert!(
            request.starts_with("POST /api/self-send HTTP/1.1"),
            "{request}"
        );
        assert!(
            request.contains(r#""recipient_jid":"5500000000099@s.whatsapp.net""#),
            "{request}"
        );
    }

    #[test]
    fn send_to_self_reports_a_bridge_that_refuses_or_has_no_route() {
        let (base, _rx) = capturing_bridge(
            "403 Forbidden",
            r#"{"error":"recipient is not the account owner"}"#,
        );
        let provider = Provider::new(Kind::Pessoal, base, None).unwrap();
        assert_eq!(
            block_on(provider.send_to_self("5500000000099@s.whatsapp.net", "x")),
            Err(WaError::Refused(
                "recipient is not the account owner".into()
            ))
        );
        let (base, _rx) = capturing_bridge("200 OK", "{}");
        let provider = Provider::new(Kind::Pessoal, base, None).unwrap();
        assert!(matches!(
            block_on(provider.send_to_self("5500000000099@s.whatsapp.net", "x")),
            Err(WaError::Refused(_))
        ));
    }

    const GOWA_DEVICES: &str = r#"{"code":"SUCCESS","results":[{"id":"d1","state":"logged_in","jid":"5500000000002:1@s.whatsapp.net"}]}"#;
    const CHAT: &str = "5500000000001@s.whatsapp.net";

    #[test]
    fn gowa_media_asks_the_download_route_then_reads_the_file_from_the_gateway_itself() {
        // O link do arquivo nomeia outro host: só o caminho vale, e o arquivo vem do gateway configurado.
        let (base, seen) = fake_bridge(
            vec![
                ("/devices", "200 OK", GOWA_DEVICES),
                (
                    "/message/M1/download",
                    "200 OK",
                    r#"{"code":"SUCCESS","results":{"media_type":"audio","file_url":"http://outro-host.example:9/statics/media/x/a.ogg","file_size":8}}"#,
                ),
                ("/statics/media/x/a.ogg", "200 OK", "OggS-bytes"),
            ],
            3,
        );
        let provider = Provider::new(Kind::Gowa, base, None).unwrap();
        let bytes = block_on(provider.media(CHAT, "M1", 1024)).unwrap();
        assert_eq!(bytes, b"OggS-bytes");
        let targets: Vec<String> = seen.try_iter().collect();
        assert_eq!(targets[0], "/devices");
        assert_eq!(
            targets[1],
            "/message/M1/download?phone=5500000000001%40s.whatsapp.net&device_id=d1"
        );
        assert_eq!(targets[2], "/statics/media/x/a.ogg");
    }

    #[test]
    fn gowa_media_refuses_an_answer_without_a_file_under_statics_and_a_file_over_the_ceiling() {
        let (base, _seen) = fake_bridge(
            vec![
                ("/devices", "200 OK", GOWA_DEVICES),
                (
                    "/message/M2/download",
                    "200 OK",
                    r#"{"code":"SUCCESS","results":{"file_path":"../../etc/passwd"}}"#,
                ),
                (
                    "/message/M3/download",
                    "404 Not Found",
                    r#"{"code":"NOT_FOUND"}"#,
                ),
            ],
            3,
        );
        let provider = Provider::new(Kind::Gowa, base, None).unwrap();
        assert!(matches!(
            block_on(provider.media(CHAT, "M2", 1024)),
            Err(WaError::Refused(_))
        ));
        assert_eq!(
            block_on(provider.media(CHAT, "M3", 1024)),
            Err(WaError::Refused("NOT_FOUND".into()))
        );
        // Orbit e OpenWA não leem mídia.
        let orbit = Provider::new(Kind::Orbit, closed_port(), None).unwrap();
        assert!(matches!(
            block_on(orbit.media(CHAT, "M1", 1024)),
            Err(WaError::Refused(_))
        ));
        let openwa = Provider::new(Kind::Openwa, closed_port(), None).unwrap();
        assert!(matches!(
            block_on(openwa.media(CHAT, "M1", 1024)),
            Err(WaError::Refused(_))
        ));
    }

    #[test]
    fn gowa_lists_up_to_100_chats_without_an_age_filter() {
        let (base, seen) = fake_bridge(
            vec![
                ("/devices", "200 OK", GOWA_DEVICES),
                (
                    "/chats",
                    "200 OK",
                    r#"{"code":"SUCCESS","results":{"data":[{"jid":"5500000000001@s.whatsapp.net","name":"Contato Teste","last_message_time":"2020-01-01T10:00:00Z"},{"jid":"120363000000000001@g.us","name":"Grupo Teste","last_message_time":"2019-01-01T10:00:00Z"}]}}"#,
                ),
            ],
            2,
        );
        let provider = Provider::new(Kind::Gowa, base, None).unwrap();
        let chats = block_on(provider.chat_list(500)).unwrap();
        assert_eq!(chats.len(), 2, "conversas de 2019 e 2020 também entram");
        assert_eq!(chats[0].1, "Contato Teste");
        let targets: Vec<String> = seen.try_iter().collect();
        assert_eq!(
            targets[1], "/chats?limit=100&device_id=d1",
            "o teto do GOWA é 100"
        );
        let openwa = Provider::new(Kind::Openwa, closed_port(), None).unwrap();
        assert!(matches!(
            block_on(openwa.chat_list(100)),
            Err(WaError::Refused(_))
        ));
    }

    #[test]
    fn orbit_errors_show_its_error_text_only() {
        let (base, _seen) = fake_bridge(
            vec![(
                "/api/messages",
                "500 Internal Server Error",
                r#"{"error":"query failed","details":"x"}"#,
            )],
            1,
        );
        let provider = Provider::new(Kind::Orbit, base, None).unwrap();
        assert_eq!(
            block_on(provider.messages("5500000000001@s.whatsapp.net", 10, None)),
            Err(WaError::Refused("query failed".into()))
        );
    }

    #[test]
    fn fetch_bounded_caps_concurrency_preserves_order_and_aborts_on_predicate() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use std::sync::Arc;

        // Out-of-order completion still yields original index order and respects cap.
        let in_flight = Arc::new(AtomicUsize::new(0));
        let max_in_flight = Arc::new(AtomicUsize::new(0));
        // Force at least two concurrent tasks to overlap before releasing, regardless of CPU speed.
        let overlap_barrier = Arc::new(tokio::sync::Barrier::new(2));
        let out = block_on(fetch_bounded(
            (0usize..12).collect(),
            BATCH_CONCURRENCY,
            |i| {
                let in_flight = in_flight.clone();
                let max_in_flight = max_in_flight.clone();
                let overlap_barrier = overlap_barrier.clone();
                async move {
                    let cur = in_flight.fetch_add(1, Ordering::SeqCst) + 1;
                    max_in_flight.fetch_max(cur, Ordering::SeqCst);
                    if i < 2 {
                        overlap_barrier.wait().await;
                    } else {
                        tokio::task::yield_now().await;
                    }
                    in_flight.fetch_sub(1, Ordering::SeqCst);
                    if i == 5 {
                        Err(WaError::Refused("skip".into()))
                    } else {
                        Ok(i * 10)
                    }
                }
            },
            |err| matches!(err, WaError::Unreachable),
        ))
        .unwrap();
        let peak = max_in_flight.load(Ordering::SeqCst);
        assert!(peak > 1 && peak <= BATCH_CONCURRENCY, "peak={peak}");
        assert_eq!(out.len(), 12);
        for (i, res) in out.into_iter().enumerate() {
            if i == 5 {
                assert_eq!(res, Err(WaError::Refused("skip".into())));
            } else {
                assert_eq!(res, Ok(i * 10));
            }
        }

        // Aborting error cancels remaining queued work.
        let started = Arc::new(AtomicUsize::new(0));
        let hold = Arc::new(tokio::sync::Notify::new());
        let err = block_on(fetch_bounded(
            (0usize..20).collect(),
            BATCH_CONCURRENCY,
            |i| {
                let started = started.clone();
                let hold = hold.clone();
                async move {
                    started.fetch_add(1, Ordering::SeqCst);
                    if i == 1 {
                        tokio::task::yield_now().await;
                        return Err(WaError::Unreachable);
                    }
                    // Non-aborting tasks stay pending until cancelled by the abort.
                    hold.notified().await;
                    Ok(i)
                }
            },
            |err| matches!(err, WaError::Unreachable),
        ))
        .unwrap_err();
        assert_eq!(err, WaError::Unreachable);
        assert!(
            started.load(Ordering::SeqCst) <= BATCH_CONCURRENCY + 1,
            "started={}",
            started.load(Ordering::SeqCst)
        );
    }

    #[test]
    fn recent_messages_fetches_8_chats_concurrently_with_deterministic_order_and_speedup() {
        let chat_count = 8usize;
        let base_ts = 1_700_000_500i64;
        let chats_json: Vec<String> = (0..chat_count)
            .map(|i| format!(r#"{{"jid":"55000000000{i:02}@s.whatsapp.net","name":"Contato {i}","last_message_time":{}}}"#, base_ts + 100 - i as i64))
            .collect();
        let chats_body = format!(
            r#"{{"chats":[{}],"count":{chat_count}}}"#,
            chats_json.join(",")
        );

        // Every chat returns a message with the SAME timestamp to test stable tie-breaking,
        // and later chats respond faster than earlier chats.
        let (base, stats) = concurrent_fake_bridge(move |method, target| {
            assert_eq!(method, "GET");
            if target.starts_with("/api/chats") {
                return MockReply::Json {
                    status: "200 OK",
                    body: chats_body.clone(),
                    delay: Duration::ZERO,
                };
            }
            if target.starts_with("/api/messages") {
                let jid = target
                    .split("chat_jid=")
                    .nth(1)
                    .and_then(|s| s.split('&').next())
                    .unwrap_or("")
                    .replace("%40", "@");
                let idx: usize = jid.get(11..13).and_then(|s| s.parse().ok()).unwrap_or(0);
                // Reverse delay: chat 0 is slowest (55ms), chat 7 is fastest (20ms).
                let delay = Duration::from_millis(20 + ((chat_count - 1 - idx) * 5) as u64);
                let body = format!(
                    r#"{{"messages":[{{"id":"M{idx}","chat_jid":"{jid}","sender_jid":"{jid}","timestamp":{base_ts},"type":"text","content_text":"oi {idx}","is_from_me":false}}],"count":1}}"#
                );
                return MockReply::Json {
                    status: "200 OK",
                    body,
                    delay,
                };
            }
            MockReply::Json {
                status: "404 Not Found",
                body: r#"{"error":"not found"}"#.into(),
                delay: Duration::ZERO,
            }
        });

        let provider = Provider::new(Kind::Orbit, base.clone(), None).unwrap();
        let started = std::time::Instant::now();
        let msgs = block_on(provider.recent_messages((base_ts - 10) * 1000, None)).unwrap();
        let elapsed = started.elapsed();

        let peak = stats.max_in_flight();
        assert!(
            peak > 1 && peak <= BATCH_CONCURRENCY,
            "expected 1 < peak <= {BATCH_CONCURRENCY}, got {peak}"
        );
        assert_eq!(stats.message_requests(), chat_count);
        // Sequential sum of delays is 20+25+30+35+40+45+50+55 = 300ms.
        assert!(
            elapsed < Duration::from_millis(220),
            "expected concurrent speedup, elapsed={elapsed:?}"
        );
        // Equal-timestamp tie-breaking must match original chat index order M0..M7.
        let ids: Vec<&str> = msgs.iter().map(|m| m.id.as_str()).collect();
        assert_eq!(ids, ["M0", "M1", "M2", "M3", "M4", "M5", "M6", "M7"]);

        // Pessoal uses the same bounded path and keeps GET-only enforcement.
        let pessoal = Provider::new(Kind::Pessoal, base, None).unwrap();
        let pessoal_msgs = block_on(pessoal.recent_messages((base_ts - 10) * 1000, None)).unwrap();
        let pessoal_ids: Vec<&str> = pessoal_msgs.iter().map(|m| m.id.as_str()).collect();
        assert_eq!(
            pessoal_ids,
            ["M0", "M1", "M2", "M3", "M4", "M5", "M6", "M7"]
        );
    }

    #[test]
    fn recent_messages_gowa_runs_bounded_concurrent_batch_and_preserves_group_names() {
        let chat_count = 8usize;
        let chats_json: Vec<String> = (0..chat_count)
            .map(|i| format!(r#"{{"jid":"1203630000000000{i:02}@g.us","name":"Grupo {i}","last_message_time":"2026-01-02T10:00:00Z"}}"#))
            .collect();
        let chats_body = format!(
            r#"{{"code":"SUCCESS","results":{{"data":[{}]}}}}"#,
            chats_json.join(",")
        );

        let (base, stats) = concurrent_fake_bridge(move |_method, target| {
            if target.starts_with("/devices") {
                return MockReply::Json {
                    status: "200 OK",
                    body: GOWA_DEVICES.into(),
                    delay: Duration::ZERO,
                };
            }
            if target.starts_with("/chats") {
                return MockReply::Json {
                    status: "200 OK",
                    body: chats_body.clone(),
                    delay: Duration::ZERO,
                };
            }
            if target.starts_with("/chat/") && target.contains("/messages") {
                let jid = target
                    .trim_start_matches("/chat/")
                    .split("/messages")
                    .next()
                    .unwrap_or("");
                let idx: usize = jid.get(16..18).and_then(|s| s.parse().ok()).unwrap_or(0);
                let delay = Duration::from_millis(20 + ((chat_count - 1 - idx) * 5) as u64);
                let body = format!(
                    r#"{{"code":"SUCCESS","results":{{"data":[{{"id":"G{idx}","chat_jid":"{jid}","sender_jid":"5500000000001@s.whatsapp.net","timestamp":"2026-01-02T09:00:00Z","content":"msg {idx}","is_from_me":false}}]}}}}"#
                );
                return MockReply::Json {
                    status: "200 OK",
                    body,
                    delay,
                };
            }
            MockReply::Json {
                status: "404 Not Found",
                body: r#"{"code":"NOT_FOUND"}"#.into(),
                delay: Duration::ZERO,
            }
        });

        let provider = Provider::new(Kind::Gowa, base, None).unwrap();
        let since_ms = 1_767_225_600_000; // 2026-01-01T00:00:00Z
        let msgs = block_on(provider.recent_messages(since_ms, None)).unwrap();

        let peak = stats.max_in_flight();
        assert!(peak > 1 && peak <= BATCH_CONCURRENCY, "peak={peak}");
        let ids: Vec<&str> = msgs.iter().map(|m| m.id.as_str()).collect();
        assert_eq!(ids, ["G0", "G1", "G2", "G3", "G4", "G5", "G6", "G7"]);
        assert_eq!(msgs[0].chat_name.as_deref(), Some("Grupo 0"));
        assert_eq!(msgs[7].chat_name.as_deref(), Some("Grupo 7"));
    }

    #[test]
    fn recent_messages_propagates_gateway_errors() {
        let base_ts = 1_700_000_500i64;
        let chats_json: Vec<String> = (0..8)
            .map(|i| format!(r#"{{"jid":"55000000000{i:02}@s.whatsapp.net","name":"Contato {i}","last_message_time":{}}}"#, base_ts + 100 - i as i64))
            .collect();
        let chats_body = format!(r#"{{"chats":[{}],"count":8}}"#, chats_json.join(","));

        let (base, stats) = concurrent_fake_bridge(move |_method, target| {
            if target.starts_with("/api/chats") {
                return MockReply::Json {
                    status: "200 OK",
                    body: chats_body.clone(),
                    delay: Duration::ZERO,
                };
            }
            if target.contains("5500000000001") {
                return MockReply::Json {
                    status: "500 Internal Server Error",
                    body: r#"{"error":"boom"}"#.into(),
                    delay: Duration::from_millis(5),
                };
            }
            MockReply::Json {
                status: "200 OK",
                body: r#"{"messages":[],"count":0}"#.into(),
                delay: Duration::from_millis(60),
            }
        });

        let provider = Provider::new(Kind::Orbit, base, None).unwrap();
        let err = block_on(provider.recent_messages((base_ts - 10) * 1000, None)).unwrap_err();
        assert_eq!(err, WaError::Refused("boom".into()));
        assert!(
            stats.message_requests() < 8,
            "expected remaining queued chats to be cancelled, got {}",
            stats.message_requests()
        );
    }

    #[test]
    fn avatar_distinguishes_missing_and_transient_outcomes() {
        let (base, _stats) = concurrent_fake_bridge(|_method, target| {
            if target.starts_with("/devices") {
                return MockReply::Json {
                    status: "200 OK",
                    body: GOWA_DEVICES.into(),
                    delay: Duration::ZERO,
                };
            }
            if target.contains("no-url") {
                return MockReply::Json {
                    status: "200 OK",
                    body: r#"{"code":"SUCCESS","results":{"url":""}}"#.into(),
                    delay: Duration::ZERO,
                };
            }
            if target.contains("not-found") {
                return MockReply::Json {
                    status: "404 Not Found",
                    body: r#"{"code":"NOT_FOUND"}"#.into(),
                    delay: Duration::ZERO,
                };
            }
            if target.contains("server-err") {
                return MockReply::Json {
                    status: "500 Internal Server Error",
                    body: r#"{"code":"INTERNAL_SERVER_ERROR"}"#.into(),
                    delay: Duration::ZERO,
                };
            }
            MockReply::DropConnection {
                delay: Duration::ZERO,
            }
        });

        let orbit = Provider::new(Kind::Orbit, base.clone(), None).unwrap();
        assert_eq!(
            block_on(orbit.avatar("5500000000001@s.whatsapp.net")),
            AvatarFetch::Missing
        );

        let gowa = Provider::new(Kind::Gowa, base, None).unwrap();
        assert_eq!(block_on(gowa.avatar("no-url")), AvatarFetch::Missing);
        assert_eq!(block_on(gowa.avatar("not-found")), AvatarFetch::Missing);
        assert_eq!(block_on(gowa.avatar("server-err")), AvatarFetch::Transient);
        assert_eq!(block_on(gowa.avatar("dropped")), AvatarFetch::Transient);
    }

    #[test]
    fn fetch_avatar_url_reuses_shared_client_and_classifies_http_outcomes() {
        use std::io::{Read, Write};

        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            for mut conn in listener.incoming().flatten() {
                let mut buf = [0u8; 4096];
                let n = conn.read(&mut buf).unwrap_or(0);
                if n == 0 {
                    continue;
                }
                let head = String::from_utf8_lossy(&buf[..n]);
                let target = head
                    .lines()
                    .next()
                    .and_then(|l| l.split_whitespace().nth(1))
                    .unwrap_or("/");
                match target {
                    "/ok" => {
                        let body = b"\x89PNG\r\n\x1a\navatar";
                        let hdr = format!(
                            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                            body.len()
                        );
                        let _ = conn.write_all(hdr.as_bytes());
                        let _ = conn.write_all(body);
                    }
                    "/missing" => {
                        let _ = conn.write_all(
                            b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                        );
                    }
                    "/gone" => {
                        let _ = conn.write_all(
                            b"HTTP/1.1 410 Gone\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                        );
                    }
                    "/redirect" => {
                        let _ = conn.write_all(
                            b"HTTP/1.1 302 Found\r\nLocation: /ok\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                        );
                    }
                    _ => {
                        let _ = conn.write_all(
                            b"HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                        );
                    }
                }
            }
        });

        let url = |p: &str| Url::parse(&format!("http://{addr}{p}")).unwrap();
        assert_eq!(
            block_on(fetch_avatar_url(&AVATAR_CLIENT, url("/ok"))),
            AvatarFetch::Found(b"\x89PNG\r\n\x1a\navatar".to_vec())
        );
        assert_eq!(
            block_on(fetch_avatar_url(&AVATAR_CLIENT, url("/missing"))),
            AvatarFetch::Missing
        );
        assert_eq!(
            block_on(fetch_avatar_url(&AVATAR_CLIENT, url("/gone"))),
            AvatarFetch::Missing
        );
        assert_eq!(
            block_on(fetch_avatar_url(&AVATAR_CLIENT, url("/redirect"))),
            AvatarFetch::Transient
        );
        assert_eq!(
            block_on(fetch_avatar_url(&AVATAR_CLIENT, url("/error"))),
            AvatarFetch::Transient
        );
    }
}
