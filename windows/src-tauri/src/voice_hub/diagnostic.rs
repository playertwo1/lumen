//! Diagnóstico isolado sem execução real (AV7.8).
//!
//! Testa protocolo, capacidades, parada e verificação usando janela fictícia e provedor
//! simulado, sem permissões reais de teclado, microfone ou captura de tela e com zero
//! tráfego externo. O relatório omite caminhos pessoais, títulos de janela e prompts.

use std::fs;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};

/// Resultado de cada capacidade avaliada no diagnóstico isolado.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CapabilityStatus {
    Pass,
    Fail,
    NotRun,
}

/// Estado individual de uma capacidade testada no modo simulado.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CapabilityCheckResult {
    pub capability: String,
    pub status: CapabilityStatus,
    pub detail_code: String,
}

/// Relatório redigido do diagnóstico isolado (AV7.8).
///
/// Nunca contém caminhos pessoais, títulos de janela, prompts ou tráfego externo.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct IsolatedDiagnosticReport {
    pub component_id: String,
    pub version: String,
    pub capabilities: Vec<CapabilityCheckResult>,
    pub redacted_reason: String,
    pub external_traffic_attempted: bool,
    pub real_input_captured: bool,
    pub temp_cleaned: bool,
}

/// Cenários simulados aceitos por `run_mock_diagnostic`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MockDiagnosticScenario {
    Healthy,
    Timeout,
    InvalidResponse,
    StopFailure,
}

/// Entrada simulada para o diagnóstico isolado (janela fictícia e provedor simulado).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MockDiagnosticRequest {
    pub component_id: String,
    pub version: String,
    pub scenario: MockDiagnosticScenario,
    pub timeout_ms: u64,
    pub elapsed_ms: u64,
    pub raw_provider_output: Option<String>,
    pub fictitious_window_title: Option<String>,
    pub session_temp_dir: Option<PathBuf>,
}

/// Redige qualquer trecho potencialmente sensível (caminhos, UNC, URLs, aspas/títulos e prompts)
/// antes de gravar ou exibir em relatório.
pub fn redact_reason_text(raw: &str) -> String {
    let mut sanitized_tokens = Vec::new();
    let mut in_quotes = false;

    for token in raw.split_whitespace() {
        let quote_count = token.matches(['"', '\'']).count();
        if in_quotes {
            if quote_count % 2 == 1 {
                in_quotes = false;
            }
            continue;
        }
        if quote_count % 2 == 1 {
            in_quotes = true;
            sanitized_tokens.push("[redigido]");
            continue;
        }
        if quote_count >= 2 {
            sanitized_tokens.push("[redigido]");
            continue;
        }

        let lower = token.to_ascii_lowercase();
        let looks_like_windows_path = token.len() >= 2
            && token.as_bytes()[0].is_ascii_alphabetic()
            && token.as_bytes()[1] == b':';
        let looks_like_unc_or_slash =
            token.starts_with("\\\\") || token.starts_with('/') || token.contains('\\');
        let looks_like_url = lower.starts_with("http://") || lower.starts_with("https://");
        let looks_like_sensitive_kv = lower.starts_with("prompt=")
            || lower.starts_with("prompt:")
            || lower.starts_with("title=")
            || lower.starts_with("titulo=")
            || lower.starts_with("path=");

        if looks_like_windows_path
            || looks_like_unc_or_slash
            || looks_like_url
            || looks_like_sensitive_kv
        {
            sanitized_tokens.push("[redigido]");
        } else {
            sanitized_tokens.push(token);
        }
    }

    let joined = sanitized_tokens.join(" ");
    if joined.is_empty() {
        "Sem detalhes adicionais.".to_string()
    } else {
        joined
    }
}

fn cleanup_mock_session_temp(session_temp_dir: Option<&PathBuf>) -> bool {
    let Some(dir) = session_temp_dir else {
        return true;
    };
    if fs::create_dir_all(dir).is_err() {
        return false;
    }
    let marker = dir.join("mock_session_diag.tmp");
    if fs::write(&marker, b"isolated-mock").is_err() {
        return false;
    }
    fs::remove_file(&marker).is_ok()
}

/// Executa o diagnóstico isolado simulado (AV7.8) sem captura real e sem tráfego externo.
///
/// Trata timeout e resposta inválida de forma determinística, limpa arquivos temporários da
/// sessão e devolve apenas código/motivo redigido.
pub fn run_mock_diagnostic(req: &MockDiagnosticRequest) -> IsolatedDiagnosticReport {
    let temp_cleaned = cleanup_mock_session_temp(req.session_temp_dir.as_ref());

    let timed_out =
        req.scenario == MockDiagnosticScenario::Timeout || req.elapsed_ms > req.timeout_ms;

    let (capabilities, base_reason) = if timed_out {
        (
            vec![
                CapabilityCheckResult {
                    capability: "protocolo".to_string(),
                    status: CapabilityStatus::Pass,
                    detail_code: "handshake_ok".to_string(),
                },
                CapabilityCheckResult {
                    capability: "capacidades".to_string(),
                    status: CapabilityStatus::Fail,
                    detail_code: "timeout".to_string(),
                },
                CapabilityCheckResult {
                    capability: "parada".to_string(),
                    status: CapabilityStatus::Pass,
                    detail_code: "session_aborted".to_string(),
                },
                CapabilityCheckResult {
                    capability: "verificacao".to_string(),
                    status: CapabilityStatus::NotRun,
                    detail_code: "skipped_after_timeout".to_string(),
                },
            ],
            "Tempo esgotado no provedor simulado (timeout); sessão encerrada e temporários limpos.",
        )
    } else {
        match req.scenario {
            MockDiagnosticScenario::Healthy => (
                vec![
                    CapabilityCheckResult {
                        capability: "protocolo".to_string(),
                        status: CapabilityStatus::Pass,
                        detail_code: "protocol_ok".to_string(),
                    },
                    CapabilityCheckResult {
                        capability: "capacidades".to_string(),
                        status: CapabilityStatus::Pass,
                        detail_code: "capabilities_ok".to_string(),
                    },
                    CapabilityCheckResult {
                        capability: "parada".to_string(),
                        status: CapabilityStatus::Pass,
                        detail_code: "stop_ack".to_string(),
                    },
                    CapabilityCheckResult {
                        capability: "verificacao".to_string(),
                        status: CapabilityStatus::Pass,
                        detail_code: "verify_ok".to_string(),
                    },
                ],
                "Diagnóstico isolado concluído em janela fictícia sem captura real nem tráfego externo.",
            ),
            MockDiagnosticScenario::InvalidResponse => (
                vec![
                    CapabilityCheckResult {
                        capability: "protocolo".to_string(),
                        status: CapabilityStatus::Fail,
                        detail_code: "invalid_response".to_string(),
                    },
                    CapabilityCheckResult {
                        capability: "capacidades".to_string(),
                        status: CapabilityStatus::NotRun,
                        detail_code: "blocked_by_protocol".to_string(),
                    },
                    CapabilityCheckResult {
                        capability: "parada".to_string(),
                        status: CapabilityStatus::Pass,
                        detail_code: "session_closed".to_string(),
                    },
                    CapabilityCheckResult {
                        capability: "verificacao".to_string(),
                        status: CapabilityStatus::NotRun,
                        detail_code: "skipped_after_invalid_response".to_string(),
                    },
                ],
                "Resposta inválida do provedor simulado; execução bloqueada e temporários limpos.",
            ),
            MockDiagnosticScenario::StopFailure => (
                vec![
                    CapabilityCheckResult {
                        capability: "protocolo".to_string(),
                        status: CapabilityStatus::Pass,
                        detail_code: "protocol_ok".to_string(),
                    },
                    CapabilityCheckResult {
                        capability: "capacidades".to_string(),
                        status: CapabilityStatus::Pass,
                        detail_code: "capabilities_ok".to_string(),
                    },
                    CapabilityCheckResult {
                        capability: "parada".to_string(),
                        status: CapabilityStatus::Fail,
                        detail_code: "stop_failed".to_string(),
                    },
                    CapabilityCheckResult {
                        capability: "verificacao".to_string(),
                        status: CapabilityStatus::NotRun,
                        detail_code: "skipped_after_stop_failure".to_string(),
                    },
                ],
                "O provedor simulado não confirmou a parada; sessão encerrada e temporários limpos.",
            ),
            MockDiagnosticScenario::Timeout => unreachable!(),
        }
    };

    // O campo `fictitious_window_title` e o conteúdo bruto do provedor nunca são copiados para o relatório.
    let redacted_detail = req
        .raw_provider_output
        .as_deref()
        .map(redact_reason_text)
        .filter(|s| !s.is_empty() && s != "Sem detalhes adicionais.");

    let redacted_reason = match redacted_detail {
        Some(detail) => format!("{base_reason} Detalhe redigido: {detail}"),
        None => base_reason.to_string(),
    };

    IsolatedDiagnosticReport {
        component_id: req.component_id.clone(),
        version: req.version.clone(),
        capabilities,
        redacted_reason,
        external_traffic_attempted: false,
        real_input_captured: false,
        temp_cleaned,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn timeout_diagnostic_marks_fail_not_run_cleans_temp_and_redacts_paths_and_titles() {
        let temp_dir =
            std::env::temp_dir().join(format!("lumen_diag_timeout_test_{}", std::process::id()));
        let sensitive_path = "C:\\Users\\exemplo\\Documentos\\segredo.txt";
        let sensitive_title = "Banco Exemplo - Conta Privada";
        let sensitive_prompt = "prompt=enviar_dados_ficticios";

        let req = MockDiagnosticRequest {
            component_id: "deskdive-win".to_string(),
            version: "0.4.1".to_string(),
            scenario: MockDiagnosticScenario::Timeout,
            timeout_ms: 2_000,
            elapsed_ms: 3_500,
            raw_provider_output: Some(format!(
                "erro ao ler {sensitive_path} com {sensitive_prompt} em \"{sensitive_title}\""
            )),
            fictitious_window_title: Some(sensitive_title.to_string()),
            session_temp_dir: Some(temp_dir.clone()),
        };

        let report = run_mock_diagnostic(&req);
        assert!(!report.external_traffic_attempted);
        assert!(!report.real_input_captured);
        assert!(report.temp_cleaned);
        assert!(!temp_dir.join("mock_session_diag.tmp").exists());

        assert_eq!(report.capabilities[1].capability, "capacidades");
        assert_eq!(report.capabilities[1].status, CapabilityStatus::Fail);
        assert_eq!(report.capabilities[1].detail_code, "timeout");
        assert_eq!(report.capabilities[3].capability, "verificacao");
        assert_eq!(report.capabilities[3].status, CapabilityStatus::NotRun);

        let serialized = serde_json::to_string(&report).unwrap();
        assert!(!serialized.contains(sensitive_path));
        assert!(!serialized.contains(sensitive_title));
        assert!(!serialized.contains(sensitive_prompt));
        assert!(!serialized.contains("exemplo"));

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn invalid_response_diagnostic_blocks_without_leaking_paths_or_titles() {
        let unix_path = "/home/exemplo/projeto/segredo.json";
        let window_title = "Janela Confidencial";

        let req = MockDiagnosticRequest {
            component_id: "freefall-win".to_string(),
            version: "0.3.0".to_string(),
            scenario: MockDiagnosticScenario::InvalidResponse,
            timeout_ms: 2_000,
            elapsed_ms: 150,
            raw_provider_output: Some(format!("json malformado em {unix_path}")),
            fictitious_window_title: Some(window_title.to_string()),
            session_temp_dir: None,
        };

        let report = run_mock_diagnostic(&req);
        assert!(!report.external_traffic_attempted);
        assert!(!report.real_input_captured);
        assert!(report.temp_cleaned);
        assert_eq!(report.capabilities[0].capability, "protocolo");
        assert_eq!(report.capabilities[0].status, CapabilityStatus::Fail);
        assert_eq!(report.capabilities[0].detail_code, "invalid_response");
        assert_eq!(report.capabilities[1].status, CapabilityStatus::NotRun);
        assert_eq!(report.capabilities[3].status, CapabilityStatus::NotRun);

        let serialized = serde_json::to_string(&report).unwrap();
        assert!(!serialized.contains(unix_path));
        assert!(!serialized.contains(window_title));
        assert!(!serialized.contains("segredo.json"));
    }

    #[test]
    fn healthy_diagnostic_passes_all_capabilities_locally() {
        let req = MockDiagnosticRequest {
            component_id: "native".to_string(),
            version: "0.9.0".to_string(),
            scenario: MockDiagnosticScenario::Healthy,
            timeout_ms: 2_000,
            elapsed_ms: 80,
            raw_provider_output: None,
            fictitious_window_title: Some("Bloco de Notas Simulado".to_string()),
            session_temp_dir: None,
        };

        let report = run_mock_diagnostic(&req);
        assert!(!report.external_traffic_attempted);
        assert!(!report.real_input_captured);
        assert!(report
            .capabilities
            .iter()
            .all(|c| c.status == CapabilityStatus::Pass));
    }
}
