//! Controlador único e autoritativo da pausa global do Lumen.
//!
//! Mantém em sincronia o estado persistido (`avisos::silencio::Modos::pausa_global`) e o
//! espelho atômico sem trava (`integrations::PAUSED`), executa os efeitos colaterais uma única
//! vez por transição real, atualiza o rótulo Pausar/Retomar da bandeja e avisa todas as janelas
//! (`mochi-paused` na ilha e `proativo-silencio-changed` no app inteiro).

use std::sync::{
    atomic::Ordering,
    {Mutex, PoisonError},
};

use tauri::{AppHandle, Emitter, Manager};

/// Token selado: apenas este módulo consegue construir e autorizar escritas em
/// `integrations::PAUSED` e `avisos::silencio::definir_pausa_global`.
pub(crate) struct PauseWriteToken(());

#[cfg(test)]
thread_local! {
    pub(crate) static PAUSA_NESTE_TESTE: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

#[cfg(test)]
pub(crate) struct PausaGlobalTestGuard {
    _lock: std::sync::MutexGuard<'static, ()>,
    prev_silencio: bool,
    prev_integrations: bool,
}

#[cfg(test)]
impl Drop for PausaGlobalTestGuard {
    fn drop(&mut self) {
        crate::avisos::silencio::definir_pausa_global_em_memoria_para_teste(self.prev_silencio);
        crate::integrations::set_paused(self.prev_integrations);
        PAUSA_NESTE_TESTE.set(false);
    }
}

#[cfg(test)]
pub(crate) fn pausa_global_test_guard() -> PausaGlobalTestGuard {
    static LOCK: std::sync::LazyLock<std::sync::Mutex<()>> =
        std::sync::LazyLock::new(|| std::sync::Mutex::new(()));
    let lock = LOCK
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let prev_silencio = crate::avisos::silencio::modos_no_app().pausa_global;
    let prev_integrations = crate::integrations::PAUSED.load(std::sync::atomic::Ordering::Relaxed);
    crate::avisos::silencio::definir_pausa_global_em_memoria_para_teste(false);
    crate::integrations::set_paused(false);
    PAUSA_NESTE_TESTE.set(true);
    PausaGlobalTestGuard {
        _lock: lock,
        prev_silencio,
        prev_integrations,
    }
}

/// Serializa transições para manter `silencio.pausa_global` e `integrations::PAUSED` sempre
/// coerentes entre si. Nunca é segurada durante emissões de eventos ou chamadas de UI/bandeja.
static TRANSITION_LOCK: Mutex<()> = Mutex::new(());

/// Retorna `true` se a pausa global está ativa.
pub fn is_paused() -> bool {
    // Os testes rodam em paralelo: a pausa ligada por um não pode parar os outros.
    #[cfg(test)]
    if !PAUSA_NESTE_TESTE.get() {
        return false;
    }
    crate::integrations::PAUSED.load(Ordering::Relaxed)
        || crate::avisos::silencio::modos_no_app().pausa_global
}

/// Restaura na partida o espelho em memória (`integrations::PAUSED`) a partir do silêncio salvo.
pub fn restore_on_startup() -> bool {
    let _guard = TRANSITION_LOCK
        .lock()
        .unwrap_or_else(PoisonError::into_inner);
    let persisted = crate::avisos::silencio::modos_no_app().pausa_global;
    let _ = crate::integrations::set_paused_from_controller(PauseWriteToken(()), persisted);
    persisted
}

trait PauseEffects {
    fn on_pause(&mut self);
    fn on_resume(&mut self);
    fn update_tray(&mut self, paused: bool);
    fn emit_mochi_paused(&mut self, paused: bool);
    fn emit_silencio_changed(&mut self);
}

struct TauriPauseEffects<'a> {
    app: &'a AppHandle,
}

impl PauseEffects for TauriPauseEffects<'_> {
    fn on_pause(&mut self) {
        crate::chat_proprio::clear_queue();
        if let Some(runtime) = self.app.try_state::<crate::mochi::MochiRuntime>() {
            let _ = runtime.cancel_execution(Some(self.app));
        }
        crate::nanobot::shutdown(self.app);
        crate::sessao_agente::pausar_ativas();
        #[cfg(windows)]
        if let Some(toasts) = self
            .app
            .try_state::<crate::permission_notifications::PermissionToasts>()
        {
            crate::permission_notifications::clear_all(&toasts);
        }
    }

    fn on_resume(&mut self) {
        // Não religa a observação supervisionada ao retomar: o dono precisa ligar de novo.
        crate::tasks::wake_sync(self.app);
        crate::orbit::ponte::wake();
        crate::google::wake_scheduler(self.app);
    }

    fn update_tray(&mut self, paused: bool) {
        crate::tray::set_paused(self.app, paused);
    }

    fn emit_mochi_paused(&mut self, paused: bool) {
        let _ = self.app.emit_to(
            crate::island::WINDOW_LABEL,
            crate::mochi::MOCHI_PAUSED_EVENT,
            paused,
        );
    }

    fn emit_silencio_changed(&mut self) {
        let _ = self.app.emit("proativo-silencio-changed", ());
    }
}

fn apply_transition(
    paused: bool,
    set_persisted: impl FnOnce(bool) -> bool,
    set_mirror: impl FnOnce(bool) -> bool,
    effects: &mut impl PauseEffects,
) -> bool {
    let changed = {
        let _guard = TRANSITION_LOCK
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        let persisted_changed = set_persisted(paused);
        let mirror_changed = set_mirror(paused);
        persisted_changed || mirror_changed
    };
    if !changed {
        return false;
    }
    if paused {
        effects.on_pause();
    } else {
        effects.on_resume();
    }
    effects.update_tray(paused);
    effects.emit_mochi_paused(paused);
    effects.emit_silencio_changed();
    true
}

/// Atualiza a pausa global unificada (silêncio persistido, integrações, ferramentas, voz e UI).
/// Retorna `true` quando houve mudança efetiva de estado; chamadas idempotentes não regravam em
/// disco nem repetem efeitos colaterais ou eventos.
pub fn set_paused(app: &AppHandle, paused: bool) -> bool {
    let mut effects = TauriPauseEffects { app };
    apply_transition(
        paused,
        |on| crate::avisos::silencio::definir_pausa_global(PauseWriteToken(()), on),
        |on| crate::integrations::set_paused_from_controller(PauseWriteToken(()), on),
        &mut effects,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::avisos::silencio::{self, Silencio};
    use crate::cotas::tests::FakeClock;
    use std::sync::atomic::Ordering;

    #[derive(Default)]
    struct RecordingEffects {
        pause_calls: usize,
        resume_calls: usize,
        tray_updates: Vec<bool>,
        mochi_paused_events: Vec<bool>,
        silencio_changed_events: usize,
    }

    impl PauseEffects for RecordingEffects {
        fn on_pause(&mut self) {
            self.pause_calls += 1;
        }

        fn on_resume(&mut self) {
            self.resume_calls += 1;
        }

        fn update_tray(&mut self, paused: bool) {
            self.tray_updates.push(paused);
        }

        fn emit_mochi_paused(&mut self, paused: bool) {
            self.mochi_paused_events.push(paused);
        }

        fn emit_silencio_changed(&mut self) {
            self.silencio_changed_events += 1;
        }
    }

    fn set_in_memory_for_test(paused: bool, effects: &mut RecordingEffects) -> bool {
        apply_transition(
            paused,
            silencio::definir_pausa_global_em_memoria_para_teste,
            |on| crate::integrations::set_paused_from_controller(PauseWriteToken(()), on),
            effects,
        )
    }

    #[test]
    fn toggle_updates_both_flags_emits_both_events_and_is_idempotent() {
        let _guard = pausa_global_test_guard();
        let mut effects = RecordingEffects::default();

        assert!(!is_paused());
        assert!(!crate::pausa_global::is_paused());

        // Transição false -> true
        assert!(set_in_memory_for_test(true, &mut effects));
        assert!(silencio::modos_no_app().pausa_global);
        assert!(crate::integrations::PAUSED.load(Ordering::Relaxed));
        assert!(is_paused());
        assert!(crate::pausa_global::is_paused());
        assert_eq!(effects.pause_calls, 1);
        assert_eq!(effects.resume_calls, 0);
        assert_eq!(effects.tray_updates, vec![true]);
        assert_eq!(effects.mochi_paused_events, vec![true]);
        assert_eq!(effects.silencio_changed_events, 1);

        // Chamada idempotente true -> true não repete efeitos nem eventos
        assert!(!set_in_memory_for_test(true, &mut effects));
        assert_eq!(effects.pause_calls, 1);
        assert_eq!(effects.resume_calls, 0);
        assert_eq!(effects.tray_updates, vec![true]);
        assert_eq!(effects.mochi_paused_events, vec![true]);
        assert_eq!(effects.silencio_changed_events, 1);

        // Transição true -> false
        assert!(set_in_memory_for_test(false, &mut effects));
        assert!(!silencio::modos_no_app().pausa_global);
        assert!(!crate::integrations::PAUSED.load(Ordering::Relaxed));
        assert!(!is_paused());
        assert!(!crate::pausa_global::is_paused());
        assert_eq!(effects.pause_calls, 1);
        assert_eq!(effects.resume_calls, 1);
        assert_eq!(effects.tray_updates, vec![true, false]);
        assert_eq!(effects.mochi_paused_events, vec![true, false]);
        assert_eq!(effects.silencio_changed_events, 2);

        // Chamada idempotente false -> false não repete efeitos nem eventos
        assert!(!set_in_memory_for_test(false, &mut effects));
        assert_eq!(effects.pause_calls, 1);
        assert_eq!(effects.resume_calls, 1);
        assert_eq!(effects.tray_updates, vec![true, false]);
        assert_eq!(effects.mochi_paused_events, vec![true, false]);
        assert_eq!(effects.silencio_changed_events, 2);
    }

    #[test]
    fn resuming_clears_drift_when_only_silencio_was_paused() {
        let _guard = pausa_global_test_guard();
        let mut effects = RecordingEffects::default();

        // Simula o cenário anterior em que só silencio.pausa_global estava ligado.
        assert!(silencio::definir_pausa_global_em_memoria_para_teste(true));
        assert!(!crate::integrations::PAUSED.load(Ordering::Relaxed));
        assert!(crate::pausa_global::is_paused());

        // Retomar pelo controlador limpa ambos os sinalizadores e destrava pausa_global_ativa().
        assert!(set_in_memory_for_test(false, &mut effects));
        assert!(!silencio::modos_no_app().pausa_global);
        assert!(!crate::integrations::PAUSED.load(Ordering::Relaxed));
        assert!(!crate::pausa_global::is_paused());
        assert_eq!(effects.resume_calls, 1);
        assert_eq!(effects.tray_updates, vec![false]);
        assert_eq!(effects.mochi_paused_events, vec![false]);
        assert_eq!(effects.silencio_changed_events, 1);
    }

    #[test]
    fn restore_on_startup_mirrors_persisted_pausa_global() {
        let _guard = pausa_global_test_guard();

        silencio::definir_pausa_global_em_memoria_para_teste(true);
        assert!(!crate::integrations::PAUSED.load(Ordering::Relaxed));
        assert!(restore_on_startup());
        assert!(crate::integrations::PAUSED.load(Ordering::Relaxed));

        silencio::definir_pausa_global_em_memoria_para_teste(false);
        assert!(!restore_on_startup());
        assert!(!crate::integrations::PAUSED.load(Ordering::Relaxed));
    }

    #[test]
    fn persisted_transition_writes_once_and_skips_duplicate_disk_write() {
        let _guard = pausa_global_test_guard();
        let dir = std::env::temp_dir().join(format!(
            "lumen-pausa-global-ctrl-{}-{}",
            std::process::id(),
            crate::whatsapp::gateway::now_ms()
        ));
        let clock = FakeClock::at(2026, 12, 22, 9, 0);
        let mut silencio = Silencio::carregar(dir.clone(), &clock);
        let mut disk_writes = 0usize;
        let mut effects = RecordingEffects::default();

        assert!(apply_transition(
            true,
            |on| {
                if let Some(foto) = silencio.definir_pausa_global(on) {
                    assert!(foto.gravar());
                    disk_writes += 1;
                    true
                } else {
                    false
                }
            },
            |on| crate::integrations::set_paused_from_controller(PauseWriteToken(()), on),
            &mut effects,
        ));
        assert_eq!(disk_writes, 1);

        // Segunda chamada com o mesmo estado não gera nova foto nem gravação em disco.
        assert!(!apply_transition(
            true,
            |on| {
                if let Some(foto) = silencio.definir_pausa_global(on) {
                    assert!(foto.gravar());
                    disk_writes += 1;
                    true
                } else {
                    false
                }
            },
            |on| crate::integrations::set_paused_from_controller(PauseWriteToken(()), on),
            &mut effects,
        ));
        assert_eq!(disk_writes, 1);

        let reloaded = Silencio::carregar(dir.clone(), &clock);
        assert!(reloaded.modos().pausa_global);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn on_pause_shuts_down_nanobot_static_guard() {
        let src = include_str!("pausa_global.rs").replace("\r\n", "\n");
        let prod = src.split("mod tests {").next().expect("bloco de produção");
        let impl_start = prod
            .find("impl PauseEffects for TauriPauseEffects")
            .expect("impl PauseEffects para TauriPauseEffects");
        let after_impl = &prod[impl_start..];
        let on_pause_start = after_impl
            .find("fn on_pause(&mut self)")
            .expect("fn on_pause");
        let after_on_pause = &after_impl[on_pause_start..];
        let on_pause_end = after_on_pause
            .find("\n    }\n")
            .expect("fim de fn on_pause");
        let body = &after_on_pause[..on_pause_end];
        assert!(
            body.contains("crate::nanobot::shutdown(self.app)"),
            "TauriPauseEffects::on_pause precisa encerrar o nanobot via crate::nanobot::shutdown(self.app)"
        );
        assert!(
            body.contains("crate::sessao_agente::pausar_ativas()"),
            "TauriPauseEffects::on_pause precisa matar turnos em andamento via crate::sessao_agente::pausar_ativas()"
        );
    }
}
