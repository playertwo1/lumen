// Simulação somente leitura de 7 dias para testar um vigia antes de salvar (O5 / A4).
// Módulo puro: não faz E/S, não grava estado, não chama modelo, não cria timer e não registra
// conteúdo privado em log. Reutiliza as regras de validação de `estado::clean_target` e a
// deduplicação de `motor::evaluate`.

use std::collections::HashSet;

use serde::Serialize;

use super::ci::{CiRun, CiState};
use super::estado::{clamp_interval, Kind, DEFAULT_COOLDOWN_MIN, MIN_MS, QUOTA_LOW_PCT};

/// Janela fixa da simulação histórica: 7 dias.
pub const WINDOW_DAYS: i64 = 7;
pub const WINDOW_MS: i64 = WINDOW_DAYS * 86_400_000;
/// Quantidade máxima de eventos detalhados devolvidos na prévia inline.
pub const MAX_PREVIEW_ITEMS: usize = 10;

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TestItem {
    /// Timestamp em ms (0 quando o item não tem horário específico).
    pub at_ms: i64,
    /// Commit curto (apenas CI).
    #[serde(skip_serializing_if = "String::is_empty")]
    pub sha: String,
    /// Nome do workflow (apenas CI).
    #[serde(skip_serializing_if = "String::is_empty")]
    pub workflow: String,
    /// Rótulo curto em pt-BR para exibição via `textContent`.
    pub detail: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TestPreview {
    pub kind: Kind,
    pub target: String,
    pub window_days: i64,
    /// Quantos alertas teriam disparado na janela de 7 dias.
    pub total: usize,
    /// Até 10 eventos mais recentes, em ordem decrescente de horário.
    pub items: Vec<TestItem>,
    /// Nota opcional em pt-BR sobre cobertura ou limite da fonte local.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

/// Início da janela de 7 dias (inclusivo).
pub fn window_start(now_ms: i64) -> i64 {
    now_ms.saturating_sub(WINDOW_MS)
}

/// Bloqueia chamadas externas ao `gh` quando as integrações estão pausadas.
pub fn check_ci_paused(paused: bool) -> Result<(), String> {
    if paused {
        Err(
            "As integrações estão pausadas. Retome as integrações para testar um vigia de CI."
                .to_string(),
        )
    } else {
        Ok(())
    }
}

/// Simula um vigia de CI sobre as execuções recentes devolvidas pelo `gh` na janela de 7 dias.
/// Deduplica por `run_key` (mesma semântica de `motor::evaluate`), ordena do mais recente ao mais
/// antigo e limita os itens detalhados a `MAX_PREVIEW_ITEMS`.
pub fn simulate_ci(target: &str, runs: &[CiRun], now_ms: i64) -> TestPreview {
    let since = window_start(now_ms);
    let mut failed: Vec<&CiRun> = runs
        .iter()
        .filter(|r| r.info.state == CiState::Failed && r.created_at_ms >= since)
        .collect();
    failed.sort_by_key(|a| std::cmp::Reverse(a.created_at_ms));

    let mut seen: HashSet<&str> = HashSet::new();
    let mut matched: Vec<TestItem> = Vec::new();
    for r in failed {
        if r.info.run_key.is_empty() || !seen.insert(r.info.run_key.as_str()) {
            continue;
        }
        matched.push(TestItem {
            at_ms: r.created_at_ms,
            sha: r.info.sha.clone(),
            workflow: r.info.workflow.clone(),
            detail: r.info.branch.clone(),
        });
    }

    let total = matched.len();
    matched.truncate(MAX_PREVIEW_ITEMS);
    let note = if runs.len() >= 30 {
        Some("Analisadas até 30 execuções recentes do gh nos últimos 7 dias.".to_string())
    } else {
        None
    };

    TestPreview {
        kind: Kind::Ci,
        target: target.to_string(),
        window_days: WINDOW_DAYS,
        total,
        items: matched,
        note,
    }
}

/// Simula um vigia de mensagens do WhatsApp pessoal. Recebe apenas `(id_em_hash, ts_ms)` das
/// mensagens recebidas (`!from_me`) — nenhum texto de conversa entra aqui.
pub fn simulate_messages(
    target: &str,
    incoming: &[(String, i64)],
    partial_copy: bool,
    now_ms: i64,
) -> TestPreview {
    let since = window_start(now_ms);
    let mut recent: Vec<(&str, i64)> = incoming
        .iter()
        .filter(|(_, ts)| *ts >= since)
        .map(|(k, ts)| (k.as_str(), *ts))
        .collect();
    recent.sort_by_key(|a| std::cmp::Reverse(a.1));

    let mut seen: HashSet<&str> = HashSet::new();
    let mut matched: Vec<TestItem> = Vec::new();
    for (key, ts) in recent {
        if key.is_empty() || !seen.insert(key) {
            continue;
        }
        matched.push(TestItem {
            at_ms: ts,
            sha: String::new(),
            workflow: String::new(),
            detail: "Mensagem recebida".to_string(),
        });
    }

    let total = matched.len();
    matched.truncate(MAX_PREVIEW_ITEMS);
    let note = partial_copy
        .then(|| "A cópia local cifrada desta conversa contém um recorte parcial.".to_string());

    TestPreview {
        kind: Kind::Message,
        target: target.to_string(),
        window_days: WINDOW_DAYS,
        total,
        items: matched,
        note,
    }
}

/// Simula um vigia de palavra-chave em grupo do WhatsApp na janela de 7 dias.
/// Recebe apenas `(id_em_hash, ts_ms)` das mensagens recebidas que casaram com as palavras-chave —
/// nenhum texto de conversa nem palavra-chave entra aqui.
/// Aplica deduplicação e espera mínima (`cooldown_min`) em ordem cronológica, devolvendo os
/// alertas disparados do mais recente ao mais antigo.
pub fn simulate_group_keyword(
    target: &str,
    matched_incoming: &[(String, i64)],
    cooldown_min: i64,
    partial_copy: bool,
    now_ms: i64,
) -> TestPreview {
    let since = window_start(now_ms);
    let cooldown_ms = if cooldown_min > 0 {
        clamp_interval(cooldown_min)
    } else {
        DEFAULT_COOLDOWN_MIN
    } * MIN_MS;

    let mut recent: Vec<(&str, i64)> = matched_incoming
        .iter()
        .filter(|(_, ts)| *ts >= since)
        .map(|(k, ts)| (k.as_str(), *ts))
        .collect();
    recent.sort_by_key(|(_, ts)| *ts);

    let mut seen: HashSet<&str> = HashSet::new();
    let mut last_alert_ms: Option<i64> = None;
    let mut fired: Vec<TestItem> = Vec::new();
    for (key, ts) in recent {
        if key.is_empty() || !seen.insert(key) {
            continue;
        }
        if let Some(last) = last_alert_ms {
            if ts.saturating_sub(last) < cooldown_ms {
                continue;
            }
        }
        last_alert_ms = Some(ts);
        fired.push(TestItem {
            at_ms: ts,
            sha: String::new(),
            workflow: String::new(),
            detail: "Palavra-chave detectada no grupo".to_string(),
        });
    }

    fired.reverse();
    let total = fired.len();
    fired.truncate(MAX_PREVIEW_ITEMS);
    let note = partial_copy
        .then(|| "A cópia local cifrada desta conversa contém um recorte parcial.".to_string());

    TestPreview {
        kind: Kind::GroupKeyword,
        target: target.to_string(),
        window_days: WINDOW_DAYS,
        total,
        items: fired,
        note,
    }
}

/// Simula um vigia de e-mail sobre o cache atual do MailCraft (`mail::quadro`). Recebe apenas
/// `(id_em_hash, date_ms)` dos não lidos que casam com o remetente e `oldest_ms` do cache.
pub fn simulate_mail(
    target: &str,
    unread_matches: &[(String, i64)],
    oldest_cache_ms: i64,
    now_ms: i64,
) -> TestPreview {
    let since = window_start(now_ms);
    let mut recent: Vec<(&str, i64)> = unread_matches
        .iter()
        .filter(|(_, ts)| *ts >= since)
        .map(|(k, ts)| (k.as_str(), *ts))
        .collect();
    recent.sort_by_key(|a| std::cmp::Reverse(a.1));

    let mut seen: HashSet<&str> = HashSet::new();
    let mut matched: Vec<TestItem> = Vec::new();
    for (key, ts) in recent {
        if key.is_empty() || !seen.insert(key) {
            continue;
        }
        matched.push(TestItem {
            at_ms: ts,
            sha: String::new(),
            workflow: String::new(),
            detail: "E-mail não lido".to_string(),
        });
    }

    let total = matched.len();
    matched.truncate(MAX_PREVIEW_ITEMS);
    let note = if oldest_cache_ms > since {
        Some(
            "O cache atual do MailCraft cobre menos de 7 dias; exibindo apenas os e-mails carregados."
                .to_string(),
        )
    } else {
        None
    };

    TestPreview {
        kind: Kind::Mail,
        target: target.to_string(),
        window_days: WINDOW_DAYS,
        total,
        items: matched,
        note,
    }
}

/// Simula um vigia de tarefas que vencem hoje. Recebe `(chave_dedup, titulo, vence_ms)` das
/// tarefas abertas com vencimento hoje.
pub fn simulate_tasks_today(tasks: &[(String, String, i64)]) -> TestPreview {
    let mut seen: HashSet<&str> = HashSet::new();
    let mut matched: Vec<TestItem> = Vec::new();
    for (key, title, due_ms) in tasks {
        if key.is_empty() || !seen.insert(key.as_str()) {
            continue;
        }
        matched.push(TestItem {
            at_ms: *due_ms,
            sha: String::new(),
            workflow: String::new(),
            detail: title.clone(),
        });
    }
    let total = matched.len();
    matched.truncate(MAX_PREVIEW_ITEMS);

    TestPreview {
        kind: Kind::TaskToday,
        target: String::new(),
        window_days: WINDOW_DAYS,
        total,
        items: matched,
        note: Some(
            "Histórico de tarefas não é arquivado; exibindo apenas tarefas abertas com vencimento hoje."
                .to_string(),
        ),
    }
}

/// Simula um vigia de cota sobre a leitura atual (`quota_pcts`).
pub fn simulate_quota(
    claude_pct: Option<f64>,
    chatgpt_pct: Option<f64>,
    now_ms: i64,
) -> TestPreview {
    let worst = [claude_pct, chatgpt_pct]
        .into_iter()
        .flatten()
        .fold(None::<f64>, |m, v| Some(m.map_or(v, |x| x.min(v))));

    match worst {
        Some(pct) if pct < QUOTA_LOW_PCT => TestPreview {
            kind: Kind::Quota,
            target: String::new(),
            window_days: WINDOW_DAYS,
            total: 1,
            items: vec![TestItem {
                at_ms: now_ms,
                sha: String::new(),
                workflow: String::new(),
                detail: format!("Saldo atual em {}% (abaixo de 20%)", pct.round() as i64),
            }],
            note: Some(
                "Histórico de 7 dias de cota não está disponível; exibindo apenas a leitura atual."
                    .to_string(),
            ),
        },
        Some(pct) => TestPreview {
            kind: Kind::Quota,
            target: String::new(),
            window_days: WINDOW_DAYS,
            total: 0,
            items: Vec::new(),
            note: Some(format!(
                "Histórico de 7 dias de cota não está disponível; leitura atual em {}% (sem alerta agora).",
                pct.round() as i64
            )),
        },
        None => TestPreview {
            kind: Kind::Quota,
            target: String::new(),
            window_days: WINDOW_DAYS,
            total: 0,
            items: Vec::new(),
            note: Some(
                "Histórico de 7 dias de cota não está disponível e nenhuma leitura atual foi encontrada."
                    .to_string(),
            ),
        },
    }
}

/// Prévia somente leitura de um vigia de radar: valida o alvo e a permissão da fonte sem abrir o navegador.
pub fn simulate_radar(target: &str, allowed: bool, note: String) -> TestPreview {
    let detail = if allowed {
        "Fonte permitida pronta para criar referência inicial."
    } else {
        "Fonte bloqueada ou aguardando permissão."
    };
    TestPreview {
        kind: Kind::Radar,
        target: target.to_string(),
        window_days: WINDOW_DAYS,
        total: 0,
        items: vec![TestItem {
            at_ms: 0,
            sha: String::new(),
            workflow: String::new(),
            detail: detail.to_string(),
        }],
        note: Some(note),
    }
}

/// O vigia de PRs não relê o passado: a prévia só explica o que vai acontecer.
pub fn simulate_prs(target: &str, note: String) -> TestPreview {
    TestPreview {
        kind: Kind::PrStatus,
        target: target.to_string(),
        window_days: WINDOW_DAYS,
        total: 0,
        items: Vec::new(),
        note: Some(note),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vigia::ci::CiInfo;
    use crate::vigia::estado::{State, Vigia};

    const DAY_MS: i64 = 86_400_000;
    const NOW: i64 = 1_765_000_000_000;

    fn ci_run(id: i64, state: CiState, created_at_ms: i64, sha: &str, wf: &str) -> CiRun {
        CiRun {
            info: CiInfo {
                state,
                run_key: format!("ci-{id}"),
                sha: sha.to_string(),
                workflow: wf.to_string(),
                branch: "main".to_string(),
                run_id: id,
            },
            created_at_ms,
        }
    }

    #[test]
    fn ci_replay_filters_7_day_window_dedups_orders_and_caps_at_10() {
        let mut runs = vec![
            // Fora da janela (8 dias atrás): ignorada.
            ci_run(100, CiState::Failed, NOW - 8 * DAY_MS, "old0001", "CI"),
            // Passou dentro da janela: não alerta.
            ci_run(101, CiState::Passed, NOW - DAY_MS, "ok00001", "CI"),
            // Duplicada do id 102: conta só uma vez.
            ci_run(102, CiState::Failed, NOW - 2 * DAY_MS, "dup0001", "Build"),
            ci_run(102, CiState::Failed, NOW - 2 * DAY_MS, "dup0001", "Build"),
        ];
        // Mais 11 falhas distintas dentro da janela -> total 12, preview limitado a 10.
        for i in 0..11 {
            runs.push(ci_run(
                200 + i,
                CiState::Failed,
                NOW - (i + 1) * 3_600_000,
                &format!("abc{i:04}"),
                "Windows CI",
            ));
        }

        let preview = simulate_ci("dono/repo", &runs, NOW);
        assert_eq!(preview.kind, Kind::Ci);
        assert_eq!(preview.target, "dono/repo");
        assert_eq!(preview.window_days, 7);
        assert_eq!(preview.total, 12);
        assert_eq!(preview.items.len(), MAX_PREVIEW_ITEMS);
        // Mais recente primeiro.
        assert_eq!(preview.items[0].sha, "abc0000");
        assert_eq!(preview.items[0].workflow, "Windows CI");
        assert!(preview.items[0].at_ms > preview.items[1].at_ms);
    }

    #[test]
    fn message_replay_filters_window_dedups_and_never_includes_body() {
        let entries = vec![
            ("m-old".into(), NOW - 9 * DAY_MS),
            ("m-1".into(), NOW - 3 * DAY_MS),
            ("m-1".into(), NOW - 3 * DAY_MS),
            ("m-2".into(), NOW - 1_000),
        ];
        let preview = simulate_messages("0123456789abcdef", &entries, true, NOW);
        assert_eq!(preview.kind, Kind::Message);
        assert_eq!(preview.total, 2);
        assert_eq!(preview.items.len(), 2);
        assert_eq!(preview.items[0].at_ms, NOW - 1_000);
        assert_eq!(preview.items[1].at_ms, NOW - 3 * DAY_MS);
        assert_eq!(preview.items[0].detail, "Mensagem recebida");
        assert!(preview.note.as_deref().unwrap().contains("recorte parcial"));
    }

    #[test]
    fn group_keyword_replay_filters_window_dedups_applies_cooldown_and_caps_at_10() {
        let base = NOW - 5 * DAY_MS;
        let mut entries = vec![
            // Fora da janela de 7 dias: ignorada.
            ("g-old".into(), NOW - 8 * DAY_MS),
            // Primeiro alerta dispara em base.
            ("g-1".into(), base),
            // Duplicada de g-1: ignorada.
            ("g-1".into(), base),
            // 5 min depois (< 15 min de cooldown): suprimida.
            ("g-2".into(), base + 5 * MIN_MS),
            // 14 min depois (< 15 min): ainda suprimida.
            ("g-3".into(), base + 14 * MIN_MS),
            // 15 min depois (>= 15 min): dispara.
            ("g-4".into(), base + 15 * MIN_MS),
        ];
        // Mais 10 mensagens espaçadas de 30 min -> total 12 alertas, prévia limitada a 10.
        for i in 1..=10 {
            entries.push((format!("g-extra-{i}"), base + (15 + i * 30) * MIN_MS));
        }

        let preview = simulate_group_keyword("0123456789abcdef", &entries, 15, true, NOW);
        assert_eq!(preview.kind, Kind::GroupKeyword);
        assert_eq!(preview.target, "0123456789abcdef");
        assert_eq!(preview.window_days, 7);
        assert_eq!(preview.total, 12);
        assert_eq!(preview.items.len(), MAX_PREVIEW_ITEMS);
        // Ordem decrescente (mais recente primeiro).
        assert_eq!(preview.items[0].at_ms, base + (15 + 10 * 30) * MIN_MS);
        assert!(preview.items[0].at_ms > preview.items[1].at_ms);
        assert_eq!(preview.items[0].detail, "Palavra-chave detectada no grupo");
        assert!(preview.note.as_deref().unwrap().contains("recorte parcial"));

        // cooldown_min <= 0 cai no padrão DEFAULT_COOLDOWN_MIN (15 min).
        let short_entries = vec![
            ("k-1".into(), NOW - 20 * MIN_MS),
            ("k-2".into(), NOW - 10 * MIN_MS),
            ("k-3".into(), NOW - 5 * MIN_MS),
        ];
        let default_cd = simulate_group_keyword("0123456789abcdef", &short_entries, 0, false, NOW);
        assert_eq!(default_cd.total, 2);
        assert_eq!(default_cd.items[0].at_ms, NOW - 5 * MIN_MS);
        assert_eq!(default_cd.items[1].at_ms, NOW - 20 * MIN_MS);
        assert!(default_cd.note.is_none());
    }

    #[test]
    fn mail_replay_filters_window_dedups_and_notes_shorter_cache() {
        let matches = vec![
            ("e-old".into(), NOW - 10 * DAY_MS),
            ("e-1".into(), NOW - DAY_MS),
            ("e-1".into(), NOW - DAY_MS),
            ("e-2".into(), NOW - 60_000),
        ];
        // Cache cobre apenas 2 dias -> deve avisar.
        let preview = simulate_mail("ana@exemplo.com", &matches, NOW - 2 * DAY_MS, NOW);
        assert_eq!(preview.kind, Kind::Mail);
        assert_eq!(preview.total, 2);
        assert_eq!(preview.items[0].at_ms, NOW - 60_000);
        assert!(preview.note.as_deref().unwrap().contains("menos de 7 dias"));

        // Cache cobre 14 dias -> sem nota de corte.
        let full = simulate_mail("ana@exemplo.com", &matches, NOW - 14 * DAY_MS, NOW);
        assert!(full.note.is_none());
    }

    #[test]
    fn task_today_replay_dedups_and_explains_no_history() {
        let tasks = vec![
            ("2026-12-16:t-1".into(), "Revisar PR".into(), NOW),
            ("2026-12-16:t-1".into(), "Revisar PR".into(), NOW),
            ("2026-12-16:t-2".into(), "Enviar relatório".into(), 0),
        ];
        let preview = simulate_tasks_today(&tasks);
        assert_eq!(preview.kind, Kind::TaskToday);
        assert_eq!(preview.total, 2);
        assert_eq!(preview.items.len(), 2);
        assert_eq!(preview.items[0].detail, "Revisar PR");
        assert!(preview.note.as_deref().unwrap().contains("não é arquivado"));
    }

    #[test]
    fn quota_replay_checks_threshold_and_notes_no_7_day_history() {
        let low = simulate_quota(Some(45.0), Some(14.0), NOW);
        assert_eq!(low.kind, Kind::Quota);
        assert_eq!(low.total, 1);
        assert_eq!(low.items.len(), 1);
        assert!(low.items[0].detail.contains("14%"));
        assert!(low.note.as_deref().unwrap().contains("7 dias"));

        let ok = simulate_quota(Some(80.0), Some(20.0), NOW);
        assert_eq!(ok.total, 0);
        assert!(ok.items.is_empty());
        assert!(ok.note.as_deref().unwrap().contains("20%"));

        let none = simulate_quota(None, None, NOW);
        assert_eq!(none.total, 0);
        assert!(none.note.as_deref().unwrap().contains("7 dias"));
    }

    #[test]
    fn paused_blocks_ci_and_simulations_never_mutate_state() {
        assert!(check_ci_paused(true).is_err());
        assert!(check_ci_paused(false).is_ok());

        // Simulações são puras e não alteram nenhum State existente.
        let mut state = State::default();
        state.vigias.push(Vigia {
            id: "vg-1".into(),
            kind: Kind::Ci,
            target: "dono/repo".into(),
            failures: 3,
            enabled: true,
            ..Vigia::default()
        });
        let snapshot = state.clone();
        let _ = simulate_ci(
            "dono/repo",
            &[ci_run(1, CiState::Failed, NOW - 1000, "abcdef1", "CI")],
            NOW,
        );
        let _ = simulate_messages(
            "0123456789abcdef",
            &[("m-1".into(), NOW - 1000)],
            false,
            NOW,
        );
        let _ = simulate_mail(
            "ana@exemplo.com",
            &[("e-1".into(), NOW - 1000)],
            NOW - DAY_MS,
            NOW,
        );
        let _ = simulate_tasks_today(&[("2026-12-16:t-1".into(), "Tarefa".into(), 0)]);
        let _ = simulate_quota(Some(10.0), None, NOW);
        assert_eq!(state, snapshot);
    }
}
