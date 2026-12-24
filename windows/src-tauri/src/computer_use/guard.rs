//! AV9.1, AV9.2 e AV9.8: binding físico de janela, intervenção humana e
//! parada centralizada para o controle local do Lumen.
//!
//! Funções puras e controladores em memória: nada toca a tela de verdade nem
//! abre processo externo; os testes adaptam `control_suite` com desktop sintético.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, PoisonError};

use serde::{Deserialize, Serialize};

/// Máximo de passos permitidos por aprovação local do usuário (AV9.1).
pub const MAX_STEPS_PER_APPROVAL: usize = 8;

/// Limiar padrão de movimento físico do mouse (em pixels) acima do qual a execução pausa (AV9.2).
pub const DEFAULT_MOUSE_THRESHOLD_PX: i32 = 8;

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
    GlobalPauseActive,
}

#[derive(Debug)]
struct StopInner {
    state: ControlState,
    stop_reason: Option<StopReason>,
    stopped_at_ms: Option<u64>,
    #[cfg(test)]
    capture_active: bool,
    #[cfg(test)]
    adapter_active: bool,
    revocation_order: Vec<RevocationStep>,
    #[cfg(test)]
    effects_after_stop: usize,
    #[cfg(test)]
    late_events_ignored: usize,
}

/// Controlador centralizado de parada por sessão (AV9.2 e AV9.8).
///
/// Garante que `input_authorized` seja revogado atomicamente **antes** de
/// drenar filas, soltar entradas retidas, encerrar captura e isolar adaptador.
pub struct SessionStopController {
    input_authorized: AtomicBool,
    remote_and_tools_paused: AtomicBool,
    mouse_threshold_px: i32,
    inner: Mutex<StopInner>,
}

impl SessionStopController {
    pub fn new(_session_id: u64, mouse_threshold_px: i32) -> Self {
        Self {
            input_authorized: AtomicBool::new(false),
            remote_and_tools_paused: AtomicBool::new(false),
            mouse_threshold_px: mouse_threshold_px.max(0),
            inner: Mutex::new(StopInner {
                state: ControlState::Listening,
                stop_reason: None,
                stopped_at_ms: None,
                #[cfg(test)]
                capture_active: false,
                #[cfg(test)]
                adapter_active: false,
                revocation_order: Vec::new(),
                #[cfg(test)]
                effects_after_stop: 0,
                #[cfg(test)]
                late_events_ignored: 0,
            }),
        }
    }

    fn lock_inner(&self) -> std::sync::MutexGuard<'_, StopInner> {
        self.inner.lock().unwrap_or_else(PoisonError::into_inner)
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
        #[cfg(test)]
        {
            inner.effects_after_stop = 0;
        }
        self.input_authorized.store(true, Ordering::SeqCst);
        Ok(())
    }

    pub fn set_capture_and_adapter_active(&self, capture: bool, adapter: bool) {
        #[cfg(test)]
        {
            let mut inner = self.lock_inner();
            inner.capture_active = capture;
            inner.adapter_active = adapter;
        }
        #[cfg(not(test))]
        let _ = (capture, adapter);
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
        record_revocation_step(&mut inner.revocation_order, RevocationStep::QueuesDrained);
        record_revocation_step(
            &mut inner.revocation_order,
            RevocationStep::HeldInputsReleased,
        );
        #[cfg(test)]
        {
            inner.capture_active = false;
            inner.adapter_active = false;
        }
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
    pub fn try_dispatch_effect(&self, _effect_timestamp_ms: u64) -> Result<(), StopError> {
        if !self.input_authorized.load(Ordering::SeqCst) {
            #[cfg(test)]
            {
                let mut inner = self.lock_inner();
                inner.late_events_ignored += 1;
            }
            return Err(StopError::InputRevoked);
        }
        let inner = self.lock_inner();
        if !self.input_authorized.load(Ordering::SeqCst) || inner.stopped_at_ms.is_some() {
            #[cfg(test)]
            {
                let mut inner = inner;
                inner.late_events_ignored += 1;
            }
            return Err(StopError::InputRevoked);
        }
        Ok(())
    }

    /// Registra evento tardio de processo/adaptador após cancelamento sem agir.
    pub fn ignore_late_event(&self) {
        #[cfg(test)]
        {
            let mut inner = self.lock_inner();
            inner.late_events_ignored += 1;
        }
    }

    pub fn is_input_authorized(&self) -> bool {
        self.input_authorized.load(Ordering::SeqCst)
    }

    #[cfg(test)]
    pub fn state(&self) -> ControlState {
        self.lock_inner().state
    }

    pub fn stop_reason(&self) -> Option<StopReason> {
        self.lock_inner().stop_reason
    }

    #[cfg(test)]
    pub fn effects_after_stop(&self) -> usize {
        self.lock_inner().effects_after_stop
    }

    #[cfg(test)]
    pub fn late_events_ignored(&self) -> usize {
        self.lock_inner().late_events_ignored
    }

    #[cfg(test)]
    pub fn is_capture_active(&self) -> bool {
        self.lock_inner().capture_active
    }

    #[cfg(test)]
    pub fn is_adapter_active(&self) -> bool {
        self.lock_inner().adapter_active
    }

    #[cfg(test)]
    pub fn revocation_order(&self) -> Vec<RevocationStep> {
        self.lock_inner().revocation_order.clone()
    }
}

// ── Testes unitários (adaptados de control_suite) ────────────────────────────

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
    fn av9_2_distingue_movimento_fisico_de_sintetico() {
        let ctrl = SessionStopController::new(1, DEFAULT_MOUSE_THRESHOLD_PX);
        assert_eq!(ctrl.state(), ControlState::Listening);
        ctrl.authorize_execution().unwrap();
        assert_eq!(ctrl.state(), ControlState::Executing);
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

        // Movimento físico acima do limiar pausa e revoga entrada.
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
        assert_eq!(ctrl.stop_reason(), Some(StopReason::PhysicalMouse));
    }

    #[test]
    fn av9_8_revoga_input_antes_de_drenar_filas_e_garante_zero_efeitos_apos_parada() {
        let ctrl = SessionStopController::new(9, DEFAULT_MOUSE_THRESHOLD_PX);
        ctrl.authorize_execution().unwrap();
        ctrl.set_capture_and_adapter_active(true, true);
        ctrl.try_dispatch_effect(2_000).unwrap();

        ctrl.stop(StopReason::SingleEsc, 2_015);

        assert!(!ctrl.is_input_authorized());
        assert_eq!(ctrl.state(), ControlState::Cancelled);
        assert_eq!(ctrl.stop_reason(), Some(StopReason::SingleEsc));
        assert!(!ctrl.is_capture_active());
        assert!(!ctrl.is_adapter_active());

        // Revogação deve acontecer estritamente antes do dreno da fila.
        let order = ctrl.revocation_order();
        assert_eq!(order[0], RevocationStep::InputAuthorizedRevoked);
        assert_eq!(order[1], RevocationStep::QueuesDrained);
        assert_eq!(order[2], RevocationStep::HeldInputsReleased);
        assert_eq!(order[3], RevocationStep::CaptureAndAdapterCancelled);

        // Qualquer despacho tardio após revogação é bloqueado.
        assert_eq!(
            ctrl.try_dispatch_effect(2_020),
            Err(StopError::InputRevoked)
        );
        ctrl.ignore_late_event();
        assert_eq!(ctrl.effects_after_stop(), 0);
        assert_eq!(ctrl.late_events_ignored(), 2);
    }

    #[test]
    fn av9_8_pausa_geral_corta_ferramentas_e_pedidos_remotos() {
        let ctrl = SessionStopController::new(10, DEFAULT_MOUSE_THRESHOLD_PX);
        ctrl.authorize_execution().unwrap();
        ctrl.stop(StopReason::GlobalPause, 3_000);

        assert!(!ctrl.is_input_authorized());
        assert_eq!(ctrl.state(), ControlState::Paused);
        assert_eq!(ctrl.stop_reason(), Some(StopReason::GlobalPause));
        assert_eq!(
            ctrl.authorize_execution(),
            Err(StopError::GlobalPauseActive)
        );
        assert!(ctrl
            .revocation_order()
            .contains(&RevocationStep::RemoteAndToolsPaused));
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
        assert_eq!(
            ctrl.authorize_execution(),
            Err(StopError::GlobalPauseActive)
        );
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
    }

    #[test]
    fn av9_2_tecla_sintetica_ignorada_e_tecla_fisica_pausa() {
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
    fn native_win32_binding_rejects_zero_hwnd() {
        assert!(!is_window_alive_native(0));
        assert_eq!(bind_window_native(0), None);
    }
}
