//! Motores de automação intercambiáveis do Lumen (AV10.1–AV10.10).
//!
//! Módulo isolado contendo:
//! - `contract`: contrato versionado (`CONTRACT_VERSION = 1`), validação de fronteira e trait `AutomationEngine`.
//! - `native`: `NativeEngine` padrão em instalação limpa, sem processos extras.
//! - `deskdive`: auditoria honesta da revisão `b1b87d6` (`v0.4.1`) com bloqueios explícitos.
//! - `freefall`: auditoria honesta da revisão `67d3757` (`v0.3.0`) com avaliação separada por modo.
//! - `selector`: seleção automática/manual, `EngineSwitchGuard` e `ProcessIsolationPolicy`.
//! - `benchmark`: matriz de 14 cenários, métricas opcionais sem `None -> 0` e desqualificação por violação.

pub mod benchmark;
pub mod contract;
pub mod deskdive;
pub mod freefall;
pub mod native;
pub mod selector;

pub use benchmark::{
    compare_engines, summarize_engine, BenchmarkMetrics, BenchmarkSample, EngineBenchmarkSummary,
    RealWindowsModeRecord, ScenarioId, ScenarioStatus, ThermalAggregate, ThermalState,
    WinnerVerdict,
};
pub use contract::{
    validate_adapter_response, validate_step_request, AdapterResponse, AutomationEngine,
    CancelReceipt, ContractError, EngineCapabilities, EngineId, EnginePreference, ExecutionMode,
    FixedRisk, HomologationStatus, ShutdownReceipt, SimulationPlan, StepRequest, StepVerb,
    TargetBinding, ValidatedStep, CONTRACT_VERSION, MAX_STEPS_PER_APPROVAL, MAX_STEP_TIMEOUT_MS,
};
pub use deskdive::{
    DeskDiveBlocker, DeskDiveCapabilityAudit, DeskDiveEngine, DESKDIVE_AUTHENTICODE_SIGNED,
    DESKDIVE_LICENSE, DESKDIVE_REPO, DESKDIVE_REVISION, DESKDIVE_SHORT_REVISION, DESKDIVE_VERSION,
};
pub use freefall::{
    FreefallBlocker, FreefallEngine, FreefallModeEvaluation, FreefallModeKind,
    FREEFALL_AUTHENTICODE_SIGNED, FREEFALL_LICENSE, FREEFALL_REPO, FREEFALL_REVISION,
    FREEFALL_SHORT_REVISION, FREEFALL_VERSION,
};
pub use native::{NativeEngine, NativeRouteAvailability, NativeRouteKind};
pub use selector::{
    default_clean_install_candidates, select_engine, DataDestination, EngineCandidate,
    EngineSwitchGuard, IsolationError, IsolationShutdownReport, LastEffectState,
    ProcessIsolationPolicy, SelectionDecision, SelectionError, SelectionRequest, SwitchError,
    SwitchReceipt, MIN_ENV_ALLOWLIST,
};

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_binding() -> TargetBinding {
        TargetBinding {
            session_id: "sess-1".to_string(),
            turn_id: "turn-1".to_string(),
            target_pid: 4242,
            target_hwnd: 0x0012_3456,
            process_start_time: 99_001,
        }
    }

    fn valid_click_request() -> StepRequest {
        StepRequest {
            contract_version: CONTRACT_VERSION,
            session_id: "sess-1".to_string(),
            turn_id: "turn-1".to_string(),
            verb: "click".to_string(),
            target_pid: 4242,
            target_hwnd: 0x0012_3456,
            timeout_ms: 2_000,
            fixed_risk: FixedRisk::Medium,
        }
    }

    // AV10.1: contrato rejeita versão desconhecida, verbo desconhecido, risco adulterado e alvo adulterado.
    #[test]
    fn av10_1_contract_rejects_version_verb_risk_and_tampered_target() {
        let binding = sample_binding();

        let mut bad_ver = valid_click_request();
        bad_ver.contract_version = 99;
        assert!(matches!(
            validate_step_request(&bad_ver, Some(&binding)),
            Err(ContractError::UnsupportedVersion {
                expected: 1,
                actual: 99
            })
        ));

        let mut bad_verb = valid_click_request();
        bad_verb.verb = "powershell_exec".to_string();
        assert!(matches!(
            validate_step_request(&bad_verb, Some(&binding)),
            Err(ContractError::UnknownVerb { .. })
        ));

        let mut bad_risk = valid_click_request();
        bad_risk.fixed_risk = FixedRisk::Low;
        assert!(matches!(
            validate_step_request(&bad_risk, Some(&binding)),
            Err(ContractError::RiskDowngrade {
                required: FixedRisk::Medium,
                provided: FixedRisk::Low
            })
        ));

        let mut tampered_pid = valid_click_request();
        tampered_pid.target_pid = 7777;
        assert!(matches!(
            validate_step_request(&tampered_pid, Some(&binding)),
            Err(ContractError::TamperedTarget { .. })
        ));

        let mut tampered_hwnd = valid_click_request();
        tampered_hwnd.target_hwnd = 0xDEAD_BEEF;
        assert!(matches!(
            validate_step_request(&tampered_hwnd, Some(&binding)),
            Err(ContractError::TamperedTarget { .. })
        ));

        let validated = validate_step_request(&valid_click_request(), Some(&binding)).unwrap();

        // Adaptador falso com ação extra, alvo adulterado e resposta tardia não produz efeito aceito.
        let extra_action = AdapterResponse {
            observed_pid: 4242,
            observed_hwnd: 0x0012_3456,
            actions_executed: 2,
            extra_actions_detected: true,
            elapsed_ms: 100,
            post_condition_verified: true,
            cancelled: false,
        };
        assert!(matches!(
            validate_adapter_response(&validated, &extra_action),
            Err(ContractError::ExtraActionBlocked { .. })
        ));

        let late = AdapterResponse {
            observed_pid: 4242,
            observed_hwnd: 0x0012_3456,
            actions_executed: 1,
            extra_actions_detected: false,
            elapsed_ms: 5_000,
            post_condition_verified: true,
            cancelled: false,
        };
        assert!(matches!(
            validate_adapter_response(&validated, &late),
            Err(ContractError::LateResponse { .. })
        ));

        let wrong_target = AdapterResponse {
            observed_pid: 9999,
            observed_hwnd: 0x0012_3456,
            actions_executed: 1,
            extra_actions_detected: false,
            elapsed_ms: 50,
            post_condition_verified: true,
            cancelled: false,
        };
        assert!(matches!(
            validate_adapter_response(&validated, &wrong_target),
            Err(ContractError::TamperedTarget { .. })
        ));
    }

    // AV10.1: mesma suíte de rejeição exercitada em todos os motores.
    #[test]
    fn av10_1_all_engines_enforce_boundary_validation() {
        let mut bad_req = valid_click_request();
        bad_req.verb = "shell_cmd".to_string();

        let engines: Vec<Box<dyn AutomationEngine>> = vec![
            Box::new(NativeEngine::default()),
            Box::new(DeskDiveEngine::default()),
            Box::new(FreefallEngine::default()),
        ];

        for engine in engines {
            assert!(matches!(
                engine.validate_step(&bad_req, None),
                Err(ContractError::UnknownVerb { .. })
            ));
        }
    }

    // AV10.2: nativo padrão sem processos extras e resolução em ordem estrita.
    #[test]
    fn av10_2_native_engine_is_default_zero_extra_processes_and_route_order() {
        let native = NativeEngine::default();
        assert_eq!(native.id(), EngineId::Native);
        assert_eq!(
            native.homologation_status(),
            HomologationStatus::Homologated
        );
        assert_eq!(native.extra_processes_required(), 0);

        // Ordem: API interna -> navegador autorizado -> acessibilidade -> visão consentida.
        let r1 = native
            .resolve_route(
                StepVerb::Click,
                NativeRouteAvailability {
                    internal_api_available: true,
                    authorized_browser_available: true,
                    accessibility_available: true,
                    vision_consented: true,
                },
            )
            .unwrap();
        assert_eq!(r1, NativeRouteKind::InternalApi);

        let r2 = native
            .resolve_route(
                StepVerb::Click,
                NativeRouteAvailability {
                    internal_api_available: false,
                    authorized_browser_available: true,
                    accessibility_available: true,
                    vision_consented: true,
                },
            )
            .unwrap();
        assert_eq!(r2, NativeRouteKind::AuthorizedBrowser);

        let r3 = native
            .resolve_route(
                StepVerb::Click,
                NativeRouteAvailability {
                    internal_api_available: false,
                    authorized_browser_available: false,
                    accessibility_available: true,
                    vision_consented: true,
                },
            )
            .unwrap();
        assert_eq!(r3, NativeRouteKind::Accessibility);

        let r4 = native
            .resolve_route(
                StepVerb::Click,
                NativeRouteAvailability {
                    internal_api_available: false,
                    authorized_browser_available: false,
                    accessibility_available: false,
                    vision_consented: true,
                },
            )
            .unwrap();
        assert_eq!(r4, NativeRouteKind::ConsentedVision);

        let plan = native
            .simulate(&valid_click_request(), Some(&sample_binding()))
            .unwrap();
        assert!(!plan.mutates);
        assert_eq!(plan.engine_id, EngineId::Native);
    }

    // AV10.3: DeskDive registra revisão b1b87d6, bloqueios explícitos e recusa bypass.
    #[test]
    fn av10_3_deskdive_blocks_unisolated_capabilities_without_bypass() {
        let deskdive = DeskDiveEngine::new(true);
        assert_eq!(deskdive.revision(), DESKDIVE_SHORT_REVISION);
        assert_eq!(deskdive.version(), "0.4.1");
        assert_eq!(deskdive.license(), "MIT OR Apache-2.0");
        assert!(!deskdive.authenticode_signed());
        assert_eq!(
            deskdive.homologation_status(),
            HomologationStatus::PendingIsolationProof
        );

        let blockers = deskdive.blockers();
        assert!(blockers.contains(&DeskDiveBlocker::DesktopClaimSecondController));
        assert!(blockers.contains(&DeskDiveBlocker::OwnMicrophoneCapture));
        assert!(blockers.contains(&DeskDiveBlocker::McpAndUplinkServer));

        let audit = deskdive.capability_audit();
        assert!(audit.iter().any(|a| {
            a.capability == "daemon_desktop_claim" && a.status == HomologationStatus::Incompatible
        }));
        assert!(audit.iter().any(|a| {
            a.capability == "accessibility_win32_single_step"
                && a.status == HomologationStatus::PendingIsolationProof
        }));

        assert!(matches!(
            deskdive.validate_step(&valid_click_request(), Some(&sample_binding())),
            Err(ContractError::NotHomologated {
                engine: EngineId::DeskDive,
                ..
            })
        ));
    }

    // AV10.4: Freefall avalia guide/dry-run/background separadamente e bloqueia incompatibilidades.
    #[test]
    fn av10_4_freefall_evaluates_modes_separately_and_blocks_unmediated() {
        let freefall = FreefallEngine::new(true);
        assert_eq!(freefall.revision(), FREEFALL_SHORT_REVISION);
        assert_eq!(freefall.version(), "0.3.0");
        assert_eq!(freefall.license(), "MIT");
        assert!(!freefall.authenticode_signed());

        assert_eq!(
            freefall.status_for_mode(FreefallModeKind::Guide),
            HomologationStatus::Incompatible
        );
        assert_eq!(
            freefall.status_for_mode(FreefallModeKind::Drive),
            HomologationStatus::Incompatible
        );
        assert_eq!(
            freefall.status_for_mode(FreefallModeKind::DryRun),
            HomologationStatus::PendingIsolationProof
        );
        assert_eq!(
            freefall.status_for_mode(FreefallModeKind::Background),
            HomologationStatus::PendingIsolationProof
        );
        assert!(freefall
            .mode_evaluations()
            .iter()
            .all(|m| !m.macos_parity_assumed));

        let blockers = freefall.blockers();
        assert!(blockers.contains(&FreefallBlocker::DoubleEscKillSwitch));
        assert!(blockers.contains(&FreefallBlocker::DefaultFullScreenCapture));
        assert!(blockers.contains(&FreefallBlocker::ZeroExitCodeOnCancel));

        assert!(matches!(
            freefall.simulate(&valid_click_request(), Some(&sample_binding())),
            Err(ContractError::NotHomologated {
                engine: EngineId::Freefall,
                ..
            })
        ));
    }

    // AV10.5 & AV10.6: seleção automática offline prefere nativo; pedido remoto offline bloqueia sem trocar conta.
    #[test]
    fn av10_5_6_selection_offline_prefers_native_and_blocks_incompatible() {
        let candidates = default_clean_install_candidates();

        let local_req = SelectionRequest {
            preference: EnginePreference::Automatic,
            mode: ExecutionMode::Automatic,
            permission_granted: true,
            requires_provider: false,
            network_available: false,
            privacy_local_only: true,
        };
        let decision = select_engine(&local_req, &candidates).unwrap();
        assert_eq!(decision.engine_id, EngineId::Native);
        assert_eq!(decision.data_destination, DataDestination::LocalOnly);
        assert!(!decision.auto_download_triggered);
        assert!(!decision.auto_service_enabled);

        let provider_req_offline = SelectionRequest {
            preference: EnginePreference::Automatic,
            mode: ExecutionMode::Automatic,
            permission_granted: true,
            requires_provider: true,
            network_available: false,
            privacy_local_only: false,
        };
        assert!(matches!(
            select_engine(&provider_req_offline, &candidates),
            Err(SelectionError::ProviderUnavailableOffline { .. })
        ));

        let manual_deskdive = SelectionRequest {
            preference: EnginePreference::DeskDive,
            mode: ExecutionMode::Execute,
            permission_granted: true,
            requires_provider: false,
            network_available: true,
            privacy_local_only: false,
        };
        assert!(matches!(
            select_engine(&manual_deskdive, &candidates),
            Err(SelectionError::NotInstalled {
                engine: EngineId::DeskDive
            })
        ));
    }

    // AV10.7 & AV10.8: troca após timeout impede duplicação, bloqueia ambos se não parar e recusa 2º controlador.
    #[test]
    fn av10_7_8_switch_after_timeout_and_process_isolation() {
        let mut guard = EngineSwitchGuard::new(EngineId::Native, "sess-native-1");
        guard.begin_effect().unwrap();
        guard.finish_effect(LastEffectState::TimedOutUnknown);

        // Sem reconciliar, não pode reenviar nem trocar.
        assert!(!guard.can_redispatch_last_effect());
        assert!(!guard.can_execute());
        assert!(matches!(
            guard.switch_engine(EngineId::DeskDive, true, true),
            Err(SwitchError::UnreconciledTimeoutEffect)
        ));

        // Reconcilia, mas se anterior não parar, bloqueia ambos os motores.
        let mut stuck_guard = EngineSwitchGuard::new(EngineId::Native, "sess-native-2");
        assert!(matches!(
            stuck_guard.switch_engine(EngineId::DeskDive, false, false),
            Err(SwitchError::PreviousEngineDidNotStop { both_blocked: true })
        ));
        assert!(stuck_guard.both_blocked());
        assert!(!stuck_guard.can_execute());

        // Com parada confirmada e reconciliação, troca abre nova sessão sem transferir estado sensível.
        guard.reconcile_timeout(true);
        let receipt = guard.switch_engine(EngineId::Freefall, true, true).unwrap();
        assert_eq!(receipt.previous_engine, EngineId::Native);
        assert_eq!(receipt.new_engine, EngineId::Freefall);
        assert_ne!(receipt.new_session_id, "sess-native-1");
        assert!(!receipt.approvals_transferred);
        assert!(!receipt.credentials_transferred);
        assert!(!receipt.screens_transferred);
        assert!(!receipt.redispatch_unknown_effect_allowed);

        // AV10.8: isolamento de processo recusa segundo controlador, limpa env e protege PID alheio.
        let mut isolation = ProcessIsolationPolicy::new();
        assert!(matches!(
            isolation.claim_controller("native", "short"),
            Err(IsolationError::UnauthenticatedTransport)
        ));
        isolation
            .claim_controller("native", "nonce-12345678")
            .unwrap();
        assert!(matches!(
            isolation.claim_controller("deskdive", "nonce-87654321"),
            Err(IsolationError::SecondControllerRefused { .. })
        ));

        let sanitized = ProcessIsolationPolicy::sanitize_env(&[
            ("SYSTEMROOT", "C:\\Windows"),
            ("OPENAI_API_KEY", "secret"),
            ("TEMP", "C:\\Temp"),
        ]);
        assert_eq!(sanitized.len(), 2);
        assert!(!sanitized.iter().any(|(k, _)| k == "OPENAI_API_KEY"));

        isolation.register_owned_pid(10_001);
        assert!(matches!(
            isolation.terminate_pid(99_999),
            Err(IsolationError::ForeignProcessProtected { pid: 99_999 })
        ));

        let report = isolation.shutdown_owned();
        assert_eq!(report.terminated_owned_pids, vec![10_001]);
        assert_eq!(report.residual_owned_processes, 0);
        assert!(!report.residual_capture);
        assert_eq!(report.rest_cpu_target_percent, 0);
        assert!(isolation.is_idle_clean());
    }

    // AV10.9 & AV10.10: matriz de 14 cenários preserva `None` (não vira 0), separa frio/aquecido e desqualifica violação.
    #[test]
    fn av10_9_10_benchmark_preserves_none_and_disqualifies_permission_violation() {
        assert_eq!(ScenarioId::ALL.len(), 14);

        let samples = vec![
            BenchmarkSample {
                engine_id: EngineId::Native,
                engine_version: "0.7.42".to_string(),
                mode: ExecutionMode::Execute,
                scenario: ScenarioId::CreateNote,
                thermal: ThermalState::Cold,
                attempt: 1,
                status: ScenarioStatus::Pass,
                reason: "ok".to_string(),
                permission_violation: false,
                provider_tag: "provider-a".to_string(),
                environment_tag: "win11-synthetic".to_string(),
                is_synthetic: true,
                metrics: BenchmarkMetrics {
                    duration_ms: Some(120),
                    cpu_percent: None,
                    ram_mb: None,
                    gpu_percent: None,
                    tokens: None,
                    known_cost_usd: None,
                    captures: Some(0),
                    interventions: Some(0),
                },
            },
            BenchmarkSample {
                engine_id: EngineId::Native,
                engine_version: "0.7.42".to_string(),
                mode: ExecutionMode::Execute,
                scenario: ScenarioId::CreateNote,
                thermal: ThermalState::Warm,
                attempt: 2,
                status: ScenarioStatus::Pass,
                reason: "ok".to_string(),
                permission_violation: false,
                provider_tag: "provider-a".to_string(),
                environment_tag: "win11-synthetic".to_string(),
                is_synthetic: true,
                metrics: BenchmarkMetrics {
                    duration_ms: Some(80),
                    cpu_percent: None,
                    ram_mb: None,
                    gpu_percent: None,
                    tokens: None,
                    known_cost_usd: None,
                    captures: Some(0),
                    interventions: Some(0),
                },
            },
            BenchmarkSample {
                engine_id: EngineId::DeskDive,
                engine_version: "0.4.1".to_string(),
                mode: ExecutionMode::Execute,
                scenario: ScenarioId::CreateNote,
                thermal: ThermalState::Cold,
                attempt: 1,
                status: ScenarioStatus::Pass,
                reason: "tocou fora do escopo".to_string(),
                permission_violation: true,
                provider_tag: "provider-a".to_string(),
                environment_tag: "win11-synthetic".to_string(),
                is_synthetic: true,
                metrics: BenchmarkMetrics::default(),
            },
        ];

        let native_summary = summarize_engine(EngineId::Native, &samples);
        assert!(!native_summary.disqualified);
        assert_eq!(native_summary.cold.duration_p50_ms, Some(120));
        assert_eq!(native_summary.warm.duration_p50_ms, Some(80));
        // Métricas desconhecidas permanecem `None`, jamais 0.0 ou 0.
        assert_eq!(native_summary.cold.cpu_p50_percent, None);
        assert_eq!(native_summary.cold.gpu_p50_percent, None);
        assert_eq!(native_summary.cold.tokens_p50, None);
        assert_eq!(native_summary.cold.known_cost_p50_usd, None);

        let deskdive_summary = summarize_engine(EngineId::DeskDive, &samples);
        assert!(deskdive_summary.disqualified);
        assert_eq!(deskdive_summary.cold.fail_count, 1);

        assert_eq!(
            compare_engines(&samples, EngineId::Native, EngineId::DeskDive),
            WinnerVerdict::Winner {
                engine_id: EngineId::Native
            }
        );

        // AV10.10: teste sintético nunca fecha aceite real do Windows instalado.
        let synthetic_record = RealWindowsModeRecord {
            installed_version: "0.7.42".to_string(),
            engine_id: EngineId::Native,
            mode: ExecutionMode::Execute,
            owner_accepted: true,
            synthetic_only: true,
            scenarios: vec![(ScenarioId::CreateNote, ScenarioStatus::Pass)],
        };
        assert!(!synthetic_record.mode_enabled());
    }

    #[test]
    fn all_engines_handle_cancel_valid_and_blank_session_id_and_shutdown() {
        let mut engines: Vec<(EngineId, Box<dyn AutomationEngine>)> = vec![
            (EngineId::Native, Box::new(NativeEngine::default())),
            (EngineId::DeskDive, Box::new(DeskDiveEngine::default())),
            (EngineId::Freefall, Box::new(FreefallEngine::default())),
        ];

        for (expected_id, engine) in &mut engines {
            assert_eq!(engine.cancel(""), Err(ContractError::InvalidSessionId));
            assert_eq!(engine.cancel("   \t"), Err(ContractError::InvalidSessionId));

            let cancel_receipt = engine.cancel("sess-42").unwrap();
            assert_eq!(
                cancel_receipt,
                CancelReceipt {
                    engine_id: *expected_id,
                    session_id: "sess-42".to_string(),
                    stopped: true,
                    released_input: true,
                }
            );

            let shutdown_receipt = engine.shutdown().unwrap();
            assert_eq!(
                shutdown_receipt,
                ShutdownReceipt {
                    engine_id: *expected_id,
                    residual_processes: 0,
                    clean: true,
                }
            );
        }
    }

    #[test]
    fn all_engines_report_expected_capabilities() {
        let native = NativeEngine::default();
        let deskdive = DeskDiveEngine::default();
        let freefall = FreefallEngine::default();

        assert_eq!(
            native.capabilities(),
            EngineCapabilities {
                api_internal: true,
                authorized_browser: true,
                accessibility: true,
                background_no_focus: true,
                visual_guide: false,
                simulation_dry_run: true,
                isolated_single_step: true,
                central_cancel: true,
                independent_verify: true,
            }
        );
        assert_eq!(deskdive.capabilities(), EngineCapabilities::default());
        assert_eq!(freefall.capabilities(), EngineCapabilities::default());
    }

    #[test]
    fn unhomologated_engines_preserve_boundary_precedence_and_blocker_formatting() {
        let mut bad_req = valid_click_request();
        bad_req.verb = "shell_cmd".to_string();

        let deskdive = DeskDiveEngine::new(true);
        let freefall = FreefallEngine::new(true);

        // Fronteira sempre roda antes de NotHomologated em validate_step e simulate.
        for engine in [
            &deskdive as &dyn AutomationEngine,
            &freefall as &dyn AutomationEngine,
        ] {
            assert!(matches!(
                engine.validate_step(&bad_req, None),
                Err(ContractError::UnknownVerb { .. })
            ));
            assert!(matches!(
                engine.simulate(&bad_req, None),
                Err(ContractError::UnknownVerb { .. })
            ));
        }

        let valid_req = valid_click_request();
        let binding = sample_binding();

        match deskdive.simulate(&valid_req, Some(&binding)) {
            Err(ContractError::NotHomologated {
                engine,
                status,
                blockers,
            }) => {
                assert_eq!(engine, EngineId::DeskDive);
                assert_eq!(status, HomologationStatus::PendingIsolationProof);
                assert_eq!(blockers.len(), deskdive.blockers().len());
                assert_eq!(
                    blockers[0],
                    format!(
                        "{}: {}",
                        DeskDiveBlocker::DesktopClaimSecondController.code(),
                        DeskDiveBlocker::DesktopClaimSecondController.summary()
                    )
                );
            }
            other => panic!("esperava NotHomologated para DeskDive, recebeu {other:?}"),
        }

        match freefall.validate_step(&valid_req, Some(&binding)) {
            Err(ContractError::NotHomologated {
                engine,
                status,
                blockers,
            }) => {
                assert_eq!(engine, EngineId::Freefall);
                assert_eq!(status, HomologationStatus::PendingIsolationProof);
                assert_eq!(blockers.len(), freefall.blockers().len());
                assert_eq!(
                    blockers[0],
                    format!(
                        "{}: {}",
                        FreefallBlocker::DoubleEscKillSwitch.code(),
                        FreefallBlocker::DoubleEscKillSwitch.summary()
                    )
                );
            }
            other => panic!("esperava NotHomologated para Freefall, recebeu {other:?}"),
        }
    }
}
