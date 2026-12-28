//! MC05: delegação manual isolada em dois passos (prévia com token de uso único + confirmação).
//!
//! Reaproveita:
//! - `mc_quadro` (precedência dono → projeto → tarefa, `human_only`, `adiado`, `pausa_global`);
//! - `delegar::validar_pedido` (prompt literal sem flags/shell);
//! - `delegar_contas::cartao` (aviso honesto de que o Antigravity abre na conta logada);
//! - `launch::launch_session` (sem shell, sem flags de bypass);
//! - `delegar_quadro::abrir_com_task` (vincula `task_id` à sessão do quadro).
//!
//! Garantias:
//! - Não persiste prompt, token de prévia nem stderr cru em disco.
//! - Escrita acontece sempre em worktree nova FORA da pasta do dono.
//! - Base suja recusa escrita e oferece apenas planejar; nunca executa `reset`/`clean`/`checkout`
//!   na pasta do dono e nunca apaga worktree automaticamente.
//! - Um escritor por tarefa/worktree; clique duplo não relança; reinício durante lançamento vira
//!   `incerta` e bloqueia novo disparo até o dono reconciliar manualmente.

use std::collections::{HashMap, HashSet};
use std::ffi::OsStr;
use std::path::{Component, Path, PathBuf};
use std::process::Command;
use std::sync::{Mutex, OnceLock, PoisonError};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::WebviewWindow;

use crate::delegar::{self, sem_barra_final};
use crate::delegar_contas;
use crate::launch::{self, LaunchAgent, LaunchError, LaunchResult};
use crate::mc_quadro::{
    self, avaliar_precedencia, reserva_expirada, AgentePermitido, EstadoTarefa, ProjetoRegra,
    RegrasDono, TarefaTecnica, TestesLocaisEstado, VisaoMc,
};
use crate::tasks::store::write_atomic;

pub const ARQUIVO: &str = "mission-control-delegacoes.json";
pub const VALIDADE_TOKEN_MS: i64 = 5 * 60 * 1000;
const GIT_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_GIT_SAIDA: usize = 64 * 1024;
const MAX_GIT_DIFF_SAIDA: usize = 1024 * 1024;
pub const MAX_ARQUIVOS_RESUMO: usize = 50;
pub const MAX_PENDENCIAS: usize = 10;
pub const MAX_PENDENCIA_CHARS: usize = 140;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ModoDelegacao {
    Planejar,
    Escrever,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EstadoDelegacao {
    Preparando,
    Lancando,
    Aberta,
    Encerrada,
    Incerta,
    Recusada,
    Reconciliada,
}

/// Resumo sanitizado de um arquivo alterado (somente caminho relativo, nunca absoluto).
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct DiffArquivoResumo {
    pub arquivo: String,
    pub insercoes: u64,
    pub remocoes: u64,
    pub nao_rastreado: bool,
}

/// Resumo agregado do diff entre `base_sha` e a árvore capturada.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct ResumoDiff {
    pub arquivos: Vec<DiffArquivoResumo>,
    pub total_arquivos: usize,
    pub total_insercoes: u64,
    pub total_remocoes: u64,
}

/// Persistido em disco. Nunca inclui conversa, prompt, conteúdo de arquivo, segredo ou saída crua de git.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct CheckpointDelegacao {
    pub base_branch: String,
    pub base_sha: String,
    pub head_sha: String,
    pub diff_resumo: ResumoDiff,
    pub diff_hash: String,
    pub estado_testes: TestesLocaisEstado,
    pub pendencias: Vec<String>,
    pub criado_em: i64,
}

impl Default for CheckpointDelegacao {
    fn default() -> Self {
        Self {
            base_branch: String::new(),
            base_sha: String::new(),
            head_sha: String::new(),
            diff_resumo: ResumoDiff::default(),
            diff_hash: String::new(),
            estado_testes: TestesLocaisEstado::Pendente,
            pendencias: Vec::new(),
            criado_em: 0,
        }
    }
}

/// Pedido do passo 1 da transferência supervisionada. O prompt fica somente em memória.
#[derive(Clone, Debug, Deserialize)]
pub struct PedidoTransferencia {
    pub task_id: String,
    pub delegacao_origem_id: String,
    pub novo_agente: AgentePermitido,
    pub prompt: String,
    #[serde(default)]
    pub pendencias: Vec<String>,
    #[serde(default)]
    pub idempotency_key: Option<String>,
}

/// Resposta do passo 1 da transferência exibida para confirmação do dono.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct PreviaTransferencia {
    pub token: String,
    pub idempotency_key: String,
    pub task_id: String,
    pub delegacao_origem_id: String,
    pub agente_origem: AgentePermitido,
    pub worktree_path: String,
    pub novo_agente: AgentePermitido,
    pub checkpoint: CheckpointDelegacao,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub aviso_conta: Option<String>,
    pub expira_em: i64,
}

/// Registro persistido em disco. Nunca inclui prompt, token de prévia nem stderr cru.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct RegistroDelegacao {
    pub id: String,
    pub task_id: String,
    pub project_repo: String,
    pub base_path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub base_branch: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub worktree_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub branch_criada: Option<String>,
    pub agente: AgentePermitido,
    pub modo: ModoDelegacao,
    pub estado: EstadoDelegacao,
    pub idempotency_key: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub motivo_codigo: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session_card_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub checkpoint: Option<CheckpointDelegacao>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub transferido_de: Option<String>,
    pub congelada: bool,
    pub criado_em: i64,
    pub atualizado_em: i64,
}

impl Default for RegistroDelegacao {
    fn default() -> Self {
        Self {
            id: String::new(),
            task_id: String::new(),
            project_repo: String::new(),
            base_path: String::new(),
            base_branch: None,
            worktree_path: None,
            branch_criada: None,
            agente: AgentePermitido::Claude,
            modo: ModoDelegacao::Planejar,
            estado: EstadoDelegacao::Recusada,
            idempotency_key: String::new(),
            motivo_codigo: None,
            session_card_id: None,
            checkpoint: None,
            transferido_de: None,
            congelada: false,
            criado_em: 0,
            atualizado_em: 0,
        }
    }
}

/// Pedido do passo 1 (prévia). O prompt fica somente em memória até o clique em confirmar.
#[derive(Clone, Debug, Deserialize)]
pub struct PedidoPrevia {
    pub task_id: String,
    pub agente: AgentePermitido,
    pub modo: ModoDelegacao,
    pub prompt: String,
    #[serde(default)]
    pub idempotency_key: Option<String>,
}

/// Resposta do passo 1 (prévia) exibida para confirmação do dono.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct PreviaDelegacao {
    pub token: String,
    pub idempotency_key: String,
    pub task_id: String,
    pub project_repo: String,
    pub base_path: String,
    pub base_branch: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub worktree_preview: Option<String>,
    pub agente: AgentePermitido,
    pub modo: ModoDelegacao,
    pub permissoes: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub aviso_conta: Option<String>,
    pub aviso_base_suja: bool,
    pub expira_em: i64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct ErroDelegar {
    pub codigo: String,
    pub motivo: String,
    pub pode_planejar: bool,
}

impl std::fmt::Display for ErroDelegar {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.motivo)
    }
}

impl ErroDelegar {
    fn novo(codigo: impl Into<String>, motivo: impl Into<String>) -> Self {
        Self {
            codigo: codigo.into(),
            motivo: motivo.into(),
            pode_planejar: false,
        }
    }

    fn base_suja() -> Self {
        Self {
            codigo: "base_suja".into(),
            motivo: "A pasta base possui alterações não commitadas. A escrita foi recusada para preservar seu trabalho; use o modo somente planejar.".into(),
            pode_planejar: true,
        }
    }
}

/// Estado em memória de uma prévia aguardando clique em confirmar.
/// Nunca é serializado para disco.
#[derive(Clone, Debug)]
struct PreviaPendente {
    idempotency_key: String,
    task_id: String,
    project_repo: String,
    base_path: PathBuf,
    base_branch: String,
    agente: AgentePermitido,
    modo: ModoDelegacao,
    prompt: String,
    titular_id: String,
    version_reserva: u64,
    geracao: u64,
    expira_em: i64,
}

/// Estado em memória de uma prévia de transferência aguardando confirmação.
/// Nunca é serializado para disco.
#[derive(Clone, Debug)]
struct PreviaTransferenciaPendente {
    idempotency_key: String,
    task_id: String,
    delegacao_origem_id: String,
    project_repo: String,
    base_path: PathBuf,
    worktree_path: PathBuf,
    branch_criada: Option<String>,
    novo_agente: AgentePermitido,
    prompt: String,
    checkpoint: CheckpointDelegacao,
    titular_id: String,
    version_reserva: u64,
    geracao: u64,
    expira_em: i64,
}

trait PreviaConsumivel {
    fn expira_em(&self) -> i64;
    fn idempotency_key(&self) -> &str;
    fn task_id(&self) -> &str;
    fn titular_id(&self) -> &str;
    fn version_reserva(&self) -> u64;
    fn geracao(&self) -> u64;
}

impl PreviaConsumivel for PreviaPendente {
    fn expira_em(&self) -> i64 {
        self.expira_em
    }
    fn idempotency_key(&self) -> &str {
        &self.idempotency_key
    }
    fn task_id(&self) -> &str {
        &self.task_id
    }
    fn titular_id(&self) -> &str {
        &self.titular_id
    }
    fn version_reserva(&self) -> u64 {
        self.version_reserva
    }
    fn geracao(&self) -> u64 {
        self.geracao
    }
}

impl PreviaConsumivel for PreviaTransferenciaPendente {
    fn expira_em(&self) -> i64 {
        self.expira_em
    }
    fn idempotency_key(&self) -> &str {
        &self.idempotency_key
    }
    fn task_id(&self) -> &str {
        &self.task_id
    }
    fn titular_id(&self) -> &str {
        &self.titular_id
    }
    fn version_reserva(&self) -> u64 {
        self.version_reserva
    }
    fn geracao(&self) -> u64 {
        self.geracao
    }
}

/// Consome o token de forma atômica antes de qualquer E/S e valida idempotência,
/// tarefa e lease da reserva contra a prévia gerada.
fn consumir_previa_pendente<T: PreviaConsumivel>(
    mapa: &Mutex<HashMap<String, T>>,
    token: &str,
    idempotency_key: &str,
    tarefa: &TarefaTecnica,
    agora: i64,
) -> Result<T, ErroDelegar> {
    let token_limpo = token.trim();
    let idem_limpa = idempotency_key.trim();

    let pendente = {
        let mut previas = mapa.lock().unwrap_or_else(PoisonError::into_inner);
        previas.retain(|_, p| p.expira_em() > agora);
        previas.remove(token_limpo)
    };
    let Some(pendente) = pendente else {
        return Err(ErroDelegar::novo(
            "token_invalido",
            "Token de prévia inválido, expirado ou já utilizado.",
        ));
    };
    if pendente.idempotency_key() != idem_limpa {
        return Err(ErroDelegar::novo(
            "idempotency_mismatch",
            "A chave de idempotência não corresponde à prévia gerada.",
        ));
    }
    if pendente.task_id() != tarefa.task_id {
        return Err(ErroDelegar::novo(
            "task_mismatch",
            "A tarefa não corresponde à prévia gerada.",
        ));
    }
    let reserva_ok = tarefa.reserva.as_ref().is_some_and(|r| {
        r.titular_id == pendente.titular_id()
            && r.version_reserva == pendente.version_reserva()
            && r.geracao == pendente.geracao()
    });
    if !reserva_ok {
        return Err(ErroDelegar::novo(
            "reserva_mudou",
            "A reserva da tarefa mudou desde a prévia. Gere uma nova prévia.",
        ));
    }
    Ok(pendente)
}

fn validar_worktree_livre(
    registros: &[RegistroDelegacao],
    worktree_path: &str,
    motivo: &str,
) -> Result<(), ErroDelegar> {
    if registros.iter().any(|r| {
        r.worktree_path.as_deref() == Some(worktree_path)
            && matches!(
                r.estado,
                EstadoDelegacao::Preparando
                    | EstadoDelegacao::Lancando
                    | EstadoDelegacao::Aberta
                    | EstadoDelegacao::Incerta
            )
    }) {
        return Err(ErroDelegar::novo("worktree_ocupada", motivo));
    }
    Ok(())
}

/// Fronteira de E/S (git, agentes, lançamento) para permitir testes sintéticos sem abrir processo real.
pub trait AmbienteDelegacao {
    fn agente_disponivel(&self, agente: LaunchAgent) -> bool;
    fn git_status_sujo(&self, base: &Path) -> Result<bool, String>;
    fn git_branch_atual(&self, base: &Path) -> Option<String>;
    fn git_head_sha(&self, dir: &Path) -> Result<String, String>;
    fn git_merge_base(&self, dir: &Path, base_ref: &str) -> Result<String, String>;
    fn git_tree_fingerprint(&self, dir: &Path) -> Result<String, String>;
    fn git_diff_resumo(
        &self,
        dir: &Path,
        base_sha: &str,
        tree_sha: &str,
    ) -> Result<ResumoDiff, String>;
    fn criar_worktree(
        &self,
        base: &Path,
        worktree: &Path,
        branch: &str,
        base_ref: &str,
    ) -> Result<(), String>;
    fn recarregar_tarefa(
        &self,
        task_id: &str,
    ) -> Result<(TarefaTecnica, Option<ProjetoRegra>, bool), ErroDelegar>;
    fn lancar(
        &self,
        folder: &Path,
        prompt: &str,
        agente: LaunchAgent,
        plan_only: bool,
    ) -> LaunchResult;
    fn registrar_sessao(
        &self,
        agente: &str,
        projeto: &str,
        pasta: &str,
        so_planejar: bool,
        task_id: Option<&str>,
    ) -> String;
    fn aviso_antigravity(&self) -> String;
}

/// Implementação real usada pelo app em produção.
pub struct AmbienteReal;

fn git_exe() -> Option<PathBuf> {
    let todos = crate::platform::cli_candidates("git");
    todos
        .iter()
        .find(|p| p.extension().is_none_or(|e| e.eq_ignore_ascii_case("exe")))
        .cloned()
}

fn rodar_git_com_env(
    dir: &Path,
    args: &[&str],
    envs: &[(&str, &OsStr)],
    max_output_bytes: usize,
) -> Result<crate::platform::subprocess::RunOutput, String> {
    let git = git_exe().ok_or_else(|| "git_ausente".to_string())?;
    let nulo = if cfg!(windows) { "NUL" } else { "/dev/null" };
    let mut cmd = Command::new(git);
    cmd.arg("-c")
        .arg(format!("core.hooksPath={nulo}"))
        .arg("-c")
        .arg("credential.helper=")
        .args(args)
        .current_dir(dir)
        .env("GIT_TERMINAL_PROMPT", "0");
    for (k, v) in envs {
        cmd.env(k, v);
    }
    crate::platform::no_console(&mut cmd);
    crate::platform::subprocess::run(
        cmd,
        crate::platform::subprocess::RunOptions {
            timeout: GIT_TIMEOUT,
            poll_interval: Duration::from_millis(100),
            stdin: None,
            capture_stderr: false,
            max_output_bytes: Some(max_output_bytes),
            adopt_job: true,
        },
    )
    .map_err(|_| "git_falhou".to_string())
}

fn rodar_git(dir: &Path, args: &[&str]) -> Result<crate::platform::subprocess::RunOutput, String> {
    rodar_git_com_env(dir, args, &[], MAX_GIT_SAIDA)
}

/// Remove sempre o diretório do índice temporário ao sair de escopo (inclusive em erro).
struct TempIndexDir(PathBuf);

impl Drop for TempIndexDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn sha_valido(s: &str) -> bool {
    (40..=64).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_hexdigit())
}

fn caminho_relativo_seguro(p: &str) -> bool {
    !p.is_empty()
        && !p.starts_with('/')
        && !p.starts_with('\\')
        && !p.chars().any(char::is_control)
        && !(p.len() >= 2 && p.as_bytes()[1] == b':' && p.as_bytes()[0].is_ascii_alphabetic())
}

/// Interpreta saída de `git diff --numstat -z` preservando totais reais mesmo acima do teto da lista.
fn parsear_numstat_z(bytes: &[u8], nao_rastreados: &HashSet<String>) -> ResumoDiff {
    let mut resumo = ResumoDiff::default();
    let partes: Vec<&[u8]> = bytes.split(|&b| b == 0).collect();
    let mut i = 0;
    while i < partes.len() {
        let entry = partes[i];
        i += 1;
        if entry.is_empty() {
            continue;
        }
        let s = String::from_utf8_lossy(entry);
        let mut cols = s.splitn(3, '\t');
        let (Some(ins_s), Some(rem_s), Some(path_raw)) = (cols.next(), cols.next(), cols.next())
        else {
            continue;
        };
        let insercoes = if ins_s == "-" {
            0
        } else {
            ins_s.parse::<u64>().unwrap_or(0)
        };
        let remocoes = if rem_s == "-" {
            0
        } else {
            rem_s.parse::<u64>().unwrap_or(0)
        };
        let arquivo_raw = if path_raw.is_empty() {
            // Renomeação/cópia no formato -z: <ins>\t<rem>\t\0<antigo>\0<novo>\0
            let _antigo = partes.get(i);
            let novo = partes
                .get(i + 1)
                .map(|b| String::from_utf8_lossy(b).into_owned())
                .unwrap_or_default();
            i += 2;
            novo
        } else {
            path_raw.to_string()
        };
        let arquivo = arquivo_raw.replace('\\', "/");
        resumo.total_arquivos += 1;
        resumo.total_insercoes = resumo.total_insercoes.saturating_add(insercoes);
        resumo.total_remocoes = resumo.total_remocoes.saturating_add(remocoes);
        if !caminho_relativo_seguro(&arquivo) {
            continue;
        }
        if resumo.arquivos.len() < MAX_ARQUIVOS_RESUMO {
            resumo.arquivos.push(DiffArquivoResumo {
                nao_rastreado: nao_rastreados.contains(&arquivo),
                arquivo,
                insercoes,
                remocoes,
            });
        }
    }
    resumo
}

impl AmbienteDelegacao for AmbienteReal {
    fn agente_disponivel(&self, agente: LaunchAgent) -> bool {
        launch::launch_agents()
            .into_iter()
            .any(|s| s.agent == agente && s.available)
    }

    fn git_status_sujo(&self, base: &Path) -> Result<bool, String> {
        let out = rodar_git(base, &["status", "--porcelain"])?;
        if !out.status.success() {
            return Err("git_status_falhou".into());
        }
        Ok(!String::from_utf8_lossy(&out.stdout).trim().is_empty())
    }

    fn git_branch_atual(&self, base: &Path) -> Option<String> {
        let out = rodar_git(base, &["rev-parse", "--abbrev-ref", "HEAD"]).ok()?;
        if !out.status.success() {
            return None;
        }
        let branch = String::from_utf8_lossy(&out.stdout).trim().to_string();
        (!branch.is_empty() && branch != "HEAD").then_some(branch)
    }

    fn git_head_sha(&self, dir: &Path) -> Result<String, String> {
        let out = rodar_git(dir, &["rev-parse", "HEAD"])?;
        if !out.status.success() {
            return Err("git_head_falhou".into());
        }
        let sha = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if !sha_valido(&sha) {
            return Err("git_head_invalido".into());
        }
        Ok(sha)
    }

    fn git_merge_base(&self, dir: &Path, base_ref: &str) -> Result<String, String> {
        if base_ref == "HEAD" {
            return self.git_head_sha(dir);
        }
        if !referencia_valida(base_ref) {
            return Err("branch_base_invalida".into());
        }
        let out = rodar_git(dir, &["merge-base", "HEAD", base_ref])?;
        if !out.status.success() {
            return Err("git_merge_base_falhou".into());
        }
        let sha = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if !sha_valido(&sha) {
            return Err("git_merge_base_invalido".into());
        }
        Ok(sha)
    }

    fn git_tree_fingerprint(&self, dir: &Path) -> Result<String, String> {
        let nonce = crate::action_cards::random_hex(8).unwrap_or_else(|_| "00000000".into());
        let tmp_dir = TempIndexDir(
            std::env::temp_dir().join(format!("lumen-mc08-idx-{}-{nonce}", std::process::id())),
        );
        std::fs::create_dir_all(&tmp_dir.0).map_err(|_| "git_indice_temp_falhou".to_string())?;
        let idx_path = tmp_dir.0.join("index");
        let envs = [("GIT_INDEX_FILE", idx_path.as_os_str())];

        let r1 = rodar_git_com_env(dir, &["read-tree", "HEAD"], &envs, MAX_GIT_SAIDA)?;
        if !r1.status.success() {
            return Err("git_read_tree_falhou".into());
        }
        let r2 = rodar_git_com_env(dir, &["add", "-A"], &envs, MAX_GIT_SAIDA)?;
        if !r2.status.success() {
            return Err("git_add_temp_falhou".into());
        }
        let r3 = rodar_git_com_env(dir, &["write-tree"], &envs, MAX_GIT_SAIDA)?;
        if !r3.status.success() {
            return Err("git_write_tree_falhou".into());
        }
        let tree_sha = String::from_utf8_lossy(&r3.stdout).trim().to_string();
        if !sha_valido(&tree_sha) {
            return Err("git_tree_invalida".into());
        }
        Ok(tree_sha)
    }

    fn git_diff_resumo(
        &self,
        dir: &Path,
        base_sha: &str,
        tree_sha: &str,
    ) -> Result<ResumoDiff, String> {
        let nao_rastreados: HashSet<String> = rodar_git_com_env(
            dir,
            &["ls-files", "--others", "--exclude-standard", "-z"],
            &[],
            MAX_GIT_DIFF_SAIDA,
        )
        .ok()
        .filter(|o| o.status.success())
        .map(|o| {
            o.stdout
                .split(|&b| b == 0)
                .filter(|b| !b.is_empty())
                .map(|b| String::from_utf8_lossy(b).replace('\\', "/"))
                .collect()
        })
        .unwrap_or_default();

        let out = rodar_git_com_env(
            dir,
            &["diff", "--numstat", "-z", base_sha, tree_sha],
            &[],
            MAX_GIT_DIFF_SAIDA,
        )?;
        // Saída cortada daria totais errados sem aviso: melhor recusar.
        if !out.status.success() || out.stdout_truncated {
            return Err("git_diff_resumo_falhou".into());
        }
        Ok(parsear_numstat_z(&out.stdout, &nao_rastreados))
    }

    fn criar_worktree(
        &self,
        base: &Path,
        worktree: &Path,
        branch: &str,
        base_ref: &str,
    ) -> Result<(), String> {
        if let Some(parent) = worktree.parent() {
            crate::platform::ensure_private_dir(parent).map_err(|_| "worktree_dir_falhou")?;
        }
        let wt_str = worktree.to_string_lossy().into_owned();
        let out = rodar_git(base, &["worktree", "add", "-b", branch, &wt_str, base_ref])?;
        if !out.status.success() {
            return Err("git_worktree_falhou".into());
        }
        Ok(())
    }

    fn recarregar_tarefa(
        &self,
        task_id: &str,
    ) -> Result<(TarefaTecnica, Option<ProjetoRegra>, bool), ErroDelegar> {
        carregar_tarefa_e_projeto(task_id)
    }

    fn lancar(
        &self,
        folder: &Path,
        prompt: &str,
        agente: LaunchAgent,
        plan_only: bool,
    ) -> LaunchResult {
        launch::launch_session(
            folder.to_string_lossy().into_owned(),
            prompt.to_string(),
            agente,
            Some(plan_only),
        )
    }

    fn registrar_sessao(
        &self,
        agente: &str,
        projeto: &str,
        pasta: &str,
        so_planejar: bool,
        task_id: Option<&str>,
    ) -> String {
        crate::delegar_quadro::abrir_com_task(agente, projeto, pasta, so_planejar, task_id)
    }

    fn aviso_antigravity(&self) -> String {
        let consulta = delegar_contas::consultar(delegar_contas::MODELO_PADRAO);
        delegar_contas::cartao(&consulta)
    }
}

fn agente_para_launch(a: AgentePermitido) -> LaunchAgent {
    match a {
        AgentePermitido::Claude => LaunchAgent::Claude,
        AgentePermitido::Codex => LaunchAgent::Codex,
        AgentePermitido::Antigravity => LaunchAgent::Antigravity,
    }
}

fn agente_slug(a: AgentePermitido) -> &'static str {
    match a {
        AgentePermitido::Claude => "claude",
        AgentePermitido::Codex => "codex",
        AgentePermitido::Antigravity => "antigravity",
    }
}

fn slug_curto(s: &str, max: usize) -> String {
    let mut out: String = s
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() {
                c.to_ascii_lowercase()
            } else {
                '-'
            }
        })
        .collect();
    while out.contains("--") {
        out = out.replace("--", "-");
    }
    let out = out.trim_matches('-').to_string();
    let trimmed = if out.is_empty() { "item" } else { &out };
    trimmed.chars().take(max).collect()
}

fn sem_prefixo_estendido(p: &Path) -> String {
    let s = p.to_string_lossy().replace('\\', "/").to_ascii_lowercase();
    s.strip_prefix("//?/").map(str::to_string).unwrap_or(s)
}

fn esta_dentro(filho: &Path, pai: &Path) -> bool {
    let (f, p) = (sem_prefixo_estendido(filho), sem_prefixo_estendido(pai));
    let p = p.trim_end_matches('/');
    f == p || f.starts_with(&format!("{p}/"))
}

/// Calcula um caminho de worktree sempre FORA da pasta base do dono.
pub fn caminho_worktree(
    raiz_worktrees: &Path,
    base_dono: &Path,
    repo: &str,
    task_id: &str,
    id_curto: &str,
) -> Result<PathBuf, ErroDelegar> {
    if !raiz_worktrees.is_absolute()
        || raiz_worktrees
            .components()
            .any(|c| c == Component::ParentDir)
    {
        return Err(ErroDelegar::novo(
            "worktree_raiz_invalida",
            "Pasta base de worktrees inválida.",
        ));
    }
    let nome = format!(
        "{}__{}__{}",
        slug_curto(repo, 32),
        slug_curto(task_id, 24),
        slug_curto(id_curto, 12)
    );
    let wt = raiz_worktrees.join(nome);
    if esta_dentro(&wt, base_dono) || esta_dentro(base_dono, &wt) {
        return Err(ErroDelegar::novo(
            "worktree_dentro_da_base",
            "A worktree isolada não pode ficar dentro da pasta do dono.",
        ));
    }
    Ok(wt)
}

fn branch_isolada(task_id: &str, id_curto: &str) -> String {
    format!(
        "lumen/mc-{}-{}",
        slug_curto(task_id, 24),
        slug_curto(id_curto, 8)
    )
}

fn erro_launch_codigo(err: Option<LaunchError>) -> &'static str {
    match err {
        Some(LaunchError::InvalidFolder) => "pasta_invalida",
        Some(LaunchError::InvalidPrompt) => "prompt_invalido",
        Some(LaunchError::AgentUnavailable) => "agente_ausente",
        Some(LaunchError::PlanOnlyUnsupported) => "planejar_nao_suportado",
        Some(LaunchError::TerminalStartFailed) => "falha_ao_abrir_terminal",
        None => "falha_ao_lancar",
    }
}

fn referencia_valida(r: &str) -> bool {
    !r.is_empty()
        && r.len() <= 150
        && !r.starts_with(['-', '/', '.'])
        && !r.contains("..")
        && !r.ends_with(['/', '.'])
        && r.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'/'))
}

fn limpar_idempotency_key(chave: Option<&str>) -> String {
    if let Some(c) = chave.map(str::trim).filter(|s| !s.is_empty()) {
        if c.len() <= 80
            && c.bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b':'))
        {
            return c.to_string();
        }
    }
    crate::action_cards::random_hex(12).unwrap_or_else(|_| "idem-fallback".into())
}

fn resolver_base_e_branch(
    tarefa: &TarefaTecnica,
    projeto: Option<&ProjetoRegra>,
    env: &dyn AmbienteDelegacao,
) -> Result<(PathBuf, String), ErroDelegar> {
    let pasta_cfg = projeto
        .and_then(|p| p.pasta_local.as_deref())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(sem_barra_final)
        .ok_or_else(|| {
            ErroDelegar::novo(
                "sem_pasta_local",
                format!(
                    "O projeto \"{}\" não tem pasta local configurada no quadro técnico.",
                    tarefa.project_repo
                ),
            )
        })?;
    let base = PathBuf::from(&pasta_cfg);
    if !base.is_absolute() || !base.is_dir() {
        return Err(ErroDelegar::novo(
            "pasta_local_invalida",
            "A pasta local do projeto não existe mais ou não é um diretório válido.",
        ));
    }
    let branch_cfg = projeto
        .and_then(|p| p.base_branch.as_deref())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let branch = branch_cfg
        .or_else(|| env.git_branch_atual(&base))
        .unwrap_or_else(|| "HEAD".to_string());
    if branch != "HEAD" && !referencia_valida(&branch) {
        return Err(ErroDelegar::novo(
            "branch_base_invalida",
            "A branch base configurada é inválida.",
        ));
    }
    Ok((base, branch))
}

fn carregar_registros(dir: &Path) -> (Vec<RegistroDelegacao>, bool) {
    let path = dir.join(ARQUIVO);
    let bytes = match std::fs::read(&path) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return (Vec::new(), false),
        Err(_) => return (Vec::new(), true),
    };
    match serde_json::from_slice::<Vec<RegistroDelegacao>>(&bytes) {
        Ok(registros) => (registros, false),
        Err(_) => (Vec::new(), true),
    }
}

fn salvar_registros(dir: &Path, registros: &[RegistroDelegacao]) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(registros).map_err(|e| e.to_string())?;
    write_atomic(&dir.join(ARQUIVO), &bytes)
}

/// Estado persistido + mapa em memória de prévias de uso único.
pub struct StoreDelegar {
    dir: PathBuf,
    raiz_worktrees: PathBuf,
    persist_lock: Mutex<()>,
    registros: Mutex<Vec<RegistroDelegacao>>,
    previas: Mutex<HashMap<String, PreviaPendente>>,
    previas_transf: Mutex<HashMap<String, PreviaTransferenciaPendente>>,
    corrompido: Mutex<bool>,
}

impl StoreDelegar {
    /// Abre o store. Qualquer disparo persistido em `Preparando` ou `Lancando` vira `Incerta`
    /// (reinício durante o lançamento) e bloqueia novo disparo até reconciliação manual.
    /// Quando o arquivo está corrompido ou ilegível, falha fechado sem sobrescrever o arquivo.
    pub fn abrir(dir: PathBuf, raiz_worktrees: PathBuf) -> Self {
        let (mut registros, corrompido) = carregar_registros(&dir);
        if !corrompido {
            let mut mudou = false;
            let agora = agora_ms();
            for reg in &mut registros {
                if matches!(
                    reg.estado,
                    EstadoDelegacao::Preparando | EstadoDelegacao::Lancando
                ) {
                    reg.estado = EstadoDelegacao::Incerta;
                    reg.motivo_codigo = Some("reinicio_durante_lancamento".into());
                    reg.atualizado_em = agora;
                    mudou = true;
                }
            }
            if mudou {
                let _ = salvar_registros(&dir, &registros);
            }
        }
        Self {
            dir,
            raiz_worktrees,
            persist_lock: Mutex::new(()),
            registros: Mutex::new(registros),
            previas: Mutex::new(HashMap::new()),
            previas_transf: Mutex::new(HashMap::new()),
            corrompido: Mutex::new(corrompido),
        }
    }

    /// Serializa mutação em memória + gravação em disco sempre adquirindo `persist_lock`
    /// antes de `registros` e soltando `registros` antes de qualquer E/S em disco.
    fn mutar_e_persistir<T, F>(
        &self,
        mutar: F,
        erro_persistencia: impl FnOnce() -> ErroDelegar,
    ) -> Result<T, ErroDelegar>
    where
        F: FnOnce(&mut Vec<RegistroDelegacao>) -> Result<T, ErroDelegar>,
    {
        let _persist = self
            .persist_lock
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        let (res, anterior, snapshot) = {
            let mut registros = self
                .registros
                .lock()
                .unwrap_or_else(PoisonError::into_inner);
            let anterior = registros.clone();
            let res = match mutar(&mut registros) {
                Ok(res) => res,
                Err(err) => {
                    *registros = anterior;
                    return Err(err);
                }
            };
            (res, anterior, registros.clone())
        };
        if salvar_registros(&self.dir, &snapshot).is_err() {
            let mut registros = self
                .registros
                .lock()
                .unwrap_or_else(PoisonError::into_inner);
            *registros = anterior;
            return Err(erro_persistencia());
        }
        Ok(res)
    }

    pub fn corrompido(&self) -> bool {
        *self
            .corrompido
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    fn garantir_nao_corrompido(&self) -> Result<(), ErroDelegar> {
        if self.corrompido() {
            return Err(ErroDelegar::novo(
                "arquivo_corrompido",
                "Arquivo de delegações corrompido: nada foi sobrescrito.",
            ));
        }
        Ok(())
    }

    fn inserir_e_persistir_registro(
        &self,
        preparar: impl FnOnce(&[RegistroDelegacao]) -> Result<RegistroDelegacao, ErroDelegar>,
        motivo_erro: &str,
    ) -> Result<String, ErroDelegar> {
        let _persist = self
            .persist_lock
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        let (id, snapshot) = {
            let mut registros = self
                .registros
                .lock()
                .unwrap_or_else(PoisonError::into_inner);
            let reg = preparar(&registros)?;
            let id = reg.id.clone();
            registros.push(reg);
            (id, registros.clone())
        };
        if salvar_registros(&self.dir, &snapshot).is_err() {
            let mut registros = self
                .registros
                .lock()
                .unwrap_or_else(PoisonError::into_inner);
            registros.retain(|r| r.id != id);
            return Err(ErroDelegar::novo("persistencia_falhou", motivo_erro));
        }
        Ok(id)
    }

    fn atualizar_registro(
        &self,
        delegacao_id: &str,
        agora: i64,
        motivo_persistencia: &str,
        mutar: impl FnOnce(&mut RegistroDelegacao),
    ) -> Result<RegistroDelegacao, ErroDelegar> {
        self.garantir_nao_corrompido()?;
        self.mutar_e_persistir(
            |registros| {
                let reg = registros
                    .iter_mut()
                    .find(|r| r.id == delegacao_id.trim())
                    .ok_or_else(|| {
                        ErroDelegar::novo("nao_encontrada", "Registro de delegação não encontrado.")
                    })?;
                mutar(reg);
                reg.atualizado_em = agora;
                Ok(reg.clone())
            },
            || ErroDelegar::novo("persistencia_falhou", motivo_persistencia),
        )
    }

    /// Indica se existe delegação `Preparando`, `Lancando`, `Aberta` ou `Incerta` para a tarefa.
    /// Tarefa congelada e arquivo corrompido também contam como bloqueantes (fail-closed).
    pub fn tem_escritor_ou_incerto(&self, task_id: &str) -> bool {
        if self.corrompido() {
            return true;
        }
        let registros = self
            .registros
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        registros.iter().any(|r| {
            r.task_id == task_id
                && (r.congelada
                    || matches!(
                        r.estado,
                        EstadoDelegacao::Preparando
                            | EstadoDelegacao::Lancando
                            | EstadoDelegacao::Aberta
                            | EstadoDelegacao::Incerta
                    ))
        })
    }

    pub fn listar(&self) -> Vec<RegistroDelegacao> {
        self.registros
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    #[allow(clippy::too_many_arguments)]
    fn validar_regras_em_memoria(
        &self,
        tarefa: &TarefaTecnica,
        projeto: Option<&ProjetoRegra>,
        agente: AgentePermitido,
        pausa_global: bool,
        modo: ModoDelegacao,
        registros: &[RegistroDelegacao],
        agora: i64,
    ) -> Result<(), ErroDelegar> {
        // Bloqueio por disparo incerto não reconciliado.
        if registros
            .iter()
            .any(|r| r.task_id == tarefa.task_id && r.estado == EstadoDelegacao::Incerta)
        {
            return Err(ErroDelegar::novo(
                "disparo_incerto",
                "Há um lançamento incerto nesta tarefa. Reconcilie manualmente antes de disparar novamente.",
            ));
        }

        // Tarefa congelada impede nova delegação de escrita até descongelar.
        if modo == ModoDelegacao::Escrever
            && registros
                .iter()
                .any(|r| r.task_id == tarefa.task_id && r.congelada)
        {
            return Err(ErroDelegar::novo(
                "tarefa_congelada",
                "A tarefa está congelada. Descongele antes de iniciar nova escrita ou transferência.",
            ));
        }

        // Um escritor por tarefa.
        if modo == ModoDelegacao::Escrever
            && registros.iter().any(|r| {
                r.task_id == tarefa.task_id
                    && r.modo == ModoDelegacao::Escrever
                    && matches!(
                        r.estado,
                        EstadoDelegacao::Preparando
                            | EstadoDelegacao::Lancando
                            | EstadoDelegacao::Aberta
                            | EstadoDelegacao::Incerta
                    )
            })
        {
            return Err(ErroDelegar::novo(
                "escritor_ativo",
                "Já existe uma sessão escritora ativa ou pendente para esta tarefa.",
            ));
        }

        // Precedência obrigatória do MC04 (pausa_global, human_only, adiado, agente permitido).
        let dono = RegrasDono {
            pausa_global,
            ..RegrasDono::default()
        };
        let acao = match modo {
            ModoDelegacao::Planejar => "planejar",
            ModoDelegacao::Escrever => "escrever",
        };
        if let Err(err) =
            avaliar_precedencia(&dono, projeto, None, tarefa, Some(acao), Some(agente))
        {
            return Err(ErroDelegar::novo(err.codigo, err.motivo));
        }

        if tarefa.estado == EstadoTarefa::Cancelado {
            return Err(ErroDelegar::novo(
                "tarefa_cancelada",
                "Tarefa cancelada: delegação recusada.",
            ));
        }

        if tarefa.estado == EstadoTarefa::Concluido {
            return Err(ErroDelegar::novo(
                "tarefa_concluida",
                "Tarefa já concluída: delegação recusada.",
            ));
        }

        let Some(reserva) = tarefa.reserva.as_ref() else {
            return Err(ErroDelegar::novo(
                "sem_reserva",
                "Reserve a tarefa antes de delegar.",
            ));
        };

        if reserva_expirada(reserva, agora) {
            return Err(ErroDelegar::novo(
                "sem_reserva",
                "A reserva da tarefa expirou. Reserve novamente antes de delegar.",
            ));
        }

        if modo == ModoDelegacao::Escrever && reserva.origem.eq_ignore_ascii_case("mcp") {
            return Err(ErroDelegar::novo(
                "reserva_externa",
                "Tarefa reservada via MCP: delegação de escrita pelo Hub recusada.",
            ));
        }

        Ok(())
    }

    fn validar_agente_disponivel(
        agente: AgentePermitido,
        env: &dyn AmbienteDelegacao,
    ) -> Result<(), ErroDelegar> {
        if !env.agente_disponivel(agente_para_launch(agente)) {
            return Err(ErroDelegar::novo(
                "agente_ausente",
                format!(
                    "O agente \"{}\" não está instalado ou disponível neste computador.",
                    agente_slug(agente)
                ),
            ));
        }
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    fn validar_regras_comuns(
        &self,
        tarefa: &TarefaTecnica,
        projeto: Option<&ProjetoRegra>,
        agente: AgentePermitido,
        pausa_global: bool,
        modo: ModoDelegacao,
        registros: &[RegistroDelegacao],
        env: &dyn AmbienteDelegacao,
        agora: i64,
    ) -> Result<(), ErroDelegar> {
        self.validar_regras_em_memoria(
            tarefa,
            projeto,
            agente,
            pausa_global,
            modo,
            registros,
            agora,
        )?;
        Self::validar_agente_disponivel(agente, env)
    }

    /// Passo 1: gera a prévia com token de uso único + `idempotency_key`.
    /// Nada é criado no disco nem lançado aqui.
    pub fn preparar(
        &self,
        tarefa: &TarefaTecnica,
        projeto: Option<&ProjetoRegra>,
        pedido: &PedidoPrevia,
        pausa_global: bool,
        env: &dyn AmbienteDelegacao,
        agora: i64,
    ) -> Result<PreviaDelegacao, ErroDelegar> {
        self.garantir_nao_corrompido()?;
        let prompt = delegar::validar_pedido(&pedido.prompt)
            .map_err(|e| ErroDelegar::novo("prompt_invalido", e.to_string()))?;

        let registros = self
            .registros
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone();

        self.validar_regras_comuns(
            tarefa,
            projeto,
            pedido.agente,
            pausa_global,
            pedido.modo,
            &registros,
            env,
            agora,
        )?;

        let (base_path, base_branch) = resolver_base_e_branch(tarefa, projeto, env)?;
        let base_suja = env.git_status_sujo(&base_path).map_err(|c| {
            ErroDelegar::novo(c, "Não foi possível verificar o git status da pasta base.")
        })?;

        if pedido.modo == ModoDelegacao::Escrever && base_suja {
            return Err(ErroDelegar::base_suja());
        }

        let token = crate::action_cards::random_hex(16)
            .map_err(|_| ErroDelegar::novo("token_falhou", "Falha ao gerar token de prévia."))?;
        let idempotency_key = limpar_idempotency_key(pedido.idempotency_key.as_deref());
        let expira_em = agora.saturating_add(VALIDADE_TOKEN_MS);

        let worktree_preview = if pedido.modo == ModoDelegacao::Escrever {
            let curto = &token[..token.len().min(8)];
            Some(
                caminho_worktree(
                    &self.raiz_worktrees,
                    &base_path,
                    &tarefa.project_repo,
                    &tarefa.task_id,
                    curto,
                )?
                .to_string_lossy()
                .into_owned(),
            )
        } else {
            None
        };

        let aviso_conta =
            (pedido.agente == AgentePermitido::Antigravity).then(|| env.aviso_antigravity());

        let permissoes = match pedido.modo {
            ModoDelegacao::Planejar => {
                "Somente leitura (modo planejar, sem flags de bypass)".to_string()
            }
            ModoDelegacao::Escrever => {
                "Escrita isolada em nova worktree (sem flags de bypass)".to_string()
            }
        };

        let res_atual = tarefa.reserva.as_ref().ok_or_else(|| {
            ErroDelegar::novo("sem_reserva", "Reserve a tarefa antes de delegar.")
        })?;
        let pendente = PreviaPendente {
            idempotency_key: idempotency_key.clone(),
            task_id: tarefa.task_id.clone(),
            project_repo: tarefa.project_repo.clone(),
            base_path: base_path.clone(),
            base_branch: base_branch.clone(),
            agente: pedido.agente,
            modo: pedido.modo,
            prompt,
            titular_id: res_atual.titular_id.clone(),
            version_reserva: res_atual.version_reserva,
            geracao: res_atual.geracao,
            expira_em,
        };

        let mut previas = self.previas.lock().unwrap_or_else(PoisonError::into_inner);
        previas.retain(|_, p| p.expira_em > agora);
        previas.insert(token.clone(), pendente);

        Ok(PreviaDelegacao {
            token,
            idempotency_key,
            task_id: tarefa.task_id.clone(),
            project_repo: tarefa.project_repo.clone(),
            base_path: base_path.to_string_lossy().into_owned(),
            base_branch,
            worktree_preview,
            agente: pedido.agente,
            modo: pedido.modo,
            permissoes,
            aviso_conta,
            aviso_base_suja: base_suja,
            expira_em,
        })
    }

    /// Passo 2: consome o token de uso único, revalida todas as regras, cria a worktree (se escrita)
    /// e só então lança o agente via `launch.rs`.
    #[allow(clippy::too_many_arguments)]
    pub fn confirmar(
        &self,
        token: &str,
        idempotency_key: &str,
        tarefa: &TarefaTecnica,
        projeto: Option<&ProjetoRegra>,
        pausa_global: bool,
        env: &dyn AmbienteDelegacao,
        agora: i64,
    ) -> Result<RegistroDelegacao, ErroDelegar> {
        self.garantir_nao_corrompido()?;
        let pendente =
            consumir_previa_pendente(&self.previas, token, idempotency_key, tarefa, agora)?;

        // Validação inicial em memória sob lock breve para preservar precedência de erros
        // antes de executar E/S externa (verificação de agente e git status).
        {
            let registros = self
                .registros
                .lock()
                .unwrap_or_else(PoisonError::into_inner);
            if registros
                .iter()
                .any(|r| r.idempotency_key == pendente.idempotency_key)
            {
                return Err(ErroDelegar::novo(
                    "duplicado",
                    "Este disparo já foi processado (clique duplo ignorado).",
                ));
            }
            self.validar_regras_em_memoria(
                tarefa,
                projeto,
                pendente.agente,
                pausa_global,
                pendente.modo,
                &registros,
                agora,
            )?;
        }

        // E/S externa fora do lock de `registros` para não travar `mc_delegar_listar`.
        Self::validar_agente_disponivel(pendente.agente, env)?;

        let base_suja = env.git_status_sujo(&pendente.base_path).map_err(|c| {
            ErroDelegar::novo(c, "Não foi possível verificar o git status da pasta base.")
        })?;
        if pendente.modo == ModoDelegacao::Escrever && base_suja {
            return Err(ErroDelegar::base_suja());
        }

        let id_curto = crate::action_cards::random_hex(6).unwrap_or_else(|_| "000000".into());
        let id = format!("del-{id_curto}");

        let (worktree_path, branch_criada) = if pendente.modo == ModoDelegacao::Escrever {
            let wt = caminho_worktree(
                &self.raiz_worktrees,
                &pendente.base_path,
                &pendente.project_repo,
                &pendente.task_id,
                &id_curto,
            )?;
            (
                Some(wt.to_string_lossy().into_owned()),
                Some(branch_isolada(&pendente.task_id, &id_curto)),
            )
        } else {
            (None, None)
        };

        // Revalida TOCTOU (duplicado, disparo_incerto, tarefa_congelada, escritor_ativo e
        // worktree_ocupada) sob `persist_lock` -> `registros`, solta `registros` e persiste.
        let reg_id = self.inserir_e_persistir_registro(
            |registros| {
                if registros
                    .iter()
                    .any(|r| r.idempotency_key == pendente.idempotency_key)
                {
                    return Err(ErroDelegar::novo(
                        "duplicado",
                        "Este disparo já foi processado (clique duplo ignorado).",
                    ));
                }

                self.validar_regras_em_memoria(
                    tarefa,
                    projeto,
                    pendente.agente,
                    pausa_global,
                    pendente.modo,
                    registros,
                    agora,
                )?;

                if let Some(ref wt_str) = worktree_path {
                    validar_worktree_livre(
                        registros,
                        wt_str,
                        "A worktree de destino já está em uso por outra sessão.",
                    )?;
                }

                Ok(RegistroDelegacao {
                    id,
                    task_id: pendente.task_id.clone(),
                    project_repo: pendente.project_repo.clone(),
                    base_path: pendente.base_path.to_string_lossy().into_owned(),
                    base_branch: Some(pendente.base_branch.clone()),
                    worktree_path,
                    branch_criada,
                    agente: pendente.agente,
                    modo: pendente.modo,
                    estado: EstadoDelegacao::Preparando,
                    idempotency_key: pendente.idempotency_key.clone(),
                    motivo_codigo: None,
                    session_card_id: None,
                    checkpoint: None,
                    transferido_de: None,
                    congelada: false,
                    criado_em: agora,
                    atualizado_em: agora,
                })
            },
            "Falha ao persistir o disparo.",
        )?;

        // Se modo escrita, cria a worktree fora da pasta do dono.
        let pasta_execucao = if pendente.modo == ModoDelegacao::Escrever {
            let (wt_path, branch_name) = {
                let registros = self
                    .registros
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner);
                let r = registros.iter().find(|r| r.id == reg_id).unwrap();
                (
                    PathBuf::from(r.worktree_path.as_deref().unwrap_or_default()),
                    r.branch_criada.clone().unwrap_or_default(),
                )
            };
            if let Err(codigo) = env.criar_worktree(
                &pendente.base_path,
                &wt_path,
                &branch_name,
                &pendente.base_branch,
            ) {
                let _persist = self
                    .persist_lock
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner);
                let snapshot = {
                    let mut registros = self
                        .registros
                        .lock()
                        .unwrap_or_else(PoisonError::into_inner);
                    if let Some(r) = registros.iter_mut().find(|r| r.id == reg_id) {
                        r.estado = EstadoDelegacao::Recusada;
                        r.motivo_codigo = Some(codigo);
                        r.atualizado_em = agora;
                    }
                    registros.clone()
                };
                let _ = salvar_registros(&self.dir, &snapshot);
                return Err(ErroDelegar::novo(
                    "worktree_falhou",
                    "Não foi possível criar a worktree isolada.",
                ));
            }
            wt_path
        } else {
            pendente.base_path.clone()
        };

        self.revalidar_e_lancar(
            &reg_id,
            &pasta_execucao,
            &pendente.task_id,
            pendente.agente,
            pendente.modo,
            &pendente.prompt,
            &pendente.titular_id,
            pendente.version_reserva,
            pendente.geracao,
            None,
            env,
            agora,
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn revalidar_e_lancar(
        &self,
        reg_id: &str,
        pasta_execucao: &Path,
        task_id: &str,
        agente: AgentePermitido,
        modo: ModoDelegacao,
        prompt: &str,
        titular_id: &str,
        version_reserva: u64,
        geracao: u64,
        verificacao_extra: Option<&dyn Fn() -> Result<(), ErroDelegar>>,
        env: &dyn AmbienteDelegacao,
        agora: i64,
    ) -> Result<RegistroDelegacao, ErroDelegar> {
        let reserva_igual = |t: &TarefaTecnica| {
            t.reserva.as_ref().is_some_and(|r| {
                r.titular_id == titular_id
                    && r.version_reserva == version_reserva
                    && r.geracao == geracao
            })
        };

        // Revalida o StoreMc imediatamente antes de lançar (evita TOCTOU reserva x confirmar).
        let erro_antes_lancar = match env.recarregar_tarefa(task_id) {
            Err(err) => Some(err),
            Ok((tarefa_atual, projeto_atual, pausa_atual)) => {
                if !reserva_igual(&tarefa_atual) {
                    Some(ErroDelegar::novo(
                        "reserva_mudou",
                        "A reserva da tarefa mudou antes do lançamento.",
                    ))
                } else {
                    let outros = {
                        let regs = self
                            .registros
                            .lock()
                            .unwrap_or_else(PoisonError::into_inner);
                        regs.iter()
                            .filter(|r| r.id != reg_id)
                            .cloned()
                            .collect::<Vec<_>>()
                    };
                    self.validar_regras_comuns(
                        &tarefa_atual,
                        projeto_atual.as_ref(),
                        agente,
                        pausa_atual,
                        modo,
                        &outros,
                        env,
                        agora,
                    )
                    .err()
                    .or_else(|| verificacao_extra.and_then(|f| f().err()))
                }
            }
        };
        if let Some(err) = erro_antes_lancar {
            self.mutar_e_persistir(
                |registros| {
                    if let Some(r) = registros.iter_mut().find(|r| r.id == reg_id) {
                        r.estado = EstadoDelegacao::Recusada;
                        r.motivo_codigo = Some(err.codigo.clone());
                        r.atualizado_em = agora;
                    }
                    Ok(())
                },
                || {
                    ErroDelegar::novo(
                        "persistencia_falhou",
                        "Falha ao persistir recusa antes do lançamento.",
                    )
                },
            )?;
            return Err(err);
        }

        // Marca `Lancando` antes de abrir o processo: um reinício aqui vira `Incerta`.
        self.mutar_e_persistir(
            |registros| {
                if let Some(r) = registros.iter_mut().find(|r| r.id == reg_id) {
                    r.estado = EstadoDelegacao::Lancando;
                    r.atualizado_em = agora;
                }
                Ok(())
            },
            || {
                ErroDelegar::novo(
                    "persistencia_falhou",
                    "Falha ao atualizar estado do disparo.",
                )
            },
        )?;

        let so_planejar = modo == ModoDelegacao::Planejar;
        let launch_res = env.lancar(
            pasta_execucao,
            prompt,
            agente_para_launch(agente),
            so_planejar,
        );

        if launch_res.ok {
            // Registra a sessão no quadro fora do lock de `registros`.
            let projeto_nome =
                crate::session_window::folder_name(&pasta_execucao.to_string_lossy()).to_string();
            let card_id = env.registrar_sessao(
                agente_slug(agente),
                &projeto_nome,
                &pasta_execucao.to_string_lossy(),
                so_planejar,
                Some(task_id),
            );
            let _persist = self
                .persist_lock
                .lock()
                .unwrap_or_else(PoisonError::into_inner);
            let (out, snapshot) = {
                let mut registros = self
                    .registros
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner);
                let reg = registros
                    .iter_mut()
                    .find(|r| r.id == reg_id)
                    .ok_or_else(|| {
                        ErroDelegar::novo("registro_sumiu", "Registro do disparo não encontrado.")
                    })?;
                reg.estado = EstadoDelegacao::Aberta;
                reg.session_card_id = Some(card_id);
                reg.atualizado_em = agora;
                (reg.clone(), registros.clone())
            };
            let _ = salvar_registros(&self.dir, &snapshot);
            Ok(out)
        } else {
            let codigo = erro_launch_codigo(launch_res.error);
            let _persist = self
                .persist_lock
                .lock()
                .unwrap_or_else(PoisonError::into_inner);
            let snapshot = {
                let mut registros = self
                    .registros
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner);
                let reg = registros
                    .iter_mut()
                    .find(|r| r.id == reg_id)
                    .ok_or_else(|| {
                        ErroDelegar::novo("registro_sumiu", "Registro do disparo não encontrado.")
                    })?;
                reg.estado = EstadoDelegacao::Recusada;
                reg.motivo_codigo = Some(codigo.into());
                reg.atualizado_em = agora;
                registros.clone()
            };
            let _ = salvar_registros(&self.dir, &snapshot);
            Err(ErroDelegar::novo(
                codigo,
                "Não foi possível iniciar o agente.",
            ))
        }
    }

    fn validar_origem_transferencia(
        &self,
        registros: &[RegistroDelegacao],
        task_id: &str,
        delegacao_origem_id: &str,
        exigir_nao_congelada: bool,
    ) -> Result<(RegistroDelegacao, PathBuf, String), ErroDelegar> {
        let Some(origem) = registros
            .iter()
            .find(|r| r.id == delegacao_origem_id.trim() && r.task_id == task_id)
        else {
            return Err(ErroDelegar::novo(
                "nao_encontrada",
                "Delegação de origem não encontrada para esta tarefa.",
            ));
        };
        let Some(ultima_idx) = ultima_delegacao_idx(registros, task_id) else {
            return Err(ErroDelegar::novo(
                "nao_encontrada",
                "Delegação de origem não encontrada para esta tarefa.",
            ));
        };
        if registros[ultima_idx].id != origem.id {
            return Err(ErroDelegar::novo(
                "origem_antiga",
                "Apenas a delegação mais recente da tarefa pode ser transferida.",
            ));
        }
        if exigir_nao_congelada && origem.congelada {
            return Err(ErroDelegar::novo(
                "tarefa_congelada",
                "A tarefa está congelada. Descongele antes de transferir.",
            ));
        }
        if !matches!(
            origem.estado,
            EstadoDelegacao::Encerrada | EstadoDelegacao::Reconciliada
        ) {
            return Err(ErroDelegar::novo(
                "escritor_nao_parado",
                "A sessão de origem ainda não parou. Encerre ou reconcilie manualmente antes de transferir.",
            ));
        }
        if origem.modo != ModoDelegacao::Escrever {
            return Err(ErroDelegar::novo(
                "sem_worktree",
                "Apenas delegações de escrita com cópia isolada podem ser transferidas.",
            ));
        }
        let wt_str = origem
            .worktree_path
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                ErroDelegar::novo(
                    "sem_worktree",
                    "A delegação de origem não possui cópia isolada registrada.",
                )
            })?;
        let wt = PathBuf::from(wt_str);
        if !wt.is_absolute() || !esta_dentro(&wt, &self.raiz_worktrees) || !wt.is_dir() {
            return Err(ErroDelegar::novo(
                "sem_worktree",
                "A cópia isolada de origem não existe mais ou está fora da pasta do Lumen.",
            ));
        }
        let base_branch = origem
            .base_branch
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("HEAD")
            .to_string();
        Ok((origem.clone(), wt, base_branch))
    }

    /// MC08 passo 1: gera a prévia da transferência supervisionada com checkpoint e token único.
    pub fn preparar_transferencia(
        &self,
        tarefa: &TarefaTecnica,
        projeto: Option<&ProjetoRegra>,
        pedido: &PedidoTransferencia,
        pausa_global: bool,
        env: &dyn AmbienteDelegacao,
        agora: i64,
    ) -> Result<PreviaTransferencia, ErroDelegar> {
        self.garantir_nao_corrompido()?;
        let prompt = delegar::validar_pedido(&pedido.prompt)
            .map_err(|e| ErroDelegar::novo("prompt_invalido", e.to_string()))?;
        let pendencias = validar_pendencias(&pedido.pendencias)?;

        let registros = self
            .registros
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone();

        self.validar_regras_comuns(
            tarefa,
            projeto,
            pedido.novo_agente,
            pausa_global,
            ModoDelegacao::Escrever,
            &registros,
            env,
            agora,
        )?;

        let (origem, wt_path, base_branch) = self.validar_origem_transferencia(
            &registros,
            &tarefa.task_id,
            &pedido.delegacao_origem_id,
            true,
        )?;

        let checkpoint = capturar_checkpoint(
            &wt_path,
            &base_branch,
            tarefa.evidencias.testes_locais,
            pendencias,
            env,
            agora,
        )?;

        let token = crate::action_cards::random_hex(16)
            .map_err(|_| ErroDelegar::novo("token_falhou", "Falha ao gerar token de prévia."))?;
        let idempotency_key = limpar_idempotency_key(pedido.idempotency_key.as_deref());
        let expira_em = agora.saturating_add(VALIDADE_TOKEN_MS);
        let aviso_conta =
            (pedido.novo_agente == AgentePermitido::Antigravity).then(|| env.aviso_antigravity());

        let res_atual = tarefa.reserva.as_ref().ok_or_else(|| {
            ErroDelegar::novo("sem_reserva", "Reserve a tarefa antes de transferir.")
        })?;

        let pendente = PreviaTransferenciaPendente {
            idempotency_key: idempotency_key.clone(),
            task_id: tarefa.task_id.clone(),
            delegacao_origem_id: origem.id.clone(),
            project_repo: tarefa.project_repo.clone(),
            base_path: PathBuf::from(&origem.base_path),
            worktree_path: wt_path.clone(),
            branch_criada: origem.branch_criada.clone(),
            novo_agente: pedido.novo_agente,
            prompt,
            checkpoint: checkpoint.clone(),
            titular_id: res_atual.titular_id.clone(),
            version_reserva: res_atual.version_reserva,
            geracao: res_atual.geracao,
            expira_em,
        };

        let mut previas = self
            .previas_transf
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        previas.retain(|_, p| p.expira_em > agora);
        previas.insert(token.clone(), pendente);

        Ok(PreviaTransferencia {
            token,
            idempotency_key,
            task_id: tarefa.task_id.clone(),
            delegacao_origem_id: origem.id,
            agente_origem: origem.agente,
            worktree_path: wt_path.to_string_lossy().into_owned(),
            novo_agente: pedido.novo_agente,
            checkpoint,
            aviso_conta,
            expira_em,
        })
    }

    /// MC08 passo 2: consome o token, valida base/HEAD/árvore sem mudanças e abre o novo agente
    /// na mesma cópia isolada.
    #[allow(clippy::too_many_arguments)]
    pub fn confirmar_transferencia(
        &self,
        token: &str,
        idempotency_key: &str,
        tarefa: &TarefaTecnica,
        projeto: Option<&ProjetoRegra>,
        pausa_global: bool,
        env: &dyn AmbienteDelegacao,
        agora: i64,
    ) -> Result<RegistroDelegacao, ErroDelegar> {
        self.garantir_nao_corrompido()?;
        let pendente =
            consumir_previa_pendente(&self.previas_transf, token, idempotency_key, tarefa, agora)?;

        let (wt_path, base_branch) = {
            let registros = self
                .registros
                .lock()
                .unwrap_or_else(PoisonError::into_inner);

            if registros
                .iter()
                .any(|r| r.idempotency_key == pendente.idempotency_key)
            {
                return Err(ErroDelegar::novo(
                    "duplicado",
                    "Este disparo já foi processado (clique duplo ignorado).",
                ));
            }

            self.validar_regras_em_memoria(
                tarefa,
                projeto,
                pendente.novo_agente,
                pausa_global,
                ModoDelegacao::Escrever,
                &registros,
                agora,
            )?;

            let (_origem, wt_path, base_branch) = self.validar_origem_transferencia(
                &registros,
                &pendente.task_id,
                &pendente.delegacao_origem_id,
                true,
            )?;
            (wt_path, base_branch)
        };

        Self::validar_agente_disponivel(pendente.novo_agente, env)?;
        verificar_checkpoint_inalterado(&wt_path, &base_branch, &pendente.checkpoint, env)?;

        let id_curto = crate::action_cards::random_hex(6).unwrap_or_else(|_| "000000".into());
        let id = format!("del-{id_curto}");

        let reg_id = self.inserir_e_persistir_registro(
            |registros| {
                if registros
                    .iter()
                    .any(|r| r.idempotency_key == pendente.idempotency_key)
                {
                    return Err(ErroDelegar::novo(
                        "duplicado",
                        "Este disparo já foi processado (clique duplo ignorado).",
                    ));
                }

                self.validar_regras_em_memoria(
                    tarefa,
                    projeto,
                    pendente.novo_agente,
                    pausa_global,
                    ModoDelegacao::Escrever,
                    registros,
                    agora,
                )?;

                let (_origem, wt_path, base_branch) = self.validar_origem_transferencia(
                    registros,
                    &pendente.task_id,
                    &pendente.delegacao_origem_id,
                    true,
                )?;

                let wt_str = wt_path.to_string_lossy().into_owned();
                validar_worktree_livre(
                    registros,
                    &wt_str,
                    "A cópia isolada de destino já está em uso por outra sessão.",
                )?;

                Ok(RegistroDelegacao {
                    id,
                    task_id: pendente.task_id.clone(),
                    project_repo: pendente.project_repo.clone(),
                    base_path: pendente.base_path.to_string_lossy().into_owned(),
                    base_branch: Some(base_branch),
                    worktree_path: Some(wt_str),
                    branch_criada: pendente.branch_criada.clone(),
                    agente: pendente.novo_agente,
                    modo: ModoDelegacao::Escrever,
                    estado: EstadoDelegacao::Preparando,
                    idempotency_key: pendente.idempotency_key.clone(),
                    motivo_codigo: None,
                    session_card_id: None,
                    checkpoint: Some(pendente.checkpoint.clone()),
                    transferido_de: Some(pendente.delegacao_origem_id.clone()),
                    congelada: false,
                    criado_em: agora,
                    atualizado_em: agora,
                })
            },
            "Falha ao persistir a transferência.",
        )?;

        let verificacao_extra = || {
            verificar_checkpoint_inalterado(
                &pendente.worktree_path,
                &pendente.checkpoint.base_branch,
                &pendente.checkpoint,
                env,
            )
        };

        self.revalidar_e_lancar(
            &reg_id,
            &pendente.worktree_path,
            &pendente.task_id,
            pendente.novo_agente,
            ModoDelegacao::Escrever,
            &pendente.prompt,
            &pendente.titular_id,
            pendente.version_reserva,
            pendente.geracao,
            Some(&verificacao_extra),
            env,
            agora,
        )
    }

    /// MC08: congela uma delegação parada, salvando o checkpoint atual e bloqueando nova escrita
    /// ou transferência até o dono descongelar.
    pub fn congelar(
        &self,
        delegacao_id: &str,
        tarefa: &TarefaTecnica,
        pendencias: Vec<String>,
        env: &dyn AmbienteDelegacao,
        agora: i64,
    ) -> Result<RegistroDelegacao, ErroDelegar> {
        self.garantir_nao_corrompido()?;
        let mut pendencias_limpas = validar_pendencias(&pendencias)?;
        let delegacao_id_limpa = delegacao_id.trim();

        let alvo = {
            let registros = self
                .registros
                .lock()
                .unwrap_or_else(PoisonError::into_inner);
            let reg = registros
                .iter()
                .find(|r| r.id == delegacao_id_limpa && r.task_id == tarefa.task_id)
                .ok_or_else(|| {
                    ErroDelegar::novo("nao_encontrada", "Registro de delegação não encontrado.")
                })?;
            if !matches!(
                reg.estado,
                EstadoDelegacao::Encerrada | EstadoDelegacao::Reconciliada
            ) {
                return Err(ErroDelegar::novo(
                    "escritor_nao_parado",
                    "A sessão ainda não parou. Encerre ou reconcilie manualmente antes de congelar.",
                ));
            }
            reg.clone()
        };

        // Congelar sem informar pendências mantém as já anotadas na transferência.
        if pendencias_limpas.is_empty() {
            if let Some(anterior) = &alvo.checkpoint {
                pendencias_limpas = anterior.pendencias.clone();
            }
        }

        let checkpoint_capturado = if alvo.modo == ModoDelegacao::Escrever {
            let wt_str = alvo
                .worktree_path
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty());
            if let Some(wt_s) = wt_str {
                let wt = PathBuf::from(wt_s);
                if wt.is_absolute() && esta_dentro(&wt, &self.raiz_worktrees) && wt.is_dir() {
                    let base_branch = alvo
                        .base_branch
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .unwrap_or("HEAD");
                    Some(capturar_checkpoint(
                        &wt,
                        base_branch,
                        tarefa.evidencias.testes_locais,
                        pendencias_limpas,
                        env,
                        agora,
                    )?)
                } else {
                    None
                }
            } else {
                None
            }
        } else {
            None
        };

        self.mutar_e_persistir(
            |registros| {
                let reg = registros
                    .iter_mut()
                    .find(|r| r.id == delegacao_id_limpa && r.task_id == tarefa.task_id)
                    .ok_or_else(|| {
                        ErroDelegar::novo("nao_encontrada", "Registro de delegação não encontrado.")
                    })?;
                if !matches!(
                    reg.estado,
                    EstadoDelegacao::Encerrada | EstadoDelegacao::Reconciliada
                ) {
                    return Err(ErroDelegar::novo(
                        "escritor_nao_parado",
                        "A sessão ainda não parou. Encerre ou reconcilie manualmente antes de congelar.",
                    ));
                }
                if let Some(checkpoint) = checkpoint_capturado {
                    reg.checkpoint = Some(checkpoint);
                }
                reg.congelada = true;
                reg.atualizado_em = agora;
                Ok(reg.clone())
            },
            || ErroDelegar::novo("persistencia_falhou", "Falha ao gravar congelamento."),
        )
    }

    /// MC08: ação própria sem prévia que descongela a delegação e libera escrita/transferência.
    pub fn descongelar(
        &self,
        delegacao_id: &str,
        agora: i64,
    ) -> Result<RegistroDelegacao, ErroDelegar> {
        self.atualizar_registro(
            delegacao_id,
            agora,
            "Falha ao gravar descongelamento.",
            |reg| {
                reg.congelada = false;
            },
        )
    }

    /// Reconciliação manual pelo dono: libera uma delegação `Incerta` ou `Aberta` sem apagar worktree.
    pub fn reconciliar(
        &self,
        delegacao_id: &str,
        agora: i64,
    ) -> Result<RegistroDelegacao, ErroDelegar> {
        self.atualizar_registro(
            delegacao_id,
            agora,
            "Falha ao gravar reconciliação.",
            |reg| {
                reg.estado = EstadoDelegacao::Reconciliada;
                reg.motivo_codigo = Some("reconciliado_manualmente".into());
            },
        )
    }

    /// MC06: chamado quando uma sessão vinculada a `task_id` encerra no `delegar_quadro`.
    /// Só deixa de contar como escritor ativo quando o fim da sessão é certo (`fim_certo == true`);
    /// caso contrário marca `Incerta` para exigir reconciliação manual.
    pub fn encerrar_por_sessao(
        &self,
        session_card_id: &str,
        task_id: &str,
        fim_certo: bool,
        agora: i64,
    ) -> bool {
        if self.corrompido() {
            return false;
        }
        let _persist = self
            .persist_lock
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        let snapshot = {
            let mut registros = self
                .registros
                .lock()
                .unwrap_or_else(PoisonError::into_inner);
            let Some(reg) = registros.iter_mut().find(|r| {
                r.task_id == task_id
                    && r.session_card_id.as_deref() == Some(session_card_id)
                    && matches!(
                        r.estado,
                        EstadoDelegacao::Preparando
                            | EstadoDelegacao::Lancando
                            | EstadoDelegacao::Aberta
                    )
            }) else {
                return false;
            };
            if fim_certo {
                reg.estado = EstadoDelegacao::Encerrada;
                reg.motivo_codigo = Some("sessao_encerrada".into());
            } else {
                reg.estado = EstadoDelegacao::Incerta;
                reg.motivo_codigo = Some("fim_sessao_incerto".into());
            }
            reg.atualizado_em = agora;
            registros.clone()
        };
        let _ = salvar_registros(&self.dir, &snapshot);
        true
    }
}

fn validar_pendencias(raw: &[String]) -> Result<Vec<String>, ErroDelegar> {
    if raw.len() > MAX_PENDENCIAS {
        return Err(ErroDelegar::novo(
            "pendencia_invalida",
            format!("Informe no máximo {MAX_PENDENCIAS} pendências curtas."),
        ));
    }
    let mut out = Vec::with_capacity(raw.len());
    for item in raw {
        if item.chars().any(char::is_control) {
            return Err(ErroDelegar::novo(
                "pendencia_invalida",
                "As pendências não podem conter caracteres de controle ou quebras de linha.",
            ));
        }
        let limpa = item.trim();
        if limpa.is_empty() || limpa.chars().count() > MAX_PENDENCIA_CHARS {
            return Err(ErroDelegar::novo(
                "pendencia_invalida",
                format!("Cada pendência deve ter entre 1 e {MAX_PENDENCIA_CHARS} caracteres."),
            ));
        }
        out.push(limpa.to_string());
    }
    Ok(out)
}

/// Última delegação que de fato pode ter escrito: planejamentos e disparos recusados não contam,
/// senão uma transferência que falhou ao abrir deixaria a cópia isolada sem como ser retomada.
fn ultima_delegacao_idx(registros: &[RegistroDelegacao], task_id: &str) -> Option<usize> {
    let mut best: Option<(usize, i64)> = None;
    for (idx, reg) in registros.iter().enumerate() {
        if reg.task_id != task_id
            || reg.modo != ModoDelegacao::Escrever
            || reg.estado == EstadoDelegacao::Recusada
        {
            continue;
        }
        match best {
            None => best = Some((idx, reg.atualizado_em)),
            Some((_, ts)) if reg.atualizado_em >= ts => best = Some((idx, reg.atualizado_em)),
            _ => {}
        }
    }
    best.map(|(idx, _)| idx)
}

fn capturar_checkpoint(
    worktree: &Path,
    base_branch: &str,
    estado_testes: TestesLocaisEstado,
    pendencias: Vec<String>,
    env: &dyn AmbienteDelegacao,
    agora: i64,
) -> Result<CheckpointDelegacao, ErroDelegar> {
    let base_sha = env.git_merge_base(worktree, base_branch).map_err(|_| {
        ErroDelegar::novo(
            "checkpoint_falhou",
            "Não foi possível calcular a base comum das mudanças.",
        )
    })?;
    let head_sha = env.git_head_sha(worktree).map_err(|_| {
        ErroDelegar::novo(
            "checkpoint_falhou",
            "Não foi possível ler o ponto atual da cópia isolada.",
        )
    })?;
    let diff_hash = env.git_tree_fingerprint(worktree).map_err(|_| {
        ErroDelegar::novo(
            "checkpoint_falhou",
            "Não foi possível gerar a impressão das mudanças.",
        )
    })?;
    let diff_resumo = env
        .git_diff_resumo(worktree, &base_sha, &diff_hash)
        .map_err(|_| {
            ErroDelegar::novo(
                "checkpoint_falhou",
                "Não foi possível resumir as mudanças da cópia isolada.",
            )
        })?;
    Ok(CheckpointDelegacao {
        base_branch: base_branch.to_string(),
        base_sha,
        head_sha,
        diff_resumo,
        diff_hash,
        estado_testes,
        pendencias,
        criado_em: agora,
    })
}

fn verificar_checkpoint_inalterado(
    worktree: &Path,
    base_branch: &str,
    esperado: &CheckpointDelegacao,
    env: &dyn AmbienteDelegacao,
) -> Result<(), ErroDelegar> {
    let base_atual = env.git_merge_base(worktree, base_branch).map_err(|_| {
        ErroDelegar::novo(
            "checkpoint_falhou",
            "Não foi possível verificar a base comum antes da transferência.",
        )
    })?;
    if base_atual != esperado.base_sha {
        return Err(ErroDelegar::novo(
            "base_divergente",
            "A base das mudanças divergiu desde a prévia. Gere uma nova prévia.",
        ));
    }
    let head_atual = env.git_head_sha(worktree).map_err(|_| {
        ErroDelegar::novo(
            "checkpoint_falhou",
            "Não foi possível verificar o ponto atual antes da transferência.",
        )
    })?;
    let fp_atual = env.git_tree_fingerprint(worktree).map_err(|_| {
        ErroDelegar::novo(
            "checkpoint_falhou",
            "Não foi possível gerar a impressão das mudanças antes da transferência.",
        )
    })?;
    if head_atual != esperado.head_sha || fp_atual != esperado.diff_hash {
        return Err(ErroDelegar::novo(
            "diff_divergente",
            "As mudanças da cópia isolada foram alteradas desde a prévia. Gere uma nova prévia.",
        ));
    }
    Ok(())
}

fn agora_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub(crate) fn store_global() -> &'static StoreDelegar {
    static STORE: OnceLock<StoreDelegar> = OnceLock::new();
    STORE.get_or_init(|| {
        let dir = mc_quadro::dir();
        let raiz_wt = crate::settings::local_dir()
            .join("mission-control")
            .join("worktrees");
        StoreDelegar::abrir(dir, raiz_wt)
    })
}

fn resolver_tarefa_e_projeto_da_visao(
    visao: VisaoMc,
    task_id: &str,
    verificar_bloqueios: bool,
) -> Result<(TarefaTecnica, Option<ProjetoRegra>), ErroDelegar> {
    if visao.corrompido {
        return Err(ErroDelegar::novo(
            "arquivo_corrompido",
            "Arquivo técnico corrompido: delegação bloqueada.",
        ));
    }
    if verificar_bloqueios {
        // Dependência pendente surgida depois da reserva também bloqueia o disparo.
        if let Some(motivo) = visao.bloqueios.get(task_id) {
            return Err(ErroDelegar::novo("bloqueada", motivo.clone()));
        }
    }
    let tarefa = visao
        .tarefas
        .into_iter()
        .find(|t| t.task_id == task_id)
        .ok_or_else(|| {
            ErroDelegar::novo(
                "tarefa_nao_encontrada",
                "Crie o registro técnico do cartão antes de delegar.",
            )
        })?;
    let projeto = visao
        .projetos
        .into_iter()
        .find(|p| p.repo.eq_ignore_ascii_case(&tarefa.project_repo));
    Ok((tarefa, projeto))
}

fn carregar_tarefa_e_projeto_com_bloqueios(
    task_id: &str,
    verificar_bloqueios: bool,
) -> Result<(TarefaTecnica, Option<ProjetoRegra>, bool), ErroDelegar> {
    let pausa = crate::pausa_global::is_paused();
    let visao = mc_quadro::store_global().visao(pausa);
    let (tarefa, projeto) =
        resolver_tarefa_e_projeto_da_visao(visao, task_id, verificar_bloqueios)?;
    Ok((tarefa, projeto, pausa))
}

fn carregar_tarefa_e_projeto(
    task_id: &str,
) -> Result<(TarefaTecnica, Option<ProjetoRegra>, bool), ErroDelegar> {
    carregar_tarefa_e_projeto_com_bloqueios(task_id, true)
}

fn erro_para_json(err: ErroDelegar) -> String {
    serde_json::to_string(&err).unwrap_or(err.motivo)
}

fn erro_tarefa_interna() -> String {
    erro_para_json(ErroDelegar::novo(
        "erro_interno",
        "Falha interna ao executar a delegação.",
    ))
}

#[tauri::command]
pub fn mc_delegar_listar(window: WebviewWindow) -> Result<Vec<RegistroDelegacao>, String> {
    crate::window_guard::only_hub(&window)?;
    Ok(store_global().listar())
}

#[tauri::command]
pub async fn mc_delegar_preparar(
    window: WebviewWindow,
    pedido: PedidoPrevia,
) -> Result<PreviaDelegacao, String> {
    crate::window_guard::only_hub(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let (tarefa, projeto, pausa) =
            carregar_tarefa_e_projeto(&pedido.task_id).map_err(erro_para_json)?;
        store_global()
            .preparar(
                &tarefa,
                projeto.as_ref(),
                &pedido,
                pausa,
                &AmbienteReal,
                agora_ms(),
            )
            .map_err(erro_para_json)
    })
    .await
    .map_err(|_| erro_tarefa_interna())?
}

#[tauri::command]
pub async fn mc_delegar_confirmar(
    window: WebviewWindow,
    task_id: String,
    token: String,
    idempotency_key: String,
) -> Result<RegistroDelegacao, String> {
    crate::window_guard::only_hub(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let (tarefa, projeto, pausa) =
            carregar_tarefa_e_projeto(&task_id).map_err(erro_para_json)?;
        store_global()
            .confirmar(
                &token,
                &idempotency_key,
                &tarefa,
                projeto.as_ref(),
                pausa,
                &AmbienteReal,
                agora_ms(),
            )
            .map_err(erro_para_json)
    })
    .await
    .map_err(|_| erro_tarefa_interna())?
}

#[tauri::command]
pub fn mc_delegar_reconciliar(
    window: WebviewWindow,
    delegacao_id: String,
) -> Result<RegistroDelegacao, String> {
    crate::window_guard::only_hub(&window)?;
    store_global()
        .reconciliar(&delegacao_id, agora_ms())
        .map_err(erro_para_json)
}

#[tauri::command]
pub async fn mc_delegar_preparar_transferencia(
    window: WebviewWindow,
    pedido: PedidoTransferencia,
) -> Result<PreviaTransferencia, String> {
    crate::window_guard::only_hub(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let (tarefa, projeto, pausa) =
            carregar_tarefa_e_projeto(&pedido.task_id).map_err(erro_para_json)?;
        store_global()
            .preparar_transferencia(
                &tarefa,
                projeto.as_ref(),
                &pedido,
                pausa,
                &AmbienteReal,
                agora_ms(),
            )
            .map_err(erro_para_json)
    })
    .await
    .map_err(|_| erro_tarefa_interna())?
}

#[tauri::command]
pub async fn mc_delegar_confirmar_transferencia(
    window: WebviewWindow,
    task_id: String,
    token: String,
    idempotency_key: String,
) -> Result<RegistroDelegacao, String> {
    crate::window_guard::only_hub(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let (tarefa, projeto, pausa) =
            carregar_tarefa_e_projeto(&task_id).map_err(erro_para_json)?;
        store_global()
            .confirmar_transferencia(
                &token,
                &idempotency_key,
                &tarefa,
                projeto.as_ref(),
                pausa,
                &AmbienteReal,
                agora_ms(),
            )
            .map_err(erro_para_json)
    })
    .await
    .map_err(|_| erro_tarefa_interna())?
}

#[tauri::command]
pub async fn mc_delegar_congelar(
    window: WebviewWindow,
    task_id: String,
    delegacao_id: String,
    pendencias: Vec<String>,
) -> Result<RegistroDelegacao, String> {
    crate::window_guard::only_hub(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        // Congelar não dispara agente; precisa funcionar mesmo sob pausa global ou bloqueios de execução.
        let (tarefa, _projeto, _pausa) =
            carregar_tarefa_e_projeto_com_bloqueios(&task_id, false).map_err(erro_para_json)?;
        store_global()
            .congelar(
                &delegacao_id,
                &tarefa,
                pendencias,
                &AmbienteReal,
                agora_ms(),
            )
            .map_err(erro_para_json)
    })
    .await
    .map_err(|_| erro_tarefa_interna())?
}

#[tauri::command]
pub fn mc_delegar_descongelar(
    window: WebviewWindow,
    delegacao_id: String,
) -> Result<RegistroDelegacao, String> {
    crate::window_guard::only_hub(&window)?;
    store_global()
        .descongelar(&delegacao_id, agora_ms())
        .map_err(erro_para_json)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::{Cell, RefCell};

    type FakeSessao = (String, String, String, bool, Option<String>);
    type RecargaOverride = Result<(TarefaTecnica, Option<ProjetoRegra>, bool), ErroDelegar>;

    struct FakeEnv {
        agente_ok: Cell<bool>,
        base_suja: Cell<bool>,
        head_sha: RefCell<String>,
        merge_base_sha: RefCell<String>,
        tree_fp: RefCell<String>,
        diff_resumo: RefCell<ResumoDiff>,
        worktrees_criadas: RefCell<Vec<(PathBuf, PathBuf, String, String)>>,
        lancamentos: RefCell<Vec<(PathBuf, String, LaunchAgent, bool)>>,
        sessoes: RefCell<Vec<FakeSessao>>,
        launch_ok: Cell<bool>,
        recarregar_override: RefCell<Option<RecargaOverride>>,
    }

    impl Default for FakeEnv {
        fn default() -> Self {
            Self {
                agente_ok: Cell::new(true),
                base_suja: Cell::new(false),
                head_sha: RefCell::new("1111111111111111111111111111111111111111".into()),
                merge_base_sha: RefCell::new("2222222222222222222222222222222222222222".into()),
                tree_fp: RefCell::new("3333333333333333333333333333333333333333".into()),
                diff_resumo: RefCell::new(ResumoDiff {
                    arquivos: vec![DiffArquivoResumo {
                        arquivo: "src/app.rs".into(),
                        insercoes: 12,
                        remocoes: 3,
                        nao_rastreado: false,
                    }],
                    total_arquivos: 1,
                    total_insercoes: 12,
                    total_remocoes: 3,
                }),
                worktrees_criadas: RefCell::new(Vec::new()),
                lancamentos: RefCell::new(Vec::new()),
                sessoes: RefCell::new(Vec::new()),
                launch_ok: Cell::new(true),
                recarregar_override: RefCell::new(None),
            }
        }
    }

    impl AmbienteDelegacao for FakeEnv {
        fn agente_disponivel(&self, _agente: LaunchAgent) -> bool {
            self.agente_ok.get()
        }
        fn git_status_sujo(&self, _base: &Path) -> Result<bool, String> {
            Ok(self.base_suja.get())
        }
        fn git_branch_atual(&self, _base: &Path) -> Option<String> {
            Some("main".into())
        }
        fn git_head_sha(&self, _dir: &Path) -> Result<String, String> {
            Ok(self.head_sha.borrow().clone())
        }
        fn git_merge_base(&self, _dir: &Path, _base_ref: &str) -> Result<String, String> {
            Ok(self.merge_base_sha.borrow().clone())
        }
        fn git_tree_fingerprint(&self, _dir: &Path) -> Result<String, String> {
            Ok(self.tree_fp.borrow().clone())
        }
        fn git_diff_resumo(
            &self,
            _dir: &Path,
            _base_sha: &str,
            _tree_sha: &str,
        ) -> Result<ResumoDiff, String> {
            Ok(self.diff_resumo.borrow().clone())
        }
        fn criar_worktree(
            &self,
            base: &Path,
            worktree: &Path,
            branch: &str,
            base_ref: &str,
        ) -> Result<(), String> {
            self.worktrees_criadas.borrow_mut().push((
                base.to_path_buf(),
                worktree.to_path_buf(),
                branch.to_string(),
                base_ref.to_string(),
            ));
            Ok(())
        }
        fn recarregar_tarefa(
            &self,
            task_id: &str,
        ) -> Result<(TarefaTecnica, Option<ProjetoRegra>, bool), ErroDelegar> {
            if let Some(res) = self.recarregar_override.borrow().clone() {
                return res;
            }
            Ok((tarefa_ok(task_id), None, false))
        }
        fn lancar(
            &self,
            folder: &Path,
            prompt: &str,
            agente: LaunchAgent,
            plan_only: bool,
        ) -> LaunchResult {
            self.lancamentos.borrow_mut().push((
                folder.to_path_buf(),
                prompt.to_string(),
                agente,
                plan_only,
            ));
            LaunchResult {
                ok: self.launch_ok.get(),
                error: (!self.launch_ok.get()).then_some(LaunchError::TerminalStartFailed),
            }
        }
        fn registrar_sessao(
            &self,
            agente: &str,
            projeto: &str,
            pasta: &str,
            so_planejar: bool,
            task_id: Option<&str>,
        ) -> String {
            let id = format!("sessao-fake-{}", self.sessoes.borrow().len() + 1);
            self.sessoes.borrow_mut().push((
                agente.to_string(),
                projeto.to_string(),
                pasta.to_string(),
                so_planejar,
                task_id.map(str::to_string),
            ));
            id
        }
        fn aviso_antigravity(&self) -> String {
            "abre na conta logada no agy. Cota das contas agy indisponível.".into()
        }
    }

    struct TempCtx {
        dir: PathBuf,
        base: PathBuf,
        worktrees: PathBuf,
    }

    impl TempCtx {
        fn novo(nome: &str) -> Self {
            let root = std::env::temp_dir().join(format!(
                "lumen-mc05-{nome}-{}-{}",
                std::process::id(),
                agora_ms()
            ));
            let _ = std::fs::remove_dir_all(&root);
            let dir = root.join("store");
            let base = root.join("repo-dono");
            let worktrees = root.join("worktrees");
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::create_dir_all(&base).unwrap();
            std::fs::create_dir_all(&worktrees).unwrap();
            Self {
                dir,
                base,
                worktrees,
            }
        }
    }

    impl Drop for TempCtx {
        fn drop(&mut self) {
            if let Some(root) = self.dir.parent() {
                let _ = std::fs::remove_dir_all(root);
            }
        }
    }

    fn tarefa_ok(id: &str) -> TarefaTecnica {
        TarefaTecnica {
            task_id: id.into(),
            project_repo: "dono/piloto".into(),
            estado: EstadoTarefa::Pronto,
            human_only: false,
            objective: "Objetivo sintético".into(),
            version: 1,
            reserva: Some(mc_quadro::Reserva {
                titular_id: "hub-dono".into(),
                origem: "manual".into(),
                reservado_em: 1,
                version_reserva: 1,
                expira_em: None,
                geracao: 0,
            }),
            ..TarefaTecnica::default()
        }
    }

    fn projeto_ok(base: &Path) -> ProjetoRegra {
        ProjetoRegra {
            repo: "dono/piloto".into(),
            pasta_local: Some(base.to_string_lossy().into_owned()),
            base_branch: Some("main".into()),
            agentes_permitidos: vec![
                AgentePermitido::Claude,
                AgentePermitido::Codex,
                AgentePermitido::Antigravity,
            ],
            wip_limit: 2,
            restricoes: Vec::new(),
            mcp_habilitado: false,
            ..ProjetoRegra::default()
        }
    }

    #[test]
    fn base_suja_recusa_escrita_e_oferece_apenas_planejar() {
        let ctx = TempCtx::novo("base-suja");
        let store = StoreDelegar::abrir(ctx.dir.clone(), ctx.worktrees.clone());
        let env = FakeEnv::default();
        env.base_suja.set(true);

        let err = store
            .preparar(
                &tarefa_ok("t-1"),
                Some(&projeto_ok(&ctx.base)),
                &PedidoPrevia {
                    task_id: "t-1".into(),
                    agente: AgentePermitido::Claude,
                    modo: ModoDelegacao::Escrever,
                    prompt: "Implemente o ajuste sintético".into(),
                    idempotency_key: None,
                },
                false,
                &env,
                1_000,
            )
            .unwrap_err();
        assert_eq!(err.codigo, "base_suja");
        assert!(err.pode_planejar);
        assert!(env.worktrees_criadas.borrow().is_empty());
        assert!(env.lancamentos.borrow().is_empty());

        // Em modo planejar, a base suja é preservada e permitida.
        let previa = store
            .preparar(
                &tarefa_ok("t-1"),
                Some(&projeto_ok(&ctx.base)),
                &PedidoPrevia {
                    task_id: "t-1".into(),
                    agente: AgentePermitido::Claude,
                    modo: ModoDelegacao::Planejar,
                    prompt: "Analise o ajuste sintético".into(),
                    idempotency_key: None,
                },
                false,
                &env,
                1_001,
            )
            .unwrap();
        assert!(previa.aviso_base_suja);
        assert!(previa.worktree_preview.is_none());
        let reg = store
            .confirmar(
                &previa.token,
                &previa.idempotency_key,
                &tarefa_ok("t-1"),
                Some(&projeto_ok(&ctx.base)),
                false,
                &env,
                1_002,
            )
            .unwrap();
        assert_eq!(reg.estado, EstadoDelegacao::Aberta);
        assert!(env.worktrees_criadas.borrow().is_empty());
        assert_eq!(env.lancamentos.borrow().len(), 1);
        assert!(env.lancamentos.borrow()[0].3, "plan_only = true");
    }

    #[test]
    fn pausa_agente_ausente_human_only_e_adiado_recusam_antes_da_worktree() {
        let ctx = TempCtx::novo("recusas");
        let store = StoreDelegar::abrir(ctx.dir.clone(), ctx.worktrees.clone());
        let env = FakeEnv::default();
        let proj = projeto_ok(&ctx.base);
        let pedido = PedidoPrevia {
            task_id: "t-1".into(),
            agente: AgentePermitido::Codex,
            modo: ModoDelegacao::Escrever,
            prompt: "Ajuste sintético".into(),
            idempotency_key: None,
        };

        // Pausa global
        let err = store
            .preparar(&tarefa_ok("t-1"), Some(&proj), &pedido, true, &env, 1_000)
            .unwrap_err();
        assert_eq!(err.codigo, "pausa_global");

        // human_only
        let mut hum = tarefa_ok("t-1");
        hum.human_only = true;
        let err = store
            .preparar(&hum, Some(&proj), &pedido, false, &env, 1_001)
            .unwrap_err();
        assert_eq!(err.codigo, "human_only");

        // adiado
        let mut adiada = tarefa_ok("t-1");
        adiada.estado = EstadoTarefa::Adiado;
        let err = store
            .preparar(&adiada, Some(&proj), &pedido, false, &env, 1_002)
            .unwrap_err();
        assert_eq!(err.codigo, "adiado");

        // sem reserva e já concluída
        let mut livre = tarefa_ok("t-1");
        livre.reserva = None;
        let err = store
            .preparar(&livre, Some(&proj), &pedido, false, &env, 1_002)
            .unwrap_err();
        assert_eq!(err.codigo, "sem_reserva");
        let mut feita = tarefa_ok("t-1");
        feita.estado = EstadoTarefa::Concluido;
        let err = store
            .preparar(&feita, Some(&proj), &pedido, false, &env, 1_002)
            .unwrap_err();
        assert_eq!(err.codigo, "tarefa_concluida");

        // agente ausente
        env.agente_ok.set(false);
        let err = store
            .preparar(&tarefa_ok("t-1"), Some(&proj), &pedido, false, &env, 1_003)
            .unwrap_err();
        assert_eq!(err.codigo, "agente_ausente");

        assert!(env.worktrees_criadas.borrow().is_empty());
        assert!(env.lancamentos.borrow().is_empty());
        assert!(store.listar().is_empty());
    }

    #[test]
    fn token_usado_duas_vezes_lanca_uma_vez_e_nao_persiste_segredos() {
        let ctx = TempCtx::novo("token-unico");
        let store = StoreDelegar::abrir(ctx.dir.clone(), ctx.worktrees.clone());
        let env = FakeEnv::default();
        let proj = projeto_ok(&ctx.base);
        let prompt = "PROMPT_SECRETO_SINTETICO_12345";

        let previa = store
            .preparar(
                &tarefa_ok("t-dup"),
                Some(&proj),
                &PedidoPrevia {
                    task_id: "t-dup".into(),
                    agente: AgentePermitido::Claude,
                    modo: ModoDelegacao::Escrever,
                    prompt: prompt.into(),
                    idempotency_key: Some("idem-1".into()),
                },
                false,
                &env,
                2_000,
            )
            .unwrap();

        let reg = store
            .confirmar(
                &previa.token,
                &previa.idempotency_key,
                &tarefa_ok("t-dup"),
                Some(&proj),
                false,
                &env,
                2_001,
            )
            .unwrap();
        assert_eq!(reg.estado, EstadoDelegacao::Aberta);
        assert_eq!(env.lancamentos.borrow().len(), 1);
        assert_eq!(env.sessoes.borrow()[0].4.as_deref(), Some("t-dup"));

        // Segunda tentativa com o mesmo token recusa e não relança.
        let err2 = store
            .confirmar(
                &previa.token,
                &previa.idempotency_key,
                &tarefa_ok("t-dup"),
                Some(&proj),
                false,
                &env,
                2_002,
            )
            .unwrap_err();
        assert_eq!(err2.codigo, "token_invalido");
        assert_eq!(env.lancamentos.borrow().len(), 1);

        // Arquivo persistido não contém prompt nem token.
        let disco = std::fs::read_to_string(ctx.dir.join(ARQUIVO)).unwrap();
        assert!(!disco.contains(prompt));
        assert!(!disco.contains(&previa.token));
    }

    #[test]
    fn reinicio_durante_lancamento_vira_incerta_e_bloqueia_ate_reconciliar() {
        let ctx = TempCtx::novo("reinicio");
        let inicial = vec![RegistroDelegacao {
            id: "del-rein".into(),
            task_id: "t-inc".into(),
            project_repo: "dono/piloto".into(),
            base_path: ctx.base.to_string_lossy().into_owned(),
            base_branch: Some("main".into()),
            worktree_path: Some(ctx.worktrees.join("wt-1").to_string_lossy().into_owned()),
            branch_criada: Some("lumen/mc-t-inc-1".into()),
            agente: AgentePermitido::Claude,
            modo: ModoDelegacao::Escrever,
            estado: EstadoDelegacao::Lancando,
            idempotency_key: "idem-rein".into(),
            motivo_codigo: None,
            session_card_id: None,
            checkpoint: None,
            transferido_de: None,
            congelada: false,
            criado_em: 100,
            atualizado_em: 100,
        }];
        salvar_registros(&ctx.dir, &inicial).unwrap();

        let store = StoreDelegar::abrir(ctx.dir.clone(), ctx.worktrees.clone());
        let lista = store.listar();
        assert_eq!(lista[0].estado, EstadoDelegacao::Incerta);
        assert_eq!(
            lista[0].motivo_codigo.as_deref(),
            Some("reinicio_durante_lancamento")
        );

        let env = FakeEnv::default();
        let err = store
            .preparar(
                &tarefa_ok("t-inc"),
                Some(&projeto_ok(&ctx.base)),
                &PedidoPrevia {
                    task_id: "t-inc".into(),
                    agente: AgentePermitido::Claude,
                    modo: ModoDelegacao::Planejar,
                    prompt: "Tentar novamente".into(),
                    idempotency_key: None,
                },
                false,
                &env,
                200,
            )
            .unwrap_err();
        assert_eq!(err.codigo, "disparo_incerto");

        // Reconciliação manual desbloqueia.
        let rec = store.reconciliar("del-rein", 300).unwrap();
        assert_eq!(rec.estado, EstadoDelegacao::Reconciliada);
        let previa = store
            .preparar(
                &tarefa_ok("t-inc"),
                Some(&projeto_ok(&ctx.base)),
                &PedidoPrevia {
                    task_id: "t-inc".into(),
                    agente: AgentePermitido::Claude,
                    modo: ModoDelegacao::Planejar,
                    prompt: "Tentar após reconciliar".into(),
                    idempotency_key: None,
                },
                false,
                &env,
                301,
            )
            .unwrap();
        assert_eq!(previa.task_id, "t-inc");
    }

    #[test]
    fn segundo_escritor_bloqueado_e_worktree_fica_fora_da_base() {
        let ctx = TempCtx::novo("escritor-unico");
        let store = StoreDelegar::abrir(ctx.dir.clone(), ctx.worktrees.clone());
        let env = FakeEnv::default();
        let proj = projeto_ok(&ctx.base);

        // Worktree dentro da pasta do dono é recusada.
        let dentro = ctx.base.join("wt-proibida");
        assert_eq!(
            caminho_worktree(&dentro, &ctx.base, "dono/piloto", "t-1", "abc")
                .unwrap_err()
                .codigo,
            "worktree_dentro_da_base"
        );

        let p1 = store
            .preparar(
                &tarefa_ok("t-w"),
                Some(&proj),
                &PedidoPrevia {
                    task_id: "t-w".into(),
                    agente: AgentePermitido::Claude,
                    modo: ModoDelegacao::Escrever,
                    prompt: "Primeiro escritor".into(),
                    idempotency_key: None,
                },
                false,
                &env,
                1_000,
            )
            .unwrap();
        let reg1 = store
            .confirmar(
                &p1.token,
                &p1.idempotency_key,
                &tarefa_ok("t-w"),
                Some(&proj),
                false,
                &env,
                1_001,
            )
            .unwrap();
        assert!(reg1.worktree_path.is_some());
        let wt = PathBuf::from(reg1.worktree_path.as_deref().unwrap());
        assert!(!esta_dentro(&wt, &ctx.base));

        // Segundo escritor para a mesma tarefa é bloqueado.
        let err = store
            .preparar(
                &tarefa_ok("t-w"),
                Some(&proj),
                &PedidoPrevia {
                    task_id: "t-w".into(),
                    agente: AgentePermitido::Codex,
                    modo: ModoDelegacao::Escrever,
                    prompt: "Segundo escritor".into(),
                    idempotency_key: None,
                },
                false,
                &env,
                1_002,
            )
            .unwrap_err();
        assert_eq!(err.codigo, "escritor_ativo");
    }

    #[test]
    fn antigravity_mostra_aviso_de_conta_logada_na_previa() {
        let ctx = TempCtx::novo("agy");
        let store = StoreDelegar::abrir(ctx.dir.clone(), ctx.worktrees.clone());
        let env = FakeEnv::default();
        let previa = store
            .preparar(
                &tarefa_ok("t-agy"),
                Some(&projeto_ok(&ctx.base)),
                &PedidoPrevia {
                    task_id: "t-agy".into(),
                    agente: AgentePermitido::Antigravity,
                    modo: ModoDelegacao::Planejar,
                    prompt: "Revisar plano".into(),
                    idempotency_key: None,
                },
                false,
                &env,
                1_000,
            )
            .unwrap();
        assert!(previa
            .aviso_conta
            .as_deref()
            .unwrap_or("")
            .contains("conta logada"));
    }

    #[test]
    fn confirmar_recusa_task_mismatch() {
        let ctx = TempCtx::novo("task-mismatch");
        let store = StoreDelegar::abrir(ctx.dir.clone(), ctx.worktrees.clone());
        let env = FakeEnv::default();
        let proj = projeto_ok(&ctx.base);

        let previa = store
            .preparar(
                &tarefa_ok("t-a"),
                Some(&proj),
                &PedidoPrevia {
                    task_id: "t-a".into(),
                    agente: AgentePermitido::Claude,
                    modo: ModoDelegacao::Planejar,
                    prompt: "Analisar tarefa A".into(),
                    idempotency_key: None,
                },
                false,
                &env,
                1_000,
            )
            .unwrap();

        let err = store
            .confirmar(
                &previa.token,
                &previa.idempotency_key,
                &tarefa_ok("t-b"),
                Some(&proj),
                false,
                &env,
                1_001,
            )
            .unwrap_err();
        assert_eq!(err.codigo, "task_mismatch");
        assert!(env.worktrees_criadas.borrow().is_empty());
        assert!(env.lancamentos.borrow().is_empty());
        assert!(store.listar().is_empty());
    }

    #[test]
    fn falha_ao_persistir_preparando_remove_registro_da_memoria() {
        let ctx = TempCtx::novo("persist-fail");
        let store = StoreDelegar::abrir(ctx.dir.clone(), ctx.worktrees.clone());
        let env = FakeEnv::default();
        let proj = projeto_ok(&ctx.base);

        let previa = store
            .preparar(
                &tarefa_ok("t-fail"),
                Some(&proj),
                &PedidoPrevia {
                    task_id: "t-fail".into(),
                    agente: AgentePermitido::Claude,
                    modo: ModoDelegacao::Planejar,
                    prompt: "Falhar ao gravar".into(),
                    idempotency_key: None,
                },
                false,
                &env,
                1_000,
            )
            .unwrap();

        // Cria um diretório onde o arquivo JSON deveria ficar para forçar falha de gravação.
        std::fs::create_dir_all(ctx.dir.join(ARQUIVO)).unwrap();

        let err = store
            .confirmar(
                &previa.token,
                &previa.idempotency_key,
                &tarefa_ok("t-fail"),
                Some(&proj),
                false,
                &env,
                1_001,
            )
            .unwrap_err();
        assert_eq!(err.codigo, "persistencia_falhou");
        assert!(store.listar().is_empty());
        assert!(env.lancamentos.borrow().is_empty());
    }

    #[test]
    fn mc06_encerrar_por_sessao_libera_escritor_so_quando_fim_certo() {
        let ctx = TempCtx::novo("mc06-fim-sessao");
        let store = StoreDelegar::abrir(ctx.dir.clone(), ctx.worktrees.clone());
        let env = FakeEnv::default();
        let proj = projeto_ok(&ctx.base);

        let p1 = store
            .preparar(
                &tarefa_ok("t-s"),
                Some(&proj),
                &PedidoPrevia {
                    task_id: "t-s".into(),
                    agente: AgentePermitido::Claude,
                    modo: ModoDelegacao::Escrever,
                    prompt: "Escritor 1".into(),
                    idempotency_key: None,
                },
                false,
                &env,
                1_000,
            )
            .unwrap();
        let r1 = store
            .confirmar(
                &p1.token,
                &p1.idempotency_key,
                &tarefa_ok("t-s"),
                Some(&proj),
                false,
                &env,
                1_001,
            )
            .unwrap();
        let card1 = r1.session_card_id.clone().unwrap();

        // Fim incerto vira Incerta e continua bloqueando.
        assert!(store.encerrar_por_sessao(&card1, "t-s", false, 1_010));
        assert_eq!(store.listar()[0].estado, EstadoDelegacao::Incerta);
        let err = store
            .preparar(
                &tarefa_ok("t-s"),
                Some(&proj),
                &PedidoPrevia {
                    task_id: "t-s".into(),
                    agente: AgentePermitido::Claude,
                    modo: ModoDelegacao::Escrever,
                    prompt: "Escritor 2".into(),
                    idempotency_key: None,
                },
                false,
                &env,
                1_011,
            )
            .unwrap_err();
        assert_eq!(err.codigo, "disparo_incerto");

        // Reconciliação manual libera.
        store.reconciliar(&r1.id, 1_020).unwrap();
        let p2 = store
            .preparar(
                &tarefa_ok("t-s"),
                Some(&proj),
                &PedidoPrevia {
                    task_id: "t-s".into(),
                    agente: AgentePermitido::Claude,
                    modo: ModoDelegacao::Escrever,
                    prompt: "Escritor 2".into(),
                    idempotency_key: None,
                },
                false,
                &env,
                1_021,
            )
            .unwrap();
        let r2 = store
            .confirmar(
                &p2.token,
                &p2.idempotency_key,
                &tarefa_ok("t-s"),
                Some(&proj),
                false,
                &env,
                1_022,
            )
            .unwrap();
        let card2 = r2.session_card_id.clone().unwrap();

        // Outra sessão da mesma tarefa não encerra um registro ainda sem cartão.
        store.registros.lock().unwrap()[1].session_card_id = None;
        assert!(!store.encerrar_por_sessao("outro-cartao", "t-s", true, 1_025));
        store.registros.lock().unwrap()[1].session_card_id = Some(card2.clone());

        // Fim certo marca Encerrada e deixa de bloquear escritor ativo.
        assert!(store.encerrar_por_sessao(&card2, "t-s", true, 1_030));
        assert!(store
            .listar()
            .iter()
            .any(|r| r.id == r2.id && r.estado == EstadoDelegacao::Encerrada));
    }

    #[test]
    fn mc07_reserva_externa_recusa_escrita_e_permite_planejar() {
        let ctx = TempCtx::novo("mc07-externa");
        let store = StoreDelegar::abrir(ctx.dir.clone(), ctx.worktrees.clone());
        let env = FakeEnv::default();
        let proj = projeto_ok(&ctx.base);
        let mut t = tarefa_ok("t-mcp");
        t.reserva = Some(mc_quadro::Reserva {
            titular_id: "mcp-1111222233334444".into(),
            origem: "mcp".into(),
            reservado_em: 100,
            version_reserva: 2,
            expira_em: Some(999_999),
            geracao: 1,
        });
        let err = store
            .preparar(
                &t,
                Some(&proj),
                &PedidoPrevia {
                    task_id: "t-mcp".into(),
                    agente: AgentePermitido::Claude,
                    modo: ModoDelegacao::Escrever,
                    prompt: "Alterar arquivo".into(),
                    idempotency_key: None,
                },
                false,
                &env,
                200,
            )
            .unwrap_err();
        assert_eq!(err.codigo, "reserva_externa");
        let previa = store
            .preparar(
                &t,
                Some(&proj),
                &PedidoPrevia {
                    task_id: "t-mcp".into(),
                    agente: AgentePermitido::Claude,
                    modo: ModoDelegacao::Planejar,
                    prompt: "Somente planejar".into(),
                    idempotency_key: None,
                },
                false,
                &env,
                201,
            )
            .unwrap();
        assert_eq!(previa.modo, ModoDelegacao::Planejar);
    }

    #[test]
    fn mc07_reserva_mudou_ao_confirmar_e_antes_de_lancar() {
        let ctx = TempCtx::novo("mc07-mudou");
        let store = StoreDelegar::abrir(ctx.dir.clone(), ctx.worktrees.clone());
        let env = FakeEnv::default();
        let proj = projeto_ok(&ctx.base);
        let t = tarefa_ok("t-m1");

        // Caso 1: reserva mudou entre preparar e confirmar.
        let p1 = store
            .preparar(
                &t,
                Some(&proj),
                &PedidoPrevia {
                    task_id: "t-m1".into(),
                    agente: AgentePermitido::Claude,
                    modo: ModoDelegacao::Escrever,
                    prompt: "Teste 1".into(),
                    idempotency_key: None,
                },
                false,
                &env,
                1_000,
            )
            .unwrap();
        let mut t_alterada = t.clone();
        t_alterada.reserva.as_mut().unwrap().geracao = 9;
        let err1 = store
            .confirmar(
                &p1.token,
                &p1.idempotency_key,
                &t_alterada,
                Some(&proj),
                false,
                &env,
                1_001,
            )
            .unwrap_err();
        assert_eq!(err1.codigo, "reserva_mudou");
        assert!(env.lancamentos.borrow().is_empty());

        // Caso 2: snapshot de confirmar era válido, mas StoreMc mudou antes de lançar.
        let p2 = store
            .preparar(
                &t,
                Some(&proj),
                &PedidoPrevia {
                    task_id: "t-m1".into(),
                    agente: AgentePermitido::Claude,
                    modo: ModoDelegacao::Escrever,
                    prompt: "Teste 2".into(),
                    idempotency_key: None,
                },
                false,
                &env,
                1_002,
            )
            .unwrap();
        let mut t_apos_wt = t.clone();
        t_apos_wt.reserva.as_mut().unwrap().titular_id = "outro-titular".into();
        *env.recarregar_override.borrow_mut() = Some(Ok((t_apos_wt, Some(proj.clone()), false)));
        let err2 = store
            .confirmar(
                &p2.token,
                &p2.idempotency_key,
                &t,
                Some(&proj),
                false,
                &env,
                1_003,
            )
            .unwrap_err();
        assert_eq!(err2.codigo, "reserva_mudou");
        assert!(env.lancamentos.borrow().is_empty());
    }

    #[test]
    fn mc07_delegacoes_corrompidas_falham_fechado_sem_sobrescrever() {
        let ctx = TempCtx::novo("mc07-corrompido");
        let path = ctx.dir.join(ARQUIVO);
        let lixo = b"{json-corrompido-sintetico";
        std::fs::write(&path, lixo).unwrap();

        let store = StoreDelegar::abrir(ctx.dir.clone(), ctx.worktrees.clone());
        assert!(store.corrompido());
        assert!(store.tem_escritor_ou_incerto("qualquer-tarefa"));

        let env = FakeEnv::default();
        let err = store
            .preparar(
                &tarefa_ok("t-c"),
                Some(&projeto_ok(&ctx.base)),
                &PedidoPrevia {
                    task_id: "t-c".into(),
                    agente: AgentePermitido::Claude,
                    modo: ModoDelegacao::Planejar,
                    prompt: "Tentar".into(),
                    idempotency_key: None,
                },
                false,
                &env,
                1_000,
            )
            .unwrap_err();
        assert_eq!(err.codigo, "arquivo_corrompido");
        assert_eq!(
            store.reconciliar("del-1", 1_001).unwrap_err().codigo,
            "arquivo_corrompido"
        );
        // Arquivo original permanece intacto.
        assert_eq!(std::fs::read(&path).unwrap(), lixo);
    }

    fn criar_origem_parada(
        ctx: &TempCtx,
        id: &str,
        task_id: &str,
        wt_path: PathBuf,
        estado: EstadoDelegacao,
        atualizado_em: i64,
    ) -> RegistroDelegacao {
        if esta_dentro(&wt_path, &ctx.worktrees) {
            std::fs::create_dir_all(&wt_path).unwrap();
        }
        RegistroDelegacao {
            id: id.into(),
            task_id: task_id.into(),
            project_repo: "dono/piloto".into(),
            base_path: ctx.base.to_string_lossy().into_owned(),
            base_branch: Some("main".into()),
            worktree_path: Some(wt_path.to_string_lossy().into_owned()),
            branch_criada: Some(format!("lumen/mc-{task_id}-orig")),
            agente: AgentePermitido::Claude,
            modo: ModoDelegacao::Escrever,
            estado,
            idempotency_key: format!("idem-{id}"),
            motivo_codigo: None,
            session_card_id: Some("sess-orig".into()),
            checkpoint: None,
            transferido_de: None,
            congelada: false,
            criado_em: atualizado_em - 10,
            atualizado_em,
        }
    }

    #[test]
    fn transf_limite_uso_com_alteracoes_locais_preserva_worktree() {
        let ctx = TempCtx::novo("mc08-limite");
        let wt = ctx.worktrees.join("wt-1");
        let orig = criar_origem_parada(
            &ctx,
            "del-orig",
            "t-tr1",
            wt.clone(),
            EstadoDelegacao::Encerrada,
            100,
        );
        salvar_registros(&ctx.dir, &[orig]).unwrap();

        let store = StoreDelegar::abrir(ctx.dir.clone(), ctx.worktrees.clone());
        let env = FakeEnv::default();
        let proj = projeto_ok(&ctx.base);
        let t = tarefa_ok("t-tr1");

        let previa = store
            .preparar_transferencia(
                &t,
                Some(&proj),
                &PedidoTransferencia {
                    task_id: "t-tr1".into(),
                    delegacao_origem_id: "del-orig".into(),
                    novo_agente: AgentePermitido::Codex,
                    prompt: "Continuar implementação sintética".into(),
                    pendencias: vec!["Validar caso de borda".into()],
                    idempotency_key: Some("idem-transf-1".into()),
                },
                false,
                &env,
                200,
            )
            .unwrap();
        assert_eq!(previa.agente_origem, AgentePermitido::Claude);
        assert_eq!(previa.novo_agente, AgentePermitido::Codex);
        assert_eq!(previa.worktree_path, wt.to_string_lossy());
        assert_eq!(previa.checkpoint.pendencias, vec!["Validar caso de borda"]);

        let reg = store
            .confirmar_transferencia(
                &previa.token,
                &previa.idempotency_key,
                &t,
                Some(&proj),
                false,
                &env,
                201,
            )
            .unwrap();
        assert_eq!(reg.estado, EstadoDelegacao::Aberta);
        assert_eq!(reg.transferido_de.as_deref(), Some("del-orig"));
        assert_eq!(
            reg.worktree_path.as_deref(),
            Some(wt.to_string_lossy().as_ref())
        );
        assert!(reg.checkpoint.is_some());
        assert!(env.worktrees_criadas.borrow().is_empty());
        assert_eq!(env.lancamentos.borrow().len(), 1);
        assert_eq!(env.lancamentos.borrow()[0].0, wt);
    }

    #[test]
    fn transf_diff_igual_antes_e_depois_confirma_e_diff_alterado_recusa() {
        let ctx = TempCtx::novo("mc08-diff");
        let wt = ctx.worktrees.join("wt-diff");
        let orig = criar_origem_parada(
            &ctx,
            "del-d1",
            "t-diff",
            wt.clone(),
            EstadoDelegacao::Encerrada,
            100,
        );
        salvar_registros(&ctx.dir, &[orig]).unwrap();

        let store = StoreDelegar::abrir(ctx.dir.clone(), ctx.worktrees.clone());
        let env = FakeEnv::default();
        let proj = projeto_ok(&ctx.base);
        let t = tarefa_ok("t-diff");

        // Caso 1: impressão muda entre prévia e confirmação -> diff_divergente.
        let p1 = store
            .preparar_transferencia(
                &t,
                Some(&proj),
                &PedidoTransferencia {
                    task_id: "t-diff".into(),
                    delegacao_origem_id: "del-d1".into(),
                    novo_agente: AgentePermitido::Codex,
                    prompt: "Continuar".into(),
                    pendencias: vec![],
                    idempotency_key: None,
                },
                false,
                &env,
                200,
            )
            .unwrap();
        *env.tree_fp.borrow_mut() = "4444444444444444444444444444444444444444".into();
        let err = store
            .confirmar_transferencia(
                &p1.token,
                &p1.idempotency_key,
                &t,
                Some(&proj),
                false,
                &env,
                201,
            )
            .unwrap_err();
        assert_eq!(err.codigo, "diff_divergente");
        assert!(env.lancamentos.borrow().is_empty());

        // Caso 2: HEAD muda entre prévia e confirmação -> diff_divergente.
        let p2 = store
            .preparar_transferencia(
                &t,
                Some(&proj),
                &PedidoTransferencia {
                    task_id: "t-diff".into(),
                    delegacao_origem_id: "del-d1".into(),
                    novo_agente: AgentePermitido::Codex,
                    prompt: "Continuar".into(),
                    pendencias: vec![],
                    idempotency_key: None,
                },
                false,
                &env,
                202,
            )
            .unwrap();
        *env.head_sha.borrow_mut() = "5555555555555555555555555555555555555555".into();
        let err2 = store
            .confirmar_transferencia(
                &p2.token,
                &p2.idempotency_key,
                &t,
                Some(&proj),
                false,
                &env,
                203,
            )
            .unwrap_err();
        assert_eq!(err2.codigo, "diff_divergente");
        assert!(env.lancamentos.borrow().is_empty());

        // Caso 3: tudo igual -> confirma.
        let p3 = store
            .preparar_transferencia(
                &t,
                Some(&proj),
                &PedidoTransferencia {
                    task_id: "t-diff".into(),
                    delegacao_origem_id: "del-d1".into(),
                    novo_agente: AgentePermitido::Codex,
                    prompt: "Continuar".into(),
                    pendencias: vec![],
                    idempotency_key: None,
                },
                false,
                &env,
                204,
            )
            .unwrap();
        let ok = store
            .confirmar_transferencia(
                &p3.token,
                &p3.idempotency_key,
                &t,
                Some(&proj),
                false,
                &env,
                205,
            )
            .unwrap();
        assert_eq!(ok.estado, EstadoDelegacao::Aberta);
        assert_eq!(env.lancamentos.borrow().len(), 1);
    }

    #[test]
    fn transf_base_divergente_recusa() {
        let ctx = TempCtx::novo("mc08-base");
        let wt = ctx.worktrees.join("wt-base");
        let orig = criar_origem_parada(
            &ctx,
            "del-b1",
            "t-base",
            wt,
            EstadoDelegacao::Encerrada,
            100,
        );
        salvar_registros(&ctx.dir, &[orig]).unwrap();

        let store = StoreDelegar::abrir(ctx.dir.clone(), ctx.worktrees.clone());
        let env = FakeEnv::default();
        let proj = projeto_ok(&ctx.base);
        let t = tarefa_ok("t-base");

        let p = store
            .preparar_transferencia(
                &t,
                Some(&proj),
                &PedidoTransferencia {
                    task_id: "t-base".into(),
                    delegacao_origem_id: "del-b1".into(),
                    novo_agente: AgentePermitido::Codex,
                    prompt: "Continuar".into(),
                    pendencias: vec![],
                    idempotency_key: None,
                },
                false,
                &env,
                200,
            )
            .unwrap();
        *env.merge_base_sha.borrow_mut() = "9999999999999999999999999999999999999999".into();
        let err = store
            .confirmar_transferencia(
                &p.token,
                &p.idempotency_key,
                &t,
                Some(&proj),
                false,
                &env,
                201,
            )
            .unwrap_err();
        assert_eq!(err.codigo, "base_divergente");
        assert!(env.lancamentos.borrow().is_empty());
    }

    #[test]
    fn transf_impede_dois_escritores_sem_parada_comprovada() {
        for estado in [
            EstadoDelegacao::Preparando,
            EstadoDelegacao::Lancando,
            EstadoDelegacao::Aberta,
            EstadoDelegacao::Incerta,
        ] {
            let ctx = TempCtx::novo("mc08-parada");
            let wt = ctx.worktrees.join("wt-p");
            let orig = criar_origem_parada(&ctx, "del-p", "t-p", wt, estado, 100);
            salvar_registros(&ctx.dir, &[orig]).unwrap();

            // Ao reabrir, Preparando/Lancando viram Incerta; ainda assim bloqueia.
            let store = StoreDelegar::abrir(ctx.dir.clone(), ctx.worktrees.clone());
            let env = FakeEnv::default();
            let err = store
                .preparar_transferencia(
                    &tarefa_ok("t-p"),
                    Some(&projeto_ok(&ctx.base)),
                    &PedidoTransferencia {
                        task_id: "t-p".into(),
                        delegacao_origem_id: "del-p".into(),
                        novo_agente: AgentePermitido::Codex,
                        prompt: "Continuar".into(),
                        pendencias: vec![],
                        idempotency_key: None,
                    },
                    false,
                    &env,
                    200,
                )
                .unwrap_err();
            assert!(
                err.codigo == "escritor_ativo"
                    || err.codigo == "disparo_incerto"
                    || err.codigo == "escritor_nao_parado",
                "estado {estado:?} retornou {}",
                err.codigo
            );

            // Reconciliação manual libera.
            store.reconciliar("del-p", 210).unwrap();
            let ok = store.preparar_transferencia(
                &tarefa_ok("t-p"),
                Some(&projeto_ok(&ctx.base)),
                &PedidoTransferencia {
                    task_id: "t-p".into(),
                    delegacao_origem_id: "del-p".into(),
                    novo_agente: AgentePermitido::Codex,
                    prompt: "Continuar".into(),
                    pendencias: vec![],
                    idempotency_key: None,
                },
                false,
                &env,
                211,
            );
            assert!(ok.is_ok());
        }
    }

    #[test]
    fn transf_reinicio_no_meio_vira_incerta_e_preserva_checkpoint() {
        let ctx = TempCtx::novo("mc08-reinicio");
        let wt = ctx.worktrees.join("wt-r");
        std::fs::create_dir_all(&wt).unwrap();
        let cp = CheckpointDelegacao {
            base_branch: "main".into(),
            base_sha: "2222222222222222222222222222222222222222".into(),
            head_sha: "1111111111111111111111111111111111111111".into(),
            diff_resumo: ResumoDiff::default(),
            diff_hash: "3333333333333333333333333333333333333333".into(),
            estado_testes: TestesLocaisEstado::Passou,
            pendencias: vec!["Checar tela".into()],
            criado_em: 50,
        };
        let mut reg = criar_origem_parada(
            &ctx,
            "del-tr-rein",
            "t-r",
            wt.clone(),
            EstadoDelegacao::Lancando,
            100,
        );
        reg.transferido_de = Some("del-ant".into());
        reg.checkpoint = Some(cp.clone());
        salvar_registros(&ctx.dir, &[reg]).unwrap();

        let store = StoreDelegar::abrir(ctx.dir.clone(), ctx.worktrees.clone());
        let lido = &store.listar()[0];
        assert_eq!(lido.estado, EstadoDelegacao::Incerta);
        assert_eq!(lido.checkpoint.as_ref(), Some(&cp));
        assert!(wt.is_dir());
    }

    #[test]
    fn transf_checkpoint_nao_persiste_prompt_conversa_nem_segredo() {
        let ctx = TempCtx::novo("mc08-segredo");
        let wt = ctx.worktrees.join("wt-s");
        let orig = criar_origem_parada(&ctx, "del-s", "t-s", wt, EstadoDelegacao::Encerrada, 100);
        salvar_registros(&ctx.dir, &[orig]).unwrap();

        let store = StoreDelegar::abrir(ctx.dir.clone(), ctx.worktrees.clone());
        let env = FakeEnv::default();
        let prompt = "PROMPT_SECRETO_MC08_XYZ";
        let proj = projeto_ok(&ctx.base);
        let t = tarefa_ok("t-s");

        // Pendência com caractere de controle ou acima do limite recusa.
        assert_eq!(
            store
                .preparar_transferencia(
                    &t,
                    Some(&proj),
                    &PedidoTransferencia {
                        task_id: "t-s".into(),
                        delegacao_origem_id: "del-s".into(),
                        novo_agente: AgentePermitido::Codex,
                        prompt: prompt.into(),
                        pendencias: vec!["linha\ninvalida".into()],
                        idempotency_key: None,
                    },
                    false,
                    &env,
                    200,
                )
                .unwrap_err()
                .codigo,
            "pendencia_invalida"
        );
        assert_eq!(
            store
                .preparar_transferencia(
                    &t,
                    Some(&proj),
                    &PedidoTransferencia {
                        task_id: "t-s".into(),
                        delegacao_origem_id: "del-s".into(),
                        novo_agente: AgentePermitido::Codex,
                        prompt: prompt.into(),
                        pendencias: (0..=MAX_PENDENCIAS).map(|i| format!("p-{i}")).collect(),
                        idempotency_key: None,
                    },
                    false,
                    &env,
                    200,
                )
                .unwrap_err()
                .codigo,
            "pendencia_invalida"
        );

        let p = store
            .preparar_transferencia(
                &t,
                Some(&proj),
                &PedidoTransferencia {
                    task_id: "t-s".into(),
                    delegacao_origem_id: "del-s".into(),
                    novo_agente: AgentePermitido::Codex,
                    prompt: prompt.into(),
                    pendencias: vec!["Conferir margem".into()],
                    idempotency_key: None,
                },
                false,
                &env,
                201,
            )
            .unwrap();
        store
            .confirmar_transferencia(
                &p.token,
                &p.idempotency_key,
                &t,
                Some(&proj),
                false,
                &env,
                202,
            )
            .unwrap();

        let disco = std::fs::read_to_string(ctx.dir.join(ARQUIVO)).unwrap();
        assert!(!disco.contains(prompt));
        assert!(!disco.contains(&p.token));
    }

    #[test]
    fn transf_que_falha_ao_abrir_pode_ser_repetida() {
        let ctx = TempCtx::novo("mc08-repetir");
        let orig = criar_origem_parada(
            &ctx,
            "del-r",
            "t-r",
            ctx.worktrees.join("wt-r"),
            EstadoDelegacao::Encerrada,
            100,
        );
        salvar_registros(&ctx.dir, &[orig]).unwrap();
        let store = StoreDelegar::abrir(ctx.dir.clone(), ctx.worktrees.clone());
        let env = FakeEnv::default();
        let proj = projeto_ok(&ctx.base);
        let t = tarefa_ok("t-r");
        let pedido = PedidoTransferencia {
            task_id: "t-r".into(),
            delegacao_origem_id: "del-r".into(),
            novo_agente: AgentePermitido::Codex,
            prompt: "Continuar".into(),
            pendencias: vec![],
            idempotency_key: None,
        };

        env.launch_ok.set(false);
        *env.recarregar_override.borrow_mut() = Some(Ok((t.clone(), Some(proj.clone()), false)));
        let previa = store
            .preparar_transferencia(&t, Some(&proj), &pedido, false, &env, 200)
            .unwrap();
        assert!(store
            .confirmar_transferencia(
                &previa.token,
                &previa.idempotency_key,
                &t,
                Some(&proj),
                false,
                &env,
                201,
            )
            .is_err());
        assert_eq!(store.listar()[1].estado, EstadoDelegacao::Recusada);

        // A origem continua transferível.
        assert!(store
            .preparar_transferencia(&t, Some(&proj), &pedido, false, &env, 202)
            .is_ok());
    }

    #[test]
    fn transf_congelar_preserva_worktree_e_descongelar_libera() {
        let ctx = TempCtx::novo("mc08-congelar");
        let wt = ctx.worktrees.join("wt-c");
        let orig = criar_origem_parada(
            &ctx,
            "del-c",
            "t-c",
            wt.clone(),
            EstadoDelegacao::Encerrada,
            100,
        );
        salvar_registros(&ctx.dir, &[orig]).unwrap();

        let store = StoreDelegar::abrir(ctx.dir.clone(), ctx.worktrees.clone());
        let env = FakeEnv::default();
        let proj = projeto_ok(&ctx.base);
        let t = tarefa_ok("t-c");

        let cong = store
            .congelar("del-c", &t, vec!["Esperando revisão".into()], &env, 200)
            .unwrap();
        assert!(cong.congelada);
        assert!(cong.checkpoint.is_some());
        assert!(wt.is_dir());
        // Reserva por agente externo também fica bloqueada.
        assert!(store.tem_escritor_ou_incerto("t-c"));

        // Congelada bloqueia nova escrita e nova transferência.
        assert_eq!(
            store
                .preparar(
                    &t,
                    Some(&proj),
                    &PedidoPrevia {
                        task_id: "t-c".into(),
                        agente: AgentePermitido::Claude,
                        modo: ModoDelegacao::Escrever,
                        prompt: "Nova escrita".into(),
                        idempotency_key: None,
                    },
                    false,
                    &env,
                    201,
                )
                .unwrap_err()
                .codigo,
            "tarefa_congelada"
        );
        assert_eq!(
            store
                .preparar_transferencia(
                    &t,
                    Some(&proj),
                    &PedidoTransferencia {
                        task_id: "t-c".into(),
                        delegacao_origem_id: "del-c".into(),
                        novo_agente: AgentePermitido::Codex,
                        prompt: "Transferir".into(),
                        pendencias: vec![],
                        idempotency_key: None,
                    },
                    false,
                    &env,
                    202,
                )
                .unwrap_err()
                .codigo,
            "tarefa_congelada"
        );

        // Descongelar libera ambos.
        let desc = store.descongelar("del-c", 210).unwrap();
        assert!(!desc.congelada);
        assert!(!store.tem_escritor_ou_incerto("t-c"));

        // Congelar de novo sem informar pendências mantém as anotadas.
        let de_novo = store.congelar("del-c", &t, vec![], &env, 210).unwrap();
        assert_eq!(
            de_novo.checkpoint.unwrap().pendencias,
            vec!["Esperando revisão".to_string()]
        );
        store.descongelar("del-c", 210).unwrap();
        assert!(store
            .preparar_transferencia(
                &t,
                Some(&proj),
                &PedidoTransferencia {
                    task_id: "t-c".into(),
                    delegacao_origem_id: "del-c".into(),
                    novo_agente: AgentePermitido::Codex,
                    prompt: "Transferir agora".into(),
                    pendencias: vec![],
                    idempotency_key: None,
                },
                false,
                &env,
                211,
            )
            .is_ok());
    }

    fn visao_mc_para_teste(
        tarefas: Vec<TarefaTecnica>,
        projetos: Vec<ProjetoRegra>,
        pausa_global: bool,
        corrompido: bool,
    ) -> VisaoMc {
        let bloqueios = tarefas
            .iter()
            .filter_map(|t| {
                mc_quadro::motivo_bloqueio_efetivo(t, &tarefas, pausa_global)
                    .map(|m| (t.task_id.clone(), m))
            })
            .collect();
        VisaoMc {
            schema_version: 1,
            updated_at: 100,
            corrompido,
            pausa_global,
            projetos,
            tarefas,
            bloqueios,
            gates: HashMap::new(),
            delegacoes_corrompidas: false,
        }
    }

    #[test]
    fn congelar_lookup_permite_pausa_e_bloqueios_mas_mantem_gate_de_execucao() {
        let ctx = TempCtx::novo("mc08-congelar-bloqueios");
        let wt = ctx.worktrees.join("wt-bloq");
        let orig = criar_origem_parada(
            &ctx,
            "del-bloq",
            "t-bloq",
            wt.clone(),
            EstadoDelegacao::Encerrada,
            100,
        );
        salvar_registros(&ctx.dir, &[orig]).unwrap();

        let store = StoreDelegar::abrir(ctx.dir.clone(), ctx.worktrees.clone());
        let env = FakeEnv::default();
        let proj = projeto_ok(&ctx.base);

        let mut t_human = tarefa_ok("t-bloq");
        t_human.human_only = true;

        let mut t_adiado = tarefa_ok("t-bloq");
        t_adiado.estado = EstadoTarefa::Adiado;

        let mut t_cancelado = tarefa_ok("t-bloq");
        t_cancelado.estado = EstadoTarefa::Cancelado;

        let mut t_dep = tarefa_ok("t-bloq");
        t_dep.dependencias.push(mc_quadro::DependenciaTarefa {
            task_id: "dep-pendente".into(),
            modo: mc_quadro::ModoDependencia::Concluido,
            motivo_dispensa: None,
        });
        let dep_pendente = tarefa_ok("dep-pendente");

        let mut t_motivo = tarefa_ok("t-bloq");
        t_motivo.motivo_bloqueio = Some("Aguardando revisão externa".into());

        let cenarios: Vec<(&str, VisaoMc)> = vec![
            (
                "pausa_global",
                visao_mc_para_teste(vec![tarefa_ok("t-bloq")], vec![proj.clone()], true, false),
            ),
            (
                "human_only",
                visao_mc_para_teste(vec![t_human], vec![proj.clone()], false, false),
            ),
            (
                "adiado",
                visao_mc_para_teste(vec![t_adiado], vec![proj.clone()], false, false),
            ),
            (
                "cancelado",
                visao_mc_para_teste(vec![t_cancelado], vec![proj.clone()], false, false),
            ),
            (
                "dependencia_pendente",
                visao_mc_para_teste(vec![t_dep, dep_pendente], vec![proj.clone()], false, false),
            ),
            (
                "motivo_bloqueio",
                visao_mc_para_teste(vec![t_motivo], vec![proj.clone()], false, false),
            ),
        ];

        for (idx, (nome, visao)) in cenarios.into_iter().enumerate() {
            assert!(
                visao.bloqueios.contains_key("t-bloq"),
                "cenário {nome} deveria popular visao.bloqueios"
            );

            // Comandos de execução/transferência continuam rejeitando com `bloqueada`.
            let err_exec =
                resolver_tarefa_e_projeto_da_visao(visao.clone(), "t-bloq", true).unwrap_err();
            assert_eq!(
                err_exec.codigo, "bloqueada",
                "cenário {nome} deveria falhar com bloqueada quando verificar_bloqueios=true"
            );

            // Congelar ignora `visao.bloqueios` e preserva os invariantes de `StoreDelegar::congelar`.
            let (tarefa, projeto) =
                resolver_tarefa_e_projeto_da_visao(visao, "t-bloq", false).unwrap();
            assert_eq!(tarefa.task_id, "t-bloq");
            assert!(projeto.is_some());

            let ts = 200 + idx as i64 * 10;
            let cong = store
                .congelar("del-bloq", &tarefa, vec![format!("Pausa {nome}")], &env, ts)
                .unwrap();
            assert!(cong.congelada, "cenário {nome} deveria congelar");
            assert!(cong.checkpoint.is_some());
            assert!(wt.is_dir());

            let desc = store.descongelar("del-bloq", ts + 1).unwrap();
            assert!(!desc.congelada);
        }
    }

    #[test]
    fn congelar_lookup_rejeita_corrompido_e_tarefa_inexistente() {
        let visao_corrompida = visao_mc_para_teste(vec![tarefa_ok("t-1")], vec![], false, true);
        for verificar_bloqueios in [false, true] {
            let err = resolver_tarefa_e_projeto_da_visao(
                visao_corrompida.clone(),
                "t-1",
                verificar_bloqueios,
            )
            .unwrap_err();
            assert_eq!(err.codigo, "arquivo_corrompido");
        }

        let visao_vazia = visao_mc_para_teste(vec![], vec![], true, false);
        for verificar_bloqueios in [false, true] {
            let err = resolver_tarefa_e_projeto_da_visao(
                visao_vazia.clone(),
                "t-inexistente",
                verificar_bloqueios,
            )
            .unwrap_err();
            assert_eq!(err.codigo, "tarefa_nao_encontrada");
        }
    }

    #[test]
    fn transf_compatibilidade_json_antigo_sem_campos_novos() {
        let ctx = TempCtx::novo("mc08-compat");
        let legado = r#"[{
            "id": "del-old",
            "task_id": "t-old",
            "project_repo": "dono/piloto",
            "base_path": "C:/repo",
            "agente": "claude",
            "modo": "escrever",
            "estado": "encerrada",
            "idempotency_key": "idem-old",
            "criado_em": 1,
            "atualizado_em": 2
        }]"#;
        std::fs::write(ctx.dir.join(ARQUIVO), legado).unwrap();
        let store = StoreDelegar::abrir(ctx.dir.clone(), ctx.worktrees.clone());
        assert!(!store.corrompido());
        let reg = &store.listar()[0];
        assert!(reg.checkpoint.is_none());
        assert!(reg.transferido_de.is_none());
        assert!(!reg.congelada);
    }

    #[test]
    fn transf_caminho_fora_da_raiz_e_delegacao_antiga_recusados() {
        let ctx = TempCtx::novo("mc08-guardas");
        let fora = ctx.base.join("wt-fora");
        std::fs::create_dir_all(&fora).unwrap();
        let orig_fora = criar_origem_parada(
            &ctx,
            "del-fora",
            "t-f",
            fora,
            EstadoDelegacao::Encerrada,
            100,
        );
        let wt_ok = ctx.worktrees.join("wt-ok");
        let antiga = criar_origem_parada(
            &ctx,
            "del-antiga",
            "t-g",
            wt_ok.clone(),
            EstadoDelegacao::Encerrada,
            100,
        );
        let recente = criar_origem_parada(
            &ctx,
            "del-recente",
            "t-g",
            wt_ok,
            EstadoDelegacao::Encerrada,
            200,
        );
        salvar_registros(&ctx.dir, &[orig_fora, antiga, recente]).unwrap();

        let store = StoreDelegar::abrir(ctx.dir.clone(), ctx.worktrees.clone());
        let env = FakeEnv::default();
        let proj = projeto_ok(&ctx.base);

        assert_eq!(
            store
                .preparar_transferencia(
                    &tarefa_ok("t-f"),
                    Some(&proj),
                    &PedidoTransferencia {
                        task_id: "t-f".into(),
                        delegacao_origem_id: "del-fora".into(),
                        novo_agente: AgentePermitido::Codex,
                        prompt: "Tentar".into(),
                        pendencias: vec![],
                        idempotency_key: None,
                    },
                    false,
                    &env,
                    300,
                )
                .unwrap_err()
                .codigo,
            "sem_worktree"
        );
        assert_eq!(
            store
                .preparar_transferencia(
                    &tarefa_ok("t-g"),
                    Some(&proj),
                    &PedidoTransferencia {
                        task_id: "t-g".into(),
                        delegacao_origem_id: "del-antiga".into(),
                        novo_agente: AgentePermitido::Codex,
                        prompt: "Tentar".into(),
                        pendencias: vec![],
                        idempotency_key: None,
                    },
                    false,
                    &env,
                    301,
                )
                .unwrap_err()
                .codigo,
            "origem_antiga"
        );
    }

    #[test]
    fn transf_reserva_mudou_recusa() {
        let ctx = TempCtx::novo("mc08-reserva");
        let wt = ctx.worktrees.join("wt-res");
        let orig = criar_origem_parada(
            &ctx,
            "del-res",
            "t-res",
            wt,
            EstadoDelegacao::Encerrada,
            100,
        );
        salvar_registros(&ctx.dir, &[orig]).unwrap();

        let store = StoreDelegar::abrir(ctx.dir.clone(), ctx.worktrees.clone());
        let env = FakeEnv::default();
        let proj = projeto_ok(&ctx.base);
        let t = tarefa_ok("t-res");

        let p = store
            .preparar_transferencia(
                &t,
                Some(&proj),
                &PedidoTransferencia {
                    task_id: "t-res".into(),
                    delegacao_origem_id: "del-res".into(),
                    novo_agente: AgentePermitido::Codex,
                    prompt: "Tentar".into(),
                    pendencias: vec![],
                    idempotency_key: None,
                },
                false,
                &env,
                200,
            )
            .unwrap();
        let mut t2 = t.clone();
        t2.reserva.as_mut().unwrap().version_reserva = 99;
        assert_eq!(
            store
                .confirmar_transferencia(
                    &p.token,
                    &p.idempotency_key,
                    &t2,
                    Some(&proj),
                    false,
                    &env,
                    201,
                )
                .unwrap_err()
                .codigo,
            "reserva_mudou"
        );
    }

    #[test]
    fn transf_lista_cortada_mantem_totais_corretos_e_binario() {
        let mut raw = Vec::new();
        for i in 0..60u64 {
            raw.extend_from_slice(format!("{i}\t1\tsrc/f{i}.rs\0").as_bytes());
        }
        raw.extend_from_slice(b"-\t-\tassets/img.bin\0");
        let nr: HashSet<String> = ["src/f59.rs".to_string()].into_iter().collect();
        let resumo = parsear_numstat_z(&raw, &nr);
        assert_eq!(resumo.arquivos.len(), MAX_ARQUIVOS_RESUMO);
        assert_eq!(resumo.total_arquivos, 61);
        assert_eq!(resumo.total_insercoes, (0..60).sum::<u64>());
        assert_eq!(resumo.total_remocoes, 60);
    }

    #[test]
    fn transf_git_real_indice_intacto_nao_rastreado_e_main_avancada() {
        let ctx = TempCtx::novo("mc08-git-real");
        let run = |dir: &Path, args: &[&str]| {
            let out = rodar_git(dir, args).expect("git deve estar disponível");
            assert!(out.status.success(), "git {:?} falhou", args);
            String::from_utf8_lossy(&out.stdout).trim().to_string()
        };

        run(&ctx.base, &["init", "-b", "main"]);
        run(&ctx.base, &["config", "user.name", "Teste"]);
        run(&ctx.base, &["config", "user.email", "teste@example.com"]);
        std::fs::write(ctx.base.join("a.txt"), "um\ndois\n").unwrap();
        run(&ctx.base, &["add", "a.txt"]);
        run(&ctx.base, &["commit", "-m", "inicial"]);

        let wt = ctx.worktrees.join("wt-real");
        run(
            &ctx.base,
            &[
                "worktree",
                "add",
                "-b",
                "feat/wt",
                wt.to_str().unwrap(),
                "main",
            ],
        );
        // Avança main depois da criação da worktree (merge-base continua igual).
        std::fs::write(ctx.base.join("main-only.txt"), "avanco\n").unwrap();
        run(&ctx.base, &["add", "main-only.txt"]);
        run(&ctx.base, &["commit", "-m", "avanco main"]);

        // Índice real da worktree antes da impressão digital.
        let idx_antes = run(&wt, &["ls-files", "--stage"]);
        let env = AmbienteReal;
        let mb1 = env.git_merge_base(&wt, "main").unwrap();
        let fp1 = env.git_tree_fingerprint(&wt).unwrap();
        let idx_depois = run(&wt, &["ls-files", "--stage"]);
        assert_eq!(idx_antes, idx_depois, "índice real não pode mudar");

        // Arquivo novo não rastreado altera a impressão digital sem tocar no índice real.
        std::fs::write(wt.join("novo.txt"), "conteudo\n").unwrap();
        let fp2 = env.git_tree_fingerprint(&wt).unwrap();
        assert_ne!(fp1, fp2);
        let idx_final = run(&wt, &["ls-files", "--stage"]);
        assert_eq!(idx_antes, idx_final, "índice real continua intacto");
        let resumo = env.git_diff_resumo(&wt, &mb1, &fp2).unwrap();
        assert_eq!(resumo.total_arquivos, 1);
        assert!(resumo.arquivos[0].nao_rastreado);
        assert_eq!(resumo.arquivos[0].arquivo, "novo.txt");

        // Main avançando de novo NÃO muda merge-base.
        std::fs::write(ctx.base.join("main-only-2.txt"), "avanco2\n").unwrap();
        run(&ctx.base, &["add", "main-only-2.txt"]);
        run(&ctx.base, &["commit", "-m", "avanco main 2"]);
        let mb2 = env.git_merge_base(&wt, "main").unwrap();
        assert_eq!(mb1, mb2);
    }

    #[test]
    fn mc07_lease_mcp_expirado_retorna_sem_reserva_e_permite_reassumir_no_hub() {
        let ctx = TempCtx::novo("mc07-expirado-hub");
        let store = StoreDelegar::abrir(ctx.dir.clone(), ctx.worktrees.clone());
        let env = FakeEnv::default();
        let proj = projeto_ok(&ctx.base);
        let mut t = tarefa_ok("t-mcp-exp");
        t.geracao_reserva_atual = 1;
        t.reserva = Some(mc_quadro::Reserva {
            titular_id: "mcp-1111222233334444".into(),
            origem: "mcp".into(),
            reservado_em: 100,
            version_reserva: 1,
            expira_em: Some(500),
            geracao: 1,
        });

        // Antes do vencimento, escrita continua recusada como reserva_externa.
        let err_ativo = store
            .preparar(
                &t,
                Some(&proj),
                &PedidoPrevia {
                    task_id: "t-mcp-exp".into(),
                    agente: AgentePermitido::Claude,
                    modo: ModoDelegacao::Escrever,
                    prompt: "Alterar arquivo".into(),
                    idempotency_key: None,
                },
                false,
                &env,
                499,
            )
            .unwrap_err();
        assert_eq!(err_ativo.codigo, "reserva_externa");

        // Após o vencimento, escrita retorna sem_reserva (não reserva_externa).
        let err_exp = store
            .preparar(
                &t,
                Some(&proj),
                &PedidoPrevia {
                    task_id: "t-mcp-exp".into(),
                    agente: AgentePermitido::Claude,
                    modo: ModoDelegacao::Escrever,
                    prompt: "Alterar arquivo".into(),
                    idempotency_key: None,
                },
                false,
                &env,
                500,
            )
            .unwrap_err();
        assert_eq!(err_exp.codigo, "sem_reserva");

        // O dono pode reservar via mc_quadro (incrementando geração) e delegar sem liberar antes.
        let mut quadro = mc_quadro::EnvelopeMc {
            projetos: vec![proj.clone()],
            tarefas: vec![t],
            ..mc_quadro::EnvelopeMc::default()
        };
        let reservada = mc_quadro::reservar_em_memoria(
            &mut quadro,
            "t-mcp-exp",
            "hub-dono",
            "manual",
            1,
            false,
            501,
        )
        .unwrap();
        assert_eq!(reservada.geracao_reserva_atual, 2);
        assert_eq!(reservada.reserva.as_ref().unwrap().geracao, 2);

        let previa = store
            .preparar(
                &reservada,
                Some(&proj),
                &PedidoPrevia {
                    task_id: "t-mcp-exp".into(),
                    agente: AgentePermitido::Claude,
                    modo: ModoDelegacao::Escrever,
                    prompt: "Alterar arquivo".into(),
                    idempotency_key: None,
                },
                false,
                &env,
                502,
            )
            .unwrap();
        assert_eq!(previa.modo, ModoDelegacao::Escrever);
    }

    struct EnvBarreira {
        entrou: std::sync::Arc<(Mutex<usize>, std::sync::Condvar)>,
        liberar: std::sync::Arc<(Mutex<bool>, std::sync::Condvar)>,
        atraso_git_status: Option<Duration>,
        sessoes: Mutex<usize>,
    }

    impl EnvBarreira {
        fn com_portao() -> Self {
            Self {
                entrou: std::sync::Arc::new((Mutex::new(0), std::sync::Condvar::new())),
                liberar: std::sync::Arc::new((Mutex::new(false), std::sync::Condvar::new())),
                atraso_git_status: None,
                sessoes: Mutex::new(0),
            }
        }

        fn com_atraso(atraso: Duration) -> Self {
            Self {
                entrou: std::sync::Arc::new((Mutex::new(0), std::sync::Condvar::new())),
                liberar: std::sync::Arc::new((Mutex::new(true), std::sync::Condvar::new())),
                atraso_git_status: Some(atraso),
                sessoes: Mutex::new(0),
            }
        }

        fn esperar_entradas(&self, minimo: usize) {
            let (lock, cvar) = &*self.entrou;
            let mut n = lock.lock().unwrap();
            while *n < minimo {
                n = cvar.wait(n).unwrap();
            }
        }

        fn abrir_portao(&self) {
            let (lock, cvar) = &*self.liberar;
            *lock.lock().unwrap() = true;
            cvar.notify_all();
        }
    }

    impl AmbienteDelegacao for EnvBarreira {
        fn agente_disponivel(&self, _agente: LaunchAgent) -> bool {
            true
        }
        fn git_status_sujo(&self, _base: &Path) -> Result<bool, String> {
            {
                let (lock, cvar) = &*self.entrou;
                let mut n = lock.lock().unwrap();
                *n += 1;
                cvar.notify_all();
            }
            if let Some(atraso) = self.atraso_git_status {
                std::thread::sleep(atraso);
            } else {
                let (lock, cvar) = &*self.liberar;
                let mut aberto = lock.lock().unwrap();
                while !*aberto {
                    aberto = cvar.wait(aberto).unwrap();
                }
            }
            Ok(false)
        }
        fn git_branch_atual(&self, _base: &Path) -> Option<String> {
            Some("main".into())
        }
        fn git_head_sha(&self, _dir: &Path) -> Result<String, String> {
            Ok("1111111111111111111111111111111111111111".into())
        }
        fn git_merge_base(&self, _dir: &Path, _base_ref: &str) -> Result<String, String> {
            Ok("2222222222222222222222222222222222222222".into())
        }
        fn git_tree_fingerprint(&self, _dir: &Path) -> Result<String, String> {
            Ok("3333333333333333333333333333333333333333".into())
        }
        fn git_diff_resumo(
            &self,
            _dir: &Path,
            _base_sha: &str,
            _tree_sha: &str,
        ) -> Result<ResumoDiff, String> {
            Ok(ResumoDiff::default())
        }
        fn criar_worktree(
            &self,
            _base: &Path,
            _worktree: &Path,
            _branch: &str,
            _base_ref: &str,
        ) -> Result<(), String> {
            Ok(())
        }
        fn recarregar_tarefa(
            &self,
            task_id: &str,
        ) -> Result<(TarefaTecnica, Option<ProjetoRegra>, bool), ErroDelegar> {
            Ok((tarefa_ok(task_id), None, false))
        }
        fn lancar(
            &self,
            _folder: &Path,
            _prompt: &str,
            _agente: LaunchAgent,
            _plan_only: bool,
        ) -> LaunchResult {
            LaunchResult {
                ok: true,
                error: None,
            }
        }
        fn registrar_sessao(
            &self,
            _agente: &str,
            _projeto: &str,
            _pasta: &str,
            _so_planejar: bool,
            _task_id: Option<&str>,
        ) -> String {
            let mut n = self.sessoes.lock().unwrap();
            *n += 1;
            format!("sessao-barreira-{}", *n)
        }
        fn aviso_antigravity(&self) -> String {
            String::new()
        }
    }

    #[test]
    fn confirmar_solta_lock_durante_git_status_e_revalida_escritor_concorrente() {
        let ctx = TempCtx::novo("mc05-lock-concorrente");
        let store =
            std::sync::Arc::new(StoreDelegar::abrir(ctx.dir.clone(), ctx.worktrees.clone()));
        let env_prep = FakeEnv::default();
        let proj = projeto_ok(&ctx.base);
        let tarefa = tarefa_ok("t-conc");

        let p1 = store
            .preparar(
                &tarefa,
                Some(&proj),
                &PedidoPrevia {
                    task_id: "t-conc".into(),
                    agente: AgentePermitido::Claude,
                    modo: ModoDelegacao::Escrever,
                    prompt: "Primeira tentativa".into(),
                    idempotency_key: Some("idem-conc-1".into()),
                },
                false,
                &env_prep,
                1000,
            )
            .unwrap();
        let p2 = store
            .preparar(
                &tarefa,
                Some(&proj),
                &PedidoPrevia {
                    task_id: "t-conc".into(),
                    agente: AgentePermitido::Codex,
                    modo: ModoDelegacao::Escrever,
                    prompt: "Segunda tentativa concorrente".into(),
                    idempotency_key: Some("idem-conc-2".into()),
                },
                false,
                &env_prep,
                1001,
            )
            .unwrap();

        let env = std::sync::Arc::new(EnvBarreira::com_portao());
        let s1 = std::sync::Arc::clone(&store);
        let e1 = std::sync::Arc::clone(&env);
        let t1 = tarefa.clone();
        let proj1 = proj.clone();
        let h1 = std::thread::spawn(move || {
            s1.confirmar(
                &p1.token,
                &p1.idempotency_key,
                &t1,
                Some(&proj1),
                false,
                e1.as_ref(),
                1002,
            )
        });

        let s2 = std::sync::Arc::clone(&store);
        let e2 = std::sync::Arc::clone(&env);
        let t2 = tarefa.clone();
        let proj2 = proj.clone();
        let h2 = std::thread::spawn(move || {
            s2.confirmar(
                &p2.token,
                &p2.idempotency_key,
                &t2,
                Some(&proj2),
                false,
                e2.as_ref(),
                1003,
            )
        });

        // Aguarda ambas as threads entrarem em `git_status_sujo` simultaneamente.
        env.esperar_entradas(2);

        // Enquanto o portão está fechado, `listar` precisa retornar imediatamente sem travar.
        let listados = store.listar();
        assert!(
            listados.is_empty(),
            "listar deve retornar imediatamente antes do portão liberar"
        );

        // Libera ambas as threads para disputarem a revalidação TOCTOU sob o lock.
        env.abrir_portao();

        let r1 = h1.join().unwrap();
        let r2 = h2.join().unwrap();
        let (ok_reg, err) = match (r1, r2) {
            (Ok(reg), Err(err)) | (Err(err), Ok(reg)) => (reg, err),
            (Ok(_), Ok(_)) => panic!("apenas um escritor pode passar pela revalidação TOCTOU"),
            (Err(e1), Err(e2)) => panic!("um escritor deveria vencer: e1={e1:?}, e2={e2:?}"),
        };

        assert_eq!(ok_reg.estado, EstadoDelegacao::Aberta);
        assert_eq!(err.codigo, "escritor_ativo");
        assert_eq!(store.listar().len(), 1);
    }

    #[test]
    fn confirmar_com_git_status_lento_nao_atrasa_listar() {
        let ctx = TempCtx::novo("mc05-listar-latencia");
        let store =
            std::sync::Arc::new(StoreDelegar::abrir(ctx.dir.clone(), ctx.worktrees.clone()));
        let env_prep = FakeEnv::default();
        let proj = projeto_ok(&ctx.base);
        let tarefa = tarefa_ok("t-latencia");

        let p = store
            .preparar(
                &tarefa,
                Some(&proj),
                &PedidoPrevia {
                    task_id: "t-latencia".into(),
                    agente: AgentePermitido::Claude,
                    modo: ModoDelegacao::Escrever,
                    prompt: "Medir latência do listar".into(),
                    idempotency_key: Some("idem-latencia".into()),
                },
                false,
                &env_prep,
                2000,
            )
            .unwrap();

        let env = std::sync::Arc::new(EnvBarreira::com_atraso(Duration::from_millis(200)));
        let s1 = std::sync::Arc::clone(&store);
        let e1 = std::sync::Arc::clone(&env);
        let t1 = tarefa.clone();
        let proj1 = proj.clone();
        let h = std::thread::spawn(move || {
            s1.confirmar(
                &p.token,
                &p.idempotency_key,
                &t1,
                Some(&proj1),
                false,
                e1.as_ref(),
                2001,
            )
        });

        env.esperar_entradas(1);
        let inicio = std::time::Instant::now();
        let _ = store.listar();
        let duracao_listar = inicio.elapsed();
        assert!(
            duracao_listar < Duration::from_millis(100),
            "listar levou {:?} durante git_status_sujo de 200ms",
            duracao_listar
        );

        let reg = h.join().unwrap().unwrap();
        assert_eq!(reg.estado, EstadoDelegacao::Aberta);
    }

    #[test]
    fn erro_tarefa_interna_produz_json_estruturado() {
        let json = erro_tarefa_interna();
        let parsed: serde_json::Value = serde_json::from_str(&json).unwrap();
        assert_eq!(parsed["codigo"], "erro_interno");
        assert!(parsed["motivo"].as_str().is_some_and(|s| !s.is_empty()));
    }

    struct EnvCheckpointBarreira {
        entrou: std::sync::Arc<(Mutex<usize>, std::sync::Condvar)>,
        liberar: std::sync::Arc<(Mutex<bool>, std::sync::Condvar)>,
    }

    impl EnvCheckpointBarreira {
        fn novo() -> Self {
            Self {
                entrou: std::sync::Arc::new((Mutex::new(0), std::sync::Condvar::new())),
                liberar: std::sync::Arc::new((Mutex::new(false), std::sync::Condvar::new())),
            }
        }

        fn esperar_entrada(&self) {
            let (lock, cvar) = &*self.entrou;
            let mut n = lock.lock().unwrap();
            while *n < 1 {
                n = cvar.wait(n).unwrap();
            }
        }

        fn abrir_portao(&self) {
            let (lock, cvar) = &*self.liberar;
            *lock.lock().unwrap() = true;
            cvar.notify_all();
        }
    }

    impl AmbienteDelegacao for EnvCheckpointBarreira {
        fn agente_disponivel(&self, _agente: LaunchAgent) -> bool {
            true
        }
        fn git_status_sujo(&self, _base: &Path) -> Result<bool, String> {
            Ok(false)
        }
        fn git_branch_atual(&self, _base: &Path) -> Option<String> {
            Some("main".into())
        }
        fn git_head_sha(&self, _dir: &Path) -> Result<String, String> {
            Ok("1111111111111111111111111111111111111111".into())
        }
        fn git_merge_base(&self, _dir: &Path, _base_ref: &str) -> Result<String, String> {
            {
                let (lock, cvar) = &*self.entrou;
                let mut n = lock.lock().unwrap();
                *n += 1;
                cvar.notify_all();
            }
            let (lock, cvar) = &*self.liberar;
            let mut aberto = lock.lock().unwrap();
            while !*aberto {
                aberto = cvar.wait(aberto).unwrap();
            }
            Ok("2222222222222222222222222222222222222222".into())
        }
        fn git_tree_fingerprint(&self, _dir: &Path) -> Result<String, String> {
            Ok("3333333333333333333333333333333333333333".into())
        }
        fn git_diff_resumo(
            &self,
            _dir: &Path,
            _base_sha: &str,
            _tree_sha: &str,
        ) -> Result<ResumoDiff, String> {
            Ok(ResumoDiff::default())
        }
        fn criar_worktree(
            &self,
            _base: &Path,
            _worktree: &Path,
            _branch: &str,
            _base_ref: &str,
        ) -> Result<(), String> {
            Ok(())
        }
        fn recarregar_tarefa(
            &self,
            task_id: &str,
        ) -> Result<(TarefaTecnica, Option<ProjetoRegra>, bool), ErroDelegar> {
            Ok((tarefa_ok(task_id), None, false))
        }
        fn lancar(
            &self,
            _folder: &Path,
            _prompt: &str,
            _agente: LaunchAgent,
            _plan_only: bool,
        ) -> LaunchResult {
            LaunchResult {
                ok: true,
                error: None,
            }
        }
        fn registrar_sessao(
            &self,
            _agente: &str,
            _projeto: &str,
            _pasta: &str,
            _so_planejar: bool,
            _task_id: Option<&str>,
        ) -> String {
            "sessao-checkpoint".into()
        }
        fn aviso_antigravity(&self) -> String {
            String::new()
        }
    }

    #[test]
    fn mutar_e_persistir_faz_rollback_quando_gravacao_falha() {
        let ctx = TempCtx::novo("mc08-mutar-rollback");
        let wt = ctx.worktrees.join("wt-rb");
        let orig = criar_origem_parada(&ctx, "del-rb", "t-rb", wt, EstadoDelegacao::Incerta, 100);
        salvar_registros(&ctx.dir, std::slice::from_ref(&orig)).unwrap();

        let store = StoreDelegar::abrir(ctx.dir.clone(), ctx.worktrees.clone());

        // Substitui o diretório de persistência por um arquivo para forçar falha de escrita em disco.
        std::fs::remove_dir_all(&ctx.dir).unwrap();
        std::fs::write(&ctx.dir, b"bloqueio-escrita").unwrap();

        let err = store.reconciliar("del-rb", 200).unwrap_err();
        assert_eq!(err.codigo, "persistencia_falhou");

        // Estado em memória deve ter sido restaurado integralmente.
        let listados = store.listar();
        assert_eq!(listados.len(), 1);
        assert_eq!(listados[0].estado, EstadoDelegacao::Incerta);
        assert_eq!(listados[0].atualizado_em, orig.atualizado_em);
        assert_eq!(listados[0].motivo_codigo, orig.motivo_codigo);
        assert!(store.tem_escritor_ou_incerto("t-rb"));
    }

    #[test]
    fn congelar_faz_rollback_quando_gravacao_falha() {
        let ctx = TempCtx::novo("mc08-congelar-rollback");
        let wt = ctx.worktrees.join("wt-crb");
        let orig = criar_origem_parada(
            &ctx,
            "del-crb",
            "t-crb",
            wt,
            EstadoDelegacao::Encerrada,
            100,
        );
        salvar_registros(&ctx.dir, std::slice::from_ref(&orig)).unwrap();

        let store = StoreDelegar::abrir(ctx.dir.clone(), ctx.worktrees.clone());
        let env = FakeEnv::default();
        let tarefa = tarefa_ok("t-crb");

        // Força falha em salvar_registros.
        std::fs::remove_dir_all(&ctx.dir).unwrap();
        std::fs::write(&ctx.dir, b"bloqueio-escrita").unwrap();

        let err = store
            .congelar("del-crb", &tarefa, vec!["Pendente".into()], &env, 200)
            .unwrap_err();
        assert_eq!(err.codigo, "persistencia_falhou");

        // Registro em memória deve permanecer descongelado e sem o checkpoint falho.
        let listados = store.listar();
        assert_eq!(listados.len(), 1);
        assert!(!listados[0].congelada);
        assert!(listados[0].checkpoint.is_none());
        assert_eq!(listados[0].atualizado_em, orig.atualizado_em);
        assert!(!store.tem_escritor_ou_incerto("t-crb"));
    }

    #[test]
    fn congelar_solta_locks_durante_capturar_checkpoint() {
        let ctx = TempCtx::novo("mc08-congelar-unlocked");
        let wt = ctx.worktrees.join("wt-unl");
        let orig = criar_origem_parada(
            &ctx,
            "del-unl",
            "t-unl",
            wt,
            EstadoDelegacao::Encerrada,
            100,
        );
        salvar_registros(&ctx.dir, &[orig]).unwrap();

        let store =
            std::sync::Arc::new(StoreDelegar::abrir(ctx.dir.clone(), ctx.worktrees.clone()));
        let env = std::sync::Arc::new(EnvCheckpointBarreira::novo());
        let tarefa = tarefa_ok("t-unl");

        let s_clone = std::sync::Arc::clone(&store);
        let e_clone = std::sync::Arc::clone(&env);
        let t_clone = tarefa.clone();
        let handle = std::thread::spawn(move || {
            s_clone.congelar(
                "del-unl",
                &t_clone,
                vec!["Revisar".into()],
                e_clone.as_ref(),
                200,
            )
        });

        env.esperar_entrada();

        // Leitores não podem travar enquanto `capturar_checkpoint` está em andamento.
        let listados = store.listar();
        assert_eq!(listados.len(), 1);
        assert!(!listados[0].congelada);
        assert!(!store.tem_escritor_ou_incerto("t-unl"));

        env.abrir_portao();

        let reg = handle.join().unwrap().unwrap();
        assert!(reg.congelada);
        assert!(reg.checkpoint.is_some());
        assert!(store.tem_escritor_ou_incerto("t-unl"));
    }

    #[test]
    fn congelar_revalida_estado_apos_capturar_checkpoint_sem_lock() {
        let ctx = TempCtx::novo("mc08-congelar-revalida");
        let wt = ctx.worktrees.join("wt-rev");
        let orig = criar_origem_parada(
            &ctx,
            "del-rev",
            "t-rev",
            wt,
            EstadoDelegacao::Encerrada,
            100,
        );
        salvar_registros(&ctx.dir, &[orig]).unwrap();

        let store =
            std::sync::Arc::new(StoreDelegar::abrir(ctx.dir.clone(), ctx.worktrees.clone()));
        let env = std::sync::Arc::new(EnvCheckpointBarreira::novo());
        let tarefa = tarefa_ok("t-rev");

        let s_clone = std::sync::Arc::clone(&store);
        let e_clone = std::sync::Arc::clone(&env);
        let t_clone = tarefa.clone();
        let handle = std::thread::spawn(move || {
            s_clone.congelar(
                "del-rev",
                &t_clone,
                vec!["Pendente".into()],
                e_clone.as_ref(),
                200,
            )
        });

        env.esperar_entrada();

        // Altera o estado da delegação enquanto `congelar` está fora dos locks em `capturar_checkpoint`.
        store
            .atualizar_registro("del-rev", 150, "Falha de teste.", |reg| {
                reg.estado = EstadoDelegacao::Aberta;
            })
            .unwrap();

        env.abrir_portao();

        let err = handle.join().unwrap().unwrap_err();
        assert_eq!(err.codigo, "escritor_nao_parado");

        let listados = store.listar();
        assert_eq!(listados.len(), 1);
        assert_eq!(listados[0].estado, EstadoDelegacao::Aberta);
        assert!(!listados[0].congelada);
        assert!(listados[0].checkpoint.is_none());
    }
}
