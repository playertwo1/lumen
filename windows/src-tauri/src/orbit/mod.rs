// Orbit em mão dupla (J5; D1, D4, D31). O Orbit é o CRM local-first do dono para o trabalho PJ, e o
// Lumen se liga a ele **só pelo MCP dele** (stdio, `mcp.rs`):
//
// - J5.2, leitura: as pendências e os prazos viram cartões no quadro (marcados "Orbit") e a agenda
//   do Orbit entra na página Agenda como uma terceira fonte. Orbit fora do ar ou sem configuração:
//   o Lumen segue sem os cartões PJ e mostra "Orbit não conectado".
// - J5.3, escrita: criar e concluir pendência, duas ferramentas de **risco médio** no registro da
//   M1 (clique na primeira vez, com "sempre permitir"). A auditoria é a do Orbit (o MCP a grava).
//   O Lumen nunca abre o banco do Orbit.
// - J5.4, conflito: a versão do item vai no `expected_revision`; se mudou, o Orbit não grava e o
//   Lumen mostra o estado atual (`estado.rs`).
// - J5.5, cliente PJ: "Responder cliente PJ" só abre o painel do Orbit. O Lumen não envia nada PJ e
//   não toca a ponte pessoal da J1: o envio continua só pelo Approval Gate da ponte do Orbit.
//
// Todo comando só atende a janela do Hub. Nada de cliente, ação ou valor vai a log: o log recebe só
// códigos fixos e contagens.

pub mod dados;
pub mod detectar;
pub mod estado;
pub mod mcp;
pub mod ponte;

use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock, Mutex, PoisonError};
use std::time::Duration;

use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

use crate::agenda::fontes::{AgendaEvent, AgendaSource, SourceReport, SOURCE_ORBIT};
use crate::mochi::registry::{
    Availability, RiskLevel, ToolContext, ToolDefinition, ToolError, ToolFuture,
};
use crate::mochi::MochiRuntime;
use crate::tasks::model::{format_date, local_parts_at, now_utc_ms, TODO_TIME_ZONE};

use estado::{Board, ClientHit, Config, NewItem, Outcome, State, WriteError};
use mcp::{OrbitError, StdioTransport, Transport};

/// Os ids das duas ferramentas no registro da M1.
pub const TOOL_CREATE: &str = "orbit_criar_pendencia";
pub const TOOL_COMPLETE: &str = "orbit_concluir_pendencia";
pub const TOOL_RESCHEDULE: &str = "orbit_remarcar_pendencia";
/// A capacidade que só os comandos do Hub acrescentam: sem ela as ferramentas nem aparecem.
pub const CLICK_CAPABILITY: &str = "orbit_card_click";

static STATE: LazyLock<Mutex<State>> = LazyLock::new(|| Mutex::new(State::default()));

/// Nos testes, um Orbit falso no lugar do processo de verdade.
#[cfg(test)]
static TEST_TRANSPORT: Mutex<Option<Arc<dyn Transport>>> = Mutex::new(None);

fn config() -> Option<Config> {
    estado::load_config(&estado::config_path())
}

/// O transporte de agora: o Orbit configurado, ou `None` quando não há configuração.
fn transport() -> Option<Arc<dyn Transport>> {
    #[cfg(test)]
    if let Some(t) = TEST_TRANSPORT
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .clone()
    {
        return Some(t);
    }
    let cfg = config()?;
    Some(Arc::new(StdioTransport::new(cfg.root.into())))
}

fn today() -> String {
    let (y, m, d, _, _) = local_parts_at(now_utc_ms(), TODO_TIME_ZONE);
    format_date(y, m, d)
}

// ── A agenda (J5.2) ───────────────────────────────────────────────────────────

/// A última leitura do Orbit falhou (fora do ar, ou ainda subindo). O Orbit não avisa quando fica
/// pronto, então é o Lumen que avisa as telas da agenda quando a próxima leitura dá certo.
static LEITURA_FALHOU: AtomicBool = AtomicBool::new(false);

/// `true` quando esta leitura é a primeira boa depois de uma ruim. Sem configuração não conta como
/// falha nem como volta: a tela já mostra "não conectada" e a configuração recarrega a página.
fn voltou(falhou: &AtomicBool, resultado: &Result<Vec<dados::Item>, OrbitError>) -> bool {
    match resultado {
        Ok(_) => falhou.swap(false, Ordering::Relaxed),
        Err(OrbitError::NotConfigured) => false,
        Err(_) => {
            falhou.store(true, Ordering::Relaxed);
            false
        }
    }
}

/// A agenda do Orbit como a terceira fonte da página Agenda (J4.1). Sem configuração o estado é
/// "não conectada". Configurado e sem resposta agora (ainda subindo ou fora do ar) é "offline":
/// não diz que não está conectado, e quando a leitura volta a tela e a ilha leem de novo.
pub struct OrbitSource {
    pub app: Option<AppHandle>,
}

impl AgendaSource for OrbitSource {
    fn read<'a>(
        &'a self,
        _from_ms: i64,
        _to_ms: i64,
    ) -> Pin<Box<dyn Future<Output = SourceReport> + Send + 'a>> {
        Box::pin(async move {
            let t = transport();
            let resultado = estado::read(t.as_deref(), &STATE, now_utc_ms()).await;
            if voltou(&LEITURA_FALHOU, &resultado) {
                if let Some(app) = &self.app {
                    for janela in [crate::HUB_LABEL, crate::island::WINDOW_LABEL] {
                        let _ = app.emit_to(janela, crate::google::AGENDA_CHANGED_EVENT, ());
                    }
                }
            }
            match resultado {
                Ok(items) => SourceReport {
                    id: SOURCE_ORBIT,
                    label: "Orbit",
                    state: "ok",
                    events: items
                        .iter()
                        .filter_map(dados::agenda_event)
                        .collect::<Vec<AgendaEvent>>(),
                },
                Err(OrbitError::NotConfigured) => {
                    SourceReport::not_connected(SOURCE_ORBIT, "Orbit")
                }
                Err(_) => SourceReport {
                    id: SOURCE_ORBIT,
                    label: "Orbit",
                    state: "offline",
                    events: Vec::new(),
                },
            }
        })
    }
}

/// J9.1: quantas pendências abertas o Orbit tem; `None` sem Orbit ou fora do ar. Só leitura.
#[allow(dead_code)]
pub(crate) async fn open_count() -> Option<usize> {
    let board = current_board().await;
    (board.state == "ok").then_some(board.cards.len())
}

// ── O quadro (J5.2) ───────────────────────────────────────────────────────────

/// As pendências do Orbit em modo somente leitura (sem tokens de escrita), para o painel da Ilha.
pub(crate) async fn read_only_cards() -> Vec<dados::Card> {
    let t = transport();
    match estado::read(t.as_deref(), &STATE, now_utc_ms()).await {
        Ok(items) => dados::cards(&items, &today(), |_| String::new()),
        Err(_) => Vec::new(),
    }
}

/// As pendências do Orbit com o token de uso único de cada uma, para os botões do painel da Ilha
/// (Concluir e Prazo). Vazio com o Orbit fora do ar ou sem configuração.
pub(crate) async fn island_cards() -> Vec<dados::Card> {
    let board = current_board().await;
    if board.state == "ok" {
        board.cards
    } else {
        Vec::new()
    }
}

fn notify_island(app: &AppHandle) {
    let _ = app.emit_to(crate::island::WINDOW_LABEL, "whatsapp-pessoal", ());
}

async fn current_board() -> Board {
    let t = transport();
    let mut board = estado::board(t.as_deref(), &STATE, now_utc_ms(), &today()).await;
    board.root = config().map(|c| c.root).unwrap_or_default();
    board
}

/// As pendências do Orbit como cartões, e o estado ("ok", "notConfigured" ou "offline"). Só leitura.
#[tauri::command]
pub async fn orbit_board(window: WebviewWindow) -> Result<Board, String> {
    crate::window_guard::only_hub(&window)?;
    Ok(current_board().await)
}

/// Guarda a pasta do Orbit (vazia desliga a integração). Só o caminho vai para disco.
#[tauri::command]
pub async fn orbit_set_root(window: WebviewWindow, root: Option<String>) -> Result<Board, String> {
    crate::window_guard::only_hub(&window)?;
    estado::save_config(&estado::config_path(), root.as_deref())?;
    STATE
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .invalidate();
    let on = root.as_deref().is_some_and(|r| !r.trim().is_empty());
    let what = if on {
        "orbit: pasta configurada"
    } else {
        "orbit: desligado"
    };
    crate::log::line(what);
    notify_island(window.app_handle());
    Ok(current_board().await)
}

/// Procura a pasta do Orbit sozinha (lugares prováveis e um Deno rodando). Só devolve o caminho
/// de uma pasta que passa na mesma validação do "Conectar"; não grava nada.
#[tauri::command]
pub async fn orbit_detect(window: WebviewWindow) -> Result<Option<String>, String> {
    crate::window_guard::only_hub(&window)?;
    tauri::async_runtime::spawn_blocking(|| {
        let home = crate::platform::home_dir();
        let lines = detectar::running_deno_cmdlines();
        detectar::find(&home, &lines).map(|p| p.to_string_lossy().into_owned())
    })
    .await
    .map_err(|_| "Não foi possível procurar o Orbit.".to_string())
}

/// Clientes do Orbit pelo nome, para o formulário de nova pendência. Só leitura.
#[tauri::command]
pub async fn orbit_clients(window: WebviewWindow, query: String) -> Result<Vec<ClientHit>, String> {
    crate::window_guard::only_hub(&window)?;
    let Some(t) = transport() else {
        return Err(mcp::OrbitError::NotConfigured.to_string());
    };
    estado::search_clients(t.as_ref(), &query)
        .await
        .map_err(|e| e.to_string())
}

/// "Responder cliente PJ" (J5.5): abre o painel do Orbit no navegador. Nada é enviado daqui.
#[tauri::command]
pub fn orbit_open(window: WebviewWindow) -> Result<(), String> {
    crate::window_guard::only_hub(&window)?;
    let cfg = config().ok_or_else(|| mcp::OrbitError::NotConfigured.to_string())?;
    crate::platform::open_url(&estado::panel_url(cfg.web_port));
    Ok(())
}

// ── Escrever, pelo registro da M1 (J5.3) ──────────────────────────────────────

/// O que a página recebe depois de concluir ou criar.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActionResult {
    pub board: Board,
    /// O item mudou no Orbit: nada foi gravado (J5.4).
    pub conflict: bool,
    /// O estado atual do item em conflito, quando ele ainda está no quadro.
    pub current: Option<dados::Card>,
    /// Quantas pendências parecidas o Orbit avisou que já existiam (só ao criar).
    pub duplicates: usize,
}

/// A porta de aprovação desta ferramenta é a da própria M1: o clique de primeira vez, com "sempre
/// permitir", vem do `TauriApprovalRequester` (a ilha e a notificação).
async fn invoke(
    app: &AppHandle,
    runtime: &MochiRuntime,
    tool: &str,
    input: Value,
) -> Result<Value, String> {
    let ctx = ToolContext::new().with_capability(CLICK_CAPABILITY);
    let (_keep_alive, cancel_rx) = tokio::sync::watch::channel(false);
    match runtime
        .invoke_tool_with_app(app, tool, input, &ctx, cancel_rx)
        .await
    {
        Ok(out) => Ok(out.output),
        Err(ToolError::ExecutionFailed(why)) => Err(why),
        Err(other) => Err(other.to_string()),
    }
}

fn result_of(board: Board, output: &Value, created: bool) -> ActionResult {
    let conflict = output.get("outcome").and_then(Value::as_str) == Some("conflict");
    let current = output
        .get("orbitId")
        .and_then(Value::as_i64)
        .filter(|_| conflict)
        .and_then(|id| board.cards.iter().find(|c| c.orbit_id == id).cloned());
    let duplicates = if created {
        output
            .get("duplicates")
            .and_then(Value::as_u64)
            .unwrap_or(0) as usize
    } else {
        0
    };
    ActionResult {
        board,
        conflict,
        current,
        duplicates,
    }
}

/// Conclui a pendência do cartão no Orbit. Risco médio: o clique de aprovação da M1 vem antes.
#[tauri::command]
pub async fn orbit_complete(
    window: WebviewWindow,
    app: AppHandle,
    runtime: tauri::State<'_, MochiRuntime>,
    id: String,
    token: String,
) -> Result<ActionResult, String> {
    crate::window_guard::only_hub(&window)?;
    complete_card(&app, runtime.inner(), id, token).await
}

/// O corpo de "Concluir", usado pelo Hub e pelo painel da Ilha (cada um com a sua guarda de janela).
pub(crate) async fn complete_card(
    app: &AppHandle,
    runtime: &MochiRuntime,
    id: String,
    token: String,
) -> Result<ActionResult, String> {
    if id.len() > 64 || token.len() > 128 {
        return Err("pedido inválido".into());
    }
    let output = invoke(
        app,
        runtime,
        TOOL_COMPLETE,
        json!({ "card": id, "token": token }),
    )
    .await?;
    notify_island(app);
    Ok(result_of(current_board().await, &output, false))
}

/// Remarca o prazo (data e hora) da pendência do cartão no Orbit. Risco médio, como concluir.
pub(crate) async fn reschedule_card(
    app: &AppHandle,
    runtime: &MochiRuntime,
    id: String,
    token: String,
    due_on: Option<String>,
    due_time: Option<String>,
) -> Result<ActionResult, String> {
    if id.len() > 64
        || token.len() > 128
        || due_on.as_deref().is_some_and(|d| d.len() > 10)
        || due_time.as_deref().is_some_and(|h| h.len() > 5)
    {
        return Err("pedido inválido".into());
    }
    let mut input = json!({ "card": id, "token": token });
    if let Some(d) = due_on.filter(|d| !d.trim().is_empty()) {
        input["dueOn"] = Value::String(d);
    }
    if let Some(h) = due_time.filter(|h| !h.trim().is_empty()) {
        input["dueTime"] = Value::String(h);
    }
    let output = invoke(app, runtime, TOOL_RESCHEDULE, input).await?;
    notify_island(app);
    Ok(result_of(current_board().await, &output, false))
}

/// Cria uma pendência no Orbit. Risco médio: o clique de aprovação da M1 vem antes.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn orbit_create(
    window: WebviewWindow,
    app: AppHandle,
    runtime: tauri::State<'_, MochiRuntime>,
    token: String,
    client_id: String,
    action: String,
    due_on: Option<String>,
    due_time: Option<String>,
) -> Result<ActionResult, String> {
    crate::window_guard::only_hub(&window)?;
    if token.len() > 128 || client_id.len() > 64 || action.len() > estado::MAX_ACTION * 4 {
        return Err("pedido inválido".into());
    }
    let mut input = json!({ "token": token, "clientId": client_id, "action": action });
    if let Some(d) = due_on.filter(|d| !d.trim().is_empty()) {
        input["dueOn"] = Value::String(d);
    }
    if let Some(h) = due_time.filter(|h| !h.trim().is_empty()) {
        input["dueTime"] = Value::String(h);
    }
    let output = invoke(&app, runtime.inner(), TOOL_CREATE, input).await?;
    notify_island(&app);
    Ok(result_of(current_board().await, &output, true))
}

fn arg<'a>(input: &'a Value, key: &str) -> &'a str {
    input.get(key).and_then(Value::as_str).unwrap_or("")
}

fn opt<'a>(input: &'a Value, key: &str) -> Option<&'a str> {
    input
        .get(key)
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
}

fn need_click(ctx: &ToolContext) -> Availability {
    if ctx.has_capability(CLICK_CAPABILITY)
        || ctx.has_capability(crate::mochi::registry::ROUTINE_CAP_ORBIT)
    {
        Availability::Available
    } else {
        Availability::Unavailable {
            reason: "só pelo botão do cartão do Orbit no quadro ou por rotina aprovada".to_string(),
        }
    }
}

fn complete_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "card": { "type": "string", "minLength": 1, "maxLength": 64 },
            "token": { "type": "string", "minLength": 1, "maxLength": 128 }
        },
        "required": ["card", "token"],
        "additionalProperties": false
    })
}

fn reschedule_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "card": { "type": "string", "minLength": 1, "maxLength": 64 },
            "token": { "type": "string", "minLength": 1, "maxLength": 128 },
            "dueOn": { "type": "string", "maxLength": 10 },
            "dueTime": { "type": "string", "maxLength": 5 }
        },
        "required": ["card", "token"],
        "additionalProperties": false
    })
}

fn create_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "token": { "type": "string", "minLength": 1, "maxLength": 128 },
            "clientId": { "type": "string", "minLength": 1, "maxLength": 64 },
            "action": { "type": "string", "minLength": 1, "maxLength": estado::MAX_ACTION * 4 },
            "dueOn": { "type": "string", "maxLength": 10 },
            "dueTime": { "type": "string", "maxLength": 5 }
        },
        "required": ["token", "clientId", "action"],
        "additionalProperties": false
    })
}

fn verified(_: &Value, output: &Value) -> Result<(), ToolError> {
    if output.get("verified").and_then(Value::as_bool) == Some(true) {
        Ok(())
    } else {
        Err(ToolError::VerificationFailed(
            "a releitura do Orbit não confirmou o resultado".to_string(),
        ))
    }
}

/// `orbit_concluir_pendencia`: risco **médio**, fixo aqui. Conclui no Orbit, pelo MCP dele, com a
/// versão lida; se o item mudou, o Orbit não grava.
pub fn complete_tool() -> ToolDefinition {
    ToolDefinition {
        id: TOOL_COMPLETE,
        description: "Conclui uma pendência do Orbit (CRM do trabalho) pelo MCP dele. Se o item mudou desde a leitura, nada é gravado.",
        input_schema: complete_schema(),
        risk: RiskLevel::Medium,
        timeout: Duration::from_secs(40),
        check_availability: need_click,
        dry_run: |_| Ok("Concluir esta pendência no Orbit. O Orbit registra a mudança na auditoria dele.".to_string()),
        execute: |input, _ctx| -> ToolFuture { Box::pin(run_complete(input)) },
        verify: verified,
        audit_summary: |_, result| match result {
            Ok(_) => "Pendência do Orbit concluída (ou conflito de versão: nada gravado).".to_string(),
            Err(_) => "Conclusão de pendência do Orbit recusada ou sem efeito.".to_string(),
        },
    }
}

/// `orbit_remarcar_pendencia`: risco **médio**, fixo aqui. Muda data e hora do prazo no Orbit, pelo
/// MCP dele, com a versão lida; se o item mudou, o Orbit não grava. Sem data, tira o prazo.
pub fn reschedule_tool() -> ToolDefinition {
    ToolDefinition {
        id: TOOL_RESCHEDULE,
        description: "Remarca o prazo (data e hora) de uma pendência do Orbit (CRM do trabalho) pelo MCP dele. Se o item mudou desde a leitura, nada é gravado.",
        input_schema: reschedule_schema(),
        risk: RiskLevel::Medium,
        timeout: Duration::from_secs(40),
        check_availability: need_click,
        dry_run: |_| Ok("Remarcar o prazo desta pendência no Orbit. O Orbit registra a mudança na auditoria dele e atualiza o Google Agenda.".to_string()),
        execute: |input, _ctx| -> ToolFuture { Box::pin(run_reschedule(input)) },
        verify: verified,
        audit_summary: |_, result| match result {
            Ok(_) => "Prazo de pendência do Orbit remarcado (ou conflito de versão: nada gravado).".to_string(),
            Err(_) => "Remarcação de pendência do Orbit recusada ou sem efeito.".to_string(),
        },
    }
}

/// `orbit_criar_pendencia`: risco **médio**, fixo aqui. Cria no Orbit, pelo MCP dele.
pub fn create_tool() -> ToolDefinition {
    ToolDefinition {
        id: TOOL_CREATE,
        description: "Cria uma pendência no Orbit (CRM do trabalho) pelo MCP dele. Com data, o Orbit também a põe no Google Agenda dele, sem convidados.",
        input_schema: create_schema(),
        risk: RiskLevel::Medium,
        timeout: Duration::from_secs(40),
        check_availability: need_click,
        dry_run: |_| Ok("Criar uma pendência no Orbit. Com data, o Orbit a põe no Google Agenda dele (sem convidados) e registra na auditoria.".to_string()),
        execute: |input, _ctx| -> ToolFuture { Box::pin(run_create(input)) },
        verify: verified,
        audit_summary: |_, result| match result {
            Ok(_) => "Pendência criada no Orbit.".to_string(),
            Err(_) => "Criação de pendência no Orbit recusada ou sem efeito.".to_string(),
        },
    }
}

fn failed(e: &WriteError) -> ToolError {
    let code = match e {
        WriteError::Orbit(o) => o.code(),
        WriteError::TokenMismatch => "orbit-pedido-sem-token",
        WriteError::NotFound => "orbit-pendencia-nao-encontrada",
        WriteError::Invalid(_) => "orbit-formulario-invalido",
        WriteError::Unverified => "orbit-resultado-nao-confirmado",
    };
    crate::log::line(code);
    ToolError::ExecutionFailed(e.to_string())
}

async fn run_complete(input: Value) -> Result<Value, ToolError> {
    let card = arg(&input, "card").to_string();
    let Some(t) = transport() else {
        return Err(ToolError::ExecutionFailed(
            mcp::OrbitError::NotConfigured.to_string(),
        ));
    };
    let id = dados::orbit_id(&card).unwrap_or(0);
    match estado::complete(
        t.as_ref(),
        &STATE,
        &card,
        arg(&input, "token"),
        now_utc_ms(),
    )
    .await
    {
        Ok(Outcome::Done) => {
            crate::log::line("orbit: pendência concluída");
            Ok(json!({ "outcome": "done", "verified": true, "orbitId": id }))
        }
        Ok(Outcome::Conflict(_)) => {
            crate::log::line("orbit: conflito de versão, nada gravado");
            Ok(json!({ "outcome": "conflict", "verified": true, "orbitId": id }))
        }
        Err(e) => Err(failed(&e)),
    }
}

async fn run_reschedule(input: Value) -> Result<Value, ToolError> {
    let card = arg(&input, "card").to_string();
    let Some(t) = transport() else {
        return Err(ToolError::ExecutionFailed(
            mcp::OrbitError::NotConfigured.to_string(),
        ));
    };
    let id = dados::orbit_id(&card).unwrap_or(0);
    match estado::reschedule(
        t.as_ref(),
        &STATE,
        &card,
        arg(&input, "token"),
        opt(&input, "dueOn"),
        opt(&input, "dueTime"),
        now_utc_ms(),
    )
    .await
    {
        Ok(Outcome::Done) => {
            crate::log::line("orbit: prazo remarcado");
            Ok(json!({ "outcome": "done", "verified": true, "orbitId": id }))
        }
        Ok(Outcome::Conflict(_)) => {
            crate::log::line("orbit: conflito de versão, nada gravado");
            Ok(json!({ "outcome": "conflict", "verified": true, "orbitId": id }))
        }
        Err(e) => Err(failed(&e)),
    }
}

async fn run_create(input: Value) -> Result<Value, ToolError> {
    let Some(t) = transport() else {
        return Err(ToolError::ExecutionFailed(
            mcp::OrbitError::NotConfigured.to_string(),
        ));
    };
    let new = NewItem {
        client_id: arg(&input, "clientId").to_string(),
        action: arg(&input, "action").to_string(),
        due_on: opt(&input, "dueOn").map(str::to_string),
        due_time: opt(&input, "dueTime").map(str::to_string),
    };
    match estado::create(t.as_ref(), &STATE, arg(&input, "token"), &new, now_utc_ms()).await {
        Ok(made) => {
            crate::log::line("orbit: pendência criada");
            Ok(
                json!({ "outcome": "created", "verified": true, "orbitId": made.id, "duplicates": made.duplicates }),
            )
        }
        Err(e) => Err(failed(&e)),
    }
}

/// Registra as duas ferramentas no registro padrão da M1 (`ToolRegistry::with_default_tools`).
pub fn register(registry: &mut crate::mochi::registry::ToolRegistry) {
    registry
        .register_and_enable(complete_tool())
        .expect("definição de concluir pendência do Orbit deve ser válida");
    registry
        .register_and_enable(reschedule_tool())
        .expect("definição de remarcar pendência do Orbit deve ser válida");
    registry
        .register_and_enable(create_tool())
        .expect("definição de criar pendência do Orbit deve ser válida");
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};

    use tokio::sync::watch;

    use super::*;
    use crate::mochi::audit::AuditLog;
    use crate::mochi::permissions::{
        ApprovalFuture, ApprovalPromptRequest, ApprovalRequester, PermissionEngine,
        UserApprovalReply,
    };
    use crate::mochi::registry::ToolRegistry;
    use mcp::fake::FakeOrbit;

    /// A porta de aprovação dos testes: responde sempre o mesmo e conta os pedidos.
    struct CountingRequester {
        reply: UserApprovalReply,
        asked: AtomicUsize,
    }

    impl ApprovalRequester for CountingRequester {
        fn request<'a>(&'a self, _prompt: ApprovalPromptRequest) -> ApprovalFuture<'a> {
            self.asked.fetch_add(1, Ordering::SeqCst);
            let reply = self.reply;
            Box::pin(async move { reply })
        }
    }

    /// Os testes que usam o estado global e o transporte falso andam um de cada vez.
    static SERIAL: Mutex<()> = Mutex::new(());

    fn serial() -> std::sync::MutexGuard<'static, ()> {
        SERIAL.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn use_fake(fake: Arc<FakeOrbit>) {
        *TEST_TRANSPORT
            .lock()
            .unwrap_or_else(PoisonError::into_inner) = Some(fake);
        *STATE.lock().unwrap_or_else(PoisonError::into_inner) = State::default();
    }

    fn release() {
        *TEST_TRANSPORT
            .lock()
            .unwrap_or_else(PoisonError::into_inner) = None;
    }

    fn runtime(tag: &str) -> (std::path::PathBuf, MochiRuntime) {
        static N: AtomicUsize = AtomicUsize::new(0);
        let dir = std::env::temp_dir().join(format!(
            "lumen-orbit-{tag}-{}-{}",
            std::process::id(),
            N.fetch_add(1, Ordering::SeqCst)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let perms = dir.join("perms.json");
        std::fs::write(&perms, "{\"version\":1,\"alwaysAllow\":[]}\n").unwrap();
        let rt = MochiRuntime::new_with_parts(
            Arc::new(ToolRegistry::with_default_tools()),
            Arc::new(PermissionEngine::load_from(perms)),
            Arc::new(AuditLog::load_from(dir.join("audit.json"))),
        );
        (dir, rt)
    }

    fn fake_with_items() -> Arc<FakeOrbit> {
        Arc::new(FakeOrbit::with(vec![
            dados::testing::item(1, 3, "Enviar proposta", Some("2026-12-08")),
            dados::testing::item(2, 1, "Ligar", Some("2026-12-09")),
        ]))
    }

    fn token_for(card: &str) -> String {
        let mut s = STATE.lock().unwrap_or_else(PoisonError::into_inner);
        estado::board_of(&mut s, "ok", "2026-12-05")
            .cards
            .into_iter()
            .find(|c| c.id == card)
            .unwrap()
            .move_token
    }

    #[test]
    fn both_tools_are_medium_risk_fixed_in_the_registry_and_need_the_card_click() {
        for def in [complete_tool(), reschedule_tool(), create_tool()] {
            assert_eq!(def.risk, RiskLevel::Medium, "{}", def.id);
            assert!(
                matches!(
                    (def.check_availability)(&ToolContext::new()),
                    Availability::Unavailable { .. }
                ),
                "o modelo não vê {}",
                def.id
            );
            assert_eq!(
                (def.check_availability)(&ToolContext::new().with_capability(CLICK_CAPABILITY)),
                Availability::Available
            );
        }
        let registry = ToolRegistry::with_default_tools();
        assert!(registry.is_enabled(TOOL_COMPLETE) && registry.is_enabled(TOOL_CREATE));
        let listed: Vec<String> = registry
            .list_available(&ToolContext::new())
            .into_iter()
            .map(|d| d.id)
            .collect();
        assert!(
            !listed.iter().any(|id| id.starts_with("orbit_")),
            "sem o clique do cartão nenhuma ferramenta do Orbit é oferecida ao modelo"
        );
    }

    #[tokio::test]
    #[allow(clippy::await_holding_lock)]
    async fn the_first_click_asks_then_always_allow_stops_asking() {
        let _g = serial();
        let fake = fake_with_items();
        use_fake(fake.clone());
        let (dir, rt) = runtime("always");
        let ctx = ToolContext::new().with_capability(CLICK_CAPABILITY);
        estado::board(Some(fake.as_ref()), &STATE, now_utc_ms(), "2026-12-05").await;

        // Sem clique (nenhuma resposta), nada é gravado.
        let (_tx, rx) = watch::channel(false);
        let deny = CountingRequester {
            reply: UserApprovalReply::NoResponse,
            asked: AtomicUsize::new(0),
        };
        let t1 = token_for("orbit-1");
        let err = rt
            .invoke_tool(
                TOOL_COMPLETE,
                json!({ "card": "orbit-1", "token": t1 }),
                &ctx,
                &deny,
                rx,
            )
            .await
            .unwrap_err();
        assert!(matches!(err, ToolError::PermissionDenied(_)));
        assert_eq!(deny.asked.load(Ordering::SeqCst), 1);
        assert!(fake.calls().iter().all(|(t, _)| t != "complete_follow_up"));

        // "Sempre permitir": executa e verifica.
        let (_tx, rx) = watch::channel(false);
        let always = CountingRequester {
            reply: UserApprovalReply::AllowAlways,
            asked: AtomicUsize::new(0),
        };
        let out = rt
            .invoke_tool(
                TOOL_COMPLETE,
                json!({ "card": "orbit-1", "token": t1 }),
                &ctx,
                &always,
                rx,
            )
            .await
            .unwrap();
        assert_eq!(out.risk, RiskLevel::Medium);
        assert_eq!(out.output["outcome"], "done");
        assert_eq!(fake.item(1).unwrap().status, "done");

        // Da segunda vez não pergunta mais (a ferramenta ficou em "sempre permitir"), nem para criar? Não: criar é outra ferramenta.
        estado::board(Some(fake.as_ref()), &STATE, now_utc_ms(), "2026-12-05").await;
        let t2 = token_for("orbit-2");
        let (_tx, rx) = watch::channel(false);
        let none = CountingRequester {
            reply: UserApprovalReply::NoResponse,
            asked: AtomicUsize::new(0),
        };
        let out = rt
            .invoke_tool(
                TOOL_COMPLETE,
                json!({ "card": "orbit-2", "token": t2 }),
                &ctx,
                &none,
                rx,
            )
            .await
            .unwrap();
        assert_eq!(out.output["outcome"], "done");
        assert_eq!(none.asked.load(Ordering::SeqCst), 0);
        let (_tx, rx) = watch::channel(false);
        let form = STATE
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .create_token_for_tests();
        let err = rt
            .invoke_tool(
                TOOL_CREATE,
                json!({ "token": form, "clientId": "cli-1", "action": "Nova pendência" }),
                &ctx,
                &none,
                rx,
            )
            .await
            .unwrap_err();
        assert!(
            matches!(err, ToolError::PermissionDenied(_)),
            "criar continua pedindo o clique da primeira vez"
        );
        assert!(fake.calls().iter().all(|(t, _)| t != "add_follow_up"));
        release();
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    #[allow(clippy::await_holding_lock)]
    async fn creating_through_the_registry_checks_the_result_and_reports_duplicates() {
        let _g = serial();
        let fake = fake_with_items();
        use_fake(fake.clone());
        let (dir, rt) = runtime("create");
        let ctx = ToolContext::new().with_capability(CLICK_CAPABILITY);
        let b = estado::board(Some(fake.as_ref()), &STATE, now_utc_ms(), "2026-12-05").await;
        let (_tx, rx) = watch::channel(false);
        let once = CountingRequester {
            reply: UserApprovalReply::AllowOnce,
            asked: AtomicUsize::new(0),
        };
        let out = rt
            .invoke_tool(TOOL_CREATE, json!({ "token": b.create_token, "clientId": "cli-1", "action": "Mandar o contrato", "dueOn": "2026-12-12" }), &ctx, &once, rx)
            .await
            .unwrap();
        assert_eq!(out.output["outcome"], "created");
        let id = out.output["orbitId"].as_i64().unwrap();
        assert_eq!(fake.item(id).unwrap().action, "Mandar o contrato");
        // O resumo de auditoria da M1 não carrega nada do conteúdo.
        assert!(
            !out.audit_summary.contains("contrato") && !out.dry_run_summary.contains("contrato")
        );
        release();
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    #[allow(clippy::await_holding_lock)]
    async fn orbit_down_is_offline_not_disconnected_and_the_rest_working() {
        let _g = serial();
        let fake = fake_with_items();
        use_fake(fake.clone());
        let fonte = OrbitSource { app: None };
        let report = fonte.read(0, i64::MAX).await;
        assert_eq!(report.state, "ok");
        assert_eq!(report.events.len(), 2);
        assert!(report.events.iter().all(|e| e.source == "orbit"));
        fake.set_down(true);
        *STATE.lock().unwrap_or_else(PoisonError::into_inner) = State::default();
        // Configurado mas sem resposta (ainda subindo ou fora do ar): não é "não conectada".
        let down = fonte.read(0, i64::MAX).await;
        assert_eq!((down.state, down.events.len()), ("offline", 0));
        // Sem nenhuma configuração (sem transporte) o resultado é "não conectada".
        release();
        *STATE.lock().unwrap_or_else(PoisonError::into_inner) = State::default();
        if config().is_none() {
            assert_eq!(fonte.read(0, i64::MAX).await.state, "not_connected");
        }
    }

    #[test]
    fn a_primeira_leitura_boa_depois_de_uma_ruim_avisa_a_volta() {
        let falhou = AtomicBool::new(false);
        let ok: Result<Vec<dados::Item>, OrbitError> = Ok(Vec::new());
        let fora: Result<Vec<dados::Item>, OrbitError> = Err(OrbitError::Offline);
        let sem_config: Result<Vec<dados::Item>, OrbitError> = Err(OrbitError::NotConfigured);

        assert!(!voltou(&falhou, &ok), "sem falha antes, não há volta");
        assert!(!voltou(&falhou, &fora), "a falha não avisa volta");
        assert!(
            !voltou(&falhou, &sem_config),
            "sem configuração não conta como volta"
        );
        assert!(voltou(&falhou, &ok), "a primeira boa depois da falha avisa");
        assert!(!voltou(&falhou, &ok), "só avisa uma vez");
    }

    // ── Nenhuma escrita fora do MCP ───────────────────────────────────────────

    /// O código do módulo (sem comentários e sem os testes), para as varreduras.
    fn production_code(file: &str) -> String {
        let src = std::fs::read_to_string(
            std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("src")
                .join("orbit")
                .join(file),
        )
        .unwrap();
        let src = src.replace("\r\n", "\n");
        let markers = [
            "#[cfg(test)]\nmod tests {",
            "#[cfg(test)]\npub mod fake",
            "#[cfg(test)]\npub mod testing",
        ];
        let end = markers
            .iter()
            .filter_map(|m| src.find(m))
            .min()
            .unwrap_or(src.len());
        let body = src[..end].to_string();
        body.lines()
            .filter(|l| !l.trim_start().starts_with("//"))
            .collect::<Vec<_>>()
            .join("\n")
    }

    #[test]
    fn the_module_has_no_database_access_and_no_other_orbit_write_path() {
        for file in ["mod.rs", "mcp.rs", "estado.rs", "dados.rs"] {
            let code = production_code(file).to_lowercase();
            for banned in [
                "rusqlite",
                "sqlite",
                "orbit.db",
                ".db\"",
                "connection::open",
                "execute_batch",
                "insert into",
                "update follow",
                "delete from",
            ] {
                assert!(
                    !code.contains(banned),
                    "{file} não pode conter `{banned}`: o Orbit só é escrito pelo MCP dele"
                );
            }
        }
        // Só `mcp.rs` abre um processo; nenhum outro arquivo do módulo fala com o Orbit por fora.
        for file in ["mod.rs", "estado.rs", "dados.rs"] {
            let code = production_code(file);
            assert!(
                !code.contains("Command::new")
                    && !code.contains("reqwest")
                    && !code.contains("TcpStream"),
                "{file} não fala com o Orbit por fora do MCP"
            );
        }
        // As escritas do MCP são só estas três (criar, concluir e remarcar), e só `estado.rs` as chama.
        for file in ["mod.rs", "dados.rs"] {
            let code = production_code(file);
            assert!(
                !code.contains("add_follow_up")
                    && !code.contains("complete_follow_up")
                    && !code.contains("update_follow_up"),
                "{file}"
            );
        }
        assert_eq!(
            mcp::WRITE_TOOLS,
            ["add_follow_up", "complete_follow_up", "update_follow_up"]
        );
    }

    #[test]
    fn nothing_pj_goes_through_the_personal_bridge_and_no_log_carries_text() {
        for file in ["mod.rs", "mcp.rs", "estado.rs", "dados.rs"] {
            let code = production_code(file);
            for banned in [
                "pessoal::",
                "whatsapp::",
                "send_message",
                "/api/sends",
                "Provider",
            ] {
                assert!(!code.contains(banned), "{file} não pode tocar a ponte do WhatsApp (`{banned}`): o envio PJ é só do Approval Gate do Orbit");
            }
            for line in code.lines().filter(|l| l.contains("log::line")) {
                assert!(
                    !line.contains("format!") && !line.contains('{'),
                    "{file}: o log leva só frases fixas: {line}"
                );
            }
        }
    }

    #[test]
    fn the_only_address_opened_is_the_local_panel() {
        let code = production_code("mod.rs");
        assert_eq!(code.matches("open_url(").count(), 1);
        assert!(code.contains("estado::panel_url(cfg.web_port)"));
    }
}
