// O vigia de CI (J9.2, J9.9): lê a última execução de um repositório pelo `gh` do dono, **sem token
// no app** (o `gh` já tem o login dele). Só status, commit curto e nome do workflow; nenhum código,
// log ou saída do projeto sai daqui.
//
// Regra: o que não foi lido não é "passou". Sem `gh`, sem rede, prazo estourado ou saída ilegível o
// estado é `Unknown`.

use std::time::Duration;

use serde_json::Value;

use crate::proativo::estado::hash_id;

const GH_TIMEOUT: Duration = Duration::from_secs(20);
const MAX_OUTPUT: usize = 64 * 1024;
const MAX_WORKFLOW_CHARS: usize = 80;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CiState {
    Passed,
    Failed,
    Running,
    /// Cancelada, pulada ou sem execuções: não é verde nem vermelho.
    Neutral,
    /// Não deu para ler.
    Unknown,
}

impl CiState {
    pub fn slug(self) -> &'static str {
        match self {
            CiState::Passed => "passed",
            CiState::Failed => "failed",
            CiState::Running => "running",
            CiState::Neutral => "neutral",
            CiState::Unknown => "unknown",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CiInfo {
    pub state: CiState,
    /// Hash da execução (identifica "esta execução já foi avisada").
    pub run_key: String,
    /// Os 7 primeiros caracteres do commit.
    pub sha: String,
    pub workflow: String,
    /// A branch da execução (só letras, números e `-_./`, até 100 caracteres), ou vazio. O conserta CI
    /// (J12.5) só age quando é a main.
    pub branch: String,
    /// O número da execução no GitHub (0 se não se leu), para o conserta CI pedir o log da falha.
    pub run_id: i64,
}

impl CiInfo {
    pub fn unknown() -> CiInfo {
        CiInfo {
            state: CiState::Unknown,
            run_key: String::new(),
            sha: String::new(),
            workflow: String::new(),
            branch: String::new(),
            run_id: 0,
        }
    }
}

fn state_of(status: &str, conclusion: &str) -> CiState {
    if status != "completed" {
        return CiState::Running;
    }
    match conclusion {
        "success" => CiState::Passed,
        "failure" | "timed_out" | "startup_failure" | "action_required" => CiState::Failed,
        "cancelled" | "skipped" | "neutral" | "stale" => CiState::Neutral,
        _ => CiState::Unknown,
    }
}

/// Uma execução de CI com o horário de criação em ms (para a simulação de 7 dias).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CiRun {
    pub info: CiInfo,
    pub created_at_ms: i64,
}

fn parse_one_run(run: &Value) -> Option<CiInfo> {
    let text = |k: &str| run.get(k).and_then(Value::as_str).unwrap_or("");
    let id = run.get("databaseId").and_then(Value::as_i64)?;
    let sha: String = text("headSha")
        .chars()
        .filter(char::is_ascii_hexdigit)
        .take(7)
        .collect();
    let workflow: String = text("workflowName")
        .chars()
        .filter(|c| !c.is_control())
        .take(MAX_WORKFLOW_CHARS)
        .collect();
    let branch: String = text("headBranch")
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | '/'))
        .take(100)
        .collect();
    Some(CiInfo {
        state: state_of(text("status"), text("conclusion")),
        run_key: hash_id("ci", &id.to_string()),
        sha,
        workflow,
        branch,
        run_id: id,
    })
}

/// A primeira execução de `gh run list --json ...`. Lista vazia é "neutro"; qualquer outra coisa
/// que não seja o formato esperado é "desconhecido".
pub fn parse_runs(json: &str) -> CiInfo {
    let Ok(Value::Array(list)) = serde_json::from_str::<Value>(json) else {
        return CiInfo::unknown();
    };
    let Some(run) = list.first() else {
        return CiInfo {
            state: CiState::Neutral,
            ..CiInfo::unknown()
        };
    };
    parse_one_run(run).unwrap_or_else(CiInfo::unknown)
}

/// Lê a lista de execuções de `gh run list --limit 30 --json ...,createdAt` filtrando por
/// `created_at_ms >= since_ms`. Devolve `None` se a saída não for um array JSON válido.
pub fn parse_recent_runs(json: &str, since_ms: i64) -> Option<Vec<CiRun>> {
    let Value::Array(list) = serde_json::from_str::<Value>(json).ok()? else {
        return None;
    };
    let mut out = Vec::new();
    for run in &list {
        let Some(info) = parse_one_run(run) else {
            continue;
        };
        let Some(created_at_ms) =
            crate::whatsapp::gateway::rfc3339_ms(run.get("createdAt").and_then(Value::as_str))
        else {
            continue;
        };
        if created_at_ms >= since_ms {
            out.push(CiRun {
                info,
                created_at_ms,
            });
        }
    }
    Some(out)
}

/// O que o `gh` devolveu (ou `None` se não rodou, falhou ou estourou o prazo) vira o resultado.
pub fn info_of(output: Option<&str>) -> CiInfo {
    output.map_or_else(CiInfo::unknown, parse_runs)
}

/// Roda `gh run list` para `repo` (já validado por `estado::clean_target`). Qualquer erro vira
/// `None`. Sem janela de console, sem entrada, com prazo e teto de saída.
async fn gh_run_list(repo: &str, limit: &str, fields: &str) -> Option<String> {
    use std::process::Stdio;
    let mut cmd = tokio::process::Command::new("gh");
    cmd.args([
        "run", "list", "--repo", repo, "--limit", limit, "--json", fields,
    ])
    .env("GH_PROMPT_DISABLED", "1")
    .env("NO_COLOR", "1")
    .stdin(Stdio::null())
    .stdout(Stdio::piped())
    .stderr(Stdio::null())
    .kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000);
    let out = tokio::time::timeout(GH_TIMEOUT, cmd.output())
        .await
        .ok()?
        .ok()?;
    if !out.status.success() || out.stdout.len() > MAX_OUTPUT {
        return None;
    }
    String::from_utf8(out.stdout).ok()
}

/// A última execução do repositório, pelo `gh` do dono.
pub async fn latest(repo: &str) -> CiInfo {
    info_of(
        gh_run_list(
            repo,
            "1",
            "databaseId,status,conclusion,headSha,workflowName,headBranch",
        )
        .await
        .as_deref(),
    )
}

/// Até 30 execuções recentes do repositório filtradas a partir de `since_ms` (somente leitura).
pub async fn recent_runs(repo: &str, since_ms: i64) -> Option<Vec<CiRun>> {
    let raw = gh_run_list(
        repo,
        "30",
        "databaseId,status,conclusion,headSha,workflowName,headBranch,createdAt",
    )
    .await?;
    parse_recent_runs(&raw, since_ms)
}

/// Quanto do log da falha vai ao ajudante (o fim, onde costuma estar o erro).
pub const MAX_LOG: usize = 12_000;

/// Os argumentos de `gh run view --log-failed`: só leitura, repositório já validado.
pub fn log_args(repo: &str, run_id: i64) -> Vec<String> {
    [
        "run",
        "view",
        &run_id.to_string(),
        "--repo",
        repo,
        "--log-failed",
    ]
    .iter()
    .map(|s| (*s).to_string())
    .collect()
}

/// O fim do log, sem caracteres de controle e cortado em `MAX_LOG` caracteres.
pub fn cauda_do_log(bruto: &str) -> String {
    let limpo: Vec<char> = bruto
        .chars()
        .filter(|c| !c.is_control() || matches!(c, '\n' | '\t'))
        .collect();
    let ini = limpo.len().saturating_sub(MAX_LOG);
    limpo[ini..].iter().collect()
}

/// O log dos passos que falharam, pelo `gh` do dono (só leitura, mesmo prazo). Qualquer erro é `None`.
pub async fn failed_log(repo: &str, run_id: i64) -> Option<String> {
    use std::process::Stdio;
    if run_id <= 0 {
        return None;
    }
    let mut cmd = tokio::process::Command::new("gh");
    cmd.args(log_args(repo, run_id))
        .env("GH_PROMPT_DISABLED", "1")
        .env("NO_COLOR", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000);
    let out = tokio::time::timeout(GH_TIMEOUT, cmd.output())
        .await
        .ok()?
        .ok()?;
    if !out.status.success() {
        return None;
    }
    Some(cauda_do_log(&String::from_utf8_lossy(&out.stdout)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(status: &str, conclusion: &str) -> String {
        format!(
            r#"[{{"databaseId":4242,"status":"{status}","conclusion":"{conclusion}","headSha":"ABCDEF0123456789abcdef0123456789abcdef01","workflowName":"CI sintético"}}]"#
        )
    }

    #[test]
    fn the_result_carries_the_right_commit_and_workflow() {
        let info = parse_runs(&run("completed", "failure"));
        assert_eq!(info.state, CiState::Failed);
        assert_eq!(info.sha, "ABCDEF0");
        assert_eq!(info.workflow, "CI sintético");
        assert!(info.run_key.starts_with("ci-"));
        assert_eq!(
            info.run_key,
            parse_runs(&run("completed", "failure")).run_key
        );
    }

    #[test]
    fn each_conclusion_maps_to_one_state() {
        assert_eq!(
            parse_runs(&run("completed", "success")).state,
            CiState::Passed
        );
        assert_eq!(
            parse_runs(&run("completed", "timed_out")).state,
            CiState::Failed
        );
        assert_eq!(
            parse_runs(&run("completed", "cancelled")).state,
            CiState::Neutral
        );
        assert_eq!(parse_runs(&run("in_progress", "")).state, CiState::Running);
        assert_eq!(
            parse_runs(&run("completed", "algo-novo")).state,
            CiState::Unknown
        );
        assert_eq!(parse_runs("[]").state, CiState::Neutral);
    }

    #[test]
    fn a_network_failure_is_never_green() {
        // O `gh` não rodou, saiu com erro ou estourou o prazo: `None`.
        assert_eq!(info_of(None).state, CiState::Unknown);
        assert_ne!(info_of(None).state, CiState::Passed);
        // Saída que não é a lista esperada (mensagem de erro, HTML, vazio).
        for garbage in [
            "",
            "error connecting to api.github.com",
            "{\"message\":\"Bad credentials\"}",
            "[{}]",
            "[{\"databaseId\":\"x\"}]",
        ] {
            assert_eq!(info_of(Some(garbage)).state, CiState::Unknown, "{garbage}");
        }
    }

    #[test]
    fn the_branch_and_the_run_number_are_read_for_the_ci_fixer() {
        let json = r#"[{"databaseId":77,"status":"completed","conclusion":"failure","headSha":"abcdef0123","workflowName":"CI","headBranch":"main"}]"#;
        let info = parse_runs(json);
        assert_eq!((info.branch.as_str(), info.run_id), ("main", 77));
        let sujo = r#"[{"databaseId":1,"status":"completed","conclusion":"failure","headSha":"ab","workflowName":"CI","headBranch":"x; rm -rf /"}]"#;
        assert_eq!(parse_runs(sujo).branch, "xrm-rf/");
        assert_eq!(
            parse_runs(&run("completed", "failure")).branch,
            "",
            "sem o campo, sem branch"
        );
    }

    #[test]
    fn the_failed_log_is_read_only_and_only_its_tail_goes_on() {
        let a = log_args("dono/repo", 77);
        assert_eq!(
            a,
            ["run", "view", "77", "--repo", "dono/repo", "--log-failed"]
        );
        let longo = format!("{}FIM\u{7}", "x".repeat(MAX_LOG * 2));
        let c = cauda_do_log(&longo);
        assert_eq!(c.chars().count(), MAX_LOG);
        assert!(c.ends_with("FIM"));
    }

    #[test]
    fn the_workflow_name_is_cleaned_and_capped() {
        let json = format!(
            r#"[{{"databaseId":1,"status":"completed","conclusion":"success","headSha":"zz12","workflowName":"{}\u0007"}}]"#,
            "x".repeat(300)
        );
        let info = parse_runs(&json);
        assert_eq!(info.workflow.chars().count(), MAX_WORKFLOW_CHARS);
        assert_eq!(info.sha, "12");
    }

    #[test]
    fn parse_recent_runs_filters_by_since_ms_and_rejects_non_array() {
        let json = r#"[
            {"databaseId":10,"status":"completed","conclusion":"failure","headSha":"abcdef123456","workflowName":"Windows CI","headBranch":"main","createdAt":"2026-12-15T12:00:00Z"},
            {"databaseId":11,"status":"completed","conclusion":"success","headSha":"1234567890ab","workflowName":"Windows CI","headBranch":"main","createdAt":"2026-12-14T12:00:00Z"},
            {"databaseId":12,"status":"completed","conclusion":"failure","headSha":"deadbeef1234","workflowName":"Old CI","headBranch":"main","createdAt":"2026-12-01T00:00:00Z"}
        ]"#;
        let since = crate::whatsapp::gateway::rfc3339_ms(Some("2026-12-10T00:00:00Z")).unwrap();
        let runs = parse_recent_runs(json, since).expect("valid array");
        assert_eq!(runs.len(), 2);
        assert_eq!(runs[0].info.run_id, 10);
        assert_eq!(runs[0].info.state, CiState::Failed);
        assert_eq!(runs[0].info.sha, "abcdef1");
        assert_eq!(runs[0].info.workflow, "Windows CI");
        assert_eq!(runs[1].info.run_id, 11);
        assert_eq!(runs[1].info.state, CiState::Passed);

        assert!(parse_recent_runs("not json", since).is_none());
        assert!(parse_recent_runs("{\"message\":\"Bad credentials\"}", since).is_none());
    }
}
