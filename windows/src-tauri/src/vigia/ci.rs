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
}

impl CiInfo {
    pub fn unknown() -> CiInfo {
        CiInfo { state: CiState::Unknown, run_key: String::new(), sha: String::new(), workflow: String::new() }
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

/// A primeira execução de `gh run list --json ...`. Lista vazia é "neutro"; qualquer outra coisa
/// que não seja o formato esperado é "desconhecido".
pub fn parse_runs(json: &str) -> CiInfo {
    let Ok(Value::Array(list)) = serde_json::from_str::<Value>(json) else { return CiInfo::unknown() };
    let Some(run) = list.first() else {
        return CiInfo { state: CiState::Neutral, ..CiInfo::unknown() };
    };
    let text = |k: &str| run.get(k).and_then(Value::as_str).unwrap_or("");
    let Some(id) = run.get("databaseId").and_then(Value::as_i64) else { return CiInfo::unknown() };
    let sha: String = text("headSha").chars().filter(char::is_ascii_hexdigit).take(7).collect();
    let workflow: String = text("workflowName").chars().filter(|c| !c.is_control()).take(MAX_WORKFLOW_CHARS).collect();
    CiInfo { state: state_of(text("status"), text("conclusion")), run_key: hash_id("ci", &id.to_string()), sha, workflow }
}

/// O que o `gh` devolveu (ou `None` se não rodou, falhou ou estourou o prazo) vira o resultado.
pub fn info_of(output: Option<&str>) -> CiInfo {
    output.map_or_else(CiInfo::unknown, parse_runs)
}

/// Roda `gh run list` para `repo` (já validado por `estado::clean_target`). Qualquer erro vira
/// `None`. Sem janela de console, sem entrada, com prazo.
async fn gh_output(repo: &str) -> Option<String> {
    use std::process::Stdio;
    let mut cmd = tokio::process::Command::new("gh");
    cmd.args(["run", "list", "--repo", repo, "--limit", "1", "--json", "databaseId,status,conclusion,headSha,workflowName"])
        .env("GH_PROMPT_DISABLED", "1")
        .env("NO_COLOR", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000);
    let out = tokio::time::timeout(GH_TIMEOUT, cmd.output()).await.ok()?.ok()?;
    if !out.status.success() || out.stdout.len() > MAX_OUTPUT {
        return None;
    }
    String::from_utf8(out.stdout).ok()
}

/// A última execução do repositório, pelo `gh` do dono.
pub async fn latest(repo: &str) -> CiInfo {
    info_of(gh_output(repo).await.as_deref())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(status: &str, conclusion: &str) -> String {
        format!(r#"[{{"databaseId":4242,"status":"{status}","conclusion":"{conclusion}","headSha":"ABCDEF0123456789abcdef0123456789abcdef01","workflowName":"CI sintético"}}]"#)
    }

    #[test]
    fn the_result_carries_the_right_commit_and_workflow() {
        let info = parse_runs(&run("completed", "failure"));
        assert_eq!(info.state, CiState::Failed);
        assert_eq!(info.sha, "ABCDEF0");
        assert_eq!(info.workflow, "CI sintético");
        assert!(info.run_key.starts_with("ci-"));
        assert_eq!(info.run_key, parse_runs(&run("completed", "failure")).run_key);
    }

    #[test]
    fn each_conclusion_maps_to_one_state() {
        assert_eq!(parse_runs(&run("completed", "success")).state, CiState::Passed);
        assert_eq!(parse_runs(&run("completed", "timed_out")).state, CiState::Failed);
        assert_eq!(parse_runs(&run("completed", "cancelled")).state, CiState::Neutral);
        assert_eq!(parse_runs(&run("in_progress", "")).state, CiState::Running);
        assert_eq!(parse_runs(&run("completed", "algo-novo")).state, CiState::Unknown);
        assert_eq!(parse_runs("[]").state, CiState::Neutral);
    }

    #[test]
    fn a_network_failure_is_never_green() {
        // O `gh` não rodou, saiu com erro ou estourou o prazo: `None`.
        assert_eq!(info_of(None).state, CiState::Unknown);
        assert_ne!(info_of(None).state, CiState::Passed);
        // Saída que não é a lista esperada (mensagem de erro, HTML, vazio).
        for garbage in ["", "error connecting to api.github.com", "{\"message\":\"Bad credentials\"}", "[{}]", "[{\"databaseId\":\"x\"}]"] {
            assert_eq!(info_of(Some(garbage)).state, CiState::Unknown, "{garbage}");
        }
    }

    #[test]
    fn the_workflow_name_is_cleaned_and_capped() {
        let json = format!(r#"[{{"databaseId":1,"status":"completed","conclusion":"success","headSha":"zz12","workflowName":"{}\u0007"}}]"#, "x".repeat(300));
        let info = parse_runs(&json);
        assert_eq!(info.workflow.chars().count(), MAX_WORKFLOW_CHARS);
        assert_eq!(info.sha, "12");
    }
}
