//! AV9.1–AV9.9: camada de segurança, escopo de captura, execução em segundo plano,
//! indicador do próximo alvo, verificação independente, parada centralizada e
//! recuperação sem duplicação para o controle local do Lumen.
//!
//! Funções puras e controladores em memória: nada toca a tela de verdade nem
//! abre processo externo; os testes adaptam `control_suite` e `verify_suite` com
//! desktop sintético.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, PoisonError};

use serde::{Deserialize, Serialize};

use super::bloqueio;

/// Máximo de passos permitidos por aprovação local do usuário (AV9.1).
pub const MAX_STEPS_PER_APPROVAL: usize = 8;

/// Limiar padrão de movimento físico do mouse (em pixels) acima do qual a execução pausa (AV9.2).
pub const DEFAULT_MOUSE_THRESHOLD_PX: i32 = 8;

/// Máximo de tentativas permitidas para repetir um efeito comprovadamente ausente (AV9.9).
#[allow(dead_code)]
pub const MAX_RECOVERY_ATTEMPTS: u32 = 2;

// ── Integração `agent-desktop 1.4.1` + Win32 nativo (`windows-rs 0.61`) ──────

/// Converte o campo `id` do `agent-desktop 1.4.1` (ex.: `"w-67856"`) em `HWND` (`u64`).
/// Recusa prefixos diferentes de `"w-"`, strings vazias e valor `0`.
pub fn parse_agent_desktop_window_id(id: &str) -> Option<u64> {
    let raw = id.strip_prefix("w-")?;
    let hwnd = raw.parse::<u64>().ok()?;
    (hwnd > 0).then_some(hwnd)
}

/// Converte o campo `process_instance` do `agent-desktop 1.4.1`
/// (ex.: `"windows-proc-v1:13442228054:7433237"`) em carimbo estável (`u64` ms)
/// para comparação no [`WindowBinding`].
pub fn parse_agent_desktop_process_instance(instance: &str) -> Option<u64> {
    let rest = instance.strip_prefix("windows-proc-v1:")?;
    let mut parts = rest.split(':');
    let secs = parts.next()?.parse::<u64>().ok()?;
    let sub = parts
        .next()
        .and_then(|s| s.parse::<u64>().ok())
        .unwrap_or(0);
    if parts.next().is_some() {
        return None;
    }
    // `agent-desktop` emite segundos + fração (100 ns); converte para milissegundos.
    secs.checked_mul(1_000)
        .and_then(|ms| ms.checked_add(sub / 10_000))
}

/// Constrói um [`WindowBinding`] a partir de uma entrada `list-windows` do `agent-desktop 1.4.1`.
pub fn binding_from_agent_desktop(
    id: &str,
    pid: u32,
    process_instance: &str,
) -> Option<WindowBinding> {
    if pid == 0 {
        return None;
    }
    let hwnd = parse_agent_desktop_window_id(id)?;
    let start_time_ms = parse_agent_desktop_process_instance(process_instance)?;
    Some(WindowBinding {
        pid,
        start_time_ms,
        hwnd,
    })
}

/// Verifica se o `HWND` ainda existe no Windows (`IsWindow`), evitando ler cache
/// obsoleto de elementos UIA após `DestroyWindow`.
#[cfg(windows)]
pub fn is_window_alive_native(hwnd: u64) -> bool {
    if hwnd == 0 {
        return false;
    }
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::IsWindow;
    // SAFETY: `IsWindow` apenas consulta a tabela de janelas do sistema e é seguro para qualquer valor.
    unsafe { IsWindow(Some(HWND(hwnd as *mut _))).as_bool() }
}

/// Lê `(pid, start_time_ms, hwnd)` diretamente via `windows-rs 0.61` (`~0.01 ms`).
/// Retorna `None` se a janela não existir mais ou o processo não puder ser consultado.
#[cfg(windows)]
pub fn bind_window_native(hwnd: u64) -> Option<WindowBinding> {
    if !is_window_alive_native(hwnd) {
        return None;
    }
    use windows::Win32::Foundation::{CloseHandle, FILETIME, HWND};
    use windows::Win32::System::Threading::{
        GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows::Win32::UI::WindowsAndMessaging::GetWindowThreadProcessId;

    unsafe {
        let mut pid: u32 = 0;
        let tid = GetWindowThreadProcessId(HWND(hwnd as *mut _), Some(&mut pid));
        if tid == 0 || pid == 0 {
            return None;
        }
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut creation = FILETIME::default();
        let mut exit = FILETIME::default();
        let mut kernel = FILETIME::default();
        let mut user = FILETIME::default();
        let ok = GetProcessTimes(handle, &mut creation, &mut exit, &mut kernel, &mut user);
        let _ = CloseHandle(handle);
        ok.ok()?;
        let ticks_100ns =
            ((creation.dwHighDateTime as u64) << 32) | (creation.dwLowDateTime as u64);
        Some(WindowBinding {
            pid,
            start_time_ms: ticks_100ns / 10_000,
            hwnd,
        })
    }
}

/// Conta quantas janelas de topo possuem exatamente o mesmo título (detecção de ambiguidade).
#[cfg(windows)]
#[allow(dead_code)]
pub fn count_windows_with_title_native(target_title: &str) -> usize {
    if target_title.is_empty() {
        return 0;
    }
    use windows::core::BOOL;
    use windows::Win32::Foundation::{HWND, LPARAM};
    use windows::Win32::UI::WindowsAndMessaging::{EnumWindows, GetWindowTextW};

    struct Ctx<'a> {
        title: &'a str,
        count: usize,
    }

    unsafe extern "system" fn callback(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let ctx = &mut *(lparam.0 as *mut Ctx<'_>);
        let mut buf = [0u16; 256];
        let len = GetWindowTextW(hwnd, &mut buf);
        if len > 0 && String::from_utf16_lossy(&buf[..len as usize]) == ctx.title {
            ctx.count += 1;
        }
        BOOL(1)
    }

    let mut ctx = Ctx {
        title: target_title,
        count: 0,
    };
    unsafe {
        let _ = EnumWindows(Some(callback), LPARAM(&mut ctx as *mut _ as isize));
    }
    ctx.count
}

/// Consulta imediata do `Esc` físico (`~0.008 ms`), sem depender do provedor de IA.
#[cfg(windows)]
#[allow(dead_code)]
pub fn is_single_esc_pressed_native() -> bool {
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_ESCAPE};
    unsafe { (GetAsyncKeyState(VK_ESCAPE.0 as i32) as u16 & 0x8000) != 0 }
}

// ── AV9.1: Binding de janela e plano por turno ───────────────────────────────

/// Identidade física da janela vinculada: processo, início da instância e HWND.
/// O título da janela nunca substitui esta tripla.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct WindowBinding {
    pub pid: u32,
    pub start_time_ms: u64,
    pub hwnd: u64,
}

impl WindowBinding {
    pub fn is_valid(&self) -> bool {
        self.pid > 0 && self.hwnd > 0
    }
}

/// Vínculo de um plano aprovado ao turno, alvo físico, observação e prazo.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PlanBinding {
    pub turn_id: u64,
    pub target: WindowBinding,
    pub observation_id: u64,
    pub expires_at_ms: u64,
    pub steps_planned: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BindingError {
    EmptyPlan,
    TooManySteps {
        planned: usize,
        max: usize,
    },
    StepOutOfRange {
        step_index: usize,
        steps_planned: usize,
    },
    InvalidTarget,
    TargetChanged {
        expected: WindowBinding,
        actual: WindowBinding,
    },
    StaleObservation {
        expected_obs_id: u64,
        current_obs_id: u64,
    },
    PlanExpired {
        expires_at_ms: u64,
        now_ms: u64,
    },
}

/// Valida o vínculo antes de executar cada passo do plano (AV9.1).
///
/// Recusa planos vazios ou com mais de 8 passos, índice fora da faixa, janela
/// trocada (PID, `start_time_ms` ou HWND diferente — mesmo com título idêntico),
/// observação vencida ou prazo expirado.
pub fn validate_step_binding(
    plan: &PlanBinding,
    current_target: &WindowBinding,
    current_obs_id: u64,
    now_ms: u64,
    step_index: usize,
) -> Result<(), BindingError> {
    if plan.steps_planned == 0 {
        return Err(BindingError::EmptyPlan);
    }
    if plan.steps_planned > MAX_STEPS_PER_APPROVAL {
        return Err(BindingError::TooManySteps {
            planned: plan.steps_planned,
            max: MAX_STEPS_PER_APPROVAL,
        });
    }
    if step_index >= plan.steps_planned {
        return Err(BindingError::StepOutOfRange {
            step_index,
            steps_planned: plan.steps_planned,
        });
    }
    if !plan.target.is_valid() || !current_target.is_valid() {
        return Err(BindingError::InvalidTarget);
    }
    if current_target != &plan.target {
        return Err(BindingError::TargetChanged {
            expected: plan.target,
            actual: *current_target,
        });
    }
    if plan.observation_id == 0 || current_obs_id != plan.observation_id {
        return Err(BindingError::StaleObservation {
            expected_obs_id: plan.observation_id,
            current_obs_id,
        });
    }
    if now_ms >= plan.expires_at_ms {
        return Err(BindingError::PlanExpired {
            expires_at_ms: plan.expires_at_ms,
            now_ms,
        });
    }
    Ok(())
}

// ── AV9.2 e AV9.8: Estados visíveis, intervenção humana e parada centralizada ──

/// Estados visíveis da máquina de controle do Lumen (AV9.2 / AV9.8).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum ControlState {
    Listening,
    Planning,
    Reviewing,
    Executing,
    Paused,
    Verified,
    Cancelled,
    Failed,
    Inconclusive,
}

impl ControlState {
    #[allow(dead_code)]
    pub fn label_pt(self) -> &'static str {
        match self {
            ControlState::Listening => "Ouvindo",
            ControlState::Planning => "Planejando",
            ControlState::Reviewing => "Revisar",
            ControlState::Executing => "Executando",
            ControlState::Paused => "Pausado",
            ControlState::Verified => "Verificado",
            ControlState::Cancelled => "Cancelado",
            ControlState::Failed => "Falhou",
            ControlState::Inconclusive => "Inconclusivo",
        }
    }
}

/// Causa unificada de parada ou pausa da sessão (AV9.2 / AV9.8).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum StopReason {
    SingleEsc,
    StopButton,
    PhysicalMouse,
    PhysicalKey,
    VoiceStop,
    GlobalPause,
    TargetLost,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum InputEventKind {
    MouseMove,
    MouseButton,
    KeyPress,
    EscapeKey,
}

/// Evento de entrada observado pelo vigia; `is_synthetic` separa entradas do
/// próprio adaptador das intervenções físicas do dono.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct InputEvent {
    pub kind: InputEventKind,
    pub is_synthetic: bool,
    pub delta_px: i32,
    pub timestamp_ms: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InputDisposition {
    IgnoredSynthetic,
    BelowThreshold,
    TriggeredStop(StopReason),
}

/// Ordem auditável de etapas executadas na parada centralizada.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RevocationStep {
    InputAuthorizedRevoked,
    QueuesDrained,
    HeldInputsReleased,
    CaptureAndAdapterCancelled,
    RemoteAndToolsPaused,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StopError {
    InputRevoked,
    #[allow(dead_code)]
    CannotResume(ControlState),
    #[allow(dead_code)]
    ReReadOrRevalidationRequired,
    GlobalPauseActive,
}

#[derive(Debug)]
struct StopInner {
    state: ControlState,
    stop_reason: Option<StopReason>,
    stopped_at_ms: Option<u64>,
    last_effect_before_stop_ms: Option<u64>,
    queued_actions: Vec<String>,
    held_inputs: Vec<String>,
    capture_active: bool,
    adapter_active: bool,
    revocation_order: Vec<RevocationStep>,
    effects_after_stop: usize,
    late_events_ignored: usize,
}

/// Controlador centralizado de parada por sessão (AV9.2 e AV9.8).
///
/// Garante que `input_authorized` seja revogado atomicamente **antes** de
/// drenar filas, soltar entradas retidas, encerrar captura e isolar adaptador.
pub struct SessionStopController {
    #[allow(dead_code)]
    pub session_id: u64,
    input_authorized: AtomicBool,
    remote_and_tools_paused: AtomicBool,
    mouse_threshold_px: i32,
    inner: Mutex<StopInner>,
}

impl SessionStopController {
    pub fn new(session_id: u64, mouse_threshold_px: i32) -> Self {
        Self {
            session_id,
            input_authorized: AtomicBool::new(false),
            remote_and_tools_paused: AtomicBool::new(false),
            mouse_threshold_px: mouse_threshold_px.max(0),
            inner: Mutex::new(StopInner {
                state: ControlState::Listening,
                stop_reason: None,
                stopped_at_ms: None,
                last_effect_before_stop_ms: None,
                queued_actions: Vec::new(),
                held_inputs: Vec::new(),
                capture_active: false,
                adapter_active: false,
                revocation_order: Vec::new(),
                effects_after_stop: 0,
                late_events_ignored: 0,
            }),
        }
    }

    fn lock_inner(&self) -> std::sync::MutexGuard<'_, StopInner> {
        self.inner.lock().unwrap_or_else(PoisonError::into_inner)
    }

    #[allow(dead_code)]
    pub fn set_state(&self, state: ControlState) {
        let mut inner = self.lock_inner();
        inner.state = state;
    }

    /// Inicia a fase de execução autorizando entrada local para esta sessão.
    pub fn authorize_execution(&self) -> Result<(), StopError> {
        if self.remote_and_tools_paused.load(Ordering::SeqCst) {
            return Err(StopError::GlobalPauseActive);
        }
        let mut inner = self.lock_inner();
        inner.state = ControlState::Executing;
        inner.stop_reason = None;
        inner.stopped_at_ms = None;
        inner.revocation_order.clear();
        inner.effects_after_stop = 0;
        self.input_authorized.store(true, Ordering::SeqCst);
        Ok(())
    }

    pub fn set_capture_and_adapter_active(&self, capture: bool, adapter: bool) {
        let mut inner = self.lock_inner();
        inner.capture_active = capture;
        inner.adapter_active = adapter;
    }

    #[allow(dead_code)]
    pub fn enqueue_action(&self, action_id: impl Into<String>) -> Result<(), StopError> {
        if !self.input_authorized.load(Ordering::SeqCst) {
            let mut inner = self.lock_inner();
            inner.late_events_ignored += 1;
            return Err(StopError::InputRevoked);
        }
        let mut inner = self.lock_inner();
        if !self.input_authorized.load(Ordering::SeqCst) || inner.stopped_at_ms.is_some() {
            inner.late_events_ignored += 1;
            return Err(StopError::InputRevoked);
        }
        inner.queued_actions.push(action_id.into());
        Ok(())
    }

    #[allow(dead_code)]
    pub fn mark_held_input(&self, input: impl Into<String>) {
        if self.input_authorized.load(Ordering::SeqCst) {
            let mut inner = self.lock_inner();
            if self.input_authorized.load(Ordering::SeqCst) {
                inner.held_inputs.push(input.into());
            }
        }
    }

    /// Dispara a parada centralizada:
    /// 1) revoga `input_authorized = false` **antes** de qualquer dreno de fila;
    /// 2) drena fila pendente, solta teclas/botões, desativa captura/adaptador;
    /// 3) em `GlobalPause`, corta ferramentas e pedidos remotos.
    ///
    /// As transições de estado são monotônicas (`Cancelled` nunca regride para
    /// `Paused`) e o registro de `revocation_order` é idempotente em chamadas
    /// repetidas, mantendo a limpeza defensiva em todas elas.
    pub fn stop(&self, reason: StopReason, now_ms: u64) {
        fn record_revocation_step(order: &mut Vec<RevocationStep>, step: RevocationStep) {
            if !order.contains(&step) {
                order.push(step);
            }
        }

        // Ordem estrita: revogação atômica antes de adquirir mutex ou drenar filas.
        self.input_authorized.store(false, Ordering::SeqCst);
        if reason == StopReason::GlobalPause {
            self.remote_and_tools_paused.store(true, Ordering::SeqCst);
        }

        let mut inner = self.lock_inner();
        record_revocation_step(
            &mut inner.revocation_order,
            RevocationStep::InputAuthorizedRevoked,
        );
        inner.queued_actions.clear();
        record_revocation_step(&mut inner.revocation_order, RevocationStep::QueuesDrained);
        inner.held_inputs.clear();
        record_revocation_step(
            &mut inner.revocation_order,
            RevocationStep::HeldInputsReleased,
        );
        inner.capture_active = false;
        inner.adapter_active = false;
        record_revocation_step(
            &mut inner.revocation_order,
            RevocationStep::CaptureAndAdapterCancelled,
        );
        if reason == StopReason::GlobalPause {
            record_revocation_step(
                &mut inner.revocation_order,
                RevocationStep::RemoteAndToolsPaused,
            );
        }

        if inner.stopped_at_ms.is_none() {
            inner.stopped_at_ms = Some(now_ms);
            inner.stop_reason = Some(reason);
        }
        let next_state = match reason {
            StopReason::PhysicalMouse | StopReason::PhysicalKey | StopReason::GlobalPause => {
                ControlState::Paused
            }
            StopReason::SingleEsc
            | StopReason::StopButton
            | StopReason::VoiceStop
            | StopReason::TargetLost => ControlState::Cancelled,
        };
        if inner.state != ControlState::Cancelled || next_state == ControlState::Cancelled {
            inner.state = next_state;
        }
    }

    /// Processa entrada observada distinguindo evento sintético do físico.
    pub fn handle_input_event(&self, event: InputEvent) -> InputDisposition {
        if event.is_synthetic {
            return InputDisposition::IgnoredSynthetic;
        }
        match event.kind {
            InputEventKind::EscapeKey => {
                self.stop(StopReason::SingleEsc, event.timestamp_ms);
                InputDisposition::TriggeredStop(StopReason::SingleEsc)
            }
            InputEventKind::KeyPress => {
                self.stop(StopReason::PhysicalKey, event.timestamp_ms);
                InputDisposition::TriggeredStop(StopReason::PhysicalKey)
            }
            InputEventKind::MouseButton => {
                self.stop(StopReason::PhysicalMouse, event.timestamp_ms);
                InputDisposition::TriggeredStop(StopReason::PhysicalMouse)
            }
            InputEventKind::MouseMove => {
                if event.delta_px.abs() > self.mouse_threshold_px {
                    self.stop(StopReason::PhysicalMouse, event.timestamp_ms);
                    InputDisposition::TriggeredStop(StopReason::PhysicalMouse)
                } else {
                    InputDisposition::BelowThreshold
                }
            }
        }
    }

    /// Portão de despacho de efeito: garante zero efeitos após revogação.
    pub fn try_dispatch_effect(&self, effect_timestamp_ms: u64) -> Result<(), StopError> {
        if !self.input_authorized.load(Ordering::SeqCst) {
            let mut inner = self.lock_inner();
            inner.late_events_ignored += 1;
            return Err(StopError::InputRevoked);
        }
        let mut inner = self.lock_inner();
        if !self.input_authorized.load(Ordering::SeqCst) || inner.stopped_at_ms.is_some() {
            inner.late_events_ignored += 1;
            return Err(StopError::InputRevoked);
        }
        inner.last_effect_before_stop_ms = Some(effect_timestamp_ms);
        Ok(())
    }

    /// Registra evento tardio de processo/adaptador após cancelamento sem agir.
    pub fn ignore_late_event(&self) {
        let mut inner = self.lock_inner();
        inner.late_events_ignored += 1;
    }

    /// Retomada após pausa física só ocorre com nova leitura e revalidação de vínculo.
    #[allow(dead_code)]
    pub fn resume(
        &self,
        re_read_ok: bool,
        binding_revalidated: bool,
    ) -> Result<ControlState, StopError> {
        if self.remote_and_tools_paused.load(Ordering::SeqCst) {
            return Err(StopError::GlobalPauseActive);
        }
        let mut inner = self.lock_inner();
        if inner.state != ControlState::Paused {
            return Err(StopError::CannotResume(inner.state));
        }
        if !re_read_ok || !binding_revalidated {
            return Err(StopError::ReReadOrRevalidationRequired);
        }
        inner.state = ControlState::Executing;
        inner.stop_reason = None;
        inner.stopped_at_ms = None;
        inner.revocation_order.clear();
        self.input_authorized.store(true, Ordering::SeqCst);
        Ok(ControlState::Executing)
    }

    #[allow(dead_code)]
    pub fn clear_global_pause(&self) {
        self.remote_and_tools_paused.store(false, Ordering::SeqCst);
    }

    pub fn is_input_authorized(&self) -> bool {
        self.input_authorized.load(Ordering::SeqCst)
    }

    #[allow(dead_code)]
    pub fn are_remote_and_tools_paused(&self) -> bool {
        self.remote_and_tools_paused.load(Ordering::SeqCst)
    }

    #[allow(dead_code)]
    pub fn state(&self) -> ControlState {
        self.lock_inner().state
    }

    pub fn stop_reason(&self) -> Option<StopReason> {
        self.lock_inner().stop_reason
    }

    #[allow(dead_code)]
    pub fn stopped_at_ms(&self) -> Option<u64> {
        self.lock_inner().stopped_at_ms
    }

    #[allow(dead_code)]
    pub fn last_effect_before_stop_ms(&self) -> Option<u64> {
        self.lock_inner().last_effect_before_stop_ms
    }

    #[allow(dead_code)]
    pub fn latency_to_stop_ms(&self) -> Option<u64> {
        let inner = self.lock_inner();
        match (inner.last_effect_before_stop_ms, inner.stopped_at_ms) {
            (Some(last), Some(stopped)) => Some(stopped.saturating_sub(last)),
            _ => None,
        }
    }

    #[allow(dead_code)]
    pub fn effects_after_stop(&self) -> usize {
        self.lock_inner().effects_after_stop
    }

    #[allow(dead_code)]
    pub fn late_events_ignored(&self) -> usize {
        self.lock_inner().late_events_ignored
    }

    #[allow(dead_code)]
    pub fn queued_len(&self) -> usize {
        self.lock_inner().queued_actions.len()
    }

    #[allow(dead_code)]
    pub fn held_inputs_len(&self) -> usize {
        self.lock_inner().held_inputs.len()
    }

    #[allow(dead_code)]
    pub fn is_capture_active(&self) -> bool {
        self.lock_inner().capture_active
    }

    #[allow(dead_code)]
    pub fn is_adapter_active(&self) -> bool {
        self.lock_inner().adapter_active
    }

    #[allow(dead_code)]
    pub fn revocation_order(&self) -> Vec<RevocationStep> {
        self.lock_inner().revocation_order.clone()
    }
}

// ── AV9.3: Regras fixas de segurança ─────────────────────────────────────────

/// Origem de uma tentativa de aprovação de ação/plano.
#[allow(dead_code)]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum ApprovalSource {
    LocalClick,
    Voice,
    Automation,
    Mcp,
}

/// Confirmação local nunca pode vir de voz, automação ou MCP (AV9.3).
#[allow(dead_code)]
pub fn is_valid_approval_source(src: ApprovalSource) -> bool {
    matches!(src, ApprovalSource::LocalClick)
}

/// Comandos de shell nunca são produzidos nem permitidos por esta camada (AV9.3).
#[allow(dead_code)]
pub const fn is_shell_command_allowed() -> bool {
    false
}

/// Verifica bloqueios fixos (campo de senha, transação, credenciais, UAC, administrador).
#[allow(dead_code)]
pub fn check_sensitive_block(
    app: &str,
    title: &str,
    is_elevated: bool,
    is_password_field: bool,
    is_transaction: bool,
) -> Option<&'static str> {
    if is_password_field {
        return Some("campo de senha bloqueado; o Lumen nunca interage com senhas");
    }
    if is_transaction {
        return Some("transação ou pagamento bloqueado por regra fixa");
    }
    bloqueio::janela_bloqueada(app, title, is_elevated).map(bloqueio::Bloqueio::motivo)
}

// ── AV9.4: Escopo de captura e controle ──────────────────────────────────────

#[allow(dead_code)]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum PermissionKind {
    Observe,
    Act,
}

/// Escopo autorizado de captura visual (AV9.4).
#[allow(dead_code)]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum CaptureScope {
    LumenOnly,
    Window(WindowBinding),
    App(u32),
    AuthorizedTab(String),
    FullScreenWithConsent,
}

/// Verifica se o escopo pode capturar quadros.
///
/// Nunca amplia automaticamente para `FullScreenWithConsent` e exige
/// consentimento explícito para qualquer captura fora da UI do próprio Lumen.
#[allow(dead_code)]
pub fn can_capture_scope(scope: &CaptureScope, explicit_consent: bool) -> bool {
    match scope {
        CaptureScope::LumenOnly => true,
        CaptureScope::Window(binding) => explicit_consent && binding.is_valid(),
        CaptureScope::App(pid) => explicit_consent && *pid > 0,
        CaptureScope::AuthorizedTab(tab) => explicit_consent && !tab.trim().is_empty(),
        CaptureScope::FullScreenWithConsent => explicit_consent,
    }
}

#[allow(dead_code)]
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CaptureContext {
    pub current_window: Option<WindowBinding>,
    pub private_window_overlapping: bool,
    pub ambiguous_target: bool,
    pub panel_hidden: bool,
    pub destination_shown: bool,
    pub persist_frames: bool,
}

#[allow(dead_code)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CaptureDeniedReason {
    MissingConsentOrInvalidScope,
    PrivateWindowOverlapping,
    AmbiguousTargetNeverWidens,
    WindowBindingMismatch,
    PanelMustBeHidden,
    DestinationMustBeShown,
    FramePersistenceForbidden,
}

/// Valida toda a política de captura da AV9.4 sem ampliar escopo nem guardar quadros.
#[allow(dead_code)]
pub fn validate_capture_request(
    scope: &CaptureScope,
    explicit_consent: bool,
    ctx: &CaptureContext,
) -> Result<(), CaptureDeniedReason> {
    if !can_capture_scope(scope, explicit_consent) {
        return Err(CaptureDeniedReason::MissingConsentOrInvalidScope);
    }
    if ctx.persist_frames {
        return Err(CaptureDeniedReason::FramePersistenceForbidden);
    }
    if ctx.private_window_overlapping {
        return Err(CaptureDeniedReason::PrivateWindowOverlapping);
    }
    if ctx.ambiguous_target {
        return Err(CaptureDeniedReason::AmbiguousTargetNeverWidens);
    }
    if let CaptureScope::Window(expected) = scope {
        if ctx.current_window.as_ref() != Some(expected) {
            return Err(CaptureDeniedReason::WindowBindingMismatch);
        }
    }
    if !matches!(scope, CaptureScope::LumenOnly) {
        if !ctx.panel_hidden {
            return Err(CaptureDeniedReason::PanelMustBeHidden);
        }
        if !ctx.destination_shown {
            return Err(CaptureDeniedReason::DestinationMustBeShown);
        }
    }
    Ok(())
}

/// Permissão de observar nunca concede permissão de agir (AV9.4).
#[allow(dead_code)]
pub fn can_perform_action(granted: PermissionKind) -> bool {
    matches!(granted, PermissionKind::Act)
}

// ── AV9.5: Execução em segundo plano ─────────────────────────────────────────

#[allow(dead_code)]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum ActionChannel {
    /// API nativa ou UI Automation dirigido ao controle vinculado (não toma foco).
    TargetedApiOrUia,
    /// Exige primeiro plano, atalho global ou ponteiro real.
    ForegroundOrGlobalInput,
}

#[allow(dead_code)]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum BackgroundActionCheck {
    AllowedInBackground {
        preserves_external_focus: bool,
    },
    RequiresForeground {
        reason: String,
        requires_click_to_switch_mode: bool,
    },
}

/// Verifica antes da entrada se a ação pode rodar em segundo plano sem roubar
/// o foco externo. Se exigir primeiro plano, pausa antes de enviar tecla
/// global ou mover o ponteiro e oferece troca de modo por clique.
#[allow(dead_code)]
pub fn check_background_action(
    action_supports_background: bool,
    channel: ActionChannel,
    external_focus: Option<&WindowBinding>,
    target: &WindowBinding,
) -> BackgroundActionCheck {
    if !action_supports_background || channel == ActionChannel::ForegroundOrGlobalInput {
        let reason = if external_focus.is_some_and(|f| f != target) {
            "o aplicativo alvo exige primeiro plano enquanto o usuário digita em outra janela"
        } else {
            "a ação ou atalho exige primeiro plano e não pode rodar em segundo plano"
        };
        return BackgroundActionCheck::RequiresForeground {
            reason: reason.to_string(),
            requires_click_to_switch_mode: true,
        };
    }
    BackgroundActionCheck::AllowedInBackground {
        preserves_external_focus: true,
    }
}

#[allow(dead_code)]
pub fn is_external_focus_preserved(before: &WindowBinding, after: &WindowBinding) -> bool {
    before == after
}

// ── AV9.6: Indicador do próximo alvo ─────────────────────────────────────────

#[allow(dead_code)]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

#[allow(dead_code)]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TargetIndicator {
    pub label: String,
    pub verb: String,
    pub step_index: usize,
    pub total_steps: usize,
    pub rect: Rect,
    pub excluded_from_capture: bool,
}

#[allow(dead_code)]
impl TargetIndicator {
    pub fn new(
        label: impl Into<String>,
        verb: impl Into<String>,
        step_index: usize,
        total_steps: usize,
        rect: Rect,
    ) -> Self {
        Self {
            label: label.into(),
            verb: verb.into(),
            step_index,
            total_steps,
            rect,
            excluded_from_capture: true,
        }
    }

    pub fn accessible_text(&self) -> String {
        format!(
            "{} {} ({} de {})",
            self.verb,
            self.label,
            self.step_index + 1,
            self.total_steps
        )
    }

    pub fn should_hide(state: ControlState, target_present: bool) -> bool {
        !target_present
            || matches!(
                state,
                ControlState::Paused
                    | ControlState::Cancelled
                    | ControlState::Verified
                    | ControlState::Failed
                    | ControlState::Inconclusive
            )
    }
}

#[allow(dead_code)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IndicatorInvalidation {
    TargetLost,
    TargetMovedRequiresReRead { initial: Rect, current: Rect },
    MustBeExcludedFromCapture,
}

/// Valida se o retângulo do alvo permanece na mesma posição; qualquer mudança
/// invalida o indicador e exige nova leitura antes do clique (AV9.6).
#[allow(dead_code)]
pub fn validate_indicator_rect(
    initial: &Rect,
    current: &Rect,
) -> Result<(), IndicatorInvalidation> {
    if current.width == 0 || current.height == 0 {
        return Err(IndicatorInvalidation::TargetLost);
    }
    if initial != current {
        return Err(IndicatorInvalidation::TargetMovedRequiresReRead {
            initial: *initial,
            current: *current,
        });
    }
    Ok(())
}

/// Garante que o indicador nunca vaze no quadro enviado à visão (AV9.6).
#[allow(dead_code)]
pub fn validate_indicator_capture_exclusion(
    indicator: &TargetIndicator,
) -> Result<(), IndicatorInvalidation> {
    if indicator.excluded_from_capture {
        Ok(())
    } else {
        Err(IndicatorInvalidation::MustBeExcludedFromCapture)
    }
}

// ── AV9.7: Verificação independente ──────────────────────────────────────────

#[allow(dead_code)]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum PostConditionOutcome {
    Verified,
    Cancelled,
    Failed,
    Inconclusive,
}

#[allow(dead_code)]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExpectedPostCondition {
    pub target: WindowBinding,
    pub expected_value: String,
}

#[allow(dead_code)]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ObservedPostCondition {
    pub target: WindowBinding,
    pub observed_value: Option<String>,
    pub unchanged_from_before: bool,
}

/// Verificação independente da pós-condição pelo Lumen (AV9.7).
///
/// - Cancelamento (`was_cancelled == true`) sempre retorna `Cancelled`, mesmo
///   com `exit_code == Some(0)` ou retorno atrasado.
/// - Ausência de erro ou `exit_code == Some(0)` **sem** evidência observada no
///   alvo correto (ou com estado inalterado, como botão sem efeito) retorna
///   `Inconclusive`, nunca `Verified`.
#[allow(dead_code)]
pub fn verify_effect(
    expected: &ExpectedPostCondition,
    observed_after: Option<&ObservedPostCondition>,
    exit_code: Option<i32>,
    was_cancelled: bool,
) -> PostConditionOutcome {
    if was_cancelled {
        return PostConditionOutcome::Cancelled;
    }
    if exit_code.is_some_and(|code| code != 0) {
        return PostConditionOutcome::Failed;
    }
    let Some(obs) = observed_after else {
        return PostConditionOutcome::Inconclusive;
    };
    if obs.target != expected.target {
        return PostConditionOutcome::Inconclusive;
    }
    if obs.unchanged_from_before {
        return PostConditionOutcome::Inconclusive;
    }
    match obs.observed_value.as_deref() {
        Some(val) if val == expected.expected_value => PostConditionOutcome::Verified,
        Some(_) => PostConditionOutcome::Failed,
        None => PostConditionOutcome::Inconclusive,
    }
}

// ── AV9.9: Recuperação sem duplicação ────────────────────────────────────────

#[allow(dead_code)]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct OperationAttempt {
    pub op_id: String,
    pub attempt: u32,
    pub effect_observed: Option<bool>,
    pub safe_to_retry_read_only: bool,
}

#[allow(dead_code)]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum RecoveryPlan {
    ReconciledAlreadyExists,
    RetryReadOnly,
    RetryEffectOnce,
    RequireManualReview,
}

/// Planeja recuperação sem duplicar efeitos colaterais (AV9.9).
///
/// - Se `effect_observed == Some(true)`: reconcilia como já existente.
/// - Se `effect_observed == None` (incerto): nunca repete criação/efeito; exige revisão manual.
/// - Se `effect_observed == Some(false)` (comprovadamente ausente) com alvo
///   revalidado e dentro do limite de tentativas: permite somente leitura segura
///   ou uma única reexecução autorizada.
#[allow(dead_code)]
pub fn plan_recovery(attempt: &OperationAttempt, target_rechecked: bool) -> RecoveryPlan {
    match attempt.effect_observed {
        Some(true) => RecoveryPlan::ReconciledAlreadyExists,
        None => RecoveryPlan::RequireManualReview,
        Some(false) => {
            if !target_rechecked || attempt.attempt >= MAX_RECOVERY_ATTEMPTS {
                RecoveryPlan::RequireManualReview
            } else if attempt.safe_to_retry_read_only {
                RecoveryPlan::RetryReadOnly
            } else {
                RecoveryPlan::RetryEffectOnce
            }
        }
    }
}

// ── Testes unitários (adaptados de control_suite e verify_suite) ─────────────

#[cfg(test)]
mod tests {
    use super::*;

    fn binding(pid: u32, start_time_ms: u64, hwnd: u64) -> WindowBinding {
        WindowBinding {
            pid,
            start_time_ms,
            hwnd,
        }
    }

    fn valid_plan(target: WindowBinding, steps_planned: usize) -> PlanBinding {
        PlanBinding {
            turn_id: 7,
            target,
            observation_id: 42,
            expires_at_ms: 10_000,
            steps_planned,
        }
    }

    // ── AV9.1 (control_suite) ────────────────────────────────────────────────

    #[test]
    fn av9_1_recusa_plano_com_mais_de_oito_passos() {
        let tgt = binding(1001, 50_000, 0xAA01);
        let plan_8 = valid_plan(tgt, MAX_STEPS_PER_APPROVAL);
        assert_eq!(validate_step_binding(&plan_8, &tgt, 42, 5_000, 7), Ok(()));

        let plan_9 = valid_plan(tgt, MAX_STEPS_PER_APPROVAL + 1);
        assert_eq!(
            validate_step_binding(&plan_9, &tgt, 42, 5_000, 0),
            Err(BindingError::TooManySteps { planned: 9, max: 8 })
        );
    }

    #[test]
    fn av9_1_recusa_troca_de_pid_start_time_ou_hwnd_mesmo_com_mesmo_titulo() {
        #[derive(Clone)]
        struct FakeWindow {
            title: &'static str,
            binding: WindowBinding,
        }

        let original = FakeWindow {
            title: "Bloco de Notas - Sem título",
            binding: binding(1001, 50_000, 0xAA01),
        };
        let same_title_new_pid = FakeWindow {
            title: "Bloco de Notas - Sem título",
            binding: binding(2002, 50_000, 0xAA01),
        };
        let same_title_restarted = FakeWindow {
            title: "Bloco de Notas - Sem título",
            binding: binding(1001, 60_000, 0xAA01),
        };
        let same_title_new_hwnd = FakeWindow {
            title: "Bloco de Notas - Sem título",
            binding: binding(1001, 50_000, 0xBB02),
        };

        assert_eq!(original.title, same_title_new_pid.title);
        let plan = valid_plan(original.binding, 3);

        for swapped in [
            same_title_new_pid,
            same_title_restarted,
            same_title_new_hwnd,
        ] {
            assert!(matches!(
                validate_step_binding(&plan, &swapped.binding, 42, 5_000, 0),
                Err(BindingError::TargetChanged { .. })
            ));
        }
    }

    #[test]
    fn av9_1_recusa_observacao_vencida_e_prazo_expirado() {
        let tgt = binding(1001, 50_000, 0xAA01);
        let plan = valid_plan(tgt, 2);

        assert_eq!(
            validate_step_binding(&plan, &tgt, 43, 5_000, 0),
            Err(BindingError::StaleObservation {
                expected_obs_id: 42,
                current_obs_id: 43,
            })
        );
        assert_eq!(
            validate_step_binding(&plan, &tgt, 42, 10_000, 0),
            Err(BindingError::PlanExpired {
                expires_at_ms: 10_000,
                now_ms: 10_000,
            })
        );
    }

    // ── AV9.2 e AV9.8 (control_suite) ────────────────────────────────────────

    #[test]
    fn av9_2_distingue_movimento_fisico_de_sintetico_e_exige_revalidacao() {
        let ctrl = SessionStopController::new(1, DEFAULT_MOUSE_THRESHOLD_PX);
        assert_eq!(ctrl.session_id, 1);
        assert_eq!(ctrl.state(), ControlState::Listening);
        assert_eq!(ctrl.state().label_pt(), "Ouvindo");
        ctrl.set_state(ControlState::Planning);
        assert_eq!(ctrl.state().label_pt(), "Planejando");
        ctrl.authorize_execution().unwrap();
        assert_eq!(ctrl.state().label_pt(), "Executando");
        ctrl.try_dispatch_effect(1_000).unwrap();

        // Entrada sintética do próprio adaptador nunca dispara pausa.
        let synth = InputEvent {
            kind: InputEventKind::MouseMove,
            is_synthetic: true,
            delta_px: 120,
            timestamp_ms: 1_050,
        };
        assert_eq!(
            ctrl.handle_input_event(synth),
            InputDisposition::IgnoredSynthetic
        );
        assert!(ctrl.is_input_authorized());
        assert_eq!(ctrl.state(), ControlState::Executing);

        // Micro-tremor físico abaixo do limiar não pausa.
        let jitter = InputEvent {
            kind: InputEventKind::MouseMove,
            is_synthetic: false,
            delta_px: 4,
            timestamp_ms: 1_080,
        };
        assert_eq!(
            ctrl.handle_input_event(jitter),
            InputDisposition::BelowThreshold
        );
        assert!(ctrl.is_input_authorized());

        // Movimento físico acima do limiar pausa, revoga entrada e mede latência.
        let physical = InputEvent {
            kind: InputEventKind::MouseMove,
            is_synthetic: false,
            delta_px: 25,
            timestamp_ms: 1_120,
        };
        assert_eq!(
            ctrl.handle_input_event(physical),
            InputDisposition::TriggeredStop(StopReason::PhysicalMouse)
        );
        assert!(!ctrl.is_input_authorized());
        assert_eq!(ctrl.state(), ControlState::Paused);
        assert_eq!(ctrl.stopped_at_ms(), Some(1_120));
        assert_eq!(ctrl.last_effect_before_stop_ms(), Some(1_000));
        assert_eq!(ctrl.latency_to_stop_ms(), Some(120));

        // Retomar sem reler ou sem revalidar vínculo é recusado.
        assert_eq!(
            ctrl.resume(false, true),
            Err(StopError::ReReadOrRevalidationRequired)
        );
        assert_eq!(
            ctrl.resume(true, false),
            Err(StopError::ReReadOrRevalidationRequired)
        );
        assert_eq!(ctrl.resume(true, true), Ok(ControlState::Executing));
        assert!(ctrl.is_input_authorized());
    }

    #[test]
    fn av9_8_revoga_input_antes_de_drenar_filas_e_garante_zero_efeitos_apos_parada() {
        let ctrl = SessionStopController::new(9, DEFAULT_MOUSE_THRESHOLD_PX);
        ctrl.authorize_execution().unwrap();
        ctrl.set_capture_and_adapter_active(true, true);
        ctrl.enqueue_action("step-1").unwrap();
        ctrl.enqueue_action("step-2").unwrap();
        ctrl.mark_held_input("Ctrl");
        ctrl.try_dispatch_effect(2_000).unwrap();

        ctrl.stop(StopReason::SingleEsc, 2_015);

        assert!(!ctrl.is_input_authorized());
        assert_eq!(ctrl.state(), ControlState::Cancelled);
        assert_eq!(ctrl.stop_reason(), Some(StopReason::SingleEsc));
        assert_eq!(ctrl.queued_len(), 0);
        assert_eq!(ctrl.held_inputs_len(), 0);
        assert!(!ctrl.is_capture_active());
        assert!(!ctrl.is_adapter_active());

        // Revogação deve acontecer estritamente antes do dreno da fila.
        let order = ctrl.revocation_order();
        assert_eq!(order[0], RevocationStep::InputAuthorizedRevoked);
        assert_eq!(order[1], RevocationStep::QueuesDrained);
        assert_eq!(order[2], RevocationStep::HeldInputsReleased);
        assert_eq!(order[3], RevocationStep::CaptureAndAdapterCancelled);

        // Qualquer despacho ou enfileiramento tardio após revogação é bloqueado.
        assert_eq!(
            ctrl.try_dispatch_effect(2_020),
            Err(StopError::InputRevoked)
        );
        assert_eq!(ctrl.enqueue_action("step-3"), Err(StopError::InputRevoked));
        ctrl.ignore_late_event();
        assert_eq!(ctrl.effects_after_stop(), 0);
        assert_eq!(ctrl.late_events_ignored(), 3);
        assert_eq!(ctrl.last_effect_before_stop_ms(), Some(2_000));
    }

    #[test]
    fn av9_8_pausa_geral_corta_ferramentas_e_pedidos_remotos() {
        let ctrl = SessionStopController::new(10, DEFAULT_MOUSE_THRESHOLD_PX);
        ctrl.authorize_execution().unwrap();
        ctrl.stop(StopReason::GlobalPause, 3_000);

        assert!(!ctrl.is_input_authorized());
        assert!(ctrl.are_remote_and_tools_paused());
        assert_eq!(ctrl.state(), ControlState::Paused);
        assert_eq!(ctrl.resume(true, true), Err(StopError::GlobalPauseActive));

        ctrl.clear_global_pause();
        assert_eq!(ctrl.resume(true, true), Ok(ControlState::Executing));
    }

    #[test]
    fn av9_8_cancelado_nao_regride_para_pausado_e_revogacao_e_idempotente() {
        let ctrl = SessionStopController::new(101, DEFAULT_MOUSE_THRESHOLD_PX);
        ctrl.authorize_execution().unwrap();
        ctrl.set_capture_and_adapter_active(true, true);

        ctrl.stop(StopReason::SingleEsc, 4_000);
        assert_eq!(ctrl.state(), ControlState::Cancelled);
        assert_eq!(
            ctrl.revocation_order(),
            vec![
                RevocationStep::InputAuthorizedRevoked,
                RevocationStep::QueuesDrained,
                RevocationStep::HeldInputsReleased,
                RevocationStep::CaptureAndAdapterCancelled,
            ]
        );

        // Movimento físico ou tecla após cancelamento não pode rebaixar Cancelled -> Paused
        // nem duplicar etapas em `revocation_order`, mantendo a limpeza defensiva.
        ctrl.set_capture_and_adapter_active(true, true);
        ctrl.stop(StopReason::PhysicalMouse, 4_010);
        assert_eq!(ctrl.state(), ControlState::Cancelled);
        assert!(!ctrl.is_capture_active());
        assert!(!ctrl.is_adapter_active());
        assert_eq!(ctrl.revocation_order().len(), 4);

        ctrl.stop(StopReason::PhysicalKey, 4_020);
        assert_eq!(ctrl.state(), ControlState::Cancelled);
        assert_eq!(ctrl.revocation_order().len(), 4);

        // Pausa geral após cancelamento ativa corte remoto/ferramentas sem rebaixar o estado.
        ctrl.stop(StopReason::GlobalPause, 4_030);
        assert_eq!(ctrl.state(), ControlState::Cancelled);
        assert!(ctrl.are_remote_and_tools_paused());
        assert_eq!(
            ctrl.revocation_order(),
            vec![
                RevocationStep::InputAuthorizedRevoked,
                RevocationStep::QueuesDrained,
                RevocationStep::HeldInputsReleased,
                RevocationStep::CaptureAndAdapterCancelled,
                RevocationStep::RemoteAndToolsPaused,
            ]
        );

        // Segunda chamada de GlobalPause não duplica RemoteAndToolsPaused.
        ctrl.stop(StopReason::GlobalPause, 4_040);
        assert_eq!(ctrl.state(), ControlState::Cancelled);
        assert_eq!(ctrl.revocation_order().len(), 5);

        assert_eq!(ctrl.resume(true, true), Err(StopError::GlobalPauseActive));
        ctrl.clear_global_pause();
        assert_eq!(
            ctrl.resume(true, true),
            Err(StopError::CannotResume(ControlState::Cancelled))
        );
    }

    #[test]
    fn av9_8_pausa_escala_para_cancelado_e_pausas_repetidas_nao_duplicam_revogacao() {
        // PhysicalMouse -> SingleEsc escala Paused -> Cancelled sem duplicar etapas.
        let ctrl_escalate = SessionStopController::new(102, DEFAULT_MOUSE_THRESHOLD_PX);
        ctrl_escalate.authorize_execution().unwrap();
        ctrl_escalate.stop(StopReason::PhysicalMouse, 5_000);
        assert_eq!(ctrl_escalate.state(), ControlState::Paused);
        assert_eq!(ctrl_escalate.revocation_order().len(), 4);

        ctrl_escalate.stop(StopReason::SingleEsc, 5_050);
        assert_eq!(ctrl_escalate.state(), ControlState::Cancelled);
        assert_eq!(
            ctrl_escalate.revocation_order(),
            vec![
                RevocationStep::InputAuthorizedRevoked,
                RevocationStep::QueuesDrained,
                RevocationStep::HeldInputsReleased,
                RevocationStep::CaptureAndAdapterCancelled,
            ]
        );
        assert_eq!(
            ctrl_escalate.resume(true, true),
            Err(StopError::CannotResume(ControlState::Cancelled))
        );

        // PhysicalMouse repetido mantém Paused, executa limpeza defensiva e não duplica etapas.
        let ctrl_repeat = SessionStopController::new(103, DEFAULT_MOUSE_THRESHOLD_PX);
        ctrl_repeat.authorize_execution().unwrap();
        ctrl_repeat.stop(StopReason::PhysicalMouse, 6_000);
        ctrl_repeat.set_capture_and_adapter_active(true, true);
        ctrl_repeat.stop(StopReason::PhysicalMouse, 6_010);
        assert_eq!(ctrl_repeat.state(), ControlState::Paused);
        assert!(!ctrl_repeat.is_capture_active());
        assert!(!ctrl_repeat.is_adapter_active());
        assert_eq!(
            ctrl_repeat.revocation_order(),
            vec![
                RevocationStep::InputAuthorizedRevoked,
                RevocationStep::QueuesDrained,
                RevocationStep::HeldInputsReleased,
                RevocationStep::CaptureAndAdapterCancelled,
            ]
        );
        assert_eq!(ctrl_repeat.resume(true, true), Ok(ControlState::Executing));
    }

    // ── AV9.3 (control_suite) ────────────────────────────────────────────────

    #[test]
    fn av9_3_so_clique_local_aprova_e_shell_nunca_e_permitido() {
        assert!(is_valid_approval_source(ApprovalSource::LocalClick));
        assert!(!is_valid_approval_source(ApprovalSource::Voice));
        assert!(!is_valid_approval_source(ApprovalSource::Automation));
        assert!(!is_valid_approval_source(ApprovalSource::Mcp));
        assert!(!is_shell_command_allowed());

        assert!(check_sensitive_block("notepad", "Notas", false, true, false).is_some());
        assert!(check_sensitive_block("browser", "Checkout", false, false, true).is_some());
        assert!(check_sensitive_block("consent.exe", "UAC", false, false, false).is_some());
        assert!(check_sensitive_block("notepad", "Notas", false, false, false).is_none());
    }

    // ── AV9.4 (control_suite) ────────────────────────────────────────────────

    #[test]
    fn av9_4_escopo_nao_amplia_e_nega_sobreposicao_privada() {
        let win = binding(300, 1_000, 0xCC01);

        assert!(can_capture_scope(&CaptureScope::LumenOnly, false));
        assert!(!can_capture_scope(&CaptureScope::Window(win), false));
        assert!(!can_capture_scope(
            &CaptureScope::FullScreenWithConsent,
            false
        ));
        assert!(can_capture_scope(
            &CaptureScope::FullScreenWithConsent,
            true
        ));
        assert!(!can_capture_scope(
            &CaptureScope::AuthorizedTab("   ".into()),
            true
        ));
        assert!(can_capture_scope(
            &CaptureScope::AuthorizedTab("tab-1".into()),
            true
        ));

        let ctx_ok = CaptureContext {
            current_window: Some(win),
            private_window_overlapping: false,
            ambiguous_target: false,
            panel_hidden: true,
            destination_shown: true,
            persist_frames: false,
        };
        assert_eq!(
            validate_capture_request(&CaptureScope::Window(win), true, &ctx_ok),
            Ok(())
        );

        let mut ctx_private = ctx_ok.clone();
        ctx_private.private_window_overlapping = true;
        assert_eq!(
            validate_capture_request(&CaptureScope::Window(win), true, &ctx_private),
            Err(CaptureDeniedReason::PrivateWindowOverlapping)
        );

        let mut ctx_ambiguous = ctx_ok.clone();
        ctx_ambiguous.ambiguous_target = true;
        assert_eq!(
            validate_capture_request(&CaptureScope::Window(win), true, &ctx_ambiguous),
            Err(CaptureDeniedReason::AmbiguousTargetNeverWidens)
        );

        let mut ctx_persist = ctx_ok;
        ctx_persist.persist_frames = true;
        assert_eq!(
            validate_capture_request(&CaptureScope::Window(win), true, &ctx_persist),
            Err(CaptureDeniedReason::FramePersistenceForbidden)
        );

        assert!(!can_perform_action(PermissionKind::Observe));
        assert!(can_perform_action(PermissionKind::Act));
    }

    // ── AV9.5 (control_suite) ────────────────────────────────────────────────

    #[test]
    fn av9_5_segundo_plano_preserva_foco_e_pausa_quando_exige_primeiro_plano() {
        let win_a = binding(100, 1_000, 0xA001);
        let win_b = binding(200, 1_000, 0xB001);

        let allowed =
            check_background_action(true, ActionChannel::TargetedApiOrUia, Some(&win_a), &win_b);
        assert_eq!(
            allowed,
            BackgroundActionCheck::AllowedInBackground {
                preserves_external_focus: true,
            }
        );
        assert!(is_external_focus_preserved(&win_a, &win_a));

        let foreground_needed = check_background_action(
            false,
            ActionChannel::ForegroundOrGlobalInput,
            Some(&win_a),
            &win_b,
        );
        assert!(matches!(
            foreground_needed,
            BackgroundActionCheck::RequiresForeground {
                requires_click_to_switch_mode: true,
                ..
            }
        ));
    }

    // ── AV9.6 (control_suite) ────────────────────────────────────────────────

    #[test]
    fn av9_6_indicador_movido_invalida_e_fica_excluido_da_captura() {
        let initial = Rect {
            x: 100,
            y: 200,
            width: 120,
            height: 36,
        };
        let moved = Rect {
            x: 140,
            y: 200,
            width: 120,
            height: 36,
        };
        let indicator = TargetIndicator::new("Abrir detalhes", "Clicar", 1, 3, initial);

        assert!(indicator.excluded_from_capture);
        assert_eq!(validate_indicator_capture_exclusion(&indicator), Ok(()));
        assert_eq!(
            indicator.accessible_text(),
            "Clicar Abrir detalhes (2 de 3)"
        );
        assert_eq!(validate_indicator_rect(&initial, &initial), Ok(()));
        assert_eq!(
            validate_indicator_rect(&initial, &moved),
            Err(IndicatorInvalidation::TargetMovedRequiresReRead {
                initial,
                current: moved,
            })
        );
        assert!(TargetIndicator::should_hide(ControlState::Paused, true));
        assert!(!TargetIndicator::should_hide(ControlState::Executing, true));
    }

    // ── AV9.7 (verify_suite) ─────────────────────────────────────────────────

    #[test]
    fn av9_7_verificacao_independente_nao_aceita_exit_zero_sem_evidencia() {
        let tgt = binding(500, 1_000, 0xD001);
        let expected = ExpectedPostCondition {
            target: tgt,
            expected_value: "Tarefa criada".into(),
        };

        // Botão sem efeito (exit 0, valor permaneceu igual) -> Inconclusive.
        let no_effect = ObservedPostCondition {
            target: tgt,
            observed_value: Some("Rascunho".into()),
            unchanged_from_before: true,
        };
        assert_eq!(
            verify_effect(&expected, Some(&no_effect), Some(0), false),
            PostConditionOutcome::Inconclusive
        );

        // Exit 0 sem observação independente -> Inconclusive (nunca Verified).
        assert_eq!(
            verify_effect(&expected, None, Some(0), false),
            PostConditionOutcome::Inconclusive
        );

        // Exit 0 após cancelamento (mesmo com retorno atrasado) -> Cancelled.
        let ok_obs = ObservedPostCondition {
            target: tgt,
            observed_value: Some("Tarefa criada".into()),
            unchanged_from_before: false,
        };
        assert_eq!(
            verify_effect(&expected, Some(&ok_obs), Some(0), true),
            PostConditionOutcome::Cancelled
        );

        // Pós-condição observada no alvo correto sem cancelamento -> Verified.
        assert_eq!(
            verify_effect(&expected, Some(&ok_obs), Some(0), false),
            PostConditionOutcome::Verified
        );
    }

    // ── AV9.9 (verify_suite) ─────────────────────────────────────────────────

    #[test]
    fn av9_9_perda_de_conexao_apos_efeito_nao_duplica_tarefa() {
        // Caso 1: conexão caiu após criar tarefa, leitura posterior achou 1 tarefa -> reconcilia.
        let reconciled = OperationAttempt {
            op_id: "create-task-1".into(),
            attempt: 1,
            effect_observed: Some(true),
            safe_to_retry_read_only: false,
        };
        assert_eq!(
            plan_recovery(&reconciled, true),
            RecoveryPlan::ReconciledAlreadyExists
        );

        // Caso 2: conexão caiu e leitura falhou (`effect_observed == None`) -> revisão manual, zero duplicação.
        let uncertain = OperationAttempt {
            op_id: "create-task-1".into(),
            attempt: 1,
            effect_observed: None,
            safe_to_retry_read_only: false,
        };
        assert_eq!(
            plan_recovery(&uncertain, true),
            RecoveryPlan::RequireManualReview
        );

        // Caso 3: efeito comprovadamente ausente e alvo revalidado -> permite uma tentativa.
        let absent = OperationAttempt {
            op_id: "create-task-1".into(),
            attempt: 1,
            effect_observed: Some(false),
            safe_to_retry_read_only: false,
        };
        assert_eq!(plan_recovery(&absent, true), RecoveryPlan::RetryEffectOnce);
        assert_eq!(
            plan_recovery(&absent, false),
            RecoveryPlan::RequireManualReview
        );

        // Caso 4: leitura segura pode repetir antes do limite; acima do limite exige revisão manual.
        let read_only = OperationAttempt {
            op_id: "read-tasks".into(),
            attempt: 1,
            effect_observed: Some(false),
            safe_to_retry_read_only: true,
        };
        assert_eq!(plan_recovery(&read_only, true), RecoveryPlan::RetryReadOnly);

        let maxed_out = OperationAttempt {
            op_id: "create-task-1".into(),
            attempt: MAX_RECOVERY_ATTEMPTS,
            effect_observed: Some(false),
            safe_to_retry_read_only: false,
        };
        assert_eq!(
            plan_recovery(&maxed_out, true),
            RecoveryPlan::RequireManualReview
        );
    }

    #[test]
    fn av9_2_4_6_7_casos_adicionais_de_tecla_escopo_indicador_e_alvo_errado() {
        let ctrl = SessionStopController::new(11, DEFAULT_MOUSE_THRESHOLD_PX);
        ctrl.authorize_execution().unwrap();

        // Tecla sintética não interrompe; tecla física pausa.
        assert_eq!(
            ctrl.handle_input_event(InputEvent {
                kind: InputEventKind::KeyPress,
                is_synthetic: true,
                delta_px: 0,
                timestamp_ms: 100,
            }),
            InputDisposition::IgnoredSynthetic
        );
        assert_eq!(
            ctrl.handle_input_event(InputEvent {
                kind: InputEventKind::KeyPress,
                is_synthetic: false,
                delta_px: 0,
                timestamp_ms: 120,
            }),
            InputDisposition::TriggeredStop(StopReason::PhysicalKey)
        );
        assert_eq!(ctrl.state(), ControlState::Paused);

        // Troca de processo com mesmo título nega captura de janela vinculada.
        let win1 = binding(700, 1_000, 0xE001);
        let win2 = binding(701, 1_000, 0xE001);
        let ctx_swapped = CaptureContext {
            current_window: Some(win2),
            private_window_overlapping: false,
            ambiguous_target: false,
            panel_hidden: true,
            destination_shown: true,
            persist_frames: false,
        };
        assert_eq!(
            validate_capture_request(&CaptureScope::Window(win1), true, &ctx_swapped),
            Err(CaptureDeniedReason::WindowBindingMismatch)
        );

        // Indicador sem exclusão de captura ou com alvo zerado é invalidado.
        let mut indicator = TargetIndicator::new(
            "Salvar",
            "Clicar",
            0,
            2,
            Rect {
                x: 10,
                y: 20,
                width: 80,
                height: 30,
            },
        );
        indicator.excluded_from_capture = false;
        assert_eq!(
            validate_indicator_capture_exclusion(&indicator),
            Err(IndicatorInvalidation::MustBeExcludedFromCapture)
        );
        assert_eq!(
            validate_indicator_rect(
                &indicator.rect,
                &Rect {
                    x: 10,
                    y: 20,
                    width: 0,
                    height: 0,
                }
            ),
            Err(IndicatorInvalidation::TargetLost)
        );

        // Observação em alvo errado retorna Inconclusive; código de saída != 0 retorna Failed.
        let expected = ExpectedPostCondition {
            target: win1,
            expected_value: "Concluído".into(),
        };
        let wrong_target_obs = ObservedPostCondition {
            target: win2,
            observed_value: Some("Concluído".into()),
            unchanged_from_before: false,
        };
        assert_eq!(
            verify_effect(&expected, Some(&wrong_target_obs), Some(0), false),
            PostConditionOutcome::Inconclusive
        );
        assert_eq!(
            verify_effect(&expected, Some(&wrong_target_obs), Some(1), false),
            PostConditionOutcome::Failed
        );
    }

    #[test]
    fn agent_desktop_1_4_1_window_binding_parser() {
        assert_eq!(parse_agent_desktop_window_id("w-67856"), Some(67856));
        assert_eq!(parse_agent_desktop_window_id("67856"), None);
        assert_eq!(parse_agent_desktop_window_id("w-0"), None);
        assert_eq!(parse_agent_desktop_window_id("w-abc"), None);

        assert_eq!(
            parse_agent_desktop_process_instance("windows-proc-v1:13442228054:7433237"),
            Some(13_442_228_054_743)
        );
        assert_eq!(parse_agent_desktop_process_instance("other-v1:1:2"), None);
        assert_eq!(
            parse_agent_desktop_process_instance("windows-proc-v1:1:2:3"),
            None
        );

        let b = binding_from_agent_desktop("w-67856", 2932, "windows-proc-v1:13442228054:7433237")
            .expect("valid binding");
        assert_eq!(b.pid, 2932);
        assert_eq!(b.hwnd, 67856);
        assert!(b.is_valid());
        assert_eq!(
            binding_from_agent_desktop("w-67856", 0, "windows-proc-v1:13442228054:7433237"),
            None
        );
    }

    #[cfg(windows)]
    #[test]
    fn native_win32_binding_rejects_zero_hwnd_and_empty_title() {
        assert!(!is_window_alive_native(0));
        assert_eq!(bind_window_native(0), None);
        assert_eq!(count_windows_with_title_native(""), 0);
        // Apenas garante que a consulta direta não entra em pânico.
        let _ = is_single_esc_pressed_native();
    }
}
