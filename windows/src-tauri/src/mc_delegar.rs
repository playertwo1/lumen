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

use std::collections::HashMap;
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
    self, avaliar_precedencia, AgentePermitido, EstadoTarefa, ProjetoRegra, RegrasDono,
    TarefaTecnica,
};
use crate::tasks::store::write_atomic;

pub const ARQUIVO: &str = "mission-control-delegacoes.json";
pub const VALIDADE_TOKEN_MS: i64 = 5 * 60 * 1000;
const GIT_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_GIT_SAIDA: usize = 64 * 1024;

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

/// Fronteira de E/S (git, agentes, lançamento) para permitir testes sintéticos sem abrir processo real.
pub trait AmbienteDelegacao {
    fn agente_disponivel(&self, agente: LaunchAgent) -> bool;
    fn git_status_sujo(&self, base: &Path) -> Result<bool, String>;
    fn git_branch_atual(&self, base: &Path) -> Option<String>;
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

fn rodar_git(dir: &Path, args: &[&str]) -> Result<crate::platform::subprocess::RunOutput, String> {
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
    crate::platform::no_console(&mut cmd);
    crate::platform::subprocess::run(
        cmd,
        crate::platform::subprocess::RunOptions {
            timeout: GIT_TIMEOUT,
            poll_interval: Duration::from_millis(100),
            stdin: None,
            capture_stderr: false,
            max_output_bytes: Some(MAX_GIT_SAIDA),
            adopt_job: true,
        },
    )
    .map_err(|_| "git_falhou".to_string())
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
    registros: Mutex<Vec<RegistroDelegacao>>,
    previas: Mutex<HashMap<String, PreviaPendente>>,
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
            registros: Mutex::new(registros),
            previas: Mutex::new(HashMap::new()),
            corrompido: Mutex::new(corrompido),
        }
    }

    pub fn corrompido(&self) -> bool {
        *self
            .corrompido
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    /// Indica se existe delegação `Preparando`, `Lancando`, `Aberta` ou `Incerta` para a tarefa.
    /// Arquivo corrompido também conta como bloqueante (fail-closed).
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
                && matches!(
                    r.estado,
                    EstadoDelegacao::Preparando
                        | EstadoDelegacao::Lancando
                        | EstadoDelegacao::Aberta
                        | EstadoDelegacao::Incerta
                )
        })
    }

    pub fn listar(&self) -> Vec<RegistroDelegacao> {
        self.registros
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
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

        if tarefa.reserva.is_none() {
            return Err(ErroDelegar::novo(
                "sem_reserva",
                "Reserve a tarefa antes de delegar.",
            ));
        }

        if modo == ModoDelegacao::Escrever
            && tarefa
                .reserva
                .as_ref()
                .is_some_and(|r| r.origem.eq_ignore_ascii_case("mcp"))
        {
            return Err(ErroDelegar::novo(
                "reserva_externa",
                "Tarefa reservada via MCP: delegação de escrita pelo Hub recusada.",
            ));
        }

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
        if self.corrompido() {
            return Err(ErroDelegar::novo(
                "arquivo_corrompido",
                "Arquivo de delegações corrompido: nada foi sobrescrito.",
            ));
        }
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
        if self.corrompido() {
            return Err(ErroDelegar::novo(
                "arquivo_corrompido",
                "Arquivo de delegações corrompido: nada foi sobrescrito.",
            ));
        }
        let token_limpo = token.trim();
        let idem_limpa = idempotency_key.trim();

        // Consome o token de forma atômica antes de qualquer E/S.
        let pendente = {
            let mut previas = self.previas.lock().unwrap_or_else(PoisonError::into_inner);
            previas.retain(|_, p| p.expira_em > agora);
            previas.remove(token_limpo)
        };
        let Some(pendente) = pendente else {
            return Err(ErroDelegar::novo(
                "token_invalido",
                "Token de prévia inválido, expirado ou já utilizado.",
            ));
        };
        if pendente.idempotency_key != idem_limpa {
            return Err(ErroDelegar::novo(
                "idempotency_mismatch",
                "A chave de idempotência não corresponde à prévia gerada.",
            ));
        }
        if pendente.task_id != tarefa.task_id {
            return Err(ErroDelegar::novo(
                "task_mismatch",
                "A tarefa não corresponde à prévia gerada.",
            ));
        }
        let reserva_igual = |t: &TarefaTecnica| {
            t.reserva.as_ref().is_some_and(|r| {
                r.titular_id == pendente.titular_id
                    && r.version_reserva == pendente.version_reserva
                    && r.geracao == pendente.geracao
            })
        };
        if !reserva_igual(tarefa) {
            return Err(ErroDelegar::novo(
                "reserva_mudou",
                "A reserva da tarefa mudou desde a prévia. Gere uma nova prévia.",
            ));
        }

        // Revalida idempotência, bloqueios e escritor único dentro do lock dos registros.
        let reg_id = {
            let mut registros = self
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

            self.validar_regras_comuns(
                tarefa,
                projeto,
                pendente.agente,
                pausa_global,
                pendente.modo,
                &registros,
                env,
            )?;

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
                let wt_str = wt.to_string_lossy().into_owned();
                if registros.iter().any(|r| {
                    r.worktree_path.as_deref() == Some(wt_str.as_str())
                        && matches!(
                            r.estado,
                            EstadoDelegacao::Preparando
                                | EstadoDelegacao::Lancando
                                | EstadoDelegacao::Aberta
                                | EstadoDelegacao::Incerta
                        )
                }) {
                    return Err(ErroDelegar::novo(
                        "worktree_ocupada",
                        "A worktree de destino já está em uso por outra sessão.",
                    ));
                }
                (
                    Some(wt_str),
                    Some(branch_isolada(&pendente.task_id, &id_curto)),
                )
            } else {
                (None, None)
            };

            let reg = RegistroDelegacao {
                id: id.clone(),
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
                criado_em: agora,
                atualizado_em: agora,
            };
            registros.push(reg);
            if salvar_registros(&self.dir, &registros).is_err() {
                registros.pop();
                return Err(ErroDelegar::novo(
                    "persistencia_falhou",
                    "Falha ao persistir o disparo.",
                ));
            }
            id
        };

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
                let mut registros = self
                    .registros
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner);
                if let Some(r) = registros.iter_mut().find(|r| r.id == reg_id) {
                    r.estado = EstadoDelegacao::Recusada;
                    r.motivo_codigo = Some(codigo);
                    r.atualizado_em = agora;
                }
                let _ = salvar_registros(&self.dir, &registros);
                return Err(ErroDelegar::novo(
                    "worktree_falhou",
                    "Não foi possível criar a worktree isolada.",
                ));
            }
            wt_path
        } else {
            pendente.base_path.clone()
        };

        // Revalida o StoreMc imediatamente antes de lançar (evita TOCTOU reserva x confirmar).
        let erro_antes_lancar = match env.recarregar_tarefa(&pendente.task_id) {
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
                        pendente.agente,
                        pausa_atual,
                        pendente.modo,
                        &outros,
                        env,
                    )
                    .err()
                }
            }
        };
        if let Some(err) = erro_antes_lancar {
            let mut registros = self
                .registros
                .lock()
                .unwrap_or_else(PoisonError::into_inner);
            if let Some(r) = registros.iter_mut().find(|r| r.id == reg_id) {
                r.estado = EstadoDelegacao::Recusada;
                r.motivo_codigo = Some(err.codigo.clone());
                r.atualizado_em = agora;
            }
            salvar_registros(&self.dir, &registros).map_err(|_| {
                ErroDelegar::novo(
                    "persistencia_falhou",
                    "Falha ao persistir recusa antes do lançamento.",
                )
            })?;
            return Err(err);
        }

        // Marca `Lancando` antes de abrir o processo: um reinício aqui vira `Incerta`.
        {
            let mut registros = self
                .registros
                .lock()
                .unwrap_or_else(PoisonError::into_inner);
            if let Some(r) = registros.iter_mut().find(|r| r.id == reg_id) {
                r.estado = EstadoDelegacao::Lancando;
                r.atualizado_em = agora;
            }
            salvar_registros(&self.dir, &registros).map_err(|_| {
                ErroDelegar::novo(
                    "persistencia_falhou",
                    "Falha ao atualizar estado do disparo.",
                )
            })?;
        }

        let so_planejar = pendente.modo == ModoDelegacao::Planejar;
        let launch_res = env.lancar(
            &pasta_execucao,
            &pendente.prompt,
            agente_para_launch(pendente.agente),
            so_planejar,
        );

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

        if launch_res.ok {
            let projeto_nome =
                crate::session_window::folder_name(&pasta_execucao.to_string_lossy()).to_string();
            let card_id = env.registrar_sessao(
                agente_slug(pendente.agente),
                &projeto_nome,
                &pasta_execucao.to_string_lossy(),
                so_planejar,
                Some(&pendente.task_id),
            );
            reg.estado = EstadoDelegacao::Aberta;
            reg.session_card_id = Some(card_id);
            reg.atualizado_em = agora;
            let out = reg.clone();
            let _ = salvar_registros(&self.dir, &registros);
            Ok(out)
        } else {
            let codigo = erro_launch_codigo(launch_res.error);
            reg.estado = EstadoDelegacao::Recusada;
            reg.motivo_codigo = Some(codigo.into());
            reg.atualizado_em = agora;
            let _ = salvar_registros(&self.dir, &registros);
            Err(ErroDelegar::novo(
                codigo,
                "Não foi possível iniciar o agente.",
            ))
        }
    }

    /// Reconciliação manual pelo dono: libera uma delegação `Incerta` ou `Aberta` sem apagar worktree.
    pub fn reconciliar(
        &self,
        delegacao_id: &str,
        agora: i64,
    ) -> Result<RegistroDelegacao, ErroDelegar> {
        if self.corrompido() {
            return Err(ErroDelegar::novo(
                "arquivo_corrompido",
                "Arquivo de delegações corrompido: nada foi sobrescrito.",
            ));
        }
        let mut registros = self
            .registros
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        let reg = registros
            .iter_mut()
            .find(|r| r.id == delegacao_id.trim())
            .ok_or_else(|| {
                ErroDelegar::novo("nao_encontrada", "Registro de delegação não encontrado.")
            })?;
        reg.estado = EstadoDelegacao::Reconciliada;
        reg.motivo_codigo = Some("reconciliado_manualmente".into());
        reg.atualizado_em = agora;
        let out = reg.clone();
        salvar_registros(&self.dir, &registros).map_err(|_| {
            ErroDelegar::novo("persistencia_falhou", "Falha ao gravar reconciliação.")
        })?;
        Ok(out)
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
        let _ = salvar_registros(&self.dir, &registros);
        true
    }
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

fn carregar_tarefa_e_projeto(
    task_id: &str,
) -> Result<(TarefaTecnica, Option<ProjetoRegra>, bool), ErroDelegar> {
    let pausa = crate::pausa_global::is_paused();
    let visao = mc_quadro::store_global().visao(pausa);
    if visao.corrompido {
        return Err(ErroDelegar::novo(
            "arquivo_corrompido",
            "Arquivo técnico corrompido: delegação bloqueada.",
        ));
    }
    // Dependência pendente surgida depois da reserva também bloqueia o disparo.
    if let Some(motivo) = visao.bloqueios.get(task_id) {
        return Err(ErroDelegar::novo("bloqueada", motivo.clone()));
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
    Ok((tarefa, projeto, pausa))
}

fn erro_para_json(err: ErroDelegar) -> String {
    serde_json::to_string(&err).unwrap_or(err.motivo)
}

#[tauri::command]
pub fn mc_delegar_listar(window: WebviewWindow) -> Result<Vec<RegistroDelegacao>, String> {
    crate::window_guard::only_hub(&window)?;
    Ok(store_global().listar())
}

#[tauri::command]
pub fn mc_delegar_preparar(
    window: WebviewWindow,
    pedido: PedidoPrevia,
) -> Result<PreviaDelegacao, String> {
    crate::window_guard::only_hub(&window)?;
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
}

#[tauri::command]
pub fn mc_delegar_confirmar(
    window: WebviewWindow,
    task_id: String,
    token: String,
    idempotency_key: String,
) -> Result<RegistroDelegacao, String> {
    crate::window_guard::only_hub(&window)?;
    let (tarefa, projeto, pausa) = carregar_tarefa_e_projeto(&task_id).map_err(erro_para_json)?;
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::{Cell, RefCell};

    type FakeSessao = (String, String, String, bool, Option<String>);
    type RecargaOverride = Result<(TarefaTecnica, Option<ProjetoRegra>, bool), ErroDelegar>;

    struct FakeEnv {
        agente_ok: Cell<bool>,
        base_suja: Cell<bool>,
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
}
