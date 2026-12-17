// O estado do Orbit no Lumen (J5.2 a J5.4): a configuração (`orbit.json`), a foto da última leitura
// (a **versão de cada item**, os tokens de uso único e a validade de 20 s) e a lógica de ler, criar,
// concluir e conflito, sobre um `Transport` qualquer. Nada daqui fala com processo ou banco: o
// transporte entrega ao MCP do Orbit (`mcp.rs`), e é só por ele que o Orbit é lido ou gravado.
//
// A regra do conflito (J5.4): a versão que vai no `expected_revision` é **sempre** a da foto da
// última leitura, nunca a que a página mandar. Se o item mudou no Orbit, o Orbit recusa e não
// grava; o Lumen não tenta de novo, relê e devolve o estado atual para o dono ver.
//
// Privacidade (D2, D24, D31): o que vem do Orbit (ação, cliente) só circula na memória e na
// resposta à janela do Hub; em disco fica só a pasta e a porta do painel. Nenhum log leva texto.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::dados::{self, Card, Item};
use super::mcp::{guarded, OrbitError, Transport};
use crate::action_cards::{random_hex, tokens_match};
use crate::tasks::model::{is_valid_date, parse_time};

/// Uma leitura vale tanto: o quadro e a agenda abertos juntos não abrem dois processos seguidos.
pub const CACHE_MS: i64 = 20_000;
/// Teto da ação de uma pendência (o do Orbit).
pub const MAX_ACTION: usize = 500;
/// A porta padrão do painel web do Orbit.
pub const DEFAULT_WEB_PORT: u16 = 8085;

// ── Configuração ──────────────────────────────────────────────────────────────

/// O que fica em disco: onde está o Orbit e a porta do painel. Nenhum segredo (o MCP não tem token).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Config {
    pub root: String,
    #[serde(default = "default_port")]
    pub web_port: u16,
}

fn default_port() -> u16 {
    DEFAULT_WEB_PORT
}

pub fn config_path() -> PathBuf {
    crate::platform::config_dir().join("orbit.json")
}

pub fn load_config(path: &Path) -> Option<Config> {
    let text = std::fs::read_to_string(path).ok()?;
    let cfg: Config = serde_json::from_str(&text).ok()?;
    (!cfg.root.trim().is_empty() && cfg.web_port > 0).then_some(cfg)
}

/// A pasta é a do Orbit: existe, tem `deno.json` e `src/mcp.ts`. Devolve o caminho normalizado.
pub fn check_root(raw: &str) -> Result<PathBuf, String> {
    let text = raw.trim().trim_matches('"');
    if text.is_empty() || text.len() > 400 || text.chars().any(char::is_control) {
        return Err("Escolha a pasta do Orbit.".into());
    }
    let root = PathBuf::from(text);
    if !root.is_dir()
        || !root.join("deno.json").is_file()
        || !root.join("src").join("mcp.ts").is_file()
    {
        return Err("Essa pasta não parece a do Orbit (faltam deno.json e src/mcp.ts).".into());
    }
    Ok(root)
}

/// Grava a configuração (ou apaga o arquivo quando `root` é `None`: a integração desliga).
pub fn save_config(path: &Path, root: Option<&str>) -> Result<(), String> {
    let Some(raw) = root.map(str::trim).filter(|r| !r.is_empty()) else {
        return match std::fs::remove_file(path) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(_) => Err("Não foi possível desligar o Orbit.".into()),
        };
    };
    let root = check_root(raw)?;
    let web_port = load_config(path).map_or(DEFAULT_WEB_PORT, |c| c.web_port);
    let text = serde_json::to_string_pretty(&Config {
        root: root.to_string_lossy().into_owned(),
        web_port,
    })
    .map_err(|_| "Não foi possível gravar a configuração.".to_string())?;
    crate::tasks::store::write_atomic(path, text.as_bytes())
        .map_err(|_| "Não foi possível gravar a configuração.".to_string())
}

/// O endereço do painel do Orbit para "Responder cliente PJ" (J5.5): host fixo `127.0.0.1`, nunca
/// montado com dado do Orbit.
pub fn panel_url(web_port: u16) -> String {
    format!("http://127.0.0.1:{web_port}/clientes")
}

// ── A foto da última leitura ──────────────────────────────────────────────────

#[derive(Default)]
pub struct State {
    cache: Option<(i64, Vec<Item>)>,
    /// Token de uso único por cartão aberto.
    tokens: HashMap<String, String>,
    /// O token do formulário "Criar pendência".
    create_token: Option<String>,
}

impl State {
    fn fresh(&self, now: i64) -> Option<&Vec<Item>> {
        self.cache
            .as_ref()
            .filter(|(at, _)| now >= *at && now - *at < CACHE_MS)
            .map(|(_, items)| items)
    }

    pub fn store(&mut self, now: i64, items: Vec<Item>) {
        self.cache = Some((now, items));
    }

    /// Esquece a leitura (depois de gravar, ou quando o Orbit cai): a próxima visão lê de novo.
    pub fn invalidate(&mut self) {
        self.cache = None;
    }

    pub fn items(&self) -> &[Item] {
        self.cache
            .as_ref()
            .map_or(&[], |(_, items)| items.as_slice())
    }

    fn token(&mut self, id: &str) -> String {
        if let Some(t) = self.tokens.get(id) {
            return t.clone();
        }
        // Sem sorteio não há token: o cartão fica visível, mas não se conclui.
        let Ok(t) = random_hex(16) else {
            return String::new();
        };
        self.tokens.insert(id.to_string(), t.clone());
        t
    }

    #[cfg(test)]
    pub fn create_token_for_tests(&mut self) -> String {
        self.form_token()
    }

    fn form_token(&mut self) -> String {
        if let Some(t) = &self.create_token {
            return t.clone();
        }
        let t = random_hex(16).unwrap_or_default();
        self.create_token = Some(t.clone());
        t
    }

    /// Consome o token do cartão: só a primeira tentativa que o confere vale.
    fn take(&mut self, id: &str, token: &str) -> Result<(), WriteError> {
        match self.tokens.get(id) {
            Some(expected) if !token.is_empty() && tokens_match(expected, token) => {
                self.tokens.remove(id);
                Ok(())
            }
            _ => Err(WriteError::TokenMismatch),
        }
    }

    fn take_form(&mut self, token: &str) -> Result<(), WriteError> {
        match &self.create_token {
            Some(expected) if !token.is_empty() && tokens_match(expected, token) => {
                self.create_token = None;
                Ok(())
            }
            _ => Err(WriteError::TokenMismatch),
        }
    }
}

/// O quadro do Orbit para a página.
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Board {
    /// "ok", "notConfigured" ou "offline". Os dois últimos aparecem como "Orbit não conectado".
    pub state: &'static str,
    pub cards: Vec<Card>,
    pub create_token: String,
    /// A pasta configurada, só para a janela do Hub (vazia sem configuração).
    pub root: String,
}

pub fn board_of(st: &mut State, state: &'static str, today: &str) -> Board {
    let items: Vec<Item> = if state == "ok" {
        st.items().to_vec()
    } else {
        Vec::new()
    };
    let cards = dados::cards(&items, today, |i| st.token(&dados::card_id(i.id)));
    // Os tokens de cartões que saíram do quadro são esquecidos.
    let alive: Vec<String> = cards.iter().map(|c| c.id.clone()).collect();
    st.tokens.retain(|id, _| alive.contains(id));
    let create_token = if state == "ok" {
        st.form_token()
    } else {
        String::new()
    };
    Board {
        state,
        cards,
        create_token,
        root: String::new(),
    }
}

// ── Ler ───────────────────────────────────────────────────────────────────────

fn state_of(err: &OrbitError) -> &'static str {
    match err {
        OrbitError::NotConfigured => "notConfigured",
        _ => "offline",
    }
}

/// Lê as pendências do Orbit (`list_follow_ups` com as concluídas, para a coluna "Feito").
pub async fn fetch(t: &dyn Transport) -> Result<Vec<Item>, OrbitError> {
    let text = guarded(t, "list_follow_ups", json!({ "include_closed": true })).await?;
    dados::parse_items(&text).ok_or(OrbitError::Protocol)
}

/// A leitura de agora ou a de até 20 s atrás. `Err` guarda o motivo ("não conectado").
pub async fn read(
    t: Option<&dyn Transport>,
    st: &std::sync::Mutex<State>,
    now: i64,
) -> Result<Vec<Item>, OrbitError> {
    let Some(t) = t else {
        return Err(OrbitError::NotConfigured);
    };
    if let Some(items) = lock(st).fresh(now) {
        return Ok(items.clone());
    }
    match fetch(t).await {
        Ok(items) => {
            lock(st).store(now, items.clone());
            Ok(items)
        }
        Err(e) => {
            lock(st).invalidate();
            Err(e)
        }
    }
}

/// O quadro de agora. Orbit não configurado ou fora do ar: quadro vazio e o estado que diz isso.
pub async fn board(
    t: Option<&dyn Transport>,
    st: &std::sync::Mutex<State>,
    now: i64,
    today: &str,
) -> Board {
    let state = match read(t, st, now).await {
        Ok(_) => "ok",
        Err(e) => state_of(&e),
    };
    board_of(&mut lock(st), state, today)
}

fn lock<T>(m: &std::sync::Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

// ── Escrever ──────────────────────────────────────────────────────────────────

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum WriteError {
    TokenMismatch,
    /// O cartão não está na última leitura (ou já está concluído ou sem versão).
    NotFound,
    /// Dado do formulário inválido (a frase para o dono).
    Invalid(&'static str),
    Orbit(OrbitError),
    /// O Orbit aceitou, mas a releitura não mostra o resultado: dito como falha (M: verificar depois de agir).
    Unverified,
}

impl std::fmt::Display for WriteError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::TokenMismatch => f.write_str(
                "O pedido não pertence a este cartão (ou já foi usado). Nada foi gravado.",
            ),
            Self::NotFound => f.write_str(
                "Pendência não encontrada na última leitura do Orbit. Nada foi gravado.",
            ),
            Self::Invalid(why) => f.write_str(why),
            Self::Orbit(e) => write!(f, "{e}"),
            Self::Unverified => f.write_str(
                "O Orbit respondeu, mas a releitura não mostra o resultado. Confira no Orbit.",
            ),
        }
    }
}

impl From<OrbitError> for WriteError {
    fn from(e: OrbitError) -> Self {
        WriteError::Orbit(e)
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
#[allow(clippy::large_enum_variant)]
pub enum Outcome {
    /// Gravado e conferido na releitura.
    Done,
    /// O item mudou no Orbit: nada foi gravado. Leva o estado atual (se o item ainda existe).
    Conflict(Option<Item>),
}

/// Conclui a pendência do cartão (J5.3) com a versão da foto (J5.4). Gasta o token na primeira
/// tentativa que o confere.
pub async fn complete(
    t: &dyn Transport,
    st: &std::sync::Mutex<State>,
    card: &str,
    token: &str,
    now: i64,
) -> Result<Outcome, WriteError> {
    let id = dados::orbit_id(card).ok_or(WriteError::NotFound)?;
    let revision = {
        let mut s = lock(st);
        let item = s.items().iter().find(|i| i.id == id).cloned();
        s.take(card, token)?;
        match item {
            Some(i) if i.status == "open" && i.revision >= 1 => i.revision,
            _ => return Err(WriteError::NotFound),
        }
    };
    match guarded(
        t,
        "complete_follow_up",
        json!({ "id": id, "expected_revision": revision }),
    )
    .await
    {
        Ok(_) => {}
        Err(OrbitError::Conflict) => {
            // O Orbit não gravou nada. O Lumen não tenta de novo: lê o estado atual.
            lock(st).invalidate();
            let current = match read(Some(t), st, now).await {
                Ok(items) => items.into_iter().find(|i| i.id == id),
                Err(_) => None,
            };
            return Ok(Outcome::Conflict(current));
        }
        Err(e) => {
            lock(st).invalidate();
            return Err(e.into());
        }
    }
    lock(st).invalidate();
    let items = read(Some(t), st, now).await?;
    match items.iter().find(|i| i.id == id) {
        Some(i) if i.status == "done" => Ok(Outcome::Done),
        _ => Err(WriteError::Unverified),
    }
}

/// Remarca o prazo (data e hora) da pendência do cartão (`update_follow_up`) com a versão da foto.
/// `due_on` vazio tira a data (e a hora). Gasta o token na primeira tentativa que o confere.
pub async fn reschedule(
    t: &dyn Transport,
    st: &std::sync::Mutex<State>,
    card: &str,
    token: &str,
    due_on: Option<&str>,
    due_time: Option<&str>,
    now: i64,
) -> Result<Outcome, WriteError> {
    let id = dados::orbit_id(card).ok_or(WriteError::NotFound)?;
    let due_on = due_on.map(str::trim).filter(|s| !s.is_empty());
    let due_time = due_time.map(str::trim).filter(|s| !s.is_empty());
    if due_on.is_some_and(|d| !is_valid_date(d)) {
        return Err(WriteError::Invalid("A data é inválida."));
    }
    if due_time.is_some_and(|h| parse_time(h).is_none()) {
        return Err(WriteError::Invalid("A hora é inválida."));
    }
    if due_time.is_some() && due_on.is_none() {
        return Err(WriteError::Invalid("A hora precisa de uma data."));
    }
    let revision = {
        let mut s = lock(st);
        let item = s.items().iter().find(|i| i.id == id).cloned();
        s.take(card, token)?;
        match item {
            Some(i) if i.status == "open" && i.revision >= 1 => i.revision,
            _ => return Err(WriteError::NotFound),
        }
    };
    let mut args = json!({
        "id": id,
        "expected_revision": revision,
        "due_on": due_on,
    });
    if due_on.is_some() {
        args["due_time"] = due_time.map_or(Value::Null, |h| Value::String(h.to_string()));
    }
    match guarded(t, "update_follow_up", args).await {
        Ok(_) => {}
        Err(OrbitError::Conflict) => {
            lock(st).invalidate();
            let current = match read(Some(t), st, now).await {
                Ok(items) => items.into_iter().find(|i| i.id == id),
                Err(_) => None,
            };
            return Ok(Outcome::Conflict(current));
        }
        Err(e) => {
            lock(st).invalidate();
            return Err(e.into());
        }
    }
    lock(st).invalidate();
    let items = read(Some(t), st, now).await?;
    match items.iter().find(|i| i.id == id) {
        Some(i) if i.due_on.as_deref() == due_on => Ok(Outcome::Done),
        _ => Err(WriteError::Unverified),
    }
}

/// O que o dono preenche para criar uma pendência.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NewItem {
    pub client_id: String,
    pub action: String,
    pub due_on: Option<String>,
    pub due_time: Option<String>,
}

/// Confere o formulário no Rust (a página também confere, mas nada se confia nela).
pub fn validate(new: &NewItem) -> Result<NewItem, WriteError> {
    let client_id = new.client_id.trim();
    if client_id.is_empty() || client_id.len() > 64 || client_id.chars().any(char::is_control) {
        return Err(WriteError::Invalid("Escolha o cliente."));
    }
    let action = new.action.split_whitespace().collect::<Vec<_>>().join(" ");
    if action.is_empty() {
        return Err(WriteError::Invalid("Escreva a pendência."));
    }
    if action.chars().count() > MAX_ACTION {
        return Err(WriteError::Invalid("A pendência passa de 500 caracteres."));
    }
    let due_on = new
        .due_on
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let due_time = new
        .due_time
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    if due_on.is_some_and(|d| !is_valid_date(d)) {
        return Err(WriteError::Invalid("A data é inválida."));
    }
    if due_time.is_some_and(|t| parse_time(t).is_none()) {
        return Err(WriteError::Invalid("A hora é inválida."));
    }
    if due_time.is_some() && due_on.is_none() {
        return Err(WriteError::Invalid("A hora precisa de uma data."));
    }
    Ok(NewItem {
        client_id: client_id.to_string(),
        action,
        due_on: due_on.map(str::to_string),
        due_time: due_time.map(str::to_string),
    })
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Created {
    pub id: i64,
    /// Quantas pendências parecidas o Orbit avisou que já existiam.
    pub duplicates: usize,
}

/// Cria a pendência no Orbit (J5.3). O token do formulário só é gasto depois de o formulário passar.
pub async fn create(
    t: &dyn Transport,
    st: &std::sync::Mutex<State>,
    token: &str,
    new: &NewItem,
    now: i64,
) -> Result<Created, WriteError> {
    let new = validate(new)?;
    lock(st).take_form(token)?;
    let mut args = json!({ "client_id": new.client_id, "action": new.action });
    if let Some(d) = &new.due_on {
        args["due_on"] = Value::String(d.clone());
    }
    if let Some(h) = &new.due_time {
        args["due_time"] = Value::String(h.clone());
    }
    let text = match guarded(t, "add_follow_up", args).await {
        Ok(text) => text,
        Err(e) => {
            lock(st).invalidate();
            return Err(e.into());
        }
    };
    lock(st).invalidate();
    let reply: Value = serde_json::from_str(&text).map_err(|_| WriteError::Unverified)?;
    let id = reply
        .get("id")
        .and_then(Value::as_i64)
        .filter(|n| *n > 0)
        .ok_or(WriteError::Unverified)?;
    let duplicates = reply
        .get("possible_duplicates")
        .and_then(Value::as_array)
        .map_or(0, Vec::len);
    let items = read(Some(t), st, now).await?;
    if items.iter().any(|i| i.id == id && i.status == "open") {
        Ok(Created { id, duplicates })
    } else {
        Err(WriteError::Unverified)
    }
}

/// Um cliente achado na busca do Orbit.
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ClientHit {
    pub id: String,
    pub name: String,
}

/// Busca clientes pelo nome (`search`, só leitura), no máximo 10.
pub async fn search_clients(t: &dyn Transport, query: &str) -> Result<Vec<ClientHit>, OrbitError> {
    let q = query.trim();
    if q.chars().count() < 2 || q.chars().count() > 80 || q.chars().any(char::is_control) {
        return Ok(Vec::new());
    }
    let text = guarded(t, "search", json!({ "query": q, "limit": 10 })).await?;
    let value: Value = serde_json::from_str(&text).map_err(|_| OrbitError::Protocol)?;
    let list = value.as_array().ok_or(OrbitError::Protocol)?;
    Ok(list
        .iter()
        .filter_map(|h| {
            let id = h.get("clientId")?.as_str()?.to_string();
            let name = h.get("displayName")?.as_str()?.to_string();
            (!id.is_empty()).then_some(ClientHit { id, name })
        })
        .take(10)
        .collect())
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use super::*;
    use crate::orbit::dados::testing::item;
    use crate::orbit::mcp::fake::FakeOrbit;

    const NOW: i64 = 1_800_000_000_000;
    const TODAY: &str = "2026-12-05";

    fn st() -> Mutex<State> {
        Mutex::new(State::default())
    }

    fn token_of(st: &Mutex<State>, card: &str) -> String {
        board_of(&mut lock(st), "ok", TODAY)
            .cards
            .into_iter()
            .find(|c| c.id == card)
            .unwrap()
            .move_token
    }

    fn fake() -> FakeOrbit {
        FakeOrbit::with(vec![
            item(1, 3, "Enviar proposta", Some("2026-12-08")),
            item(2, 1, "Ligar para o cliente", Some("2026-12-04")),
        ])
    }

    #[tokio::test]
    async fn reading_turns_the_pendencies_into_cards_in_the_right_columns() {
        let orbit = fake();
        let s = st();
        let b = board(Some(&orbit), &s, NOW, TODAY).await;
        assert_eq!(b.state, "ok");
        assert_eq!(b.cards.len(), 2);
        let col = |id: i64| b.cards.iter().find(|c| c.orbit_id == id).unwrap().column;
        assert_eq!(col(1), "afazer");
        assert_eq!(col(2), "precisa", "o prazo de ontem pede você");
        assert!(!b.create_token.is_empty());
        // Só a leitura foi pedida, e só a ferramenta de leitura.
        assert!(orbit
            .calls()
            .iter()
            .all(|(tool, _)| tool == "list_follow_ups"));
    }

    #[tokio::test]
    async fn a_read_is_reused_for_twenty_seconds_and_then_repeated() {
        let orbit = fake();
        let s = st();
        board(Some(&orbit), &s, NOW, TODAY).await;
        board(Some(&orbit), &s, NOW + 5_000, TODAY).await;
        assert_eq!(orbit.calls().len(), 1);
        board(Some(&orbit), &s, NOW + CACHE_MS + 1, TODAY).await;
        assert_eq!(orbit.calls().len(), 2);
    }

    #[tokio::test]
    async fn orbit_down_or_not_configured_gives_an_empty_board_that_says_so() {
        let s = st();
        let none = board(None, &s, NOW, TODAY).await;
        assert_eq!(
            (none.state, none.cards.len(), none.create_token.as_str()),
            ("notConfigured", 0, "")
        );
        let orbit = fake();
        orbit.set_down(true);
        let down = board(Some(&orbit), &s, NOW, TODAY).await;
        assert_eq!((down.state, down.cards.len()), ("offline", 0));
        // Voltou: o quadro volta sozinho.
        orbit.set_down(false);
        assert_eq!(board(Some(&orbit), &s, NOW + 1, TODAY).await.cards.len(), 2);
    }

    #[tokio::test]
    async fn completing_sends_the_revision_read_not_one_from_the_page_and_checks_afterwards() {
        let orbit = fake();
        let s = st();
        board(Some(&orbit), &s, NOW, TODAY).await;
        let token = token_of(&s, "orbit-1");
        assert_eq!(
            complete(&orbit, &s, "orbit-1", &token, NOW + 1).await,
            Ok(Outcome::Done)
        );
        let sent: Vec<_> = orbit
            .calls()
            .into_iter()
            .filter(|(t, _)| t == "complete_follow_up")
            .collect();
        assert_eq!(sent.len(), 1);
        assert_eq!(sent[0].1, json!({ "id": 1, "expected_revision": 3 }));
        assert_eq!(orbit.item(1).unwrap().status, "done");
        // O quadro relido mostra "Feito".
        let b = board(Some(&orbit), &s, NOW + 2, TODAY).await;
        assert_eq!(
            b.cards.iter().find(|c| c.orbit_id == 1).unwrap().column,
            "feito"
        );
    }

    #[tokio::test]
    async fn a_token_is_single_use_and_a_foreign_token_writes_nothing() {
        let orbit = fake();
        let s = st();
        board(Some(&orbit), &s, NOW, TODAY).await;
        let other = token_of(&s, "orbit-2");
        assert_eq!(
            complete(&orbit, &s, "orbit-1", &other, NOW).await,
            Err(WriteError::TokenMismatch)
        );
        assert_eq!(
            complete(&orbit, &s, "orbit-1", "", NOW).await,
            Err(WriteError::TokenMismatch)
        );
        assert!(orbit.calls().iter().all(|(t, _)| t != "complete_follow_up"));
        let own = token_of(&s, "orbit-1");
        assert!(complete(&orbit, &s, "orbit-1", &own, NOW).await.is_ok());
        assert_eq!(
            complete(&orbit, &s, "orbit-1", &own, NOW).await,
            Err(WriteError::TokenMismatch),
            "clique duplo não repete"
        );
        assert_eq!(
            orbit
                .calls()
                .iter()
                .filter(|(t, _)| t == "complete_follow_up")
                .count(),
            1
        );
    }

    #[tokio::test]
    async fn a_change_in_orbit_since_the_read_blocks_the_write_and_shows_the_current_state() {
        let orbit = fake();
        let s = st();
        board(Some(&orbit), &s, NOW, TODAY).await;
        let token = token_of(&s, "orbit-1");
        // Alguém muda o item no Orbit depois da leitura do Lumen (a versão sobe de 3 para 4).
        orbit.change(1, |i| i.action = "Enviar proposta revisada".into());
        let out = complete(&orbit, &s, "orbit-1", &token, NOW + 1)
            .await
            .unwrap();
        let Outcome::Conflict(Some(current)) = out else {
            panic!("esperava conflito, veio {out:?}")
        };
        assert_eq!(
            (current.action.as_str(), current.revision),
            ("Enviar proposta revisada", 4)
        );
        assert_eq!(orbit.item(1).unwrap().status, "open", "o Lumen não gravou");
        // Uma única tentativa de escrita, sem repetir.
        assert_eq!(
            orbit
                .calls()
                .iter()
                .filter(|(t, _)| t == "complete_follow_up")
                .count(),
            1
        );
        // Com a versão nova (outra leitura, outro token) o dono pode concluir.
        let b = board(Some(&orbit), &s, NOW + 2, TODAY).await;
        let card = b.cards.iter().find(|c| c.orbit_id == 1).unwrap();
        assert_eq!(
            complete(&orbit, &s, &card.id, &card.move_token, NOW + 3).await,
            Ok(Outcome::Done)
        );
        assert_eq!(
            orbit
                .calls()
                .iter()
                .filter(|(t, a)| t == "complete_follow_up" && a["expected_revision"] == 4)
                .count(),
            1
        );
    }

    #[tokio::test]
    async fn an_item_done_by_someone_else_is_a_conflict_not_a_second_write() {
        let orbit = fake();
        let s = st();
        board(Some(&orbit), &s, NOW, TODAY).await;
        let token = token_of(&s, "orbit-2");
        orbit.change(2, |i| i.status = "done".into());
        let out = complete(&orbit, &s, "orbit-2", &token, NOW + 1)
            .await
            .unwrap();
        assert!(matches!(out, Outcome::Conflict(Some(ref i)) if i.status == "done"));
    }

    #[tokio::test]
    async fn only_an_open_item_with_a_version_from_the_last_read_can_be_completed() {
        let orbit = FakeOrbit::with(vec![item(5, 0, "sem versão", None)]);
        let s = st();
        board(Some(&orbit), &s, NOW, TODAY).await;
        let token = token_of(&s, "orbit-5");
        assert_eq!(
            complete(&orbit, &s, "orbit-5", &token, NOW).await,
            Err(WriteError::NotFound)
        );
        assert!(complete(&orbit, &s, "orbit-99", "x", NOW).await.is_err());
        assert_eq!(
            complete(&orbit, &s, "mail-1", "x", NOW).await,
            Err(WriteError::NotFound)
        );
        assert!(orbit.calls().iter().all(|(t, _)| t != "complete_follow_up"));
    }

    #[tokio::test]
    async fn orbit_going_down_while_writing_is_a_failure_not_a_success() {
        let orbit = fake();
        let s = st();
        board(Some(&orbit), &s, NOW, TODAY).await;
        let token = token_of(&s, "orbit-1");
        orbit.set_down(true);
        assert_eq!(
            complete(&orbit, &s, "orbit-1", &token, NOW + 1).await,
            Err(WriteError::Orbit(OrbitError::Offline))
        );
        orbit.set_down(false);
        assert_eq!(orbit.item(1).unwrap().status, "open");
    }

    fn new_item() -> NewItem {
        NewItem {
            client_id: "cli-1".into(),
            action: "  Mandar   o contrato  ".into(),
            due_on: Some("2026-12-10".into()),
            due_time: Some("15:30".into()),
        }
    }

    #[tokio::test]
    async fn creating_goes_through_add_follow_up_and_is_checked_by_rereading() {
        let orbit = fake();
        let s = st();
        let b = board(Some(&orbit), &s, NOW, TODAY).await;
        let made = create(&orbit, &s, &b.create_token, &new_item(), NOW + 1)
            .await
            .unwrap();
        assert_eq!(made.duplicates, 0);
        let sent = orbit
            .calls()
            .into_iter()
            .find(|(t, _)| t == "add_follow_up")
            .unwrap();
        assert_eq!(
            sent.1,
            json!({ "client_id": "cli-1", "action": "Mandar o contrato", "due_on": "2026-12-10", "due_time": "15:30" })
        );
        assert_eq!(orbit.item(made.id).unwrap().status, "open");
        // O mesmo token não cria duas vezes.
        assert_eq!(
            create(&orbit, &s, &b.create_token, &new_item(), NOW + 2).await,
            Err(WriteError::TokenMismatch)
        );
        assert_eq!(
            orbit
                .calls()
                .iter()
                .filter(|(t, _)| t == "add_follow_up")
                .count(),
            1
        );
    }

    #[tokio::test]
    async fn the_form_is_checked_in_rust_before_the_token_or_orbit_are_touched() {
        let orbit = fake();
        let s = st();
        let b = board(Some(&orbit), &s, NOW, TODAY).await;
        let bad = |f: fn(&mut NewItem)| {
            let mut n = new_item();
            f(&mut n);
            n
        };
        for n in [
            bad(|n| n.client_id = " ".into()),
            bad(|n| n.action = "  ".into()),
            bad(|n| n.action = "x".repeat(501)),
            bad(|n| n.due_on = Some("2026-02-30".into())),
            bad(|n| n.due_time = Some("25:00".into())),
            bad(|n| {
                n.due_on = None;
                n.due_time = Some("10:00".into())
            }),
        ] {
            assert!(
                matches!(
                    create(&orbit, &s, &b.create_token, &n, NOW).await,
                    Err(WriteError::Invalid(_))
                ),
                "{n:?}"
            );
        }
        assert!(
            orbit.calls().iter().all(|(t, _)| t != "add_follow_up"),
            "nada inválido chegou ao Orbit"
        );
        // O token não foi gasto pelos erros: o formulário certo ainda passa.
        assert!(create(&orbit, &s, &b.create_token, &new_item(), NOW)
            .await
            .is_ok());
    }

    #[tokio::test]
    async fn client_search_reads_through_the_search_tool_only() {
        let orbit = fake();
        let hits = search_clients(&orbit, "sintet").await.unwrap();
        assert_eq!(
            hits,
            vec![
                ClientHit {
                    id: "cli-1".into(),
                    name: "Cliente Sintetico".into()
                },
                ClientHit {
                    id: "cli-2".into(),
                    name: "Cliente Sintetico".into()
                }
            ]
        );
        assert!(
            search_clients(&orbit, "a").await.unwrap().is_empty(),
            "curto demais não chama o Orbit"
        );
        assert_eq!(
            orbit.calls().iter().filter(|(t, _)| t == "search").count(),
            1
        );
    }

    #[test]
    fn the_config_keeps_only_the_folder_and_the_port_and_validates_the_folder() {
        let dir = std::env::temp_dir().join(format!("lumen-orbit-cfg-{}", std::process::id()));
        let root = dir.join("orbit-falso");
        std::fs::create_dir_all(root.join("src")).unwrap();
        let cfg = dir.join("orbit.json");
        assert!(
            save_config(&cfg, Some(&root.to_string_lossy())).is_err(),
            "sem deno.json e src/mcp.ts"
        );
        std::fs::write(root.join("deno.json"), "{}").unwrap();
        std::fs::write(root.join("src").join("mcp.ts"), "").unwrap();
        assert!(save_config(&cfg, Some(&root.to_string_lossy())).is_ok());
        assert!(!std::fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .any(|e| e.file_name().to_string_lossy().contains(".tmp.")));
        let loaded = load_config(&cfg).unwrap();
        assert_eq!(loaded.web_port, DEFAULT_WEB_PORT);
        let text = std::fs::read_to_string(&cfg).unwrap();
        assert!(!text.to_lowercase().contains("token") && !text.to_lowercase().contains("senha"));
        assert!(save_config(&cfg, None).is_ok());
        assert!(load_config(&cfg).is_none(), "vazio desliga a integração");
        assert!(save_config(&cfg, Some("")).is_ok());
        assert!(check_root("").is_err() && check_root("C:\\nao\\existe\\mesmo").is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn rescheduling_writes_the_new_date_with_the_revision_read_and_checks_afterwards() {
        let orbit = fake();
        let s = st();
        board(Some(&orbit), &s, NOW, TODAY).await;
        let token = token_of(&s, "orbit-1");
        assert_eq!(
            reschedule(
                &orbit,
                &s,
                "orbit-1",
                &token,
                Some("2026-12-20"),
                Some("09:30"),
                NOW + 1
            )
            .await,
            Ok(Outcome::Done)
        );
        let sent: Vec<_> = orbit
            .calls()
            .into_iter()
            .filter(|(t, _)| t == "update_follow_up")
            .collect();
        assert_eq!(sent.len(), 1);
        assert_eq!(sent[0].1["expected_revision"], 3);
        assert_eq!(sent[0].1["due_on"], "2026-12-20");
        assert_eq!(sent[0].1["due_time"], "09:30");
        assert_eq!(orbit.item(1).unwrap().due_on.as_deref(), Some("2026-12-20"));
        // O token foi gasto: o mesmo pedido de novo não grava.
        assert_eq!(
            reschedule(
                &orbit,
                &s,
                "orbit-1",
                &token,
                Some("2026-12-21"),
                None,
                NOW + 2
            )
            .await,
            Err(WriteError::TokenMismatch)
        );
    }

    #[tokio::test]
    async fn rescheduling_refuses_a_bad_form_before_spending_the_token_or_calling_orbit() {
        let orbit = fake();
        let s = st();
        board(Some(&orbit), &s, NOW, TODAY).await;
        let token = token_of(&s, "orbit-1");
        for (d, h) in [
            (Some("2026-13-40"), None),
            (Some("2026-12-20"), Some("25:99")),
            (None, Some("09:30")),
        ] {
            assert!(matches!(
                reschedule(&orbit, &s, "orbit-1", &token, d, h, NOW).await,
                Err(WriteError::Invalid(_))
            ));
        }
        assert!(orbit.calls().iter().all(|(t, _)| t != "update_follow_up"));
        // O token continua valendo.
        assert!(reschedule(&orbit, &s, "orbit-1", &token, None, None, NOW)
            .await
            .is_ok());
        assert_eq!(orbit.item(1).unwrap().due_on, None, "sem data tira o prazo");
    }

    #[tokio::test]
    async fn rescheduling_a_changed_item_writes_nothing_and_reports_the_conflict() {
        let orbit = fake();
        let s = st();
        board(Some(&orbit), &s, NOW, TODAY).await;
        let token = token_of(&s, "orbit-2");
        orbit.change(2, |i| i.due_on = Some("2026-12-30".into()));
        let out = reschedule(&orbit, &s, "orbit-2", &token, Some("2026-12-20"), None, NOW).await;
        assert!(
            matches!(out, Ok(Outcome::Conflict(Some(ref i))) if i.due_on.as_deref() == Some("2026-12-30"))
        );
        assert_eq!(orbit.item(2).unwrap().due_on.as_deref(), Some("2026-12-30"));
    }

    #[test]
    fn the_panel_address_is_local_and_fixed() {
        assert_eq!(panel_url(8085), "http://127.0.0.1:8085/clientes");
    }
}
