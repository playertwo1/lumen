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
use crate::tasks::store::write_atomic;

pub const SCHEMA_VERSION: u32 = 1;
pub const ARQUIVO: &str = "mission-control-tarefas.json";
pub const MIN_WIP_LIMIT: u32 = 1;
pub const MAX_WIP_LIMIT: u32 = 10;
pub const DEFAULT_WIP_LIMIT: u32 = 3;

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
        }
    }
}

pub fn clamp_wip(value: u32) -> u32 {
    value.clamp(MIN_WIP_LIMIT, MAX_WIP_LIMIT)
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
    #[serde(skip_serializing_if = "Option::is_none")]
    pub motivo_bloqueio: Option<String>,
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

fn wip_limit_do_projeto(env: &EnvelopeMc, repo: &str) -> u32 {
    env.projetos
        .iter()
        .find(|p| p.repo.eq_ignore_ascii_case(repo))
        .map(|p| clamp_wip(p.wip_limit))
        .unwrap_or(DEFAULT_WIP_LIMIT)
}

fn ativas_no_projeto(env: &EnvelopeMc, repo: &str, ignorar_task_id: &str) -> u32 {
    env.tarefas
        .iter()
        .filter(|t| {
            t.task_id != ignorar_task_id
                && t.project_repo.eq_ignore_ascii_case(repo)
                && (t.estado == EstadoTarefa::Executando || t.reserva.is_some())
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

    if let Some(res) = &env.tarefas[idx].reserva {
        if res.titular_id != titular {
            return Err(ErroReserva::JaReservada {
                titular_id: res.titular_id.clone(),
            });
        }
        return Ok(env.tarefas[idx].clone());
    }

    let repo = env.tarefas[idx].project_repo.clone();
    let limite = wip_limit_do_projeto(env, &repo);
    let em_andamento = ativas_no_projeto(env, &repo, task_id);
    if em_andamento >= limite {
        return Err(ErroReserva::WipExcedido {
            limite,
            atual: em_andamento,
        });
    }

    let nova_versao = env.tarefas[idx].version.saturating_add(1);
    let tarefa = &mut env.tarefas[idx];
    tarefa.reserva = Some(Reserva {
        titular_id: titular,
        origem: origem_final.to_string(),
        reservado_em: agora,
        version_reserva: nova_versao,
    });
    tarefa.version = nova_versao;
    tarefa.updated_at = agora;
    let out = tarefa.clone();
    env.updated_at = agora;
    Ok(out)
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
        VisaoMc {
            schema_version: env.schema_version,
            updated_at: env.updated_at,
            corrompido: self.corrompido(),
            pausa_global,
            projetos: env.projetos.clone(),
            tarefas: env.tarefas.clone(),
            bloqueios,
        }
    }

    pub fn salvar_projeto(
        &self,
        mut regra: ProjetoRegra,
        agora: i64,
    ) -> Result<ProjetoRegra, String> {
        if self.corrompido() {
            return Err("Arquivo técnico corrompido: nada foi sobrescrito.".into());
        }
        regra.repo = limpar_repo(&regra.repo)?;
        regra.wip_limit = clamp_wip(regra.wip_limit);
        let mut env = self.estado.lock().unwrap_or_else(PoisonError::into_inner);
        // Piloto: mantém o projeto existente atualizado ou adiciona se for o primeiro / explícito.
        if let Some(pos) = env
            .projetos
            .iter()
            .position(|p| p.repo.eq_ignore_ascii_case(&regra.repo))
        {
            env.projetos[pos] = regra.clone();
        } else {
            env.projetos.push(regra.clone());
        }
        env.updated_at = agora;
        salvar_em(&self.dir, &env)?;
        Ok(regra)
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
        // Deduplica IDs de dependência mantendo a primeira ocorrência.
        let mut vistos = HashSet::new();
        tarefa
            .dependencias
            .retain(|d| !d.task_id.trim().is_empty() && vistos.insert(d.task_id.clone()));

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
            if tarefa.reserva.is_none() {
                tarefa.reserva = existente.reserva.clone();
            }
            if tarefa.motivo_bloqueio.is_none() {
                tarefa.motivo_bloqueio = existente.motivo_bloqueio.clone();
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
            candidato.tarefas[pos] = tarefa.clone();
        } else {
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
    Ok(store_global().visao(crate::pausa_global::is_paused()))
}

#[tauri::command]
pub fn mc_quadro_salvar_projeto(
    window: WebviewWindow,
    regra: ProjetoRegra,
) -> Result<ProjetoRegra, String> {
    crate::window_guard::only_hub(&window)?;
    store_global().salvar_projeto(regra, agora_ms())
}

#[tauri::command]
pub fn mc_quadro_salvar_tarefa(
    window: WebviewWindow,
    tarefa: TarefaTecnica,
    expected_version: Option<u64>,
) -> Result<TarefaTecnica, String> {
    crate::window_guard::only_hub(&window)?;
    store_global().salvar_tarefa(tarefa, expected_version, agora_ms())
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
            motivo_bloqueio: None,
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
}
