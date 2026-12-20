//! Speech acceleration backend resolution and CPU fallback (AV2.1–AV2.3).
//!
//! CPU execution is always available. Vulkan is optional, gated by isolated
//! probing and model compatibility, and any Vulkan failure falls back to CPU at
//! most once per utterance without duplicating output text.

// Foundation types and pure helpers wired into UI/runtime in AV4/AV5.
#![allow(dead_code)]

use serde::{Deserialize, Serialize};

/// Default timeout (ms) for an isolated Vulkan synthetic probe (AV2.1).
pub const DEFAULT_PROBE_TIMEOUT_MS: u64 = 2_000;

/// Compute backend effectively used for speech inference.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum ComputeBackend {
    Cpu,
    Vulkan { device_name: String },
}

impl ComputeBackend {
    pub fn is_cpu(&self) -> bool {
        matches!(self, Self::Cpu)
    }

    pub fn is_vulkan(&self) -> bool {
        matches!(self, Self::Vulkan { .. })
    }

    pub fn display_label(&self) -> String {
        match self {
            Self::Cpu => "CPU".into(),
            Self::Vulkan { device_name } => format!("Vulkan ({device_name})"),
        }
    }
}

/// Candidate GPU discovered during device enumeration.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GpuCandidate {
    pub name: String,
    pub vendor: String,
    pub vulkan_supported: bool,
    pub vram_mb: Option<u64>,
}

/// Result of testing Vulkan in an isolated process with a synthetic sample.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "status")]
pub enum VulkanProbeOutcome {
    NotRun,
    NoCompatibleGpu,
    Ready {
        device_name: String,
        synthetic_probe_ms: u64,
    },
    Failed {
        reason: String,
    },
    DeviceLost {
        device_name: Option<String>,
    },
    TimedOut {
        timeout_ms: u64,
    },
}

/// Effective backend decision with fallback explanation and probe telemetry.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccelProbeResult {
    pub effective_backend: ComputeBackend,
    pub fallback_reason: Option<String>,
    pub gpu_candidates: Vec<GpuCandidate>,
    pub probed_at_ms: u64,
    pub synthetic_probe_ms: Option<u64>,
}

impl AccelProbeResult {
    /// Attaches enumerated GPU candidates and probe timestamp to a resolved result.
    pub fn with_metadata(mut self, gpu_candidates: Vec<GpuCandidate>, probed_at_ms: u64) -> Self {
        self.gpu_candidates = gpu_candidates;
        self.probed_at_ms = probed_at_ms;
        self
    }
}

/// Resolves the effective compute backend, always falling back to `Cpu` with a
/// human-readable reason when Vulkan fails, loses its device, times out, lacks
/// a compatible GPU, or is unsupported by the selected model (e.g. Parakeet).
pub fn resolve_backend(
    vulkan_requested: bool,
    probe_outcome: VulkanProbeOutcome,
    model_supports_vulkan: bool,
) -> AccelProbeResult {
    if !vulkan_requested {
        return AccelProbeResult {
            effective_backend: ComputeBackend::Cpu,
            fallback_reason: None,
            gpu_candidates: Vec::new(),
            probed_at_ms: 0,
            synthetic_probe_ms: None,
        };
    }

    if !model_supports_vulkan {
        return AccelProbeResult {
            effective_backend: ComputeBackend::Cpu,
            fallback_reason: Some(
                "O modelo selecionado não oferece suporte a Vulkan; executando na CPU.".into(),
            ),
            gpu_candidates: Vec::new(),
            probed_at_ms: 0,
            synthetic_probe_ms: None,
        };
    }

    match probe_outcome {
        VulkanProbeOutcome::Ready {
            device_name,
            synthetic_probe_ms,
        } => AccelProbeResult {
            effective_backend: ComputeBackend::Vulkan { device_name },
            fallback_reason: None,
            gpu_candidates: Vec::new(),
            probed_at_ms: 0,
            synthetic_probe_ms: Some(synthetic_probe_ms),
        },
        VulkanProbeOutcome::Failed { reason } => AccelProbeResult {
            effective_backend: ComputeBackend::Cpu,
            fallback_reason: Some(format!(
                "Falha no backend Vulkan ({reason}); retornando para CPU."
            )),
            gpu_candidates: Vec::new(),
            probed_at_ms: 0,
            synthetic_probe_ms: None,
        },
        VulkanProbeOutcome::DeviceLost { device_name } => {
            let reason = match device_name {
                Some(name) => {
                    format!("Dispositivo Vulkan perdido ({name}); retornando para CPU.")
                }
                None => "Dispositivo Vulkan perdido; retornando para CPU.".into(),
            };
            AccelProbeResult {
                effective_backend: ComputeBackend::Cpu,
                fallback_reason: Some(reason),
                gpu_candidates: Vec::new(),
                probed_at_ms: 0,
                synthetic_probe_ms: None,
            }
        }
        VulkanProbeOutcome::TimedOut { timeout_ms } => AccelProbeResult {
            effective_backend: ComputeBackend::Cpu,
            fallback_reason: Some(format!(
                "Teste isolado do Vulkan excedeu o prazo de {timeout_ms} ms; retornando para CPU."
            )),
            gpu_candidates: Vec::new(),
            probed_at_ms: 0,
            synthetic_probe_ms: None,
        },
        VulkanProbeOutcome::NoCompatibleGpu => AccelProbeResult {
            effective_backend: ComputeBackend::Cpu,
            fallback_reason: Some(
                "Nenhuma GPU compatível com Vulkan disponível; executando na CPU.".into(),
            ),
            gpu_candidates: Vec::new(),
            probed_at_ms: 0,
            synthetic_probe_ms: None,
        },
        VulkanProbeOutcome::NotRun => AccelProbeResult {
            effective_backend: ComputeBackend::Cpu,
            fallback_reason: Some(
                "Teste isolado do Vulkan não executado (NOT_RUN); executando na CPU.".into(),
            ),
            gpu_candidates: Vec::new(),
            probed_at_ms: 0,
            synthetic_probe_ms: None,
        },
    }
}

/// Suggests offering a lighter model after repeated slow transcriptions
/// (`min_streak` consecutive trailing samples >= `threshold_ms`), without ever
/// switching models automatically (AV2.3).
pub fn should_suggest_lighter_model(
    recent_latencies_ms: &[u64],
    threshold_ms: u64,
    min_streak: usize,
) -> bool {
    if min_streak == 0 || threshold_ms == 0 || recent_latencies_ms.len() < min_streak {
        return false;
    }
    let tail = &recent_latencies_ms[recent_latencies_ms.len() - min_streak..];
    tail.iter().all(|&ms| ms >= threshold_ms)
}

/// Executes inference on `preferred`, falling back to `ComputeBackend::Cpu` at
/// most once if Vulkan fails. Returns `(result, effective_backend, did_fallback)`.
///
/// Guarantees at most 1 CPU retry so failed Vulkan attempts never duplicate text.
pub fn execute_with_cpu_fallback<T, E, F>(
    preferred: ComputeBackend,
    mut run_once: F,
) -> (Result<T, E>, ComputeBackend, bool)
where
    F: FnMut(&ComputeBackend) -> Result<T, E>,
{
    match &preferred {
        ComputeBackend::Cpu => {
            let res = run_once(&ComputeBackend::Cpu);
            (res, ComputeBackend::Cpu, false)
        }
        ComputeBackend::Vulkan { .. } => match run_once(&preferred) {
            Ok(value) => (Ok(value), preferred, false),
            Err(_) => {
                let cpu_res = run_once(&ComputeBackend::Cpu);
                (cpu_res, ComputeBackend::Cpu, true)
            }
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cpu_is_always_available_and_parakeet_never_uses_vulkan() {
        let cpu_only = resolve_backend(false, VulkanProbeOutcome::NotRun, true);
        assert_eq!(cpu_only.effective_backend, ComputeBackend::Cpu);
        assert_eq!(cpu_only.fallback_reason, None);

        // Even when Vulkan probe succeeds, a model without Vulkan support stays on CPU.
        let parakeet = resolve_backend(
            true,
            VulkanProbeOutcome::Ready {
                device_name: "Mock GPU".into(),
                synthetic_probe_ms: 42,
            },
            false,
        );
        assert_eq!(parakeet.effective_backend, ComputeBackend::Cpu);
        let reason = parakeet
            .fallback_reason
            .expect("Parakeet fallback must explain why Vulkan is not used");
        assert!(reason.to_ascii_lowercase().contains("vulkan"));
        assert!(reason.to_ascii_lowercase().contains("cpu"));
    }

    #[test]
    fn vulkan_failures_device_loss_and_timeout_fall_back_to_cpu_with_reason() {
        let ready = resolve_backend(
            true,
            VulkanProbeOutcome::Ready {
                device_name: "Radeon RX Mock".into(),
                synthetic_probe_ms: 35,
            },
            true,
        );
        assert_eq!(
            ready.effective_backend,
            ComputeBackend::Vulkan {
                device_name: "Radeon RX Mock".into()
            }
        );
        assert_eq!(ready.fallback_reason, None);
        assert_eq!(ready.synthetic_probe_ms, Some(35));

        let outcomes = [
            VulkanProbeOutcome::Failed {
                reason: "driver init error".into(),
            },
            VulkanProbeOutcome::DeviceLost {
                device_name: Some("Radeon RX Mock".into()),
            },
            VulkanProbeOutcome::TimedOut { timeout_ms: 2_000 },
            VulkanProbeOutcome::NoCompatibleGpu,
            VulkanProbeOutcome::NotRun,
        ];

        for outcome in outcomes {
            let res = resolve_backend(true, outcome, true);
            assert_eq!(res.effective_backend, ComputeBackend::Cpu);
            assert!(
                res.fallback_reason
                    .as_deref()
                    .is_some_and(|r| !r.is_empty() && r.contains("CPU")),
                "missing readable CPU fallback reason: {res:?}"
            );
            assert_eq!(res.synthetic_probe_ms, None);
        }
    }

    #[test]
    fn execute_with_cpu_fallback_retries_at_most_once_without_duplicating_text() {
        // 1. Vulkan succeeds on first try -> 1 call, no fallback.
        let mut attempts = Vec::new();
        let (res, backend, did_fallback) = execute_with_cpu_fallback(
            ComputeBackend::Vulkan {
                device_name: "GPU".into(),
            },
            |b| {
                attempts.push(b.clone());
                Ok::<_, &'static str>("olá mundo".to_string())
            },
        );
        assert_eq!(res.unwrap(), "olá mundo");
        assert_eq!(
            backend,
            ComputeBackend::Vulkan {
                device_name: "GPU".into()
            }
        );
        assert!(!did_fallback);
        assert_eq!(attempts.len(), 1);

        // 2. Vulkan fails -> retries exactly once on CPU, producing single transcript.
        let mut attempts = Vec::new();
        let (res, backend, did_fallback) = execute_with_cpu_fallback(
            ComputeBackend::Vulkan {
                device_name: "GPU".into(),
            },
            |b| {
                attempts.push(b.clone());
                if b.is_vulkan() {
                    Err("vk_error_device_lost")
                } else {
                    Ok("olá mundo")
                }
            },
        );
        assert_eq!(res.unwrap(), "olá mundo");
        assert_eq!(backend, ComputeBackend::Cpu);
        assert!(did_fallback);
        assert_eq!(attempts.len(), 2);
        assert!(attempts[0].is_vulkan());
        assert!(attempts[1].is_cpu());

        // 3. CPU fails -> never retries a second time.
        let mut cpu_calls = 0usize;
        let (res, backend, did_fallback) = execute_with_cpu_fallback(
            ComputeBackend::Cpu,
            |_| -> Result<&'static str, &'static str> {
                cpu_calls += 1;
                Err("cpu_fail")
            },
        );
        assert_eq!(res.unwrap_err(), "cpu_fail");
        assert_eq!(backend, ComputeBackend::Cpu);
        assert!(!did_fallback);
        assert_eq!(cpu_calls, 1);

        // 4. Vulkan fails and CPU fallback also fails -> still at most 1 CPU retry (2 total calls).
        let mut total_calls = 0usize;
        let (res, backend, did_fallback) = execute_with_cpu_fallback(
            ComputeBackend::Vulkan {
                device_name: "GPU".into(),
            },
            |_| -> Result<&'static str, &'static str> {
                total_calls += 1;
                Err("both_failed")
            },
        );
        assert_eq!(res.unwrap_err(), "both_failed");
        assert_eq!(backend, ComputeBackend::Cpu);
        assert!(did_fallback);
        assert_eq!(total_calls, 2);
    }

    #[test]
    fn should_suggest_lighter_model_only_on_repeated_trailing_slowness() {
        assert!(!should_suggest_lighter_model(&[], 4_000, 3));
        assert!(!should_suggest_lighter_model(&[5_000, 5_000], 4_000, 3));
        assert!(!should_suggest_lighter_model(
            &[5_000, 5_000, 5_000],
            4_000,
            0
        ));
        assert!(!should_suggest_lighter_model(
            &[5_000, 1_200, 5_000, 5_000],
            4_000,
            3
        ));
        assert!(!should_suggest_lighter_model(
            &[5_000, 5_000, 5_000, 1_200],
            4_000,
            3
        ));
        assert!(should_suggest_lighter_model(
            &[1_200, 4_000, 4_500, 5_100],
            4_000,
            3
        ));
    }
}
