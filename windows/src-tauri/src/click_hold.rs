// "Segurar Ctrl+Alt para clicar através da ilha": enquanto as duas teclas (as da esquerda) estão apertadas, a janela
// da ilha deixa todo clique passar para o que está atrás dela; soltou, volta ao normal.
//
// Usa o gancho de teclado que o ditado e o Shift direito já usam (flow/os_windows.rs, um terceiro espaço): o
// gancho só observa, nunca engole a tecla, e só existe com a opção ligada. Nada é lido entre um aperto e outro.
// A ideia vem do "clique através" do BrimDeck (Apache-2.0); o código é daqui.

/// Teclas da combinação, na notação do navegador (KeyboardEvent.code).
pub const CODES: [&str; 2] = ["ControlLeft", "AltLeft"];

/// O que fazer com o gancho depois de um aviso das teclas.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Hold {
    /// Começou a segurar: deixar os cliques passarem.
    Begin,
    /// Soltou: a ilha volta a pegar o mouse.
    End,
    Nothing,
}

/// A combinação foi apertada (`down`) ou solta, estando `held` ou não já em curso.
pub fn step(held: bool, down: bool) -> Hold {
    match (held, down) {
        (false, true) => Hold::Begin,
        (true, false) => Hold::End,
        _ => Hold::Nothing,
    }
}

#[cfg(windows)]
pub use real::sync;

#[cfg(not(windows))]
pub fn sync(_app: &tauri::AppHandle, _on: bool) {}

#[cfg(windows)]
mod real {
    use std::sync::atomic::Ordering;
    use std::sync::mpsc::{self, Sender};
    use std::sync::Mutex;
    use std::time::Instant;

    use tauri::{AppHandle, Manager};

    use super::{step, Hold, CODES};
    use crate::flow::{os, KeyEvent};

    struct Running {
        tx: Sender<(KeyEvent, Instant)>,
        _listener: os::KeyListener,
    }

    static RUNNING: Mutex<Option<Running>> = Mutex::new(None);

    fn apply(app: &AppHandle, begin: bool) {
        let shared = app.state::<crate::Shared>();
        let gate = shared.gate.clone();
        gate.click_through_hold.store(begin, Ordering::Relaxed);
        if begin {
            // Já, sem esperar o próximo movimento do mouse: a janela deixa de pegar cliques.
            crate::island::set_ignore_cursor(app, true);
        } else {
            // Volta ao normal: o próximo movimento do mouse decide de novo se a ilha o pega.
            crate::island::refresh_click_through(app, &gate);
        }
    }

    /// Liga ou desliga o gancho conforme a opção. Chamado ao abrir o app e a cada vez que as configurações são salvas.
    pub fn sync(app: &AppHandle, on: bool) {
        let mut running = RUNNING.lock().unwrap();
        if on && running.is_none() {
            let (tx, rx) = mpsc::channel::<(KeyEvent, Instant)>();
            let codes: Vec<String> = CODES.iter().map(|c| c.to_string()).collect();
            match os::listen_click_hold(&codes, tx.clone()) {
                Ok(listener) => {
                    let app = app.clone();
                    std::thread::Builder::new()
                        .name("lumen-click-hold".into())
                        .spawn(move || {
                            let mut held = false;
                            while let Ok((event, _)) = rx.recv() {
                                let down = match event {
                                    KeyEvent::Down => true,
                                    KeyEvent::Up => false,
                                    KeyEvent::Quit => break,
                                    _ => continue,
                                };
                                match step(held, down) {
                                    Hold::Begin => {
                                        held = true;
                                        apply(&app, true);
                                    }
                                    Hold::End => {
                                        held = false;
                                        apply(&app, false);
                                    }
                                    Hold::Nothing => {}
                                }
                            }
                            // O gancho acabou com a tecla apertada: a ilha não pode ficar sem pegar o mouse.
                            if held {
                                apply(&app, false);
                            }
                        })
                        .ok();
                    *running = Some(Running {
                        tx,
                        _listener: listener,
                    });
                    crate::log::line("clique através da ilha: Ctrl+Alt ligado".to_string());
                }
                Err(err) => crate::log::line(format!(
                    "clique através da ilha: as teclas não podem ser vigiadas: {err}"
                )),
            }
        } else if !on {
            if let Some(r) = running.take() {
                let _ = r.tx.send((KeyEvent::Quit, Instant::now()));
                crate::log::line("clique através da ilha: desligado".to_string());
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn click_through_starts_once_when_the_keys_go_down_and_ends_when_they_are_let_go() {
        assert_eq!(step(false, true), Hold::Begin);
        // O gancho repete o aviso enquanto as teclas seguem apertadas.
        assert_eq!(step(true, true), Hold::Nothing);
        assert_eq!(step(true, false), Hold::End);
        assert_eq!(step(false, false), Hold::Nothing);
    }
}
