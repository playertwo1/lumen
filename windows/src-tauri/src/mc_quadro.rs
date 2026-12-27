//! MC04: contrato técnico (schema v1), precedência de regras, validador de dependências (DAG)
//! e reserva atômica persistida (compare-and-swap por `version`).
//!
//! Mantém `todo.json` e `delegar-sessoes.json` intactos gravando em um arquivo separado
//! (`mission-control-tarefas.json`). Nada aqui executa agente, shell ou processo externo.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};

use serde::{Deserialize, Serialize};
use tauri::WebviewWindow;

use crate::ajudantes::config::{limpar_repo, RepoConfig};
use crate::github_triagem::{Checks, EstadoPr, PrTriagem};
use crate::tasks::store::write_atomic;

pub const SCHEMA_VERSION: u32 = 1;
pub const ARQUIVO: &str = "mission-control-tarefas.json";
pub const MIN_WIP_LIMIT: u32 = 1;
pub const MAX_WIP_LIMIT: u32 = 10;
pub const DEFAULT_WIP_LIMIT: u32 = 3;
pub const LEASE_MCP_PADRAO_MS: i64 = 15 * 60 * 1000;
pub const LEASE_MCP_MAX_MS: i64 = 60 * 60 * 1000;

/// Ações que as regras do dono (`AGENTS.md`) proíbem por padrão em projetos e tarefas.
pub const ACOES_PROIBIDAS_DONO: &[&str] = &["merge", "push_main", "aprovar_pr", "fechar_issue"];

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TipoTarefa {
    Pesquisa,
    Docs,
    Bug,
    #[default]
    Feature,
    Release,
    Validacao,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EstadoTarefa {
    #[default]
    Backlog,
    Adiado,
    Pronto,
    Bloqueado,
    Executando,
    Revisao,
    Concluido,
    Cancelado,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentePermitido {
    Claude,
    Codex,
    Antigravity,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ModoDependencia {
    #[default]
    Concluido,
    Dispensado,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct CriterioAceite {
    pub id: String,
    pub texto: String,
    pub exigido: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct DependenciaTarefa {
    pub task_id: String,
    pub modo: ModoDependencia,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub motivo_dispensa: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Reserva {
    pub titular_id: String,
    pub origem: String,
    pub reservado_em: i64,
    pub version_reserva: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expira_em: Option<i64>,
    pub geracao: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct ProjetoRegra {
    pub repo: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pasta_local: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub base_branch: Option<String>,
    pub agentes_permitidos: Vec<AgentePermitido>,
    pub wip_limit: u32,
    pub restricoes: Vec<String>,
    pub mcp_habilitado: bool,
    pub fila_habilitada: bool,
    pub fila_pausada: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fila_limite: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub agente_preferido: Option<AgentePermitido>,
}

impl Default for ProjetoRegra {
    fn default() -> Self {
        Self {
            repo: String::new(),
            pasta_local: None,
            base_branch: None,
            agentes_permitidos: Vec::new(),
            wip_limit: DEFAULT_WIP_LIMIT,
            restricoes: Vec::new(),
            mcp_habilitado: false,
            fila_habilitada: false,
            fila_pausada: false,
            fila_limite: None,
            agente_preferido: None,
        }
    }
}

pub fn clamp_wip(value: u32) -> u32 {
    value.clamp(MIN_WIP_LIMIT, MAX_WIP_LIMIT)
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SessaoEstado {
    #[default]
    Nenhuma,
    Aberta,
    Encerrada,
    Incerta,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RevisaoEstado {
    #[default]
    Pendente,
    Revisado,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TestesLocaisEstado {
    #[default]
    Pendente,
    Passou,
    Falhou,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct PrRef {
    pub repo: String,
    pub number: i64,
    pub estado: EstadoPr,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub head_sha: Option<String>,
    pub url: String,
    pub lido_em: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct CiEvidencia {
    pub estado: Checks,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub head_sha: Option<String>,
    pub lido_em: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct AceiteHumano {
    pub aprovado_em: i64,
    pub motivo: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub head_sha: Option<String>,
}

/// MC06: sinais independentes de aceite técnico. Todos os campos têm `serde(default)`
/// para manter compatibilidade com arquivos antigos.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct EvidenciasTecnicas {
    pub sessao_estado: SessaoEstado,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pr_ref: Option<PrRef>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ci_estado: Option<CiEvidencia>,
    pub revisao_estado: RevisaoEstado,
    pub testes_locais: TestesLocaisEstado,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub aceite_humano: Option<AceiteHumano>,
    pub release_validada: bool,
    pub teste_real_validado: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct PendenciaGate {
    pub codigo: String,
    pub motivo: String,
    pub proxima_acao: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct ResultadoGate {
    pub pode_concluir: bool,
    pub pendencias: Vec<PendenciaGate>,
    pub nao_bloqueantes: Vec<PendenciaGate>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct TarefaTecnica {
    pub task_id: String,
    pub project_repo: String,
    pub tipo: TipoTarefa,
    pub estado: EstadoTarefa,
    pub human_only: bool,
    pub objective: String,
    pub scope_in: Vec<String>,
    pub scope_out: Vec<String>,
    pub versao_criterio: u32,
    pub criterios_aceite: Vec<CriterioAceite>,
    pub dependencias: Vec<DependenciaTarefa>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reserva: Option<Reserva>,
    /// MC07: contador monotônico da última geração emitida (nunca volta ao liberar).
    #[serde(default)]
    pub geracao_reserva_atual: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub motivo_bloqueio: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub nota_progresso_mcp: Option<String>,
    #[serde(default)]
    pub evidencias: EvidenciasTecnicas,
    pub version: u64,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct EnvelopeMc {
    pub schema_version: u32,
    pub updated_at: i64,
    pub projetos: Vec<ProjetoRegra>,
    pub tarefas: Vec<TarefaTecnica>,
}

impl Default for EnvelopeMc {
    fn default() -> Self {
        Self {
            schema_version: SCHEMA_VERSION,
            updated_at: 0,
            projetos: Vec::new(),
            tarefas: Vec::new(),
        }
    }
}

/// Resultado tolerante da leitura em disco. Quando `corrompido == true`, o arquivo original
/// permanece intacto no disco (nada é apagado nem sobrescrito).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LeituraMc {
    pub envelope: EnvelopeMc,
    pub corrompido: bool,
    pub versao_lida: Option<u32>,
}

/// Regras de nível máximo (dono / `AGENTS.md`). Nenhuma regra de projeto ou tarefa pode relaxar.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RegrasDono {
    pub pausa_global: bool,
    pub acoes_proibidas: Vec<String>,
}

impl Default for RegrasDono {
    fn default() -> Self {
        Self {
            pausa_global: false,
            acoes_proibidas: ACOES_PROIBIDAS_DONO
                .iter()
                .map(|s| (*s).to_string())
                .collect(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum NivelPrecedencia {
    Dono,
    Projeto,
    Tarefa,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct ErroPrecedencia {
    pub nivel: NivelPrecedencia,
    pub codigo: String,
    pub motivo: String,
}

/// Avalia a precedência obrigatória: dono → projeto → tarefa.
/// Devolve a lista ordenada das restrições efetivas ou o erro do nível superior que negou a ação/agente.
pub fn avaliar_precedencia(
    dono: &RegrasDono,
    projeto: Option<&ProjetoRegra>,
    repo_config: Option<&RepoConfig>,
    tarefa: &TarefaTecnica,
    acao: Option<&str>,
    agente: Option<AgentePermitido>,
) -> Result<Vec<String>, ErroPrecedencia> {
    // Nível 1: dono / AGENTS.md
    if dono.pausa_global {
        return Err(ErroPrecedencia {
            nivel: NivelPrecedencia::Dono,
            codigo: "pausa_global".into(),
            motivo: "Pausa global ativa: nenhuma reserva ou ação técnica é permitida.".into(),
        });
    }
    if let Some(acao) = acao.map(str::trim).filter(|s| !s.is_empty()) {
        if dono
            .acoes_proibidas
            .iter()
            .any(|p| p.eq_ignore_ascii_case(acao))
        {
            return Err(ErroPrecedencia {
                nivel: NivelPrecedencia::Dono,
                codigo: "acao_proibida_dono".into(),
                motivo: format!("Ação \"{acao}\" proibida pelas regras do dono."),
            });
        }
    }
    if tarefa.human_only {
        return Err(ErroPrecedencia {
            nivel: NivelPrecedencia::Dono,
            codigo: "human_only".into(),
            motivo: "Tarefa marcada como exclusivamente humana.".into(),
        });
    }
    if tarefa.estado == EstadoTarefa::Adiado {
        return Err(ErroPrecedencia {
            nivel: NivelPrecedencia::Dono,
            codigo: "adiado".into(),
            motivo: "Tarefa adiada: bloqueada para reserva e execução.".into(),
        });
    }

    let mut efetivas: Vec<String> = dono
        .acoes_proibidas
        .iter()
        .map(|s| format!("dono:{s}"))
        .collect();

    // Nível 2: projeto (`ProjetoRegra` + `RepoConfig`)
    if let Some(proj) = projeto {
        if let Some(ag) = agente {
            if !proj.agentes_permitidos.is_empty() && !proj.agentes_permitidos.contains(&ag) {
                return Err(ErroPrecedencia {
                    nivel: NivelPrecedencia::Projeto,
                    codigo: "agente_nao_permitido".into(),
                    motivo: format!(
                        "Agente não permitido pelas regras do projeto {}.",
                        proj.repo
                    ),
                });
            }
        }
        for r in &proj.restricoes {
            let trimmed = r.trim();
            if !trimmed.is_empty() {
                efetivas.push(format!("projeto:{trimmed}"));
            }
        }
    }
    if let Some(cfg) = repo_config {
        if !cfg.autonomo {
            efetivas.push("projeto:autonomo_desligado".into());
        }
    }

    // Nível 3: tarefa
    if let Some(acao) = acao.map(str::trim).filter(|s| !s.is_empty()) {
        if tarefa
            .scope_out
            .iter()
            .any(|out| out.trim().eq_ignore_ascii_case(acao))
        {
            return Err(ErroPrecedencia {
                nivel: NivelPrecedencia::Tarefa,
                codigo: "fora_escopo_tarefa".into(),
                motivo: format!("Ação \"{acao}\" está fora do escopo da tarefa."),
            });
        }
    }
    for out in &tarefa.scope_out {
        let trimmed = out.trim();
        if !trimmed.is_empty() {
            efetivas.push(format!("tarefa:fora_escopo:{trimmed}"));
        }
    }
    for crit in &tarefa.criterios_aceite {
        if crit.exigido {
            efetivas.push(format!("tarefa:criterio:{}", crit.id));
        }
    }

    Ok(efetivas)
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "codigo", rename_all = "snake_case")]
pub enum ErroGrafo {
    Autodependencia { task_id: String },
    Ciclo { caminho: Vec<String> },
    ReferenciaInexistente { task_id: String, dep_id: String },
}

impl std::fmt::Display for ErroGrafo {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Autodependencia { task_id } => {
                write!(f, "Autodependência rejeitada em \"{task_id}\".")
            }
            Self::Ciclo { caminho } => {
                write!(
                    f,
                    "Ciclo de dependências detectado: {}.",
                    caminho.join(" -> ")
                )
            }
            Self::ReferenciaInexistente { task_id, dep_id } => {
                write!(
                    f,
                    "Tarefa \"{task_id}\" depende de \"{dep_id}\", que não existe."
                )
            }
        }
    }
}

/// Valida o grafo de dependências (DAG): rejeita autodependência, referência inexistente e ciclos.
pub fn validar_grafo(tarefas: &[TarefaTecnica]) -> Result<(), ErroGrafo> {
    let por_id: HashMap<&str, &TarefaTecnica> =
        tarefas.iter().map(|t| (t.task_id.as_str(), t)).collect();

    for tarefa in tarefas {
        for dep in &tarefa.dependencias {
            if dep.task_id == tarefa.task_id {
                return Err(ErroGrafo::Autodependencia {
                    task_id: tarefa.task_id.clone(),
                });
            }
            if !por_id.contains_key(dep.task_id.as_str()) {
                return Err(ErroGrafo::ReferenciaInexistente {
                    task_id: tarefa.task_id.clone(),
                    dep_id: dep.task_id.clone(),
                });
            }
        }
    }

    // DFS com três cores: 0 = não visitado, 1 = na pilha, 2 = concluído.
    let mut cor: HashMap<&str, u8> = HashMap::new();
    let mut pilha: Vec<&str> = Vec::new();

    fn visitar<'a>(
        atual: &'a str,
        por_id: &HashMap<&'a str, &'a TarefaTecnica>,
        cor: &mut HashMap<&'a str, u8>,
        pilha: &mut Vec<&'a str>,
    ) -> Result<(), ErroGrafo> {
        cor.insert(atual, 1);
        pilha.push(atual);
        if let Some(tarefa) = por_id.get(atual) {
            for dep in &tarefa.dependencias {
                let proximo = dep.task_id.as_str();
                match cor.get(proximo).copied().unwrap_or(0) {
                    1 => {
                        let start = pilha.iter().position(|id| *id == proximo).unwrap_or(0);
                        let mut caminho: Vec<String> =
                            pilha[start..].iter().map(|s| (*s).to_string()).collect();
                        caminho.push(proximo.to_string());
                        return Err(ErroGrafo::Ciclo { caminho });
                    }
                    0 => visitar(proximo, por_id, cor, pilha)?,
                    _ => {}
                }
            }
        }
        pilha.pop();
        cor.insert(atual, 2);
        Ok(())
    }

    for tarefa in tarefas {
        let id = tarefa.task_id.as_str();
        if cor.get(id).copied().unwrap_or(0) == 0 {
            visitar(id, &por_id, &mut cor, &mut pilha)?;
        }
    }

    Ok(())
}

/// Calcula o motivo determinístico de bloqueio pelas dependências da tarefa.
/// Uma dependência cancelada só libera quando marcada manualmente como `Dispensado` com motivo.
pub fn motivo_bloqueio_dependencias(
    tarefa: &TarefaTecnica,
    todas: &[TarefaTecnica],
) -> Option<String> {
    let por_id: HashMap<&str, &TarefaTecnica> =
        todas.iter().map(|t| (t.task_id.as_str(), t)).collect();
    for dep in &tarefa.dependencias {
        if dep.modo == ModoDependencia::Dispensado {
            let tem_motivo = dep
                .motivo_dispensa
                .as_deref()
                .map(|m| !m.trim().is_empty())
                .unwrap_or(false);
            if tem_motivo {
                continue;
            }
            return Some(format!(
                "Dependência \"{}\" dispensada sem motivo registrado.",
                dep.task_id
            ));
        }
        let Some(pred) = por_id.get(dep.task_id.as_str()) else {
            return Some(format!("Dependência \"{}\" não encontrada.", dep.task_id));
        };
        match pred.estado {
            EstadoTarefa::Concluido => {}
            EstadoTarefa::Cancelado => {
                return Some(format!(
                    "Dependência \"{}\" cancelada sem dispensa manual.",
                    dep.task_id
                ));
            }
            _ => {
                return Some(format!(
                    "Aguardando conclusão da dependência \"{}\".",
                    dep.task_id
                ));
            }
        }
    }
    None
}

/// Motivo de bloqueio efetivo exibido na UI e respeitado pela reserva.
pub fn motivo_bloqueio_efetivo(
    tarefa: &TarefaTecnica,
    todas: &[TarefaTecnica],
    pausa_global: bool,
) -> Option<String> {
    if pausa_global {
        return Some("Pausa global ativa.".into());
    }
    if tarefa.human_only {
        return Some("Só humano: bloqueado para reserva automática.".into());
    }
    if tarefa.estado == EstadoTarefa::Adiado {
        return Some("Adiado: bloqueado para reserva e execução.".into());
    }
    if tarefa.estado == EstadoTarefa::Cancelado {
        return Some("Tarefa cancelada.".into());
    }
    if let Some(motivo) = motivo_bloqueio_dependencias(tarefa, todas) {
        return Some(motivo);
    }
    tarefa
        .motivo_bloqueio
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "codigo", rename_all = "snake_case")]
pub enum ErroReserva {
    NaoEncontrada { task_id: String },
    TitularInvalido,
    VersionMismatch { esperada: u64, atual: u64 },
    JaReservada { titular_id: String },
    NaoTitular { titular_id: String },
    Bloqueada { motivo: String },
    WipExcedido { limite: u32, atual: u32 },
    Persistencia { erro: String },
}

impl std::fmt::Display for ErroReserva {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::NaoEncontrada { task_id } => write!(f, "Tarefa \"{task_id}\" não encontrada."),
            Self::TitularInvalido => write!(f, "Identificador do titular inválido."),
            Self::VersionMismatch { esperada, atual } => {
                write!(
                    f,
                    "Versão desatualizada (esperada {esperada}, atual {atual})."
                )
            }
            Self::JaReservada { titular_id } => {
                write!(f, "Tarefa já reservada por \"{titular_id}\".")
            }
            Self::NaoTitular { titular_id } => {
                write!(f, "A reserva atual pertence a \"{titular_id}\".")
            }
            Self::Bloqueada { motivo } => write!(f, "{motivo}"),
            Self::WipExcedido { limite, atual } => {
                write!(f, "Limite WIP do projeto atingido ({atual}/{limite}).")
            }
            Self::Persistencia { erro } => write!(f, "Falha ao gravar: {erro}"),
        }
    }
}

pub(crate) fn wip_limit_do_projeto(env: &EnvelopeMc, repo: &str) -> u32 {
    env.projetos
        .iter()
        .find(|p| p.repo.eq_ignore_ascii_case(repo))
        .map(|p| clamp_wip(p.wip_limit))
        .unwrap_or(DEFAULT_WIP_LIMIT)
}

pub(crate) fn ativas_no_projeto(
    env: &EnvelopeMc,
    repo: &str,
    ignorar_task_id: &str,
    agora: i64,
) -> u32 {
    env.tarefas
        .iter()
        .filter(|t| {
            t.task_id != ignorar_task_id
                && t.project_repo.eq_ignore_ascii_case(repo)
                && (t.estado == EstadoTarefa::Executando
                    || t.reserva
                        .as_ref()
                        .is_some_and(|r| !reserva_expirada(r, agora)))
                && !matches!(t.estado, EstadoTarefa::Concluido | EstadoTarefa::Cancelado)
        })
        .count() as u32
}

fn limpar_titular(bruto: &str) -> Result<String, ErroReserva> {
    let limpo = bruto.trim();
    if limpo.is_empty() || limpo.len() > 80 {
        return Err(ErroReserva::TitularInvalido);
    }
    if limpo
        .chars()
        .any(|c| c.is_control() || matches!(c, '<' | '>' | '"' | '\''))
    {
        return Err(ErroReserva::TitularInvalido);
    }
    Ok(limpo.to_string())
}

/// Avalia se uma reserva com lease venceu. Reservas manuais (`expira_em: None`) nunca expiram.
pub fn reserva_expirada(reserva: &Reserva, agora: i64) -> bool {
    reserva.expira_em.is_some_and(|ts| agora >= ts)
}

/// DTO sanitizado de critério de aceite exposto via MCP.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct CriterioAceiteMcp {
    pub id: String,
    pub texto: String,
    pub exigido: bool,
}

/// DTO sanitizado de dependência exposto via MCP (sem `motivo_dispensa`).
/// `task_id` só aparece quando a própria dependência é visível: o id de cartão pode trazer contato.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct DependenciaMcp {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub task_id: Option<String>,
    pub satisfeita: bool,
}

/// DTO público de reserva exposto via MCP (nunca devolve `titular_id` de terceiros).
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct ReservaPublicaMcp {
    pub ativa: bool,
    pub expirada: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expira_em: Option<i64>,
    pub origem: String,
    pub geracao: u64,
}

/// DTO resumido de tarefa exposto em `mc_listar_tarefas` e retornos de mutação MCP.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct TarefaResumoMcp {
    pub task_id: String,
    pub project_repo: String,
    pub tipo: TipoTarefa,
    pub estado: EstadoTarefa,
    pub version: u64,
    pub bloqueada: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bloqueio_codigo: Option<String>,
    pub reserva_ativa: bool,
    pub reserva_expirada: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reserva_expira_em: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reserva_origem: Option<String>,
}

/// DTO detalhado de tarefa exposto em `mc_ler_tarefa`.
/// Não inclui `motivo_bloqueio`, `motivo_dispensa`, motivo do aceite, titular de terceiros,
/// caminhos locais nem origem de cartão.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct TarefaDetalheMcp {
    pub task_id: String,
    pub project_repo: String,
    pub tipo: TipoTarefa,
    pub estado: EstadoTarefa,
    pub objective: String,
    pub scope_in: Vec<String>,
    pub scope_out: Vec<String>,
    pub criterios_aceite: Vec<CriterioAceiteMcp>,
    pub dependencias: Vec<DependenciaMcp>,
    pub version: u64,
    pub bloqueada: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bloqueio_codigo: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reserva: Option<ReservaPublicaMcp>,
}

/// Erro estruturado devolvido pelas operações MCP (`isError: true`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct ErroMcp {
    pub codigo: &'static str,
    pub motivo: String,
}

impl ErroMcp {
    pub fn novo(codigo: &'static str, motivo: impl Into<String>) -> Self {
        Self {
            codigo,
            motivo: motivo.into(),
        }
    }

    /// Erro único para tarefa inexistente, `human_only` ou projeto não liberado,
    /// evitando revelar existência ao cliente MCP.
    pub fn tarefa_nao_encontrada() -> Self {
        Self::novo(
            "tarefa_nao_encontrada",
            "Tarefa não encontrada ou indisponível.",
        )
    }
}

fn dependencia_satisfeita(dep: &DependenciaTarefa, todas: &[TarefaTecnica]) -> bool {
    if dep.modo == ModoDependencia::Dispensado {
        return dep
            .motivo_dispensa
            .as_deref()
            .is_some_and(|m| !m.trim().is_empty());
    }
    todas
        .iter()
        .find(|t| t.task_id == dep.task_id)
        .is_some_and(|pred| pred.estado == EstadoTarefa::Concluido)
}

fn bloqueio_codigo_mcp(
    tarefa: &TarefaTecnica,
    todas: &[TarefaTecnica],
    pausa_global: bool,
) -> Option<String> {
    if pausa_global {
        return Some("pausa_global".into());
    }
    if tarefa.human_only {
        return Some("human_only".into());
    }
    if tarefa.estado == EstadoTarefa::Adiado {
        return Some("adiado".into());
    }
    if tarefa.estado == EstadoTarefa::Cancelado {
        return Some("cancelado".into());
    }
    if motivo_bloqueio_dependencias(tarefa, todas).is_some() {
        return Some("dependencia_pendente".into());
    }
    tarefa
        .motivo_bloqueio
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|_| "bloqueada".into())
}

fn reserva_publica(reserva: &Reserva, agora: i64) -> ReservaPublicaMcp {
    let expirada = reserva_expirada(reserva, agora);
    ReservaPublicaMcp {
        ativa: !expirada,
        expirada,
        expira_em: reserva.expira_em,
        origem: reserva.origem.clone(),
        geracao: reserva.geracao,
    }
}

fn resumo_mcp(
    tarefa: &TarefaTecnica,
    todas: &[TarefaTecnica],
    pausa_global: bool,
    agora: i64,
) -> TarefaResumoMcp {
    let bloqueio_codigo = bloqueio_codigo_mcp(tarefa, todas, pausa_global);
    let (reserva_ativa, reserva_expirada_flag, reserva_expira_em, reserva_origem) =
        match &tarefa.reserva {
            Some(r) => {
                let exp = reserva_expirada(r, agora);
                (!exp, exp, r.expira_em, Some(r.origem.clone()))
            }
            None => (false, false, None, None),
        };
    TarefaResumoMcp {
        task_id: tarefa.task_id.clone(),
        project_repo: tarefa.project_repo.clone(),
        tipo: tarefa.tipo,
        estado: tarefa.estado,
        version: tarefa.version,
        bloqueada: bloqueio_codigo.is_some(),
        bloqueio_codigo,
        reserva_ativa,
        reserva_expirada: reserva_expirada_flag,
        reserva_expira_em,
        reserva_origem,
    }
}

fn limpar_codigo_tecnico(bruto: &str) -> Option<String> {
    let limpo: String = bruto
        .trim()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-'))
        .take(64)
        .collect();
    (!limpo.is_empty()).then_some(limpo)
}

fn limpar_resumo_mcp(bruto: &str) -> Option<String> {
    let limpo: String = bruto
        .chars()
        .filter(|c| !c.is_control())
        .collect::<String>()
        .trim()
        .chars()
        .take(280)
        .collect();
    (!limpo.is_empty()).then_some(limpo)
}

fn normalizar_lease_ms(lease_ms: i64) -> Result<i64, ErroMcp> {
    if !(60 * 1000..=LEASE_MCP_MAX_MS).contains(&lease_ms) {
        return Err(ErroMcp::novo(
            "argumentos_invalidos",
            "Duração da reserva fora do intervalo permitido (60s a 3600s).",
        ));
    }
    Ok(lease_ms)
}

/// Reserva atômica (CAS por `expected_version`) com lease opcional e geração monotônica.
#[allow(clippy::too_many_arguments)]
pub fn reservar_com_lease_em_memoria(
    env: &mut EnvelopeMc,
    task_id: &str,
    titular_id: &str,
    origem: &str,
    expected_version: u64,
    lease_ms: Option<i64>,
    delegacao_bloqueante: bool,
    titular_conectado: bool,
    pausa_global: bool,
    agora: i64,
) -> Result<TarefaTecnica, ErroReserva> {
    let titular = limpar_titular(titular_id)?;
    let origem_limpa = origem.trim();
    let origem_final = if origem_limpa.is_empty() {
        "manual"
    } else {
        origem_limpa
    };

    let idx = env
        .tarefas
        .iter()
        .position(|t| t.task_id == task_id)
        .ok_or_else(|| ErroReserva::NaoEncontrada {
            task_id: task_id.to_string(),
        })?;

    let atual = env.tarefas[idx].version;
    if atual != expected_version {
        return Err(ErroReserva::VersionMismatch {
            esperada: expected_version,
            atual,
        });
    }

    let dono = RegrasDono {
        pausa_global,
        ..RegrasDono::default()
    };
    let proj_ref = env
        .projetos
        .iter()
        .find(|p| p.repo.eq_ignore_ascii_case(&env.tarefas[idx].project_repo));
    if let Err(err) = avaliar_precedencia(
        &dono,
        proj_ref,
        None,
        &env.tarefas[idx],
        Some("reservar"),
        None,
    ) {
        return Err(ErroReserva::Bloqueada { motivo: err.motivo });
    }
    if let Some(motivo) = motivo_bloqueio_efetivo(&env.tarefas[idx], &env.tarefas, pausa_global) {
        return Err(ErroReserva::Bloqueada { motivo });
    }
    if env.tarefas[idx].estado == EstadoTarefa::Concluido {
        return Err(ErroReserva::Bloqueada {
            motivo: "Tarefa já concluída.".into(),
        });
    }

    // Vale também sem reserva: o dono pode ter liberado com o agente ainda escrevendo.
    if delegacao_bloqueante {
        return Err(ErroReserva::Bloqueada {
            motivo: "delegacao_bloqueante".into(),
        });
    }
    if let Some(res) = &env.tarefas[idx].reserva {
        let vencida = reserva_expirada(res, agora);
        if res.titular_id == titular && !vencida {
            return Ok(env.tarefas[idx].clone());
        }
        if !vencida {
            return Err(ErroReserva::JaReservada {
                titular_id: res.titular_id.clone(),
            });
        }
        if res.titular_id != titular && res.origem.eq_ignore_ascii_case("mcp") && titular_conectado
        {
            return Err(ErroReserva::Bloqueada {
                motivo: "titular_conectado".into(),
            });
        }
    }

    let repo = env.tarefas[idx].project_repo.clone();
    let limite = wip_limit_do_projeto(env, &repo);
    let em_andamento = ativas_no_projeto(env, &repo, task_id, agora);
    if em_andamento >= limite {
        return Err(ErroReserva::WipExcedido {
            limite,
            atual: em_andamento,
        });
    }

    let nova_versao = env.tarefas[idx].version.saturating_add(1);
    let tarefa = &mut env.tarefas[idx];
    let base_geracao = tarefa
        .geracao_reserva_atual
        .max(tarefa.reserva.as_ref().map(|r| r.geracao).unwrap_or(0));
    let nova_geracao = base_geracao.saturating_add(1);
    tarefa.geracao_reserva_atual = nova_geracao;
    tarefa.reserva = Some(Reserva {
        titular_id: titular,
        origem: origem_final.to_string(),
        reservado_em: agora,
        version_reserva: nova_versao,
        expira_em: lease_ms.map(|ms| agora.saturating_add(ms)),
        geracao: nova_geracao,
    });
    tarefa.version = nova_versao;
    tarefa.updated_at = agora;
    let out = tarefa.clone();
    env.updated_at = agora;
    Ok(out)
}

/// Reserva atômica (compare-and-swap por `expected_version`) dentro de um envelope já travado.
pub fn reservar_em_memoria(
    env: &mut EnvelopeMc,
    task_id: &str,
    titular_id: &str,
    origem: &str,
    expected_version: u64,
    pausa_global: bool,
    agora: i64,
) -> Result<TarefaTecnica, ErroReserva> {
    reservar_com_lease_em_memoria(
        env,
        task_id,
        titular_id,
        origem,
        expected_version,
        None,
        false,
        false,
        pausa_global,
        agora,
    )
}

/// Liberação atômica (compare-and-swap por `expected_version`).
pub fn liberar_em_memoria(
    env: &mut EnvelopeMc,
    task_id: &str,
    titular_id: &str,
    expected_version: u64,
    forcar: bool,
    agora: i64,
) -> Result<TarefaTecnica, ErroReserva> {
    let idx = env
        .tarefas
        .iter()
        .position(|t| t.task_id == task_id)
        .ok_or_else(|| ErroReserva::NaoEncontrada {
            task_id: task_id.to_string(),
        })?;

    let atual = env.tarefas[idx].version;
    if atual != expected_version {
        return Err(ErroReserva::VersionMismatch {
            esperada: expected_version,
            atual,
        });
    }

    if let Some(res) = &env.tarefas[idx].reserva {
        if !forcar && res.titular_id != titular_id.trim() {
            return Err(ErroReserva::NaoTitular {
                titular_id: res.titular_id.clone(),
            });
        }
    }

    let tarefa = &mut env.tarefas[idx];
    tarefa.reserva = None;
    tarefa.version = tarefa.version.saturating_add(1);
    tarefa.updated_at = agora;
    let out = tarefa.clone();
    env.updated_at = agora;
    Ok(out)
}

/// Dispensa manualmente uma dependência cancelada, registrando o motivo e subindo `version`.
pub fn dispensar_dependencia_em_memoria(
    env: &mut EnvelopeMc,
    task_id: &str,
    dep_id: &str,
    motivo: &str,
    expected_version: u64,
    agora: i64,
) -> Result<TarefaTecnica, String> {
    let motivo_limpo = motivo.trim();
    if motivo_limpo.is_empty() {
        return Err("Informe o motivo da dispensa manual.".into());
    }
    let idx = env
        .tarefas
        .iter()
        .position(|t| t.task_id == task_id)
        .ok_or_else(|| format!("Tarefa \"{task_id}\" não encontrada."))?;
    let atual = env.tarefas[idx].version;
    if atual != expected_version {
        return Err(format!(
            "Versão desatualizada (esperada {expected_version}, atual {atual})."
        ));
    }
    let Some(dep) = env.tarefas[idx]
        .dependencias
        .iter_mut()
        .find(|d| d.task_id == dep_id)
    else {
        return Err(format!("Dependência \"{dep_id}\" não encontrada."));
    };
    dep.modo = ModoDependencia::Dispensado;
    dep.motivo_dispensa = Some(motivo_limpo.to_string());
    let tarefa = &mut env.tarefas[idx];
    tarefa.version = tarefa.version.saturating_add(1);
    tarefa.updated_at = agora;
    let out = tarefa.clone();
    env.updated_at = agora;
    Ok(out)
}

pub fn dir() -> PathBuf {
    crate::platform::config_dir().join("mission-control")
}

fn backup_path(dir: &Path, versao: u32) -> PathBuf {
    dir.join(format!("mission-control-tarefas.v{versao}.bak.json"))
}

/// Grava cópia de segurança versionada antes de subir `schema_version`.
pub fn backup_versionado(dir: &Path, versao: u32, bytes: &[u8]) -> Result<PathBuf, String> {
    let path = backup_path(dir, versao);
    write_atomic(&path, bytes)?;
    Ok(path)
}

/// Leitura tolerante do arquivo técnico.
/// Arquivo ausente → envelope vazio v1.
/// Arquivo corrompido → nunca apaga nem sobrescreve; devolve `corrompido = true`.
pub fn carregar_de(dir: &Path) -> LeituraMc {
    let path = dir.join(ARQUIVO);
    let Ok(bytes) = std::fs::read(&path) else {
        return LeituraMc {
            envelope: EnvelopeMc::default(),
            corrompido: false,
            versao_lida: None,
        };
    };
    match serde_json::from_slice::<EnvelopeMc>(&bytes) {
        Ok(mut env) => {
            let versao_lida = Some(env.schema_version);
            for p in &mut env.projetos {
                p.wip_limit = clamp_wip(p.wip_limit);
            }
            if env.schema_version == 0 {
                env.schema_version = SCHEMA_VERSION;
            }
            LeituraMc {
                envelope: env,
                corrompido: false,
                versao_lida,
            }
        }
        Err(_) => LeituraMc {
            envelope: EnvelopeMc::default(),
            corrompido: true,
            versao_lida: None,
        },
    }
}

/// Salva atomicamente; se o arquivo existente tiver `schema_version` menor, faz backup antes.
pub fn salvar_em(dir: &Path, env: &EnvelopeMc) -> Result<(), String> {
    let path = dir.join(ARQUIVO);
    if let Ok(antigos) = std::fs::read(&path) {
        if let Ok(val) = serde_json::from_slice::<serde_json::Value>(&antigos) {
            if let Some(v) = val.get("schema_version").and_then(|v| v.as_u64()) {
                let v32 = v as u32;
                if v32 < env.schema_version {
                    backup_versionado(dir, v32, &antigos)?;
                }
            }
        }
    }
    let bytes = serde_json::to_vec_pretty(env).map_err(|e| e.to_string())?;
    write_atomic(&path, &bytes)
}

/// Repositório com `Mutex` para serializar disputa concorrente + CAS + gravação atômica.
pub struct StoreMc {
    dir: PathBuf,
    estado: Mutex<EnvelopeMc>,
    corrompido: Mutex<bool>,
}

impl StoreMc {
    pub fn abrir(dir: PathBuf) -> Self {
        let leitura = carregar_de(&dir);
        Self {
            dir,
            estado: Mutex::new(leitura.envelope),
            corrompido: Mutex::new(leitura.corrompido),
        }
    }

    pub fn corrompido(&self) -> bool {
        *self
            .corrompido
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    pub fn visao(&self, pausa_global: bool) -> VisaoMc {
        let env = self.estado.lock().unwrap_or_else(PoisonError::into_inner);
        let bloqueios: HashMap<String, String> = env
            .tarefas
            .iter()
            .filter_map(|t| {
                motivo_bloqueio_efetivo(t, &env.tarefas, pausa_global)
                    .map(|m| (t.task_id.clone(), m))
            })
            .collect();
        let gates: HashMap<String, ResultadoGate> = env
            .tarefas
            .iter()
            .map(|t| (t.task_id.clone(), avaliar_gate(t)))
            .collect();
        VisaoMc {
            schema_version: env.schema_version,
            updated_at: env.updated_at,
            corrompido: self.corrompido(),
            pausa_global,
            projetos: env.projetos.clone(),
            tarefas: env.tarefas.clone(),
            bloqueios,
            gates,
            delegacoes_corrompidas: false,
        }
    }

    #[cfg(test)]
    pub fn salvar_projeto(&self, regra: ProjetoRegra, agora: i64) -> Result<ProjetoRegra, String> {
        self.salvar_projeto_preservando_campos(
            regra,
            CamposProjetoInformados {
                mcp_habilitado: true,
                fila_habilitada: true,
                fila_pausada: true,
                fila_limite: true,
                agente_preferido: true,
            },
            agora,
        )
    }

    #[cfg(test)]
    pub fn salvar_projeto_preservando(
        &self,
        regra: ProjetoRegra,
        mcp_informado: bool,
        agora: i64,
    ) -> Result<ProjetoRegra, String> {
        self.salvar_projeto_preservando_campos(
            regra,
            CamposProjetoInformados {
                mcp_habilitado: mcp_informado,
                ..CamposProjetoInformados::default()
            },
            agora,
        )
    }

    pub fn salvar_projeto_preservando_campos(
        &self,
        mut regra: ProjetoRegra,
        informados: CamposProjetoInformados,
        agora: i64,
    ) -> Result<ProjetoRegra, String> {
        if self.corrompido() {
            return Err("Arquivo técnico corrompido: nada foi sobrescrito.".into());
        }
        regra.repo = limpar_repo(&regra.repo)?;
        regra.wip_limit = clamp_wip(regra.wip_limit);
        regra.fila_limite = regra.fila_limite.map(clamp_wip);
        let mut env = self.estado.lock().unwrap_or_else(PoisonError::into_inner);
        let mut candidato = env.clone();
        // Piloto: mantém o projeto existente atualizado ou adiciona se for o primeiro / explícito.
        if let Some(pos) = candidato
            .projetos
            .iter()
            .position(|p| p.repo.eq_ignore_ascii_case(&regra.repo))
        {
            let atual = &candidato.projetos[pos];
            if !informados.mcp_habilitado {
                regra.mcp_habilitado = atual.mcp_habilitado;
            }
            if !informados.fila_habilitada {
                regra.fila_habilitada = atual.fila_habilitada;
            }
            if !informados.fila_pausada {
                regra.fila_pausada = atual.fila_pausada;
            }
            if !informados.fila_limite {
                regra.fila_limite = atual.fila_limite;
            }
            if !informados.agente_preferido {
                regra.agente_preferido = atual.agente_preferido;
            }
            candidato.projetos[pos] = regra.clone();
        } else {
            if !informados.mcp_habilitado {
                regra.mcp_habilitado = false;
            }
            if !informados.fila_habilitada {
                regra.fila_habilitada = false;
            }
            if !informados.fila_pausada {
                regra.fila_pausada = false;
            }
            if !informados.fila_limite {
                regra.fila_limite = None;
            }
            if !informados.agente_preferido {
                regra.agente_preferido = None;
            }
            candidato.projetos.push(regra.clone());
        }
        candidato.updated_at = agora;
        salvar_em(&self.dir, &candidato)?;
        *env = candidato;
        Ok(regra)
    }

    pub(crate) fn envelope(&self) -> EnvelopeMc {
        self.estado
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    pub fn salvar_config_fila(
        &self,
        repo: &str,
        habilitada: bool,
        pausada: bool,
        limite: Option<u32>,
        preferido: Option<AgentePermitido>,
        agora: i64,
    ) -> Result<ProjetoRegra, String> {
        if self.corrompido() {
            return Err("Arquivo técnico corrompido: nada foi sobrescrito.".into());
        }
        let repo_limpo = limpar_repo(repo)?;
        let limite_norm = limite.map(clamp_wip);
        let mut env = self.estado.lock().unwrap_or_else(PoisonError::into_inner);
        let salvo = if let Some(pos) = env
            .projetos
            .iter()
            .position(|p| p.repo.eq_ignore_ascii_case(&repo_limpo))
        {
            env.projetos[pos].fila_habilitada = habilitada;
            env.projetos[pos].fila_pausada = pausada;
            env.projetos[pos].fila_limite = limite_norm;
            env.projetos[pos].agente_preferido = preferido;
            env.projetos[pos].clone()
        } else {
            let novo = ProjetoRegra {
                repo: repo_limpo,
                fila_habilitada: habilitada,
                fila_pausada: pausada,
                fila_limite: limite_norm,
                agente_preferido: preferido,
                ..ProjetoRegra::default()
            };
            env.projetos.push(novo.clone());
            novo
        };
        env.updated_at = agora;
        salvar_em(&self.dir, &env)?;
        Ok(salvo)
    }

    pub fn salvar_tarefa(
        &self,
        mut tarefa: TarefaTecnica,
        expected_version: Option<u64>,
        agora: i64,
    ) -> Result<TarefaTecnica, String> {
        if self.corrompido() {
            return Err("Arquivo técnico corrompido: nada foi sobrescrito.".into());
        }
        let id = tarefa.task_id.trim().to_string();
        if id.is_empty() {
            return Err("task_id obrigatório.".into());
        }
        tarefa.task_id = id;
        tarefa.project_repo = limpar_repo(&tarefa.project_repo)?;
        // Normaliza e deduplica IDs de dependência mantendo a primeira ocorrência.
        let mut vistos = HashSet::new();
        tarefa.dependencias.retain_mut(|d| {
            let trimmed = d.task_id.trim();
            if trimmed.is_empty() {
                return false;
            }
            if trimmed.len() != d.task_id.len() {
                d.task_id = trimmed.to_string();
            }
            vistos.insert(d.task_id.clone())
        });

        let mut env = self.estado.lock().unwrap_or_else(PoisonError::into_inner);
        let mut candidato = env.clone();
        if let Some(pos) = candidato
            .tarefas
            .iter()
            .position(|t| t.task_id == tarefa.task_id)
        {
            let atual = candidato.tarefas[pos].version;
            let Some(esp) = expected_version else {
                return Err(format!(
                    "Versão esperada obrigatória para atualizar \"{}\" (atual {atual}).",
                    tarefa.task_id
                ));
            };
            if esp != atual {
                return Err(format!(
                    "Versão desatualizada (esperada {esp}, atual {atual})."
                ));
            }
            let existente = &candidato.tarefas[pos];
            tarefa.created_at = existente.created_at;
            tarefa.updated_at = agora;
            tarefa.version = atual.saturating_add(1);
            // MC06: `salvar_tarefa` nunca aceita sinais/aceite forjados do payload.
            tarefa.evidencias = existente.evidencias.clone();
            if !tarefa
                .project_repo
                .eq_ignore_ascii_case(&existente.project_repo)
            {
                // As provas eram do outro repositório; só a sessão continua valendo.
                tarefa.evidencias = EvidenciasTecnicas {
                    sessao_estado: existente.evidencias.sessao_estado,
                    ..Default::default()
                };
            } else if tarefa.tipo != existente.tipo {
                tarefa.evidencias.aceite_humano = None;
            }
            if tarefa.reserva.is_none() {
                tarefa.reserva = existente.reserva.clone();
            }
            tarefa.geracao_reserva_atual = tarefa
                .geracao_reserva_atual
                .max(existente.geracao_reserva_atual)
                .max(existente.reserva.as_ref().map(|r| r.geracao).unwrap_or(0));
            if tarefa.nota_progresso_mcp.is_none() {
                tarefa.nota_progresso_mcp = existente.nota_progresso_mcp.clone();
            }
            if tarefa.motivo_bloqueio.is_none() {
                tarefa.motivo_bloqueio = existente.motivo_bloqueio.clone();
            }
            // Texto vazio é o pedido explícito do dono para desbloquear.
            if tarefa
                .motivo_bloqueio
                .as_deref()
                .is_some_and(|m| m.trim().is_empty())
            {
                tarefa.motivo_bloqueio = None;
            }
            if tarefa.scope_in.is_empty() && !existente.scope_in.is_empty() {
                tarefa.scope_in = existente.scope_in.clone();
            }
            if tarefa.scope_out.is_empty() && !existente.scope_out.is_empty() {
                tarefa.scope_out = existente.scope_out.clone();
            }
            if tarefa.criterios_aceite.is_empty() && !existente.criterios_aceite.is_empty() {
                tarefa.criterios_aceite = existente.criterios_aceite.clone();
            }
            if tarefa.dependencias.is_empty() && !existente.dependencias.is_empty() {
                tarefa.dependencias = existente.dependencias.clone();
            }
            if tarefa.versao_criterio == 0 {
                tarefa.versao_criterio = existente.versao_criterio;
            }
            if tarefa.estado == EstadoTarefa::Concluido {
                let gate = avaliar_gate(&tarefa);
                if !gate.pode_concluir {
                    return Err(erro_gate(&gate));
                }
            }
            candidato.tarefas[pos] = tarefa.clone();
        } else {
            if let Some(esp) = expected_version {
                return Err(format!(
                    "Tarefa \"{}\" não encontrada para atualizar (versão esperada {esp}).",
                    tarefa.task_id
                ));
            }
            // MC06: tarefa nova começa sempre com evidências vazias; payload não forja aceite.
            tarefa.evidencias = EvidenciasTecnicas::default();
            if tarefa.estado == EstadoTarefa::Concluido {
                let gate = avaliar_gate(&tarefa);
                return Err(erro_gate(&gate));
            }
            tarefa.created_at = agora;
            tarefa.updated_at = agora;
            tarefa.version = 1;
            candidato.tarefas.push(tarefa.clone());
        }
        validar_grafo(&candidato.tarefas).map_err(|e| e.to_string())?;
        candidato.updated_at = agora;
        salvar_em(&self.dir, &candidato)?;
        *env = candidato;
        Ok(tarefa)
    }

    pub fn reservar(
        &self,
        task_id: &str,
        titular_id: &str,
        origem: &str,
        expected_version: u64,
        pausa_global: bool,
        agora: i64,
    ) -> Result<TarefaTecnica, ErroReserva> {
        if self.corrompido() {
            return Err(ErroReserva::Persistencia {
                erro: "Arquivo técnico corrompido: nada foi sobrescrito.".into(),
            });
        }
        let mut env = self.estado.lock().unwrap_or_else(PoisonError::into_inner);
        let mut candidato = env.clone();
        let tarefa = reservar_em_memoria(
            &mut candidato,
            task_id,
            titular_id,
            origem,
            expected_version,
            pausa_global,
            agora,
        )?;
        salvar_em(&self.dir, &candidato).map_err(|erro| ErroReserva::Persistencia { erro })?;
        *env = candidato;
        Ok(tarefa)
    }

    pub fn liberar(
        &self,
        task_id: &str,
        titular_id: &str,
        expected_version: u64,
        forcar: bool,
        agora: i64,
    ) -> Result<TarefaTecnica, ErroReserva> {
        if self.corrompido() {
            return Err(ErroReserva::Persistencia {
                erro: "Arquivo técnico corrompido: nada foi sobrescrito.".into(),
            });
        }
        let mut env = self.estado.lock().unwrap_or_else(PoisonError::into_inner);
        let mut candidato = env.clone();
        let tarefa = liberar_em_memoria(
            &mut candidato,
            task_id,
            titular_id,
            expected_version,
            forcar,
            agora,
        )?;
        salvar_em(&self.dir, &candidato).map_err(|erro| ErroReserva::Persistencia { erro })?;
        *env = candidato;
        Ok(tarefa)
    }

    pub fn dispensar_dependencia(
        &self,
        task_id: &str,
        dep_id: &str,
        motivo: &str,
        expected_version: u64,
        agora: i64,
    ) -> Result<TarefaTecnica, String> {
        if self.corrompido() {
            return Err("Arquivo técnico corrompido: nada foi sobrescrito.".into());
        }
        let mut env = self.estado.lock().unwrap_or_else(PoisonError::into_inner);
        let mut candidato = env.clone();
        let tarefa = dispensar_dependencia_em_memoria(
            &mut candidato,
            task_id,
            dep_id,
            motivo,
            expected_version,
            agora,
        )?;
        salvar_em(&self.dir, &candidato)?;
        *env = candidato;
        Ok(tarefa)
    }

    fn mutar_com_cas(
        &self,
        task_id: &str,
        expected_version: u64,
        agora: i64,
        f: impl FnOnce(&mut TarefaTecnica) -> Result<(), String>,
    ) -> Result<TarefaTecnica, String> {
        if self.corrompido() {
            return Err("Arquivo técnico corrompido: nada foi sobrescrito.".into());
        }
        let mut env = self.estado.lock().unwrap_or_else(PoisonError::into_inner);
        let mut candidato = env.clone();
        let idx = candidato
            .tarefas
            .iter()
            .position(|t| t.task_id == task_id)
            .ok_or_else(|| format!("Tarefa \"{task_id}\" não encontrada."))?;
        let atual = candidato.tarefas[idx].version;
        if atual != expected_version {
            return Err(format!(
                "Versão desatualizada (esperada {expected_version}, atual {atual})."
            ));
        }
        f(&mut candidato.tarefas[idx])?;
        let tarefa = &mut candidato.tarefas[idx];
        // Prova que caiu depois da conclusão devolve a tarefa para revisão.
        if tarefa.estado == EstadoTarefa::Concluido && !avaliar_gate(tarefa).pode_concluir {
            tarefa.estado = EstadoTarefa::Revisao;
        }
        tarefa.version = tarefa.version.saturating_add(1);
        tarefa.updated_at = agora;
        let out = tarefa.clone();
        candidato.updated_at = agora;
        salvar_em(&self.dir, &candidato)?;
        *env = candidato;
        Ok(out)
    }

    pub fn marcar_revisao(
        &self,
        task_id: &str,
        estado: RevisaoEstado,
        expected_version: u64,
        agora: i64,
    ) -> Result<TarefaTecnica, String> {
        self.mutar_com_cas(task_id, expected_version, agora, |t| {
            t.evidencias.revisao_estado = estado;
            if estado != RevisaoEstado::Revisado {
                t.evidencias.aceite_humano = None;
            }
            Ok(())
        })
    }

    pub fn marcar_testes_locais(
        &self,
        task_id: &str,
        estado: TestesLocaisEstado,
        expected_version: u64,
        agora: i64,
    ) -> Result<TarefaTecnica, String> {
        self.mutar_com_cas(task_id, expected_version, agora, |t| {
            t.evidencias.testes_locais = estado;
            if estado != TestesLocaisEstado::Passou {
                t.evidencias.aceite_humano = None;
            }
            Ok(())
        })
    }

    pub fn aprovar_aceite(
        &self,
        task_id: &str,
        motivo: &str,
        expected_version: u64,
        agora: i64,
    ) -> Result<TarefaTecnica, String> {
        let motivo_limpo = motivo.trim();
        if motivo_limpo.is_empty() {
            return Err("Informe o motivo do aceite humano.".into());
        }
        self.mutar_com_cas(task_id, expected_version, agora, |t| {
            let head_sha = t
                .evidencias
                .pr_ref
                .as_ref()
                .and_then(|p| p.head_sha.clone());
            t.evidencias.aceite_humano = Some(AceiteHumano {
                aprovado_em: agora,
                motivo: motivo_limpo.to_string(),
                head_sha,
            });
            Ok(())
        })
    }

    pub fn reabrir_aceite(
        &self,
        task_id: &str,
        expected_version: u64,
        agora: i64,
    ) -> Result<TarefaTecnica, String> {
        self.mutar_com_cas(task_id, expected_version, agora, |t| {
            t.evidencias.aceite_humano = None;
            if t.estado == EstadoTarefa::Concluido {
                t.estado = EstadoTarefa::Revisao;
            }
            Ok(())
        })
    }

    pub fn marcar_release(
        &self,
        task_id: &str,
        validada: bool,
        expected_version: u64,
        agora: i64,
    ) -> Result<TarefaTecnica, String> {
        self.mutar_com_cas(task_id, expected_version, agora, |t| {
            t.evidencias.release_validada = validada;
            Ok(())
        })
    }

    pub fn marcar_teste_real(
        &self,
        task_id: &str,
        validado: bool,
        expected_version: u64,
        agora: i64,
    ) -> Result<TarefaTecnica, String> {
        self.mutar_com_cas(task_id, expected_version, agora, |t| {
            t.evidencias.teste_real_validado = validado;
            Ok(())
        })
    }

    pub fn vincular_pr_lida(
        &self,
        task_id: &str,
        repo: &str,
        pr: &PrTriagem,
        expected_version: u64,
        lido_em: u64,
        agora: i64,
    ) -> Result<TarefaTecnica, String> {
        let repo_limpo = limpar_repo(repo)?;
        self.mutar_com_cas(task_id, expected_version, agora, |t| {
            if !t.project_repo.eq_ignore_ascii_case(&repo_limpo) {
                return Err(format!(
                    "A PR pertence a \"{repo_limpo}\", mas a tarefa é de \"{}\".",
                    t.project_repo
                ));
            }
            aplicar_leitura_pr_em_memoria(t, &repo_limpo, pr, lido_em);
            Ok(())
        })
    }

    pub fn concluir(
        &self,
        task_id: &str,
        expected_version: u64,
        agora: i64,
    ) -> Result<TarefaTecnica, String> {
        self.mutar_com_cas(task_id, expected_version, agora, |t| {
            let gate = avaliar_gate(t);
            if !gate.pode_concluir {
                return Err(erro_gate(&gate));
            }
            t.estado = EstadoTarefa::Concluido;
            Ok(())
        })
    }

    /// MC06: fim de sessão vindo de `delegar_quadro::encerrar` com `task_id` técnico.
    /// Atualiza apenas `sessao_estado` e move para `Revisao` (nunca para `Concluido`).
    pub fn registrar_fim_sessao(&self, task_id: &str, fim_certo: bool, agora: i64) -> bool {
        if self.corrompido() {
            return false;
        }
        let mut env = self.estado.lock().unwrap_or_else(PoisonError::into_inner);
        let mut candidato = env.clone();
        let Some(tarefa) = candidato.tarefas.iter_mut().find(|t| t.task_id == task_id) else {
            return false;
        };
        tarefa.evidencias.sessao_estado = if fim_certo {
            SessaoEstado::Encerrada
        } else {
            SessaoEstado::Incerta
        };
        if !matches!(
            tarefa.estado,
            EstadoTarefa::Concluido | EstadoTarefa::Cancelado
        ) {
            tarefa.estado = EstadoTarefa::Revisao;
        }
        tarefa.version = tarefa.version.saturating_add(1);
        tarefa.updated_at = agora;
        candidato.updated_at = agora;
        if salvar_em(&self.dir, &candidato).is_err() {
            return false;
        }
        *env = candidato;
        true
    }

    fn repo_mcp_habilitado(env: &EnvelopeMc, repo: &str) -> bool {
        env.projetos
            .iter()
            .any(|p| p.repo.eq_ignore_ascii_case(repo) && p.mcp_habilitado)
    }

    fn validar_tarefa_mcp(env: &EnvelopeMc, task_id: &str) -> Result<usize, ErroMcp> {
        let Some(idx) = env.tarefas.iter().position(|t| t.task_id == task_id) else {
            return Err(ErroMcp::tarefa_nao_encontrada());
        };
        let tarefa = &env.tarefas[idx];
        if tarefa.human_only || !Self::repo_mcp_habilitado(env, &tarefa.project_repo) {
            return Err(ErroMcp::tarefa_nao_encontrada());
        }
        Ok(idx)
    }

    fn validar_posse_mcp(
        tarefa: &TarefaTecnica,
        titular_id: &str,
        geracao: u64,
        expected_version: u64,
        agora: i64,
    ) -> Result<(), ErroMcp> {
        if tarefa.version != expected_version {
            return Err(ErroMcp::novo(
                "version_mismatch",
                format!(
                    "Versão desatualizada (esperada {expected_version}, atual {}).",
                    tarefa.version
                ),
            ));
        }
        let Some(res) = &tarefa.reserva else {
            return Err(ErroMcp::novo(
                "geracao_invalida",
                "Não há reserva ativa compatível com a geração informada.",
            ));
        };
        if res.titular_id != titular_id {
            if res.geracao != geracao {
                return Err(ErroMcp::novo(
                    "geracao_invalida",
                    "Geração da reserva inválida (escritor antigo).",
                ));
            }
            return Err(ErroMcp::novo(
                "nao_titular",
                "A reserva atual pertence a outra sessão.",
            ));
        }
        if res.geracao != geracao {
            return Err(ErroMcp::novo(
                "geracao_invalida",
                "Geração da reserva inválida (escritor antigo).",
            ));
        }
        if reserva_expirada(res, agora) {
            return Err(ErroMcp::novo(
                "geracao_invalida",
                "Reserva vencida; reserve novamente antes de operar.",
            ));
        }
        Ok(())
    }

    pub fn listar_tarefas_mcp(
        &self,
        repo: Option<&str>,
        estado: Option<EstadoTarefa>,
        limite: usize,
        pausa_global: bool,
        agora: i64,
    ) -> Result<Vec<TarefaResumoMcp>, ErroMcp> {
        if self.corrompido() {
            return Err(ErroMcp::novo("persistencia", "Arquivo técnico corrompido."));
        }
        let env = self.estado.lock().unwrap_or_else(PoisonError::into_inner);
        let repo_filtro = repo.map(str::trim).filter(|s| !s.is_empty());
        if let Some(r) = repo_filtro {
            if !Self::repo_mcp_habilitado(&env, r) {
                return Err(ErroMcp::novo(
                    "projeto_nao_autorizado",
                    "Projeto não liberado para MCP.",
                ));
            }
        }
        let max_itens = limite.clamp(1, 50);
        let out = env
            .tarefas
            .iter()
            .filter(|t| {
                !t.human_only
                    && Self::repo_mcp_habilitado(&env, &t.project_repo)
                    && repo_filtro.is_none_or(|r| t.project_repo.eq_ignore_ascii_case(r))
                    && estado.is_none_or(|e| t.estado == e)
                    && !matches!(
                        t.estado,
                        EstadoTarefa::Adiado | EstadoTarefa::Concluido | EstadoTarefa::Cancelado
                    )
            })
            .take(max_itens)
            .map(|t| resumo_mcp(t, &env.tarefas, pausa_global, agora))
            .collect();
        Ok(out)
    }

    pub fn ler_tarefa_mcp(
        &self,
        task_id: &str,
        pausa_global: bool,
        agora: i64,
    ) -> Result<TarefaDetalheMcp, ErroMcp> {
        if self.corrompido() {
            return Err(ErroMcp::novo("persistencia", "Arquivo técnico corrompido."));
        }
        let env = self.estado.lock().unwrap_or_else(PoisonError::into_inner);
        let idx = Self::validar_tarefa_mcp(&env, task_id)?;
        let tarefa = &env.tarefas[idx];
        let bloqueio_codigo = bloqueio_codigo_mcp(tarefa, &env.tarefas, pausa_global);
        Ok(TarefaDetalheMcp {
            task_id: tarefa.task_id.clone(),
            project_repo: tarefa.project_repo.clone(),
            tipo: tarefa.tipo,
            estado: tarefa.estado,
            objective: tarefa.objective.clone(),
            scope_in: tarefa.scope_in.clone(),
            scope_out: tarefa.scope_out.clone(),
            criterios_aceite: tarefa
                .criterios_aceite
                .iter()
                .map(|c| CriterioAceiteMcp {
                    id: c.id.clone(),
                    texto: c.texto.clone(),
                    exigido: c.exigido,
                })
                .collect(),
            dependencias: tarefa
                .dependencias
                .iter()
                .map(|d| DependenciaMcp {
                    task_id: Self::validar_tarefa_mcp(&env, &d.task_id)
                        .is_ok()
                        .then(|| d.task_id.clone()),
                    satisfeita: dependencia_satisfeita(d, &env.tarefas),
                })
                .collect(),
            version: tarefa.version,
            bloqueada: bloqueio_codigo.is_some(),
            bloqueio_codigo,
            reserva: tarefa.reserva.as_ref().map(|r| reserva_publica(r, agora)),
        })
    }

    #[cfg(test)]
    pub fn titular_da_reserva(&self, task_id: &str) -> Option<String> {
        let env = self.estado.lock().unwrap_or_else(PoisonError::into_inner);
        env.tarefas
            .iter()
            .find(|t| t.task_id == task_id)
            .and_then(|t| t.reserva.as_ref())
            .map(|r| r.titular_id.clone())
    }

    #[allow(clippy::too_many_arguments)]
    pub fn reservar_mcp(
        &self,
        task_id: &str,
        titular_id: &str,
        expected_version: u64,
        lease_ms: i64,
        delegacao_bloqueante: bool,
        titular_conectado: impl Fn(&str) -> bool,
        pausa_global: bool,
        agora: i64,
    ) -> Result<(ReservaPublicaMcp, u64), ErroMcp> {
        if self.corrompido() {
            return Err(ErroMcp::novo("persistencia", "Arquivo técnico corrompido."));
        }
        if pausa_global {
            return Err(ErroMcp::novo(
                "pausa_global",
                "Pausa global ativa: escrita bloqueada.",
            ));
        }
        let lease = normalizar_lease_ms(lease_ms)?;
        let mut env = self.estado.lock().unwrap_or_else(PoisonError::into_inner);
        let idx = Self::validar_tarefa_mcp(&env, task_id)?;
        if matches!(
            env.tarefas[idx].estado,
            EstadoTarefa::Adiado | EstadoTarefa::Concluido | EstadoTarefa::Cancelado
        ) {
            return Err(ErroMcp::novo(
                "bloqueada",
                "Tarefa indisponível para reserva neste estado.",
            ));
        }
        let antigo_conectado = env.tarefas[idx].reserva.as_ref().is_some_and(|r| {
            r.origem.eq_ignore_ascii_case("mcp") && titular_conectado(&r.titular_id)
        });
        let mut candidato = env.clone();
        let tarefa = reservar_com_lease_em_memoria(
            &mut candidato,
            task_id,
            titular_id,
            "mcp",
            expected_version,
            Some(lease),
            delegacao_bloqueante,
            antigo_conectado,
            pausa_global,
            agora,
        )
        .map_err(|err| match err {
            ErroReserva::NaoEncontrada { .. } => ErroMcp::tarefa_nao_encontrada(),
            ErroReserva::VersionMismatch { esperada, atual } => ErroMcp::novo(
                "version_mismatch",
                format!("Versão desatualizada (esperada {esperada}, atual {atual})."),
            ),
            ErroReserva::JaReservada { .. } => {
                ErroMcp::novo("ja_reservada", "Tarefa já reservada por outro titular.")
            }
            ErroReserva::WipExcedido { limite, atual } => ErroMcp::novo(
                "wip_excedido",
                format!("Limite WIP do projeto atingido ({atual}/{limite})."),
            ),
            ErroReserva::Bloqueada { motivo } if motivo == "delegacao_bloqueante" => ErroMcp::novo(
                "delegacao_bloqueante",
                "Há delegação ativa ou incerta nesta tarefa.",
            ),
            ErroReserva::Bloqueada { motivo } if motivo == "titular_conectado" => ErroMcp::novo(
                "titular_conectado",
                "A conexão titular da reserva ainda está aberta.",
            ),
            ErroReserva::Bloqueada { .. } => {
                ErroMcp::novo("bloqueada", "Tarefa bloqueada pelas regras atuais.")
            }
            ErroReserva::TitularInvalido | ErroReserva::NaoTitular { .. } => {
                ErroMcp::novo("nao_titular", "Titular inválido.")
            }
            ErroReserva::Persistencia { .. } => {
                ErroMcp::novo("persistencia", "Falha ao gravar reserva.")
            }
        })?;
        salvar_em(&self.dir, &candidato)
            .map_err(|_| ErroMcp::novo("persistencia", "Falha ao gravar reserva."))?;
        *env = candidato;
        let pub_res = tarefa
            .reserva
            .as_ref()
            .map(|r| reserva_publica(r, agora))
            .ok_or_else(|| ErroMcp::novo("persistencia", "Reserva ausente após gravar."))?;
        Ok((pub_res, tarefa.version))
    }

    #[allow(clippy::too_many_arguments)]
    pub fn renovar_mcp(
        &self,
        task_id: &str,
        titular_id: &str,
        geracao: u64,
        expected_version: u64,
        lease_ms: i64,
        pausa_global: bool,
        agora: i64,
    ) -> Result<(ReservaPublicaMcp, u64), ErroMcp> {
        if self.corrompido() {
            return Err(ErroMcp::novo("persistencia", "Arquivo técnico corrompido."));
        }
        if pausa_global {
            return Err(ErroMcp::novo(
                "pausa_global",
                "Pausa global ativa: escrita bloqueada.",
            ));
        }
        let lease = normalizar_lease_ms(lease_ms)?;
        let mut env = self.estado.lock().unwrap_or_else(PoisonError::into_inner);
        let idx = Self::validar_tarefa_mcp(&env, task_id)?;
        Self::validar_posse_mcp(
            &env.tarefas[idx],
            titular_id,
            geracao,
            expected_version,
            agora,
        )?;
        let mut candidato = env.clone();
        let tarefa = &mut candidato.tarefas[idx];
        if let Some(res) = &mut tarefa.reserva {
            res.expira_em = Some(agora.saturating_add(lease));
        }
        tarefa.version = tarefa.version.saturating_add(1);
        tarefa.updated_at = agora;
        let pub_res = tarefa
            .reserva
            .as_ref()
            .map(|r| reserva_publica(r, agora))
            .ok_or_else(|| ErroMcp::novo("persistencia", "Reserva ausente após renovar."))?;
        let version = tarefa.version;
        candidato.updated_at = agora;
        salvar_em(&self.dir, &candidato)
            .map_err(|_| ErroMcp::novo("persistencia", "Falha ao renovar reserva."))?;
        *env = candidato;
        Ok((pub_res, version))
    }

    #[allow(clippy::too_many_arguments)]
    pub fn relatar_progresso_mcp(
        &self,
        task_id: &str,
        titular_id: &str,
        geracao: u64,
        expected_version: u64,
        resumo: &str,
        pausa_global: bool,
        agora: i64,
    ) -> Result<TarefaResumoMcp, ErroMcp> {
        if self.corrompido() {
            return Err(ErroMcp::novo("persistencia", "Arquivo técnico corrompido."));
        }
        if pausa_global {
            return Err(ErroMcp::novo(
                "pausa_global",
                "Pausa global ativa: escrita bloqueada.",
            ));
        }
        let nota = limpar_resumo_mcp(resumo).ok_or_else(|| {
            ErroMcp::novo("argumentos_invalidos", "Resumo de progresso inválido.")
        })?;
        let mut env = self.estado.lock().unwrap_or_else(PoisonError::into_inner);
        let idx = Self::validar_tarefa_mcp(&env, task_id)?;
        Self::validar_posse_mcp(
            &env.tarefas[idx],
            titular_id,
            geracao,
            expected_version,
            agora,
        )?;
        if matches!(
            env.tarefas[idx].estado,
            EstadoTarefa::Adiado | EstadoTarefa::Concluido | EstadoTarefa::Cancelado
        ) {
            return Err(ErroMcp::novo(
                "bloqueada",
                "Tarefa indisponível para atualização neste estado.",
            ));
        }
        let mut candidato = env.clone();
        let tarefa = &mut candidato.tarefas[idx];
        if tarefa.estado == EstadoTarefa::Pronto {
            tarefa.estado = EstadoTarefa::Executando;
        }
        tarefa.nota_progresso_mcp = Some(nota);
        tarefa.version = tarefa.version.saturating_add(1);
        tarefa.updated_at = agora;
        candidato.updated_at = agora;
        salvar_em(&self.dir, &candidato)
            .map_err(|_| ErroMcp::novo("persistencia", "Falha ao registrar progresso."))?;
        let out = resumo_mcp(
            &candidato.tarefas[idx],
            &candidato.tarefas,
            pausa_global,
            agora,
        );
        *env = candidato;
        Ok(out)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn devolver_ou_falhar_mcp(
        &self,
        task_id: &str,
        titular_id: &str,
        geracao: u64,
        expected_version: u64,
        motivo_codigo: Option<&str>,
        falha: bool,
        pausa_global: bool,
        agora: i64,
    ) -> Result<TarefaResumoMcp, ErroMcp> {
        if self.corrompido() {
            return Err(ErroMcp::novo("persistencia", "Arquivo técnico corrompido."));
        }
        if pausa_global {
            return Err(ErroMcp::novo(
                "pausa_global",
                "Pausa global ativa: escrita bloqueada.",
            ));
        }
        let codigo_falha = if falha {
            motivo_codigo
                .and_then(limpar_codigo_tecnico)
                .unwrap_or_else(|| "falha_mcp".into())
        } else {
            String::new()
        };
        let mut env = self.estado.lock().unwrap_or_else(PoisonError::into_inner);
        let idx = Self::validar_tarefa_mcp(&env, task_id)?;
        Self::validar_posse_mcp(
            &env.tarefas[idx],
            titular_id,
            geracao,
            expected_version,
            agora,
        )?;
        if matches!(
            env.tarefas[idx].estado,
            EstadoTarefa::Adiado | EstadoTarefa::Concluido | EstadoTarefa::Cancelado
        ) {
            return Err(ErroMcp::novo(
                "bloqueada",
                "Tarefa indisponível para devolução neste estado.",
            ));
        }
        let mut candidato = env.clone();
        let tarefa = &mut candidato.tarefas[idx];
        // A geração monotônica (`geracao_reserva_atual`) nunca é zerada ao devolver.
        tarefa.reserva = None;
        if falha {
            tarefa.estado = EstadoTarefa::Bloqueado;
            tarefa.motivo_bloqueio = Some(codigo_falha);
        } else {
            tarefa.estado = EstadoTarefa::Pronto;
        }
        tarefa.version = tarefa.version.saturating_add(1);
        tarefa.updated_at = agora;
        candidato.updated_at = agora;
        salvar_em(&self.dir, &candidato)
            .map_err(|_| ErroMcp::novo("persistencia", "Falha ao devolver tarefa."))?;
        let out = resumo_mcp(
            &candidato.tarefas[idx],
            &candidato.tarefas,
            pausa_global,
            agora,
        );
        *env = candidato;
        Ok(out)
    }
}

fn pendencia(
    codigo: &str,
    motivo: impl Into<String>,
    proxima_acao: impl Into<String>,
) -> PendenciaGate {
    PendenciaGate {
        codigo: codigo.to_string(),
        motivo: motivo.into(),
        proxima_acao: proxima_acao.into(),
    }
}

fn erro_gate(gate: &ResultadoGate) -> String {
    let lista = gate
        .pendencias
        .iter()
        .map(|p| p.motivo.as_str())
        .collect::<Vec<_>>()
        .join("; ");
    format!("Conclusão bloqueada pelo gate técnico: {lista}.")
}

fn sha_limpo(sha: Option<&str>) -> Option<&str> {
    sha.map(str::trim).filter(|s| !s.is_empty())
}

/// Atualiza `pr_ref` e `ci_estado` a partir da leitura real do GitHub (`github_triagem`).
/// Troca de `head_sha` invalida o CI anterior e o aceite humano anterior.
/// Nunca altera `release_validada` nem `teste_real_validado`.
pub fn aplicar_leitura_pr_em_memoria(
    tarefa: &mut TarefaTecnica,
    repo: &str,
    pr: &PrTriagem,
    lido_em: u64,
) {
    let sha_anterior = tarefa
        .evidencias
        .pr_ref
        .as_ref()
        .and_then(|p| sha_limpo(p.head_sha.as_deref()))
        .map(str::to_string);
    let estado_anterior = tarefa.evidencias.pr_ref.as_ref().map(|p| p.estado);
    let sha_novo = sha_limpo(pr.head_sha.as_deref()).map(str::to_string);
    let sha_mudou = sha_anterior != sha_novo;

    if sha_mudou {
        // Novo SHA invalida o CI anterior e o aceite humano.
        tarefa.evidencias.ci_estado = None;
        tarefa.evidencias.aceite_humano = None;
    } else if estado_anterior == Some(EstadoPr::Integrada) && pr.estado != EstadoPr::Integrada {
        tarefa.evidencias.aceite_humano = None;
    }

    tarefa.evidencias.pr_ref = Some(PrRef {
        repo: repo.to_string(),
        number: pr.number,
        estado: pr.estado,
        head_sha: sha_novo.clone(),
        url: pr.url.clone(),
        lido_em,
    });

    tarefa.evidencias.ci_estado = sha_novo.map(|sha| CiEvidencia {
        estado: pr.checks,
        head_sha: Some(sha),
        lido_em,
    });
}

fn checar_aceite(tarefa: &TarefaTecnica, pendencias: &mut Vec<PendenciaGate>) {
    let Some(aceite) = &tarefa.evidencias.aceite_humano else {
        pendencias.push(pendencia(
            "aceite_pendente",
            "Aceite humano pendente.",
            "Clique em Aprovar e informe o motivo do aceite.",
        ));
        return;
    };
    if aceite.motivo.trim().is_empty() {
        pendencias.push(pendencia(
            "aceite_sem_motivo",
            "Aceite humano registrado sem motivo.",
            "Reabra e aprove novamente informando o motivo.",
        ));
        return;
    }
    if let Some(pr_sha) = tarefa
        .evidencias
        .pr_ref
        .as_ref()
        .and_then(|p| sha_limpo(p.head_sha.as_deref()))
    {
        if sha_limpo(aceite.head_sha.as_deref()) != Some(pr_sha) {
            pendencias.push(pendencia(
                "aceite_sha_antigo",
                "Aceite humano invalidado porque o SHA da PR mudou.",
                "Revise as mudanças no novo SHA e aprove novamente.",
            ));
        }
    }
}

fn checar_pr_integrada(tarefa: &TarefaTecnica, pendencias: &mut Vec<PendenciaGate>) {
    let Some(pr) = &tarefa.evidencias.pr_ref else {
        pendencias.push(pendencia(
            "pr_ausente",
            "Nenhuma PR vinculada.",
            "Vincule o número da PR do repositório do projeto.",
        ));
        return;
    };
    match pr.estado {
        EstadoPr::Integrada => {}
        EstadoPr::Fechada => pendencias.push(pendencia(
            "pr_fechada_sem_merge",
            "PR fechada sem merge não conclui a tarefa.",
            "Reabra ou vincule a PR integrada correta.",
        )),
        EstadoPr::Rascunho => pendencias.push(pendencia(
            "pr_rascunho",
            "PR ainda está em rascunho.",
            "Aguarde a conclusão e integração da PR no GitHub e atualize a leitura.",
        )),
        EstadoPr::Aberta => pendencias.push(pendencia(
            "pr_aberta",
            "PR ainda está aberta (não integrada).",
            "Aguarde o merge manual no GitHub e atualize a leitura da PR.",
        )),
    }
}

fn checar_ci_sha_atual(tarefa: &TarefaTecnica, pendencias: &mut Vec<PendenciaGate>) {
    let Some(pr_sha) = tarefa
        .evidencias
        .pr_ref
        .as_ref()
        .and_then(|p| sha_limpo(p.head_sha.as_deref()))
    else {
        pendencias.push(pendencia(
            "ci_sem_sha",
            "CI não verificável porque a PR não tem SHA atual conhecido.",
            "Atualize a leitura da PR a partir do GitHub.",
        ));
        return;
    };
    let Some(ci) = &tarefa.evidencias.ci_estado else {
        pendencias.push(pendencia(
            "ci_ausente",
            "Nenhuma leitura de CI registrada para o SHA atual.",
            "Atualize a leitura da PR a partir do GitHub.",
        ));
        return;
    };
    if sha_limpo(ci.head_sha.as_deref()) != Some(pr_sha) {
        pendencias.push(pendencia(
            "ci_sha_antigo",
            "O CI registrado pertence a um SHA antigo da PR.",
            "Atualize a leitura da PR para obter o CI do SHA atual.",
        ));
        return;
    }
    match ci.estado {
        Checks::Verde => {}
        Checks::Vermelho => pendencias.push(pendencia(
            "ci_vermelho",
            "O CI do SHA atual falhou.",
            "Corrija a falha, gere novo commit e atualize a leitura da PR.",
        )),
        Checks::Pendente => pendencias.push(pendencia(
            "ci_pendente",
            "O CI do SHA atual ainda está em execução.",
            "Aguarde a conclusão dos checks e atualize a leitura da PR.",
        )),
        Checks::Nenhum => pendencias.push(pendencia(
            "ci_nenhum",
            "Nenhum check de CI foi executado no SHA atual.",
            "Configure ou execute os checks da PR; sem checks nunca aprova.",
        )),
        Checks::Desconhecido => pendencias.push(pendencia(
            "ci_desconhecido",
            "Estado do CI desconhecido no SHA atual.",
            "Atualize a leitura da PR ou verifique os checks no GitHub.",
        )),
    }
}

/// MC06: função pura que avalia se a tarefa técnica pode ir para `Concluido`.
/// - `Pesquisa` / `Docs`: revisão + aceite humano (sem PR).
/// - `Bug` / `Feature`: testes locais passaram + PR integrada + CI verde no SHA atual + revisão + aceite humano.
///   Release e teste real pendentes vão em `nao_bloqueantes` e NÃO bloqueiam.
/// - `Release`: PR integrada + release validada + aceite humano.
/// - `Validacao`: teste real validado + aceite humano.
pub fn avaliar_gate(tarefa: &TarefaTecnica) -> ResultadoGate {
    let mut pendencias = Vec::new();
    let mut nao_bloqueantes = Vec::new();

    match tarefa.tipo {
        TipoTarefa::Pesquisa | TipoTarefa::Docs => {
            if tarefa.evidencias.revisao_estado != RevisaoEstado::Revisado {
                pendencias.push(pendencia(
                    "revisao_pendente",
                    "Revisão técnica pendente.",
                    "Revise o material e clique em Marcar revisado.",
                ));
            }
            checar_aceite(tarefa, &mut pendencias);
        }
        TipoTarefa::Bug | TipoTarefa::Feature => {
            match tarefa.evidencias.testes_locais {
                TestesLocaisEstado::Passou => {}
                TestesLocaisEstado::Falhou => pendencias.push(pendencia(
                    "testes_locais_falhou",
                    "Os testes locais falharam.",
                    "Corrija a falha e registre testes locais como passaram.",
                )),
                TestesLocaisEstado::Pendente => pendencias.push(pendencia(
                    "testes_locais_pendente",
                    "Testes locais pendentes.",
                    "Execute os testes locais e marque o resultado.",
                )),
            }
            checar_pr_integrada(tarefa, &mut pendencias);
            checar_ci_sha_atual(tarefa, &mut pendencias);
            if tarefa.evidencias.revisao_estado != RevisaoEstado::Revisado {
                pendencias.push(pendencia(
                    "revisao_pendente",
                    "Revisão técnica pendente.",
                    "Revise as mudanças e clique em Marcar revisado.",
                ));
            }
            checar_aceite(tarefa, &mut pendencias);

            if !tarefa.evidencias.release_validada {
                nao_bloqueantes.push(pendencia(
                    "release_pendente",
                    "Release ainda não validada (não bloqueia).",
                    "Valide a release separadamente quando publicada.",
                ));
            }
            if !tarefa.evidencias.teste_real_validado {
                nao_bloqueantes.push(pendencia(
                    "teste_real_pendente",
                    "Teste real ainda não validado (não bloqueia).",
                    "Registre o teste real quando executado pelo dono.",
                ));
            }
        }
        TipoTarefa::Release => {
            checar_pr_integrada(tarefa, &mut pendencias);
            if !tarefa.evidencias.release_validada {
                pendencias.push(pendencia(
                    "release_pendente",
                    "Release ainda não validada.",
                    "Confirme a validação da release.",
                ));
            }
            checar_aceite(tarefa, &mut pendencias);
        }
        TipoTarefa::Validacao => {
            if !tarefa.evidencias.teste_real_validado {
                pendencias.push(pendencia(
                    "teste_real_pendente",
                    "Teste real ainda não validado.",
                    "Execute e confirme o teste real.",
                ));
            }
            checar_aceite(tarefa, &mut pendencias);
        }
    }

    ResultadoGate {
        pode_concluir: pendencias.is_empty(),
        pendencias,
        nao_bloqueantes,
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct VisaoMc {
    pub schema_version: u32,
    pub updated_at: i64,
    pub corrompido: bool,
    pub pausa_global: bool,
    pub projetos: Vec<ProjetoRegra>,
    pub tarefas: Vec<TarefaTecnica>,
    pub bloqueios: HashMap<String, String>,
    pub gates: HashMap<String, ResultadoGate>,
    #[serde(default)]
    pub delegacoes_corrompidas: bool,
}

fn agora_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub(crate) fn store_global() -> &'static StoreMc {
    static STORE: std::sync::OnceLock<StoreMc> = std::sync::OnceLock::new();
    STORE.get_or_init(|| StoreMc::abrir(dir()))
}

#[tauri::command]
pub fn mc_quadro_ler(window: WebviewWindow) -> Result<VisaoMc, String> {
    crate::window_guard::only_hub(&window)?;
    let mut visao = store_global().visao(crate::pausa_global::is_paused());
    visao.delegacoes_corrompidas = crate::mc_delegar::store_global().corrompido();
    Ok(visao)
}

#[derive(Clone, Copy, Debug, Default)]
pub struct CamposProjetoInformados {
    pub mcp_habilitado: bool,
    pub fila_habilitada: bool,
    pub fila_pausada: bool,
    pub fila_limite: bool,
    pub agente_preferido: bool,
}

#[tauri::command]
pub fn mc_quadro_salvar_projeto(
    window: WebviewWindow,
    regra: serde_json::Value,
) -> Result<ProjetoRegra, String> {
    crate::window_guard::only_hub(&window)?;
    let obj = regra.as_object();
    let informados = CamposProjetoInformados {
        mcp_habilitado: obj.is_some_and(|o| o.contains_key("mcp_habilitado")),
        fila_habilitada: obj.is_some_and(|o| o.contains_key("fila_habilitada")),
        fila_pausada: obj.is_some_and(|o| o.contains_key("fila_pausada")),
        fila_limite: obj.is_some_and(|o| o.contains_key("fila_limite")),
        agente_preferido: obj.is_some_and(|o| o.contains_key("agente_preferido")),
    };
    let parsed: ProjetoRegra =
        serde_json::from_value(regra).map_err(|e| format!("Projeto inválido: {e}"))?;
    store_global().salvar_projeto_preservando_campos(parsed, informados, agora_ms())
}

#[tauri::command]
pub fn mc_quadro_salvar_tarefa(
    window: WebviewWindow,
    tarefa: serde_json::Value,
    expected_version: Option<u64>,
) -> Result<TarefaTecnica, String> {
    crate::window_guard::only_hub(&window)?;
    let parsed: TarefaTecnica =
        serde_json::from_value(tarefa).map_err(|e| format!("Tarefa inválida: {e}"))?;
    store_global().salvar_tarefa(parsed, expected_version, agora_ms())
}

#[tauri::command]
pub fn mc_quadro_reservar(
    window: WebviewWindow,
    task_id: String,
    titular_id: String,
    origem: String,
    expected_version: u64,
) -> Result<TarefaTecnica, String> {
    crate::window_guard::only_hub(&window)?;
    store_global()
        .reservar(
            &task_id,
            &titular_id,
            &origem,
            expected_version,
            crate::pausa_global::is_paused(),
            agora_ms(),
        )
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn mc_quadro_liberar(
    window: WebviewWindow,
    task_id: String,
    titular_id: String,
    expected_version: u64,
) -> Result<TarefaTecnica, String> {
    crate::window_guard::only_hub(&window)?;
    store_global()
        .liberar(&task_id, &titular_id, expected_version, true, agora_ms())
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn mc_quadro_dispensar_dep(
    window: WebviewWindow,
    task_id: String,
    dep_id: String,
    motivo: String,
    expected_version: u64,
) -> Result<TarefaTecnica, String> {
    crate::window_guard::only_hub(&window)?;
    store_global().dispensar_dependencia(&task_id, &dep_id, &motivo, expected_version, agora_ms())
}

#[tauri::command]
pub fn mc_quadro_marcar_revisao(
    window: WebviewWindow,
    task_id: String,
    estado: RevisaoEstado,
    expected_version: u64,
) -> Result<TarefaTecnica, String> {
    crate::window_guard::only_hub(&window)?;
    store_global().marcar_revisao(&task_id, estado, expected_version, agora_ms())
}

#[tauri::command]
pub fn mc_quadro_marcar_testes_locais(
    window: WebviewWindow,
    task_id: String,
    estado: TestesLocaisEstado,
    expected_version: u64,
) -> Result<TarefaTecnica, String> {
    crate::window_guard::only_hub(&window)?;
    store_global().marcar_testes_locais(&task_id, estado, expected_version, agora_ms())
}

#[tauri::command]
pub fn mc_quadro_aprovar_aceite(
    window: WebviewWindow,
    task_id: String,
    motivo: String,
    expected_version: u64,
) -> Result<TarefaTecnica, String> {
    crate::window_guard::only_hub(&window)?;
    store_global().aprovar_aceite(&task_id, &motivo, expected_version, agora_ms())
}

#[tauri::command]
pub fn mc_quadro_reabrir_aceite(
    window: WebviewWindow,
    task_id: String,
    expected_version: u64,
) -> Result<TarefaTecnica, String> {
    crate::window_guard::only_hub(&window)?;
    store_global().reabrir_aceite(&task_id, expected_version, agora_ms())
}

#[tauri::command]
pub fn mc_quadro_marcar_release(
    window: WebviewWindow,
    task_id: String,
    validada: bool,
    expected_version: u64,
) -> Result<TarefaTecnica, String> {
    crate::window_guard::only_hub(&window)?;
    store_global().marcar_release(&task_id, validada, expected_version, agora_ms())
}

#[tauri::command]
pub fn mc_quadro_marcar_teste_real(
    window: WebviewWindow,
    task_id: String,
    validado: bool,
    expected_version: u64,
) -> Result<TarefaTecnica, String> {
    crate::window_guard::only_hub(&window)?;
    store_global().marcar_teste_real(&task_id, validado, expected_version, agora_ms())
}

#[tauri::command]
pub async fn mc_quadro_vincular_pr(
    window: WebviewWindow,
    task_id: String,
    pr_number: i64,
    expected_version: u64,
) -> Result<TarefaTecnica, String> {
    crate::window_guard::only_hub(&window)?;
    if pr_number <= 0 {
        return Err("Informe um número de PR válido.".into());
    }
    let repo = {
        let visao = store_global().visao(crate::pausa_global::is_paused());
        let tarefa = visao
            .tarefas
            .into_iter()
            .find(|t| t.task_id == task_id)
            .ok_or_else(|| format!("Tarefa \"{task_id}\" não encontrada."))?;
        tarefa.project_repo
    };
    let triagem = crate::github_triagem::ler_repo_atual(repo.clone()).await?;
    let Some(pr) = triagem.prs.iter().find(|p| p.number == pr_number) else {
        return Err(format!(
            "PR #{pr_number} não encontrada na leitura atual de \"{repo}\"."
        ));
    };
    store_global().vincular_pr_lida(
        &task_id,
        &repo,
        pr,
        expected_version,
        triagem.lido_em,
        agora_ms(),
    )
}

#[tauri::command]
pub fn mc_quadro_concluir(
    window: WebviewWindow,
    task_id: String,
    expected_version: u64,
) -> Result<TarefaTecnica, String> {
    crate::window_guard::only_hub(&window)?;
    store_global().concluir(&task_id, expected_version, agora_ms())
}

/// MC06: nenhuma ação de merge é permitida pelo backend.
#[tauri::command]
pub fn mc_quadro_solicitar_merge(window: WebviewWindow, task_id: String) -> Result<(), String> {
    crate::window_guard::only_hub(&window)?;
    Err(format!(
        "Merge automático ou pelo aplicativo está negado para \"{task_id}\" pelas regras do dono."
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    fn temp_dir(nome: &str) -> PathBuf {
        let p = std::env::temp_dir().join(format!(
            "lumen-mc04-{nome}-{}-{}",
            std::process::id(),
            agora_ms()
        ));
        let _ = std::fs::remove_dir_all(&p);
        std::fs::create_dir_all(&p).unwrap();
        p
    }

    fn tarefa_base(id: &str, repo: &str) -> TarefaTecnica {
        TarefaTecnica {
            task_id: id.into(),
            project_repo: repo.into(),
            tipo: TipoTarefa::Feature,
            estado: EstadoTarefa::Pronto,
            human_only: false,
            objective: "Objetivo sintético".into(),
            scope_in: vec!["mod".into()],
            scope_out: vec!["todo.json".into()],
            versao_criterio: 1,
            criterios_aceite: vec![CriterioAceite {
                id: "c1".into(),
                texto: "Testes passam".into(),
                exigido: true,
            }],
            dependencias: Vec::new(),
            reserva: None,
            geracao_reserva_atual: 0,
            motivo_bloqueio: None,
            nota_progresso_mcp: None,
            evidencias: EvidenciasTecnicas::default(),
            version: 1,
            created_at: 100,
            updated_at: 100,
        }
    }

    #[test]
    fn precedencia_dono_vence_projeto_e_tarefa() {
        let dono = RegrasDono::default();
        let proj = ProjetoRegra {
            repo: "dono/piloto".into(),
            agentes_permitidos: vec![AgentePermitido::Claude],
            wip_limit: 2,
            restricoes: vec!["sem_servidor".into()],
            ..ProjetoRegra::default()
        };
        let t = tarefa_base("t1", "dono/piloto");

        // Projeto ou tarefa não podem liberar ação proibida pelo dono.
        let err =
            avaliar_precedencia(&dono, Some(&proj), None, &t, Some("merge"), None).unwrap_err();
        assert_eq!(err.nivel, NivelPrecedencia::Dono);
        assert_eq!(err.codigo, "acao_proibida_dono");

        // Pausa global bloqueia tudo no nível do dono.
        let dono_pausa = RegrasDono {
            pausa_global: true,
            ..RegrasDono::default()
        };
        let err = avaliar_precedencia(
            &dono_pausa,
            Some(&proj),
            None,
            &t,
            None,
            Some(AgentePermitido::Claude),
        )
        .unwrap_err();
        assert_eq!(err.nivel, NivelPrecedencia::Dono);
        assert_eq!(err.codigo, "pausa_global");

        // Tarefa não pode escolher agente fora dos permitidos pelo projeto.
        let err = avaliar_precedencia(
            &dono,
            Some(&proj),
            None,
            &t,
            None,
            Some(AgentePermitido::Codex),
        )
        .unwrap_err();
        assert_eq!(err.nivel, NivelPrecedencia::Projeto);
        assert_eq!(err.codigo, "agente_nao_permitido");

        // Nível tarefa recusa item listado em `scope_out`.
        let err = avaliar_precedencia(
            &dono,
            Some(&proj),
            None,
            &t,
            Some("todo.json"),
            Some(AgentePermitido::Claude),
        )
        .unwrap_err();
        assert_eq!(err.nivel, NivelPrecedencia::Tarefa);
        assert_eq!(err.codigo, "fora_escopo_tarefa");

        // Caso válido acumula restrições dos três níveis na ordem.
        let ok = avaliar_precedencia(
            &dono,
            Some(&proj),
            None,
            &t,
            Some("reservar"),
            Some(AgentePermitido::Claude),
        )
        .unwrap();
        assert!(ok.iter().any(|r| r == "dono:merge"));
        assert!(ok.iter().any(|r| r == "projeto:sem_servidor"));
        assert!(ok.iter().any(|r| r == "tarefa:fora_escopo:todo.json"));
    }

    #[test]
    fn dag_rejeita_autodependencia_ciclos_e_referencia_inexistente() {
        let mut a = tarefa_base("a", "dono/piloto");
        a.dependencias.push(DependenciaTarefa {
            task_id: "a".into(),
            ..DependenciaTarefa::default()
        });
        assert!(matches!(
            validar_grafo(&[a]),
            Err(ErroGrafo::Autodependencia { .. })
        ));

        let mut a = tarefa_base("a", "dono/piloto");
        a.dependencias.push(DependenciaTarefa {
            task_id: "x".into(),
            ..DependenciaTarefa::default()
        });
        assert!(matches!(
            validar_grafo(&[a]),
            Err(ErroGrafo::ReferenciaInexistente { .. })
        ));

        // Ciclo A -> B -> A
        let mut a = tarefa_base("a", "dono/piloto");
        let mut b = tarefa_base("b", "dono/piloto");
        a.dependencias.push(DependenciaTarefa {
            task_id: "b".into(),
            ..DependenciaTarefa::default()
        });
        b.dependencias.push(DependenciaTarefa {
            task_id: "a".into(),
            ..DependenciaTarefa::default()
        });
        assert!(matches!(
            validar_grafo(&[a, b]),
            Err(ErroGrafo::Ciclo { .. })
        ));

        // Ciclo A -> B -> C -> A
        let mut a = tarefa_base("a", "dono/piloto");
        let mut b = tarefa_base("b", "dono/piloto");
        let mut c = tarefa_base("c", "dono/piloto");
        a.dependencias.push(DependenciaTarefa {
            task_id: "b".into(),
            ..DependenciaTarefa::default()
        });
        b.dependencias.push(DependenciaTarefa {
            task_id: "c".into(),
            ..DependenciaTarefa::default()
        });
        c.dependencias.push(DependenciaTarefa {
            task_id: "a".into(),
            ..DependenciaTarefa::default()
        });
        assert!(matches!(
            validar_grafo(&[a, b, c]),
            Err(ErroGrafo::Ciclo { .. })
        ));
    }

    #[test]
    fn dependencia_cancelada_exige_dispensa_manual() {
        let mut pred = tarefa_base("pred", "dono/piloto");
        pred.estado = EstadoTarefa::Cancelado;
        let mut filha = tarefa_base("filha", "dono/piloto");
        filha.dependencias.push(DependenciaTarefa {
            task_id: "pred".into(),
            ..DependenciaTarefa::default()
        });

        let mut env = EnvelopeMc {
            tarefas: vec![pred, filha],
            ..EnvelopeMc::default()
        };
        let err = reservar_em_memoria(&mut env, "filha", "agente-1", "manual", 1, false, 200)
            .unwrap_err();
        assert!(matches!(err, ErroReserva::Bloqueada { .. }));
        assert!(err.to_string().contains("cancelada sem dispensa manual"));

        // Dispensa manual com motivo incrementa version e libera reserva.
        let atualizada = dispensar_dependencia_em_memoria(
            &mut env,
            "filha",
            "pred",
            "Substituída pelo cartão novo",
            1,
            210,
        )
        .unwrap();
        assert_eq!(atualizada.version, 2);

        let reservada =
            reservar_em_memoria(&mut env, "filha", "agente-1", "manual", 2, false, 220).unwrap();
        assert_eq!(reservada.version, 3);
        assert_eq!(reservada.reserva.unwrap().titular_id, "agente-1");
    }

    #[test]
    fn concorrencia_duas_reservas_so_uma_vence_e_reinicio_preserva() {
        let dir = temp_dir("concorrencia");
        let store = Arc::new(StoreMc::abrir(dir.clone()));
        store
            .salvar_projeto(
                ProjetoRegra {
                    repo: "dono/piloto".into(),
                    wip_limit: 2,
                    ..ProjetoRegra::default()
                },
                100,
            )
            .unwrap();
        store
            .salvar_tarefa(tarefa_base("t-corrida", "dono/piloto"), None, 100)
            .unwrap();

        let s1 = Arc::clone(&store);
        let s2 = Arc::clone(&store);
        let h1 = std::thread::spawn(move || {
            s1.reservar("t-corrida", "agente-a", "manual", 1, false, 200)
        });
        let h2 = std::thread::spawn(move || {
            s2.reservar("t-corrida", "agente-b", "manual", 1, false, 200)
        });

        let r1 = h1.join().unwrap();
        let r2 = h2.join().unwrap();
        let vencedores = [r1.is_ok(), r2.is_ok()].into_iter().filter(|v| *v).count();
        assert_eq!(vencedores, 1, "exatamente uma reserva deve vencer");
        let titular = r1.or(r2).unwrap().reserva.unwrap().titular_id;

        // Reinício: recarregar do disco mantém único titular e version = 2.
        let recarregado = StoreMc::abrir(dir.clone());
        let visao = recarregado.visao(false);
        let t = visao
            .tarefas
            .iter()
            .find(|t| t.task_id == "t-corrida")
            .unwrap();
        assert_eq!(t.version, 2);
        assert_eq!(t.reserva.as_ref().unwrap().titular_id, titular);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn wip_por_projeto_human_only_e_adiado_bloqueiam_reserva() {
        let mut env = EnvelopeMc {
            projetos: vec![ProjetoRegra {
                repo: "dono/piloto".into(),
                wip_limit: 1,
                ..ProjetoRegra::default()
            }],
            tarefas: vec![
                tarefa_base("t1", "dono/piloto"),
                tarefa_base("t2", "dono/piloto"),
                {
                    let mut h = tarefa_base("t-hum", "dono/piloto");
                    h.human_only = true;
                    h
                },
                {
                    let mut a = tarefa_base("t-adiada", "dono/piloto");
                    a.estado = EstadoTarefa::Adiado;
                    a
                },
            ],
            ..EnvelopeMc::default()
        };

        assert!(reservar_em_memoria(&mut env, "t1", "a1", "manual", 1, false, 100).is_ok());
        assert!(matches!(
            reservar_em_memoria(&mut env, "t2", "a2", "manual", 1, false, 101),
            Err(ErroReserva::WipExcedido {
                limite: 1,
                atual: 1
            })
        ));
        assert!(matches!(
            reservar_em_memoria(&mut env, "t-hum", "a2", "manual", 1, false, 102),
            Err(ErroReserva::Bloqueada { .. })
        ));
        assert!(matches!(
            reservar_em_memoria(&mut env, "t-adiada", "a2", "manual", 1, false, 103),
            Err(ErroReserva::Bloqueada { .. })
        ));
    }

    #[test]
    fn arquivo_corrompido_nao_e_apagado_e_backup_versionado_preserva_dados() {
        let dir = temp_dir("corrompido");
        let path = dir.join(ARQUIVO);
        let lixo = "{nao-eh-json";
        std::fs::write(&path, lixo).unwrap();

        let leitura = carregar_de(&dir);
        assert!(leitura.corrompido);
        assert!(leitura.envelope.tarefas.is_empty());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), lixo);

        // Tentativa de salvar via StoreMc não apaga nem sobrescreve o arquivo corrompido.
        let store = StoreMc::abrir(dir.clone());
        assert!(store
            .salvar_tarefa(tarefa_base("t1", "dono/piloto"), None, 100)
            .is_err());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), lixo);

        // Backup versionado antes de subir schema_version (v0 -> v1).
        let antigo = r#"{"schema_version":0,"tarefas":[{"task_id":"antiga","project_repo":"dono/piloto","campo_extra":"ok"}]}"#;
        std::fs::write(&path, antigo).unwrap();
        let leitura_v0 = carregar_de(&dir);
        assert!(!leitura_v0.corrompido);
        assert_eq!(leitura_v0.envelope.tarefas.len(), 1);
        assert_eq!(leitura_v0.envelope.tarefas[0].task_id, "antiga");
        salvar_em(&dir, &leitura_v0.envelope).unwrap();
        assert_eq!(
            std::fs::read_to_string(backup_path(&dir, 0)).unwrap(),
            antigo
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn salvar_tarefa_exige_expected_version_e_preserva_reserva_e_campos() {
        let dir = temp_dir("salvar-cas");
        let store = StoreMc::abrir(dir.clone());
        store
            .salvar_projeto(
                ProjetoRegra {
                    repo: "dono/piloto".into(),
                    wip_limit: 2,
                    ..ProjetoRegra::default()
                },
                100,
            )
            .unwrap();

        let created = store
            .salvar_tarefa(tarefa_base("t-edit", "dono/piloto"), None, 100)
            .unwrap();
        let reserved = store
            .reservar("t-edit", "agente-1", "manual", created.version, false, 110)
            .unwrap();
        assert_eq!(reserved.version, 2);
        assert!(reserved.reserva.is_some());

        // Sem expected_version, recusa sobrescrever.
        let minimal = TarefaTecnica {
            task_id: "t-edit".into(),
            project_repo: "dono/piloto".into(),
            objective: "Objetivo novo".into(),
            ..TarefaTecnica::default()
        };
        assert!(store.salvar_tarefa(minimal.clone(), None, 120).is_err());

        // Com expected_version errada, recusa.
        assert!(store.salvar_tarefa(minimal.clone(), Some(1), 120).is_err());

        // Com expected_version correta, atualiza sem zerar reserva nem campos não editados.
        let updated = store.salvar_tarefa(minimal, Some(2), 120).unwrap();
        assert_eq!(updated.version, 3);
        assert_eq!(updated.objective, "Objetivo novo");
        assert_eq!(
            updated.reserva.as_ref().map(|r| r.titular_id.as_str()),
            Some("agente-1")
        );
        assert_eq!(updated.scope_in, vec!["mod"]);
        assert_eq!(updated.scope_out, vec!["todo.json"]);
        assert_eq!(updated.criterios_aceite.len(), 1);
        assert_eq!(updated.versao_criterio, 1);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn salvar_projeto_nao_muta_memoria_quando_persistencia_falha() {
        let dir = temp_dir("salvar-proj-atomico");
        let store = StoreMc::abrir(dir.clone());
        store
            .salvar_projeto(
                ProjetoRegra {
                    repo: "dono/piloto".into(),
                    wip_limit: 2,
                    ..ProjetoRegra::default()
                },
                100,
            )
            .unwrap();

        // Troca o diretório por um arquivo comum para provocar falha determinística em `salvar_em`.
        std::fs::remove_dir_all(&dir).unwrap();
        std::fs::write(&dir, b"bloqueio").unwrap();

        assert!(store
            .salvar_projeto(
                ProjetoRegra {
                    repo: "dono/piloto".into(),
                    wip_limit: 5,
                    ..ProjetoRegra::default()
                },
                200,
            )
            .is_err());
        assert!(store
            .salvar_projeto(
                ProjetoRegra {
                    repo: "dono/outro".into(),
                    wip_limit: 3,
                    ..ProjetoRegra::default()
                },
                210,
            )
            .is_err());

        let visao = store.visao(false);
        assert_eq!(visao.updated_at, 100);
        assert_eq!(visao.projetos.len(), 1);
        assert_eq!(visao.projetos[0].repo, "dono/piloto");
        assert_eq!(visao.projetos[0].wip_limit, 2);

        let _ = std::fs::remove_file(&dir);
    }

    #[test]
    fn salvar_tarefa_recusa_expected_version_em_insercao() {
        let dir = temp_dir("salvar-insert-cas");
        let store = StoreMc::abrir(dir.clone());

        let err = store
            .salvar_tarefa(tarefa_base("t-nova", "dono/piloto"), Some(1), 100)
            .unwrap_err();
        assert!(err.contains("não encontrada"));
        assert!(store
            .salvar_tarefa(tarefa_base("t-nova", "dono/piloto"), Some(0), 100)
            .is_err());
        assert!(store.visao(false).tarefas.is_empty());

        let criada = store
            .salvar_tarefa(tarefa_base("t-nova", "dono/piloto"), None, 100)
            .unwrap();
        assert_eq!(criada.version, 1);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn salvar_tarefa_normaliza_e_deduplica_dependencias_com_espacos() {
        let dir = temp_dir("salvar-dep-trim");
        let store = StoreMc::abrir(dir.clone());
        store
            .salvar_tarefa(tarefa_base("t1", "dono/piloto"), None, 100)
            .unwrap();

        let mut t2 = tarefa_base("t2", "dono/piloto");
        t2.dependencias = vec![
            DependenciaTarefa {
                task_id: " t1 ".into(),
                modo: ModoDependencia::Concluido,
                motivo_dispensa: None,
            },
            DependenciaTarefa {
                task_id: "t1".into(),
                modo: ModoDependencia::Dispensado,
                motivo_dispensa: Some("duplicada".into()),
            },
            DependenciaTarefa {
                task_id: "   ".into(),
                modo: ModoDependencia::Concluido,
                motivo_dispensa: None,
            },
            DependenciaTarefa {
                task_id: "\tt1\n".into(),
                modo: ModoDependencia::Dispensado,
                motivo_dispensa: Some("outra".into()),
            },
        ];

        let salva = store.salvar_tarefa(t2, None, 110).unwrap();
        assert_eq!(salva.dependencias.len(), 1);
        assert_eq!(salva.dependencias[0].task_id, "t1");
        assert_eq!(salva.dependencias[0].modo, ModoDependencia::Concluido);
        assert!(salva.dependencias[0].motivo_dispensa.is_none());

        let _ = std::fs::remove_dir_all(&dir);
    }

    // ── MC06: aceite técnico, gate e sinais independentes ──

    fn pr_triagem(number: i64, estado: EstadoPr, checks: Checks, sha: Option<&str>) -> PrTriagem {
        PrTriagem {
            number,
            title: format!("PR #{number}"),
            url: format!("https://github.com/dono/piloto/pull/{number}"),
            autor: "bot-sintetico".into(),
            estado,
            checks,
            revisao: crate::github::ReviewState::Approved,
            conflito: Some(false),
            criada_em: "2026-12-20T00:00:00Z".into(),
            head_sha: sha.map(str::to_string),
        }
    }

    #[test]
    fn mc06_sessao_encerrada_com_teste_falho_e_revisao_pendente_nao_conclui() {
        let dir = temp_dir("mc06-sessao-falha");
        let store = StoreMc::abrir(dir.clone());
        let created = store
            .salvar_tarefa(tarefa_base("t-fail", "dono/piloto"), None, 100)
            .unwrap();
        let t = store
            .marcar_testes_locais("t-fail", TestesLocaisEstado::Falhou, created.version, 110)
            .unwrap();
        assert!(store.registrar_fim_sessao("t-fail", true, 120));
        let visao = store.visao(false);
        let atual = visao
            .tarefas
            .iter()
            .find(|x| x.task_id == "t-fail")
            .unwrap();
        assert_eq!(atual.estado, EstadoTarefa::Revisao);
        assert_eq!(atual.evidencias.sessao_estado, SessaoEstado::Encerrada);
        let gate = avaliar_gate(atual);
        assert!(!gate.pode_concluir);
        let codigos: Vec<&str> = gate.pendencias.iter().map(|p| p.codigo.as_str()).collect();
        assert!(codigos.contains(&"testes_locais_falhou"));
        assert!(codigos.contains(&"revisao_pendente"));
        assert!(store.concluir("t-fail", atual.version, 130).is_err());
        assert_eq!(t.evidencias.testes_locais, TestesLocaisEstado::Falhou);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn mc06_pr_fechada_sem_merge_nunca_conclui() {
        let mut t = tarefa_base("t-closed", "dono/piloto");
        t.evidencias.testes_locais = TestesLocaisEstado::Passou;
        t.evidencias.revisao_estado = RevisaoEstado::Revisado;
        t.evidencias.aceite_humano = Some(AceiteHumano {
            aprovado_em: 100,
            motivo: "Revisado".into(),
            head_sha: Some("sha1".into()),
        });
        aplicar_leitura_pr_em_memoria(
            &mut t,
            "dono/piloto",
            &pr_triagem(12, EstadoPr::Fechada, Checks::Verde, Some("sha1")),
            100,
        );
        // reapply aceite on same sha1 to test PR closed specifically
        t.evidencias.aceite_humano = Some(AceiteHumano {
            aprovado_em: 101,
            motivo: "Ok".into(),
            head_sha: Some("sha1".into()),
        });
        let gate = avaliar_gate(&t);
        assert!(!gate.pode_concluir);
        assert!(gate
            .pendencias
            .iter()
            .any(|p| p.codigo == "pr_fechada_sem_merge"));
    }

    #[test]
    fn mc06_ci_ausente_desconhecido_nenhum_pendente_vermelho_ou_sha_antigo_nao_aprova() {
        let preparar = || {
            let mut t = tarefa_base("t-ci", "dono/piloto");
            t.evidencias.testes_locais = TestesLocaisEstado::Passou;
            t.evidencias.revisao_estado = RevisaoEstado::Revisado;
            t.evidencias.pr_ref = Some(PrRef {
                repo: "dono/piloto".into(),
                number: 7,
                estado: EstadoPr::Integrada,
                head_sha: Some("sha-atual".into()),
                url: "https://github.com/dono/piloto/pull/7".into(),
                lido_em: 100,
            });
            t.evidencias.aceite_humano = Some(AceiteHumano {
                aprovado_em: 100,
                motivo: "Ok".into(),
                head_sha: Some("sha-atual".into()),
            });
            t
        };

        // Ausente
        let g = avaliar_gate(&preparar());
        assert!(!g.pode_concluir);
        assert!(g.pendencias.iter().any(|p| p.codigo == "ci_ausente"));

        // SHA antigo
        let mut antigo = preparar();
        antigo.evidencias.ci_estado = Some(CiEvidencia {
            estado: Checks::Verde,
            head_sha: Some("sha-velho".into()),
            lido_em: 90,
        });
        let g = avaliar_gate(&antigo);
        assert!(!g.pode_concluir);
        assert!(g.pendencias.iter().any(|p| p.codigo == "ci_sha_antigo"));

        // Estados não-verdes
        for (check, esperado) in [
            (Checks::Desconhecido, "ci_desconhecido"),
            (Checks::Nenhum, "ci_nenhum"),
            (Checks::Pendente, "ci_pendente"),
            (Checks::Vermelho, "ci_vermelho"),
        ] {
            let mut t = preparar();
            t.evidencias.ci_estado = Some(CiEvidencia {
                estado: check,
                head_sha: Some("sha-atual".into()),
                lido_em: 100,
            });
            let g = avaliar_gate(&t);
            assert!(!g.pode_concluir, "{check:?} não pode aprovar");
            assert!(g.pendencias.iter().any(|p| p.codigo == esperado));
        }
    }

    #[test]
    fn mc06_integrada_sem_release_ou_teste_real_nao_bloqueia_bug_feature() {
        let mut t = tarefa_base("t-ok", "dono/piloto");
        t.tipo = TipoTarefa::Feature;
        aplicar_leitura_pr_em_memoria(
            &mut t,
            "dono/piloto",
            &pr_triagem(20, EstadoPr::Integrada, Checks::Verde, Some("sha-ok")),
            100,
        );
        t.evidencias.testes_locais = TestesLocaisEstado::Passou;
        t.evidencias.revisao_estado = RevisaoEstado::Revisado;
        t.evidencias.aceite_humano = Some(AceiteHumano {
            aprovado_em: 101,
            motivo: "Aprovado após revisão".into(),
            head_sha: Some("sha-ok".into()),
        });
        // Integrada não marca release nem teste real.
        assert!(!t.evidencias.release_validada);
        assert!(!t.evidencias.teste_real_validado);

        let g = avaliar_gate(&t);
        assert!(g.pode_concluir, "pendências: {:?}", g.pendencias);
        assert_eq!(g.nao_bloqueantes.len(), 2);

        // Para Release e Validacao, eles bloqueiam.
        let mut rel = t.clone();
        rel.tipo = TipoTarefa::Release;
        assert!(!avaliar_gate(&rel).pode_concluir);

        let mut val = t;
        val.tipo = TipoTarefa::Validacao;
        assert!(!avaliar_gate(&val).pode_concluir);
    }

    #[test]
    fn mc06_pesquisa_e_docs_exigem_revisao_e_aceite_sem_pr() {
        for tipo in [TipoTarefa::Pesquisa, TipoTarefa::Docs] {
            let mut t = tarefa_base("t-doc", "dono/piloto");
            t.tipo = tipo;
            assert!(!avaliar_gate(&t).pode_concluir);
            t.evidencias.revisao_estado = RevisaoEstado::Revisado;
            assert!(!avaliar_gate(&t).pode_concluir);
            t.evidencias.aceite_humano = Some(AceiteHumano {
                aprovado_em: 100,
                motivo: "Documento conferido".into(),
                head_sha: None,
            });
            assert!(avaliar_gate(&t).pode_concluir);
        }
    }

    #[test]
    fn mc06_salvar_tarefa_ignora_evidencias_forjadas_e_bloqueia_concluido() {
        let dir = temp_dir("mc06-forjado");
        let store = StoreMc::abrir(dir.clone());

        // Criar já concluído com aceite forjado falha.
        let mut forjada = tarefa_base("t-forge", "dono/piloto");
        forjada.estado = EstadoTarefa::Concluido;
        forjada.evidencias.revisao_estado = RevisaoEstado::Revisado;
        forjada.evidencias.testes_locais = TestesLocaisEstado::Passou;
        forjada.evidencias.aceite_humano = Some(AceiteHumano {
            aprovado_em: 1,
            motivo: "forjado".into(),
            head_sha: Some("sha".into()),
        });
        assert!(store.salvar_tarefa(forjada.clone(), None, 100).is_err());

        // Criar em pronto com sinais forjados ignora os sinais.
        forjada.estado = EstadoTarefa::Pronto;
        let criada = store.salvar_tarefa(forjada.clone(), None, 100).unwrap();
        assert_eq!(criada.evidencias.revisao_estado, RevisaoEstado::Pendente);
        assert!(criada.evidencias.aceite_humano.is_none());

        // Atualizar tentando forjar aceite + concluido preserva evidencias reais e bloqueia.
        forjada.estado = EstadoTarefa::Concluido;
        assert!(store
            .salvar_tarefa(forjada, Some(criada.version), 110)
            .is_err());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn mc06_novo_sha_invalida_ci_e_aceite_humano() {
        let mut t = tarefa_base("t-sha", "dono/piloto");
        aplicar_leitura_pr_em_memoria(
            &mut t,
            "dono/piloto",
            &pr_triagem(5, EstadoPr::Integrada, Checks::Verde, Some("sha-1")),
            100,
        );
        t.evidencias.testes_locais = TestesLocaisEstado::Passou;
        t.evidencias.revisao_estado = RevisaoEstado::Revisado;
        t.evidencias.aceite_humano = Some(AceiteHumano {
            aprovado_em: 101,
            motivo: "Ok no sha-1".into(),
            head_sha: Some("sha-1".into()),
        });
        assert!(avaliar_gate(&t).pode_concluir);

        // Novo commit na PR (novo SHA) com CI ainda pendente.
        aplicar_leitura_pr_em_memoria(
            &mut t,
            "dono/piloto",
            &pr_triagem(5, EstadoPr::Aberta, Checks::Pendente, Some("sha-2")),
            120,
        );
        assert!(t.evidencias.aceite_humano.is_none());
        assert_eq!(
            t.evidencias.ci_estado.as_ref().map(|c| c.estado),
            Some(Checks::Pendente)
        );
        assert_eq!(
            t.evidencias
                .ci_estado
                .as_ref()
                .and_then(|c| c.head_sha.as_deref()),
            Some("sha-2")
        );
        assert!(!avaliar_gate(&t).pode_concluir);
    }

    fn concluir_feature(store: &StoreMc, id: &str) -> TarefaTecnica {
        let mut nova = tarefa_base(id, "dono/piloto");
        nova.tipo = TipoTarefa::Feature;
        let t = store.salvar_tarefa(nova, None, 100).unwrap();
        let pr = pr_triagem(7, EstadoPr::Integrada, Checks::Verde, Some("sha-1"));
        let t = store
            .vincular_pr_lida(id, "dono/piloto", &pr, t.version, 101, 101)
            .unwrap();
        let t = store
            .marcar_testes_locais(id, TestesLocaisEstado::Passou, t.version, 102)
            .unwrap();
        let t = store
            .marcar_revisao(id, RevisaoEstado::Revisado, t.version, 103)
            .unwrap();
        let t = store
            .aprovar_aceite(id, "Conferido", t.version, 104)
            .unwrap();
        let t = store.concluir(id, t.version, 105).unwrap();
        assert_eq!(t.estado, EstadoTarefa::Concluido);
        t
    }

    #[test]
    fn mc06_prova_que_cai_depois_de_concluir_volta_para_revisao() {
        let dir = temp_dir("mc06-prova-cai");
        let store = StoreMc::abrir(dir.clone());

        let t = concluir_feature(&store, "t-testes");
        let t = store
            .marcar_testes_locais("t-testes", TestesLocaisEstado::Falhou, t.version, 110)
            .unwrap();
        assert_eq!(t.estado, EstadoTarefa::Revisao);

        let t = concluir_feature(&store, "t-sha");
        let pr = pr_triagem(7, EstadoPr::Integrada, Checks::Verde, Some("sha-2"));
        let t = store
            .vincular_pr_lida("t-sha", "dono/piloto", &pr, t.version, 111, 111)
            .unwrap();
        assert_eq!(t.estado, EstadoTarefa::Revisao);

        // Sinal que não bloqueia não reabre.
        let t = concluir_feature(&store, "t-release");
        let t = store
            .marcar_release("t-release", true, t.version, 112)
            .unwrap();
        assert_eq!(t.estado, EstadoTarefa::Concluido);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn mc06_trocar_tipo_ou_repositorio_nao_reaproveita_aceite() {
        let dir = temp_dir("mc06-troca");
        let store = StoreMc::abrir(dir.clone());

        let mut t = concluir_feature(&store, "t-tipo");
        t.tipo = TipoTarefa::Docs;
        assert!(store
            .salvar_tarefa(t.clone(), Some(t.version), 110)
            .is_err());
        t.estado = EstadoTarefa::Revisao;
        let salvo = store
            .salvar_tarefa(t.clone(), Some(t.version), 111)
            .unwrap();
        assert!(salvo.evidencias.aceite_humano.is_none());
        assert!(salvo.evidencias.pr_ref.is_some());

        let mut t = concluir_feature(&store, "t-repo");
        t.project_repo = "dono/outro".into();
        t.estado = EstadoTarefa::Revisao;
        let salvo = store
            .salvar_tarefa(t.clone(), Some(t.version), 112)
            .unwrap();
        assert!(salvo.evidencias.aceite_humano.is_none());
        assert!(salvo.evidencias.pr_ref.is_none());
        assert_eq!(salvo.evidencias.testes_locais, TestesLocaisEstado::Pendente);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn mc06_arquivo_antigo_sem_evidencias_abre_sem_perda() {
        let dir = temp_dir("mc06-legado");
        let path = dir.join(ARQUIVO);
        let antigo = r#"{"schema_version":1,"updated_at":50,"projetos":[],"tarefas":[{"task_id":"t-old","project_repo":"dono/piloto","tipo":"bug","estado":"pronto","objective":"Antiga","version":3,"created_at":10,"updated_at":20}]}"#;
        std::fs::write(&path, antigo).unwrap();

        let leitura = carregar_de(&dir);
        assert!(!leitura.corrompido);
        let t = &leitura.envelope.tarefas[0];
        assert_eq!(t.task_id, "t-old");
        assert_eq!(t.version, 3);
        assert_eq!(t.evidencias.sessao_estado, SessaoEstado::Nenhuma);
        assert!(t.evidencias.pr_ref.is_none());
        assert!(t.evidencias.aceite_humano.is_none());
        assert!(!t.evidencias.release_validada);
        assert!(!t.evidencias.teste_real_validado);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn mcp_geracao_nao_volta_apos_liberar_e_preserva_mcp_habilitado() {
        let dir = temp_dir("mc07-geracao");
        let store = StoreMc::abrir(dir.clone());
        store
            .salvar_projeto_preservando(
                ProjetoRegra {
                    repo: "dono/piloto".into(),
                    mcp_habilitado: true,
                    ..ProjetoRegra::default()
                },
                true,
                100,
            )
            .unwrap();
        // Payload antigo sem mcp_habilitado não desliga o projeto.
        let salvo_proj = store
            .salvar_projeto_preservando(
                ProjetoRegra {
                    repo: "dono/piloto".into(),
                    mcp_habilitado: false,
                    ..ProjetoRegra::default()
                },
                false,
                101,
            )
            .unwrap();
        assert!(salvo_proj.mcp_habilitado);

        store
            .salvar_tarefa(tarefa_base("t-gen", "dono/piloto"), None, 102)
            .unwrap();

        let (r1, v1) = store
            .reservar_mcp(
                "t-gen",
                "mcp-aaaa1111bbbb2222",
                1,
                LEASE_MCP_PADRAO_MS,
                false,
                |_| false,
                false,
                1_000,
            )
            .unwrap();
        assert_eq!(r1.geracao, 1);

        let dev = store
            .devolver_ou_falhar_mcp(
                "t-gen",
                "mcp-aaaa1111bbbb2222",
                r1.geracao,
                v1,
                None,
                false,
                false,
                1_100,
            )
            .unwrap();
        assert_eq!(dev.estado, EstadoTarefa::Pronto);

        let (r2, v2) = store
            .reservar_mcp(
                "t-gen",
                "mcp-cccc3333dddd4444",
                dev.version,
                LEASE_MCP_PADRAO_MS,
                false,
                |_| false,
                false,
                1_200,
            )
            .unwrap();
        assert_eq!(r2.geracao, 2);

        // Falha vira Bloqueado com código sanitizado.
        let fal = store
            .devolver_ou_falhar_mcp(
                "t-gen",
                "mcp-cccc3333dddd4444",
                r2.geracao,
                v2,
                Some("erro_compilacao"),
                true,
                false,
                1_300,
            )
            .unwrap();
        assert_eq!(fal.estado, EstadoTarefa::Bloqueado);
        assert_eq!(fal.bloqueio_codigo.as_deref(), Some("bloqueada"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn store_mcp_com_tarefa(nome: &str) -> (std::path::PathBuf, StoreMc, u64) {
        let dir = temp_dir(nome);
        let store = StoreMc::abrir(dir.clone());
        store
            .salvar_projeto(
                ProjetoRegra {
                    repo: "dono/piloto".into(),
                    mcp_habilitado: true,
                    ..Default::default()
                },
                10,
            )
            .unwrap();
        let v = store
            .salvar_tarefa(tarefa_base("t-1", "dono/piloto"), None, 10)
            .unwrap()
            .version;
        (dir, store, v)
    }

    #[test]
    fn mcp_delegacao_ativa_bloqueia_mesmo_sem_reserva() {
        let (dir, store, v) = store_mcp_com_tarefa("mcp-sem-reserva");
        let err = store
            .reservar_mcp("t-1", "mcp-a", v, 60_000, true, |_| false, false, 20)
            .unwrap_err();
        assert_eq!(err.codigo, "delegacao_bloqueante");
        assert!(store.titular_da_reserva("t-1").is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn mcp_mesma_conexao_reserva_de_novo_depois_de_vencer() {
        let (dir, store, v) = store_mcp_com_tarefa("mcp-mesma-conexao");
        let (r1, v1) = store
            .reservar_mcp("t-1", "mcp-a", v, 60_000, false, |_| true, false, 20)
            .unwrap();
        let depois = 60_021;
        // Outra conexão não toma enquanto a titular segue aberta.
        let err = store
            .reservar_mcp("t-1", "mcp-b", v1, 60_000, false, |_| true, false, depois)
            .unwrap_err();
        assert_eq!(err.codigo, "titular_conectado");
        let (r2, v2) = store
            .reservar_mcp("t-1", "mcp-a", v1, 60_000, false, |_| true, false, depois)
            .unwrap();
        assert!(r2.ativa && r2.geracao > r1.geracao);
        assert!(store
            .renovar_mcp("t-1", "mcp-a", r1.geracao, v2, 60_000, false, depois)
            .is_err());
        assert!(store
            .renovar_mcp("t-1", "mcp-a", r2.geracao, v2, 60_000, false, depois)
            .is_ok());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn mcp_dependencia_pessoal_nao_revela_id_e_dono_desbloqueia_falha() {
        let (dir, store, v) = store_mcp_com_tarefa("mcp-dep-falha");
        let mut pessoal = tarefa_base("contato-sintetico", "dono/piloto");
        pessoal.human_only = true;
        store.salvar_tarefa(pessoal, None, 11).unwrap();
        let mut dependente = tarefa_base("t-2", "dono/piloto");
        dependente.dependencias = vec![DependenciaTarefa {
            task_id: "contato-sintetico".into(),
            ..Default::default()
        }];
        store.salvar_tarefa(dependente, None, 12).unwrap();
        let detalhe = store.ler_tarefa_mcp("t-2", false, 13).unwrap();
        assert!(!serde_json::to_string(&detalhe)
            .unwrap()
            .contains("contato-sintetico"));

        let (r, v) = store
            .reservar_mcp("t-1", "mcp-a", v, 60_000, false, |_| true, false, 20)
            .unwrap();
        store
            .devolver_ou_falhar_mcp("t-1", "mcp-a", r.geracao, v, Some("build"), true, false, 21)
            .unwrap();
        let mut t = store
            .visao(false)
            .tarefas
            .into_iter()
            .find(|t| t.task_id == "t-1")
            .unwrap();
        assert_eq!(t.motivo_bloqueio.as_deref(), Some("build"));
        t.estado = EstadoTarefa::Pronto;
        t.motivo_bloqueio = Some(String::new());
        let v = t.version;
        let livre = store.salvar_tarefa(t, Some(v), 22).unwrap();
        assert!(livre.motivo_bloqueio.is_none());
        assert!(store
            .reservar("t-1", "hub-dono", "manual", livre.version, false, 23)
            .is_ok());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn mcp_compatibilidade_json_antigo_sem_campos_novos() {
        let dir = temp_dir("mc07-legado");
        let path = dir.join(ARQUIVO);
        let antigo = r#"{"schema_version":1,"updated_at":50,"projetos":[{"repo":"dono/piloto","wip_limit":2}],"tarefas":[{"task_id":"t-old","project_repo":"dono/piloto","tipo":"bug","estado":"pronto","objective":"Antiga","reserva":{"titular_id":"hub-dono","origem":"manual","reservado_em":10,"version_reserva":2},"version":2,"created_at":10,"updated_at":20}]}"#;
        std::fs::write(&path, antigo).unwrap();

        let leitura = carregar_de(&dir);
        assert!(!leitura.corrompido);
        assert!(!leitura.envelope.projetos[0].mcp_habilitado);
        let res = leitura.envelope.tarefas[0].reserva.as_ref().unwrap();
        assert_eq!(res.expira_em, None);
        assert_eq!(res.geracao, 0);
        assert_eq!(leitura.envelope.tarefas[0].geracao_reserva_atual, 0);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn mcp_lease_expirado_libera_wip_e_substituicao_revalida_limite() {
        let mut env = EnvelopeMc {
            projetos: vec![ProjetoRegra {
                repo: "dono/piloto".into(),
                wip_limit: 1,
                mcp_habilitado: true,
                ..Default::default()
            }],
            tarefas: vec![
                tarefa_base("t-1", "dono/piloto"),
                tarefa_base("t-2", "dono/piloto"),
            ],
            ..EnvelopeMc::default()
        };

        // Reserva MCP em t-1 com lease de 60s (vence em t = 61_000).
        let t1_res = reservar_com_lease_em_memoria(
            &mut env,
            "t-1",
            "mcp-a",
            "mcp",
            1,
            Some(60_000),
            false,
            false,
            false,
            1_000,
        )
        .unwrap();
        assert_eq!(t1_res.geracao_reserva_atual, 1);

        // Enquanto o lease está ativo, t-1 ocupa a vaga WIP e bloqueia t-2.
        assert_eq!(ativas_no_projeto(&env, "dono/piloto", "", 60_999), 1);
        let err_ativo = reservar_com_lease_em_memoria(
            &mut env,
            "t-2",
            "mcp-b",
            "mcp",
            1,
            Some(60_000),
            false,
            false,
            false,
            60_999,
        )
        .unwrap_err();
        assert!(matches!(
            err_ativo,
            ErroReserva::WipExcedido {
                limite: 1,
                atual: 1
            }
        ));

        // Quando o lease de t-1 vence, o WIP é liberado sem mutar t-1.reserva.
        assert_eq!(ativas_no_projeto(&env, "dono/piloto", "", 61_000), 0);
        assert!(env.tarefas[0].reserva.is_some());
        assert_eq!(env.tarefas[0].geracao_reserva_atual, 1);

        // t-2 consegue assumir a vaga liberada.
        let t2_res = reservar_com_lease_em_memoria(
            &mut env,
            "t-2",
            "mcp-b",
            "mcp",
            1,
            Some(60_000),
            false,
            false,
            false,
            61_000,
        )
        .unwrap();
        assert_eq!(t2_res.geracao_reserva_atual, 1);

        // Tentar substituir o lease expirado de t-1 agora respeita o limite WIP (evita overcommit).
        let err_subst = reservar_com_lease_em_memoria(
            &mut env,
            "t-1",
            "hub-dono",
            "manual",
            t1_res.version,
            None,
            false,
            false,
            false,
            61_001,
        )
        .unwrap_err();
        assert!(matches!(
            err_subst,
            ErroReserva::WipExcedido {
                limite: 1,
                atual: 1
            }
        ));

        // Depois que t-2 também vence, t-1 pode ser reservada com geração monotônica.
        let t1_novo = reservar_com_lease_em_memoria(
            &mut env,
            "t-1",
            "hub-dono",
            "manual",
            t1_res.version,
            None,
            false,
            false,
            false,
            121_000,
        )
        .unwrap();
        assert_eq!(t1_novo.geracao_reserva_atual, 2);
        assert_eq!(t1_novo.reserva.as_ref().unwrap().geracao, 2);

        // Tarefa em Executando com lease expirado continua contando para WIP.
        env.tarefas[1].estado = EstadoTarefa::Executando;
        assert_eq!(ativas_no_projeto(&env, "dono/piloto", "", 121_000), 2);
    }
}
