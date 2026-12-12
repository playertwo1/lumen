//! Ferramentas nativas do Windows da M2. Cada uma é registrada e habilitada aqui.

pub mod apps;
pub mod arrange;
pub mod audio;
pub mod brightness;
pub mod media;
pub mod power;

use serde_json::Value;

use super::registry::{
    Availability, ExecutionContext, ToolContext, ToolError, ToolFuture, ToolRegistry,
};

pub fn register_m2(registry: &mut ToolRegistry) {
    registry
        .register_and_enable(arrange::tool())
        .expect("definição padrão de janelas deve ser válida");
    registry
        .register_and_enable(audio::tool())
        .expect("definição padrão de audio deve ser válida");
    registry
        .register_and_enable(brightness::tool())
        .expect("definição padrão de brilho deve ser válida");
    registry
        .register_and_enable(apps::tool())
        .expect("definição padrão de apps deve ser válida");
    registry
        .register_and_enable(media::tool())
        .expect("definição padrão de mídia deve ser válida");
    registry
        .register_and_enable(power::bloquear_tela())
        .expect("definição padrão de bloqueio deve ser válida");
    registry
        .register_and_enable(power::suspender())
        .expect("definição padrão de suspensão deve ser válida");
    registry
        .register_and_enable(power::reiniciar())
        .expect("definição padrão de reinício deve ser válida");
    registry
        .register_and_enable(power::desligar())
        .expect("definição padrão de desligamento deve ser válida");
}

fn availability_if(ok: bool, reason: &str) -> Availability {
    if ok {
        Availability::Available
    } else {
        Availability::Unavailable {
            reason: reason.to_string(),
        }
    }
}

fn require_any_capability(
    ctx: &ToolContext,
    capabilities: &[&str],
    reason: &str,
) -> Availability {
    availability_if(
        capabilities.iter().any(|cap| ctx.has_capability(cap)),
        reason,
    )
}

async fn run_blocking<F>(ctx: ExecutionContext, run: F) -> Result<Value, ToolError>
where
    F: FnOnce() -> Result<Value, ToolError> + Send + 'static,
{
    if ctx.is_cancelled() {
        return Err(ToolError::Cancelled);
    }
    // COM, WMI e chamadas ao sistema ficam na thread do bloqueio e não atravessam `await`.
    tokio::task::spawn_blocking(run)
        .await
        .map_err(|e| ToolError::ExecutionFailed(e.to_string()))?
}

fn execute_blocking<F>(ctx: ExecutionContext, run: F) -> ToolFuture
where
    F: FnOnce() -> Result<Value, ToolError> + Send + 'static,
{
    Box::pin(run_blocking(ctx, run))
}

fn execute_planned<Op, P, R>(
    args: Value,
    ctx: ExecutionContext,
    plan: P,
    run: R,
) -> ToolFuture
where
    Op: Send + 'static,
    P: FnOnce(&Value) -> Result<Op, ToolError> + Send + 'static,
    R: FnOnce(Op) -> Result<Value, ToolError> + Send + 'static,
{
    Box::pin(async move {
        let op = plan(&args)?;
        run_blocking(ctx, move || run(op)).await
    })
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;

    use serde_json::json;
    use tokio::sync::watch;

    use super::*;
    use crate::mochi::permissions::{DefaultDenyRequester, PermissionEngine};
    use crate::mochi::registry::RiskLevel;

    struct TempDir(PathBuf);

    impl TempDir {
        fn new(tag: &str) -> Self {
            let dir = std::env::temp_dir().join(format!(
                "lumen-tools-helpers-{tag}-{}",
                std::process::id()
            ));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    async fn test_exec_ctx(tag: &str, cancelled: bool) -> (TempDir, ExecutionContext) {
        let dir = TempDir::new(tag);
        let path = dir.0.join("permissoes.json");
        std::fs::write(&path, "{\"version\":1,\"alwaysAllow\":[]}\n").unwrap();
        let engine = PermissionEngine::load_from(path);
        let permit = engine
            .authorize_with_guard(
                "helper_test",
                RiskLevel::Low,
                "teste",
                &DefaultDenyRequester,
                || false,
                None,
            )
            .await
            .unwrap();
        let (_tx, rx) = watch::channel(cancelled);
        let ctx = ExecutionContext::for_tool(rx, &permit, "helper_test").unwrap();
        (dir, ctx)
    }

    #[test]
    fn availability_if_maps_bool_to_available_or_unavailable() {
        assert_eq!(availability_if(true, "ausente"), Availability::Available);
        assert_eq!(
            availability_if(false, "ausente"),
            Availability::Unavailable {
                reason: "ausente".to_string()
            }
        );
    }

    #[test]
    fn require_any_capability_checks_logical_or() {
        let empty = ToolContext::new();
        assert_eq!(
            require_any_capability(&empty, &["a", "b"], "faltando"),
            Availability::Unavailable {
                reason: "faltando".to_string()
            }
        );
        let with_a = ToolContext::new().with_capability("a");
        assert_eq!(
            require_any_capability(&with_a, &["a", "b"], "faltando"),
            Availability::Available
        );
        let with_b = ToolContext::new().with_capability("b");
        assert_eq!(
            require_any_capability(&with_b, &["a", "b"], "faltando"),
            Availability::Available
        );
    }

    #[tokio::test]
    async fn execute_planned_returns_invalid_input_before_cancelled() {
        let (_dir, ctx) = test_exec_ctx("invalid-before-cancel", true).await;
        let ran = Arc::new(AtomicBool::new(false));
        let ran_clone = Arc::clone(&ran);
        let err = execute_planned(
            json!({}),
            ctx,
            |_| Err::<(), _>(ToolError::InvalidInput("argumento inválido".into())),
            move |()| {
                ran_clone.store(true, Ordering::SeqCst);
                Ok(json!({ "ok": true }))
            },
        )
        .await
        .unwrap_err();
        assert_eq!(err, ToolError::InvalidInput("argumento inválido".into()));
        assert!(!ran.load(Ordering::SeqCst));
    }

    #[tokio::test]
    async fn execute_blocking_and_planned_respect_pre_cancellation() {
        let (_dir1, ctx1) = test_exec_ctx("blocking-cancelled", true).await;
        let ran_blocking = Arc::new(AtomicBool::new(false));
        let ran_blocking_clone = Arc::clone(&ran_blocking);
        let err = execute_blocking(ctx1, move || {
            ran_blocking_clone.store(true, Ordering::SeqCst);
            Ok(json!({ "ok": true }))
        })
        .await
        .unwrap_err();
        assert_eq!(err, ToolError::Cancelled);
        assert!(!ran_blocking.load(Ordering::SeqCst));

        let (_dir2, ctx2) = test_exec_ctx("planned-cancelled", true).await;
        let ran_planned = Arc::new(AtomicBool::new(false));
        let ran_planned_clone = Arc::clone(&ran_planned);
        let err = execute_planned(
            json!({ "n": 1 }),
            ctx2,
            |v| Ok(v["n"].as_u64().unwrap()),
            move |_| {
                ran_planned_clone.store(true, Ordering::SeqCst);
                Ok(json!({ "ok": true }))
            },
        )
        .await
        .unwrap_err();
        assert_eq!(err, ToolError::Cancelled);
        assert!(!ran_planned.load(Ordering::SeqCst));
    }

    #[tokio::test]
    async fn execute_blocking_maps_panic_to_execution_failed() {
        let (_dir, ctx) = test_exec_ctx("panic", false).await;
        let err = execute_blocking(ctx, || -> Result<Value, ToolError> {
            panic!("falha inesperada");
        })
        .await
        .unwrap_err();
        assert!(matches!(err, ToolError::ExecutionFailed(_)), "{err:?}");
    }

    #[tokio::test]
    async fn execute_blocking_and_planned_return_ok_value() {
        let (_dir1, ctx1) = test_exec_ctx("blocking-ok", false).await;
        let out = execute_blocking(ctx1, || Ok(json!({ "fonte": "blocking" })))
            .await
            .unwrap();
        assert_eq!(out, json!({ "fonte": "blocking" }));

        let (_dir2, ctx2) = test_exec_ctx("planned-ok", false).await;
        let out = execute_planned(
            json!({ "valor": 42 }),
            ctx2,
            |v| {
                v.get("valor")
                    .and_then(Value::as_u64)
                    .ok_or_else(|| ToolError::InvalidInput("valor ausente".into()))
            },
            |n| Ok(json!({ "dobro": n * 2 })),
        )
        .await
        .unwrap();
        assert_eq!(out, json!({ "dobro": 84 }));
    }
}
