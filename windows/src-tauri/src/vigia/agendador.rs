// O agendador único do resumo e dos vigias (D10): **um** laço, sem um timer por vigia, que só existe
// enquanto há resumo, "antes do compromisso" ou vigia ligado (ou algo devido esperando a dose).
//
// Ele dorme até o próximo instante devido, no máximo 60 s, e quando não sobra nada ligado a tarefa
// termina: com tudo desligado não há timer, tarefa nem leitura (0 % de CPU). Ligar algo de novo
// chama `ensure`. Este é o único arquivo do módulo que dorme (um teste confere).

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::LazyLock;
use std::time::Duration;

use tauri::AppHandle;
use tokio::sync::Notify;

static RUNNING: AtomicBool = AtomicBool::new(false);
static WAKE: LazyLock<Notify> = LazyLock::new(Notify::new);

/// Acorda o laço (se rodando) ou sobe um se há algo ligado — usado após sleep/wake.
pub fn wake(app: &AppHandle) {
    WAKE.notify_one();
    ensure(app);
}

/// Sobe o laço se há algo ligado e ele ainda não existe.
pub fn ensure(app: &AppHandle) {
    if !super::wanted(app) || RUNNING.swap(true, Ordering::AcqRel) {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            match super::cycle(&app).await {
                Some(ms) => {
                    tokio::select! {
                        _ = tokio::time::sleep(Duration::from_millis(ms)) => {}
                        _ = WAKE.notified() => {}
                    }
                }
                None => {
                    RUNNING.store(false, Ordering::Release);
                    // Alguém ligou algo entre a decisão de parar e agora: continua, sem criar outro laço.
                    if !super::wanted(&app) || RUNNING.swap(true, Ordering::AcqRel) {
                        break;
                    }
                }
            }
        }
    });
}

/// Há um laço rodando? (para a tela e os testes)
pub fn running() -> bool {
    RUNNING.load(Ordering::Acquire)
}
