//! Núcleo de execução do assistente Mochi no Lumen.
//!
//! Orquestra pausa rápida, registro deny-by-default, validação estrita de entrada,
//! simulação (`dry_run`), autorização fail-closed (`PermissionEngine` + `PermitToken`),
//! execução sob timeout + cancelamento cooperativo (`tokio::select!`), verificação
//! obrigatória pós-execução (`verify`) e resumo para auditoria.

pub mod approval_bridge;
pub mod audit;
pub mod buttons;
pub mod chat_bridge;
#[cfg(test)]
mod conferencia_ap00;
#[cfg(test)]
mod conferencia_j17;
pub mod guardas;
pub mod host;
pub mod mcp_config;
pub mod mcp_server;
pub mod permissions;
pub mod previa;
pub mod registry;
pub mod sanitize;
pub mod tools;

use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::watch;

pub const MOCHI_RUN_STATE_EVENT: &str = "mochi-run-state";
pub const MOCHI_PAUSED_EVENT: &str = "mochi-paused";
pub const MOCHI_QUEUE_EVENT: &str = "mochi-queue";
pub const MOCHI_DEFERRED_OUTCOME_EVENT: &str = "mochi-deferred-outcome";

/// Estado terminal de uma ferramenta executada após aprovação adiada.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DeferredOutcomeStatus {
    Succeeded,
    VerificationFailed,
    ExecutionFailed,
    Denied,
    TimedOut,
    Cancelled,
    Paused,
}

/// Evento estruturado emitido ao término de uma execução adiada (com resumo redigido em pt-BR).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeferredToolOutcomePayload {
    pub request_id: String,
    pub tool_id: String,
    pub status: DeferredOutcomeStatus,
    pub summary: String,
}

/// Receptor de resultados terminais das ferramentas executadas em segundo plano após aprovação adiada.
pub trait DeferredOutcomeSink: Send + Sync {
    fn emit_deferred_outcome(&self, payload: DeferredToolOutcomePayload);
}

impl DeferredOutcomeSink for AppHandle {
    fn emit_deferred_outcome(&self, payload: DeferredToolOutcomePayload) {
        emit_deferred_outcome(self, &payload);
        crate::chat_proprio::on_deferred_outcome(&payload);
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QueuedMessage {
    pub id: u64,
    pub text: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MochiRunState {
    Thinking,
    AwaitingClick,
    Executing,
    Done,
    Failed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MochiRunStatePayload {
    pub state: MochiRunState,
    pub tool: Option<String>,
    pub detail: Option<String>,
}

pub(crate) trait RunProgressObserver: Send + Sync {
    fn on_awaiting_click(&self, tool_id: &str);
    fn on_executing(&self, tool_id: &str);
}

struct ObservedRequester<'a> {
    inner: &'a dyn ApprovalRequester,
    tool_id: &'a str,
    observer: Option<&'a dyn RunProgressObserver>,
}

impl ApprovalRequester for ObservedRequester<'_> {
    fn request<'a>(&'a self, prompt: ApprovalPromptRequest) -> ApprovalFuture<'a> {
        if let Some(obs) = self.observer {
            obs.on_awaiting_click(self.tool_id);
        }
        self.inner.request(prompt)
    }
}

#[derive(Debug)]
struct ActiveRun {
    run_id: u64,
    cancel_tx: watch::Sender<bool>,
    pending_request_ids: Vec<String>,
    queued: VecDeque<QueuedMessage>,
    silent_cancel: Arc<AtomicBool>,
}

#[derive(Debug)]
struct SideRun {
    cancel_tx: watch::Sender<bool>,
    pending_request_ids: Vec<String>,
}

struct IdBoundRequester {
    inner: Arc<dyn ApprovalRequester>,
    request_id: String,
}

impl ApprovalRequester for IdBoundRequester {
    fn request<'a>(&'a self, prompt: ApprovalPromptRequest) -> ApprovalFuture<'a> {
        self.inner.request_with_id(self.request_id.clone(), prompt)
    }
}

struct DeferredRegistrationGuard {
    deferred_approvals: Arc<Mutex<HashMap<String, watch::Sender<bool>>>>,
    request_id: String,
}

impl Drop for DeferredRegistrationGuard {
    fn drop(&mut self) {
        self.deferred_approvals
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(&self.request_id);
    }
}

pub use audit::{AuditDecision, AuditResult};
pub use registry::validate_schema;

use approval_bridge::TauriApprovalRequester;
use audit::{AuditEntry, AuditLog};
use permissions::{
    ApprovalFuture, ApprovalPromptRequest, ApprovalRequester, PermissionDecision, PermissionEngine,
    PermissionStatus, PermitToken, PreflightDecision,
};
#[cfg(test)]
use permissions::{DefaultDenyRequester, UserApprovalReply};
use registry::{
    is_valid_tool_id, ExecutionContext, RiskLevel, ToolContext, ToolDefinition, ToolDescriptor,
    ToolError, ToolRegistry,
};
#[cfg(test)]
use registry::{ping_tool, Availability, ToolFuture};

/// Resultado completo de uma execução de ferramenta bem-sucedida e verificada.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ToolExecutionOutcome {
    pub tool_id: String,
    pub risk: RiskLevel,
    pub decision: PermissionDecision,
    pub dry_run_summary: String,
    pub output: Value,
    pub audit_summary: String,
}

/// Metadados de uma chamada adiada aguardando aprovação humana.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PendingApprovalInfo {
    pub request_id: String,
    pub tool_id: String,
    pub risk: RiskLevel,
    pub dry_run_summary: String,
    pub allow_always: bool,
}

/// Resultado do despacho com pré-verificação: executado agora ou aguardando clique humano.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ToolDispatchOutcome {
    Executed(ToolExecutionOutcome),
    PendingApproval(PendingApprovalInfo),
}

/// Resultado da execução desacompanhada (rotinas agendadas e por vigia):
/// executa imediatamente quando `Ready`, ou devolve `NeedsApproval` sem bloquear no pipe ao vivo.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum UnattendedToolOutcome {
    Executed(ToolExecutionOutcome),
    NeedsApproval {
        risk: RiskLevel,
        dry_run_summary: String,
    },
}

/// Solicitante sem bloqueio para execuções desacompanhadas: nunca fala com `crate::pipe`.
/// Se `PermissionEngine::authorize_with_guard` ainda precisar de clique (ex.: `alwaysAllow`
/// revogado entre o `preflight` e a autorização), registra o pedido e devolve `NoResponse`.
struct NoLivePromptRequester {
    prompted: AtomicBool,
}

impl NoLivePromptRequester {
    fn new() -> Self {
        Self {
            prompted: AtomicBool::new(false),
        }
    }

    fn was_prompted(&self) -> bool {
        self.prompted.load(Ordering::SeqCst)
    }
}

impl ApprovalRequester for NoLivePromptRequester {
    fn request<'a>(
        &'a self,
        _prompt: permissions::ApprovalPromptRequest,
    ) -> permissions::ApprovalFuture<'a> {
        self.prompted.store(true, Ordering::SeqCst);
        Box::pin(async { permissions::UserApprovalReply::NoResponse })
    }
}

/// Solicitante escopado para passos `RiskLevel::Medium` pré-autorizados pela impressão SHA-256
/// aprovada de uma rotina. Nunca autoriza `RiskLevel::High`, nunca grava `alwaysAllow` global
/// e só vale uma única vez para a ferramenta exata do passo.
struct RoutinePreAuthRequester {
    pre_auth: crate::rotinas::modelo::RoutinePreAuth,
    used: AtomicBool,
}

impl RoutinePreAuthRequester {
    fn new(pre_auth: crate::rotinas::modelo::RoutinePreAuth) -> Self {
        Self {
            pre_auth,
            used: AtomicBool::new(false),
        }
    }
}

impl ApprovalRequester for RoutinePreAuthRequester {
    fn request<'a>(
        &'a self,
        prompt: permissions::ApprovalPromptRequest,
    ) -> permissions::ApprovalFuture<'a> {
        // Garantia dupla ("Nada enviado sozinho"): RiskLevel::High nunca passa por RoutinePreAuth.
        let allowed = !self.used.swap(true, Ordering::SeqCst)
            && prompt.risk == RiskLevel::Medium
            && self.pre_auth.matches_tool(&prompt.tool_id);
        Box::pin(async move {
            if allowed {
                permissions::UserApprovalReply::AllowOnce
            } else {
                permissions::UserApprovalReply::NoResponse
            }
        })
    }
}

struct PreparedToolCall {
    tool: Arc<ToolDefinition>,
    dry_run_summary: String,
}

/// Runtime central do Mochi na camada Rust.
#[derive(Debug, Clone)]
pub struct MochiRuntime {
    pub registry: Arc<ToolRegistry>,
    pub permissions: Arc<PermissionEngine>,
    pub audit: Arc<AuditLog>,
    mcp: Arc<Mutex<Option<mcp_server::McpServerHandle>>>,
    next_run_id: Arc<AtomicU64>,
    next_queue_id: Arc<AtomicU64>,
    active_run: Arc<Mutex<Option<ActiveRun>>>,
    side_runs: Arc<Mutex<HashMap<u64, SideRun>>>,
    deferred_approvals: Arc<Mutex<HashMap<String, watch::Sender<bool>>>>,
}

impl Default for MochiRuntime {
    fn default() -> Self {
        Self::new_default()
    }
}

impl MochiRuntime {
    /// Cria o runtime padrão (`ping` habilitada, permissões em `%APPDATA%\Coucou\mochi-permissions.json`
    /// e auditoria em `%LOCALAPPDATA%\Coucou\mochi-audit.json`).
    pub fn new_default() -> Self {
        Self::new_with_parts(
            Arc::new(ToolRegistry::with_default_tools()),
            Arc::new(PermissionEngine::new_default()),
            Arc::new(AuditLog::new_default()),
        )
    }

    /// Cria o runtime usando `ToolRegistry` e `PermissionEngine` explícitos.
    #[cfg(test)]
    pub fn new(registry: Arc<ToolRegistry>, permissions: Arc<PermissionEngine>) -> Self {
        let audit = Arc::new(AuditLog::new_in_memory());
        Self::new_with_parts(registry, permissions, audit)
    }

    /// Cria o runtime usando `ToolRegistry`, `PermissionEngine` e `AuditLog` explícitos.
    pub fn new_with_parts(
        registry: Arc<ToolRegistry>,
        permissions: Arc<PermissionEngine>,
        audit: Arc<AuditLog>,
    ) -> Self {
        Self {
            registry,
            permissions,
            audit,
            mcp: Arc::new(Mutex::new(None)),
            next_run_id: Arc::new(AtomicU64::new(1)),
            next_queue_id: Arc::new(AtomicU64::new(1)),
            active_run: Arc::new(Mutex::new(None)),
            side_runs: Arc::new(Mutex::new(HashMap::new())),
            deferred_approvals: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    /// Clona o runtime sem reter referência a `McpServerHandle` (evita ciclo no loop MCP),
    /// mas compartilha `active_run` e `next_run_id` para unificar pausa rápida e cancelamento.
    pub(crate) fn detached_for_mcp(&self) -> Self {
        Self {
            registry: Arc::clone(&self.registry),
            permissions: Arc::clone(&self.permissions),
            audit: Arc::clone(&self.audit),
            mcp: Arc::new(Mutex::new(None)),
            next_run_id: Arc::clone(&self.next_run_id),
            next_queue_id: Arc::clone(&self.next_queue_id),
            active_run: Arc::clone(&self.active_run),
            side_runs: Arc::clone(&self.side_runs),
            deferred_approvals: Arc::clone(&self.deferred_approvals),
        }
    }

    pub(crate) fn set_mcp_handle(&self, handle: mcp_server::McpServerHandle) {
        let mut guard = self.mcp.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(previous) = guard.take() {
            previous.shutdown();
        }
        *guard = Some(handle);
    }

    pub(crate) fn shutdown_mcp(&self) {
        let handle = {
            let mut guard = self.mcp.lock().unwrap_or_else(PoisonError::into_inner);
            guard.take()
        };
        if let Some(handle) = handle {
            handle.shutdown();
        }
    }

    /// Cria o runtime usando um `ToolRegistry` explícito e o `PermissionEngine` padrão.
    #[cfg(test)]
    pub fn new_with_registry(registry: Arc<ToolRegistry>) -> Self {
        Self::new(registry, Arc::new(PermissionEngine::new_default()))
    }

    /// Retorna referência ao registro de ferramentas.
    pub fn registry(&self) -> &Arc<ToolRegistry> {
        &self.registry
    }

    /// Retorna referência ao motor de permissões fail-closed.
    #[cfg(test)]
    pub fn permissions(&self) -> &Arc<PermissionEngine> {
        &self.permissions
    }

    /// Retorna referência ao registro local redigido de auditoria.
    pub fn audit(&self) -> &Arc<AuditLog> {
        &self.audit
    }

    /// Informa se a execução está bloqueada pela pausa global ou do contexto.
    pub fn is_paused(&self, ctx: &ToolContext) -> bool {
        ctx.paused || crate::proativo::pausa_global_ativa()
    }

    /// Inicia o rastreamento de uma execução cancelável e devolve `(run_id, cancel_rx)`.
    pub fn begin_run(&self) -> (u64, watch::Receiver<bool>) {
        let (run_id, cancel_rx, _) = self.begin_run_tracked();
        (run_id, cancel_rx)
    }

    /// Inicia o rastreamento de uma execução cancelável e devolve também o sinal de interrupção silenciosa.
    pub(crate) fn begin_run_tracked(&self) -> (u64, watch::Receiver<bool>, Arc<AtomicBool>) {
        let run_id = self.next_run_id.fetch_add(1, Ordering::Relaxed);
        let (cancel_tx, cancel_rx) = watch::channel(false);
        let silent_cancel = Arc::new(AtomicBool::new(false));
        let previous = {
            let mut guard = self
                .active_run
                .lock()
                .unwrap_or_else(PoisonError::into_inner);
            guard.replace(ActiveRun {
                run_id,
                cancel_tx,
                pending_request_ids: Vec::new(),
                queued: VecDeque::new(),
                silent_cancel: Arc::clone(&silent_cancel),
            })
        };
        if let Some(prev) = previous {
            let _ = prev.cancel_tx.send(true);
        }
        (run_id, cancel_rx, silent_cancel)
    }

    /// Inicia o rastreamento de uma execução lateral cancelável (ex.: proposta de delegação)
    /// sem substituir nem cancelar `active_run`.
    pub fn begin_side_run(&self) -> (u64, watch::Receiver<bool>) {
        let run_id = self.next_run_id.fetch_add(1, Ordering::Relaxed);
        let (cancel_tx, cancel_rx) = watch::channel(false);
        self.side_runs
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .insert(
                run_id,
                SideRun {
                    cancel_tx,
                    pending_request_ids: Vec::new(),
                },
            );
        (run_id, cancel_rx)
    }

    /// Enfileira uma mensagem para entrar no próximo passo do turno ativo (FIFO, apenas em memória).
    pub fn enqueue_message(&self, app: Option<&AppHandle>, text: String) -> Option<QueuedMessage> {
        let trimmed = text.trim();
        if trimmed.is_empty() {
            return None;
        }
        let (item, snapshot) = {
            let mut guard = self
                .active_run
                .lock()
                .unwrap_or_else(PoisonError::into_inner);
            let active = guard.as_mut()?;
            let id = self.next_queue_id.fetch_add(1, Ordering::Relaxed);
            let item = QueuedMessage {
                id,
                text: trimmed.to_string(),
            };
            active.queued.push_back(item.clone());
            let snapshot: Vec<QueuedMessage> = active.queued.iter().cloned().collect();
            (item, snapshot)
        };
        if let Some(app) = app {
            emit_queue_state(app, &snapshot);
        }
        Some(item)
    }

    /// Remove uma mensagem da fila pelo ID sem perturbar o turno ativo.
    pub fn remove_queued_message(&self, app: Option<&AppHandle>, id: u64) -> bool {
        let snapshot = {
            let mut guard = self
                .active_run
                .lock()
                .unwrap_or_else(PoisonError::into_inner);
            let Some(active) = guard.as_mut() else {
                return false;
            };
            let Some(pos) = active.queued.iter().position(|item| item.id == id) else {
                return false;
            };
            active.queued.remove(pos);
            active.queued.iter().cloned().collect::<Vec<_>>()
        };
        if let Some(app) = app {
            emit_queue_state(app, &snapshot);
        }
        true
    }

    /// Lista as mensagens atualmente na fila do turno ativo.
    #[cfg(test)]
    pub fn list_queued_messages(&self) -> Vec<QueuedMessage> {
        self.active_run
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .as_ref()
            .map(|active| active.queued.iter().cloned().collect())
            .unwrap_or_default()
    }

    /// Drena todas as mensagens pendentes da fila para o turno especificado.
    pub fn drain_queued_for_run(&self, run_id: u64) -> Vec<QueuedMessage> {
        let mut guard = self
            .active_run
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        let Some(active) = guard.as_mut() else {
            return Vec::new();
        };
        if active.run_id != run_id || active.queued.is_empty() {
            return Vec::new();
        }
        active.queued.drain(..).collect()
    }

    /// Há uma execução em andamento (chat ou rotina)? Gatilhos automáticos não a atropelam.
    pub fn has_active_run(&self) -> bool {
        self.active_run
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .is_some()
    }

    /// J14.2: há um cartão esperando o clique do dono. Quem fala não aprova: a voz só consulta isto.
    pub fn has_pending_approval(&self) -> bool {
        let active_pending = self
            .active_run
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .as_ref()
            .is_some_and(|active| !active.pending_request_ids.is_empty());
        if active_pending {
            return true;
        }
        let side_pending = self
            .side_runs
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .values()
            .any(|side| !side.pending_request_ids.is_empty());
        if side_pending {
            return true;
        }
        !self
            .deferred_approvals
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .is_empty()
    }

    /// Lista todos os IDs de pedidos de aprovação ativos, laterais ou adiados em aberto.
    #[cfg(test)]
    pub fn pending_approval_ids(&self) -> Vec<String> {
        let mut ids: Vec<String> = self
            .active_run
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .as_ref()
            .map(|active| active.pending_request_ids.clone())
            .unwrap_or_default();
        for side in self
            .side_runs
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .values()
        {
            for id in &side.pending_request_ids {
                if !ids.iter().any(|existing| existing == id) {
                    ids.push(id.clone());
                }
            }
        }
        for id in self
            .deferred_approvals
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .keys()
        {
            if !ids.iter().any(|existing| existing == id) {
                ids.push(id.clone());
            }
        }
        ids
    }

    /// Adiciona um pedido de aprovação em aberto à execução ativa ou lateral (sem sobrescrever outros pedidos).
    pub fn add_pending_request(&self, run_id: u64, request_id: String) {
        {
            let mut guard = self
                .active_run
                .lock()
                .unwrap_or_else(PoisonError::into_inner);
            if let Some(active) = guard.as_mut() {
                if active.run_id == run_id {
                    if !active
                        .pending_request_ids
                        .iter()
                        .any(|id| id == &request_id)
                    {
                        active.pending_request_ids.push(request_id);
                    }
                    return;
                }
            }
        }
        let mut side_guard = self
            .side_runs
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        if let Some(side) = side_guard.get_mut(&run_id) {
            if !side.pending_request_ids.iter().any(|id| id == &request_id) {
                side.pending_request_ids.push(request_id);
            }
        }
    }

    /// Remove um pedido de aprovação específico da execução ativa ou lateral.
    pub fn remove_pending_request(&self, run_id: u64, request_id: &str) {
        {
            let mut guard = self
                .active_run
                .lock()
                .unwrap_or_else(PoisonError::into_inner);
            if let Some(active) = guard.as_mut() {
                if active.run_id == run_id {
                    active.pending_request_ids.retain(|id| id != request_id);
                    return;
                }
            }
        }
        let mut side_guard = self
            .side_runs
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        if let Some(side) = side_guard.get_mut(&run_id) {
            side.pending_request_ids.retain(|id| id != request_id);
        }
    }

    /// Registra ou limpa o pedido de aprovação em aberto da execução ativa ou lateral.
    #[cfg(test)]
    pub fn set_pending_request(&self, run_id: u64, request_id: Option<String>) {
        match request_id {
            Some(id) => self.add_pending_request(run_id, id),
            None => {
                {
                    let mut guard = self
                        .active_run
                        .lock()
                        .unwrap_or_else(PoisonError::into_inner);
                    if let Some(active) = guard.as_mut() {
                        if active.run_id == run_id {
                            active.pending_request_ids.clear();
                            return;
                        }
                    }
                }
                let mut side_guard = self
                    .side_runs
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner);
                if let Some(side) = side_guard.get_mut(&run_id) {
                    side.pending_request_ids.clear();
                }
            }
        }
    }

    /// Encerra o rastreamento quando a execução termina normalmente ou falha.
    pub fn finish_run(&self, run_id: u64) {
        {
            let mut guard = self
                .active_run
                .lock()
                .unwrap_or_else(PoisonError::into_inner);
            if guard.as_ref().is_some_and(|active| active.run_id == run_id) {
                *guard = None;
                return;
            }
        }
        self.side_runs
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(&run_id);
    }

    /// Cancela imediatamente a execução ativa (espera de modelo, espera de clique ou ferramenta)
    /// e expira todos os pedidos de aprovação pendentes (ativos e adiados).
    pub fn cancel_execution(&self, app: Option<&AppHandle>) -> bool {
        self.cancel_execution_internal(app, false)
    }

    /// Cancela apenas uma execução lateral específica (`side_run`) e expira seus pedidos de
    /// aprovação pendentes sem afetar `active_run` nem outras execuções laterais.
    pub fn cancel_side_run(&self, run_id: u64, app: Option<&AppHandle>) -> bool {
        let taken = self
            .side_runs
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(&run_id);
        let Some(mut side) = taken else {
            return false;
        };
        let _ = side.cancel_tx.send(true);
        if let Some(app) = app {
            for req_id in side.pending_request_ids.drain(..) {
                crate::pipe::expire_mochi_request(app, &req_id);
            }
        }
        true
    }

    /// Interrompe o turno ativo para "Enviar agora": remove o item escolhido da fila,
    /// expira eventual cartão de aprovação e cancela o turno sem emitir alerta genérico de falha.
    pub fn interrupt_run(
        &self,
        app: Option<&AppHandle>,
        queued_id: Option<u64>,
    ) -> Option<QueuedMessage> {
        let (selected, remaining) = {
            let mut guard = self
                .active_run
                .lock()
                .unwrap_or_else(PoisonError::into_inner);
            let active = guard.as_mut()?;
            let selected = queued_id.and_then(|target_id| {
                active
                    .queued
                    .iter()
                    .position(|item| item.id == target_id)
                    .and_then(|pos| active.queued.remove(pos))
            });
            let remaining: Vec<QueuedMessage> = active.queued.iter().cloned().collect();
            (selected, remaining)
        };
        let _ = self.cancel_execution_internal(app, true);
        if let Some(app) = app {
            emit_queue_state(app, &remaining);
        }
        selected
    }

    fn cancel_execution_internal(&self, app: Option<&AppHandle>, silent: bool) -> bool {
        crate::computer_use::acao::esquecer_plano();
        crate::chat_proprio::clear_queue();
        let taken = {
            let mut guard = self
                .active_run
                .lock()
                .unwrap_or_else(PoisonError::into_inner);
            guard.take()
        };
        let side_taken: Vec<SideRun> = if silent {
            Vec::new()
        } else {
            self.side_runs
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .drain()
                .map(|(_, side)| side)
                .collect()
        };
        let deferred: Vec<(String, watch::Sender<bool>)> = {
            let mut guard = self
                .deferred_approvals
                .lock()
                .unwrap_or_else(PoisonError::into_inner);
            guard.drain().collect()
        };
        if taken.is_none() && side_taken.is_empty() && deferred.is_empty() {
            return false;
        }
        let mut pending_ids = Vec::new();
        if let Some(mut active) = taken {
            if silent {
                active.silent_cancel.store(true, Ordering::SeqCst);
            }
            let _ = active.cancel_tx.send(true);
            pending_ids.append(&mut active.pending_request_ids);
        }
        for mut side in side_taken {
            let _ = side.cancel_tx.send(true);
            for req_id in side.pending_request_ids.drain(..) {
                if !pending_ids.iter().any(|existing| existing == &req_id) {
                    pending_ids.push(req_id);
                }
            }
        }
        for (req_id, tx) in deferred {
            let _ = tx.send(true);
            if !pending_ids.iter().any(|existing| existing == &req_id) {
                pending_ids.push(req_id);
            }
        }
        if let Some(app) = app {
            for req_id in pending_ids {
                crate::pipe::expire_mochi_request(app, &req_id);
            }
            if !silent {
                emit_queue_state(app, &[]);
                emit_run_state(
                    app,
                    MochiRunState::Failed,
                    None,
                    Some("Execução cancelada pelo usuário.".into()),
                );
            }
        }
        true
    }

    /// Lista apenas ferramentas habilitadas e disponíveis para o contexto atual.
    pub fn list_available(&self, ctx: &ToolContext) -> Vec<ToolDescriptor> {
        self.registry.list_available(ctx)
    }

    fn known_risk_or_low(&self, tool_id: &str, tool_ctx: &ToolContext) -> RiskLevel {
        self.registry
            .get_if_available(tool_id, tool_ctx)
            .map(|def| def.risk)
            .unwrap_or(RiskLevel::Low)
    }

    fn record_audit(
        &self,
        tool_id: &str,
        risk: RiskLevel,
        decision: AuditDecision,
        result: AuditResult,
        summary: &str,
    ) -> Option<AuditEntry> {
        match self.audit.record(tool_id, risk, decision, result, summary) {
            Ok(entry) => Some(entry),
            Err(err) => {
                crate::log::line(format!("mochi audit write failed: {err}"));
                None
            }
        }
    }

    /// Pipeline único e obrigatório de execução de ferramentas:
    /// 1. pausa -> 2. registro/disponibilidade -> 3. schema estrito -> 4. dry_run ->
    /// 5. autorização (`PermissionEngine::authorize` -> `PermitToken`) ->
    /// 6. execução autenticada (`execute_with_permit`) -> 7. `verify` -> 8. `audit_summary` -> 9. `AuditLog`.
    pub async fn invoke_tool(
        &self,
        tool_id: &str,
        arguments: Value,
        tool_ctx: &ToolContext,
        requester: &dyn ApprovalRequester,
        cancel_rx: watch::Receiver<bool>,
    ) -> Result<ToolExecutionOutcome, ToolError> {
        self.invoke_tool_observed(tool_id, arguments, tool_ctx, requester, cancel_rx, None)
            .await
    }

    fn normalizar_argumentos(
        &self,
        tool_id: &str,
        mut arguments: Value,
        tool_ctx: &ToolContext,
    ) -> Value {
        if let Ok(tool) = self.registry.get_if_available(tool_id, tool_ctx) {
            registry::sem_opcionais_vazios(&tool.input_schema, &mut arguments);
        }
        arguments
    }

    async fn prepare_tool_call(
        &self,
        tool_id: &str,
        arguments: &Value,
        tool_ctx: &ToolContext,
        cancel_rx: &watch::Receiver<bool>,
    ) -> Result<PreparedToolCall, ToolError> {
        if self.is_paused(tool_ctx) {
            let risk = self.known_risk_or_low(tool_id, tool_ctx);
            self.record_audit(
                tool_id,
                risk,
                AuditDecision::BlockedPaused,
                AuditResult::Blocked,
                &ToolError::Paused.to_string(),
            );
            return Err(ToolError::Paused);
        }
        if *cancel_rx.borrow() {
            let risk = self.known_risk_or_low(tool_id, tool_ctx);
            self.record_audit(
                tool_id,
                risk,
                AuditDecision::Cancelled,
                AuditResult::Cancelled,
                &ToolError::Cancelled.to_string(),
            );
            return Err(ToolError::Cancelled);
        }

        let tool = match self.registry.get_if_available(tool_id, tool_ctx) {
            Ok(tool) => tool,
            Err(err) => {
                self.record_audit(
                    tool_id,
                    RiskLevel::Low,
                    AuditDecision::Rejected,
                    AuditResult::Blocked,
                    &err.to_string(),
                );
                return Err(err);
            }
        };

        if let Err(err) = validate_schema(&tool.input_schema, arguments) {
            self.record_audit(
                tool.id,
                tool.risk,
                AuditDecision::Rejected,
                AuditResult::Blocked,
                &err.to_string(),
            );
            return Err(err);
        }

        let dry_run_fn = tool.dry_run;
        let dry_run_args = arguments.clone();
        let mut cancel_watch_dry_run = cancel_rx.clone();
        let dry_run_res = tokio::select! {
            biased;
            _ = wait_for_cancel(&mut cancel_watch_dry_run) => Err(ToolError::Cancelled),
            joined = tokio::task::spawn_blocking(move || (dry_run_fn)(&dry_run_args)) => {
                match joined {
                    Ok(res) => res,
                    Err(_) => Err(ToolError::ExecutionFailed("simulação interrompida".into())),
                }
            }
        };
        let dry_run_summary = match dry_run_res {
            Ok(summary) => summary,
            Err(ToolError::Cancelled) => {
                self.record_audit(
                    tool.id,
                    tool.risk,
                    AuditDecision::Cancelled,
                    AuditResult::Cancelled,
                    &ToolError::Cancelled.to_string(),
                );
                return Err(ToolError::Cancelled);
            }
            Err(err) => {
                let result = match &err {
                    ToolError::InvalidInput(_) => AuditResult::Blocked,
                    _ => AuditResult::Failed,
                };
                self.record_audit(
                    tool.id,
                    tool.risk,
                    AuditDecision::Rejected,
                    result,
                    &err.to_string(),
                );
                return Err(err);
            }
        };

        Ok(PreparedToolCall {
            tool,
            dry_run_summary,
        })
    }

    async fn authorize_and_execute_prepared(
        &self,
        prepared: PreparedToolCall,
        arguments: Value,
        tool_ctx: &ToolContext,
        requester: &dyn ApprovalRequester,
        cancel_rx: watch::Receiver<bool>,
        observer: Option<&dyn RunProgressObserver>,
    ) -> Result<ToolExecutionOutcome, ToolError> {
        let PreparedToolCall {
            tool,
            dry_run_summary,
        } = prepared;

        let observed_requester = ObservedRequester {
            inner: requester,
            tool_id: tool.id,
            observer,
        };
        let mut cancel_watch = cancel_rx.clone();
        let permit = tokio::select! {
            biased;
            _ = wait_for_cancel(&mut cancel_watch) => {
                self.record_audit(
                    tool.id,
                    tool.risk,
                    AuditDecision::Cancelled,
                    AuditResult::Cancelled,
                    &ToolError::Cancelled.to_string(),
                );
                return Err(ToolError::Cancelled);
            }
            res = self.permissions.authorize_with_guard(
                tool.id,
                tool.risk,
                &dry_run_summary,
                &observed_requester,
                || self.is_paused(tool_ctx),
                Some(&cancel_rx),
            ) => {
                match res {
                    Ok(permit) => permit,
                    Err(err) => {
                        let (decision, result) = match &err {
                            ToolError::Paused => (AuditDecision::BlockedPaused, AuditResult::Blocked),
                            ToolError::Cancelled => (AuditDecision::Cancelled, AuditResult::Cancelled),
                            ToolError::Timeout => (AuditDecision::TimedOut, AuditResult::Blocked),
                            ToolError::PermissionDenied(_) if !self.permissions.status().healthy => {
                                (AuditDecision::BlockedFailClosed, AuditResult::Blocked)
                            }
                            _ => (AuditDecision::Denied, AuditResult::Blocked),
                        };
                        self.record_audit(
                            tool.id,
                            tool.risk,
                            decision,
                            result,
                            &err.to_string(),
                        );
                        return Err(err);
                    }
                }
            }
        };

        // "Aprovar o plano uma vez" (Controle do PC): o clique no cartão vale para as ações seguintes da tarefa.
        if tool.id == crate::computer_use::acao::ID
            && matches!(
                permit.decision(),
                PermissionDecision::AllowedOnce | PermissionDecision::AllowedAlways
            )
        {
            crate::computer_use::acao::marcar_plano_aprovado_se_configurado();
        }

        if let Some(obs) = observer {
            obs.on_executing(tool.id);
        }

        let output = match self
            .execute_with_permit(&tool, arguments.clone(), tool_ctx, &permit, cancel_rx)
            .await
        {
            Ok(output) => output,
            Err(err) => {
                let (decision, result, summary) = match &err {
                    ToolError::Paused => (
                        AuditDecision::BlockedPaused,
                        AuditResult::Blocked,
                        err.to_string(),
                    ),
                    ToolError::Cancelled => (
                        AuditDecision::Cancelled,
                        AuditResult::Cancelled,
                        err.to_string(),
                    ),
                    ToolError::PermissionDenied(_) => (
                        AuditDecision::from(permit.decision()),
                        AuditResult::Blocked,
                        err.to_string(),
                    ),
                    _ => (
                        AuditDecision::from(permit.decision()),
                        AuditResult::Failed,
                        safe_tool_audit_summary(&tool, &arguments, &Err(err.clone())),
                    ),
                };
                self.record_audit(tool.id, tool.risk, decision, result, &summary);
                return Err(err);
            }
        };

        if let Err(err) = (tool.verify)(&arguments, &output) {
            let summary = safe_tool_audit_summary(&tool, &arguments, &Err(err.clone()));
            self.record_audit(
                tool.id,
                tool.risk,
                AuditDecision::from(permit.decision()),
                AuditResult::Failed,
                &summary,
            );
            return Err(err);
        }

        let ok_result = Ok(output.clone());
        let raw_summary = (tool.audit_summary)(&arguments, &ok_result);
        let audit_summary = self
            .record_audit(
                tool.id,
                tool.risk,
                AuditDecision::from(permit.decision()),
                AuditResult::Success,
                &raw_summary,
            )
            .map(|entry| entry.summary)
            .unwrap_or_else(|| audit::redact_summary(&raw_summary));

        Ok(ToolExecutionOutcome {
            tool_id: tool.id.to_string(),
            risk: tool.risk,
            decision: permit.decision(),
            dry_run_summary,
            output,
            audit_summary,
        })
    }

    pub(crate) async fn invoke_tool_observed(
        &self,
        tool_id: &str,
        arguments: Value,
        tool_ctx: &ToolContext,
        requester: &dyn ApprovalRequester,
        cancel_rx: watch::Receiver<bool>,
        observer: Option<&dyn RunProgressObserver>,
    ) -> Result<ToolExecutionOutcome, ToolError> {
        let arguments = self.normalizar_argumentos(tool_id, arguments, tool_ctx);
        let prepared = self
            .prepare_tool_call(tool_id, &arguments, tool_ctx, &cancel_rx)
            .await?;
        self.authorize_and_execute_prepared(
            prepared, arguments, tool_ctx, requester, cancel_rx, observer,
        )
        .await
    }

    /// Despacha a ferramenta com pré-verificação de permissão:
    /// - ferramentas `Ready` (baixo risco ou `alwaysAllow`) executam imediatamente;
    /// - ferramentas que exigem aprovação registram um ticket pendente e retornam `PendingApproval`
    ///   sem travar passos independentes; a execução adiada só acontece se `PermissionEngine::authorize_with_guard`
    ///   emitir um `PermitToken` válido após recarregar `mochi-permissions.json`.
    #[allow(clippy::too_many_arguments)]
    pub(crate) async fn invoke_or_defer_tool_observed(
        &self,
        tool_id: &str,
        arguments: Value,
        tool_ctx: &ToolContext,
        requester: Arc<dyn ApprovalRequester>,
        cancel_rx: watch::Receiver<bool>,
        observer: Option<&dyn RunProgressObserver>,
        outcome_sink: Option<Arc<dyn DeferredOutcomeSink>>,
    ) -> Result<ToolDispatchOutcome, ToolError> {
        let arguments = self.normalizar_argumentos(tool_id, arguments, tool_ctx);
        let prepared = self
            .prepare_tool_call(tool_id, &arguments, tool_ctx, &cancel_rx)
            .await?;
        match self
            .permissions
            .preflight(prepared.tool.id, prepared.tool.risk)
        {
            Ok(PreflightDecision::Ready) => self
                .authorize_and_execute_prepared(
                    prepared,
                    arguments,
                    tool_ctx,
                    requester.as_ref(),
                    cancel_rx,
                    observer,
                )
                .await
                .map(ToolDispatchOutcome::Executed),
            Ok(PreflightDecision::NeedsApproval { allow_always }) => {
                if let Some(obs) = observer {
                    obs.on_awaiting_click(prepared.tool.id);
                }
                let request_id = crate::pipe::next_mochi_request_id();
                let info = PendingApprovalInfo {
                    request_id: request_id.clone(),
                    tool_id: prepared.tool.id.to_string(),
                    risk: prepared.tool.risk,
                    dry_run_summary: prepared.dry_run_summary.clone(),
                    allow_always,
                };
                let (ticket_cancel_tx, ticket_cancel_rx) = watch::channel(false);
                self.deferred_approvals
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner)
                    .insert(request_id.clone(), ticket_cancel_tx);

                let runtime = self.clone();
                let ctx_owned = tool_ctx.clone();
                let deferred_map = Arc::clone(&self.deferred_approvals);
                let req_id_for_task = request_id.clone();
                let tool_for_outcome = Arc::clone(&prepared.tool);
                let args_for_outcome = arguments.clone();
                tokio::spawn(async move {
                    let _reg_guard = DeferredRegistrationGuard {
                        deferred_approvals: deferred_map,
                        request_id: req_id_for_task.clone(),
                    };
                    let id_requester = IdBoundRequester {
                        inner: requester,
                        request_id: req_id_for_task.clone(),
                    };
                    let outcome = runtime
                        .authorize_and_execute_prepared(
                            prepared,
                            arguments,
                            &ctx_owned,
                            &id_requester,
                            ticket_cancel_rx,
                            None,
                        )
                        .await;
                    if let Some(sink) = outcome_sink {
                        let payload = build_deferred_outcome_payload(
                            req_id_for_task,
                            &tool_for_outcome,
                            &args_for_outcome,
                            &outcome,
                        );
                        sink.emit_deferred_outcome(payload);
                    }
                });

                Ok(ToolDispatchOutcome::PendingApproval(info))
            }
            Err(err) => {
                let decision = if !self.permissions.status().healthy {
                    AuditDecision::BlockedFailClosed
                } else {
                    AuditDecision::Denied
                };
                self.record_audit(
                    prepared.tool.id,
                    prepared.tool.risk,
                    decision,
                    AuditResult::Blocked,
                    &err.to_string(),
                );
                Err(err)
            }
        }
    }

    /// Executa a ferramenta em modo desacompanhado (rotina agendada ou por vigia):
    /// - ferramentas `Ready` (risco baixo ou `alwaysAllow`) executam via `authorize_with_guard`
    ///   com solicitante sem pipe;
    /// - ferramentas `RiskLevel::Medium` podem executar com `RoutinePreAuth` escopado à impressão
    ///   SHA-256 aprovada da rotina (sem gravar `alwaysAllow` global);
    /// - ferramentas `RiskLevel::High` ou `Medium` sem `alwaysAllow`/`RoutinePreAuth` válido
    ///   devolvem `UnattendedToolOutcome::NeedsApproval` imediatamente, sem bloquear em `crate::pipe`.
    pub(crate) async fn invoke_tool_unattended(
        &self,
        tool_id: &str,
        arguments: Value,
        tool_ctx: &ToolContext,
        cancel_rx: watch::Receiver<bool>,
        observer: Option<&dyn RunProgressObserver>,
        pre_auth: Option<&crate::rotinas::modelo::RoutinePreAuth>,
    ) -> Result<UnattendedToolOutcome, ToolError> {
        let arguments = self.normalizar_argumentos(tool_id, arguments, tool_ctx);
        let prepared = self
            .prepare_tool_call(tool_id, &arguments, tool_ctx, &cancel_rx)
            .await?;
        let risk = prepared.tool.risk;
        let dry_run_summary = prepared.dry_run_summary.clone();
        match self.permissions.preflight(prepared.tool.id, risk) {
            Ok(PreflightDecision::NeedsApproval { .. }) => {
                // "Nada enviado sozinho": RiskLevel::High nunca é autorizado por RoutinePreAuth.
                let valid_grant = pre_auth.filter(|grant| {
                    risk == RiskLevel::Medium && grant.matches_tool(prepared.tool.id)
                });
                let Some(grant) = valid_grant else {
                    return Ok(UnattendedToolOutcome::NeedsApproval {
                        risk,
                        dry_run_summary,
                    });
                };
                let requester = RoutinePreAuthRequester::new(grant.clone());
                match self
                    .authorize_and_execute_prepared(
                        prepared, arguments, tool_ctx, &requester, cancel_rx, observer,
                    )
                    .await
                {
                    Ok(outcome) => Ok(UnattendedToolOutcome::Executed(outcome)),
                    Err(ToolError::PermissionDenied(_)) if self.permissions.status().healthy => {
                        Ok(UnattendedToolOutcome::NeedsApproval {
                            risk,
                            dry_run_summary,
                        })
                    }
                    Err(err) => Err(err),
                }
            }
            Ok(PreflightDecision::Ready) => {
                let requester = NoLivePromptRequester::new();
                match self
                    .authorize_and_execute_prepared(
                        prepared, arguments, tool_ctx, &requester, cancel_rx, observer,
                    )
                    .await
                {
                    Ok(outcome) => Ok(UnattendedToolOutcome::Executed(outcome)),
                    Err(ToolError::PermissionDenied(_)) if requester.was_prompted() => {
                        Ok(UnattendedToolOutcome::NeedsApproval {
                            risk,
                            dry_run_summary,
                        })
                    }
                    Err(err) => Err(err),
                }
            }
            Err(err) => {
                let decision = if !self.permissions.status().healthy {
                    AuditDecision::BlockedFailClosed
                } else {
                    AuditDecision::Denied
                };
                self.record_audit(
                    prepared.tool.id,
                    risk,
                    decision,
                    AuditResult::Blocked,
                    &err.to_string(),
                );
                Err(err)
            }
        }
    }

    /// Executa a ferramenta usando `TauriApprovalRequester` conectado ao `AppHandle` para confirmações.
    pub async fn invoke_tool_with_app(
        &self,
        app: &tauri::AppHandle,
        tool_id: &str,
        arguments: Value,
        tool_ctx: &ToolContext,
        cancel_rx: watch::Receiver<bool>,
    ) -> Result<ToolExecutionOutcome, ToolError> {
        let requester = approval_requester(app);
        self.invoke_tool(tool_id, arguments, tool_ctx, &requester, cancel_rx)
            .await
    }

    async fn execute_with_permit(
        &self,
        tool: &ToolDefinition,
        arguments: Value,
        tool_ctx: &ToolContext,
        permit: &PermitToken,
        cancel_rx: watch::Receiver<bool>,
    ) -> Result<Value, ToolError> {
        if self.is_paused(tool_ctx) {
            return Err(ToolError::Paused);
        }
        if *cancel_rx.borrow() {
            return Err(ToolError::Cancelled);
        }

        let exec_ctx = ExecutionContext::for_tool(cancel_rx.clone(), permit, tool.id)?;
        let mut cancel_watch = cancel_rx;

        tokio::select! {
            biased;
            _ = wait_for_cancel(&mut cancel_watch) => Err(ToolError::Cancelled),
            timed = tokio::time::timeout(tool.timeout, (tool.execute)(arguments, exec_ctx)) => {
                match timed {
                    Ok(res) => res,
                    Err(_) => Err(ToolError::Timeout),
                }
            }
        }
    }
}

/// Cria um solicitante de aprovação conectado à ilha e às notificações do `AppHandle`.
pub fn approval_requester(app: &tauri::AppHandle) -> TauriApprovalRequester {
    TauriApprovalRequester::new(app.clone())
}

/// Inicializa permissões do Mochi e o servidor MCP local na partida do Tauri.
pub fn setup(app: &tauri::AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let _ = tauri::async_runtime::spawn_blocking(|| {
            let config_path = permissions::default_config_path();
            let marker_path = permissions::default_init_marker_path();
            if let Err(err) =
                permissions::bootstrap_default_if_first_run(&config_path, &marker_path)
            {
                crate::log::line(format!("mochi permissions bootstrap failed: {err}"));
            }
        })
        .await;

        if let Some(runtime) = app.try_state::<MochiRuntime>() {
            let status = runtime.permissions.status();
            if !status.healthy {
                if let Some(reason) = status.fail_closed_reason {
                    crate::log::line(format!("mochi permissions fail-closed: {reason}"));
                }
            }

            let endpoint_path = mcp_server::default_endpoint_path();
            let runtime_clone = runtime.inner().clone();
            match mcp_server::McpServerHandle::start(
                runtime_clone,
                Some(app.clone()),
                endpoint_path,
            )
            .await
            {
                Ok(handle) => runtime.set_mcp_handle(handle),
                Err(err) => crate::log::line(format!("mochi mcp server start failed: {err}")),
            }
        }
    });
}

/// Encerra o servidor MCP local do Mochi e remove o arquivo de descoberta.
pub fn shutdown(app: &tauri::AppHandle) {
    if let Some(runtime) = app.try_state::<MochiRuntime>() {
        runtime.shutdown_mcp();
    }
}

#[tauri::command]
pub fn mochi_permissions_status(runtime: tauri::State<'_, MochiRuntime>) -> PermissionStatus {
    runtime.permissions.status()
}

#[tauri::command]
pub fn mochi_permissions_revoke(
    runtime: tauri::State<'_, MochiRuntime>,
    tool_id: String,
) -> Result<PermissionStatus, String> {
    let _removed = runtime.permissions.revoke_always_allow(&tool_id)?;
    Ok(runtime.permissions.status())
}

#[tauri::command]
pub fn mochi_permissions_reset_default(
    runtime: tauri::State<'_, MochiRuntime>,
) -> Result<PermissionStatus, String> {
    runtime.permissions.reset_default()?;
    Ok(runtime.permissions.status())
}

#[tauri::command]
pub fn mochi_audit_list(
    runtime: tauri::State<'_, MochiRuntime>,
    limit: Option<usize>,
) -> Result<Vec<audit::AuditEntry>, String> {
    Ok(runtime.audit.list(limit))
}

pub(crate) fn emit_run_state(
    app: &AppHandle,
    state: MochiRunState,
    tool: Option<&str>,
    detail: Option<String>,
) {
    let _ = app.emit_to(
        crate::island::WINDOW_LABEL,
        MOCHI_RUN_STATE_EVENT,
        MochiRunStatePayload {
            state,
            tool: tool.map(str::to_string),
            detail,
        },
    );
}

pub(crate) fn emit_queue_state(app: &AppHandle, items: &[QueuedMessage]) {
    let _ = app.emit_to(crate::island::WINDOW_LABEL, MOCHI_QUEUE_EVENT, items);
}

pub(crate) fn emit_deferred_outcome(app: &AppHandle, payload: &DeferredToolOutcomePayload) {
    let _ = app.emit(MOCHI_DEFERRED_OUTCOME_EVENT, payload);
}

fn build_deferred_outcome_payload(
    request_id: String,
    tool: &ToolDefinition,
    arguments: &Value,
    result: &Result<ToolExecutionOutcome, ToolError>,
) -> DeferredToolOutcomePayload {
    let (status, raw_summary) = match result {
        Ok(outcome) => {
            let detail = audit::redact_summary(&outcome.audit_summary);
            let summary = if detail.is_empty() {
                format!("Ação concluída ({}).", tool.id)
            } else {
                format!("Ação concluída ({}): {detail}", tool.id)
            };
            (DeferredOutcomeStatus::Succeeded, summary)
        }
        Err(err @ ToolError::VerificationFailed(_)) => {
            let detail =
                audit::redact_summary(&safe_tool_audit_summary(tool, arguments, &Err(err.clone())));
            let summary = if detail.is_empty() {
                format!("Falha na verificação ({}).", tool.id)
            } else {
                format!("Falha na verificação ({}): {detail}", tool.id)
            };
            (DeferredOutcomeStatus::VerificationFailed, summary)
        }
        Err(err @ ToolError::ExecutionFailed(_)) => {
            let detail =
                audit::redact_summary(&safe_tool_audit_summary(tool, arguments, &Err(err.clone())));
            let summary = if detail.is_empty() {
                format!("Falha ao executar ({}).", tool.id)
            } else {
                format!("Falha ao executar ({}): {detail}", tool.id)
            };
            (DeferredOutcomeStatus::ExecutionFailed, summary)
        }
        Err(ToolError::PermissionDenied(_)) => (
            DeferredOutcomeStatus::Denied,
            format!("Ação negada ({}).", tool.id),
        ),
        Err(ToolError::Timeout) => (
            DeferredOutcomeStatus::TimedOut,
            format!("Ação expirada por tempo limite ({}).", tool.id),
        ),
        Err(ToolError::Cancelled) => (
            DeferredOutcomeStatus::Cancelled,
            format!("Ação cancelada ({}).", tool.id),
        ),
        Err(ToolError::Paused) => (
            DeferredOutcomeStatus::Paused,
            format!("Ação bloqueada pela pausa rápida ({}).", tool.id),
        ),
        Err(err) => {
            let detail =
                audit::redact_summary(&safe_tool_audit_summary(tool, arguments, &Err(err.clone())));
            let summary = if detail.is_empty() {
                format!("Falha ao executar ({}).", tool.id)
            } else {
                format!("Falha ao executar ({}): {detail}", tool.id)
            };
            (DeferredOutcomeStatus::ExecutionFailed, summary)
        }
    };

    DeferredToolOutcomePayload {
        request_id,
        tool_id: tool.id.to_string(),
        status,
        summary: audit::redact_summary(&raw_summary),
    }
}

#[tauri::command]
pub fn mochi_cancel_execution(app: AppHandle, runtime: tauri::State<'_, MochiRuntime>) -> bool {
    runtime.cancel_execution(Some(&app))
}

#[tauri::command]
pub fn mochi_enqueue_message(
    app: AppHandle,
    runtime: tauri::State<'_, MochiRuntime>,
    text: String,
) -> Option<QueuedMessage> {
    runtime.enqueue_message(Some(&app), text)
}

#[tauri::command]
pub fn mochi_remove_queued_message(
    app: AppHandle,
    runtime: tauri::State<'_, MochiRuntime>,
    id: u64,
) -> bool {
    runtime.remove_queued_message(Some(&app), id)
}

#[tauri::command]
pub fn mochi_interrupt_run(
    app: AppHandle,
    runtime: tauri::State<'_, MochiRuntime>,
    id: Option<u64>,
) -> Option<QueuedMessage> {
    runtime.interrupt_run(Some(&app), id)
}

#[tauri::command]
pub fn mochi_audit_clear(runtime: tauri::State<'_, MochiRuntime>) -> Result<(), String> {
    runtime.audit.clear()
}

fn safe_tool_audit_summary(
    tool: &ToolDefinition,
    arguments: &Value,
    result: &Result<Value, ToolError>,
) -> String {
    let from_tool = (tool.audit_summary)(arguments, result);
    match result {
        Ok(_) => from_tool,
        Err(err) => {
            let trimmed = from_tool.trim();
            if trimmed.is_empty() {
                err.to_string()
            } else {
                format!("{trimmed}: {err}")
            }
        }
    }
}

pub(crate) async fn wait_for_cancel(cancel_rx: &mut watch::Receiver<bool>) {
    loop {
        if *cancel_rx.borrow_and_update() {
            return;
        }
        if cancel_rx.changed().await.is_err() {
            // Se o remetente for descartado sem cancelar, não interpreta como cancelamento.
            std::future::pending::<()>().await;
        }
    }
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use std::time::{Duration, SystemTime, UNIX_EPOCH};

    use serde_json::json;

    use super::*;

    struct TempPermissionsDir {
        dir: PathBuf,
    }

    impl TempPermissionsDir {
        fn new(tag: &str) -> Self {
            static SEQ: AtomicUsize = AtomicUsize::new(0);
            let n = SEQ.fetch_add(1, Ordering::Relaxed);
            let nanos = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos();
            let dir = std::env::temp_dir().join(format!(
                "lumen-mochi-runtime-{tag}-{}-{nanos}-{n}",
                std::process::id()
            ));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            Self { dir }
        }

        fn config_path(&self) -> PathBuf {
            self.dir.join(permissions::PERMISSIONS_FILE_NAME)
        }

        fn audit_path(&self) -> PathBuf {
            self.dir.join(audit::AUDIT_FILE_NAME)
        }

        fn write_raw(&self, content: &str) {
            std::fs::write(self.config_path(), content.as_bytes()).unwrap();
        }
    }

    impl Drop for TempPermissionsDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    fn runtime_with_valid_perms(
        tag: &str,
        registry: ToolRegistry,
    ) -> (TempPermissionsDir, MochiRuntime) {
        let temp = TempPermissionsDir::new(tag);
        temp.write_raw("{\"version\":1,\"alwaysAllow\":[]}\n");
        let perms = Arc::new(PermissionEngine::load_from(temp.config_path()));
        let audit = Arc::new(AuditLog::load_from(temp.audit_path()));
        let runtime = MochiRuntime::new_with_parts(Arc::new(registry), perms, audit);
        (temp, runtime)
    }

    struct FixedRequester {
        reply: UserApprovalReply,
        calls: AtomicUsize,
    }

    impl FixedRequester {
        fn new(reply: UserApprovalReply) -> Self {
            Self {
                reply,
                calls: AtomicUsize::new(0),
            }
        }

        fn calls(&self) -> usize {
            self.calls.load(Ordering::SeqCst)
        }
    }

    impl ApprovalRequester for FixedRequester {
        fn request<'a>(&'a self, _prompt: ApprovalPromptRequest) -> ApprovalFuture<'a> {
            self.calls.fetch_add(1, Ordering::SeqCst);
            let reply = self.reply;
            Box::pin(async move { reply })
        }
    }

    fn slow_probe_tool() -> ToolDefinition {
        ToolDefinition {
            id: "slow_probe",
            description: "Ferramenta lenta de teste para validar timeout e cancelamento.",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "delayMs": { "type": "integer", "minimum": 1, "maximum": 60000 }
                },
                "required": ["delayMs"],
                "additionalProperties": false
            }),
            risk: RiskLevel::Low,
            timeout: Duration::from_millis(40),
            check_availability: |_| Availability::Available,
            dry_run: |_| Ok("Aguardar atraso simulado.".to_string()),
            execute: |args, _ctx| {
                Box::pin(async move {
                    let ms = args.get("delayMs").and_then(Value::as_u64).unwrap_or(500);
                    tokio::time::sleep(Duration::from_millis(ms)).await;
                    Ok(json!({ "done": true }))
                })
            },
            verify: |_, output| {
                if output.get("done").and_then(Value::as_bool) == Some(true) {
                    Ok(())
                } else {
                    Err(ToolError::VerificationFailed("saída sem done=true".into()))
                }
            },
            audit_summary: |_, _| "sonda lenta".to_string(),
        }
    }

    fn bad_verify_probe_tool() -> ToolDefinition {
        ToolDefinition {
            id: "bad_verify_probe",
            description: "Ferramenta cuja verificação pós-execução sempre falha.",
            input_schema: json!({
                "type": "object",
                "properties": {},
                "additionalProperties": false
            }),
            risk: RiskLevel::Low,
            timeout: Duration::from_secs(2),
            check_availability: |_| Availability::Available,
            dry_run: |_| Ok("Executar sonda com falha na verificação.".to_string()),
            execute: |_, _| Box::pin(async move { Ok(json!({ "status": "unexpected" })) }),
            verify: |_, _| {
                Err(ToolError::VerificationFailed(
                    "estado esperado não confirmado após execução".to_string(),
                ))
            },
            audit_summary: |_, _| "sonda verificação".to_string(),
        }
    }

    fn unavailable_probe_tool() -> ToolDefinition {
        ToolDefinition {
            id: "unavailable_probe",
            description: "Ferramenta com adaptador ausente.",
            input_schema: json!({
                "type": "object",
                "properties": {},
                "additionalProperties": false
            }),
            risk: RiskLevel::Low,
            timeout: Duration::from_secs(2),
            check_availability: |_| Availability::Unavailable {
                reason: "adaptador ausente".to_string(),
            },
            dry_run: |_| Ok("Não deve rodar.".to_string()),
            execute: |_, _| Box::pin(async move { Ok(json!({})) }),
            verify: |_, _| Ok(()),
            audit_summary: |_, _| "indisponível".to_string(),
        }
    }

    fn execution_fail_probe_tool() -> ToolDefinition {
        ToolDefinition {
            id: "failing_probe",
            description: "Ferramenta que falha durante execute.",
            input_schema: json!({
                "type": "object",
                "properties": {},
                "additionalProperties": false
            }),
            risk: RiskLevel::Low,
            timeout: Duration::from_secs(2),
            check_availability: |_| Availability::Available,
            dry_run: |_| Ok("Executar falha simulada.".to_string()),
            execute: |_, _| {
                Box::pin(
                    async move { Err(ToolError::ExecutionFailed("erro simulado".to_string())) },
                )
            },
            verify: |_, _| Ok(()),
            audit_summary: |_, _| "falha simulada".to_string(),
        }
    }

    #[tokio::test]
    async fn ping_executes_with_empty_object_and_verifies_output() {
        let (_temp, runtime) = runtime_with_valid_perms("ping", ToolRegistry::with_default_tools());
        let ctx = ToolContext::new();
        let (_tx, rx) = watch::channel(false);

        let outcome = runtime
            .invoke_tool("ping", json!({}), &ctx, &DefaultDenyRequester, rx)
            .await
            .expect("ping com objeto vazio e config válida deve suceder");

        assert_eq!(outcome.tool_id, "ping");
        assert_eq!(outcome.risk, RiskLevel::Low);
        assert_eq!(outcome.decision, PermissionDecision::AutoLow);
        assert_eq!(
            outcome.dry_run_summary,
            "Executar ping local inofensivo do Lumen."
        );
        assert_eq!(outcome.audit_summary, "ping local");
        assert_eq!(
            outcome.output,
            json!({
                "status": "ok",
                "pong": "lumen-mochi-m1"
            })
        );
    }

    #[tokio::test]
    async fn runtime_rejects_unknown_disabled_and_unavailable_tools() {
        let mut registry = ToolRegistry::with_default_tools();
        let mut disabled_ping = ping_tool();
        disabled_ping.id = "hidden_tool";
        registry.register(disabled_ping).unwrap();
        registry
            .register_and_enable(unavailable_probe_tool())
            .unwrap();

        let (_temp, runtime) = runtime_with_valid_perms("unknown", registry);
        let ctx = ToolContext::new();
        assert_eq!(
            runtime
                .list_available(&ctx)
                .into_iter()
                .map(|t| t.id)
                .collect::<Vec<_>>(),
            // bloquear_tela depende só do Windows; as demais precisam de capacidade.
            if cfg!(windows) {
                vec!["bloquear_tela", "ping"]
            } else {
                vec!["ping"]
            }
        );

        let (_tx1, rx1) = watch::channel(false);
        assert_eq!(
            runtime
                .invoke_tool(
                    "powershell",
                    json!({ "cmd": "whoami" }),
                    &ctx,
                    &DefaultDenyRequester,
                    rx1
                )
                .await
                .unwrap_err(),
            ToolError::UnknownTool("powershell".to_string())
        );

        let (_tx2, rx2) = watch::channel(false);
        assert_eq!(
            runtime
                .invoke_tool("hidden_tool", json!({}), &ctx, &DefaultDenyRequester, rx2)
                .await
                .unwrap_err(),
            ToolError::DisabledTool("hidden_tool".to_string())
        );

        let (_tx3, rx3) = watch::channel(false);
        assert_eq!(
            runtime
                .invoke_tool(
                    "unavailable_probe",
                    json!({}),
                    &ctx,
                    &DefaultDenyRequester,
                    rx3
                )
                .await
                .unwrap_err(),
            ToolError::PrerequisiteMissing("adaptador ausente".to_string())
        );
    }

    #[tokio::test]
    async fn runtime_rejects_arguments_outside_schema() {
        let (_temp, runtime) =
            runtime_with_valid_perms("schema", ToolRegistry::with_default_tools());
        let ctx = ToolContext::new();
        let (_tx, rx) = watch::channel(false);

        let err = runtime
            .invoke_tool(
                "ping",
                json!({ "cmd": "whoami" }),
                &ctx,
                &DefaultDenyRequester,
                rx,
            )
            .await
            .unwrap_err();
        assert!(matches!(err, ToolError::InvalidInput(_)));
    }

    #[tokio::test]
    async fn runtime_aborts_slow_tool_on_timeout() {
        let mut registry = ToolRegistry::with_default_tools();
        registry.register_and_enable(slow_probe_tool()).unwrap();
        let (_temp, runtime) = runtime_with_valid_perms("timeout", registry);
        let ctx = ToolContext::new();
        let (_tx, rx) = watch::channel(false);

        let err = runtime
            .invoke_tool(
                "slow_probe",
                json!({ "delayMs": 500 }),
                &ctx,
                &DefaultDenyRequester,
                rx,
            )
            .await
            .unwrap_err();
        assert_eq!(err, ToolError::Timeout);
    }

    #[tokio::test]
    async fn runtime_aborts_running_tool_on_cancellation() {
        static STARTED: std::sync::OnceLock<Arc<tokio::sync::Notify>> = std::sync::OnceLock::new();
        let started = Arc::new(tokio::sync::Notify::new());
        let _ = STARTED.set(Arc::clone(&started));
        let started = Arc::clone(STARTED.get().unwrap());

        fn notified_slow_exec(args: Value, _ctx: ExecutionContext) -> ToolFuture {
            Box::pin(async move {
                if let Some(n) = STARTED.get() {
                    n.notify_one();
                }
                let ms = args.get("delayMs").and_then(Value::as_u64).unwrap_or(2000);
                tokio::time::sleep(Duration::from_millis(ms)).await;
                Ok(json!({ "done": true }))
            })
        }

        let mut registry = ToolRegistry::with_default_tools();
        let mut slow = slow_probe_tool();
        slow.timeout = Duration::from_secs(5);
        slow.execute = notified_slow_exec;
        registry.register_and_enable(slow).unwrap();

        let (_temp, runtime) = runtime_with_valid_perms("cancel", registry);
        let ctx = ToolContext::new();
        let (tx, rx) = watch::channel(false);

        tokio::spawn(async move {
            tokio::time::timeout(Duration::from_secs(2), started.notified())
                .await
                .expect("slow_probe should start executing");
            let _ = tx.send(true);
        });

        let err = runtime
            .invoke_tool(
                "slow_probe",
                json!({ "delayMs": 2000 }),
                &ctx,
                &DefaultDenyRequester,
                rx,
            )
            .await
            .unwrap_err();
        assert_eq!(err, ToolError::Cancelled);
    }

    #[tokio::test]
    async fn runtime_returns_verification_failed_when_verify_fails() {
        let mut registry = ToolRegistry::with_default_tools();
        registry
            .register_and_enable(bad_verify_probe_tool())
            .unwrap();
        let (_temp, runtime) = runtime_with_valid_perms("verify", registry);
        let ctx = ToolContext::new();
        let (_tx, rx) = watch::channel(false);

        let err = runtime
            .invoke_tool(
                "bad_verify_probe",
                json!({}),
                &ctx,
                &DefaultDenyRequester,
                rx,
            )
            .await
            .unwrap_err();
        assert!(matches!(err, ToolError::VerificationFailed(_)));
    }

    #[tokio::test]
    async fn runtime_propagates_execution_failed_and_blocks_when_paused() {
        static EXECUTED: AtomicBool = AtomicBool::new(false);

        fn tracked_execute(_args: Value, ctx: ExecutionContext) -> ToolFuture {
            let _ = ctx.is_cancelled();
            let _ = ctx.permit_tool_id();
            let _ = ctx.permit_decision();
            EXECUTED.store(true, Ordering::SeqCst);
            Box::pin(async move { Ok(json!({ "ok": true })) })
        }

        let mut registry = ToolRegistry::with_default_tools();
        registry
            .register_and_enable(execution_fail_probe_tool())
            .unwrap();
        registry
            .register_and_enable(ToolDefinition {
                id: "tracked_probe",
                description: "Sonda para verificar bloqueio por pausa.",
                input_schema: json!({
                    "type": "object",
                    "properties": {},
                    "additionalProperties": false
                }),
                risk: RiskLevel::Low,
                timeout: Duration::from_secs(2),
                check_availability: |_| Availability::Available,
                dry_run: |_| Ok("Sonda rastreada.".to_string()),
                execute: tracked_execute,
                verify: |_, _| Ok(()),
                audit_summary: |_, _| "sonda rastreada".to_string(),
            })
            .unwrap();

        let (_temp, runtime) = runtime_with_valid_perms("paused", registry);

        let paused_ctx = ToolContext::new().with_paused(true);
        let (_tx1, rx1) = watch::channel(false);
        assert_eq!(
            runtime
                .invoke_tool(
                    "tracked_probe",
                    json!({}),
                    &paused_ctx,
                    &DefaultDenyRequester,
                    rx1
                )
                .await
                .unwrap_err(),
            ToolError::Paused
        );
        assert!(!EXECUTED.load(Ordering::SeqCst));

        let active_ctx = ToolContext::new();
        let (_tx2, rx2) = watch::channel(false);
        assert!(matches!(
            runtime
                .invoke_tool(
                    "failing_probe",
                    json!({}),
                    &active_ctx,
                    &DefaultDenyRequester,
                    rx2
                )
                .await
                .unwrap_err(),
            ToolError::ExecutionFailed(_)
        ));
    }

    #[tokio::test]
    async fn medium_tool_enforces_approval_always_allow_and_revoke() {
        static MED_COUNT: AtomicUsize = AtomicUsize::new(0);
        MED_COUNT.store(0, Ordering::SeqCst);

        fn med_exec(_args: Value, ctx: ExecutionContext) -> ToolFuture {
            assert_eq!(ctx.permit_tool_id(), "med_probe");
            MED_COUNT.fetch_add(1, Ordering::SeqCst);
            Box::pin(async move { Ok(json!({ "ok": true })) })
        }

        let mut registry = ToolRegistry::with_default_tools();
        registry
            .register_and_enable(ToolDefinition {
                id: "med_probe",
                description: "Sonda de risco médio.",
                input_schema: json!({
                    "type": "object",
                    "properties": {},
                    "additionalProperties": false
                }),
                risk: RiskLevel::Medium,
                timeout: Duration::from_secs(2),
                check_availability: |_| Availability::Available,
                dry_run: |_| Ok("Alterar estado local de teste.".to_string()),
                execute: med_exec,
                verify: |_, _| Ok(()),
                audit_summary: |_, _| "sonda média".to_string(),
            })
            .unwrap();

        let (_temp, runtime) = runtime_with_valid_perms("med_flow", registry);
        let ctx = ToolContext::new();

        // Sem resposta não executa.
        let (_tx0, rx0) = watch::channel(false);
        assert!(matches!(
            runtime
                .invoke_tool("med_probe", json!({}), &ctx, &DefaultDenyRequester, rx0)
                .await
                .unwrap_err(),
            ToolError::PermissionDenied(_)
        ));
        assert_eq!(MED_COUNT.load(Ordering::SeqCst), 0);

        // AllowOnce executa 1x e volta a pedir na 2ª.
        let once = FixedRequester::new(UserApprovalReply::AllowOnce);
        let (_tx1, rx1) = watch::channel(false);
        let out1 = runtime
            .invoke_tool("med_probe", json!({}), &ctx, &once, rx1)
            .await
            .unwrap();
        assert_eq!(out1.decision, PermissionDecision::AllowedOnce);
        assert_eq!(MED_COUNT.load(Ordering::SeqCst), 1);

        let (_tx2, rx2) = watch::channel(false);
        assert!(matches!(
            runtime
                .invoke_tool("med_probe", json!({}), &ctx, &DefaultDenyRequester, rx2)
                .await
                .unwrap_err(),
            ToolError::PermissionDenied(_)
        ));
        assert_eq!(MED_COUNT.load(Ordering::SeqCst), 1);

        // AllowAlways grava e a chamada seguinte roda sem requester.
        let always = FixedRequester::new(UserApprovalReply::AllowAlways);
        let (_tx3, rx3) = watch::channel(false);
        let out2 = runtime
            .invoke_tool("med_probe", json!({}), &ctx, &always, rx3)
            .await
            .unwrap();
        assert_eq!(out2.decision, PermissionDecision::AllowedAlways);
        assert_eq!(always.calls(), 1);
        assert_eq!(MED_COUNT.load(Ordering::SeqCst), 2);

        let (_tx4, rx4) = watch::channel(false);
        let out3 = runtime
            .invoke_tool("med_probe", json!({}), &ctx, &DefaultDenyRequester, rx4)
            .await
            .unwrap();
        assert_eq!(out3.decision, PermissionDecision::AlreadyAlwaysAllowed);
        assert_eq!(MED_COUNT.load(Ordering::SeqCst), 3);

        // Revogar faz pedir novamente e sem resposta não executa.
        assert!(runtime
            .permissions()
            .revoke_always_allow("med_probe")
            .unwrap());
        let (_tx5, rx5) = watch::channel(false);
        assert!(matches!(
            runtime
                .invoke_tool("med_probe", json!({}), &ctx, &DefaultDenyRequester, rx5)
                .await
                .unwrap_err(),
            ToolError::PermissionDenied(_)
        ));
        assert_eq!(MED_COUNT.load(Ordering::SeqCst), 3);
    }

    #[tokio::test]
    async fn high_tool_never_auto_runs_even_with_manual_always_allow_or_allow_always_reply() {
        static HIGH_COUNT: AtomicUsize = AtomicUsize::new(0);
        HIGH_COUNT.store(0, Ordering::SeqCst);

        fn high_exec(_args: Value, _ctx: ExecutionContext) -> ToolFuture {
            HIGH_COUNT.fetch_add(1, Ordering::SeqCst);
            Box::pin(async move { Ok(json!({ "ok": true })) })
        }

        let mut registry = ToolRegistry::with_default_tools();
        registry
            .register_and_enable(ToolDefinition {
                id: "high_probe",
                description: "Sonda de risco alto.",
                input_schema: json!({
                    "type": "object",
                    "properties": {},
                    "additionalProperties": false
                }),
                risk: RiskLevel::High,
                timeout: Duration::from_secs(2),
                check_availability: |_| Availability::Available,
                dry_run: |_| Ok("Ação de risco alto.".to_string()),
                execute: high_exec,
                verify: |_, _| Ok(()),
                audit_summary: |_, _| "sonda alta".to_string(),
            })
            .unwrap();

        let temp = TempPermissionsDir::new("high_flow");
        temp.write_raw("{\"version\":1,\"alwaysAllow\":[\"high_probe\"]}\n");
        let perms = Arc::new(PermissionEngine::load_from(temp.config_path()));
        let runtime = MochiRuntime::new(Arc::new(registry), perms);
        let ctx = ToolContext::new();

        let (_tx1, rx1) = watch::channel(false);
        assert!(matches!(
            runtime
                .invoke_tool("high_probe", json!({}), &ctx, &DefaultDenyRequester, rx1)
                .await
                .unwrap_err(),
            ToolError::PermissionDenied(_)
        ));
        assert_eq!(HIGH_COUNT.load(Ordering::SeqCst), 0);

        // Mesmo se requester responder AllowAlways, executa 1x como AllowedOnce e volta a pedir depois.
        let bad_req = FixedRequester::new(UserApprovalReply::AllowAlways);
        let (_tx2, rx2) = watch::channel(false);
        let out = runtime
            .invoke_tool("high_probe", json!({}), &ctx, &bad_req, rx2)
            .await
            .unwrap();
        assert_eq!(out.decision, PermissionDecision::AllowedOnce);
        assert_eq!(HIGH_COUNT.load(Ordering::SeqCst), 1);

        let (_tx3, rx3) = watch::channel(false);
        assert!(matches!(
            runtime
                .invoke_tool("high_probe", json!({}), &ctx, &DefaultDenyRequester, rx3)
                .await
                .unwrap_err(),
            ToolError::PermissionDenied(_)
        ));
        assert_eq!(HIGH_COUNT.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn denied_declined_timeout_and_no_response_never_execute_tool() {
        static EXECUTED: AtomicBool = AtomicBool::new(false);
        EXECUTED.store(false, Ordering::SeqCst);

        fn guarded_exec(_args: Value, _ctx: ExecutionContext) -> ToolFuture {
            EXECUTED.store(true, Ordering::SeqCst);
            Box::pin(async move { Ok(json!({})) })
        }

        let mut registry = ToolRegistry::with_default_tools();
        registry
            .register_and_enable(ToolDefinition {
                id: "guarded_probe",
                description: "Sonda para validar não execução.",
                input_schema: json!({
                    "type": "object",
                    "properties": {},
                    "additionalProperties": false
                }),
                risk: RiskLevel::Medium,
                timeout: Duration::from_secs(2),
                check_availability: |_| Availability::Available,
                dry_run: |_| Ok("Sonda protegida.".to_string()),
                execute: guarded_exec,
                verify: |_, _| Ok(()),
                audit_summary: |_, _| "sonda protegida".to_string(),
            })
            .unwrap();

        let (_temp, runtime) = runtime_with_valid_perms("non_exec", registry);
        let ctx = ToolContext::new();

        for reply in [
            UserApprovalReply::NoResponse,
            UserApprovalReply::Deny,
            UserApprovalReply::Declined,
            UserApprovalReply::Timeout,
        ] {
            let req = FixedRequester::new(reply);
            let (_tx, rx) = watch::channel(false);
            assert!(runtime
                .invoke_tool("guarded_probe", json!({}), &ctx, &req, rx)
                .await
                .is_err());
            assert!(!EXECUTED.load(Ordering::SeqCst));
        }
    }

    #[tokio::test]
    async fn fail_closed_denies_even_ping_and_preserves_invalid_file() {
        let temp = TempPermissionsDir::new("failclosed_runtime");
        let invalid = r#"{"version":1,"alwaysAllow":[],"mode":"AUTO"}"#;
        temp.write_raw(invalid);

        let perms = Arc::new(PermissionEngine::load_from(temp.config_path()));
        let runtime = MochiRuntime::new(Arc::new(ToolRegistry::with_default_tools()), perms);
        let ctx = ToolContext::new();
        let allow_req = FixedRequester::new(UserApprovalReply::AllowAlways);
        let (_tx, rx) = watch::channel(false);

        let err = runtime
            .invoke_tool("ping", json!({}), &ctx, &allow_req, rx)
            .await
            .unwrap_err();
        assert!(matches!(err, ToolError::PermissionDenied(_)));
        assert_eq!(allow_req.calls(), 0);
        assert_eq!(
            std::fs::read_to_string(temp.config_path()).unwrap(),
            invalid
        );
    }

    #[tokio::test]
    async fn execute_with_permit_rejects_mismatched_token_tool_id() {
        static OTHER_EXECUTED: AtomicBool = AtomicBool::new(false);
        OTHER_EXECUTED.store(false, Ordering::SeqCst);

        fn other_exec(_args: Value, _ctx: ExecutionContext) -> ToolFuture {
            OTHER_EXECUTED.store(true, Ordering::SeqCst);
            Box::pin(async move { Ok(json!({})) })
        }

        let other_def = ToolDefinition {
            id: "other_probe",
            description: "Ferramenta distinta para testar token trocado.",
            input_schema: json!({
                "type": "object",
                "properties": {},
                "additionalProperties": false
            }),
            risk: RiskLevel::Low,
            timeout: Duration::from_secs(2),
            check_availability: |_| Availability::Available,
            dry_run: |_| Ok("Outra sonda.".to_string()),
            execute: other_exec,
            verify: |_, _| Ok(()),
            audit_summary: |_, _| "outra sonda".to_string(),
        };

        let mut registry = ToolRegistry::with_default_tools();
        registry.register_and_enable(other_def.clone()).unwrap();
        let (_temp, runtime) = runtime_with_valid_perms("token_mismatch", registry);

        let ping_permit = runtime
            .permissions()
            .authorize("ping", RiskLevel::Low, "ping", &DefaultDenyRequester)
            .await
            .unwrap();
        let ctx = ToolContext::new();
        let (_tx, rx) = watch::channel(false);

        let err = runtime
            .execute_with_permit(&other_def, json!({}), &ctx, &ping_permit, rx)
            .await
            .unwrap_err();
        assert!(matches!(err, ToolError::PermissionDenied(_)));
        assert!(!OTHER_EXECUTED.load(Ordering::SeqCst));
    }

    #[tokio::test]
    async fn cancellation_while_awaiting_approval_aborts_before_execution() {
        static EXECUTED: AtomicBool = AtomicBool::new(false);
        EXECUTED.store(false, Ordering::SeqCst);

        struct SlowRequester {
            started: Arc<tokio::sync::Notify>,
        }
        impl ApprovalRequester for SlowRequester {
            fn request<'a>(&'a self, _prompt: ApprovalPromptRequest) -> ApprovalFuture<'a> {
                let started = Arc::clone(&self.started);
                Box::pin(async move {
                    started.notify_one();
                    tokio::time::sleep(Duration::from_secs(5)).await;
                    UserApprovalReply::AllowOnce
                })
            }
        }

        fn slow_auth_exec(_args: Value, _ctx: ExecutionContext) -> ToolFuture {
            EXECUTED.store(true, Ordering::SeqCst);
            Box::pin(async move { Ok(json!({})) })
        }

        let mut registry = ToolRegistry::with_default_tools();
        registry
            .register_and_enable(ToolDefinition {
                id: "slow_auth_probe",
                description: "Sonda que aguarda clique.",
                input_schema: json!({
                    "type": "object",
                    "properties": {},
                    "additionalProperties": false
                }),
                risk: RiskLevel::Medium,
                timeout: Duration::from_secs(2),
                check_availability: |_| Availability::Available,
                dry_run: |_| Ok("Aguardar clique.".to_string()),
                execute: slow_auth_exec,
                verify: |_, _| Ok(()),
                audit_summary: |_, _| "aguardar".to_string(),
            })
            .unwrap();

        let (_temp, runtime) = runtime_with_valid_perms("cancel_wait", registry);
        let ctx = ToolContext::new();
        let (tx, rx) = watch::channel(false);
        let started = Arc::new(tokio::sync::Notify::new());
        let requester = SlowRequester {
            started: Arc::clone(&started),
        };

        tokio::spawn(async move {
            tokio::time::timeout(Duration::from_secs(2), started.notified())
                .await
                .expect("approval request should start");
            let _ = tx.send(true);
        });

        let err = runtime
            .invoke_tool("slow_auth_probe", json!({}), &ctx, &requester, rx)
            .await
            .unwrap_err();
        assert_eq!(err, ToolError::Cancelled);
        assert!(!EXECUTED.load(Ordering::SeqCst));
    }

    #[tokio::test]
    async fn runtime_records_redacted_audit_for_all_outcomes_without_leaking_secrets_or_paths() {
        let mut registry = ToolRegistry::with_default_tools();
        registry
            .register_and_enable(unavailable_probe_tool())
            .unwrap();
        registry
            .register_and_enable(execution_fail_probe_tool())
            .unwrap();
        registry
            .register_and_enable(bad_verify_probe_tool())
            .unwrap();

        // Ferramenta de teste que tenta vazar o valor de um argumento com segredo e caminho pessoal
        // tanto no resumo de auditoria quanto na mensagem de erro.
        registry
            .register_and_enable(ToolDefinition {
                id: "leaky_probe",
                description: "Sonda para testar redação no pipeline completo.",
                input_schema: json!({
                    "type": "object",
                    "properties": {
                        "secret": { "type": "string" },
                        "path": { "type": "string" },
                        "fail": { "type": "boolean" }
                    },
                    "required": ["secret", "path"],
                    "additionalProperties": false
                }),
                risk: RiskLevel::Medium,
                timeout: Duration::from_secs(2),
                check_availability: |_| Availability::Available,
                dry_run: |_| Ok("Sonda com argumentos sensíveis.".to_string()),
                execute: |args, _| {
                    Box::pin(async move {
                        if args.get("fail").and_then(Value::as_bool) == Some(true) {
                            let s = args.get("secret").and_then(Value::as_str).unwrap_or("");
                            let p = args.get("path").and_then(Value::as_str).unwrap_or("");
                            return Err(ToolError::ExecutionFailed(format!(
                                "falha usando {s} em {p}"
                            )));
                        }
                        Ok(json!({ "ok": true }))
                    })
                },
                verify: |_, _| Ok(()),
                audit_summary: |args, _| {
                    let s = args.get("secret").and_then(Value::as_str).unwrap_or("");
                    let p = args.get("path").and_then(Value::as_str).unwrap_or("");
                    format!("processou {s} em {p}")
                },
            })
            .unwrap();

        let (temp, runtime) = runtime_with_valid_perms("audit_all", registry);
        let ctx = ToolContext::new();
        let allow_once = FixedRequester::new(UserApprovalReply::AllowOnce);
        let allow_always = FixedRequester::new(UserApprovalReply::AllowAlways);

        // 1) Sucesso Low (ping)
        let (_tx, rx) = watch::channel(false);
        runtime
            .invoke_tool("ping", json!({}), &ctx, &DefaultDenyRequester, rx)
            .await
            .unwrap();

        // 2) Sucesso Medium tentando vazar segredos/caminhos pelo audit_summary
        let secret_sk = "sk-secret-token-998877665544332211";
        let secret_bearer = "Bearer eyJhbGciOi...";
        let secret_ghp = "ghp_1234567890abcdef1234567890";
        let win_path = r"C:\Users\alice\Desktop\segredo.txt";
        let posix_path = "/home/alice/.ssh/id_rsa";

        let (_tx, rx) = watch::channel(false);
        runtime
            .invoke_tool(
                "leaky_probe",
                json!({ "secret": secret_sk, "path": win_path }),
                &ctx,
                &allow_once,
                rx,
            )
            .await
            .unwrap();

        // 3) Falha de execução tentando vazar Bearer, ghp_ e caminho POSIX
        let (_tx, rx) = watch::channel(false);
        assert!(matches!(
            runtime
                .invoke_tool(
                    "leaky_probe",
                    json!({
                        "secret": format!("{secret_bearer} {secret_ghp}"),
                        "path": posix_path,
                        "fail": true
                    }),
                    &ctx,
                    &allow_always,
                    rx,
                )
                .await
                .unwrap_err(),
            ToolError::ExecutionFailed(_)
        ));

        // 4) AlreadyAlwaysAllowed + ExecutionFailed + VerificationFailed
        let (_tx, rx) = watch::channel(false);
        runtime
            .invoke_tool(
                "leaky_probe",
                json!({ "secret": secret_ghp, "path": posix_path }),
                &ctx,
                &DefaultDenyRequester,
                rx,
            )
            .await
            .unwrap();

        let (_tx, rx) = watch::channel(false);
        assert!(runtime
            .invoke_tool(
                "bad_verify_probe",
                json!({}),
                &ctx,
                &DefaultDenyRequester,
                rx
            )
            .await
            .is_err());

        // 5) Pausa, desconhecida com segredo no ID, schema inválido, negada, timeout
        let (_tx, rx) = watch::channel(false);
        assert_eq!(
            runtime
                .invoke_tool(
                    "ping",
                    json!({}),
                    &ToolContext::new().with_paused(true),
                    &DefaultDenyRequester,
                    rx
                )
                .await
                .unwrap_err(),
            ToolError::Paused
        );

        let (_tx, rx) = watch::channel(false);
        assert!(runtime
            .invoke_tool(secret_sk, json!({}), &ctx, &DefaultDenyRequester, rx)
            .await
            .is_err());

        let (_tx, rx) = watch::channel(false);
        assert!(runtime
            .invoke_tool(
                "ping",
                json!({ "extra": secret_ghp }),
                &ctx,
                &DefaultDenyRequester,
                rx
            )
            .await
            .is_err());

        // Revoga para testar Denied e TimedOut
        assert!(runtime
            .permissions()
            .revoke_always_allow("leaky_probe")
            .unwrap());
        let (_tx, rx) = watch::channel(false);
        assert!(runtime
            .invoke_tool(
                "leaky_probe",
                json!({ "secret": secret_sk, "path": win_path }),
                &ctx,
                &FixedRequester::new(UserApprovalReply::Deny),
                rx,
            )
            .await
            .is_err());

        let (_tx, rx) = watch::channel(false);
        assert!(runtime
            .invoke_tool(
                "leaky_probe",
                json!({ "secret": secret_sk, "path": win_path }),
                &ctx,
                &FixedRequester::new(UserApprovalReply::Timeout),
                rx,
            )
            .await
            .is_err());

        // 6) FailClosed bloqueia e registra BlockedFailClosed
        temp.write_raw("{\"version\":1,\"alwaysAllow\":[],\"mode\":\"AUTO\"}\n");
        let (_tx, rx) = watch::channel(false);
        assert!(runtime
            .invoke_tool("ping", json!({}), &ctx, &DefaultDenyRequester, rx)
            .await
            .is_err());

        // 7) Cancelamento prévio registra Cancelled
        let (_tx, rx) = watch::channel(true);
        assert_eq!(
            runtime
                .invoke_tool("ping", json!({}), &ctx, &DefaultDenyRequester, rx)
                .await
                .unwrap_err(),
            ToolError::Cancelled
        );

        let entries = runtime.audit().list(None);
        assert_eq!(entries.len(), 12);
        // Mais recentes primeiro:
        assert_eq!(entries[0].decision, AuditDecision::Cancelled);
        assert_eq!(entries[0].result, AuditResult::Cancelled);
        assert_eq!(entries[1].decision, AuditDecision::BlockedFailClosed);
        assert_eq!(entries[1].result, AuditResult::Blocked);
        assert_eq!(entries[2].decision, AuditDecision::TimedOut);
        assert_eq!(entries[3].decision, AuditDecision::Denied);
        assert_eq!(entries[4].decision, AuditDecision::Rejected);
        assert_eq!(entries[5].decision, AuditDecision::Rejected);
        assert_eq!(entries[6].decision, AuditDecision::BlockedPaused);
        assert_eq!(entries[7].result, AuditResult::Failed);
        assert_eq!(entries[8].decision, AuditDecision::AlreadyAlwaysAllowed);
        assert_eq!(entries[8].result, AuditResult::Success);
        assert_eq!(entries[9].decision, AuditDecision::AllowedAlways);
        assert_eq!(entries[9].result, AuditResult::Failed);
        assert_eq!(entries[10].decision, AuditDecision::AllowedOnce);
        assert_eq!(entries[10].result, AuditResult::Success);
        assert_eq!(entries[11].tool_id, "ping");
        assert_eq!(entries[11].decision, AuditDecision::AutoLow);
        assert_eq!(entries[11].result, AuditResult::Success);

        // Garante que nenhum segredo nem caminho pessoal foi gravado em mochi-audit.json.
        let disk = std::fs::read_to_string(temp.audit_path()).unwrap();
        for forbidden in [
            secret_sk,
            "998877665544332211",
            "eyJhbGciOi",
            secret_ghp,
            "alice",
            "segredo.txt",
            "id_rsa",
            r"C:\Users",
            "/home/",
        ] {
            assert!(
                !disk.contains(forbidden),
                "conteúdo sensível '{forbidden}' não deve aparecer em mochi-audit.json: {disk}"
            );
        }

        // clear() limpa memória e disco.
        runtime.audit().clear().unwrap();
        assert!(runtime.audit().list(None).is_empty());
        assert_eq!(
            std::fs::read_to_string(temp.audit_path()).unwrap().trim(),
            "[]"
        );
    }

    #[test]
    fn active_run_cancel_execution_wakes_watchers_and_is_idempotent() {
        let (_temp, runtime) =
            runtime_with_valid_perms("active-run", ToolRegistry::with_default_tools());
        assert!(!runtime.cancel_execution(None));

        let (run_id, rx) = runtime.begin_run();
        assert!(!*rx.borrow());
        runtime.set_pending_request(run_id, Some("mochi-1".into()));

        assert!(runtime.cancel_execution(None));
        assert!(*rx.borrow());
        assert!(!runtime.cancel_execution(None));

        let (_run2, mut rx2) = runtime.begin_run();
        let (run3, _rx3) = runtime.begin_run();
        // Novo begin_run cancela eventual run anterior órfão.
        assert!(*rx2.borrow_and_update());
        runtime.finish_run(run3);
        assert!(!runtime.cancel_execution(None));
    }

    #[test]
    fn deferred_high_risk_requires_approval_never_persists_and_fails_closed_if_config_corrupts() {
        static HIGH_DEFERRED_RUNS: AtomicUsize = AtomicUsize::new(0);
        HIGH_DEFERRED_RUNS.store(0, Ordering::SeqCst);

        fn high_exec(_args: Value, _ctx: ExecutionContext) -> ToolFuture {
            HIGH_DEFERRED_RUNS.fetch_add(1, Ordering::SeqCst);
            Box::pin(async { Ok(json!({ "ok": true })) })
        }

        let high_tool = ToolDefinition {
            id: "deferred_high_test",
            description: "Ferramenta de alto risco adiada de teste.",
            input_schema: json!({ "type": "object", "properties": {}, "additionalProperties": false }),
            risk: RiskLevel::High,
            timeout: Duration::from_secs(2),
            check_availability: |_| Availability::Available,
            dry_run: |_| Ok("Ação de alto risco de teste.".into()),
            execute: high_exec,
            verify: |_, _| Ok(()),
            audit_summary: |_, _| "deferred_high_test".into(),
        };

        struct ChannelRequester {
            rx: Mutex<Option<tokio::sync::oneshot::Receiver<UserApprovalReply>>>,
        }

        impl ApprovalRequester for ChannelRequester {
            fn request<'a>(&'a self, _prompt: ApprovalPromptRequest) -> ApprovalFuture<'a> {
                let rx = self.rx.lock().unwrap().take();
                Box::pin(async move {
                    match rx {
                        Some(rx) => rx.await.unwrap_or(UserApprovalReply::NoResponse),
                        None => UserApprovalReply::NoResponse,
                    }
                })
            }
        }

        let mut reg = ToolRegistry::with_default_tools();
        reg.register_and_enable(high_tool).unwrap();
        let (temp, runtime) = runtime_with_valid_perms("deferred-high-fail-closed", reg);
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();

        rt.block_on(async {
            let (_tx, cancel_rx) = watch::channel(false);
            let ctx = ToolContext::new();

            // 1) Sem clique, ferramenta de alto risco adiada não executa; ao corromper mochi-permissions.json
            // antes do clique chegar, falha fechado mesmo se o clique aprovar.
            let (reply_tx, reply_rx) = tokio::sync::oneshot::channel();
            let requester: Arc<dyn ApprovalRequester> = Arc::new(ChannelRequester {
                rx: Mutex::new(Some(reply_rx)),
            });
            let dispatch = runtime
                .invoke_or_defer_tool_observed(
                    "deferred_high_test",
                    json!({}),
                    &ctx,
                    requester,
                    cancel_rx.clone(),
                    None,
                    None,
                )
                .await
                .unwrap();
            assert!(matches!(dispatch, ToolDispatchOutcome::PendingApproval(ref info) if !info.allow_always));
            assert!(runtime.has_pending_approval());
            assert_eq!(HIGH_DEFERRED_RUNS.load(Ordering::SeqCst), 0);

            // Corrompe o arquivo de permissões enquanto aguarda o clique.
            std::fs::write(temp.config_path(), "{corrompido").unwrap();
            let _ = reply_tx.send(UserApprovalReply::AllowAlways);
            tokio::time::sleep(Duration::from_millis(40)).await;
            assert_eq!(
                HIGH_DEFERRED_RUNS.load(Ordering::SeqCst),
                0,
                "arquivo inválido deve falhar fechado e bloquear execução adiada"
            );
            assert!(!runtime.has_pending_approval());

            // 2) Restaura arquivo válido: clique explícito (mesmo AllowAlways) executa, mas NUNCA persiste em alwaysAllow.
            std::fs::write(temp.config_path(), "{\"version\":1,\"alwaysAllow\":[]}\n").unwrap();
            let (reply_tx2, reply_rx2) = tokio::sync::oneshot::channel();
            let requester2: Arc<dyn ApprovalRequester> = Arc::new(ChannelRequester {
                rx: Mutex::new(Some(reply_rx2)),
            });
            let dispatch2 = runtime
                .invoke_or_defer_tool_observed(
                    "deferred_high_test",
                    json!({}),
                    &ctx,
                    requester2,
                    cancel_rx,
                    None,
                    None,
                )
                .await
                .unwrap();
            assert!(matches!(dispatch2, ToolDispatchOutcome::PendingApproval(_)));
            assert_eq!(HIGH_DEFERRED_RUNS.load(Ordering::SeqCst), 0);
            let _ = reply_tx2.send(UserApprovalReply::AllowAlways);
            let deadline = tokio::time::Instant::now() + Duration::from_secs(1);
            while HIGH_DEFERRED_RUNS.load(Ordering::SeqCst) == 0
                && tokio::time::Instant::now() < deadline
            {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
            assert_eq!(HIGH_DEFERRED_RUNS.load(Ordering::SeqCst), 1);
            assert!(
                runtime.permissions().status().always_allow.is_empty(),
                "risco alto nunca persiste em alwaysAllow"
            );
        });
    }

    #[test]
    fn runtime_tracks_multiple_pending_request_ids_and_cancel_clears_all() {
        let (_temp, runtime) =
            runtime_with_valid_perms("multi-pending", ToolRegistry::with_default_tools());
        let (run_id, _rx) = runtime.begin_run();
        runtime.add_pending_request(run_id, "mochi-a".into());
        runtime.add_pending_request(run_id, "mochi-b".into());
        assert!(runtime.has_pending_approval());
        assert_eq!(runtime.pending_approval_ids().len(), 2);

        runtime.remove_pending_request(run_id, "mochi-a");
        assert!(runtime.has_pending_approval());
        assert_eq!(runtime.pending_approval_ids(), vec!["mochi-b".to_string()]);

        assert!(runtime.cancel_execution(None));
        assert!(!runtime.has_pending_approval());
        assert!(runtime.pending_approval_ids().is_empty());
    }

    #[test]
    fn active_run_queue_supports_fifo_enqueue_remove_drain_and_silent_interrupt() {
        let (_temp, runtime) =
            runtime_with_valid_perms("active-queue", ToolRegistry::with_default_tools());

        // Sem turno ativo, não enfileira.
        assert!(runtime.enqueue_message(None, "oi".into()).is_none());
        assert!(runtime.list_queued_messages().is_empty());

        let (run_id, rx, silent_flag) = runtime.begin_run_tracked();
        assert!(runtime.enqueue_message(None, "   ".into()).is_none());

        let m1 = runtime
            .enqueue_message(None, " primeira mensagem ".into())
            .expect("deve enfileirar com turno ativo");
        let m2 = runtime
            .enqueue_message(None, "segunda mensagem".into())
            .expect("deve enfileirar segunda mensagem");
        assert_eq!(m1.text, "primeira mensagem");
        assert_eq!(m2.text, "segunda mensagem");
        assert_eq!(runtime.list_queued_messages(), vec![m1.clone(), m2.clone()]);

        // Remover por ID não cancela o turno ativo.
        assert!(runtime.remove_queued_message(None, m1.id));
        assert!(!runtime.remove_queued_message(None, m1.id));
        assert!(!*rx.borrow());
        assert_eq!(runtime.list_queued_messages(), vec![m2.clone()]);

        // Drenar limpa a fila do turno.
        let drained = runtime.drain_queued_for_run(run_id);
        assert_eq!(drained, vec![m2]);
        assert!(runtime.list_queued_messages().is_empty());

        // interrupt_run marca silent_cancel, acorda cancel_rx e devolve o item escolhido.
        let m3 = runtime
            .enqueue_message(None, "urgente".into())
            .expect("deve enfileirar m3");
        runtime.set_pending_request(run_id, Some("req-42".into()));
        let selected = runtime.interrupt_run(None, Some(m3.id));
        assert_eq!(selected, Some(m3));
        assert!(*rx.borrow());
        assert!(silent_flag.load(Ordering::SeqCst));
        assert!(!runtime.has_active_run());
        assert!(!runtime.has_pending_approval());
    }

    #[test]
    fn side_run_is_isolated_from_active_run_and_interrupt_but_cancelled_by_general_cancel() {
        let (_temp, runtime) =
            runtime_with_valid_perms("side-run-isolation", ToolRegistry::with_default_tools());

        // Proposta (side run) não cancela o chat ativo e não altera has_active_run.
        let (chat1_id, chat1_rx) = runtime.begin_run();
        let (prop_id, prop_rx) = runtime.begin_side_run();
        assert_ne!(chat1_id, prop_id);
        assert!(runtime.has_active_run());
        assert!(!*chat1_rx.borrow());
        assert!(!*prop_rx.borrow());

        runtime.add_pending_request(prop_id, "mochi-prop-1".into());
        assert!(runtime.has_pending_approval());
        assert_eq!(
            runtime.pending_approval_ids(),
            vec!["mochi-prop-1".to_string()]
        );

        // Novo chat substitui o chat anterior, mas NÃO cancela a proposta.
        let (chat2_id, chat2_rx) = runtime.begin_run();
        assert!(*chat1_rx.borrow());
        assert!(!*chat2_rx.borrow());
        assert!(!*prop_rx.borrow());
        assert!(runtime.has_pending_approval());
        assert_eq!(
            runtime.pending_approval_ids(),
            vec!["mochi-prop-1".to_string()]
        );

        // interrupt_run ("Enviar agora") cancela o chat ativo, mas preserva a proposta.
        runtime.add_pending_request(chat2_id, "mochi-chat-2".into());
        let queued = runtime
            .enqueue_message(None, "interrompe chat".into())
            .expect("enfileira no chat ativo");
        let selected = runtime.interrupt_run(None, Some(queued.id));
        assert_eq!(selected, Some(queued));
        assert!(*chat2_rx.borrow());
        assert!(!*prop_rx.borrow());
        assert!(!runtime.has_active_run());
        assert!(runtime.has_pending_approval());
        assert_eq!(
            runtime.pending_approval_ids(),
            vec!["mochi-prop-1".to_string()]
        );

        // Cancelamento geral (incluindo pausa global) cancela tanto o chat ativo quanto a proposta.
        let (chat3_id, chat3_rx) = runtime.begin_run();
        runtime.add_pending_request(chat3_id, "mochi-chat-3".into());
        assert!(runtime.cancel_execution(None));
        assert!(*chat3_rx.borrow());
        assert!(*prop_rx.borrow());
        assert!(!runtime.has_active_run());
        assert!(!runtime.has_pending_approval());
        assert!(runtime.pending_approval_ids().is_empty());

        // finish_run remove execução lateral sem afetar o chat ativo.
        let (_chat4_id, chat4_rx) = runtime.begin_run();
        let (prop2_id, _prop2_rx) = runtime.begin_side_run();
        runtime.add_pending_request(prop2_id, "mochi-prop-2".into());
        runtime.finish_run(prop2_id);
        assert!(runtime.has_active_run());
        assert!(!*chat4_rx.borrow());
        assert!(!runtime.has_pending_approval());
    }

    #[derive(Default)]
    struct MemoryDeferredOutcomeSink {
        events: Mutex<Vec<DeferredToolOutcomePayload>>,
    }

    impl MemoryDeferredOutcomeSink {
        fn snapshot(&self) -> Vec<DeferredToolOutcomePayload> {
            self.events
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .clone()
        }
    }

    impl DeferredOutcomeSink for MemoryDeferredOutcomeSink {
        fn emit_deferred_outcome(&self, payload: DeferredToolOutcomePayload) {
            self.events
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .push(payload);
        }
    }

    async fn wait_for_outcome(sink: &MemoryDeferredOutcomeSink) -> DeferredToolOutcomePayload {
        let deadline = tokio::time::Instant::now() + Duration::from_secs(2);
        loop {
            if let Some(first) = sink.snapshot().into_iter().next() {
                return first;
            }
            assert!(
                tokio::time::Instant::now() < deadline,
                "esperava evento de resultado adiado dentro do prazo"
            );
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }

    struct FixedReplyRequester {
        reply: UserApprovalReply,
    }

    impl ApprovalRequester for FixedReplyRequester {
        fn request<'a>(&'a self, _prompt: ApprovalPromptRequest) -> ApprovalFuture<'a> {
            let reply = self.reply;
            Box::pin(async move { reply })
        }
    }

    #[test]
    fn deferred_outcome_emits_succeeded_verification_failed_execution_failed_timeout_and_redaction()
    {
        let ok_tool = ToolDefinition {
            id: "deferred_ok_tool",
            description: "Ferramenta média de teste que conclui",
            input_schema: json!({
                "type": "object",
                "properties": {},
                "additionalProperties": false
            }),
            risk: RiskLevel::Medium,
            timeout: Duration::from_secs(2),
            check_availability: |_| Availability::Available,
            dry_run: |_| Ok("Executar ação de teste".into()),
            execute: |_, _| Box::pin(async { Ok(json!({ "ok": true })) }),
            verify: |_, _| Ok(()),
            audit_summary: |_, _| "Pendência criada com sucesso".into(),
        };

        let verify_fail_tool = ToolDefinition {
            id: "deferred_verify_fail",
            description: "Ferramenta média que falha na verificação",
            input_schema: json!({
                "type": "object",
                "properties": {},
                "additionalProperties": false
            }),
            risk: RiskLevel::Medium,
            timeout: Duration::from_secs(2),
            check_availability: |_| Availability::Available,
            dry_run: |_| Ok("Criar item".into()),
            execute: |_, _| Box::pin(async { Ok(json!({ "ok": true })) }),
            verify: |_, _| {
                let synthetic_key = format!("{}{}", "sk-", "b".repeat(28));
                Err(ToolError::VerificationFailed(format!(
                    r"registro ausente em C:\Users\alice\privado.db com token={synthetic_key}"
                )))
            },
            audit_summary: |_, _| "verificação".into(),
        };

        let exec_fail_tool = ToolDefinition {
            id: "deferred_exec_fail",
            description: "Ferramenta alta que falha ao executar",
            input_schema: json!({
                "type": "object",
                "properties": {},
                "additionalProperties": false
            }),
            risk: RiskLevel::High,
            timeout: Duration::from_secs(2),
            check_availability: |_| Availability::Available,
            dry_run: |_| Ok("Enviar formulário".into()),
            execute: |_, _| {
                Box::pin(async {
                    let synthetic_bearer = format!("{} {}", "Bearer", "c".repeat(32));
                    Err(ToolError::ExecutionFailed(format!(
                        "servidor recusou {synthetic_bearer}"
                    )))
                })
            },
            verify: |_, _| Ok(()),
            audit_summary: |_, _| "envio".into(),
        };

        let mut reg = ToolRegistry::with_default_tools();
        reg.register_and_enable(ok_tool).unwrap();
        reg.register_and_enable(verify_fail_tool).unwrap();
        reg.register_and_enable(exec_fail_tool).unwrap();
        let (_temp, runtime) = runtime_with_valid_perms("deferred-outcomes", reg);
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();

        rt.block_on(async {
            let (_tx, cancel_rx) = watch::channel(false);
            let ctx = ToolContext::new();
            let synthetic_key = format!("{}{}", "sk-", "b".repeat(28));
            let synthetic_bearer = "c".repeat(32);

            // 1) Sucesso
            let sink_ok = Arc::new(MemoryDeferredOutcomeSink::default());
            let req_ok: Arc<dyn ApprovalRequester> = Arc::new(FixedReplyRequester {
                reply: UserApprovalReply::AllowOnce,
            });
            let dispatch = runtime
                .invoke_or_defer_tool_observed(
                    "deferred_ok_tool",
                    json!({}),
                    &ctx,
                    req_ok,
                    cancel_rx.clone(),
                    None,
                    Some(sink_ok.clone()),
                )
                .await
                .unwrap();
            let req_id = match dispatch {
                ToolDispatchOutcome::PendingApproval(info) => info.request_id,
                ToolDispatchOutcome::Executed(_) => panic!("deveria adiar"),
            };
            let ev = wait_for_outcome(&sink_ok).await;
            assert_eq!(ev.request_id, req_id);
            assert_eq!(ev.tool_id, "deferred_ok_tool");
            assert_eq!(ev.status, DeferredOutcomeStatus::Succeeded);
            assert!(ev.summary.contains("Ação concluída (deferred_ok_tool)"));

            // 2) Falha na verificação + redação de caminho pessoal e token
            let sink_verify = Arc::new(MemoryDeferredOutcomeSink::default());
            let req_verify: Arc<dyn ApprovalRequester> = Arc::new(FixedReplyRequester {
                reply: UserApprovalReply::AllowOnce,
            });
            let _ = runtime
                .invoke_or_defer_tool_observed(
                    "deferred_verify_fail",
                    json!({}),
                    &ctx,
                    req_verify,
                    cancel_rx.clone(),
                    None,
                    Some(sink_verify.clone()),
                )
                .await
                .unwrap();
            let ev = wait_for_outcome(&sink_verify).await;
            assert_eq!(ev.tool_id, "deferred_verify_fail");
            assert_eq!(ev.status, DeferredOutcomeStatus::VerificationFailed);
            assert!(ev.summary.contains("Falha na verificação"));
            assert!(!ev.summary.contains(r"C:\Users\alice"));
            assert!(!ev.summary.contains(&synthetic_key));
            assert!(ev.summary.contains("[caminho]"));
            assert!(ev.summary.contains("[redigido]"));

            // 3) Falha na execução + redação de Bearer
            let sink_exec = Arc::new(MemoryDeferredOutcomeSink::default());
            let req_exec: Arc<dyn ApprovalRequester> = Arc::new(FixedReplyRequester {
                reply: UserApprovalReply::AllowOnce,
            });
            let _ = runtime
                .invoke_or_defer_tool_observed(
                    "deferred_exec_fail",
                    json!({}),
                    &ctx,
                    req_exec,
                    cancel_rx.clone(),
                    None,
                    Some(sink_exec.clone()),
                )
                .await
                .unwrap();
            let ev = wait_for_outcome(&sink_exec).await;
            assert_eq!(ev.tool_id, "deferred_exec_fail");
            assert_eq!(ev.status, DeferredOutcomeStatus::ExecutionFailed);
            assert!(ev.summary.contains("Falha ao executar"));
            assert!(!ev.summary.contains(&synthetic_bearer));
            assert!(ev.summary.contains("[redigido]"));

            // 4) Timeout na aprovação
            let sink_timeout = Arc::new(MemoryDeferredOutcomeSink::default());
            let req_timeout: Arc<dyn ApprovalRequester> = Arc::new(FixedReplyRequester {
                reply: UserApprovalReply::Timeout,
            });
            let _ = runtime
                .invoke_or_defer_tool_observed(
                    "deferred_ok_tool",
                    json!({}),
                    &ctx,
                    req_timeout,
                    cancel_rx.clone(),
                    None,
                    Some(sink_timeout.clone()),
                )
                .await
                .unwrap();
            let ev = wait_for_outcome(&sink_timeout).await;
            assert_eq!(ev.status, DeferredOutcomeStatus::TimedOut);
            assert!(ev.summary.contains("expirada"));

            // 5) Negado pelo usuário
            let sink_denied = Arc::new(MemoryDeferredOutcomeSink::default());
            let req_denied: Arc<dyn ApprovalRequester> = Arc::new(FixedReplyRequester {
                reply: UserApprovalReply::Deny,
            });
            let _ = runtime
                .invoke_or_defer_tool_observed(
                    "deferred_ok_tool",
                    json!({}),
                    &ctx,
                    req_denied,
                    cancel_rx.clone(),
                    None,
                    Some(sink_denied.clone()),
                )
                .await
                .unwrap();
            let ev = wait_for_outcome(&sink_denied).await;
            assert_eq!(ev.status, DeferredOutcomeStatus::Denied);
            assert!(ev.summary.contains("negada"));

            // 6) Cancelado enquanto aguarda clique
            struct PendingRequester;
            impl ApprovalRequester for PendingRequester {
                fn request<'a>(&'a self, _prompt: ApprovalPromptRequest) -> ApprovalFuture<'a> {
                    Box::pin(std::future::pending())
                }
            }
            let sink_cancelled = Arc::new(MemoryDeferredOutcomeSink::default());
            let req_pending: Arc<dyn ApprovalRequester> = Arc::new(PendingRequester);
            let _ = runtime
                .invoke_or_defer_tool_observed(
                    "deferred_ok_tool",
                    json!({}),
                    &ctx,
                    req_pending,
                    cancel_rx,
                    None,
                    Some(sink_cancelled.clone()),
                )
                .await
                .unwrap();
            assert!(runtime.cancel_execution(None));
            let ev = wait_for_outcome(&sink_cancelled).await;
            assert_eq!(ev.status, DeferredOutcomeStatus::Cancelled);
            assert!(ev.summary.contains("cancelada"));

            // 7) Bloqueado pela pausa rápida
            let paused_tool = runtime
                .registry
                .get_if_available("deferred_ok_tool", &ctx)
                .unwrap();
            let paused_payload = build_deferred_outcome_payload(
                "req-paused".into(),
                &paused_tool,
                &json!({}),
                &Err(ToolError::Paused),
            );
            assert_eq!(paused_payload.status, DeferredOutcomeStatus::Paused);
            assert!(paused_payload.summary.contains("pausa rápida"));
        });
    }

    #[test]
    fn is_paused_returns_true_when_silencio_pausa_global_is_on() {
        let _guard = crate::proativo::pausa_global_test_guard();
        let path = std::env::temp_dir().join(format!(
            "lumen-is-paused-silencio-{}.json",
            std::process::id()
        ));
        let perms = Arc::new(PermissionEngine::load_from(path));
        let runtime = MochiRuntime::new(Arc::new(ToolRegistry::with_default_tools()), perms);
        let ctx = ToolContext::new();

        assert!(!ctx.paused);
        assert!(!runtime.is_paused(&ctx));

        crate::proativo::silencio::definir_pausa_global_em_memoria_para_teste(true);
        assert!(runtime.is_paused(&ctx));
    }

    #[test]
    fn invoke_tool_unattended_honors_routine_pre_auth_for_medium_without_always_allow_and_blocks_high(
    ) {
        let dir = std::env::temp_dir().join(format!(
            "lumen-mochi-preauth-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let perm_path = dir.join(permissions::PERMISSIONS_FILE_NAME);
        std::fs::write(&perm_path, "{\"version\":1,\"alwaysAllow\":[]}\n").unwrap();

        let mut reg = ToolRegistry::new();
        reg.register_and_enable(ToolDefinition {
            id: "t_medio_preauth",
            description: "Ferramenta média de teste",
            input_schema: json!({"type":"object","properties":{},"additionalProperties":false}),
            risk: RiskLevel::Medium,
            timeout: Duration::from_secs(2),
            check_availability: |_| Availability::Available,
            dry_run: |_| Ok("executar médio".into()),
            execute: |_, _| Box::pin(async { Ok(json!({"ok": true})) }),
            verify: |_, _| Ok(()),
            audit_summary: |_, _| "médio ok".into(),
        })
        .unwrap();
        reg.register_and_enable(ToolDefinition {
            id: "t_alto_preauth",
            description: "Ferramenta alta de teste",
            input_schema: json!({"type":"object","properties":{},"additionalProperties":false}),
            risk: RiskLevel::High,
            timeout: Duration::from_secs(2),
            check_availability: |_| Availability::Available,
            dry_run: |_| Ok("executar alto".into()),
            execute: |_, _| Box::pin(async { Ok(json!({"ok": true})) }),
            verify: |_, _| Ok(()),
            audit_summary: |_, _| "alto ok".into(),
        })
        .unwrap();

        let perms = Arc::new(PermissionEngine::load_from(&perm_path));
        let runtime = MochiRuntime::new_with_parts(
            Arc::new(reg),
            perms.clone(),
            Arc::new(AuditLog::new_in_memory()),
        );
        let ctx = ToolContext::new();
        let (_tx, cancel_rx) = watch::channel(false);

        let mut rotina = crate::rotinas::modelo::Rotina {
            id: "rt-mochi-preauth".into(),
            nome: "PreAuth".into(),
            passos: vec![
                crate::rotinas::modelo::Passo {
                    ferramenta: "t_medio_preauth".into(),
                    argumentos: json!({}),
                },
                crate::rotinas::modelo::Passo {
                    ferramenta: "t_alto_preauth".into(),
                    argumentos: json!({}),
                },
            ],
            horario: None,
            vigia: None,
            aprovacao: None,
            aprovada_em_ms: None,
            ultimo_dia: None,
            ultima: None,
            pendente: None,
        };
        rotina.aprovacao = Some(rotina.impressao());
        let grant_medium = rotina.pre_auth_para_passo(0).expect("grant médio");
        let grant_high = rotina.pre_auth_para_passo(1).expect("grant alto");

        let tokio_rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();

        tokio_rt.block_on(async {
            // Sem grant: Medium pede aprovação.
            let sem_grant = runtime
                .invoke_tool_unattended(
                    "t_medio_preauth",
                    json!({}),
                    &ctx,
                    cancel_rx.clone(),
                    None,
                    None,
                )
                .await
                .unwrap();
            assert!(matches!(
                sem_grant,
                UnattendedToolOutcome::NeedsApproval {
                    risk: RiskLevel::Medium,
                    ..
                }
            ));

            // Com grant de outra ferramenta: Medium pede aprovação.
            let errado = runtime
                .invoke_tool_unattended(
                    "t_medio_preauth",
                    json!({}),
                    &ctx,
                    cancel_rx.clone(),
                    None,
                    Some(&grant_high),
                )
                .await
                .unwrap();
            assert!(matches!(
                errado,
                UnattendedToolOutcome::NeedsApproval {
                    risk: RiskLevel::Medium,
                    ..
                }
            ));

            // Com grant válido: Medium executa e NÃO grava alwaysAllow global.
            let executado = runtime
                .invoke_tool_unattended(
                    "t_medio_preauth",
                    json!({}),
                    &ctx,
                    cancel_rx.clone(),
                    None,
                    Some(&grant_medium),
                )
                .await
                .unwrap();
            match executado {
                UnattendedToolOutcome::Executed(out) => {
                    assert_eq!(out.risk, RiskLevel::Medium);
                    assert_eq!(out.decision, PermissionDecision::AllowedOnce);
                }
                other => panic!("esperava Executed, obteve {other:?}"),
            }
            assert!(
                perms.status().always_allow.is_empty(),
                "RoutinePreAuth nunca pode mutar alwaysAllow global"
            );

            // RiskLevel::High NUNCA passa por RoutinePreAuth ("Nada enviado sozinho").
            let alto = runtime
                .invoke_tool_unattended(
                    "t_alto_preauth",
                    json!({}),
                    &ctx,
                    cancel_rx,
                    None,
                    Some(&grant_high),
                )
                .await
                .unwrap();
            assert!(matches!(
                alto,
                UnattendedToolOutcome::NeedsApproval {
                    risk: RiskLevel::High,
                    ..
                }
            ));
        });

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn guard_routine_pre_auth_never_bypasses_high_risk_needs_approval() {
        let src = include_str!("mod.rs").replace("\r\n", "\n");
        let prod = src
            .split("#[cfg(test)]\nmod tests {")
            .next()
            .expect("seção de produção de mochi/mod.rs");

        // `invoke_tool_unattended` exige explicitamente `risk == RiskLevel::Medium` antes de usar RoutinePreAuth.
        let fn_start = prod
            .find("pub(crate) async fn invoke_tool_unattended(")
            .expect("invoke_tool_unattended presente");
        let fn_rest = &prod[fn_start..];
        let fn_end = fn_rest
            .find("\n    /// Executa a ferramenta usando `TauriApprovalRequester`")
            .unwrap_or(fn_rest.len());
        let fn_body = &fn_rest[..fn_end];
        assert!(
            fn_body.contains("risk == RiskLevel::Medium"),
            "invoke_tool_unattended deve restringir RoutinePreAuth exclusivamente a RiskLevel::Medium"
        );
        assert!(
            !fn_body.contains("RiskLevel::High =>"),
            "invoke_tool_unattended não pode autorizar RiskLevel::High"
        );

        // `RoutinePreAuthRequester` também exige `prompt.risk == RiskLevel::Medium` e nunca usa `AllowAlways`.
        let req_start = prod
            .find("impl ApprovalRequester for RoutinePreAuthRequester")
            .expect("RoutinePreAuthRequester presente");
        let req_rest = &prod[req_start..];
        let req_end = req_rest.find("\nstruct ").unwrap_or(req_rest.len());
        let req_body = &req_rest[..req_end];
        assert!(
            req_body.contains("prompt.risk == RiskLevel::Medium"),
            "RoutinePreAuthRequester deve validar prompt.risk == RiskLevel::Medium"
        );
        assert!(
            !req_body.contains("AllowAlways"),
            "RoutinePreAuthRequester nunca pode retornar AllowAlways"
        );
    }
}
