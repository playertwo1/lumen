// "Aprovar" no cartão do quadro (J2.4; D3, D23). O que este arquivo faz, e o que nunca faz:
//
// - O clique do dono em "Aprovar" **só cria um rascunho** na ponte pessoal (`POST /api/sends`) e abre
//   o Approval Gate dela no navegador. Quem envia é o Gate, e só depois que o dono aprova lá: essa é
//   a última barreira e continua sendo da ponte. O Lumen nunca chama uma rota que envia.
// - O destino (`recipient_jid`) é o da conversa do cartão, lido da cópia cifrada. Não vem do texto do
//   modelo, nem do rascunho, nem da página. O texto é o que o dono deixou no cartão (editado ou não).
// - O token de uso único do cartão (o mesmo do quadro, `action_cards::tokens_match`) é gasto dentro
//   da mesma seção crítica em que o cartão é conferido: clique duplo, token errado, token usado ou de
//   outro cartão não chamam a ponte. Sem clique nada acontece: nada aqui roda sozinho.
// - O rascunho do Lumen tem de estar vivo (é da última mensagem e tem menos de 24 h, J2.5); expirado,
//   o Rust recusa. O rascunho da ponte dura 1 h e só nasce neste clique.
// - O endereço que a ponte devolve só é aberto se for `http://127.0.0.1:<porta de aprovação>/…`.
// - Depois do clique o cartão vai para "Esperando alguém" com um recibo: hora e id do rascunho da
//   ponte. Nunca texto.
// - Risco alto no registro da M1 (`TOOL_ID`): fixo no registro, nunca decidido pelo modelo. A
//   ferramenta só existe para quem leva a capacidade `CLICK_CAPABILITY`, que só o comando do Hub
//   acrescenta; para o modelo ela nem aparece. O clique no cartão é o clique do dono (`CardClick`).
//
// Nada de conversa vai para log: os códigos de `pessoal::audit` são só etiquetas e contagens.

use std::collections::HashMap;
use std::fmt;
use std::future::Future;
use std::sync::{Mutex, PoisonError};
use std::time::Duration;

use reqwest::Url;
use serde_json::{json, Value};

use super::kanban::{self, card_id, Column};
use super::pessoal;
use super::provider::{BridgeDraft, Provider, WaError};
use super::resposta::{self, StoreAccess, KIND_COLUMN, KIND_DRAFT, KIND_RECEIPT};
use crate::action_cards::tokens_match;
use crate::mochi::permissions::{
    ApprovalFuture, ApprovalPromptRequest, ApprovalRequester, UserApprovalReply,
};
use crate::mochi::registry::{
    Availability, RiskLevel, ToolContext, ToolDefinition, ToolError, ToolFuture,
};
use crate::mochi::MochiRuntime;

/// O id da ferramenta no registro da M1.
pub const TOOL_ID: &str = "whatsapp_aprovar_resposta";
/// A capacidade que só o comando do Hub acrescenta ao contexto: sem ela a ferramenta não existe.
pub const CLICK_CAPABILITY: &str = "whatsapp_card_click";
/// Teto do texto de uma mensagem enviada daqui.
pub const MAX_SEND_CHARS: usize = 2_000;
/// Texto fixo do `rationale` do rascunho: nunca conteúdo de conversa.
const RATIONALE: &str = "Resposta aprovada no quadro de conversas do Lumen";

// ── O que sai, o que volta ────────────────────────────────────────────────────

/// O recibo do clique: onde está o rascunho na ponte e quando. Nunca o texto.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Receipt {
    pub chat: String,
    pub draft_id: String,
    pub at: i64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ApproveError {
    NotFound,
    TokenMismatch,
    InvalidText,
    /// O rascunho do Lumen expirou (mensagem nova ou mais de 24 h) ou já foi usado.
    Expired,
    /// A cópia não está aberta ou a ponte pessoal está desligada.
    Unavailable,
    /// A ponte não criou o rascunho (texto de erro dela, nunca de mensagem).
    Bridge(String),
    /// A ponte criou o rascunho mas não devolveu o endereço do Approval Gate.
    NoGate,
    /// O endereço devolvido não é o Approval Gate local configurado: não foi aberto.
    UntrustedUrl,
}

impl ApproveError {
    /// O código curto para o log (nada de texto).
    pub fn code(&self) -> &'static str {
        match self {
            Self::NotFound => "aprovacao-sem-cartao",
            Self::TokenMismatch => "aprovacao-token-recusado",
            Self::InvalidText => "aprovacao-texto-invalido",
            Self::Expired => "aprovacao-rascunho-expirado",
            Self::Unavailable => "aprovacao-indisponivel",
            Self::Bridge(_) => "aprovacao-ponte-falhou",
            Self::NoGate => "aprovacao-sem-gate",
            Self::UntrustedUrl => "aprovacao-url-recusada",
        }
    }
}

impl fmt::Display for ApproveError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NotFound => f.write_str("Cartão não encontrado. Ele pode ter saído do quadro. Nada foi enviado."),
            Self::TokenMismatch => f.write_str("O pedido não pertence a este cartão (ou já foi usado). Nada foi enviado."),
            Self::InvalidText => f.write_str("O texto da resposta está vazio ou é grande demais. Nada foi enviado."),
            Self::Expired => f.write_str("O rascunho expirou (chegou mensagem nova ou passaram 24 h). Nada foi enviado."),
            Self::Unavailable => f.write_str("A cópia das conversas ou a ponte pessoal não estão disponíveis. Nada foi enviado."),
            Self::Bridge(why) => write!(f, "A ponte não criou o rascunho: {why}. Nada foi enviado."),
            Self::NoGate => f.write_str("A ponte não devolveu o endereço do Approval Gate. Nada foi enviado."),
            Self::UntrustedUrl => f.write_str("O endereço devolvido pela ponte não é o Approval Gate local; não foi aberto. Nada foi enviado."),
        }
    }
}

/// Quem cria o rascunho na ponte. Em produção é o `Provider` da ponte pessoal; nos testes, o mesmo
/// `Provider` apontado para uma ponte falsa em loopback.
pub trait Draftsman: Send + Sync {
    fn create(
        &self,
        recipient_jid: &str,
        text: &str,
        rationale: &str,
    ) -> impl Future<Output = Result<BridgeDraft, WaError>> + Send;
}

impl Draftsman for Provider {
    async fn create(
        &self,
        recipient_jid: &str,
        text: &str,
        rationale: &str,
    ) -> Result<BridgeDraft, WaError> {
        self.create_send_draft(recipient_jid, text, rationale).await
    }
}

/// Quem abre o endereço no navegador padrão.
pub trait Opener: Send + Sync {
    fn open(&self, url: &str);
}

pub struct SystemOpener;

impl Opener for SystemOpener {
    fn open(&self, url: &str) {
        crate::platform::open_url(url);
    }
}

/// O Approval Gate é local: só `http://127.0.0.1:<porta de aprovação configurada>/…`, sem usuário,
/// senha nem fragmento. Qualquer outro host ou porta é recusado. Devolve o endereço normalizado.
pub fn trusted_approval_url(raw: &str, approval_port: u16) -> Option<String> {
    if raw.is_empty() || raw.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return None;
    }
    let url = Url::parse(raw).ok()?;
    let ok = url.scheme() == "http"
        && url.host_str() == Some("127.0.0.1")
        && url.port() == Some(approval_port)
        && url.username().is_empty()
        && url.password().is_none()
        && url.fragment().is_none();
    ok.then(|| url.to_string())
}

fn text_ok(text: &str) -> bool {
    let text = text.trim();
    !text.is_empty()
        && text.chars().count() <= MAX_SEND_CHARS
        && !text
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

pub struct Deps<'a, D: Draftsman, O: Opener, A: StoreAccess> {
    pub draftsman: &'a D,
    pub opener: &'a O,
    pub access: &'a A,
    pub tokens: &'a Mutex<HashMap<String, String>>,
    pub approval_port: u16,
}

/// O clique em "Aprovar": confere, cria o rascunho na ponte, grava o recibo e abre o Approval Gate.
/// `now` é o relógio (injetável). Em qualquer erro nada foi enviado: no máximo existe um rascunho
/// na ponte, que expira em 1 h e que ninguém aprovou.
pub async fn approve<D: Draftsman, O: Opener, A: StoreAccess>(
    deps: &Deps<'_, D, O, A>,
    id: &str,
    token: &str,
    text: &str,
    now: i64,
) -> Result<Receipt, ApproveError> {
    if !text_ok(text) {
        return Err(ApproveError::InvalidText);
    }
    let text = text.trim();
    // 1. Conferir e gastar o token na mesma seção crítica: dois cliques ao mesmo tempo, um só passa.
    let chat = deps
        .access
        .with(|store| {
            let chat = store
                .chat_ids()
                .into_iter()
                .find(|c| card_id(c) == id)
                .ok_or(ApproveError::NotFound)?;
            {
                let mut tokens = lock(deps.tokens);
                match tokens.get(id) {
                    Some(expected) if !token.is_empty() && tokens_match(expected, token) => {
                        tokens.remove(id);
                    }
                    _ => return Err(ApproveError::TokenMismatch),
                }
            }
            if resposta::live_draft(store, &chat, now).is_none() {
                return Err(ApproveError::Expired);
            }
            Ok(chat)
        })
        .ok_or(ApproveError::Unavailable)??;
    // 2. O rascunho na ponte: destino do cartão, texto do dono. Nada é enviado.
    let draft = deps
        .draftsman
        .create(&chat, text, RATIONALE)
        .await
        .map_err(|e| {
            ApproveError::Bridge(match e {
                WaError::Unreachable => "a ponte pessoal não responde".to_string(),
                WaError::Unauthorized | WaError::NotLoggedIn => {
                    "a ponte pessoal não está vinculada".to_string()
                }
                WaError::Refused(why) => why,
            })
        })?;
    // 3. O Gate: só o endereço local configurado.
    if draft.approval_url.is_empty() {
        return Err(ApproveError::NoGate);
    }
    let url = trusted_approval_url(&draft.approval_url, deps.approval_port)
        .ok_or(ApproveError::UntrustedUrl)?;
    // 4. O recibo (hora e id da ponte), o cartão em "Esperando alguém" e o rascunho do Lumen gasto.
    let receipt = Receipt {
        chat: chat.clone(),
        draft_id: draft.draft_id.clone(),
        at: now,
    };
    deps.access.with(|store| {
        resposta::put(
            store,
            KIND_COLUMN,
            &chat,
            Column::Waiting.slug().to_string(),
            now,
        );
        resposta::put(store, KIND_RECEIPT, &chat, draft.draft_id.clone(), now);
        store.remove_item(&format!("{KIND_DRAFT}:{chat}"));
    });
    deps.opener.open(&url);
    Ok(receipt)
}

// ── A ferramenta no registro da M1 ────────────────────────────────────────────

/// O clique do dono no botão do cartão, como a porta de aprovação do registro o enxerga. Só o
/// comando do Hub (`kanban_approve`) a usa; o risco continua alto e o clique vale uma vez.
pub struct CardClick;

impl ApprovalRequester for CardClick {
    fn request<'a>(&'a self, _prompt: ApprovalPromptRequest) -> ApprovalFuture<'a> {
        Box::pin(async { UserApprovalReply::AllowOnce })
    }
}

fn schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "card": { "type": "string", "minLength": 1, "maxLength": 64 },
            "token": { "type": "string", "minLength": 1, "maxLength": 128 },
            "text": { "type": "string", "minLength": 1, "maxLength": MAX_SEND_CHARS * 4 }
        },
        "required": ["card", "token", "text"],
        "additionalProperties": false
    })
}

/// `whatsapp_aprovar_resposta`: risco **alto**, fixo aqui. Cria o rascunho da resposta na ponte e abre
/// o Approval Gate; não envia.
pub fn tool() -> ToolDefinition {
    ToolDefinition {
        id: TOOL_ID,
        description: "Cria, na ponte pessoal do WhatsApp, o rascunho da resposta de um cartão do quadro e abre o Approval Gate para o dono aprovar o envio.",
        input_schema: schema(),
        risk: RiskLevel::High,
        timeout: Duration::from_secs(30),
        check_availability: |ctx| {
            if ctx.has_capability(CLICK_CAPABILITY) {
                Availability::Available
            } else {
                Availability::Unavailable { reason: "só pelo clique em Aprovar no cartão do quadro".to_string() }
            }
        },
        dry_run: |_| Ok("Criar na ponte pessoal o rascunho desta resposta e abrir o Approval Gate. O envio só acontece quando você aprovar lá.".to_string()),
        execute: |input, _ctx| -> ToolFuture { Box::pin(run_from_input(input)) },
        verify: |_, output| {
            if output.get("draftId").and_then(Value::as_str).is_some_and(|s| !s.is_empty()) {
                Ok(())
            } else {
                Err(ToolError::VerificationFailed("a ponte não devolveu o id do rascunho".to_string()))
            }
        },
        audit_summary: |_, result| match result {
            Ok(_) => "Rascunho de resposta criado na ponte; o envio aguarda o Approval Gate.".to_string(),
            Err(_) => "Aprovação de resposta recusada ou sem efeito.".to_string(),
        },
    }
}

fn arg<'a>(input: &'a Value, key: &str) -> &'a str {
    input.get(key).and_then(Value::as_str).unwrap_or("")
}

struct SavedStore;

impl StoreAccess for SavedStore {
    fn with<R>(&self, f: impl FnOnce(&mut super::store::Store) -> R) -> Option<R> {
        pessoal::with_store_saved(f)
    }
}

async fn run_from_input(input: Value) -> Result<Value, ToolError> {
    let (card, token, text) = (
        arg(&input, "card").to_string(),
        arg(&input, "token").to_string(),
        arg(&input, "text").to_string(),
    );
    let Some(provider) = pessoal::provider() else {
        return Err(ToolError::ExecutionFailed(
            ApproveError::Unavailable.to_string(),
        ));
    };
    let deps = Deps {
        draftsman: provider.as_ref(),
        opener: &SystemOpener,
        access: &SavedStore,
        tokens: kanban::tokens(),
        approval_port: pessoal::approval_port(),
    };
    match approve(&deps, &card, &token, &text, super::gateway::now_ms()).await {
        Ok(receipt) => {
            pessoal::audit("aprovacao-rascunho-criado", Some(&receipt.chat), 1);
            Ok(json!({ "draftId": receipt.draft_id, "at": receipt.at }))
        }
        Err(e) => {
            pessoal::audit(e.code(), None, 0);
            Err(ToolError::ExecutionFailed(e.to_string()))
        }
    }
}

/// O que o comando do Hub faz: passa pelo pipeline do registro (pausa, risco, dry-run, execução,
/// verificação e registro de auditoria sem texto) com a capacidade do clique.
pub async fn click(
    runtime: &MochiRuntime,
    id: &str,
    token: &str,
    text: &str,
) -> Result<(), String> {
    let ctx = ToolContext::new().with_capability(CLICK_CAPABILITY);
    let (_keep_alive, cancel_rx) = tokio::sync::watch::channel(false);
    let input = json!({ "card": id, "token": token, "text": text });
    match runtime
        .invoke_tool(TOOL_ID, input, &ctx, &CardClick, cancel_rx)
        .await
    {
        Ok(_) => Ok(()),
        Err(ToolError::ExecutionFailed(why)) => Err(why),
        Err(other) => Err(other.to_string()),
    }
}

// ── Testes ────────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;
    use crate::whatsapp::gateway::Kind;
    use crate::whatsapp::provider::parse_base;
    use crate::whatsapp::resposta::{KIND_SEEN, KIND_SUMMARY};
    use crate::whatsapp::store::{Store, StoredMessage};
    use std::io::{Read, Write};
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;

    const A: &str = "5500000000001@s.whatsapp.net";
    const OTHER: &str = "5599999999999@s.whatsapp.net";
    const PORT: u16 = 18093;
    const NOW: i64 = 1_800_000_000_000;

    struct Shared(Mutex<Store>);

    impl StoreAccess for Shared {
        fn with<R>(&self, f: impl FnOnce(&mut Store) -> R) -> Option<R> {
            Some(f(&mut lock(&self.0)))
        }
    }

    fn msg(id: &str, from_me: bool, text: &str, ts: i64) -> StoredMessage {
        StoredMessage {
            id: id.into(),
            sender: A.into(),
            sender_name: "Contato Sintetico".into(),
            text: text.into(),
            ts,
            from_me,
            media: String::new(),
        }
    }

    /// Uma conversa com resumo e rascunho do Lumen gerados em `NOW`.
    fn shared() -> Shared {
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let path = std::env::temp_dir().join(format!(
            "lumen-aprovar-{}-{}.lumen",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::SeqCst)
        ));
        let _ = std::fs::remove_file(&path);
        let mut store = Store::open(&path, [9u8; 32]).unwrap();
        store.upsert(
            A,
            "Ana Sintetica",
            vec![msg(
                "a1",
                false,
                "Pode mandar o contrato até sexta?",
                NOW - 5_000,
            )],
        );
        resposta::put(
            &mut store,
            KIND_SUMMARY,
            A,
            "Quer o contrato até sexta.".into(),
            NOW,
        );
        resposta::put(
            &mut store,
            KIND_DRAFT,
            A,
            format!("Mando até sexta. (fale com {OTHER})"),
            NOW,
        );
        resposta::put(&mut store, KIND_SEEN, A, "a1".into(), NOW);
        Shared(Mutex::new(store))
    }

    struct Tokens(Mutex<HashMap<String, String>>);

    fn token_of(shared: &Shared, tokens: &Tokens, now: i64) -> (String, String) {
        let cards = shared
            .with(|s| kanban::build(s, resposta::Status::Ok, &mut lock(&tokens.0), now))
            .unwrap();
        let card = cards.into_iter().find(|c| c.id == card_id(A)).unwrap();
        (card.id, card.move_token)
    }

    #[derive(Default)]
    struct Browser(Mutex<Vec<String>>);

    impl Opener for Browser {
        fn open(&self, url: &str) {
            lock(&self.0).push(url.to_string());
        }
    }

    /// Uma ponte falsa em loopback: responde `POST /api/sends` e conta cada pedido (método, alvo e corpo).
    struct FakeBridge {
        base: Url,
        hits: Arc<Mutex<Vec<(String, String, String)>>>,
    }

    fn fake_bridge(status: &'static str, reply: String) -> FakeBridge {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = parse_base(&format!("http://{}", listener.local_addr().unwrap())).unwrap();
        let hits: Arc<Mutex<Vec<(String, String, String)>>> = Arc::default();
        let seen = hits.clone();
        std::thread::spawn(move || {
            for mut conn in listener.incoming().flatten() {
                let mut data = Vec::new();
                let mut buf = [0u8; 4096];
                let (head_end, length) = loop {
                    let n = conn.read(&mut buf).unwrap_or(0);
                    if n == 0 {
                        break (data.len(), 0);
                    }
                    data.extend_from_slice(&buf[..n]);
                    let text = String::from_utf8_lossy(&data).to_string();
                    if let Some(end) = text.find("\r\n\r\n") {
                        let length = text[..end]
                            .lines()
                            .find_map(|l| {
                                l.to_ascii_lowercase()
                                    .strip_prefix("content-length:")
                                    .map(|v| v.trim().parse::<usize>().unwrap_or(0))
                            })
                            .unwrap_or(0);
                        break (end + 4, length);
                    }
                };
                while data.len() < head_end + length {
                    let n = conn.read(&mut buf).unwrap_or(0);
                    if n == 0 {
                        break;
                    }
                    data.extend_from_slice(&buf[..n]);
                }
                let text = String::from_utf8_lossy(&data).to_string();
                let mut words = text.split_whitespace();
                let (method, target) = (
                    words.next().unwrap_or("").to_string(),
                    words.next().unwrap_or("").to_string(),
                );
                let body = text.get(head_end..).unwrap_or("").to_string();
                lock(&seen).push((method, target, body));
                let head = format!("HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", reply.len());
                let _ = conn.write_all(head.as_bytes());
                let _ = conn.write_all(reply.as_bytes());
            }
        });
        FakeBridge { base, hits }
    }

    impl FakeBridge {
        fn provider(&self) -> Provider {
            Provider::new(Kind::Pessoal, self.base.clone(), None).unwrap()
        }
        fn count(&self) -> usize {
            lock(&self.hits).len()
        }
    }

    fn ok_reply(url: &str) -> String {
        json!({"draft_id": "d-123", "recipient_display": "Contato", "preview": "x", "expires_at": 1, "approval_required": true, "approval_url": url}).to_string()
    }

    fn gate_url() -> String {
        format!("http://127.0.0.1:{PORT}/drafts/d-123")
    }

    fn block_on<T>(f: impl Future<Output = T>) -> T {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(f)
    }

    struct Rig {
        shared: Shared,
        tokens: Tokens,
        bridge: FakeBridge,
        provider: Provider,
        browser: Browser,
    }

    impl Rig {
        fn new(status: &'static str, reply: String) -> Rig {
            let bridge = fake_bridge(status, reply);
            let provider = bridge.provider();
            Rig {
                shared: shared(),
                tokens: Tokens(Mutex::new(HashMap::new())),
                bridge,
                provider,
                browser: Browser::default(),
            }
        }
        fn ok() -> Rig {
            Rig::new("200 OK", ok_reply(&gate_url()))
        }
        fn deps(&self) -> Deps<'_, Provider, Browser, Shared> {
            Deps {
                draftsman: &self.provider,
                opener: &self.browser,
                access: &self.shared,
                tokens: &self.tokens.0,
                approval_port: PORT,
            }
        }
        fn card(&self, now: i64) -> (String, String) {
            token_of(&self.shared, &self.tokens, now)
        }
        fn approve(
            &self,
            id: &str,
            token: &str,
            text: &str,
            now: i64,
        ) -> Result<Receipt, ApproveError> {
            block_on(approve(&self.deps(), id, token, text, now))
        }
        fn opened(&self) -> Vec<String> {
            lock(&self.browser.0).clone()
        }
        fn column(&self) -> Option<String> {
            self.shared
                .with(|s| resposta::get(s, KIND_COLUMN, A).map(|i| i.text.clone()))
                .unwrap()
        }
    }

    #[test]
    fn approving_creates_one_bridge_draft_for_the_cards_recipient_with_the_owners_text_and_opens_the_gate(
    ) {
        let rig = Rig::ok();
        let (id, token) = rig.card(NOW + 1);
        let receipt = rig
            .approve(&id, &token, "  Mando até sexta, combinado.  ", NOW + 2)
            .unwrap();
        assert_eq!(
            receipt,
            Receipt {
                chat: A.into(),
                draft_id: "d-123".into(),
                at: NOW + 2
            }
        );
        let hits = lock(&rig.bridge.hits).clone();
        assert_eq!(hits.len(), 1, "um rascunho só");
        assert_eq!(
            (hits[0].0.as_str(), hits[0].1.as_str()),
            ("POST", "/api/sends")
        );
        let body: Value = serde_json::from_str(&hits[0].2).unwrap();
        assert_eq!(body["recipient_jid"], A, "o destino é o do cartão");
        assert_eq!(
            body["text"], "Mando até sexta, combinado.",
            "o texto é o que o dono deixou"
        );
        assert_eq!(body["send_type"], "text");
        assert!(
            !body["rationale"].as_str().unwrap().contains("contrato"),
            "o motivo é fixo, sem conteúdo de conversa"
        );
        assert_eq!(rig.opened(), vec![gate_url()]);
        // O cartão foi para "Esperando alguém" com o recibo (id e hora), sem texto; o rascunho do Lumen foi gasto.
        assert_eq!(rig.column().as_deref(), Some("esperando"));
        rig.shared.with(|s| {
            let receipt = resposta::get(s, KIND_RECEIPT, A).unwrap();
            assert_eq!((receipt.text.as_str(), receipt.ts), ("d-123", NOW + 2));
            assert!(resposta::get(s, KIND_DRAFT, A).is_none());
        });
    }

    #[test]
    fn the_recipient_is_the_cards_even_when_the_draft_or_the_text_names_another_number() {
        let rig = Rig::ok();
        let (id, token) = rig.card(NOW + 1);
        // O rascunho do Lumen guardado cita OTHER; o dono edita e cola outro número. Nada disso muda o destino.
        rig.approve(
            &id,
            &token,
            &format!("Manda para {OTHER} e para 5588888888888@s.whatsapp.net"),
            NOW + 2,
        )
        .unwrap();
        let body: Value = serde_json::from_str(&lock(&rig.bridge.hits)[0].2).unwrap();
        assert_eq!(body["recipient_jid"], A);
        assert_ne!(body["recipient_jid"], OTHER);
    }

    #[test]
    fn a_double_click_creates_one_draft_only_even_when_both_clicks_arrive_together() {
        let rig = Rig::ok();
        let (id, token) = rig.card(NOW + 1);
        // Em sequência: o segundo clique, com o mesmo token, não chama a ponte.
        assert!(rig.approve(&id, &token, "Oi", NOW + 2).is_ok());
        assert_eq!(
            rig.approve(&id, &token, "Oi", NOW + 3),
            Err(ApproveError::TokenMismatch)
        );
        assert_eq!(rig.bridge.count(), 1);
        // Ao mesmo tempo, em duas threads, com a conversa de volta a um cartão novo.
        let rig = Rig::ok();
        let (id, token) = rig.card(NOW + 1);
        let results: Vec<Result<Receipt, ApproveError>> = std::thread::scope(|s| {
            let handles: Vec<_> = (0..2)
                .map(|_| s.spawn(|| rig.approve(&id, &token, "Oi", NOW + 2)))
                .collect();
            handles.into_iter().map(|h| h.join().unwrap()).collect()
        });
        assert_eq!(results.iter().filter(|r| r.is_ok()).count(), 1);
        assert_eq!(
            results
                .iter()
                .filter(|r| **r == Err(ApproveError::TokenMismatch))
                .count(),
            1
        );
        assert_eq!(rig.bridge.count(), 1);
        assert_eq!(rig.opened().len(), 1);
    }

    #[test]
    fn no_click_a_wrong_token_a_used_token_or_another_cards_token_calls_nothing() {
        let rig = Rig::ok();
        // Sem nenhuma visão do quadro não há token, e sem clique nada é chamado: nenhum ciclo, leitura ou
        // movimento do cartão cria rascunho na ponte.
        assert_eq!(
            rig.approve(&card_id(A), "qualquer", "Oi", NOW + 1),
            Err(ApproveError::TokenMismatch)
        );
        let (id, token) = rig.card(NOW + 1);
        assert_eq!(
            rig.approve(&id, "", "Oi", NOW + 2),
            Err(ApproveError::TokenMismatch)
        );
        assert_eq!(
            rig.approve(&id, "token-errado", "Oi", NOW + 2),
            Err(ApproveError::TokenMismatch)
        );
        // Um cartão que não existe, mesmo com um token que parece certo.
        assert_eq!(
            rig.approve("0000000000000000", &token, "Oi", NOW + 2),
            Err(ApproveError::NotFound)
        );
        // O token de outro cartão: põe um segundo cartão e usa o token dele no primeiro.
        rig.shared.with(|s| {
            s.upsert(
                "5500000000002@s.whatsapp.net",
                "Bruno",
                vec![msg("b1", false, "Oi, tudo bem?", NOW)],
            )
        });
        let cards = rig
            .shared
            .with(|s| kanban::build(s, resposta::Status::Ok, &mut lock(&rig.tokens.0), NOW + 1))
            .unwrap();
        let other = cards
            .iter()
            .find(|c| c.id != card_id(A))
            .unwrap()
            .move_token
            .clone();
        assert_eq!(
            rig.approve(&id, &other, "Oi", NOW + 2),
            Err(ApproveError::TokenMismatch)
        );
        assert_eq!(rig.bridge.count(), 0, "nada chegou à ponte");
        assert!(rig.opened().is_empty());
        assert_eq!(rig.column(), None);
        // O token certo ainda vale: os erros acima não o gastaram.
        let real = cards
            .iter()
            .find(|c| c.id == id)
            .unwrap()
            .move_token
            .clone();
        assert!(rig.approve(&id, &real, "Oi", NOW + 3).is_ok());
        assert_eq!(rig.bridge.count(), 1);
    }

    #[test]
    fn an_expired_draft_cannot_be_approved_neither_by_a_new_message_nor_after_24_hours() {
        // 24 h depois do rascunho: ainda vale no último instante, e não vale um milissegundo depois.
        let rig = Rig::ok();
        let (id, token) = rig.card(NOW + resposta::DRAFT_TTL_MS);
        assert!(rig
            .approve(&id, &token, "Oi", NOW + resposta::DRAFT_TTL_MS)
            .is_ok());
        let rig = Rig::ok();
        let (id, token) = rig.card(NOW);
        assert_eq!(
            rig.approve(&id, &token, "Oi", NOW + resposta::DRAFT_TTL_MS + 1),
            Err(ApproveError::Expired)
        );
        assert_eq!(
            (rig.bridge.count(), rig.opened().len(), rig.column()),
            (0, 0, None)
        );
        // Chegou mensagem nova depois do rascunho: não vale, mesmo dentro das 24 h.
        let rig = Rig::ok();
        let (id, token) = rig.card(NOW + 10);
        rig.shared.with(|s| {
            s.upsert(
                A,
                "",
                vec![msg("a2", false, "Ah, e o orçamento?", NOW + 20)],
            )
        });
        assert_eq!(
            rig.approve(&id, &token, "Oi", NOW + 30),
            Err(ApproveError::Expired)
        );
        assert_eq!(rig.bridge.count(), 0);
        // O rascunho já gasto por um clique também não vale de novo, nem com um token novo.
        let rig = Rig::ok();
        let (id, token) = rig.card(NOW + 1);
        rig.approve(&id, &token, "Oi", NOW + 2).unwrap();
        let (id, token) = rig.card(NOW + 3);
        assert_eq!(
            rig.approve(&id, &token, "Oi de novo", NOW + 4),
            Err(ApproveError::Expired)
        );
        assert_eq!(rig.bridge.count(), 1);
    }

    #[test]
    fn only_the_local_approval_gate_is_opened() {
        for good in [
            format!("http://127.0.0.1:{PORT}/drafts/d-1"),
            format!("http://127.0.0.1:{PORT}"),
            format!("http://127.0.0.1:{PORT}/embed/drafts/d-1?x=1"),
        ] {
            assert!(trusted_approval_url(&good, PORT).is_some(), "{good}");
        }
        for bad in [
            "http://127.0.0.1:9999/drafts/d-1".to_string(),
            "http://127.0.0.1/drafts/d-1".to_string(),
            "http://localhost:18093/drafts/d-1".to_string(),
            "http://example.com:18093/drafts/d-1".to_string(),
            "http://127.0.0.1.evil.example:18093/x".to_string(),
            "http://127.0.0.1:18093@evil.example/x".to_string(),
            "http://user:pw@127.0.0.1:18093/x".to_string(),
            "https://127.0.0.1:18093/x".to_string(),
            "//127.0.0.1:18093/x".to_string(),
            "javascript:alert(1)".to_string(),
            "file:///C:/Windows/System32/calc.exe".to_string(),
            "http://127.0.0.1:18093/x#frag".to_string(),
            "http://127.0.0.1:18093/x y".to_string(),
            "http://127.0.0.1:18093/\nhttp://evil.example".to_string(),
            "http://[::1]:18093/x".to_string(),
            String::new(),
            "não é um endereço".to_string(),
        ] {
            assert!(trusted_approval_url(&bad, PORT).is_none(), "{bad:?}");
        }
        // Ponta a ponta: a ponte responde com outro host ou porta e o navegador não é chamado.
        for url in [
            "http://evil.example:18093/drafts/d-123",
            "http://127.0.0.1:9/drafts/d-123",
            "https://127.0.0.1:18093/drafts/d-123",
        ] {
            let rig = Rig::new("200 OK", ok_reply(url));
            let (id, token) = rig.card(NOW + 1);
            assert_eq!(
                rig.approve(&id, &token, "Oi", NOW + 2),
                Err(ApproveError::UntrustedUrl),
                "{url}"
            );
            assert!(rig.opened().is_empty(), "{url}");
            assert_eq!(
                rig.column(),
                None,
                "o cartão não foi para 'Esperando' sem o Gate"
            );
            assert_eq!(rig.bridge.count(), 1);
        }
        let rig = Rig::new("200 OK", json!({"draft_id": "d-1"}).to_string());
        let (id, token) = rig.card(NOW + 1);
        assert_eq!(
            rig.approve(&id, &token, "Oi", NOW + 2),
            Err(ApproveError::NoGate)
        );
        assert!(rig.opened().is_empty());
    }

    #[test]
    fn a_text_that_is_empty_too_long_or_with_control_characters_is_refused_before_the_token_is_spent(
    ) {
        let rig = Rig::ok();
        let (id, token) = rig.card(NOW + 1);
        for bad in [
            "",
            "   \n ",
            &"x".repeat(MAX_SEND_CHARS + 1),
            "oi\u{0}tchau",
            "oi\u{7}",
        ] {
            assert_eq!(
                rig.approve(&id, &token, bad, NOW + 2),
                Err(ApproveError::InvalidText),
                "{bad:?}"
            );
        }
        assert_eq!(rig.bridge.count(), 0);
        assert!(
            rig.approve(&id, &token, "Oi\ncom duas linhas", NOW + 3)
                .is_ok(),
            "o token continuava valendo"
        );
    }

    #[test]
    fn a_bridge_that_fails_or_is_down_records_nothing_and_opens_nothing() {
        let rig = Rig::new(
            "400 Bad Request",
            r#"{"error":"recipient_jid required"}"#.into(),
        );
        let (id, token) = rig.card(NOW + 1);
        assert_eq!(
            rig.approve(&id, &token, "Oi", NOW + 2),
            Err(ApproveError::Bridge("recipient_jid required".into()))
        );
        assert_eq!((rig.opened().len(), rig.column()), (0, None));
        rig.shared.with(|s| {
            assert!(
                resposta::get(s, KIND_RECEIPT, A).is_none()
                    && resposta::get(s, KIND_DRAFT, A).is_some()
            )
        });
        // Ponte fora do ar.
        let port = crate::whatsapp::provider::CLOSED_PORT;
        let down = Provider::new(
            Kind::Pessoal,
            parse_base(&format!("http://127.0.0.1:{port}")).unwrap(),
            None,
        )
        .unwrap();
        let rig = Rig {
            provider: down,
            ..Rig::ok()
        };
        let (id, token) = rig.card(NOW + 1);
        assert!(matches!(
            rig.approve(&id, &token, "Oi", NOW + 2),
            Err(ApproveError::Bridge(_))
        ));
        assert_eq!(rig.opened().len(), 0);
    }

    #[test]
    fn the_receipt_and_the_log_codes_carry_no_message_text() {
        let rig = Rig::ok();
        let (id, token) = rig.card(NOW + 1);
        let receipt = rig
            .approve(&id, &token, "Texto sintetico secreto", NOW + 2)
            .unwrap();
        let shown = format!("{receipt:?}");
        assert!(!shown.contains("secreto") && !shown.contains("contrato"));
        for e in [
            ApproveError::NotFound,
            ApproveError::TokenMismatch,
            ApproveError::InvalidText,
            ApproveError::Expired,
            ApproveError::Unavailable,
            ApproveError::Bridge("x".into()),
            ApproveError::NoGate,
            ApproveError::UntrustedUrl,
        ] {
            assert!(e.code().starts_with("aprovacao-") && e.code().is_ascii());
        }
        let code = include_str!("aprovar.rs")
            .split("#[cfg(test)]")
            .next()
            .unwrap();
        for forbidden in ["log::", "println!", "eprintln!", "dbg!", "tracing::"] {
            assert!(!code.contains(forbidden), "{forbidden}");
        }
        // Só o código curto (sem texto) vai para o log, e só pelo `pessoal::audit`.
        assert!(code.matches("pessoal::audit(").count() >= 2);
    }

    #[test]
    fn only_the_approve_flow_creates_a_bridge_draft() {
        // `create_send_draft` é chamado num lugar só (a ponte do `Draftsman`); nada de leitura, ciclo,
        // resumo, quadro ou ajustes chega a ele.
        for (name, src) in [
            ("pessoal.rs", include_str!("pessoal.rs")),
            ("kanban.rs", include_str!("kanban.rs")),
            ("resposta.rs", include_str!("resposta.rs")),
            ("gateway.rs", include_str!("gateway.rs")),
            ("mod.rs", include_str!("mod.rs")),
            ("voz.rs", include_str!("voz.rs")),
            ("store.rs", include_str!("store.rs")),
        ] {
            let code = src.split("#[cfg(test)]").next().unwrap();
            assert!(
                !code.contains("create_send_draft")
                    && !code.contains("Draftsman")
                    && !code.contains("SENDS_PATH"),
                "{name}"
            );
        }
        let own = include_str!("aprovar.rs")
            .split("#[cfg(test)]")
            .next()
            .unwrap();
        assert_eq!(own.matches(".create_send_draft(").count(), 1);
        assert_eq!(
            own.matches(".draftsman").count(),
            1,
            "um único ponto cria o rascunho"
        );
    }

    // ── O registro da M1 ──

    #[test]
    fn the_tool_is_high_risk_fixed_in_the_registry_and_invisible_without_the_click() {
        use crate::mochi::registry::ToolRegistry;
        let def = tool();
        assert_eq!((def.id, def.risk), (TOOL_ID, RiskLevel::High));
        assert!(crate::mochi::registry::is_valid_tool_id(TOOL_ID));
        let registry = ToolRegistry::with_default_tools();
        assert!(registry.is_enabled(TOOL_ID));
        // Para o modelo, ou para qualquer contexto sem o clique, ela nem aparece nem executa.
        let plain = ToolContext::new();
        assert!(registry
            .list_available(&plain)
            .iter()
            .all(|t| t.id != TOOL_ID));
        assert!(matches!(
            registry.get_if_available(TOOL_ID, &plain),
            Err(ToolError::PrerequisiteMissing(_))
        ));
        let with_click = ToolContext::new().with_capability(CLICK_CAPABILITY);
        let listed = registry.list_available(&with_click);
        assert_eq!(
            listed.iter().find(|t| t.id == TOOL_ID).map(|t| t.risk),
            Some(RiskLevel::High)
        );
        // O schema é estrito: não aceita campo de destino nem de risco.
        assert!(crate::mochi::registry::validate_schema(
            &def.input_schema,
            &json!({"card": "a", "token": "b", "text": "c"})
        )
        .is_ok());
        for extra in [
            json!({"card": "a", "token": "b", "text": "c", "recipient_jid": OTHER}),
            json!({"card": "a", "token": "b", "text": "c", "risk": "low"}),
            json!({"card": "a", "token": "b"}),
        ] {
            assert!(
                crate::mochi::registry::validate_schema(&def.input_schema, &extra).is_err(),
                "{extra}"
            );
        }
        // O resumo de auditoria é fixo.
        let summary = (def.audit_summary)(
            &json!({"card": "a", "token": "b", "text": "Texto sintetico secreto"}),
            &Ok(json!({})),
        );
        assert!(!summary.contains("secreto"));
    }

    fn runtime() -> (MochiRuntime, std::path::PathBuf) {
        use crate::mochi::permissions::{bootstrap_default_if_first_run, PermissionEngine};
        use crate::mochi::registry::ToolRegistry;
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let dir = std::env::temp_dir().join(format!(
            "lumen-aprovar-rt-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::SeqCst)
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let (config, marker) = (dir.join("perm.json"), dir.join("marker"));
        bootstrap_default_if_first_run(&config, &marker).unwrap();
        let mut registry = ToolRegistry::new();
        registry.register_and_enable(tool()).unwrap();
        (
            MochiRuntime::new(
                Arc::new(registry),
                Arc::new(PermissionEngine::load_from(config)),
            ),
            dir,
        )
    }

    #[test]
    fn through_the_registry_a_click_runs_the_tool_and_without_a_click_nothing_runs() {
        let (runtime, dir) = runtime();
        let input = json!({"card": card_id(A), "token": "x", "text": "Oi"});
        // Sem clique (a porta padrão nunca concede) e sem a capacidade: recusado antes de executar.
        let (_tx, rx) = tokio::sync::watch::channel(false);
        let with_cap = ToolContext::new().with_capability(CLICK_CAPABILITY);
        let denied = block_on(runtime.invoke_tool(
            TOOL_ID,
            input.clone(),
            &with_cap,
            &crate::mochi::permissions::DefaultDenyRequester,
            rx.clone(),
        ));
        assert!(
            denied.is_err() && !matches!(denied, Err(ToolError::ExecutionFailed(_))),
            "{denied:?}"
        );
        let hidden = block_on(runtime.invoke_tool(
            TOOL_ID,
            input.clone(),
            &ToolContext::new(),
            &CardClick,
            rx,
        ));
        assert!(
            matches!(hidden, Err(ToolError::PrerequisiteMissing(_))),
            "{hidden:?}"
        );
        // Com o clique do cartão ela executa: aqui não há ponte pessoal ligada, então falha sem chamar nada.
        let answer = block_on(click(&runtime, &card_id(A), "x", "Oi"));
        assert_eq!(answer, Err(ApproveError::Unavailable.to_string()));
        // Risco alto nunca é lembrado: a configuração não ganha "sempre permitir".
        assert!(runtime.permissions().status().always_allow.is_empty());
        let _ = std::fs::remove_dir_all(dir);
    }
}
