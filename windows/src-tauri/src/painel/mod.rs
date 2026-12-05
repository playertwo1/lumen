// O painel grande: uma janela com ~70 % da área de trabalho do monitor da ilha, aberta pelo clique no
// personagem, para ver melhor as conversas do WhatsApp, os e-mails e o que os agentes estão fazendo.
// Spec: docs/superpowers/specs/2026-12-05-painel-grande.md.
//
// Nada aqui envia nada nem cria um caminho novo de envio: o WhatsApp só chama `aprovar::click` (o
// mesmo do Hub, que cria o rascunho e abre o Approval Gate), o e-mail só `mail_open` (rascunho ou
// abrir) e a aprovação de um agente continua sendo o clique no cartão da ilha.
//
// Privacidade: o texto de mensagem e de e-mail vai da memória do Rust só para a janela do painel;
// nenhum log e nenhum arquivo daqui o recebe. O retrato dos agentes fica só em memória e é
// esquecido quando o painel se esconde. Todo comando confere o rótulo da janela (um teste varre o
// arquivo e falha se faltar).
//
// CPU: nenhum timer. A janela nasce escondida (uma janela criada depois sai em branco no WebView2
// deste app, ver `create_settings_window` em lib.rs) e o Rust só avisa as páginas do que mudou
// enquanto ela está visível.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{LazyLock, Mutex, PoisonError};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

use crate::mochi::MochiRuntime;
use crate::whatsapp::kanban::{self, Board, CardKind, Column};
use crate::whatsapp::{aprovar, pessoal};

pub const LABEL: &str = "painel";

/// A fração da área de trabalho que o painel ocupa, em cada eixo.
const SHARE_PERCENT: u32 = 70;
/// Menor tamanho que o painel aceita ao ser redimensionado (px lógicos).
const MIN_SIZE: (f64, f64) = (760.0, 480.0);
/// Quantas mensagens de uma conversa o painel mostra (a cópia da J1 já guarda no máximo isso).
const MAX_MESSAGES: usize = 50;
/// Quantas linhas de agentes e de que tamanho o retrato aceita.
const MAX_AGENT_ROWS: usize = 40;
const MAX_TEXT_CHARS: usize = 300;

// ── Tamanho e posição (funções puras) ─────────────────────────────────────────

fn share(n: u32) -> u32 {
    (n as u64 * SHARE_PERCENT as u64 / 100) as u32
}

/// O tamanho do painel numa área de trabalho de `work` (largura, altura em px): 70 % de cada lado.
pub fn size_for(work: (u32, u32)) -> (u32, u32) {
    (share(work.0), share(work.1))
}

/// O canto superior esquerdo de uma janela de `size` centrada na área de trabalho `(x, y, largura,
/// altura)`. Nunca sai da área: uma janela maior que ela fica no canto dela.
pub fn origin_for(work: (i32, i32, u32, u32), size: (u32, u32)) -> (i32, i32) {
    let dx = (work.2 as i64 - size.0 as i64).max(0) / 2;
    let dy = (work.3 as i64 - size.1 as i64).max(0) / 2;
    (work.0 + dx as i32, work.1 + dy as i32)
}

/// O que o clique no personagem faz com o painel.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Toggle {
    Open,
    Close,
    Focus,
}

/// Fechado ou minimizado abre; aberto e com foco fecha; aberto e atrás de outra janela vem para a frente.
pub fn toggle_for(visible: bool, minimized: bool, focused: bool) -> Toggle {
    match (visible && !minimized, focused) {
        (false, _) => Toggle::Open,
        (true, true) => Toggle::Close,
        (true, false) => Toggle::Focus,
    }
}

// ── A janela ──────────────────────────────────────────────────────────────────

static SHOWN: AtomicBool = AtomicBool::new(false);

fn page_url(app: &AppHandle) -> WebviewUrl {
    #[cfg(dev)]
    if let Some(mut base) = app.config().build.dev_url.clone() {
        base.set_path("/painel.html");
        return WebviewUrl::External(base);
    }
    let _ = app;
    WebviewUrl::App("painel.html".into())
}

/// Cria a janela escondida, antes da ilha (ver o comentário do arquivo).
pub fn setup(app: &AppHandle) {
    match WebviewWindowBuilder::new(app, LABEL, page_url(app))
        .additional_browser_args(crate::BROWSER_ARGS)
        .title(crate::PRODUCT_NAME)
        .inner_size(1100.0, 720.0)
        .min_inner_size(MIN_SIZE.0, MIN_SIZE.1)
        .resizable(true)
        .visible(false)
        .center()
        .build()
    {
        Ok(win) => {
            let this = win.clone();
            let handle = app.clone();
            win.on_window_event(move |event| match event {
                // Fechar só esconde, ou a janela nunca mais abriria.
                tauri::WindowEvent::CloseRequested { api, .. } => {
                    api.prevent_close();
                    let _ = this.hide();
                    set_shown(&handle, &this, false);
                }
                // Minimizada (um redimensionamento 0×0 no Windows) ou de volta.
                tauri::WindowEvent::Resized(_) | tauri::WindowEvent::Focused(true) => {
                    let on = this.is_visible().unwrap_or(false) && !this.is_minimized().unwrap_or(false);
                    set_shown(&handle, &this, on);
                }
                _ => {}
            });
            crate::webview_memory::set_low(&win, true);
        }
        Err(err) => crate::log::line(format!("painel window failed: {err}")),
    }
}

/// Registra se o painel está à mostra e avisa as duas páginas que ligam e desligam o que fazem por isso.
fn set_shown(app: &AppHandle, win: &WebviewWindow, shown: bool) {
    if SHOWN.swap(shown, Ordering::Relaxed) == shown {
        return;
    }
    if !shown {
        // O retrato dos agentes não fica guardado com o painel escondido.
        agents().clear();
    }
    crate::webview_memory::set_low(win, !shown);
    let _ = app.emit_to(LABEL, "painel-visible", shown);
    let _ = app.emit_to(crate::island::WINDOW_LABEL, "painel-visible", shown);
}

/// O monitor da ilha, ou o principal.
fn island_monitor(app: &AppHandle) -> Option<tauri::Monitor> {
    crate::island::window(app)
        .and_then(|w| w.current_monitor().ok().flatten())
        .or_else(|| app.primary_monitor().ok().flatten())
}

/// Põe a janela em 70 % da área de trabalho do monitor da ilha, centralizada.
fn place(app: &AppHandle, win: &WebviewWindow) {
    let Some(m) = island_monitor(app) else { return };
    let wa = m.work_area();
    let size = size_for((wa.size.width, wa.size.height));
    let _ = win.set_size(PhysicalSize::new(size.0, size.1));
    // A moldura conta: centraliza pelo tamanho de fora.
    let outer = win.outer_size().map(|s| (s.width, s.height)).unwrap_or(size);
    let (x, y) = origin_for((wa.position.x, wa.position.y, wa.size.width, wa.size.height), outer);
    let _ = win.set_position(PhysicalPosition::new(x, y));
}

/// O clique no personagem: abre, fecha ou traz para a frente.
pub fn toggle(app: &AppHandle) {
    let Some(win) = app.get_webview_window(LABEL) else {
        crate::log::line("painel window missing");
        return;
    };
    let visible = win.is_visible().unwrap_or(false);
    let minimized = win.is_minimized().unwrap_or(false);
    let focused = win.is_focused().unwrap_or(false);
    match toggle_for(visible, minimized, focused) {
        Toggle::Close => {
            let _ = win.hide();
            set_shown(app, &win, false);
        }
        Toggle::Focus => {
            let _ = win.set_focus();
        }
        Toggle::Open => {
            place(app, &win);
            let _ = win.unminimize();
            let _ = win.show();
            let _ = win.set_focus();
            set_shown(app, &win, true);
        }
    }
}

/// Fecha (esconde) o painel; Esc e o botão da página chegam aqui.
fn hide(app: &AppHandle) {
    if let Some(win) = app.get_webview_window(LABEL) {
        let _ = win.hide();
        set_shown(app, &win, false);
    }
}

// ── Quem pode chamar ──────────────────────────────────────────────────────────

fn only(window: &WebviewWindow, label: &str) -> Result<(), String> {
    if window.label() == label { Ok(()) } else { Err("not from this window".into()) }
}

/// Os comandos de leitura e ação do painel só atendem a janela do painel.
pub(crate) fn only_painel(window: &WebviewWindow) -> Result<(), String> {
    only(window, LABEL)
}

/// O que a ilha publica (e o clique no personagem) só vem da janela da ilha.
fn only_island(window: &WebviewWindow) -> Result<(), String> {
    only(window, crate::island::WINDOW_LABEL)
}

// ── Comandos: a janela ────────────────────────────────────────────────────────

/// O clique no personagem, vindo da ilha.
#[tauri::command]
pub fn painel_toggle(window: WebviewWindow, app: AppHandle) -> Result<(), String> {
    only_island(&window)?;
    toggle(&app);
    Ok(())
}

/// Esc e o botão de fechar da página.
#[tauri::command]
pub fn painel_close(window: WebviewWindow, app: AppHandle) -> Result<(), String> {
    only_painel(&window)?;
    hide(&app);
    Ok(())
}

/// A página pergunta uma vez ao carregar, para o caso de ter perdido o evento.
#[tauri::command]
pub fn painel_shown(window: WebviewWindow) -> Result<bool, String> {
    only_painel(&window)?;
    Ok(SHOWN.load(Ordering::Relaxed))
}

// ── Comandos: WhatsApp e e-mail ───────────────────────────────────────────────

/// O quadro (o mesmo do Hub, com os tokens de uso único). A página separa conversas e e-mails.
#[tauri::command]
pub fn painel_board(window: WebviewWindow) -> Result<Board, String> {
    only_painel(&window)?;
    Ok(kanban::board())
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MessageView {
    pub id: String,
    pub from_me: bool,
    /// Quem escreveu (vazio quando é o dono).
    pub from: String,
    pub text: String,
    pub ts: i64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MessagesView {
    /// As mais antigas primeiro.
    pub messages: Vec<MessageView>,
    /// "e mais N mensagens", quando a janela de leitura deixou algo de fora; vazio senão.
    pub more: String,
}

/// As mensagens recentes da conversa do cartão `id`, da cópia cifrada. `None` quando o cartão não
/// é de uma conversa da cópia. Só leitura.
pub fn messages_view(store: &crate::whatsapp::store::Store, id: &str) -> Option<MessagesView> {
    let chat = store.chat_ids().into_iter().find(|c| kanban::card_id(c) == id)?;
    let copy = store.chat(&chat)?;
    let skip = copy.messages.len().saturating_sub(MAX_MESSAGES);
    let mut more = copy.more;
    more.add(crate::whatsapp::store::More { count: skip as u32, unknown: false });
    Some(MessagesView {
        messages: copy
            .messages
            .iter()
            .skip(skip)
            .map(|m| MessageView {
                id: m.id.clone(),
                from_me: m.from_me,
                from: if m.from_me { String::new() } else { m.sender_name.clone() },
                text: m.text.clone(),
                ts: m.ts,
            })
            .collect(),
        more: more.label(),
    })
}

#[tauri::command]
pub fn painel_messages(window: WebviewWindow, id: String) -> Result<MessagesView, String> {
    only_painel(&window)?;
    if id.len() > 64 {
        return Err("pedido inválido".into());
    }
    pessoal::with_store(|store| messages_view(store, &id))
        .flatten()
        .ok_or_else(|| "Conversa não encontrada. Ela pode ter saído do quadro.".to_string())
}

/// "Aprovar" no cartão da conversa: o mesmo caminho do Hub (cria o rascunho na ponte e abre o
/// Approval Gate; quem envia é o Gate, depois que o dono aprova lá). Devolve o quadro novo.
#[tauri::command]
pub async fn painel_approve(window: WebviewWindow, runtime: tauri::State<'_, MochiRuntime>, id: String, token: String, text: String) -> Result<Board, String> {
    only_painel(&window)?;
    if id.len() > 64 || token.len() > 128 || text.len() > aprovar::MAX_SEND_CHARS * 4 {
        return Err("pedido inválido".into());
    }
    aprovar::click(runtime.inner(), &id, &token, &text).await?;
    Ok(kanban::board())
}

/// Só cartões de conversa e de e-mail têm tela no painel; o resto do quadro (tarefa, promessa) fica no Hub.
pub fn is_shown_kind(kind: CardKind, column: Column) -> bool {
    matches!(kind, CardKind::Conversation | CardKind::Email) && matches!(column, Column::NeedsYou | Column::ToDo | Column::Waiting)
}

// ── Os agentes ────────────────────────────────────────────────────────────────

/// Uma sessão de agente como a ilha a conhece, no que o painel precisa para mostrá-la.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentRow {
    /// O id do pill (`integration_claude`, `agent_codex`…).
    pub id: String,
    pub name: String,
    pub color: String,
    /// O estado do personagem para ela: working, thinking, approval, question, finished, error…
    pub state: String,
    /// O último passo que a ilha guardou ("Lê · main.rs"), o que está fazendo agora.
    pub doing: Option<String>,
    /// A última mensagem do agente quando terminou.
    pub final_line: Option<String>,
    /// "approval" ou "question" quando um cartão da ilha espera o dono.
    pub waiting: Option<String>,
    /// A ferramenta do cartão que espera (nome, nunca o comando).
    pub waiting_tool: Option<String>,
    /// Há uma sessão ou janela que o "Abrir" sabe encontrar.
    pub can_open: bool,
    /// Pasta do projeto (só o nome da pasta), para o título.
    pub folder: Option<String>,
    // O que o "Abrir" precisa. Ficam no Rust e não voltam para a página.
    #[serde(default, skip_serializing)]
    pub session_id: Option<String>,
    #[serde(default, skip_serializing)]
    pub cwd: Option<String>,
}

fn cut(text: &str) -> String {
    let t = text.trim();
    if t.chars().count() <= MAX_TEXT_CHARS { t.to_string() } else { t.chars().take(MAX_TEXT_CHARS).collect() }
}

fn cut_opt(text: Option<String>) -> Option<String> {
    text.map(|t| cut(&t)).filter(|t| !t.is_empty())
}

/// O retrato que a ilha manda, limitado e aparado. Texto vazio some; mais de `MAX_AGENT_ROWS` linhas não entram.
pub fn sanitize_rows(rows: Vec<AgentRow>) -> Vec<AgentRow> {
    rows.into_iter()
        .take(MAX_AGENT_ROWS)
        .map(|r| AgentRow {
            id: cut(&r.id),
            name: cut(&r.name),
            color: cut(&r.color),
            state: cut(&r.state),
            doing: cut_opt(r.doing),
            final_line: cut_opt(r.final_line),
            waiting: r.waiting.filter(|w| w == "approval" || w == "question"),
            waiting_tool: cut_opt(r.waiting_tool),
            can_open: r.can_open,
            folder: cut_opt(r.folder),
            session_id: r.session_id.filter(|s| s.len() <= 200),
            cwd: r.cwd.filter(|s| s.len() <= 1000),
        })
        .collect()
}

static AGENTS: LazyLock<Mutex<Vec<AgentRow>>> = LazyLock::new(|| Mutex::new(Vec::new()));

fn agents() -> std::sync::MutexGuard<'static, Vec<AgentRow>> {
    AGENTS.lock().unwrap_or_else(PoisonError::into_inner)
}

/// A ilha publica o retrato enquanto o painel está visível; o painel recebe só se mudou.
#[tauri::command]
pub fn painel_agentes_publicar(window: WebviewWindow, app: AppHandle, rows: Vec<AgentRow>) -> Result<(), String> {
    only_island(&window)?;
    if !SHOWN.load(Ordering::Relaxed) {
        return Ok(());
    }
    let rows = sanitize_rows(rows);
    {
        let mut stored = agents();
        if *stored == rows {
            return Ok(());
        }
        stored.clone_from(&rows);
    }
    let _ = app.emit_to(LABEL, "painel-agentes", rows);
    Ok(())
}

#[tauri::command]
pub fn painel_agentes(window: WebviewWindow) -> Result<Vec<AgentRow>, String> {
    only_painel(&window)?;
    Ok(agents().clone())
}

fn row(id: &str) -> Option<AgentRow> {
    if id.len() > 100 {
        return None;
    }
    agents().iter().find(|r| r.id == id).cloned()
}

/// "Abrir": a sessão ou a janela do agente, pelo mesmo caminho do clique no pill (`open_session`).
#[tauri::command]
pub async fn painel_agente_abrir(window: WebviewWindow, id: String) -> Result<bool, String> {
    only_painel(&window)?;
    let r = row(&id).ok_or_else(|| "Sessão não encontrada.".to_string())?;
    if !r.can_open {
        return Ok(false);
    }
    if r.id == "agent_claude-desktop" {
        return Ok(crate::open_claude_desktop());
    }
    Ok(crate::open_session(r.session_id, r.cwd).await)
}

/// "Ver cartão": pede à ilha que abra o cartão que espera o dono. O painel nunca aprova.
#[tauri::command]
pub fn painel_agente_cartao(window: WebviewWindow, app: AppHandle, id: String) -> Result<(), String> {
    only_painel(&window)?;
    let r = row(&id).ok_or_else(|| "Sessão não encontrada.".to_string())?;
    if r.waiting.is_none() {
        return Err("Nenhum cartão espera esta sessão.".into());
    }
    let _ = app.emit_to(crate::island::WINDOW_LABEL, "painel-abrir-cartao", r.id);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::whatsapp::store::{Store, StoredMessage};

    const A: &str = "5500000000001@s.whatsapp.net";

    fn store() -> Store {
        use std::sync::atomic::AtomicUsize;
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let path = std::env::temp_dir().join(format!("lumen-painel-{}-{}.lumen", std::process::id(), NEXT.fetch_add(1, Ordering::SeqCst)));
        let _ = std::fs::remove_file(&path);
        Store::open(&path, [7u8; 32]).unwrap()
    }

    fn msg(n: usize, from_me: bool) -> StoredMessage {
        StoredMessage { id: format!("m{n}"), sender: A.into(), sender_name: "Ana Sintetica".into(), text: format!("mensagem sintetica {n}"), ts: 1000 + n as i64, from_me }
    }

    fn agent(id: &str) -> AgentRow {
        AgentRow {
            id: id.into(),
            name: "Agente Sintetico".into(),
            color: "#2DD4BF".into(),
            state: "working".into(),
            doing: Some("Lê · main.rs".into()),
            final_line: None,
            waiting: None,
            waiting_tool: None,
            can_open: true,
            folder: Some("projeto".into()),
            session_id: Some("sessao-1".into()),
            cwd: Some("C:/sintetico/projeto".into()),
        }
    }

    #[test]
    fn the_panel_takes_70_percent_of_the_work_area_of_each_axis() {
        assert_eq!(size_for((1920, 1040)), (1344, 728));
        assert_eq!(size_for((2560, 1392)), (1792, 974));
        assert_eq!(size_for((1366, 728)), (956, 509));
        assert_eq!(size_for((0, 0)), (0, 0));
        // Sem estourar o u32 numa área enorme.
        assert_eq!(size_for((u32::MAX, 100)).0, (u32::MAX as u64 * 70 / 100) as u32);
    }

    #[test]
    fn the_panel_is_centred_in_the_work_area_of_its_own_monitor() {
        // Um monitor só: a área de trabalho começa em (0, 0).
        let size = size_for((1920, 1040));
        assert_eq!(origin_for((0, 0, 1920, 1040), size), (288, 156));
        // O segundo monitor à direita, com a barra de tarefas em cima (a área de trabalho começa em y = 48).
        assert_eq!(origin_for((1920, 48, 2560, 1392), size_for((2560, 1392))), (1920 + 384, 48 + 209));
        // O monitor à esquerda do principal tem origem negativa.
        assert_eq!(origin_for((-1280, 0, 1280, 984), size_for((1280, 984))), (-1280 + 192, 148));
        // A moldura da janela pode passar de 70 %: a janela maior que a área fica no canto dela.
        assert_eq!(origin_for((10, 20, 800, 600), (900, 700)), (10, 20));
    }

    #[test]
    fn a_click_on_the_character_opens_closes_or_brings_the_panel_forward() {
        assert_eq!(toggle_for(false, false, false), Toggle::Open);
        assert_eq!(toggle_for(true, true, false), Toggle::Open, "minimizado volta");
        assert_eq!(toggle_for(true, false, true), Toggle::Close);
        assert_eq!(toggle_for(true, false, false), Toggle::Focus, "atrás de outra janela");
    }

    #[test]
    fn the_messages_come_oldest_first_with_who_wrote_and_the_marker_of_what_was_left_out() {
        let mut store = store();
        store.upsert(A, "Ana Sintetica", (1..=3).map(|n| msg(n, n == 2)).collect());
        let view = messages_view(&store, &kanban::card_id(A)).unwrap();
        assert_eq!(view.messages.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), ["m1", "m2", "m3"]);
        assert_eq!(view.messages[0].from, "Ana Sintetica");
        assert!(!view.messages[0].from_me);
        assert!(view.messages[1].from_me && view.messages[1].from.is_empty(), "o dono não leva nome");
        assert_eq!(view.messages[2].text, "mensagem sintetica 3");
        assert_eq!(view.more, "");
        // O formato que a página recebe.
        let json = serde_json::to_value(&view).unwrap();
        assert_eq!(json["messages"][0]["fromMe"], false);
        assert_eq!(json["messages"][0]["ts"], 1001);
        assert_eq!(json["more"], "");
    }

    #[test]
    fn only_the_last_50_messages_are_shown_and_the_rest_is_counted() {
        let mut store = store();
        store.upsert(A, "Ana Sintetica", (1..=53).map(|n| msg(n, false)).collect());
        let view = messages_view(&store, &kanban::card_id(A)).unwrap();
        assert_eq!(view.messages.len(), 50);
        assert_eq!(view.messages[0].id, "m4");
        assert_eq!(view.messages[49].id, "m53");
        assert_eq!(view.more, "e mais 3 mensagens");
    }

    #[test]
    fn an_unknown_card_has_no_messages() {
        let mut store = store();
        store.upsert(A, "Ana Sintetica", vec![msg(1, false)]);
        assert!(messages_view(&store, "0000000000000000").is_none());
        assert!(messages_view(&store, "").is_none());
    }

    #[test]
    fn only_conversation_and_email_cards_in_the_open_columns_have_a_screen() {
        assert!(is_shown_kind(CardKind::Conversation, Column::NeedsYou));
        assert!(is_shown_kind(CardKind::Email, Column::Waiting));
        assert!(!is_shown_kind(CardKind::Conversation, Column::Done));
        assert!(!is_shown_kind(CardKind::Email, Column::WontDo));
        assert!(!is_shown_kind(CardKind::Task, Column::NeedsYou));
        assert!(!is_shown_kind(CardKind::Promise, Column::ToDo));
    }

    #[test]
    fn the_agent_snapshot_is_cut_to_a_small_size_and_only_known_waiting_kinds_pass() {
        let mut long = agent("agent_codex");
        long.doing = Some("x".repeat(1000));
        long.waiting = Some("outra-coisa".into());
        let rows = sanitize_rows(std::iter::once(long).chain((0..60).map(|n| agent(&format!("agent_{n}")))).collect());
        assert_eq!(rows.len(), MAX_AGENT_ROWS);
        assert_eq!(rows[0].doing.as_ref().unwrap().chars().count(), MAX_TEXT_CHARS);
        assert_eq!(rows[0].waiting, None);
        let mut waiting = agent("a");
        waiting.waiting = Some("approval".into());
        waiting.doing = Some("   ".into());
        let rows = sanitize_rows(vec![waiting]);
        assert_eq!(rows[0].waiting.as_deref(), Some("approval"));
        assert_eq!(rows[0].doing, None, "texto em branco some");
    }

    #[test]
    fn what_open_needs_never_goes_back_to_the_page() {
        let json = serde_json::to_value(agent("agent_codex")).unwrap();
        assert!(json.get("sessionId").is_none() && json.get("cwd").is_none());
        assert_eq!(json["canOpen"], true);
        assert_eq!(json["doing"], "Lê · main.rs");
    }

    #[test]
    fn the_island_snapshot_still_reads_what_open_needs() {
        // A ilha manda o retrato com a sessão e a pasta; o Rust os guarda.
        let json = r##"{"id":"agent_codex","name":"Codex","color":"#2DD4BF","state":"working","doing":null,"finalLine":null,"waiting":null,"waitingTool":null,"canOpen":true,"folder":null,"sessionId":"s1","cwd":"C:/x"}"##;
        let row: AgentRow = serde_json::from_str(json).unwrap();
        assert_eq!(row.session_id.as_deref(), Some("s1"));
        assert_eq!(row.cwd.as_deref(), Some("C:/x"));
    }

    /// Os corpos dos comandos de cada arquivo, a partir do `#[tauri::command]`, sem os testes.
    fn command_bodies(source: &str) -> Vec<String> {
        let code = source.split("#[cfg(test)]").next().unwrap();
        code.split("#[tauri::command]").skip(1).map(|part| part.split("\n}\n").next().unwrap_or(part).to_string()).collect()
    }

    #[test]
    fn every_new_command_refuses_a_window_that_is_not_its_own() {
        let files = [("painel/mod.rs", include_str!("mod.rs")), ("mail/painel.rs", include_str!("../mail/painel.rs"))];
        let mut seen = 0;
        for (name, source) in files {
            for body in command_bodies(source) {
                seen += 1;
                let head: String = body.lines().take(8).collect::<Vec<_>>().join("\n");
                assert!(head.contains("only_painel(&window)?") || head.contains("only_island(&window)?"), "{name}: um comando sem a conferência da janela:\n{head}");
            }
        }
        assert!(seen >= 14, "só {seen} comandos achados: a varredura quebrou?");
    }

    #[test]
    fn only_the_right_window_is_let_in() {
        // `only` é o que os comandos usam; o rótulo é a única coisa que ele olha.
        assert_eq!(LABEL, "painel");
        assert_eq!(crate::island::WINDOW_LABEL, "island");
        for other in ["island", "settings", "mochi", "pill", "", "Painel", "painel ", "main"] {
            assert_ne!(other, LABEL, "{other:?}");
        }
    }

    #[test]
    fn this_file_never_logs_or_writes_what_it_shows() {
        let code = include_str!("mod.rs").split("#[cfg(test)]").next().unwrap();
        // O único log é o aviso de janela que não abriu, sem conteúdo nenhum.
        let logs = code.matches("log::line(").count();
        assert_eq!(logs, 2, "um log novo precisa ser revisto: nenhum texto de conversa ou e-mail pode entrar nele");
        for forbidden in ["fs::write", "File::create", "OpenOptions", "println!", "eprintln!", "dbg!"] {
            assert!(!code.contains(forbidden), "{forbidden}");
        }
    }
}
