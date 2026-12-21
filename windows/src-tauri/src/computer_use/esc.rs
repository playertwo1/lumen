//! Vigia de intervenção física por execução: monitora movimento físico do mouse (> 8 px), cliques,
//! `Esc` e outras teclas enquanto uma sequência de `agir_na_tela` roda, alimentando o
//! `SessionStopController`. Sem gancho global permanente: a thread nasce apenas dentro de `rodar_com`
//! e é encerrada com `join()` no `Drop` (0% de CPU em repouso).

use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use super::guard::{InputDisposition, InputEvent, InputEventKind, SessionStopController};

const INTERVALO: Duration = Duration::from_millis(30);

/// Esc recém-apertado: só a borda de subida conta, para uma tecla que já estava apertada ao começar não parar nada.
pub fn borda_de_subida(antes_apertado: bool, agora_apertado: bool) -> bool {
    agora_apertado && !antes_apertado
}

/// O bit alto do estado de `GetAsyncKeyState` diz que a tecla está apertada agora.
pub fn estado_apertado(estado: i16) -> bool {
    (estado as u16) & 0x8000 != 0
}

/// Guarda RAII que marca o intervalo de uma ação sintética dirigida pelo adaptador (`--headed`).
/// Enquanto houver ao menos um guarda ativo, eventos lidos pelo vigia são marcados como `is_synthetic = true`
/// para que o `SessionStopController` os ignore sem parar a sequência.
pub struct SyntheticGuard<'a> {
    profundidade: Option<&'a AtomicUsize>,
}

impl<'a> SyntheticGuard<'a> {
    pub fn entrar(profundidade: Option<&'a AtomicUsize>) -> Self {
        if let Some(p) = profundidade {
            p.fetch_add(1, Ordering::SeqCst);
        }
        Self { profundidade }
    }
}

impl Drop for SyntheticGuard<'_> {
    fn drop(&mut self) {
        if let Some(p) = self.profundidade {
            p.fetch_sub(1, Ordering::SeqCst);
        }
    }
}

/// Fotografia do estado físico de mouse e teclado num instante do vigia.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct InputSnapshot {
    pub cursor: Option<(i32, i32)>,
    pub esc_down: bool,
    /// Máscara de botões do mouse (`VK_LBUTTON`..`VK_XBUTTON2`).
    pub mouse_buttons_mask: u8,
    /// Máscara de 256 bits das demais teclas virtuais (`0x08..=0xFE`, exceto `VK_ESCAPE`).
    pub other_keys_down: [u64; 4],
}

impl InputSnapshot {
    #[cfg(test)]
    pub(crate) fn com_tecla(mut self, vk: u8) -> Self {
        let idx = usize::from(vk / 64);
        let bit = vk % 64;
        self.other_keys_down[idx] |= 1u64 << bit;
        self
    }

    fn nova_tecla_pressionada(antes: &Self, agora: &Self) -> bool {
        (0..4).any(|i| (agora.other_keys_down[i] & !antes.other_keys_down[i]) != 0)
    }

    fn novo_clique_mouse(antes: &Self, agora: &Self) -> bool {
        (agora.mouse_buttons_mask & !antes.mouse_buttons_mask) != 0
    }
}

fn distancia_cursor_px(a: (i32, i32), b: (i32, i32)) -> i32 {
    let dx = i64::from(b.0) - i64::from(a.0);
    let dy = i64::from(b.1) - i64::from(a.1);
    ((dx * dx + dy * dy) as f64).sqrt().round() as i32
}

/// Compara o estado anterior e a âncora do cursor com a leitura atual e produz o evento de entrada
/// mais prioritário (Esc > clique > tecla > movimento do mouse), se houver.
pub(crate) fn detectar_evento(
    antes: &InputSnapshot,
    cursor_ancora: Option<(i32, i32)>,
    agora: &InputSnapshot,
    is_synthetic: bool,
    timestamp_ms: u64,
) -> Option<InputEvent> {
    if borda_de_subida(antes.esc_down, agora.esc_down) {
        return Some(InputEvent {
            kind: InputEventKind::EscapeKey,
            is_synthetic,
            delta_px: 0,
            timestamp_ms,
        });
    }
    if InputSnapshot::novo_clique_mouse(antes, agora) {
        return Some(InputEvent {
            kind: InputEventKind::MouseButton,
            is_synthetic,
            delta_px: 0,
            timestamp_ms,
        });
    }
    if InputSnapshot::nova_tecla_pressionada(antes, agora) {
        return Some(InputEvent {
            kind: InputEventKind::KeyPress,
            is_synthetic,
            delta_px: 0,
            timestamp_ms,
        });
    }
    if let (Some(c0), Some(c1)) = (cursor_ancora, agora.cursor) {
        let delta_px = distancia_cursor_px(c0, c1);
        if delta_px > 0 {
            return Some(InputEvent {
                kind: InputEventKind::MouseMove,
                is_synthetic,
                delta_px,
                timestamp_ms,
            });
        }
    }
    None
}

#[cfg(windows)]
fn ler_entrada_nativa() -> InputSnapshot {
    use windows::Win32::Foundation::POINT;
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        GetAsyncKeyState, VK_ESCAPE, VK_LBUTTON, VK_MBUTTON, VK_RBUTTON, VK_XBUTTON1, VK_XBUTTON2,
    };
    use windows::Win32::UI::WindowsAndMessaging::GetCursorPos;

    let mut pt = POINT::default();
    let cursor = unsafe { GetCursorPos(&mut pt) }.ok().map(|()| (pt.x, pt.y));

    let tecla_baixa = |vk: i32| estado_apertado(unsafe { GetAsyncKeyState(vk) });
    let esc_down = tecla_baixa(i32::from(VK_ESCAPE.0));

    let mut mouse_buttons_mask = 0u8;
    for (bit, vk) in [VK_LBUTTON, VK_RBUTTON, VK_MBUTTON, VK_XBUTTON1, VK_XBUTTON2]
        .into_iter()
        .enumerate()
    {
        if tecla_baixa(i32::from(vk.0)) {
            mouse_buttons_mask |= 1u8 << bit;
        }
    }

    let mut other_keys_down = [0u64; 4];
    for vk in 0x08u8..=0xFEu8 {
        if vk == VK_ESCAPE.0 as u8 {
            continue;
        }
        if tecla_baixa(i32::from(vk)) {
            let idx = usize::from(vk / 64);
            let bit = vk % 64;
            other_keys_down[idx] |= 1u64 << bit;
        }
    }

    InputSnapshot {
        cursor,
        esc_down,
        mouse_buttons_mask,
        other_keys_down,
    }
}

#[cfg(not(windows))]
fn ler_entrada_nativa() -> InputSnapshot {
    InputSnapshot::default()
}

/// A thread que vigia intervenções físicas durante a execução; ao soltar o `Vigia` ela termina com `join()`.
pub struct Vigia {
    parar: Arc<AtomicBool>,
    thread: Option<std::thread::JoinHandle<()>>,
}

impl Vigia {
    /// Inicia o vigia físico ligado ao `SessionStopController`.
    /// Quando uma entrada física dispara parada, o controlador revoga `input_authorized` atomicamente
    /// antes de qualquer mutex interno e só então `ao_parar` é chamado uma única vez.
    pub fn iniciar(
        ctrl: Arc<SessionStopController>,
        sintese: Arc<AtomicUsize>,
        ao_parar: fn(),
    ) -> Vigia {
        Self::com_leitor(ctrl, sintese, ao_parar, ler_entrada_nativa)
    }

    pub(crate) fn com_leitor<F>(
        ctrl: Arc<SessionStopController>,
        sintese: Arc<AtomicUsize>,
        ao_parar: fn(),
        mut leitor: F,
    ) -> Vigia
    where
        F: FnMut() -> InputSnapshot + Send + 'static,
    {
        let parar = Arc::new(AtomicBool::new(false));
        let p2 = parar.clone();
        let thread = std::thread::Builder::new()
            .name("lumen-input-guard".into())
            .spawn(move || {
                let inicio = Instant::now();
                let mut antes = leitor();
                let mut cursor_ancora = antes.cursor;
                while !p2.load(Ordering::SeqCst) {
                    std::thread::sleep(INTERVALO);
                    if p2.load(Ordering::SeqCst) {
                        return;
                    }
                    let agora = leitor();
                    let is_synthetic = sintese.load(Ordering::SeqCst) > 0;
                    let ts_ms = inicio.elapsed().as_millis() as u64;
                    if let Some(ev) =
                        detectar_evento(&antes, cursor_ancora, &agora, is_synthetic, ts_ms)
                    {
                        match ctrl.handle_input_event(ev) {
                            InputDisposition::TriggeredStop(_) => {
                                // `handle_input_event` já revogou `input_authorized` atomicamente e soltou o mutex interno.
                                ao_parar();
                                return;
                            }
                            InputDisposition::IgnoredSynthetic => {
                                // Atualiza a âncora do cursor após ação sintética para não gerar falso positivo ao sair.
                                cursor_ancora = agora.cursor;
                            }
                            InputDisposition::BelowThreshold => {}
                        }
                    } else if is_synthetic {
                        cursor_ancora = agora.cursor;
                    }
                    if cursor_ancora.is_none() {
                        cursor_ancora = agora.cursor;
                    }
                    antes = agora;
                }
            })
            .ok();
        Vigia { parar, thread }
    }
}

impl Drop for Vigia {
    fn drop(&mut self) {
        self.parar.store(true, Ordering::SeqCst);
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }
}

/// Esc, mouse/teclado físico ou "Parar" na ilha: o mesmo cancelamento do botão Cancelar do chat.
pub fn parar_execucao() {
    super::acao::esquecer_plano();
    super::acao::cancelar_tarefa();
}

#[cfg(test)]
mod tests {
    use super::super::guard::{ControlState, StopReason, DEFAULT_MOUSE_THRESHOLD_PX};
    use super::*;
    use std::sync::atomic::AtomicUsize;

    #[test]
    fn so_a_borda_de_subida_conta() {
        assert!(borda_de_subida(false, true));
        assert!(!borda_de_subida(true, true), "já apertado ao começar");
        assert!(!borda_de_subida(true, false) && !borda_de_subida(false, false));
    }

    #[test]
    fn o_bit_alto_diz_apertado() {
        assert!(estado_apertado(i16::MIN)); // 0x8000
        assert!(
            !estado_apertado(1),
            "o bit baixo só diz que foi apertado desde a última leitura"
        );
        assert!(!estado_apertado(0));
    }

    fn esperar_parada(ctrl: &SessionStopController) {
        for _ in 0..200 {
            if !ctrl.is_input_authorized() {
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    #[test]
    fn vigia_para_com_esc_uma_vez_e_termina() {
        static CHAMADAS_ESC: AtomicUsize = AtomicUsize::new(0);
        fn conta() {
            CHAMADAS_ESC.fetch_add(1, Ordering::SeqCst);
        }
        CHAMADAS_ESC.store(0, Ordering::SeqCst);

        let ctrl = Arc::new(SessionStopController::new(1, DEFAULT_MOUSE_THRESHOLD_PX));
        ctrl.authorize_execution().unwrap();
        let sintese = Arc::new(AtomicUsize::new(0));
        let mut leituras = 0usize;
        let v = Vigia::com_leitor(ctrl.clone(), sintese, conta, move || {
            leituras += 1;
            InputSnapshot {
                cursor: Some((100, 100)),
                esc_down: leituras >= 3,
                ..Default::default()
            }
        });
        esperar_parada(&ctrl);
        drop(v);
        assert!(!ctrl.is_input_authorized());
        assert_eq!(ctrl.stop_reason(), Some(StopReason::SingleEsc));
        assert_eq!(ctrl.state(), ControlState::Cancelled);
        assert_eq!(CHAMADAS_ESC.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn vigia_para_com_movimento_mouse_acima_de_8px_e_ignora_ate_8px() {
        static CHAMADAS_MOUSE: AtomicUsize = AtomicUsize::new(0);
        fn conta() {
            CHAMADAS_MOUSE.fetch_add(1, Ordering::SeqCst);
        }
        CHAMADAS_MOUSE.store(0, Ordering::SeqCst);

        let ctrl = Arc::new(SessionStopController::new(2, DEFAULT_MOUSE_THRESHOLD_PX));
        ctrl.authorize_execution().unwrap();
        let sintese = Arc::new(AtomicUsize::new(0));
        let mut leituras = 0usize;
        let v = Vigia::com_leitor(ctrl.clone(), sintese, conta, move || {
            leituras += 1;
            let x = match leituras {
                1 => 100,
                2 => 105, // 5 px <= 8 px: BelowThreshold
                3 => 108, // 8 px <= 8 px: BelowThreshold
                _ => 109, // 9 px > 8 px: PhysicalMouse
            };
            InputSnapshot {
                cursor: Some((x, 100)),
                ..Default::default()
            }
        });
        esperar_parada(&ctrl);
        drop(v);
        assert!(!ctrl.is_input_authorized());
        assert_eq!(ctrl.stop_reason(), Some(StopReason::PhysicalMouse));
        assert_eq!(ctrl.state(), ControlState::Paused);
        assert_eq!(CHAMADAS_MOUSE.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn vigia_para_com_clique_mouse_e_outra_tecla_fisica() {
        fn noop() {}

        // Clique físico do mouse (VK_LBUTTON)
        let ctrl_click = Arc::new(SessionStopController::new(3, DEFAULT_MOUSE_THRESHOLD_PX));
        ctrl_click.authorize_execution().unwrap();
        let mut n = 0usize;
        let v1 = Vigia::com_leitor(
            ctrl_click.clone(),
            Arc::new(AtomicUsize::new(0)),
            noop,
            move || {
                n += 1;
                InputSnapshot {
                    cursor: Some((50, 50)),
                    mouse_buttons_mask: if n >= 2 { 1 } else { 0 },
                    ..Default::default()
                }
            },
        );
        esperar_parada(&ctrl_click);
        drop(v1);
        assert_eq!(ctrl_click.stop_reason(), Some(StopReason::PhysicalMouse));

        // Outra tecla física (ex.: 'A' = 0x41)
        let ctrl_key = Arc::new(SessionStopController::new(4, DEFAULT_MOUSE_THRESHOLD_PX));
        ctrl_key.authorize_execution().unwrap();
        let mut k = 0usize;
        let v2 = Vigia::com_leitor(
            ctrl_key.clone(),
            Arc::new(AtomicUsize::new(0)),
            noop,
            move || {
                k += 1;
                let base = InputSnapshot {
                    cursor: Some((50, 50)),
                    ..Default::default()
                };
                if k >= 2 {
                    base.com_tecla(0x41)
                } else {
                    base
                }
            },
        );
        esperar_parada(&ctrl_key);
        drop(v2);
        assert_eq!(ctrl_key.stop_reason(), Some(StopReason::PhysicalKey));
    }

    #[test]
    fn eventos_sinteticos_do_adaptador_sao_ignorados_e_nao_param_execucao() {
        let ctrl = Arc::new(SessionStopController::new(5, DEFAULT_MOUSE_THRESHOLD_PX));
        ctrl.authorize_execution().unwrap();
        let sintese = Arc::new(AtomicUsize::new(0));
        let _guard = SyntheticGuard::entrar(Some(sintese.as_ref()));

        // Valida diretamente o retorno IgnoredSynthetic para mouse, clique e tecla.
        let base = InputSnapshot {
            cursor: Some((10, 10)),
            ..Default::default()
        };
        let movido = InputSnapshot {
            cursor: Some((200, 200)),
            ..Default::default()
        };
        let ev = detectar_evento(&base, base.cursor, &movido, true, 50).unwrap();
        assert_eq!(
            ctrl.handle_input_event(ev),
            InputDisposition::IgnoredSynthetic
        );
        assert!(ctrl.is_input_authorized());

        // Também durante a thread do vigia, movimento grande sob SyntheticGuard não dispara parada.
        let mut n = 0usize;
        let v = Vigia::com_leitor(
            ctrl.clone(),
            sintese.clone(),
            || {},
            move || {
                n += 1;
                InputSnapshot {
                    cursor: Some((10 + (n as i32) * 50, 10)),
                    mouse_buttons_mask: u8::from(n == 2),
                    ..Default::default()
                }
            },
        );
        std::thread::sleep(Duration::from_millis(100));
        drop(v);
        assert!(ctrl.is_input_authorized());
        assert_eq!(ctrl.stop_reason(), None);
    }

    #[test]
    fn soltar_o_vigia_encerra_e_faz_join_da_thread_limpamente() {
        let ctrl = Arc::new(SessionStopController::new(6, DEFAULT_MOUSE_THRESHOLD_PX));
        ctrl.authorize_execution().unwrap();
        let ativa = Arc::new(AtomicBool::new(false));
        let ativa_clone = ativa.clone();
        let v = Vigia::com_leitor(
            ctrl.clone(),
            Arc::new(AtomicUsize::new(0)),
            || {},
            move || {
                ativa_clone.store(true, Ordering::SeqCst);
                InputSnapshot {
                    cursor: Some((10, 10)),
                    ..Default::default()
                }
            },
        );
        for _ in 0..50 {
            if ativa.load(Ordering::SeqCst) {
                break;
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        assert!(v.thread.is_some());
        drop(v);
        assert!(ctrl.is_input_authorized());
    }
}
