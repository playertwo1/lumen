//! O Esc que para o Lumen quando ele age sem cartão. Sem gancho de teclado: uma thread curta consulta o
//! estado da tecla enquanto uma sequência roda e termina com ela (nada fica ligado fora de uma ação).

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

const INTERVALO: Duration = Duration::from_millis(30);

/// Esc recém-apertado: só a borda de subida conta, para um Esc que já estava apertado ao começar não parar nada.
pub fn borda_de_subida(antes_apertado: bool, agora_apertado: bool) -> bool {
    agora_apertado && !antes_apertado
}

/// O bit alto do estado de `GetAsyncKeyState` diz que a tecla está apertada agora.
pub fn estado_apertado(estado: i16) -> bool {
    (estado as u16) & 0x8000 != 0
}

#[cfg(windows)]
fn esc_apertado() -> bool {
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_ESCAPE};
    estado_apertado(unsafe { GetAsyncKeyState(i32::from(VK_ESCAPE.0)) })
}

#[cfg(not(windows))]
fn esc_apertado() -> bool {
    false
}

/// A thread que vigia o Esc; ao soltar o `Vigia` ela termina.
pub struct Vigia {
    parar: Arc<AtomicBool>,
    thread: Option<std::thread::JoinHandle<()>>,
}

impl Vigia {
    /// `esc` sobe quando o Esc é apertado; `ao_esc` roda uma vez, nessa hora (o cancelamento da tarefa).
    pub fn iniciar(esc: Arc<AtomicBool>, ao_esc: fn()) -> Vigia {
        Self::com_leitor(esc, ao_esc, esc_apertado)
    }

    pub(crate) fn com_leitor(esc: Arc<AtomicBool>, ao_esc: fn(), leitor: fn() -> bool) -> Vigia {
        let parar = Arc::new(AtomicBool::new(false));
        let p2 = parar.clone();
        let thread = std::thread::Builder::new()
            .name("lumen-esc".into())
            .spawn(move || {
                let mut antes = leitor();
                while !p2.load(Ordering::SeqCst) {
                    std::thread::sleep(INTERVALO);
                    let agora = leitor();
                    if borda_de_subida(antes, agora) {
                        esc.store(true, Ordering::SeqCst);
                        ao_esc();
                        return;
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

/// Esc (ou "Parar" na ilha): o mesmo cancelamento do botão Cancelar do chat.
pub fn parar_execucao() {
    super::acao::esquecer_plano();
    super::acao::cancelar_tarefa();
}

#[cfg(test)]
mod tests {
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

    static LEITURAS: AtomicUsize = AtomicUsize::new(0);
    static CHAMADAS: AtomicUsize = AtomicUsize::new(0);

    fn leitor_falso() -> bool {
        LEITURAS.fetch_add(1, Ordering::SeqCst) >= 2
    }
    fn conta() {
        CHAMADAS.fetch_add(1, Ordering::SeqCst);
    }

    #[test]
    fn o_vigia_levanta_o_esc_uma_vez_e_termina() {
        let esc = Arc::new(AtomicBool::new(false));
        let v = Vigia::com_leitor(esc.clone(), conta, leitor_falso);
        for _ in 0..200 {
            if esc.load(Ordering::SeqCst) {
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        drop(v);
        assert!(esc.load(Ordering::SeqCst));
        assert_eq!(CHAMADAS.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn soltar_o_vigia_encerra_a_thread_sem_esc() {
        let esc = Arc::new(AtomicBool::new(false));
        let v = Vigia::com_leitor(esc.clone(), conta, || false);
        drop(v);
        assert!(!esc.load(Ordering::SeqCst));
    }
}
