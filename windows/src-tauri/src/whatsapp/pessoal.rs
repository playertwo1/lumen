// O WhatsApp pessoal no Lumen (J1, partes A): `Kind::Pessoal`, uma segunda instância da ponte
// `whatsapp-pj-mcp` vinculada ao número pessoal, com porta, pasta, sessão e chave próprias. É um
// controlador à parte do `Ctl` do Orbit (mod.rs): o Orbit continua exatamente como era e os dois
// rodam ao mesmo tempo.
//
// O que ele faz: pergunta à ponte como ela está (conectada, sem aparelho vinculado, fora do ar),
// lê as conversas individuais e só os grupos que o dono ligou (D12), pula as marcadas "não ler" e
// guarda o que leu no armazenamento cifrado (store.rs, D24). Nada é enviado: o `Provider::Pessoal`
// só deixa passar GET, e nenhuma rota de envio da ponte é chamada daqui.
//
// Privacidade (D2, D24): o texto, o nome de contato e o número só existem na memória, na tela dos
// Ajustes e no arquivo cifrado. O log (`audit`) recebe só uma etiqueta opaca da conversa, contagens e
// o resultado; um teste confere que nenhum outro ponto deste arquivo escreve no log.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::Ordering;
use std::sync::{Arc, Condvar, LazyLock, Mutex, MutexGuard, OnceLock, PoisonError};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, WebviewWindow};

use super::gateway::{Kind, Link};
use super::model::{self, Media, Message};
use super::provider::{self, Provider, WaError};
use super::store::{self, More, Store, StoreError, StoreSnapshot, StoredMessage};
use super::voz;

pub const DEFAULT_PORT: u16 = 8092;
pub const DEFAULT_APPROVAL_PORT: u16 = 8093;
const SETTINGS_EVENT: &str = "whatsapp-pessoal";
/// A conta do Credential Manager da ponte pessoal: a chave do banco dela nunca é a do Orbit.
const KEYCHAIN_ACCOUNT: &str = "lumen-pessoal";
/// Quantas conversas pedimos à ponte (o teto dela é 200).
const CHATS_LIMIT: usize = 200;
/// Mensagens por conversa na leitura (J1.5, D19): as 50 mais novas da janela.
const PER_CHAT: usize = 50;
/// A janela de leitura (J1.5, D19): na primeira leitura e na volta de uma pausa (PC desligado), só
/// as últimas 48 h.
pub const WINDOW_MS: i64 = 48 * 3_600_000;
/// Quantas mensagens se pede à ponte por conversa para poder contar o que a janela deixa de fora.
/// A ponte não informa o total de uma conversa, só devolve páginas (teto dela: 500); 200 mantém a
/// resposta bem abaixo do teto de 2 MiB do `Http`. Uma conversa que enche o pedido vira "e mais
/// mensagens" sem número.
const ASK: usize = 200;
/// Conversas lidas por ciclo: as mais recentes primeiro, o resto no ciclo seguinte.
const CHATS_PER_CYCLE: usize = 40;
/// Intervalo mínimo de um vigia (D10): um minuto.
const CYCLE: Duration = Duration::from_secs(60);
/// EXCEÇÃO ao mínimo de 1 minuto dos vigias (AGENTS.md, D10), restrita ao caso da resposta do dono ao
/// clique: só enquanto há um cartão de aprovação pendente no chat próprio (`has_pending_tickets`, janela de
/// 108 s) e nunca em pausa, o laço lê o chat próprio a cada 5 s para que "1"/"2" valham logo. Sem cartão
/// pendente o ritmo volta a `CYCLE` (1 min); não é um laço geral nem lê outros chats.
const APPROVAL_POLL: Duration = Duration::from_secs(5);

static APPROVAL_WAKE: LazyLock<tokio::sync::Notify> = LazyLock::new(tokio::sync::Notify::new);

/// Acorda o laço da ponte pessoal para começar a leitura rápida do chat próprio durante um pedido.
pub fn wake_approval_poll() {
    APPROVAL_WAKE.notify_one();
}

// ── Preferências ──────────────────────────────────────────────────────────────

/// Escolhas do dono, em `whatsapp-pessoal.json` ao lado do `settings.json`. Só ids de conversa
/// (como o "Ignorar" do Orbit); nenhum texto, nome ou segredo.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PessoalPrefs {
    pub enabled: bool,
    /// A porta da ponte pessoal (127.0.0.1); nunca a do Orbit (8080).
    pub port: u16,
    /// A porta do Approval Gate dela (a J3 usa); tem de ser outra que a da ponte.
    pub approval_port: u16,
    /// O Lumen inicia a ponte em `bridge_path` sozinho.
    pub auto_start: bool,
    pub bridge_path: String,
    /// Grupos que o dono ligou para leitura.
    pub groups_on: Vec<String>,
    /// Conversas (individuais ou grupos) marcadas "não ler".
    pub no_read: Vec<String>,
}

impl Default for PessoalPrefs {
    fn default() -> Self {
        PessoalPrefs {
            enabled: false,
            port: DEFAULT_PORT,
            approval_port: DEFAULT_APPROVAL_PORT,
            auto_start: false,
            bridge_path: String::new(),
            groups_on: vec![],
            no_read: vec![],
        }
    }
}

fn clean_ids(ids: &mut Vec<String>) {
    for id in ids.iter_mut() {
        *id = model::normalized(id.trim());
    }
    ids.retain(|id| !id.is_empty() && id.len() <= 128);
    ids.sort();
    ids.dedup();
    ids.truncate(500);
}

impl PessoalPrefs {
    /// O que um arquivo (ou a tela) pode trazer, de volta para dentro das regras.
    pub fn cleaned(mut self) -> PessoalPrefs {
        if self.port < 1024 {
            self.port = DEFAULT_PORT;
        }
        if self.approval_port < 1024 || self.approval_port == self.port {
            self.approval_port = if self.port == DEFAULT_APPROVAL_PORT {
                DEFAULT_APPROVAL_PORT + 1
            } else {
                DEFAULT_APPROVAL_PORT
            };
        }
        clean_ids(&mut self.groups_on);
        clean_ids(&mut self.no_read);
        self.bridge_path = self.bridge_path.trim().to_string();
        self
    }

    pub fn url(&self) -> String {
        format!("http://127.0.0.1:{}", self.port)
    }
}

fn prefs_path() -> PathBuf {
    crate::platform::config_dir().join("whatsapp-pessoal.json")
}

pub fn load_prefs() -> PessoalPrefs {
    std::fs::read(prefs_path())
        .ok()
        .and_then(|b| serde_json::from_slice::<PessoalPrefs>(&b).ok())
        .unwrap_or_default()
        .cleaned()
}

fn save_prefs(prefs: &PessoalPrefs) {
    let path = prefs_path();
    let Some(dir) = path.parent() else { return };
    let temp = path.with_extension(format!("json.lumen-{}", std::process::id()));
    let written = crate::platform::ensure_private_dir(dir)
        .and_then(|()| serde_json::to_vec_pretty(prefs).map_err(std::io::Error::other))
        .and_then(|json| std::fs::write(&temp, json))
        .and_then(|()| std::fs::rename(&temp, &path));
    if written.is_err() {
        let _ = std::fs::remove_file(&temp);
        audit("prefs-nao-gravadas", None, 0);
    }
}

// ── A regra de quem é lido (J1.3, D12) ────────────────────────────────────────

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Reason {
    /// Conversa individual: lida.
    Individual,
    /// Grupo que o dono ligou: lido.
    GroupOn,
    /// Grupo que o dono não ligou: ignorado.
    GroupOff,
    /// Marcada "não ler": ignorada, grupo ou não.
    NoRead,
    /// Status, lista de transmissão, canal, chamada: não é uma conversa.
    NotAChat,
}

impl Reason {
    pub fn reads(self) -> bool {
        matches!(self, Reason::Individual | Reason::GroupOn)
    }
}

/// O chat "Mensagem para você mesmo": o do número da própria conta vinculada (J7).
pub fn is_own_chat(chat: &str, me: Option<&str>) -> bool {
    let Some(me) = me else { return false };
    !model::is_group(chat) && model::same_user(chat, me)
}

pub fn decide(jid: &str, prefs: &PessoalPrefs) -> Reason {
    let jid = model::normalized(jid);
    let server = jid.split_once('@').map_or("", |(_, s)| s);
    if !model::is_conversation(&jid) || !matches!(server, "s.whatsapp.net" | "lid" | "g.us") {
        return Reason::NotAChat;
    }
    if prefs.no_read.contains(&jid) {
        return Reason::NoRead;
    }
    if model::is_group(&jid) {
        return if prefs.groups_on.contains(&jid) {
            Reason::GroupOn
        } else {
            Reason::GroupOff
        };
    }
    Reason::Individual
}

// ── Leitura da ponte ──────────────────────────────────────────────────────────

/// Uma linha da lista dos Ajustes: quem é, se é lido e por quê. O nome vem da ponte e só vive na
/// memória e na tela.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatRow {
    pub id: String,
    pub name: String,
    pub group: bool,
    pub reason: Reason,
    /// Quantas mensagens a cópia cifrada tem dela.
    pub copied: usize,
    /// O que a janela de 48 h / 50 mensagens deixou de fora ("e mais N mensagens"): só contagem.
    pub more: More,
}

#[derive(Debug)]
pub struct Fetched {
    pub chat: String,
    pub name: String,
    pub messages: Vec<Message>,
    /// O que ficou de fora da janela nesta leitura.
    pub more: More,
    /// A mensagem mais nova que a ponte devolveu (ms), mesmo que a janela a tenha deixado de fora:
    /// o cursor anda até ela, senão uma conversa só de mensagens velhas seria pedida a cada ciclo.
    pub newest_ms: i64,
}

/// A janela de uma leitura (J1.5): o que entra e o que ficou de fora.
#[derive(Debug, PartialEq)]
pub struct Windowed {
    pub kept: Vec<Message>,
    pub more: More,
}

/// Aplica a janela às mensagens pedidas à ponte (`ask` é o `limit` do pedido; `cursor_ms` o que a
/// cópia já tem): entram só as das últimas 48 h antes de `now_ms` e, delas, as `PER_CHAT` mais novas.
/// As novas que ficaram de fora viram a contagem de "e mais N mensagens"; se o pedido veio cheio,
/// a ponte pode ter mais do que veio e a contagem vira "sem número". `now_ms` vem de quem chama
/// (relógio injetável nos testes).
pub fn window(mut messages: Vec<Message>, now_ms: i64, cursor_ms: i64, ask: usize) -> Windowed {
    messages.sort_by_key(|m| m.date);
    let capped = messages.len() >= ask;
    let new_total = messages.iter().filter(|m| m.date > cursor_ms).count();
    let from = now_ms.saturating_sub(WINDOW_MS);
    messages.retain(|m| m.date >= from);
    let skip = messages.len().saturating_sub(PER_CHAT);
    let kept: Vec<Message> = messages.split_off(skip);
    let kept_new = kept.iter().filter(|m| m.date > cursor_ms).count();
    let omitted = new_total.saturating_sub(kept_new);
    Windowed {
        kept,
        more: More {
            count: u32::try_from(omitted).unwrap_or(u32::MAX),
            unknown: capped,
        },
    }
}

#[derive(Debug, Default)]
pub struct Fetch {
    pub rows: Vec<ChatRow>,
    pub fetched: Vec<Fetched>,
}

/// O rótulo de uma mensagem que não é texto (a J1.6 troca o áudio pela transcrição).
pub(super) fn media_label(media: &Media) -> &'static str {
    match media {
        Media::None => "",
        Media::Image => "[imagem]",
        Media::Video => "[vídeo]",
        Media::Audio { .. } | Media::Voice { .. } => "[áudio]",
        Media::Document { .. } => "[documento]",
        Media::Sticker => "[figurinha]",
        Media::Location => "[localização]",
        Media::Contact => "[contato]",
        Media::Other => "[mensagem]",
    }
}

/// O tipo de mídia que o painel sabe mostrar; vazio nos outros.
fn media_kind(media: &Media) -> &'static str {
    match media {
        Media::Image => "image",
        Media::Sticker => "sticker",
        Media::Audio { .. } => "audio",
        Media::Voice { .. } => "voice",
        Media::Video => "video",
        Media::Document { .. } => "document",
        _ => "",
    }
}

fn to_stored(m: &Message) -> Option<StoredMessage> {
    let text = if m.text.trim().is_empty() {
        media_label(&m.media).to_string()
    } else {
        m.text.clone()
    };
    if text.is_empty() {
        return None;
    }
    Some(StoredMessage {
        id: m.id.clone(),
        sender: m.sender.clone(),
        sender_name: m.sender_name.clone(),
        text,
        ts: m.date,
        from_me: m.from_me,
        media: media_kind(&m.media).into(),
    })
}

/// Pede à ponte a lista de conversas e, das que a regra deixa ler e que mexeram desde o cursor, as
/// mensagens novas. Só GET. Uma conversa que a ponte recusa é pulada; a ponte fora do ar aborta.
pub async fn fetch(
    provider: &Provider,
    prefs: &PessoalPrefs,
    cursors: &HashMap<String, i64>,
    copied: &HashMap<String, usize>,
    me: Option<&str>,
    now_ms: i64,
) -> Result<Fetch, WaError> {
    let chats = provider.bridge_chats(CHATS_LIMIT).await?;
    let mut out = Fetch::default();
    let mut eligible = Vec::new();
    for (jid, name, last_ms) in chats {
        let id = model::normalized(&jid);
        // J7: o chat consigo mesmo é do painel do ajudante: fora da cópia cifrada, do quadro e dos avisos.
        let reason = if is_own_chat(&id, me) {
            Reason::NotAChat
        } else {
            decide(&id, prefs)
        };
        out.rows.push(ChatRow {
            id: id.clone(),
            name: name.clone(),
            group: model::is_group(&id),
            reason,
            copied: copied.get(&id).copied().unwrap_or(0),
            more: More::default(),
        });
        if !reason.reads() || eligible.len() >= CHATS_PER_CYCLE {
            continue;
        }
        let cursor = cursors.get(&id).copied().unwrap_or(0);
        if cursor > 0 && last_ms <= cursor {
            continue;
        }
        eligible.push((jid, id, name, cursor));
    }
    let results = provider::fetch_bounded(
        eligible,
        provider::BATCH_CONCURRENCY,
        |(jid, id, name, cursor)| async move {
            provider
                .bridge_messages(&jid, ASK, (cursor > 0).then_some(cursor), me)
                .await
                .map(|messages| (id, name, cursor, messages))
        },
        |err| matches!(err, WaError::Unreachable),
    )
    .await?;
    for result in results {
        let Ok((id, name, cursor, messages)) = result else {
            continue;
        };
        let newest_ms = messages.iter().map(|m| m.date).max().unwrap_or(0);
        let Windowed { kept, more } = window(messages, now_ms, cursor, ASK);
        out.fetched.push(Fetched {
            chat: id,
            name,
            messages: kept,
            more,
            newest_ms,
        });
    }
    Ok(out)
}

/// Guarda o lido no armazenamento (ainda em memória; `Store::save` grava). Quantas mensagens novas.
/// Uma mensagem que já está na cópia com a transcrição do áudio não volta a ser só o rótulo.
pub fn apply(store: &mut Store, fetched: Vec<Fetched>) -> usize {
    let mut added = 0;
    for f in fetched {
        let stored: Vec<StoredMessage> = f
            .messages
            .iter()
            .filter(|m| {
                !(matches!(m.media, Media::Audio { .. } | Media::Voice { .. })
                    && m.text.trim().is_empty()
                    && store.has_message(&f.chat, &m.id))
            })
            .filter_map(to_stored)
            .collect();
        added += store.upsert(&f.chat, &f.name, stored);
        store.note_more(&f.chat, f.more);
        store.advance_cursor(&f.chat, f.newest_ms);
    }
    added
}

// ── A ponte como processo (J1.1, J1.2) ────────────────────────────────────────

/// A pasta de dados da ponte pessoal: sessão do aparelho vinculado, banco, mídia, segredo do
/// Approval Gate. Nunca a do Orbit.
pub fn bridge_dir() -> PathBuf {
    crate::platform::local_dir().join("Ponte")
}

/// O ambiente com que a 2ª instância sobe (J1.1). Tudo explícito e vazio onde a ponte leria o
/// `.env` da outra instância (o processo vence o arquivo, mesmo com valor vazio).
pub fn bridge_env(
    dir: &Path,
    port: u16,
    approval_port: u16,
    self_send: bool,
) -> Vec<(String, String)> {
    let p = |rel: &str| dir.join(rel).to_string_lossy().into_owned();
    let v = |k: &str, val: String| (k.to_string(), val);
    vec![
        v("WHATSAPP_BRIDGE_HOST", "127.0.0.1".into()),
        v("WHATSAPP_BRIDGE_PORT", port.to_string()),
        v("WHATSAPP_APPROVAL_PORT", approval_port.to_string()),
        // messages.db e session.db (o aparelho vinculado) ficam juntos, na pasta do banco.
        v("WHATSAPP_DB_PATH", p("store/messages.db")),
        v("WHATSAPP_MEDIA_PATH", p("media")),
        v("WHATSAPP_BACKUP_PATH", p("store/backups")),
        v("WHATSAPP_AUDIT_LOG_PATH", p("audit.log")),
        v("WHATSAPP_BRIDGE_LOG", p("bridge.log")),
        v("WHATSAPP_APPROVAL_SECRET_PATH", p("approval.secret")),
        v("WHATSAPP_KEYCHAIN_ACCOUNT", KEYCHAIN_ACCOUNT.into()),
        v("WHATSAPP_TOAST_NOTIFICATIONS", "false".into()),
        // A transcrição dos áudios é do Lumen (J1.6, com o modelo do ditado), não da ponte.
        v("WHATSAPP_WHISPER_BACKEND", "off".into()),
        // A ponte guarda em disco, sem cifra, o anexo que entrega ao Lumen: o mínimo da ponte
        // (1 dia, varredura de hora em hora) limita quanto tempo esse arquivo fica (D24).
        v("WHATSAPP_MEDIA_RETENTION_DAYS", "1".into()),
        // Vazios de propósito: nada de webhook, canal do aparelho, painel ou origens do Orbit.
        v("WHATSAPP_WEBHOOK_URL", String::new()),
        v("WHATSAPP_DB_KEY", String::new()),
        v("WHATSAPP_DEVICE_SECRET_PATH", String::new()),
        v("WHATSAPP_ORBIT_URL", String::new()),
        v("ORBIT_URL", String::new()),
        v("WHATSAPP_ALLOWED_ORIGINS", String::new()),
        v("WHATSAPP_APPROVAL_PUBLIC_ORIGIN", String::new()),
        v("WHATSAPP_APPROVAL_PARENT_ORIGINS", String::new()),
        v("WHATSAPP_APPROVAL_REMOTE_HOST", String::new()),
        v("WHATSAPP_SUGGEST_COMMAND", "off".into()),
        // J7.1: a rota de envio **só para o próprio número** (`POST /api/self-send`) existe apenas
        // nesta instância e só quando o dono ligou o chat próprio. A do Orbit nunca a recebe.
        v(
            "WHATSAPP_SELF_SEND",
            if self_send { "1" } else { "0" }.into(),
        ),
    ]
}

struct Child1 {
    child: Option<Child>,
    last_start: Option<Instant>,
    launched_with: Option<String>,
}

static BRIDGE: Mutex<Child1> = Mutex::new(Child1 {
    child: None,
    last_start: None,
    launched_with: None,
});

fn bridge_alive(s: &mut Child1) -> bool {
    s.child
        .as_mut()
        .is_some_and(|c| matches!(c.try_wait(), Ok(None)))
}

fn stop_bridge_locked(s: &mut Child1) {
    s.launched_with = None;
    let Some(mut child) = s.child.take() else {
        return;
    };
    let _ = child.kill();
    let _ = child.wait();
}

/// Só a ponte que o Lumen mesmo iniciou é parada por ele; uma que o dono subiu à mão nunca.
pub fn stop_bridge() {
    stop_bridge_locked(&mut BRIDGE.lock().unwrap_or_else(PoisonError::into_inner));
}

fn sync_bridge(prefs: &PessoalPrefs) {
    let mut s = BRIDGE.lock().unwrap_or_else(PoisonError::into_inner);
    if !prefs.enabled || !prefs.auto_start {
        stop_bridge_locked(&mut s);
        return;
    }
    let path = PathBuf::from(&prefs.bridge_path);
    if prefs.bridge_path.is_empty() || !super::process::is_runnable(&path) {
        audit("ponte-sem-binario", None, 0);
        stop_bridge_locked(&mut s);
        return;
    }
    let self_send = crate::chat_proprio::enabled();
    let signature = format!(
        "{}|{}|{}|{}",
        path.to_string_lossy(),
        prefs.port,
        prefs.approval_port,
        self_send
    );
    if bridge_alive(&mut s) {
        if s.launched_with.as_deref() == Some(&signature) {
            return;
        }
        stop_bridge_locked(&mut s);
    } else if s.launched_with.as_deref() == Some(&signature)
        && s.last_start.is_some_and(|t| t.elapsed() < CYCLE)
    {
        return;
    }
    let dir = bridge_dir();
    if crate::platform::ensure_private_dir(&dir).is_err() {
        audit("ponte-sem-pasta", None, 0);
        return;
    }
    let mut cmd = Command::new(&path);
    cmd.current_dir(&dir)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    // O que o Lumen herdou de WHATSAPP_* (de um terminal do Orbit, por exemplo) não passa.
    for (key, _) in std::env::vars_os() {
        if key
            .to_string_lossy()
            .to_ascii_uppercase()
            .starts_with("WHATSAPP_")
        {
            cmd.env_remove(&key);
        }
    }
    for (key, value) in bridge_env(&dir, prefs.port, prefs.approval_port, self_send) {
        cmd.env(key, value);
    }
    crate::platform::no_console(&mut cmd);
    match cmd.spawn() {
        Ok(child) => {
            crate::platform::job::adopt_std(&child);
            audit("ponte-iniciada", None, 0);
            s.child = Some(child);
            s.launched_with = Some(signature);
        }
        Err(_) => audit("ponte-nao-iniciou", None, 0),
    }
    s.last_start = Some(Instant::now());
}

// ── O log (J1.7) ──────────────────────────────────────────────────────────────

/// A linha que vai para o log: o quê, uma etiqueta opaca da conversa e uma contagem. Nada mais
/// entra no log deste módulo (um teste confere).
pub fn audit_line(what: &'static str, chat: Option<&str>, n: usize) -> String {
    match chat {
        Some(c) => format!("pessoal: {what} chat={} n={n}", store::tag(c)),
        None => format!("pessoal: {what} n={n}"),
    }
}

pub(super) fn audit(what: &'static str, chat: Option<&str>, n: usize) {
    crate::log::line(audit_line(what, chat, n));
}

// ── O controlador ─────────────────────────────────────────────────────────────

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum PessoalLink {
    Off,
    /// A ponte está de pé e ainda conectando ao WhatsApp.
    Connecting,
    /// A ponte responde mas nenhum aparelho está vinculado ao número.
    NoDevice,
    Connected,
    /// Nada responde na porta: a ponte está fora do ar.
    Down,
    BadUrl,
    /// A ponte respondeu com erro (o texto de erro dela, nunca de mensagem).
    Failed {
        detail: String,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum StoreState {
    Ok,
    /// O cofre do Windows não deu a chave: nada é lido nem gravado.
    NoKey,
    /// O arquivo antigo não abriu com a chave atual: foi posto de lado e a cópia recomeçou.
    Reset,
}

struct State {
    prefs: PessoalPrefs,
    provider: Option<Arc<Provider>>,
    generation: u64,
    link: PessoalLink,
    me: Option<String>,
    store: Option<Store>,
    store_rev: u64,
    store_state: StoreState,
    rows: Vec<ChatRow>,
    last_sync_ms: i64,
    busy: bool,
    /// Os áudios por transcrever (J1.6) e a geração do trabalhador que os consome, se há um.
    audio: voz::Queue,
    audio_worker: Option<u64>,
}

static STATE: LazyLock<Mutex<State>> = LazyLock::new(|| {
    Mutex::new(State {
        prefs: PessoalPrefs::default(),
        provider: None,
        generation: 0,
        link: PessoalLink::Off,
        me: None,
        store: None,
        store_rev: 0,
        store_state: StoreState::Ok,
        rows: vec![],
        last_sync_ms: 0,
        busy: false,
        audio: voz::Queue::default(),
        audio_worker: None,
    })
});

static APP: OnceLock<AppHandle> = OnceLock::new();

fn st() -> MutexGuard<'static, State> {
    STATE.lock().unwrap_or_else(PoisonError::into_inner)
}

/// O que os Ajustes mostram.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PessoalView {
    pub prefs: PessoalPrefs,
    pub link: PessoalLink,
    /// O número deste aparelho vinculado, quando conectado.
    pub me: Option<String>,
    pub chats: Vec<ChatRow>,
    pub stored_messages: usize,
    pub stored_chats: usize,
    pub store: StoreState,
    pub last_sync_ms: i64,
    /// Quantos áudios esperam a transcrição (só a contagem).
    pub audio_queued: usize,
    pub bridge_running: bool,
    pub default_port: u16,
    pub default_approval_port: u16,
    /// Onde a ponte pessoal guarda a sessão do aparelho vinculado.
    pub bridge_dir: String,
}

impl State {
    fn more_of(&self, chat: &str) -> More {
        self.store
            .as_ref()
            .and_then(|s| s.chat(chat))
            .map(|c| c.more)
            .unwrap_or_default()
    }

    fn view(&self) -> PessoalView {
        let copies: HashMap<String, usize> = self
            .store
            .as_ref()
            .map(|s| s.counts().into_iter().collect())
            .unwrap_or_default();
        let mut chats: Vec<ChatRow> = self
            .rows
            .iter()
            .map(|r| ChatRow {
                reason: decide(&r.id, &self.prefs),
                copied: copies.get(&r.id).copied().unwrap_or(0),
                more: self.more_of(&r.id),
                ..r.clone()
            })
            .collect();
        // O que as preferências lembram e a ponte não listou agora: só o id.
        for id in self.prefs.groups_on.iter().chain(self.prefs.no_read.iter()) {
            if !chats.iter().any(|r| &r.id == id) {
                chats.push(ChatRow {
                    id: id.clone(),
                    name: model::display_number(id),
                    group: model::is_group(id),
                    reason: decide(id, &self.prefs),
                    copied: copies.get(id).copied().unwrap_or(0),
                    more: self.more_of(id),
                });
            }
        }
        PessoalView {
            prefs: self.prefs.clone(),
            link: self.link.clone(),
            me: self.me.as_deref().map(model::display_number),
            chats,
            stored_messages: self.store.as_ref().map_or(0, Store::total_messages),
            stored_chats: copies.len(),
            store: self.store_state,
            last_sync_ms: self.last_sync_ms,
            audio_queued: self.audio.len(),
            bridge_running: bridge_alive(
                &mut BRIDGE.lock().unwrap_or_else(PoisonError::into_inner),
            ),
            default_port: DEFAULT_PORT,
            default_approval_port: DEFAULT_APPROVAL_PORT,
            bridge_dir: bridge_dir().to_string_lossy().into_owned(),
        }
    }
}

pub(super) fn changed() {
    let Some(app) = APP.get() else { return };
    let view = st().view();
    let _ = app.emit_to(crate::HUB_LABEL, SETTINGS_EVENT, view);
    let _ = app.emit_to(crate::island::WINDOW_LABEL, SETTINGS_EVENT, ());
}

/// Abre o armazenamento com a chave do Credential Manager. Um arquivo que não abre é posto de lado
/// (nunca apagado) e a cópia recomeça: a ponte ainda tem as mensagens.
fn open_store(path: &Path, key: [u8; 32]) -> (Option<Store>, StoreState) {
    match Store::open(path, key) {
        Ok(store) => (Some(store), StoreState::Ok),
        Err(StoreError::Unreadable) => {
            let aside = path.with_extension("lumen.ilegivel");
            let _ = std::fs::remove_file(&aside);
            let _ = std::fs::rename(path, &aside);
            audit("arquivo-ilegivel-posto-de-lado", None, 0);
            (Store::open(path, key).ok(), StoreState::Reset)
        }
        Err(StoreError::Io) => (None, StoreState::NoKey),
    }
}

fn ensure_store(s: &mut State) {
    if s.store.is_some() {
        return;
    }
    let Some(key) = store::load_or_create_key() else {
        s.store_state = StoreState::NoKey;
        return;
    };
    let (opened, state) = open_store(&store::path(), key);
    s.store = opened;
    s.store_state = if s.store.is_some() {
        state
    } else {
        StoreState::NoKey
    };
}

struct WriterSlot {
    pending: Option<(u64, StoreSnapshot)>,
    latest_rev: u64,
    flushed_rev: u64,
    writing: bool,
    failed: bool,
    retry_gen: u64,
    handled_retry: u64,
    closed: bool,
}

struct WriterShared {
    slot: Mutex<WriterSlot>,
    cvar: Condvar,
}

/// Escritor serializado em segundo plano: mantém só o snapshot mais novo (coalescendo rajadas),
/// nunca adquire `STATE` e evita que revisões antigas sobrescrevam revisões mais novas em disco.
struct StoreWriter {
    shared: Arc<WriterShared>,
    thread: Option<JoinHandle<()>>,
}

impl StoreWriter {
    fn new(on_error: impl Fn() + Send + 'static) -> Self {
        let shared = Arc::new(WriterShared {
            slot: Mutex::new(WriterSlot {
                pending: None,
                latest_rev: 0,
                flushed_rev: 0,
                writing: false,
                failed: false,
                retry_gen: 0,
                handled_retry: 0,
                closed: false,
            }),
            cvar: Condvar::new(),
        });
        let bg = shared.clone();
        let run = move || {
            loop {
                let (rev, snapshot, attempt_retry) = {
                    let mut slot = bg.slot.lock().unwrap_or_else(PoisonError::into_inner);
                    while (slot.pending.is_none() || slot.failed) && !slot.closed {
                        slot = bg.cvar.wait(slot).unwrap_or_else(PoisonError::into_inner);
                    }
                    if slot.closed && (slot.pending.is_none() || slot.failed) {
                        return;
                    }
                    let Some((rev, snapshot)) = slot.pending.take() else {
                        continue;
                    };
                    slot.writing = true;
                    (rev, snapshot, slot.retry_gen)
                };
                match snapshot.write() {
                    Ok(()) => {
                        let mut slot = bg.slot.lock().unwrap_or_else(PoisonError::into_inner);
                        slot.writing = false;
                        slot.flushed_rev = slot.flushed_rev.max(rev);
                        slot.handled_retry = slot.handled_retry.max(attempt_retry);
                        bg.cvar.notify_all();
                    }
                    Err(_) => {
                        on_error();
                        let mut slot = bg.slot.lock().unwrap_or_else(PoisonError::into_inner);
                        slot.writing = false;
                        slot.handled_retry = slot.handled_retry.max(attempt_retry);
                        // Sem revisão mais nova na fila, mantém o snapshot falho para uma tentativa
                        // futura ou no `flush`, sem travar em loop apertado nem readquirir `STATE`.
                        if slot.pending.is_none() {
                            slot.pending = Some((rev, snapshot));
                            slot.failed = true;
                        }
                        bg.cvar.notify_all();
                    }
                }
            }
        };
        let handle = std::thread::Builder::new()
            .name("pessoal-store-writer".into())
            .spawn(run)
            .expect("falha ao iniciar escritor do armazenamento pessoal");
        StoreWriter {
            shared,
            thread: Some(handle),
        }
    }

    fn enqueue(&self, rev: u64, snapshot: StoreSnapshot) {
        let mut slot = self
            .shared
            .slot
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        if rev <= slot.latest_rev {
            return;
        }
        slot.latest_rev = rev;
        slot.pending = Some((rev, snapshot));
        slot.failed = false;
        self.shared.cvar.notify_all();
    }

    fn flush(&self) {
        let mut slot = self
            .shared
            .slot
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        if slot.failed && slot.pending.is_some() {
            slot.failed = false;
            slot.retry_gen += 1;
            self.shared.cvar.notify_all();
        }
        let target_retry = slot.retry_gen;
        while slot.writing
            || (slot.pending.is_some() && (!slot.failed || slot.handled_retry < target_retry))
        {
            slot = self
                .shared
                .cvar
                .wait(slot)
                .unwrap_or_else(PoisonError::into_inner);
        }
    }
}

impl Drop for StoreWriter {
    fn drop(&mut self) {
        {
            let mut slot = self
                .shared
                .slot
                .lock()
                .unwrap_or_else(PoisonError::into_inner);
            slot.closed = true;
            self.shared.cvar.notify_all();
        }
        if let Some(handle) = self.thread.take() {
            let _ = handle.join();
        }
    }
}

static STORE_WRITER: OnceLock<StoreWriter> = OnceLock::new();

fn store_writer() -> &'static StoreWriter {
    STORE_WRITER.get_or_init(|| StoreWriter::new(|| audit("copia-nao-gravada", None, 0)))
}

fn take_pending_save(s: &mut State) -> Option<(u64, StoreSnapshot)> {
    let snapshot = s.store.as_mut()?.take_dirty_snapshot()?;
    s.store_rev += 1;
    Some((s.store_rev, snapshot))
}

fn queue_save(pending: Option<(u64, StoreSnapshot)>) {
    if let Some((rev, snapshot)) = pending {
        store_writer().enqueue(rev, snapshot);
    }
}

/// Espera toda gravação pendente (ou falha retida) terminar em disco; chamar fora do lock `STATE`.
pub(super) fn flush_saves() {
    if let Some(writer) = STORE_WRITER.get() {
        writer.flush();
    }
}

/// Chaves `(chat, id)` de áudios ainda na fila ou em transcrição ativa (J1.6).
pub(super) fn pending_audio_keys() -> HashSet<(String, String)> {
    st().audio.pending_keys()
}

/// A cópia cifrada para a J2 (resumos, rascunhos, kanban): `None` enquanto ela não está aberta
/// (WhatsApp pessoal desligado, ou o cofre do Windows sem chave).
pub(crate) fn with_store<R>(f: impl FnOnce(&mut Store) -> R) -> Option<R> {
    let mut s = st();
    s.store.as_mut().map(f)
}

/// O mesmo, gravando o arquivo cifrado depois (fora do lock `STATE`, só quando houve mudança).
pub(crate) fn with_store_saved<R>(f: impl FnOnce(&mut Store) -> R) -> Option<R> {
    let (out, pending) = {
        let mut s = st();
        let out = s.store.as_mut().map(f);
        let pending = if out.is_some() {
            take_pending_save(&mut s)
        } else {
            None
        };
        (out, pending)
    };
    queue_save(pending);
    out
}

/// J7: a ponte pessoal ligada e conectada, com o número da conta vinculada: por onde o Lumen fala
/// com o dono no chat próprio. `None` com a ponte fora do ar ou sem aparelho.
pub(crate) fn own_channel() -> Option<(Arc<Provider>, String)> {
    let s = st();
    if s.link != PessoalLink::Connected {
        return None;
    }
    Some((
        s.provider.clone()?,
        s.me.clone().filter(|m| !m.trim().is_empty())?,
    ))
}

/// J7: a escolha do chat próprio mudou o ambiente da ponte (`WHATSAPP_SELF_SEND`): reinicia a que
/// o Lumen iniciou, na hora certa.
pub(crate) fn bridge_settings_changed() {
    settings_changed();
}

/// A ponte pessoal ligada, se há uma (J2.4: a criação do rascunho de envio vai por ela).
pub(crate) fn provider() -> Option<Arc<Provider>> {
    st().provider.clone()
}

/// A porta do Approval Gate configurada: o único lugar para onde o Lumen abre o navegador (J2.4).
pub(super) fn approval_port() -> u16 {
    st().prefs.approval_port
}

/// Chamado uma vez na abertura do Lumen.
pub fn start(app: &AppHandle) {
    let _ = APP.set(app.clone());
    // Sobras de um Lumen que fechou no meio de um áudio (J1.6): o temporário é sempre descartável.
    let _ = std::fs::remove_dir_all(voz_tmp_dir());
    st().prefs = load_prefs();
    update();
}

/// O Lumen fecha: a ponte que ele iniciou vai junto e a memória é esquecida.
pub fn shutdown() {
    let pending = {
        let mut s = st();
        let pending = take_pending_save(&mut s);
        s.generation += 1;
        s.provider = None;
        s.store = None;
        s.audio.clear();
        pending
    };
    queue_save(pending);
    flush_saves();
    stop_bridge();
}

fn update() {
    let (run, running) = {
        let s = st();
        (s.prefs.enabled, s.provider.is_some())
    };
    if run && !running {
        begin();
    } else if !run && running {
        stop();
        changed();
    } else {
        changed();
    }
}

fn settings_changed() {
    stop();
    update();
}

fn begin() {
    let prefs = st().prefs.clone();
    let Some(base) = provider::parse_base(&prefs.url()) else {
        st().link = PessoalLink::BadUrl;
        changed();
        return;
    };
    let Ok(provider) = Provider::new(Kind::Pessoal, base, None) else {
        st().link = PessoalLink::Down;
        changed();
        return;
    };
    let gen = {
        let mut s = st();
        ensure_store(&mut s);
        s.provider = Some(Arc::new(provider));
        s.generation += 1;
        s.link = PessoalLink::Connecting;
        s.generation
    };
    let launch = prefs.clone();
    tauri::async_runtime::spawn_blocking(move || sync_bridge(&launch));
    tauri::async_runtime::spawn(async move {
        loop {
            if st().generation != gen {
                break;
            }
            if !crate::integrations::PAUSED.load(Ordering::Relaxed) {
                cycle(gen).await;
            }
            let next_cycle = tokio::time::Instant::now() + CYCLE;
            loop {
                if st().generation != gen {
                    return;
                }
                let now = tokio::time::Instant::now();
                if now >= next_cycle {
                    break;
                }
                let remaining = next_cycle.saturating_duration_since(now);
                if crate::chat_proprio::has_pending_tickets()
                    && !crate::integrations::PAUSED.load(Ordering::Relaxed)
                {
                    let wait = remaining.min(APPROVAL_POLL);
                    tokio::time::sleep(wait).await;
                    if st().generation != gen {
                        return;
                    }
                    if crate::chat_proprio::has_pending_tickets()
                        && !crate::integrations::PAUSED.load(Ordering::Relaxed)
                    {
                        if let Some((provider, me)) = own_channel() {
                            crate::chat_proprio::after_cycle(provider, me).await;
                        }
                    }
                } else {
                    tokio::select! {
                        () = tokio::time::sleep(remaining) => break,
                        () = APPROVAL_WAKE.notified() => {}
                    }
                }
            }
        }
    });
    changed();
}

fn stop() {
    {
        let mut s = st();
        s.generation += 1;
        s.provider = None;
        s.link = PessoalLink::Off;
        s.me = None;
        s.rows.clear();
        s.busy = false;
        s.audio.clear();
    }
    // Desligada, a ponte que o Lumen iniciou vai embora; só mudou a configuração: `sync_bridge`
    // reinicia na hora certa (parar aqui disputaria com o início).
    if !st().prefs.enabled {
        tauri::async_runtime::spawn_blocking(stop_bridge);
    }
}

fn link_of_error(error: &WaError) -> PessoalLink {
    match error {
        WaError::Unreachable => PessoalLink::Down,
        WaError::Unauthorized | WaError::NotLoggedIn => PessoalLink::NoDevice,
        WaError::Refused(why) => PessoalLink::Failed {
            detail: why.clone(),
        },
    }
}

/// Uma passada: como está a ponte e, se conectada, o que há de novo nas conversas lidas.
async fn cycle(gen: u64) {
    let (provider, prefs) = {
        let mut s = st();
        let Some(p) = s.provider.clone() else { return };
        if s.generation != gen || s.busy {
            return;
        }
        s.busy = true;
        (p, s.prefs.clone())
    };
    let status = provider.status().await;
    let ready = {
        let mut s = st();
        if s.generation != gen {
            return;
        }
        match &status {
            Ok(status) => {
                s.me = status.me.clone();
                s.link = match status.link {
                    Link::Connected => PessoalLink::Connected,
                    Link::Connecting => PessoalLink::Connecting,
                    Link::NeedsQr => PessoalLink::NoDevice,
                };
            }
            Err(error) => {
                s.link = link_of_error(error);
                s.me = None;
            }
        }
        s.link == PessoalLink::Connected && s.store.is_some()
    };
    if ready {
        let (cursors, copied, me) = {
            let s = st();
            let store = s.store.as_ref();
            (
                store.map(Store::cursors).unwrap_or_default(),
                store
                    .map(|st| st.counts().into_iter().collect::<HashMap<_, _>>())
                    .unwrap_or_default(),
                s.me.clone(),
            )
        };
        let result = fetch(
            &provider,
            &prefs,
            &cursors,
            &copied,
            me.as_deref(),
            super::gateway::now_ms(),
        )
        .await;
        let pending = {
            let mut s = st();
            if s.generation != gen {
                return;
            }
            match result {
                Ok(fetch) => {
                    // A regra pode ter mudado durante a leitura: só entra o que ela ainda deixa.
                    let current = s.prefs.clone();
                    let allowed: Vec<Fetched> = fetch
                        .fetched
                        .into_iter()
                        .filter(|f| decide(&f.chat, &current).reads())
                        .collect();
                    let read = allowed.len();
                    s.rows = fetch.rows;
                    // Os áudios novos (ainda sem cópia) esperam a transcrição, os curtos na frente (J1.6).
                    let jobs: Vec<voz::Job> = {
                        let store = s.store.as_ref();
                        allowed
                            .iter()
                            .flat_map(|f| voz::jobs_from(&f.messages))
                            .filter(|j| !store.is_some_and(|st| st.has_message(&j.chat, &j.id)))
                            .collect()
                    };
                    let left_out: usize = allowed.iter().map(|f| f.more.count as usize).sum();
                    let added = s.store.as_mut().map_or(0, |store| apply(store, allowed));
                    let pending = take_pending_save(&mut s);
                    s.last_sync_ms = super::gateway::now_ms();
                    audit("leitura", None, added);
                    audit("conversas-lidas", None, read);
                    if left_out > 0 {
                        audit("fora-da-janela", None, left_out);
                    }
                    let queued = jobs.into_iter().filter(|j| s.audio.push(j.clone())).count();
                    if queued > 0 {
                        audit("audio-na-fila", None, queued);
                    }
                    pending
                }
                Err(error) => {
                    s.link = link_of_error(&error);
                    audit("leitura-falhou", None, 0);
                    None
                }
            }
        };
        queue_save(pending);
    }
    {
        let mut s = st();
        if s.generation == gen {
            s.busy = false;
        }
    }
    kick_worker(gen);
    changed();
    // J7: o chat consigo mesmo (pedidos, aprovação por número, respostas).
    if ready {
        if let Some((provider, me)) = own_channel() {
            crate::chat_proprio::after_cycle(provider, me).await;
        }
    }
    // J2: resumo e rascunho das conversas que esperam o dono (sem nada novo, nenhuma chamada).
    if ready {
        if let Some(app) = APP.get() {
            super::resposta::spawn_after_cycle(app.clone());
            // J6: avisos, promessas e sugestões, no mesmo ciclo (sem timer novo).
            crate::proativo::after_cycle(app);
        }
    }
}

// ── Os áudios (J1.6) ──────────────────────────────────────────────────────────

/// Onde o `ffmpeg` põe o que precisa de um arquivo: só existe durante uma transcrição.
fn voz_tmp_dir() -> PathBuf {
    crate::platform::local_dir().join("voz-tmp")
}

/// Liga o trabalhador dos áudios, se há o que fazer e nenhum trabalhador desta geração.
fn kick_worker(gen: u64) {
    {
        let mut s = st();
        if s.generation != gen || s.audio_worker == Some(gen) || s.audio.is_empty() {
            return;
        }
        s.audio_worker = Some(gen);
    }
    tauri::async_runtime::spawn(async move {
        loop {
            let next = {
                let mut s = st();
                let job = if s.generation == gen {
                    s.audio.pop()
                } else {
                    None
                };
                if job.is_none() && s.audio_worker == Some(gen) {
                    s.audio_worker = None;
                }
                job
            };
            let Some(job) = next else { break };
            let (chat, id) = (job.chat.clone(), job.id.clone());
            transcribe_one(gen, job).await;
            st().audio.finish(&chat, &id);
        }
    });
}

/// Um áudio: o modelo de ditado do PC, a ponte só lendo, o texto para a cópia cifrada. Sem modelo,
/// nada é baixado e o áudio fica "[áudio]"; qualquer falha vira só um código no log.
async fn transcribe_one(gen: u64, job: voz::Job) {
    let provider = {
        let s = st();
        if s.generation != gen || !decide(&job.chat, &s.prefs).reads() {
            return;
        }
        s.provider.clone()
    };
    let Some(provider) = provider else { return };
    let Some(transcribe) = voz::dictation_transcriber(voz::dictation_profile(APP.get())) else {
        audit(voz::Code::NoModel.audit_word(), Some(&job.chat), 0);
        st().audio.finish(&job.chat, &job.id);
        if let Some(app) = APP.get() {
            super::resposta::spawn_after_cycle(app.clone());
        }
        return;
    };
    let env = voz::Env {
        tmp_dir: voz_tmp_dir(),
        ffmpeg: PathBuf::from("ffmpeg"),
        transcribe,
    };
    let result = {
        let _one = voz::ONE_AT_A_TIME.lock().await;
        voz::process(&provider, &job, &env).await
    };
    match result {
        Ok(text) => {
            let pending = {
                let mut s = st();
                // O dono pode ter mandado não ler, ou desligado, enquanto o áudio era transcrito.
                if s.generation != gen || !decide(&job.chat, &s.prefs).reads() {
                    return;
                }
                if !s.store.as_mut().is_some_and(|store| {
                    if store.set_text(&job.chat, &job.id, voz::label(&text)) {
                        super::resposta::invalidate_chat(store, &job.chat);
                        true
                    } else {
                        false
                    }
                }) {
                    return;
                }
                s.audio.finish(&job.chat, &job.id);
                let pending = take_pending_save(&mut s);
                audit("audio-transcrito", Some(&job.chat), 1);
                pending
            };
            queue_save(pending);
            changed();
            if let Some(app) = APP.get() {
                super::resposta::spawn_after_cycle(app.clone());
                crate::proativo::on_transcribed_message(app, &job.chat, &job.id);
            }
        }
        Err(code) => {
            audit(code.audit_word(), Some(&job.chat), 0);
            st().audio.finish(&job.chat, &job.id);
            if let Some(app) = APP.get() {
                super::resposta::spawn_after_cycle(app.clone());
            }
        }
    }
}

/// "Testar conexão": o que a ponte diz agora, sem mudar nada.
async fn test_connection() -> PessoalLink {
    let provider = {
        let s = st();
        match s.provider.clone() {
            Some(p) => p,
            None => {
                let Some(base) = provider::parse_base(&s.prefs.url()) else {
                    return PessoalLink::BadUrl;
                };
                match Provider::new(Kind::Pessoal, base, None) {
                    Ok(p) => Arc::new(p),
                    Err(_) => return PessoalLink::Down,
                }
            }
        }
    };
    match provider.status().await {
        Ok(status) => match status.link {
            Link::Connected => PessoalLink::Connected,
            Link::Connecting => PessoalLink::Connecting,
            Link::NeedsQr => PessoalLink::NoDevice,
        },
        Err(error) => link_of_error(&error),
    }
}

/// O QR de pareamento já desenhado: só o SVG e quando expira (epoch ms), nunca o texto do código.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PessoalQr {
    pub svg: String,
    pub expires_at: Option<i64>,
}

/// O QR da ponte pessoal, se ela está no ar e ainda sem aparelho. Confere o estado na própria
/// ponte antes (um aparelho já vinculado, ou nada respondendo, não mostra QR). O texto do código
/// só passa por aqui para virar SVG: não vai para log, arquivo, auditoria nem para a janela.
async fn read_qr(provider: &Provider) -> Option<PessoalQr> {
    let status = provider.status().await.ok()?;
    if status.link != Link::NeedsQr {
        return None;
    }
    let (code, expires_at) = provider.bridge_qr().await.ok()??;
    let svg = crate::phone_link::pairing::qr_svg(&code)?;
    Some(PessoalQr { svg, expires_at })
}

// ── Mudanças que o dono faz ───────────────────────────────────────────────────

/// Liga ou desliga a leitura de um grupo. Desligado, a cópia dele é apagada.
fn set_group(chat: &str, on: bool) {
    let id = model::normalized(chat);
    let pending = {
        let mut s = st();
        s.prefs.groups_on.retain(|g| g != &id);
        if on {
            s.prefs.groups_on.push(id.clone());
        }
        s.prefs = s.prefs.clone().cleaned();
        save_prefs(&s.prefs);
        if !on {
            erase_unreadable(&mut s)
        } else {
            None
        }
    };
    queue_save(pending);
    changed();
}

/// "Não ler esta conversa": a regra passa a pular a conversa e a cópia dela é apagada.
fn set_no_read(chat: &str, on: bool) {
    let id = model::normalized(chat);
    let pending = {
        let mut s = st();
        s.prefs.no_read.retain(|c| c != &id);
        if on {
            s.prefs.no_read.push(id.clone());
        }
        s.prefs = s.prefs.clone().cleaned();
        save_prefs(&s.prefs);
        if on {
            erase_unreadable(&mut s)
        } else {
            None
        }
    };
    queue_save(pending);
    changed();
}

/// Apaga a cópia de toda conversa que a regra de agora não lê, e devolve o snapshot pendente.
fn erase_unreadable(s: &mut State) -> Option<(u64, StoreSnapshot)> {
    let prefs = s.prefs.clone();
    if let Some(store) = s.store.as_mut() {
        let n = store.retain_chats(|chat| decide(chat, &prefs).reads());
        if n > 0 {
            audit("copias-apagadas", None, n);
        }
    }
    take_pending_save(s)
}

/// Apaga todas as cópias; as conversas voltam a ser lidas do zero no próximo ciclo se a regra deixar.
fn erase_all() {
    let pending = {
        let mut s = st();
        if let Some(store) = s.store.as_mut() {
            let n = store.retain_chats(|_| false);
            audit("copias-apagadas", None, n);
        }
        take_pending_save(&mut s)
    };
    queue_save(pending);
    changed();
}

// ── Comandos ──────────────────────────────────────────────────────────────────

#[tauri::command]
pub fn pessoal_settings(window: WebviewWindow) -> Result<PessoalView, String> {
    crate::window_guard::only_hub(&window)?;
    Ok(st().view())
}

#[tauri::command]
pub fn pessoal_save(
    window: WebviewWindow,
    enabled: bool,
    auto_start: bool,
    bridge_path: String,
    port: u16,
    approval_port: u16,
) -> Result<(), String> {
    crate::window_guard::only_hub(&window)?;
    if bridge_path.len() > 1024 {
        return Err("too long".into());
    }
    {
        let mut s = st();
        let mut next = s.prefs.clone();
        next.enabled = enabled;
        next.auto_start = auto_start;
        next.bridge_path = bridge_path;
        if (1024..=65535).contains(&port) {
            next.port = port;
        }
        if (1024..=65535).contains(&approval_port) {
            next.approval_port = approval_port;
        }
        s.prefs = next.cleaned();
        save_prefs(&s.prefs);
    }
    settings_changed();
    Ok(())
}

#[tauri::command]
pub fn pessoal_set_group(window: WebviewWindow, chat: String, on: bool) -> Result<(), String> {
    crate::window_guard::only_hub(&window)?;
    if chat.is_empty() || chat.len() > 128 {
        return Err("not a chat".into());
    }
    set_group(&chat, on);
    Ok(())
}

#[tauri::command]
pub fn pessoal_set_no_read(window: WebviewWindow, chat: String, on: bool) -> Result<(), String> {
    crate::window_guard::only_hub(&window)?;
    if chat.is_empty() || chat.len() > 128 {
        return Err("not a chat".into());
    }
    set_no_read(&chat, on);
    Ok(())
}

#[tauri::command]
pub fn pessoal_erase_all(window: WebviewWindow) -> Result<(), String> {
    crate::window_guard::only_hub(&window)?;
    erase_all();
    Ok(())
}

#[tauri::command]
pub async fn pessoal_test(window: WebviewWindow) -> Result<PessoalLink, String> {
    crate::window_guard::only_hub(&window)?;
    Ok(test_connection().await)
}

/// O QR para vincular o número pessoal: só com a ponte que o Lumen subiu no ar e sem aparelho
/// vinculado, e só pela ponte pessoal (nunca a do Orbit). `None` em qualquer outro caso.
#[tauri::command]
pub async fn pessoal_qr(window: WebviewWindow) -> Result<Option<PessoalQr>, String> {
    crate::window_guard::only_hub(&window)?;
    if !bridge_alive(&mut BRIDGE.lock().unwrap_or_else(PoisonError::into_inner)) {
        return Ok(None);
    }
    let provider = {
        let s = st();
        if s.link != PessoalLink::NoDevice {
            return Ok(None);
        }
        s.provider.clone()
    };
    Ok(match provider {
        Some(p) => read_qr(&p).await,
        None => None,
    })
}

// ── Testes ────────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};

    /// Frase sintética conhecida: não pode aparecer no arquivo em disco nem no log.
    const SYNTHETIC: &str =
        "Frase sintetica de teste: a reuniao do projeto Alfa-Zeta fica para quinta";
    const KEY: [u8; 32] = [9u8; 32];
    /// "Agora" nos testes: 500 s depois das mensagens da ponte falsa (1700000500 s).
    const NOW: i64 = 1_700_001_000_000;

    const A: &str = "5500000000001@s.whatsapp.net"; // individual, lida
    const B: &str = "5500000000002@s.whatsapp.net"; // individual marcada "não ler"
    const G1: &str = "120363000000000001@g.us"; // grupo não ligado
    const G2: &str = "120363000000000002@g.us"; // grupo ligado

    fn prefs() -> PessoalPrefs {
        PessoalPrefs {
            groups_on: vec![G2.into()],
            no_read: vec![B.into()],
            ..PessoalPrefs::default()
        }
    }

    fn block_on<T>(f: impl std::future::Future<Output = T>) -> T {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(f)
    }

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("lumen-pessoal-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir.join("pessoal.lumen")
    }

    /// Uma ponte falsa em loopback com dados sintéticos. Anota cada requisição ("MÉTODO alvo").
    fn fake_bridge() -> (Provider, Arc<Mutex<Vec<String>>>) {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base =
            provider::parse_base(&format!("http://{}", listener.local_addr().unwrap())).unwrap();
        let seen = Arc::new(Mutex::new(Vec::<String>::new()));
        let log = seen.clone();
        std::thread::spawn(move || {
            for mut conn in listener.incoming().flatten() {
                let mut buf = [0u8; 8192];
                let n = conn.read(&mut buf).unwrap_or(0);
                let head = String::from_utf8_lossy(&buf[..n]).to_string();
                let mut parts = head.split_whitespace();
                let (method, target) = (
                    parts.next().unwrap_or("").to_string(),
                    parts.next().unwrap_or("").to_string(),
                );
                log.lock().unwrap().push(format!("{method} {target}"));
                let path = target.split('?').next().unwrap_or("");
                let body = match path {
                    "/api/status" => r#"{"connected":true,"authenticated":true,"device_jid":"5500000000099:1@s.whatsapp.net"}"#.to_string(),
                    "/api/chats" => format!(
                        r#"{{"chats":[
                            {{"jid":"{A}","name":"Contato Um","last_message_time":1700000500}},
                            {{"jid":"{B}","name":"Contato Dois","last_message_time":1700000400}},
                            {{"jid":"{G1}","name":"Grupo Um","last_message_time":1700000300}},
                            {{"jid":"{G2}","name":"Grupo Dois","last_message_time":1700000200}},
                            {{"jid":"status@broadcast","name":"Status","last_message_time":1700000100}}
                        ]}}"#
                    ),
                    "/api/messages" => {
                        let chat = target.split("chat_jid=").nth(1).and_then(|r| r.split('&').next()).unwrap_or("").replace("%40", "@");
                        let (id, text) = match chat.as_str() {
                            c if c == A => ("MA1", SYNTHETIC),
                            c if c == B => ("MB1", "texto do contato marcado nao ler"),
                            c if c == G1 => ("MG1", "texto do grupo nao ligado"),
                            c if c == G2 => ("MG2", "texto do grupo ligado"),
                            _ => ("MX", "texto de status"),
                        };
                        format!(
                            r#"{{"messages":[{{"id":"{id}","chat_jid":"{chat}","sender_jid":"{chat}","timestamp":1700000500,"type":"text","content_text":"{text}","is_from_me":false}}]}}"#
                        )
                    }
                    _ => r#"{"error":"not found"}"#.to_string(),
                };
                let status = if path.starts_with("/api/")
                    && matches!(path, "/api/status" | "/api/chats" | "/api/messages")
                {
                    "200 OK"
                } else {
                    "404 Not Found"
                };
                let head = format!("HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len());
                let _ = conn.write_all(head.as_bytes());
                let _ = conn.write_all(body.as_bytes());
            }
        });
        (Provider::new(Kind::Pessoal, base, None).unwrap(), seen)
    }

    #[test]
    fn the_rule_reads_individuals_and_only_the_groups_the_owner_turned_on() {
        let p = prefs();
        assert_eq!(decide(A, &p), Reason::Individual);
        assert_eq!(
            decide("5500000000003:7@s.whatsapp.net", &p),
            Reason::Individual
        );
        assert_eq!(decide("5500000000004@lid", &p), Reason::Individual);
        assert_eq!(decide(B, &p), Reason::NoRead);
        assert_eq!(decide(G1, &p), Reason::GroupOff);
        assert_eq!(decide(G2, &p), Reason::GroupOn);
        for other in [
            "status@broadcast",
            "120363@newsletter",
            "x@call",
            "semservidor",
        ] {
            assert_eq!(decide(other, &p), Reason::NotAChat, "{other}");
        }
        // "Não ler" vale também para um grupo ligado.
        let mut both = prefs();
        both.no_read.push(G2.into());
        assert_eq!(decide(G2, &both), Reason::NoRead);
        assert!(Reason::Individual.reads() && Reason::GroupOn.reads());
        assert!(!Reason::GroupOff.reads() && !Reason::NoRead.reads() && !Reason::NotAChat.reads());
    }

    #[test]
    fn prefs_are_cleaned_and_the_ports_stay_apart() {
        let odd: PessoalPrefs = serde_json::from_str(&format!(
            r#"{{"port":80,"approvalPort":80,"noRead":["b","a","a",""],"groupsOn":["{G2}:3"]}}"#
        ))
        .unwrap();
        let odd = odd.cleaned();
        assert_eq!(
            (odd.port, odd.approval_port),
            (DEFAULT_PORT, DEFAULT_APPROVAL_PORT)
        );
        assert_eq!(odd.no_read, ["a", "b"]);
        let same: PessoalPrefs =
            serde_json::from_str(r#"{"port":9000,"approvalPort":9000}"#).unwrap();
        assert_ne!(same.cleaned().approval_port, 9000);
        assert_eq!(PessoalPrefs::default().url(), "http://127.0.0.1:8092");
        assert_ne!(DEFAULT_PORT, 8080, "a ponte do Orbit usa a 8080");
        assert_ne!(
            DEFAULT_APPROVAL_PORT, 8081,
            "o Approval Gate do Orbit usa a 8081"
        );
    }

    #[test]
    fn the_second_instance_gets_its_own_everything() {
        let dir = Path::new("C:/dados/Ponte");
        let env: HashMap<String, String> = bridge_env(dir, 8092, 8093, false).into_iter().collect();
        assert_eq!(env["WHATSAPP_BRIDGE_PORT"], "8092");
        assert_eq!(env["WHATSAPP_APPROVAL_PORT"], "8093");
        assert_eq!(env["WHATSAPP_BRIDGE_HOST"], "127.0.0.1");
        assert_eq!(env["WHATSAPP_KEYCHAIN_ACCOUNT"], "lumen-pessoal");
        for key in [
            "WHATSAPP_DB_PATH",
            "WHATSAPP_MEDIA_PATH",
            "WHATSAPP_BACKUP_PATH",
            "WHATSAPP_AUDIT_LOG_PATH",
            "WHATSAPP_BRIDGE_LOG",
            "WHATSAPP_APPROVAL_SECRET_PATH",
        ] {
            assert!(
                env[key].replace('\\', "/").starts_with("C:/dados/Ponte"),
                "{key} fora da pasta da instância"
            );
        }
        // Vazios de propósito: o `.env` da outra instância não entra.
        for key in [
            "WHATSAPP_WEBHOOK_URL",
            "WHATSAPP_DB_KEY",
            "WHATSAPP_DEVICE_SECRET_PATH",
            "WHATSAPP_ORBIT_URL",
            "WHATSAPP_ALLOWED_ORIGINS",
        ] {
            assert_eq!(env[key], "", "{key}");
        }
        // Nada de rede além do loopback, nada de toast, nada de whisper por enquanto.
        assert_eq!(env["WHATSAPP_TOAST_NOTIFICATIONS"], "false");
        assert_eq!(env["WHATSAPP_WHISPER_BACKEND"], "off");
        // A cópia em claro da mídia que a ponte entrega dura no máximo um dia (J1.6, D24).
        assert_eq!(env["WHATSAPP_MEDIA_RETENTION_DAYS"], "1");
        // J7.1: a rota de envio para si fica desligada até o dono ligar o chat próprio.
        assert_eq!(env["WHATSAPP_SELF_SEND"], "0");
        let on: HashMap<String, String> = bridge_env(dir, 8092, 8093, true).into_iter().collect();
        assert_eq!(on["WHATSAPP_SELF_SEND"], "1");
    }

    #[test]
    fn the_own_chat_is_not_a_conversation_for_the_copy_the_board_or_the_notices() {
        let me = "5500000000099@s.whatsapp.net";
        let p = prefs();
        assert!(is_own_chat(me, Some("5500000000099:12@s.whatsapp.net")));
        assert!(!is_own_chat("5500000000001@s.whatsapp.net", Some(me)));
        assert!(!is_own_chat(me, None));
        assert!(
            !is_own_chat("120363000000000001@g.us", Some("120363000000000001@g.us")),
            "grupo nunca é o chat próprio"
        );
        // A regra comum continuaria a ler; o chat próprio é separado dela em `fetch`.
        assert!(decide(me, &p).reads());
    }

    #[test]
    fn without_a_binary_nothing_starts() {
        let mut p = prefs();
        p.enabled = true;
        p.auto_start = true;
        p.bridge_path = "/no/such/whatsapp-bridge".into();
        sync_bridge(&p);
        assert!(!bridge_alive(&mut BRIDGE.lock().unwrap()));
    }

    #[test]
    fn the_fake_bridge_is_read_by_the_rule_kept_encrypted_and_never_written_to() {
        let (provider, seen) = fake_bridge();
        let path = temp("aceite");
        let p = prefs();

        // A ponte conectada: o estado real.
        assert_eq!(block_on(provider.status()).unwrap().link, Link::Connected);

        // 1ª leitura.
        let mut store = Store::open(&path, KEY).unwrap();
        let first = block_on(fetch(
            &provider,
            &p,
            &store.cursors(),
            &HashMap::new(),
            Some("5500000000099@s.whatsapp.net"),
            NOW,
        ))
        .unwrap();
        // A lista mostra todas, cada uma com o motivo.
        let reasons: HashMap<&str, Reason> = first
            .rows
            .iter()
            .map(|r| (r.id.as_str(), r.reason))
            .collect();
        assert_eq!(reasons[A], Reason::Individual);
        assert_eq!(reasons[B], Reason::NoRead);
        assert_eq!(reasons[G1], Reason::GroupOff);
        assert_eq!(reasons[G2], Reason::GroupOn);
        assert_eq!(reasons["status@broadcast"], Reason::NotAChat);
        assert_eq!(apply(&mut store, first.fetched), 2);
        store.save().unwrap();
        assert_eq!(store.chat_ids(), [G2, A], "em ordem de id");

        // Só as conversas lidas foram pedidas à ponte: a individual e o grupo ligado.
        let asked: Vec<String> = seen
            .lock()
            .unwrap()
            .iter()
            .filter(|r| r.contains("/api/messages"))
            .cloned()
            .collect();
        assert_eq!(asked.len(), 2, "{asked:?}");
        assert!(asked
            .iter()
            .any(|r| r.contains("5500000000001%40s.whatsapp.net")));
        assert!(asked
            .iter()
            .any(|r| r.contains("120363000000000002%40g.us")));
        assert!(
            !asked.iter().any(|r| r.contains("5500000000002")
                || r.contains("120363000000000001")
                || r.contains("broadcast")),
            "{asked:?}"
        );

        // Reiniciar o Lumen mantém as conversas.
        drop(store);
        let mut again = Store::open(&path, KEY).unwrap();
        assert_eq!(again.chat_ids(), [G2, A]);
        assert_eq!(again.chat(A).unwrap().messages[0].text, SYNTHETIC);
        assert_eq!(again.chat(A).unwrap().name, "Contato Um");

        // Segunda leitura: o cursor evita pedir de novo o que já veio.
        let before = seen.lock().unwrap().len();
        let second = block_on(fetch(
            &provider,
            &p,
            &again.cursors(),
            &HashMap::new(),
            None,
            NOW,
        ))
        .unwrap();
        assert!(second.fetched.is_empty(), "nada mudou desde o cursor");
        assert_eq!(apply(&mut again, second.fetched), 0);
        let after: Vec<String> = seen.lock().unwrap().iter().skip(before).cloned().collect();
        assert!(
            after.iter().all(|r| !r.contains("/api/messages")),
            "{after:?}"
        );

        // O arquivo em disco não tem texto legível: nem a frase, nem nome, nem número.
        let bytes = std::fs::read(&path).unwrap();
        let hay = String::from_utf8_lossy(&bytes);
        for needle in [
            SYNTHETIC,
            "Alfa-Zeta",
            "texto do grupo ligado",
            "Contato Um",
            "Grupo Dois",
            "5500000000001",
            "g.us",
        ] {
            assert!(!hay.contains(needle), "o arquivo contém {needle:?}");
        }
        // O que ficou de fora não está nem na cópia.
        assert!(again.chat(B).is_none() && again.chat(G1).is_none());

        // "Não ler esta conversa" depois: a cópia vai embora.
        let mut after_rule = prefs();
        after_rule.no_read.push(A.into());
        assert_eq!(again.retain_chats(|c| decide(c, &after_rule).reads()), 1);
        assert_eq!(again.chat_ids(), [G2]);

        // Nenhuma chamada de envio: tudo o que a ponte viu foi GET, nas três rotas de leitura.
        for request in seen.lock().unwrap().iter() {
            assert!(
                request.starts_with("GET /api/status")
                    || request.starts_with("GET /api/chats")
                    || request.starts_with("GET /api/messages"),
                "{request}"
            );
        }
    }

    /// Uma ponte falsa em loopback que só fala `/api/status` e `/api/auth/qr`, com as respostas dadas.
    fn qr_bridge(status: &'static str, qr: &'static str) -> Provider {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base =
            provider::parse_base(&format!("http://{}", listener.local_addr().unwrap())).unwrap();
        std::thread::spawn(move || {
            for mut conn in listener.incoming().flatten() {
                let mut buf = [0u8; 4096];
                let n = conn.read(&mut buf).unwrap_or(0);
                let head = String::from_utf8_lossy(&buf[..n]).to_string();
                let target = head.split_whitespace().nth(1).unwrap_or("").to_string();
                let (code, body) = match target.as_str() {
                    "/api/status" => ("200 OK", status),
                    "/api/auth/qr" => ("200 OK", qr),
                    _ => ("404 Not Found", r#"{"error":"not found"}"#),
                };
                let head = format!("HTTP/1.1 {code}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len());
                let _ = conn.write_all(head.as_bytes());
                let _ = conn.write_all(body.as_bytes());
            }
        });
        Provider::new(Kind::Pessoal, base, None).unwrap()
    }

    const NO_DEVICE: &str = r#"{"connected":false,"authenticated":false}"#;
    const QR: &str = r#"{"state":"waiting_for_scan","qr_code":"2@SINTETICO,codigo,de,teste","expires_at":1700000060}"#;

    #[test]
    fn the_pairing_qr_is_an_svg_only_with_a_bridge_waiting_for_a_phone() {
        // Sem aparelho: o texto do código vira SVG, e só o SVG e a hora de expirar saem daqui.
        let qr = block_on(read_qr(&qr_bridge(NO_DEVICE, QR))).expect("um QR");
        assert!(
            qr.svg.starts_with("<svg") || qr.svg.starts_with("<?xml"),
            "{}",
            &qr.svg[..40.min(qr.svg.len())]
        );
        assert!(
            !qr.svg.contains("SINTETICO"),
            "o texto do código não pode ir junto"
        );
        assert_eq!(qr.expires_at, Some(1_700_000_060_000));
        // Já vinculado: nada, mesmo que a ponte ainda devolva um código.
        assert!(block_on(read_qr(&qr_bridge(
            r#"{"connected":true,"authenticated":true}"#,
            QR
        )))
        .is_none());
        // Sem código a mostrar, ou com a ponte dizendo que já vinculou: nada.
        assert!(block_on(read_qr(&qr_bridge(NO_DEVICE, r#"{"state":"waiting"}"#))).is_none());
        assert!(block_on(read_qr(&qr_bridge(
            NO_DEVICE,
            r#"{"state":"authenticated","qr_code":"x"}"#
        )))
        .is_none());
        // Sem ponte (porta fechada): nada.
        let port = provider::CLOSED_PORT;
        let down = Provider::new(
            Kind::Pessoal,
            provider::parse_base(&format!("http://127.0.0.1:{port}")).unwrap(),
            None,
        )
        .unwrap();
        assert!(block_on(read_qr(&down)).is_none());
    }

    #[test]
    fn the_qr_expiry_reads_seconds_or_a_timestamp_and_the_command_is_for_the_hub_only() {
        let q = |s: &str| super::super::gateway::orbit::qr(s.as_bytes());
        assert_eq!(
            q(r#"{"qr_code":"a","expires_at":"2026-12-05T17:22:10Z"}"#),
            Some(("a".into(), Some(1_796_491_330_000)))
        );
        assert_eq!(
            q(r#"{"qr_code":"a","expires_at":"2026-12-05T14:22:10-03:00"}"#),
            Some(("a".into(), Some(1_796_491_330_000)))
        );
        assert_eq!(q(r#"{"qr_code":"a"}"#), Some(("a".into(), None)));
        assert_eq!(q(r#"{"qr_code":""}"#), None);
        assert_eq!(
            crate::window_guard::check_label(crate::HUB_LABEL, crate::HUB_LABEL),
            Ok(())
        );
        for other in ["island", "main", "chat", ""] {
            assert!(
                crate::window_guard::check_label(other, crate::HUB_LABEL).is_err(),
                "{other}"
            );
        }
    }

    #[test]
    fn nothing_can_be_sent_through_the_personal_provider() {
        let (provider, seen) = fake_bridge();
        assert!(matches!(
            block_on(provider.send("oi", A)),
            Err(WaError::Refused(_))
        ));
        assert_eq!(block_on(provider.mark_read(A, Some("M1"))), Ok(()));
        assert_eq!(
            block_on(provider.register_webhook("http://127.0.0.1:1/x", "s")),
            Ok(())
        );
        assert!(block_on(provider.qr()).unwrap().is_none());
        assert!(
            seen.lock().unwrap().is_empty(),
            "nenhuma dessas chamadas chega à ponte: {:?}",
            seen.lock().unwrap()
        );
    }

    #[test]
    fn the_state_of_the_bridge_is_the_real_one() {
        // Fora do ar: nada ouve na porta.
        let port = provider::CLOSED_PORT;
        let down = Provider::new(
            Kind::Pessoal,
            provider::parse_base(&format!("http://127.0.0.1:{port}")).unwrap(),
            None,
        )
        .unwrap();
        assert_eq!(
            link_of_error(&block_on(down.status()).unwrap_err()),
            PessoalLink::Down
        );
        // Sem aparelho vinculado: a ponte responde, authenticated=false.
        assert_eq!(link_of_error(&WaError::NotLoggedIn), PessoalLink::NoDevice);
        let s =
            super::super::gateway::orbit::status(br#"{"connected":false,"authenticated":false}"#)
                .unwrap();
        assert_eq!(s.link, Link::NeedsQr);
        let s =
            super::super::gateway::orbit::status(br#"{"connected":false,"authenticated":true}"#)
                .unwrap();
        assert_eq!(s.link, Link::Connecting);
        assert_eq!(
            link_of_error(&WaError::Refused("query failed".into())),
            PessoalLink::Failed {
                detail: "query failed".into()
            }
        );
    }

    #[test]
    fn media_without_text_is_kept_as_a_label_and_empty_messages_are_dropped() {
        let mut m = Message::new("1", A, A, "", 10);
        assert_eq!(to_stored(&m), None);
        m.media = Media::Image;
        assert_eq!(to_stored(&m).unwrap().text, "[imagem]");
        m.media = Media::Voice { seconds: Some(4) };
        assert_eq!(to_stored(&m).unwrap().text, "[áudio]");
        m.text = "com texto".into();
        assert_eq!(to_stored(&m).unwrap().text, "com texto");
    }

    // ── J1.5: a janela de 48 h e 50 mensagens ──

    fn at(id: usize, date: i64) -> Message {
        Message::new(&format!("W{id}"), A, A, "m", date)
    }

    const HOUR: i64 = 3_600_000;

    #[test]
    fn the_window_keeps_the_last_48_hours_and_50_messages_and_counts_the_rest() {
        let now = 1_700_000_000_000;
        // 70 mensagens nas últimas 40 h, 30 de 3 dias atrás: entram as 50 mais novas, 50 ficam de fora.
        let mut all: Vec<Message> = (0..70)
            .map(|i| at(i, now - 40 * HOUR + i as i64 * 1000))
            .collect();
        all.extend((100..130).map(|i| at(i, now - 72 * HOUR + i as i64)));
        let w = window(all, now, 0, ASK);
        assert_eq!(w.kept.len(), 50);
        assert_eq!(
            w.kept.first().unwrap().id,
            "W20",
            "as 50 mais novas da janela, em ordem"
        );
        assert_eq!(w.kept.last().unwrap().id, "W69");
        assert_eq!(
            w.more,
            More {
                count: 50,
                unknown: false
            }
        );
        assert_eq!(w.more.label(), "e mais 50 mensagens");

        // Nada de fora: sem marcador.
        let few: Vec<Message> = (0..3).map(|i| at(i, now - HOUR + i as i64)).collect();
        assert_eq!(window(few, now, 0, ASK).more, More::default());

        // O limite é de 48 h cravadas: dentro entra, um milissegundo antes não.
        let edge = vec![
            at(1, now - WINDOW_MS - 1),
            at(2, now - WINDOW_MS),
            at(3, now),
        ];
        let w = window(edge, now, 0, ASK);
        assert_eq!(
            w.kept.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(),
            ["W2", "W3"]
        );
        assert_eq!(w.more.count, 1);

        // Só mensagens velhas: nenhuma entra e todas contam.
        let old: Vec<Message> = (0..4).map(|i| at(i, now - 100 * HOUR + i as i64)).collect();
        let w = window(old, now, 0, ASK);
        assert!(w.kept.is_empty());
        assert_eq!(w.more.count, 4);

        // Voltando de uma pausa: o que a cópia já tem (até o cursor) não conta como "ficou de fora".
        let cursor = now - 60 * HOUR;
        let back: Vec<Message> = vec![at(1, cursor), at(2, cursor + HOUR), at(3, now - HOUR)];
        let w = window(back, now, cursor, ASK);
        assert_eq!(
            w.kept.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(),
            ["W3"]
        );
        assert_eq!(
            w.more.count, 1,
            "só a W2 é nova e ficou de fora; a W1 é a que já estava na cópia"
        );

        // O pedido veio cheio: a ponte pode ter mais, e a contagem perde o número.
        let full: Vec<Message> = (0..ASK).map(|i| at(i, now - HOUR + i as i64)).collect();
        let w = window(full, now, 0, ASK);
        assert_eq!(w.kept.len(), PER_CHAT);
        assert!(w.more.unknown);
        assert_eq!(w.more.label(), "e mais mensagens");
    }

    #[test]
    fn the_window_clock_is_injected_and_a_return_after_a_pause_reads_only_the_last_48_hours() {
        let (provider, _seen) = fake_bridge();
        let p = prefs();
        // As mensagens da ponte falsa são de 1700000500 s. 10 h depois: dentro da janela.
        let soon = 1_700_000_500_000 + 10 * HOUR;
        let first = block_on(fetch(
            &provider,
            &p,
            &HashMap::new(),
            &HashMap::new(),
            None,
            soon,
        ))
        .unwrap();
        assert_eq!(
            first
                .fetched
                .iter()
                .map(|f| f.messages.len())
                .sum::<usize>(),
            2
        );
        assert!(first
            .fetched
            .iter()
            .all(|f| f.more.is_none() && f.newest_ms == 1_700_000_500_000));
        // 3 dias depois (o PC ficou desligado): nada entra, tudo conta como "de fora", o cursor anda.
        let later = 1_700_000_500_000 + 72 * HOUR;
        let back = block_on(fetch(
            &provider,
            &p,
            &HashMap::new(),
            &HashMap::new(),
            None,
            later,
        ))
        .unwrap();
        assert!(back.fetched.iter().all(|f| f.messages.is_empty()
            && f.more.count == 1
            && f.newest_ms == 1_700_000_500_000));
        let mut store = Store::open(&temp("janela"), KEY).unwrap();
        assert_eq!(apply(&mut store, back.fetched), 0);
        assert_eq!(
            store.cursor(A),
            1_700_000_500_000,
            "a próxima leitura não pede a conversa de novo"
        );
        assert_eq!(store.chat(A).unwrap().more.label(), "e mais 1 mensagem");
        assert!(store.chat(A).unwrap().messages.is_empty());
    }

    // ── J1.6: áudios ──

    /// Uma ponte em loopback com uma conversa de áudios (dados sintéticos). Anota "MÉTODO alvo corpo".
    fn voice_bridge() -> (Provider, Arc<Mutex<Vec<String>>>) {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base =
            provider::parse_base(&format!("http://{}", listener.local_addr().unwrap())).unwrap();
        let seen = Arc::new(Mutex::new(Vec::<String>::new()));
        let log = seen.clone();
        std::thread::spawn(move || {
            for mut conn in listener.incoming().flatten() {
                let mut buf = vec![0u8; 16384];
                let n = conn.read(&mut buf).unwrap_or(0);
                let head = String::from_utf8_lossy(&buf[..n]).to_string();
                let mut parts = head.split_whitespace();
                let (method, target) = (
                    parts.next().unwrap_or("").to_string(),
                    parts.next().unwrap_or("").to_string(),
                );
                let request_body = head.split("\r\n\r\n").nth(1).unwrap_or("").to_string();
                log.lock()
                    .unwrap()
                    .push(format!("{method} {target} {request_body}"));
                let path = target.split('?').next().unwrap_or("");
                let mut wav = None;
                let (status, body) = match (method.as_str(), path) {
                    ("GET", "/api/chats") => (
                        "200 OK",
                        format!(
                            r#"{{"chats":[{{"jid":"{A}","name":"Contato Um","last_message_time":1700000500}}]}}"#
                        ),
                    ),
                    ("GET", "/api/messages") => {
                        let msg = |id: &str, kind: &str, text: &str, extra: &str| {
                            format!(
                                r#"{{"id":"{id}","chat_jid":"{A}","sender_jid":"{A}","timestamp":1700000500,"type":"{kind}","content_text":"{text}","is_from_me":false{extra}}}"#
                            )
                        };
                        let list = [
                            msg(
                                "V1",
                                "voice",
                                "",
                                r#","attachment":{"duration_seconds":12,"downloadable":true}"#,
                            ),
                            msg(
                                "V2",
                                "voice",
                                "",
                                r#","attachment":{"duration_seconds":400,"downloadable":true}"#,
                            ),
                            msg(
                                "V3",
                                "audio",
                                "",
                                r#","attachment":{"duration_seconds":8,"downloadable":false}"#,
                            ),
                            msg("I1", "image", "", r#","attachment":{"filename":"x.jpg"}"#),
                            msg("T1", "text", "so texto", ""),
                        ];
                        ("200 OK", format!(r#"{{"messages":[{}]}}"#, list.join(",")))
                    }
                    ("POST", "/api/media/content") if request_body.contains("\"V3\"") => (
                        "404 Not Found",
                        r#"{"error":"media key not available for message V3"}"#.to_string(),
                    ),
                    ("POST", "/api/media/content") => {
                        wav = Some(voz::tests::tone_wav(16_000, 1, 1.0));
                        ("200 OK", String::new())
                    }
                    _ => ("404 Not Found", r#"{"error":"not found"}"#.to_string()),
                };
                let bytes = wav.unwrap_or_else(|| body.into_bytes());
                let head = format!("HTTP/1.1 {status}\r\nContent-Type: application/octet-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", bytes.len());
                let _ = conn.write_all(head.as_bytes());
                let _ = conn.write_all(&bytes);
            }
        });
        (Provider::new(Kind::Pessoal, base, None).unwrap(), seen)
    }

    #[test]
    fn voice_notes_become_text_in_the_copy_one_at_a_time_and_nothing_is_sent() {
        let (provider, seen) = voice_bridge();
        let path = temp("audios");
        let tmp = path.parent().unwrap().join("voz-tmp");
        let mut store = Store::open(&path, KEY).unwrap();
        let first = block_on(fetch(
            &provider,
            &prefs(),
            &HashMap::new(),
            &HashMap::new(),
            None,
            NOW,
        ))
        .unwrap();
        let jobs: Vec<voz::Job> = first
            .fetched
            .iter()
            .flat_map(|f| voz::jobs_from(&f.messages))
            .collect();
        // Só os áudios viram trabalho; a duração vem da ponte.
        assert_eq!(
            jobs.iter()
                .map(|j| (j.id.as_str(), j.seconds))
                .collect::<Vec<_>>(),
            [("V1", Some(12)), ("V2", Some(400)), ("V3", Some(8))]
        );
        apply(&mut store, first.fetched);
        let texts: Vec<String> = store
            .chat(A)
            .unwrap()
            .messages
            .iter()
            .map(|m| m.text.clone())
            .collect();
        assert_eq!(
            texts,
            ["[áudio]", "[áudio]", "[áudio]", "[imagem]", "so texto"]
        );

        // A fila: os curtos (o mais novo primeiro) antes do de 400 s.
        let mut queue = voz::Queue::default();
        for job in jobs {
            assert!(queue.push(job));
        }
        let env = voz::Env {
            tmp_dir: tmp.clone(),
            ffmpeg: "ffmpeg-que-nao-existe-aqui".into(),
            transcribe: Arc::new(|samples: &[f32]| {
                Some(format!("fala de {} amostras", samples.len()))
            }),
        };
        let mut order = vec![];
        let mut codes = vec![];
        while let Some(job) = queue.pop() {
            order.push(job.id.clone());
            match block_on(voz::process(&provider, &job, &env)) {
                Ok(text) => assert!(store.set_text(&job.chat, &job.id, voz::label(&text))),
                Err(code) => codes.push((job.id.clone(), code)),
            }
        }
        assert_eq!(order, ["V3", "V1", "V2"]);
        // V3 a ponte não tem mais: fica "[áudio]" e o motivo é só um código.
        assert_eq!(codes, [("V3".to_string(), voz::Code::NotAvailable)]);
        let texts: Vec<String> = store
            .chat(A)
            .unwrap()
            .messages
            .iter()
            .map(|m| m.text.clone())
            .collect();
        assert_eq!(
            texts,
            [
                "[áudio] fala de 16000 amostras",
                "[áudio] fala de 16000 amostras",
                "[áudio]",
                "[imagem]",
                "so texto"
            ]
        );
        assert!(!tmp.exists(), "um WAV nunca toca o disco");

        // A transcrição vai para a cópia cifrada: nem ela nem a conversa estão legíveis no arquivo.
        store.save().unwrap();
        let hay = String::from_utf8_lossy(&std::fs::read(&path).unwrap()).to_string();
        assert!(!hay.contains("fala de") && !hay.contains("so texto"));

        // Uma nova leitura da mesma mensagem não desfaz a transcrição.
        let again = block_on(fetch(
            &provider,
            &prefs(),
            &HashMap::new(),
            &HashMap::new(),
            None,
            NOW,
        ))
        .unwrap();
        apply(&mut store, again.fetched);
        assert_eq!(
            store.chat(A).unwrap().messages[0].text,
            "[áudio] fala de 16000 amostras"
        );

        // Só leitura: a ponte viu GET e os POST da rota de mídia (V1, V3 que ela recusou, e V2);
        // nenhum outro método e nenhuma outra rota.
        let log = seen.lock().unwrap().clone();
        let posts: Vec<&String> = log.iter().filter(|r| !r.starts_with("GET ")).collect();
        assert_eq!(posts.len(), 3, "{posts:?}");
        for post in &posts {
            assert!(post.starts_with("POST /api/media/content "), "{post}");
            assert!(
                post.contains("chat_jid")
                    && post.contains("message_id")
                    && post.contains("max_bytes")
            );
        }
        for get in log.iter().filter(|r| r.starts_with("GET ")) {
            assert!(
                get.starts_with("GET /api/chats") || get.starts_with("GET /api/messages"),
                "{get}"
            );
        }
    }

    #[test]
    fn an_audio_longer_than_the_ceiling_is_never_downloaded() {
        let (provider, seen) = voice_bridge();
        let env = voz::Env {
            tmp_dir: temp("longo").parent().unwrap().join("voz-tmp"),
            ffmpeg: "x".into(),
            transcribe: Arc::new(|_| Some("x".into())),
        };
        let job = voz::Job {
            chat: A.into(),
            id: "V9".into(),
            seconds: Some(voz::MAX_SECS + 1),
        };
        assert_eq!(
            block_on(voz::process(&provider, &job, &env)),
            Err(voz::Code::TooLong)
        );
        assert!(seen.lock().unwrap().is_empty(), "nem chegou à ponte");
    }

    #[test]
    fn an_unreadable_file_is_set_aside_not_deleted() {
        let path = temp("ilegivel");
        std::fs::write(&path, b"nao e do Lumen").unwrap();
        let (store, state) = open_store(&path, KEY);
        assert_eq!(state, StoreState::Reset);
        assert!(store.is_some());
        assert!(path.with_extension("lumen.ilegivel").exists());
    }

    // ── J1.7: o log e o registro só têm ids, horários e resultado ──

    #[test]
    fn the_log_line_has_an_opaque_tag_and_a_count_only() {
        let line = audit_line("leitura", Some(A), 3);
        assert!(line.starts_with("pessoal: leitura chat="));
        assert!(line.ends_with(" n=3"));
        for secret in ["5500000000001", "whatsapp.net", SYNTHETIC, "Contato"] {
            assert!(!line.contains(secret), "{line}");
        }
        assert_eq!(
            audit_line("ponte-iniciada", None, 0),
            "pessoal: ponte-iniciada n=0"
        );
    }

    /// Só `audit` escreve no log neste módulo e o armazenamento não escreve em lugar nenhum: quem
    /// acrescentar outro `log::line` aqui quebra este teste e tem de passar pelo `audit`.
    #[test]
    fn only_audit_writes_to_the_log() {
        let code = |src: &'static str| src.split("#[cfg(test)]").next().unwrap().to_string();
        let pessoal = code(include_str!("pessoal.rs"));
        assert_eq!(
            pessoal.matches("log::line(").count(),
            1,
            "pessoal.rs deve ter um único ponto de log: o audit"
        );
        assert!(pessoal.contains("crate::log::line(audit_line("));
        assert_eq!(code(include_str!("store.rs")).matches("log::").count(), 0);
        assert_eq!(code(include_str!("voz.rs")).matches("log::").count(), 0);
        for forbidden in [
            "println!",
            "eprintln!",
            "dbg!",
            "tracing::",
            "log::info",
            "log::warn",
            "log::error",
            "log::debug",
        ] {
            assert!(!pessoal.contains(forbidden), "{forbidden}");
        }
    }

    #[test]
    fn writer_keeps_newest_revision_on_out_of_order_arrivals_and_flush_waits() {
        let path = temp("writer-order");
        let mut store = Store::open(&path, KEY).unwrap();

        store.upsert(
            A,
            "Contato Um",
            vec![StoredMessage {
                id: "M1".into(),
                sender: A.into(),
                sender_name: "Contato Um".into(),
                text: "revisao 1".into(),
                ts: 1_000,
                from_me: false,
                media: String::new(),
            }],
        );
        let snap1 = store.take_dirty_snapshot().unwrap();

        store.upsert(
            A,
            "Contato Um",
            vec![StoredMessage {
                id: "M2".into(),
                sender: A.into(),
                sender_name: "Contato Um".into(),
                text: "revisao 2".into(),
                ts: 2_000,
                from_me: false,
                media: String::new(),
            }],
        );
        let snap2 = store.take_dirty_snapshot().unwrap();

        let errors = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let err_count = errors.clone();
        let writer = StoreWriter::new(move || {
            err_count.fetch_add(1, Ordering::Relaxed);
        });

        // Chegada fora de ordem: rev 2 antes da rev 1. A rev 1 deve ser descartada.
        writer.enqueue(2, snap2);
        writer.enqueue(1, snap1);
        writer.flush();

        assert_eq!(errors.load(Ordering::Relaxed), 0);
        let reopened = Store::open(&path, KEY).unwrap();
        let msgs = &reopened.chat(A).unwrap().messages;
        assert_eq!(msgs.len(), 2);
        assert_eq!(msgs[1].text, "revisao 2");
    }

    #[test]
    fn writer_retains_failed_snapshot_and_retries_on_flush() {
        let path = temp("writer-retry");
        let mut store = Store::open(&path, KEY).unwrap();
        store.upsert(
            A,
            "Contato Um",
            vec![StoredMessage {
                id: "M1".into(),
                sender: A.into(),
                sender_name: "Contato Um".into(),
                text: "persistir depois da falha".into(),
                ts: 1_000,
                from_me: false,
                media: String::new(),
            }],
        );
        let snap = store.take_dirty_snapshot().unwrap();

        // Cria um diretório no caminho destino para forçar falha de rename em `StoreSnapshot::write`.
        std::fs::create_dir_all(&path).unwrap();

        let errors = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let err_count = errors.clone();
        let writer = StoreWriter::new(move || {
            err_count.fetch_add(1, Ordering::Relaxed);
        });

        writer.enqueue(1, snap);
        writer.flush();
        assert!(
            errors.load(Ordering::Relaxed) >= 1,
            "falha de escrita deve chamar audit"
        );

        // Remove o bloqueio transitório e força flush: o snapshot retido deve ser gravado com sucesso.
        std::fs::remove_dir(&path).unwrap();
        writer.flush();

        let reopened = Store::open(&path, KEY).unwrap();
        assert_eq!(
            reopened.chat(A).unwrap().messages[0].text,
            "persistir depois da falha"
        );
    }

    #[test]
    fn populated_store_benchmark_keeps_state_lock_contention_low() {
        let path = temp("bench");
        let mut store = Store::open(&path, KEY).unwrap();
        for c in 0..20 {
            let chat = format!("5500000000{:03}@s.whatsapp.net", c);
            let msgs: Vec<StoredMessage> = (0..store::MAX_PER_CHAT)
                .map(|i| StoredMessage {
                    id: format!("M-{c}-{i}"),
                    sender: chat.clone(),
                    sender_name: format!("Contato {c}"),
                    text: format!(
                        "Mensagem sintetica numero {i} da conversa {c} com texto realista"
                    ),
                    ts: 1_700_000_000_000 + i as i64 * 1000,
                    from_me: i % 2 == 0,
                    media: String::new(),
                })
                .collect();
            store.upsert(&chat, &format!("Contato {c}"), msgs);
        }
        assert_eq!(store.total_messages(), 20 * store::MAX_PER_CHAT);
        // Gravação inicial para medir baseline síncrono de referência.
        let sync_start = Instant::now();
        store.save().unwrap();
        let sync_save_elapsed = sync_start.elapsed();
        let _ = store.take_dirty_snapshot();

        {
            let mut s = st();
            s.store = Some(store);
        }

        // Ciclo ocioso: nenhum snapshot produzido e nenhum arquivo reescrito.
        let mtime_before = std::fs::metadata(&path).unwrap().modified().unwrap();
        let idle_pending = {
            let mut s = st();
            take_pending_save(&mut s)
        };
        assert!(idle_pending.is_none(), "ciclo ocioso não deve gravar");
        assert_eq!(
            std::fs::metadata(&path).unwrap().modified().unwrap(),
            mtime_before
        );

        // Simula ciclos com mutação enquanto uma thread concorrente mede a latência de `with_store`.
        let stop = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let stop_reader = stop.clone();
        let reader = std::thread::spawn(move || {
            let mut max_wait = Duration::ZERO;
            let mut samples = 0usize;
            while !stop_reader.load(Ordering::Relaxed) {
                let t0 = Instant::now();
                let total = with_store(|s| s.total_messages()).unwrap_or(0);
                let elapsed = t0.elapsed();
                assert_eq!(total, 20 * store::MAX_PER_CHAT);
                if elapsed > max_wait {
                    max_wait = elapsed;
                }
                samples += 1;
                std::thread::yield_now();
            }
            (samples, max_wait)
        });

        for cycle_idx in 0..5 {
            let _ = with_store_saved(|s| {
                s.advance_cursor(
                    "5500000000000@s.whatsapp.net",
                    1_700_001_000_000 + cycle_idx,
                );
            });
            std::thread::sleep(Duration::from_millis(5));
        }

        stop.store(true, Ordering::Relaxed);
        let (samples, max_wait) = reader.join().unwrap();
        flush_saves();

        // Limpa `STATE` global para não interferir com outros testes.
        {
            let mut s = st();
            s.store = None;
        }

        assert!(samples > 0);
        // Com a escrita fora do lock, o leitor não fica preso na serialização+cifra+disco.
        let reopened = Store::open(&path, KEY).unwrap();
        assert_eq!(
            reopened.cursor("5500000000000@s.whatsapp.net"),
            1_700_001_000_004
        );
        assert!(
            max_wait < sync_save_elapsed.saturating_mul(2).max(Duration::from_millis(50)),
            "latência de with_store ({max_wait:?}) alta demais frente ao save síncrono ({sync_save_elapsed:?})"
        );
    }

    #[test]
    fn fetch_reads_40_chats_concurrently_in_bridge_order_and_skips_refused() {
        use super::provider::test_support::{concurrent_fake_bridge, MockReply};

        let total_chats = CHATS_PER_CYCLE + 5;
        let base_ts = 1_700_000_500i64;
        let chats_json: Vec<String> = (0..total_chats)
            .map(|i| format!(r#"{{"jid":"5500000000{i:03}@s.whatsapp.net","name":"Contato {i:03}","last_message_time":{}}}"#, base_ts - i as i64))
            .collect();
        let chats_body = format!(r#"{{"chats":[{}]}}"#, chats_json.join(","));

        let (base, stats) = concurrent_fake_bridge(move |method, target| {
            assert_eq!(method, "GET", "pessoal::fetch must only ever send GET");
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
                let idx: usize = jid.get(10..13).and_then(|s| s.parse().ok()).unwrap_or(0);
                // Later chats respond faster than earlier chats to verify bridge-order preservation.
                let delay =
                    Duration::from_millis(15 + ((CHATS_PER_CYCLE.saturating_sub(idx)) / 2) as u64);
                if idx == 3 {
                    return MockReply::Json {
                        status: "500 Internal Server Error",
                        body: r#"{"error":"refused chat"}"#.into(),
                        delay,
                    };
                }
                let body = format!(
                    r#"{{"messages":[{{"id":"PM{idx:03}","chat_jid":"{jid}","sender_jid":"{jid}","timestamp":{base_ts},"type":"text","content_text":"msg {idx:03}","is_from_me":false}}]}}"#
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

        let provider = Provider::new(Kind::Pessoal, base, None).unwrap();
        let p = PessoalPrefs::default();
        let started = Instant::now();
        let res = block_on(fetch(
            &provider,
            &p,
            &HashMap::new(),
            &HashMap::new(),
            None,
            NOW,
        ))
        .unwrap();
        let elapsed = started.elapsed();

        let peak = stats.max_in_flight();
        assert!(
            peak > 1 && peak <= provider::BATCH_CONCURRENCY,
            "expected 1 < peak <= {}, got {peak}",
            provider::BATCH_CONCURRENCY
        );
        assert_eq!(stats.message_requests(), CHATS_PER_CYCLE);
        // Sequential sum of delays is ~1000ms; bounded concurrent (4x) should finish well under 550ms.
        assert!(
            elapsed < Duration::from_millis(550),
            "expected concurrent speedup, elapsed={elapsed:?}"
        );
        // All 45 rows built in bridge order.
        assert_eq!(res.rows.len(), total_chats);
        for (idx, row) in res.rows.iter().enumerate() {
            assert_eq!(row.id, format!("5500000000{idx:03}@s.whatsapp.net"));
        }
        // 39 fetched chats (idx 3 refused and skipped), in exact bridge order.
        let expected_ids: Vec<String> = (0..CHATS_PER_CYCLE)
            .filter(|&i| i != 3)
            .map(|i| format!("5500000000{i:03}@s.whatsapp.net"))
            .collect();
        let actual_ids: Vec<String> = res.fetched.iter().map(|f| f.chat.clone()).collect();
        assert_eq!(actual_ids, expected_ids);
    }

    #[test]
    fn fetch_aborts_and_cancels_remaining_chats_on_unreachable() {
        use super::provider::test_support::{concurrent_fake_bridge, MockReply};

        let chat_count = 20usize;
        let base_ts = 1_700_000_500i64;
        let chats_json: Vec<String> = (0..chat_count)
            .map(|i| format!(r#"{{"jid":"5500000000{i:03}@s.whatsapp.net","name":"Contato {i:03}","last_message_time":{}}}"#, base_ts - i as i64))
            .collect();
        let chats_body = format!(r#"{{"chats":[{}]}}"#, chats_json.join(","));

        let (base, stats) = concurrent_fake_bridge(move |_method, target| {
            if target.starts_with("/api/chats") {
                return MockReply::Json {
                    status: "200 OK",
                    body: chats_body.clone(),
                    delay: Duration::ZERO,
                };
            }
            if target.contains("5500000000001") {
                return MockReply::DropConnection {
                    delay: Duration::from_millis(5),
                };
            }
            MockReply::Json {
                status: "200 OK",
                body: r#"{"messages":[]}"#.into(),
                delay: Duration::from_millis(80),
            }
        });

        let provider = Provider::new(Kind::Pessoal, base, None).unwrap();
        let err = block_on(fetch(
            &provider,
            &PessoalPrefs::default(),
            &HashMap::new(),
            &HashMap::new(),
            None,
            NOW,
        ))
        .unwrap_err();
        assert_eq!(err, WaError::Unreachable);
        assert!(
            stats.message_requests() < chat_count,
            "expected remaining queued chats to be cancelled, got {}",
            stats.message_requests()
        );
    }

    #[test]
    fn changed_emits_board_update_to_hub_and_island() {
        let code = include_str!("pessoal.rs")
            .split("#[cfg(test)]")
            .next()
            .unwrap();
        assert!(
            code.contains("app.emit_to(crate::HUB_LABEL, SETTINGS_EVENT, view)"),
            "deve emitir para o Hub"
        );
        assert!(
            code.contains("app.emit_to(crate::island::WINDOW_LABEL, SETTINGS_EVENT, ())"),
            "deve emitir também para a Ilha sem expor PessoalView"
        );
    }
}
