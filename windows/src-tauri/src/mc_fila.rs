//! MC09: fila autorizada optativa por projeto e seletor explicável de agentes pela cota.
//!
//! Garantias:
//! - A fila apenas organiza e recomenda. Nenhum agente é lançado automaticamente: cada lançamento
//!   continua exigindo clique do dono no fluxo existente `mc_delegar` (`preparar` → `confirmar`).
//! - Desligada por padrão por projeto. Com a fila desligada ou pausada, nenhuma leitura de cota
//!   é disparada.
//! - Sem relógio, polling ou thread nova: reavaliada ao abrir/atualizar o painel ou por ação do dono.
//! - Leitura de cota vale 1 hora (`MAX_IDADE_COTA_SEC`). Vencida, desconhecida ou esgotada nunca
//!   vira "livre". Janela já renovada em leitura velha também não é prova de folga.
//! - Antigravity mantém aviso honesto de que o `agy` abre na conta logada. Nunca troca conta.
//! - Pontuação determinística: somente preferência do dono + margem de cota (sem pesos de histórico).

use std::collections::HashSet;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, WebviewWindow};

use crate::ajudantes::config::RepoConfig;
use crate::delegar_contas::{self, Consulta};
use crate::launch::{self, LaunchAgent};
use crate::mc_delegar::{EstadoDelegacao, ModoDelegacao, RegistroDelegacao};
use crate::mc_quadro::{
    self, ativas_no_projeto, avaliar_precedencia, clamp_wip, motivo_bloqueio_efetivo,
    reserva_expirada, wip_limit_do_projeto, AgentePermitido, EnvelopeMc, EstadoTarefa,
    ProjetoRegra, RegrasDono, TarefaTecnica,
};
use crate::uso_agentes::cota::{ClaudeQuotaCache, CodexQuotaReading};

/// Validade máxima de uma leitura de cota (1 hora).
pub const MAX_IDADE_COTA_SEC: u64 = 3600;
/// Abaixo deste percentual livre, a cota é classificada como `BaixaMargem`.
pub const LIMIAR_BAIXA_MARGEM_PCT: f64 = 20.0;
const AVISO_ANTIGRAVITY: &str = "abre na conta logada no agy";
const TODOS_AGENTES: &[AgentePermitido] = &[
    AgentePermitido::Claude,
    AgentePermitido::Codex,
    AgentePermitido::Antigravity,
];

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EstadoCota {
    Disponivel,
    BaixaMargem,
    Esgotada,
    Vencida,
    Desconhecida,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct CotaAgente {
    pub agente: AgentePermitido,
    pub estado: EstadoCota,
    pub sessao_livre_pct: Option<f64>,
    pub semana_livre_pct: Option<f64>,
    pub lido_em_sec: Option<u64>,
    pub motivo: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct CandidatoRecusado {
    pub agente: AgentePermitido,
    pub codigo: String,
    pub motivo: String,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct CandidatoElegivel {
    pub agente: AgentePermitido,
    pub cota: CotaAgente,
    pub pontuacao: u32,
    pub preferido_pelo_dono: bool,
    pub motivo: String,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct RecomendacaoTarefa {
    pub task_id: String,
    pub project_repo: String,
    pub recomendado: Option<CandidatoElegivel>,
    pub alternativas: Vec<CandidatoElegivel>,
    pub recusados: Vec<CandidatoRecusado>,
    pub bloqueio_tarefa: Option<String>,
    pub resumo_motivo: String,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct ItemFilaProjeto {
    pub posicao: usize,
    pub task_id: String,
    pub titulo: String,
    pub project_repo: String,
    pub recomendacao: RecomendacaoTarefa,
    pub pronto_para_previa: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct VisaoFilaProjeto {
    pub repo: String,
    pub habilitada: bool,
    pub pausada: bool,
    pub pausa_global: bool,
    pub limite_efetivo: u32,
    pub em_andamento: u32,
    pub itens: Vec<ItemFilaProjeto>,
}

fn nome_agente(agente: AgentePermitido) -> &'static str {
    match agente {
        AgentePermitido::Claude => "Claude",
        AgentePermitido::Codex => "Codex",
        AgentePermitido::Antigravity => "Antigravity",
    }
}

fn ordem_estavel_agente(agente: AgentePermitido) -> u8 {
    match agente {
        AgentePermitido::Claude => 0,
        AgentePermitido::Codex => 1,
        AgentePermitido::Antigravity => 2,
    }
}

fn launch_para_agente(a: LaunchAgent) -> Option<AgentePermitido> {
    match a {
        LaunchAgent::Claude => Some(AgentePermitido::Claude),
        LaunchAgent::Codex => Some(AgentePermitido::Codex),
        LaunchAgent::Antigravity => Some(AgentePermitido::Antigravity),
        _ => None,
    }
}

fn livre_janela(used_pct: Option<f64>, resets_at: Option<u64>, now_sec: u64) -> Option<f64> {
    let used = used_pct?;
    if !used.is_finite() {
        return None;
    }
    // A janela renovou depois desta leitura: o uso atual é desconhecido, não "livre".
    if resets_at.is_some_and(|r| r <= now_sec) {
        return None;
    }
    Some((100.0 - used.clamp(0.0, 100.0)).clamp(0.0, 100.0))
}

fn formatar_janelas(sessao_livre: Option<f64>, semana_livre: Option<f64>) -> String {
    let mut partes = Vec::new();
    if let Some(s) = sessao_livre {
        partes.push(format!("5h {:.0}% livre", s));
    }
    if let Some(w) = semana_livre {
        partes.push(format!("semana {:.0}% livre", w));
    }
    partes.join("; ")
}

fn classificar_margem(
    agente: AgentePermitido,
    sessao_livre: Option<f64>,
    semana_livre: Option<f64>,
    lido_em_sec: Option<u64>,
) -> CotaAgente {
    let min_livre = match (sessao_livre, semana_livre) {
        (Some(a), Some(b)) => a.min(b),
        (Some(a), None) => a,
        (None, Some(b)) => b,
        (None, None) => {
            return CotaAgente {
                agente,
                estado: EstadoCota::Desconhecida,
                sessao_livre_pct: None,
                semana_livre_pct: None,
                lido_em_sec,
                motivo: format!("cota do {} desconhecida (sem janelas)", nome_agente(agente)),
            };
        }
    };
    let detalhe = formatar_janelas(sessao_livre, semana_livre);
    let estado = if min_livre <= 0.0 {
        EstadoCota::Esgotada
    } else if min_livre < LIMIAR_BAIXA_MARGEM_PCT {
        EstadoCota::BaixaMargem
    } else {
        EstadoCota::Disponivel
    };
    let motivo = match estado {
        EstadoCota::Esgotada => format!("cota esgotada ({detalhe})"),
        EstadoCota::BaixaMargem => format!("baixa margem ({detalhe})"),
        EstadoCota::Disponivel => detalhe,
        EstadoCota::Vencida | EstadoCota::Desconhecida => detalhe,
    };
    CotaAgente {
        agente,
        estado,
        sessao_livre_pct: sessao_livre,
        semana_livre_pct: semana_livre,
        lido_em_sec,
        motivo,
    }
}

/// Normaliza a cota do Claude respeitando validade de leitura.
/// Nunca usa o zeramento pós-reset quando a leitura está vencida ou ausente.
pub fn normalizar_cota_claude(
    cache: &ClaudeQuotaCache,
    now_sec: u64,
    max_idade_sec: u64,
) -> CotaAgente {
    if cache.updated_at == 0 {
        return CotaAgente {
            agente: AgentePermitido::Claude,
            estado: EstadoCota::Desconhecida,
            sessao_livre_pct: None,
            semana_livre_pct: None,
            lido_em_sec: None,
            motivo: "cota do Claude desconhecida (sem leitura)".into(),
        };
    }
    if now_sec.saturating_sub(cache.updated_at) > max_idade_sec {
        return CotaAgente {
            agente: AgentePermitido::Claude,
            estado: EstadoCota::Vencida,
            sessao_livre_pct: None,
            semana_livre_pct: None,
            lido_em_sec: Some(cache.updated_at),
            motivo: "cota do Claude vencida (>1h)".into(),
        };
    }
    let sessao_livre = livre_janela(cache.session_pct, cache.session_resets_at, now_sec);
    let semana_livre = livre_janela(cache.week_pct, cache.week_resets_at, now_sec);
    classificar_margem(
        AgentePermitido::Claude,
        sessao_livre,
        semana_livre,
        Some(cache.updated_at),
    )
}

/// Normaliza a cota do Codex usando `mtime_sec` do arquivo de sessão.
/// Janela com `resets_at` passado em leitura velha nunca vira "livre".
pub fn normalizar_cota_codex(
    reading: &CodexQuotaReading,
    now_sec: u64,
    max_idade_sec: u64,
) -> CotaAgente {
    let Some(mtime) = reading.mtime_sec.filter(|&ts| ts > 0) else {
        return CotaAgente {
            agente: AgentePermitido::Codex,
            estado: EstadoCota::Desconhecida,
            sessao_livre_pct: None,
            semana_livre_pct: None,
            lido_em_sec: None,
            motivo: "cota do Codex desconhecida (sem leitura)".into(),
        };
    };
    if now_sec.saturating_sub(mtime) > max_idade_sec {
        return CotaAgente {
            agente: AgentePermitido::Codex,
            estado: EstadoCota::Vencida,
            sessao_livre_pct: None,
            semana_livre_pct: None,
            lido_em_sec: Some(mtime),
            motivo: "cota do Codex vencida (>1h)".into(),
        };
    }
    let sessao_livre = livre_janela(reading.session_used_pct, reading.session_resets_at, now_sec);
    let semana_livre = livre_janela(reading.week_used_pct, reading.week_resets_at, now_sec);
    classificar_margem(
        AgentePermitido::Codex,
        sessao_livre,
        semana_livre,
        Some(mtime),
    )
}

/// Normaliza a resposta do OpenUsage para Antigravity.
/// Sem timestamp próprio, vale apenas no momento da consulta e preserva o aviso de conta logada.
pub fn normalizar_cota_antigravity(consulta: &Consulta, agora_sec: u64) -> CotaAgente {
    match consulta {
        Consulta::Indisponivel(_) => CotaAgente {
            agente: AgentePermitido::Antigravity,
            estado: EstadoCota::Desconhecida,
            sessao_livre_pct: None,
            semana_livre_pct: None,
            lido_em_sec: None,
            motivo: format!("cota do Antigravity indisponível; {AVISO_ANTIGRAVITY}"),
        },
        Consulta::Sugestao(s) => match &s.recommendation {
            Some(rec) => CotaAgente {
                agente: AgentePermitido::Antigravity,
                estado: EstadoCota::Disponivel,
                sessao_livre_pct: None,
                semana_livre_pct: None,
                lido_em_sec: Some(agora_sec),
                motivo: format!("margem disponível ({}); {AVISO_ANTIGRAVITY}", rec.alias),
            },
            None => CotaAgente {
                agente: AgentePermitido::Antigravity,
                estado: EstadoCota::Esgotada,
                sessao_livre_pct: None,
                semana_livre_pct: None,
                lido_em_sec: Some(agora_sec),
                motivo: format!("nenhuma conta com margem; {AVISO_ANTIGRAVITY}"),
            },
        },
    }
}

fn cota_desconhecida(agente: AgentePermitido) -> CotaAgente {
    let extra = if agente == AgentePermitido::Antigravity {
        format!("; {AVISO_ANTIGRAVITY}")
    } else {
        String::new()
    };
    CotaAgente {
        agente,
        estado: EstadoCota::Desconhecida,
        sessao_livre_pct: None,
        semana_livre_pct: None,
        lido_em_sec: None,
        motivo: format!("cota do {} desconhecida{extra}", nome_agente(agente)),
    }
}

fn pontuacao_deterministica(cota: &CotaAgente, preferido: bool) -> u32 {
    let pref = if preferido { 1000 } else { 0 };
    let tier = match cota.estado {
        EstadoCota::Disponivel => 500,
        EstadoCota::BaixaMargem => 200,
        _ => 0,
    };
    let margem = match (cota.sessao_livre_pct, cota.semana_livre_pct) {
        (Some(a), Some(b)) => ((a + b) / 2.0).round() as u32,
        (Some(a), None) => a.round() as u32,
        (None, Some(b)) => b.round() as u32,
        (None, None) => {
            if cota.estado == EstadoCota::Disponivel {
                50
            } else {
                0
            }
        }
    };
    pref + tier + margem.min(100)
}

/// Mesma ação que `mc_delegar` usa, para a fila não sugerir o que ele recusaria.
fn acao_do_modo(modo: ModoDelegacao) -> &'static str {
    match modo {
        ModoDelegacao::Planejar => "planejar",
        ModoDelegacao::Escrever => "escrever",
    }
}

fn limite_efetivo_projeto(env: &EnvelopeMc, projeto: Option<&ProjetoRegra>, repo: &str) -> u32 {
    let wip = wip_limit_do_projeto(env, repo);
    match projeto.and_then(|p| p.fila_limite) {
        Some(lim) => wip.min(clamp_wip(lim)),
        None => wip,
    }
}

/// Verifica se a tarefa possui delegação bloqueante (`Incerta`, congelada ou escritor ativo).
/// Espelha a semântica de `StoreDelegar::tem_escritor_ou_incerto`.
fn bloqueio_delegacao(
    task_id: &str,
    delegacoes: &[RegistroDelegacao],
    delegacoes_corrompidas: bool,
    modo: ModoDelegacao,
) -> Option<(&'static str, String)> {
    if delegacoes_corrompidas {
        return Some((
            "disparo_incerto",
            "Arquivo de delegações corrompido: reconcilie antes de recomendar.".into(),
        ));
    }
    if delegacoes
        .iter()
        .any(|r| r.task_id == task_id && (r.congelada || r.estado == EstadoDelegacao::Incerta))
    {
        return Some((
            "disparo_incerto",
            "Existe lançamento incerto ou congelado para esta tarefa.".into(),
        ));
    }
    if modo == ModoDelegacao::Escrever
        && delegacoes.iter().any(|r| {
            r.task_id == task_id
                && matches!(
                    r.estado,
                    EstadoDelegacao::Preparando
                        | EstadoDelegacao::Lancando
                        | EstadoDelegacao::Aberta
                )
        })
    {
        return Some((
            "escritor_ativo",
            "Já existe um agente ativo trabalhando nesta tarefa.".into(),
        ));
    }
    None
}

#[allow(clippy::too_many_arguments)]
fn bloqueio_rigido_tarefa(
    dono: &RegrasDono,
    projeto: Option<&ProjetoRegra>,
    tarefa: &TarefaTecnica,
    todas_tarefas: &[TarefaTecnica],
    delegacoes: &[RegistroDelegacao],
    delegacoes_corrompidas: bool,
    modo: ModoDelegacao,
    limite_efetivo: u32,
    em_andamento: u32,
    agora: i64,
) -> Option<(&'static str, String)> {
    // 1. Pausa global, fila desligada ou fila pausada.
    if dono.pausa_global {
        return Some(("pausa_global", "Pausa global ativa.".into()));
    }
    match projeto {
        None => {
            return Some((
                "fila_desligada",
                "Fila de recomendações desligada para este projeto.".into(),
            ));
        }
        Some(p) if !p.fila_habilitada => {
            return Some((
                "fila_desligada",
                "Fila de recomendações desligada para este projeto.".into(),
            ));
        }
        Some(p) if p.fila_pausada => {
            return Some((
                "fila_pausada",
                "Fila de recomendações pausada para este projeto.".into(),
            ));
        }
        _ => {}
    }

    // 2. Tarefa exclusivamente humana.
    if tarefa.human_only {
        return Some((
            "human_only",
            "Tarefa marcada como exclusivamente humana.".into(),
        ));
    }

    // 3. Estados terminais ou não prontos para entrar na fila.
    match tarefa.estado {
        EstadoTarefa::Adiado => {
            return Some(("adiado", "Tarefa adiada.".into()));
        }
        EstadoTarefa::Backlog => {
            return Some((
                "backlog",
                "Tarefa ainda em backlog (não pronta para fila).".into(),
            ));
        }
        EstadoTarefa::Concluido => {
            return Some(("tarefa_concluida", "Tarefa já concluída.".into()));
        }
        EstadoTarefa::Cancelado => {
            return Some(("tarefa_cancelada", "Tarefa cancelada.".into()));
        }
        EstadoTarefa::Bloqueado => {
            let motivo = tarefa
                .motivo_bloqueio
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("Tarefa bloqueada.");
            return Some(("bloqueada", motivo.to_string()));
        }
        EstadoTarefa::Executando | EstadoTarefa::Revisao => {
            return Some(("escritor_ativo", "Tarefa já está em andamento.".into()));
        }
        EstadoTarefa::Pronto => {}
    }

    // 4. Dependências pendentes (inclui cancelada sem dispensa manual).
    if let Some(motivo) = motivo_bloqueio_efetivo(tarefa, todas_tarefas, dono.pausa_global) {
        return Some(("bloqueada", motivo));
    }

    // 5. Lançamento incerto, congelado ou escritor ativo.
    if let Some(err) = bloqueio_delegacao(&tarefa.task_id, delegacoes, delegacoes_corrompidas, modo)
    {
        return Some(err);
    }

    // Reserva de agente externo: `mc_delegar` recusaria a escrita com o mesmo código.
    if tarefa
        .reserva
        .as_ref()
        .is_some_and(|r| r.origem.eq_ignore_ascii_case("mcp") && !reserva_expirada(r, agora))
    {
        return Some((
            "reserva_externa",
            "Tarefa reservada por um agente externo.".into(),
        ));
    }

    // 6. Capacidade do projeto.
    if em_andamento >= limite_efetivo {
        return Some((
            "wip_excedido",
            format!("Limite da fila atingido ({em_andamento}/{limite_efetivo})."),
        ));
    }

    None
}

#[allow(clippy::too_many_arguments)]
fn avaliar_candidatos_com_consulta<F>(
    dono: &RegrasDono,
    projeto: Option<&ProjetoRegra>,
    repo_config: Option<&RepoConfig>,
    tarefa: &TarefaTecnica,
    todas_tarefas: &[TarefaTecnica],
    delegacoes: &[RegistroDelegacao],
    delegacoes_corrompidas: bool,
    modo: ModoDelegacao,
    preferencia_dono: Option<AgentePermitido>,
    disponiveis: &[AgentePermitido],
    limite_efetivo: u32,
    em_andamento: u32,
    agora: i64,
    consultar_cotas: F,
) -> RecomendacaoTarefa
where
    F: FnOnce(&[AgentePermitido]) -> Vec<CotaAgente>,
{
    if let Some((codigo, motivo)) = bloqueio_rigido_tarefa(
        dono,
        projeto,
        tarefa,
        todas_tarefas,
        delegacoes,
        delegacoes_corrompidas,
        modo,
        limite_efetivo,
        em_andamento,
        agora,
    ) {
        return RecomendacaoTarefa {
            task_id: tarefa.task_id.clone(),
            project_repo: tarefa.project_repo.clone(),
            recomendado: None,
            alternativas: Vec::new(),
            recusados: Vec::new(),
            bloqueio_tarefa: Some(codigo.to_string()),
            resumo_motivo: motivo,
        };
    }

    let mut recusados: Vec<CandidatoRecusado> = Vec::new();
    let mut pre_aprovados: Vec<AgentePermitido> = Vec::new();

    // Filtros rígidos por agente (7 e 8) antes de consultar cota.
    for &agente in TODOS_AGENTES {
        if let Err(err) = avaliar_precedencia(
            dono,
            projeto,
            repo_config,
            tarefa,
            Some(acao_do_modo(modo)),
            Some(agente),
        ) {
            recusados.push(CandidatoRecusado {
                agente,
                codigo: err.codigo,
                motivo: err.motivo,
            });
            continue;
        }
        if !disponiveis.contains(&agente) {
            recusados.push(CandidatoRecusado {
                agente,
                codigo: "agente_ausente".into(),
                motivo: format!(
                    "{} não está disponível neste computador.",
                    nome_agente(agente)
                ),
            });
            continue;
        }
        pre_aprovados.push(agente);
    }

    if pre_aprovados.is_empty() {
        let resumo = if recusados.is_empty() {
            "Nenhum agente disponível.".into()
        } else {
            format!(
                "Nenhum agente pode assumir esta tarefa. {}",
                recusados
                    .iter()
                    .map(|r| format!("{}: {}", nome_agente(r.agente), r.motivo))
                    .collect::<Vec<_>>()
                    .join(" ")
            )
        };
        return RecomendacaoTarefa {
            task_id: tarefa.task_id.clone(),
            project_repo: tarefa.project_repo.clone(),
            recomendado: None,
            alternativas: Vec::new(),
            recusados,
            bloqueio_tarefa: Some("sem_candidato_autorizado".into()),
            resumo_motivo: resumo,
        };
    }

    // Etapa 10: somente agora consulta cota para os agentes pré-aprovados.
    let cotas = consultar_cotas(&pre_aprovados);
    let mut elegiveis: Vec<CandidatoElegivel> = Vec::new();

    for agente in pre_aprovados {
        let cota = cotas
            .iter()
            .find(|c| c.agente == agente)
            .cloned()
            .unwrap_or_else(|| cota_desconhecida(agente));
        match cota.estado {
            EstadoCota::Vencida => {
                recusados.push(CandidatoRecusado {
                    agente,
                    codigo: "cota_vencida".into(),
                    motivo: cota.motivo,
                });
            }
            EstadoCota::Desconhecida => {
                recusados.push(CandidatoRecusado {
                    agente,
                    codigo: "cota_desconhecida".into(),
                    motivo: cota.motivo,
                });
            }
            EstadoCota::Esgotada => {
                recusados.push(CandidatoRecusado {
                    agente,
                    codigo: "cota_esgotada".into(),
                    motivo: cota.motivo,
                });
            }
            EstadoCota::Disponivel | EstadoCota::BaixaMargem => {
                let preferido_pelo_dono = preferencia_dono == Some(agente);
                let pontuacao = pontuacao_deterministica(&cota, preferido_pelo_dono);
                let pref_txt = if preferido_pelo_dono {
                    "preferência do dono; "
                } else {
                    ""
                };
                let motivo = format!("{pref_txt}{}", cota.motivo);
                elegiveis.push(CandidatoElegivel {
                    agente,
                    cota,
                    pontuacao,
                    preferido_pelo_dono,
                    motivo,
                });
            }
        }
    }

    // Etapa 11: ordenação determinística (preferência, estado, margem, nome estável).
    elegiveis.sort_by(|a, b| {
        b.preferido_pelo_dono
            .cmp(&a.preferido_pelo_dono)
            .then_with(|| b.pontuacao.cmp(&a.pontuacao))
            .then_with(|| ordem_estavel_agente(a.agente).cmp(&ordem_estavel_agente(b.agente)))
    });

    if elegiveis.is_empty() {
        let motivos = recusados
            .iter()
            .map(|r| format!("{}: {}", nome_agente(r.agente), r.motivo))
            .collect::<Vec<_>>()
            .join("; ");
        return RecomendacaoTarefa {
            task_id: tarefa.task_id.clone(),
            project_repo: tarefa.project_repo.clone(),
            recomendado: None,
            alternativas: Vec::new(),
            recusados,
            bloqueio_tarefa: Some("sem_candidato_autorizado".into()),
            resumo_motivo: format!(
                "Sem cota confiável para recomendar automaticamente ({motivos}). Você ainda pode escolher manualmente na prévia."
            ),
        };
    }

    let vencedor = elegiveis.remove(0);
    let resumo_motivo = format!("{}: {}", nome_agente(vencedor.agente), vencedor.motivo);

    RecomendacaoTarefa {
        task_id: tarefa.task_id.clone(),
        project_repo: tarefa.project_repo.clone(),
        recomendado: Some(vencedor),
        alternativas: elegiveis,
        recusados,
        bloqueio_tarefa: None,
        resumo_motivo,
    }
}

/// Avalia os candidatos para uma tarefa com cotas já lidas (assinatura pura do plano).
#[allow(clippy::too_many_arguments)]
pub fn avaliar_candidatos(
    dono: &RegrasDono,
    projeto: Option<&ProjetoRegra>,
    repo_config: Option<&RepoConfig>,
    tarefa: &TarefaTecnica,
    todas_tarefas: &[TarefaTecnica],
    delegacoes: &[RegistroDelegacao],
    modo: ModoDelegacao,
    preferencia_dono: Option<AgentePermitido>,
    disponiveis: &[AgentePermitido],
    cotas: &[CotaAgente],
    limite_efetivo: u32,
    em_andamento: u32,
    agora: i64,
) -> RecomendacaoTarefa {
    avaliar_candidatos_com_consulta(
        dono,
        projeto,
        repo_config,
        tarefa,
        todas_tarefas,
        delegacoes,
        false,
        modo,
        preferencia_dono,
        disponiveis,
        limite_efetivo,
        em_andamento,
        agora,
        |_| cotas.to_vec(),
    )
}

/// Monta a visão da fila do projeto chamando `consultar_cotas` apenas para agentes que passarem
/// nos filtros rígidos de tarefa, permissão e disponibilidade local.
#[allow(clippy::too_many_arguments)]
pub fn montar_fila_projeto_com_consulta<F>(
    env: &EnvelopeMc,
    repo: &str,
    dono: &RegrasDono,
    repo_config: Option<&RepoConfig>,
    delegacoes: &[RegistroDelegacao],
    delegacoes_corrompidas: bool,
    disponiveis: &[AgentePermitido],
    preferencia_dono: Option<AgentePermitido>,
    agora: i64,
    mut consultar_cotas: F,
) -> VisaoFilaProjeto
where
    F: FnMut(&[AgentePermitido]) -> Vec<CotaAgente>,
{
    let repo_limpo = repo.trim();
    let projeto = env
        .projetos
        .iter()
        .find(|p| p.repo.eq_ignore_ascii_case(repo_limpo));
    let habilitada = projeto.is_some_and(|p| p.fila_habilitada);
    let pausada = projeto.is_some_and(|p| p.fila_pausada);
    let limite_efetivo = limite_efetivo_projeto(env, projeto, repo_limpo);
    let em_andamento = ativas_no_projeto(env, repo_limpo, "", agora);

    if !habilitada || pausada || dono.pausa_global {
        return VisaoFilaProjeto {
            repo: repo_limpo.to_string(),
            habilitada,
            pausada,
            pausa_global: dono.pausa_global,
            limite_efetivo,
            em_andamento,
            itens: Vec::new(),
        };
    }

    let pref = preferencia_dono.or_else(|| projeto.and_then(|p| p.agente_preferido));

    let mut tarefas_do_projeto: Vec<&TarefaTecnica> = env
        .tarefas
        .iter()
        .filter(|t| t.project_repo.eq_ignore_ascii_case(repo_limpo))
        .collect();
    tarefas_do_projeto.sort_by(|a, b| {
        a.created_at
            .cmp(&b.created_at)
            .then_with(|| a.task_id.cmp(&b.task_id))
    });

    // Primeiro filtra tarefas que passam nos filtros rígidos (1–6).
    let elegiveis_tarefa: Vec<&TarefaTecnica> = tarefas_do_projeto
        .into_iter()
        .filter(|t| {
            bloqueio_rigido_tarefa(
                dono,
                projeto,
                t,
                &env.tarefas,
                delegacoes,
                delegacoes_corrompidas,
                ModoDelegacao::Escrever,
                limite_efetivo,
                // A própria reserva não ocupa a vaga da tarefa.
                ativas_no_projeto(env, repo_limpo, &t.task_id, agora),
                agora,
            )
            .is_none()
        })
        .collect();

    if elegiveis_tarefa.is_empty() {
        return VisaoFilaProjeto {
            repo: repo_limpo.to_string(),
            habilitada,
            pausada,
            pausa_global: dono.pausa_global,
            limite_efetivo,
            em_andamento,
            itens: Vec::new(),
        };
    }

    // Descobre quais agentes passam nos filtros rígidos (7–8) para consultar cota apenas uma vez.
    let mut precisam_cota: HashSet<AgentePermitido> = HashSet::new();
    for tarefa in &elegiveis_tarefa {
        for &agente in TODOS_AGENTES {
            if avaliar_precedencia(
                dono,
                projeto,
                repo_config,
                tarefa,
                Some(acao_do_modo(ModoDelegacao::Escrever)),
                Some(agente),
            )
            .is_ok()
                && disponiveis.contains(&agente)
            {
                precisam_cota.insert(agente);
            }
        }
    }

    let lista_cota: Vec<AgentePermitido> = TODOS_AGENTES
        .iter()
        .copied()
        .filter(|a| precisam_cota.contains(a))
        .collect();
    let cotas_cache = if lista_cota.is_empty() {
        Vec::new()
    } else {
        consultar_cotas(&lista_cota)
    };

    let mut itens = Vec::new();
    for (idx, tarefa) in elegiveis_tarefa.into_iter().enumerate() {
        let recomendacao = avaliar_candidatos(
            dono,
            projeto,
            repo_config,
            tarefa,
            &env.tarefas,
            delegacoes,
            ModoDelegacao::Escrever,
            pref,
            disponiveis,
            &cotas_cache,
            limite_efetivo,
            ativas_no_projeto(env, repo_limpo, &tarefa.task_id, agora),
            agora,
        );
        let titulo = if tarefa.objective.trim().is_empty() {
            tarefa.task_id.clone()
        } else {
            tarefa.objective.trim().to_string()
        };
        itens.push(ItemFilaProjeto {
            posicao: idx + 1,
            task_id: tarefa.task_id.clone(),
            titulo,
            project_repo: tarefa.project_repo.clone(),
            pronto_para_previa: tarefa.reserva.is_some(),
            recomendacao,
        });
    }

    VisaoFilaProjeto {
        repo: repo_limpo.to_string(),
        habilitada,
        pausada,
        pausa_global: dono.pausa_global,
        limite_efetivo,
        em_andamento,
        itens,
    }
}

/// Versão pura com cotas pré-carregadas (assinatura do plano).
#[cfg(test)]
#[allow(clippy::too_many_arguments)]
pub fn montar_fila_projeto(
    env: &EnvelopeMc,
    repo: &str,
    dono: &RegrasDono,
    repo_config: Option<&RepoConfig>,
    delegacoes: &[RegistroDelegacao],
    disponiveis: &[AgentePermitido],
    cotas: &[CotaAgente],
    preferencia_dono: Option<AgentePermitido>,
    agora: i64,
) -> VisaoFilaProjeto {
    montar_fila_projeto_com_consulta(
        env,
        repo,
        dono,
        repo_config,
        delegacoes,
        false,
        disponiveis,
        preferencia_dono,
        agora,
        |_| cotas.to_vec(),
    )
}

fn agora_sec() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn agora_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn agentes_locais_disponiveis() -> Vec<AgentePermitido> {
    launch::launch_agents()
        .into_iter()
        .filter(|s| s.available)
        .filter_map(|s| launch_para_agente(s.agent))
        .collect()
}

fn consultar_cotas_reais(
    app: &AppHandle,
    agentes: &[AgentePermitido],
    now_sec: u64,
) -> Vec<CotaAgente> {
    let mut out = Vec::new();
    for &agente in agentes {
        match agente {
            AgentePermitido::Claude => {
                let cota = match crate::uso_agentes::claude_quota_snapshot(app) {
                    Some(cache) => normalizar_cota_claude(&cache, now_sec, MAX_IDADE_COTA_SEC),
                    None => cota_desconhecida(AgentePermitido::Claude),
                };
                out.push(cota);
            }
            AgentePermitido::Codex => {
                let cota = match crate::uso_agentes::codex_quota_with_age(app) {
                    Some(reading) => normalizar_cota_codex(&reading, now_sec, MAX_IDADE_COTA_SEC),
                    None => cota_desconhecida(AgentePermitido::Codex),
                };
                out.push(cota);
            }
            AgentePermitido::Antigravity => {
                let consulta = delegar_contas::consultar(delegar_contas::MODELO_PADRAO);
                out.push(normalizar_cota_antigravity(&consulta, now_sec));
            }
        }
    }
    out
}

#[tauri::command(async)]
pub async fn mc_fila_ler(
    app: AppHandle,
    window: WebviewWindow,
    repo: String,
) -> Result<VisaoFilaProjeto, String> {
    crate::window_guard::only_hub(&window)?;
    let env = mc_quadro::store_global().envelope();
    let delegacoes_store = crate::mc_delegar::store_global();
    let delegacoes = delegacoes_store.listar();
    let delegacoes_corrompidas = delegacoes_store.corrompido();
    let dono = RegrasDono {
        pausa_global: crate::pausa_global::is_paused(),
        ..RegrasDono::default()
    };

    let agora = agora_ms();
    let projeto = env
        .projetos
        .iter()
        .find(|p| p.repo.eq_ignore_ascii_case(repo.trim()));
    if dono.pausa_global || projeto.is_none_or(|p| !p.fila_habilitada || p.fila_pausada) {
        return Ok(montar_fila_projeto_com_consulta(
            &env,
            &repo,
            &dono,
            None,
            &delegacoes,
            delegacoes_corrompidas,
            &[],
            None,
            agora,
            |_| Vec::new(),
        ));
    }

    let now_sec = agora_sec();
    let visao = tauri::async_runtime::spawn_blocking(move || {
        let disponiveis = agentes_locais_disponiveis();
        montar_fila_projeto_com_consulta(
            &env,
            &repo,
            &dono,
            None,
            &delegacoes,
            delegacoes_corrompidas,
            &disponiveis,
            None,
            agora,
            |agentes| consultar_cotas_reais(&app, agentes, now_sec),
        )
    })
    .await
    .map_err(|_| "Falha ao calcular a fila do projeto.".to_string())?;

    Ok(visao)
}

#[tauri::command(async)]
pub async fn mc_fila_salvar_config(
    window: WebviewWindow,
    repo: String,
    habilitada: bool,
    pausada: bool,
    limite: Option<u32>,
    preferido: Option<AgentePermitido>,
) -> Result<ProjetoRegra, String> {
    crate::window_guard::only_hub(&window)?;
    mc_quadro::store_global().salvar_config_fila(
        &repo,
        habilitada,
        pausada,
        limite,
        preferido,
        agora_ms(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::delegar_contas::{Candidata, SemRecomendacao, Sugestao};
    use crate::launch::{LaunchError, LaunchResult};
    use crate::mc_delegar::{
        AmbienteDelegacao, CheckpointDelegacao, PedidoPrevia, ResumoDiff, StoreDelegar,
    };
    use crate::mc_quadro::{DependenciaTarefa, ModoDependencia, Reserva};
    use std::cell::Cell;
    use std::path::{Path, PathBuf};

    const REPO: &str = "dono/piloto";
    const NOW: u64 = 1_795_000_000;
    const NOW_MS: i64 = (NOW as i64) * 1_000;

    fn proj(habilitada: bool, pausada: bool, wip: u32, fila_lim: Option<u32>) -> ProjetoRegra {
        ProjetoRegra {
            repo: REPO.into(),
            agentes_permitidos: vec![
                AgentePermitido::Claude,
                AgentePermitido::Codex,
                AgentePermitido::Antigravity,
            ],
            wip_limit: wip,
            fila_habilitada: habilitada,
            fila_pausada: pausada,
            fila_limite: fila_lim,
            ..ProjetoRegra::default()
        }
    }

    fn tarefa(id: &str, estado: EstadoTarefa) -> TarefaTecnica {
        TarefaTecnica {
            task_id: id.into(),
            project_repo: REPO.into(),
            estado,
            objective: format!("Objetivo {id}"),
            version: 1,
            created_at: 100,
            updated_at: 100,
            ..TarefaTecnica::default()
        }
    }

    fn cota_ok(agente: AgentePermitido, sessao_livre: f64, semana_livre: f64) -> CotaAgente {
        CotaAgente {
            agente,
            estado: EstadoCota::Disponivel,
            sessao_livre_pct: Some(sessao_livre),
            semana_livre_pct: Some(semana_livre),
            lido_em_sec: Some(NOW),
            motivo: format!("5h {sessao_livre:.0}% livre; semana {semana_livre:.0}% livre"),
        }
    }

    // 1
    #[test]
    fn fila_desligada_por_padrao_e_compatibilidade_json_antigo() {
        let json_antigo = r#"{
            "schema_version": 1,
            "updated_at": 1,
            "projetos": [{
                "repo": "dono/piloto",
                "agentes_permitidos": ["claude"],
                "wip_limit": 3,
                "restricoes": []
            }],
            "tarefas": []
        }"#;
        let env: EnvelopeMc = serde_json::from_str(json_antigo).unwrap();
        assert!(!env.projetos[0].fila_habilitada);
        assert!(!env.projetos[0].fila_pausada);
        assert_eq!(env.projetos[0].fila_limite, None);
        assert_eq!(env.projetos[0].agente_preferido, None);

        let visao = montar_fila_projeto(
            &env,
            REPO,
            &RegrasDono::default(),
            None,
            &[],
            &[AgentePermitido::Claude],
            &[cota_ok(AgentePermitido::Claude, 80.0, 80.0)],
            None,
            NOW_MS,
        );
        assert!(!visao.habilitada);
        assert!(visao.itens.is_empty());
    }

    // 2
    #[test]
    fn fila_ordem_filtros_nao_consulta_cota_se_permissao_ou_dep_falhar() {
        let mut dep = tarefa("t-dep", EstadoTarefa::Pronto);
        dep.created_at = 1;
        let mut bloqueada = tarefa("t-bloq", EstadoTarefa::Pronto);
        bloqueada.created_at = 2;
        bloqueada.dependencias.push(DependenciaTarefa {
            task_id: "t-dep".into(),
            modo: ModoDependencia::Concluido,
            motivo_dispensa: None,
        });

        let mut p = proj(true, false, 3, None);
        p.agentes_permitidos = vec![AgentePermitido::Codex];
        let env = EnvelopeMc {
            projetos: vec![p],
            tarefas: vec![dep, bloqueada],
            ..EnvelopeMc::default()
        };

        let consultou = Cell::new(false);
        let visao = montar_fila_projeto_com_consulta(
            &env,
            REPO,
            &RegrasDono::default(),
            None,
            &[],
            false,
            // Codex (o único permitido) está ausente localmente -> não pode consultar cota.
            &[AgentePermitido::Claude],
            None,
            NOW_MS,
            |_| {
                consultou.set(true);
                vec![]
            },
        );
        assert!(!consultou.get());
        assert_eq!(visao.itens.len(), 1);
        assert_eq!(visao.itens[0].task_id, "t-dep");
        assert_eq!(
            visao.itens[0].recomendacao.bloqueio_tarefa.as_deref(),
            Some("sem_candidato_autorizado")
        );
    }

    // 3
    #[test]
    fn fila_exclui_human_only_adiado_backlog_e_cancelado() {
        let mut human = tarefa("t-human", EstadoTarefa::Pronto);
        human.human_only = true;
        let adiado = tarefa("t-adiado", EstadoTarefa::Adiado);
        let backlog = tarefa("t-backlog", EstadoTarefa::Backlog);
        let cancelado = tarefa("t-cancel", EstadoTarefa::Cancelado);
        let pronto = tarefa("t-pronto", EstadoTarefa::Pronto);

        let env = EnvelopeMc {
            projetos: vec![proj(true, false, 3, None)],
            tarefas: vec![human, adiado, backlog, cancelado, pronto],
            ..EnvelopeMc::default()
        };
        let visao = montar_fila_projeto(
            &env,
            REPO,
            &RegrasDono::default(),
            None,
            &[],
            &[AgentePermitido::Claude],
            &[cota_ok(AgentePermitido::Claude, 70.0, 60.0)],
            None,
            NOW_MS,
        );
        assert_eq!(visao.itens.len(), 1);
        assert_eq!(visao.itens[0].task_id, "t-pronto");
    }

    // 4
    #[test]
    fn fila_pausa_imediata_e_pausa_global_bloqueiam_recomendacao() {
        let t = tarefa("t-1", EstadoTarefa::Pronto);
        let p_pausado = proj(true, true, 3, None);
        let rec_pausa = avaliar_candidatos(
            &RegrasDono::default(),
            Some(&p_pausado),
            None,
            &t,
            std::slice::from_ref(&t),
            &[],
            ModoDelegacao::Escrever,
            None,
            &[AgentePermitido::Claude],
            &[cota_ok(AgentePermitido::Claude, 90.0, 90.0)],
            3,
            0,
            NOW_MS,
        );
        assert!(rec_pausa.recomendado.is_none());
        assert_eq!(rec_pausa.bloqueio_tarefa.as_deref(), Some("fila_pausada"));

        let p_ativo = proj(true, false, 3, None);
        let dono_pausado = RegrasDono {
            pausa_global: true,
            ..RegrasDono::default()
        };
        let rec_global = avaliar_candidatos(
            &dono_pausado,
            Some(&p_ativo),
            None,
            &t,
            std::slice::from_ref(&t),
            &[],
            ModoDelegacao::Escrever,
            None,
            &[AgentePermitido::Claude],
            &[cota_ok(AgentePermitido::Claude, 90.0, 90.0)],
            3,
            0,
            NOW_MS,
        );
        assert!(rec_global.recomendado.is_none());
        assert_eq!(rec_global.bloqueio_tarefa.as_deref(), Some("pausa_global"));
    }

    // 5
    #[test]
    fn fila_respeita_limite_por_projeto_e_wip() {
        let mut exec = tarefa("t-exec", EstadoTarefa::Executando);
        exec.reserva = Some(Reserva {
            titular_id: "dono".into(),
            origem: "manual".into(),
            reservado_em: 1,
            version_reserva: 1,
            expira_em: None,
            geracao: 1,
        });
        let exec2 = tarefa("t-exec2", EstadoTarefa::Executando);
        let pronto = tarefa("t-pronto", EstadoTarefa::Pronto);

        let env = EnvelopeMc {
            projetos: vec![proj(true, false, 4, Some(2))],
            tarefas: vec![exec, exec2, pronto],
            ..EnvelopeMc::default()
        };
        let visao = montar_fila_projeto(
            &env,
            REPO,
            &RegrasDono::default(),
            None,
            &[],
            &[AgentePermitido::Claude],
            &[cota_ok(AgentePermitido::Claude, 80.0, 80.0)],
            None,
            NOW_MS,
        );
        assert_eq!(visao.limite_efetivo, 2);
        assert_eq!(visao.em_andamento, 2);
        assert!(visao.itens.is_empty());
    }

    // 6
    #[test]
    fn fila_cota_vencida_ou_desconhecida_nunca_conta_como_disponivel() {
        // updated_at == 0 -> desconhecida
        let c_zero = normalizar_cota_claude(&ClaudeQuotaCache::default(), NOW, MAX_IDADE_COTA_SEC);
        assert_eq!(c_zero.estado, EstadoCota::Desconhecida);

        // leitura > 1h com reset já passado -> Vencida (nunca vira livre)
        let c_velha = ClaudeQuotaCache {
            session_pct: Some(95.0),
            session_resets_at: Some(NOW - 10),
            week_pct: Some(90.0),
            week_resets_at: Some(NOW - 10),
            updated_at: NOW - MAX_IDADE_COTA_SEC - 1,
        };
        let norm_velha = normalizar_cota_claude(&c_velha, NOW, MAX_IDADE_COTA_SEC);
        assert_eq!(norm_velha.estado, EstadoCota::Vencida);
        assert_eq!(norm_velha.sessao_livre_pct, None);

        // Codex sem mtime -> Desconhecida
        let codex_sem = CodexQuotaReading::default();
        assert_eq!(
            normalizar_cota_codex(&codex_sem, NOW, MAX_IDADE_COTA_SEC).estado,
            EstadoCota::Desconhecida
        );

        // Codex com mtime velho e resets_at passado -> Vencida (nunca vira livre)
        let codex_velho = CodexQuotaReading {
            session_used_pct: Some(99.0),
            session_resets_at: Some(NOW - 60),
            week_used_pct: Some(80.0),
            week_resets_at: Some(NOW - 60),
            mtime_sec: Some(NOW - MAX_IDADE_COTA_SEC - 5),
        };
        assert_eq!(
            normalizar_cota_codex(&codex_velho, NOW, MAX_IDADE_COTA_SEC).estado,
            EstadoCota::Vencida
        );

        // Antigravity indisponível -> Desconhecida com aviso honesto
        let agy_indisp = normalizar_cota_antigravity(&Consulta::Indisponivel("ausente"), NOW);
        assert_eq!(agy_indisp.estado, EstadoCota::Desconhecida);
        assert!(agy_indisp.motivo.contains(AVISO_ANTIGRAVITY));

        // Antigravity no_candidates -> Esgotada
        let agy_esg = normalizar_cota_antigravity(
            &Consulta::Sugestao(Sugestao {
                recommendation: None,
                alternatives: vec![],
                rejected: vec![],
                no_recommendation: Some(SemRecomendacao {
                    code: "no_candidates".into(),
                }),
            }),
            NOW,
        );
        assert_eq!(agy_esg.estado, EstadoCota::Esgotada);
    }

    // 7
    #[test]
    fn fila_janela_renovada_depois_da_leitura_nao_e_prova_de_folga() {
        let now = 10_000;
        let leitura = CodexQuotaReading {
            session_used_pct: Some(90.0),
            session_resets_at: Some(now - 60),
            week_used_pct: Some(40.0),
            week_resets_at: Some(now + 9_000),
            mtime_sec: Some(now - 600),
        };
        let cota = normalizar_cota_codex(&leitura, now, MAX_IDADE_COTA_SEC);
        assert_eq!(cota.sessao_livre_pct, None);
        assert_eq!(cota.semana_livre_pct, Some(60.0));

        let so_sessao = CodexQuotaReading {
            week_used_pct: None,
            week_resets_at: None,
            ..leitura
        };
        assert_eq!(
            normalizar_cota_codex(&so_sessao, now, MAX_IDADE_COTA_SEC).estado,
            EstadoCota::Desconhecida
        );
    }

    #[test]
    fn fila_reserva_do_dono_nao_tira_a_tarefa_e_reserva_externa_tira() {
        let mut tarefa = TarefaTecnica {
            task_id: "t-res".into(),
            project_repo: "dono/piloto".into(),
            estado: EstadoTarefa::Pronto,
            reserva: Some(mc_quadro::Reserva {
                titular_id: "hub-dono".into(),
                origem: "manual".into(),
                ..Default::default()
            }),
            ..TarefaTecnica::default()
        };
        let montar = |tarefa: &TarefaTecnica| {
            let env = EnvelopeMc {
                projetos: vec![ProjetoRegra {
                    repo: "dono/piloto".into(),
                    fila_habilitada: true,
                    fila_limite: Some(1),
                    ..ProjetoRegra::default()
                }],
                tarefas: vec![tarefa.clone()],
                ..EnvelopeMc::default()
            };
            montar_fila_projeto(
                &env,
                "dono/piloto",
                &RegrasDono::default(),
                None,
                &[],
                &[AgentePermitido::Codex],
                &[cota_ok(AgentePermitido::Codex, 80.0, 70.0)],
                None,
                NOW_MS,
            )
            .itens
        };
        assert_eq!(montar(&tarefa).len(), 1);

        // Escrita fora do escopo: `mc_delegar` recusaria, então a fila não sugere.
        tarefa.scope_out = vec!["escrever".into()];
        assert!(montar(&tarefa)[0].recomendacao.recomendado.is_none());
        tarefa.scope_out.clear();

        tarefa.reserva.as_mut().unwrap().origem = "mcp".into();
        assert!(montar(&tarefa).is_empty());
    }

    #[test]
    fn fila_pronto_para_previa_reflete_estado_da_reserva() {
        let sem_reserva = tarefa("t-sem-reserva", EstadoTarefa::Pronto);
        let mut com_reserva = tarefa("t-com-reserva", EstadoTarefa::Pronto);
        com_reserva.reserva = Some(mc_quadro::Reserva {
            titular_id: "hub-dono".into(),
            origem: "manual".into(),
            ..Default::default()
        });

        let env = EnvelopeMc {
            projetos: vec![proj(true, false, 3, None)],
            tarefas: vec![sem_reserva, com_reserva],
            ..EnvelopeMc::default()
        };
        let visao = montar_fila_projeto(
            &env,
            REPO,
            &RegrasDono::default(),
            None,
            &[],
            &[AgentePermitido::Codex],
            &[cota_ok(AgentePermitido::Codex, 80.0, 70.0)],
            None,
            NOW_MS,
        );
        assert_eq!(visao.itens.len(), 2);

        let item_sem = visao
            .itens
            .iter()
            .find(|i| i.task_id == "t-sem-reserva")
            .expect("tarefa sem reserva continua elegivel para recomendacao");
        assert!(!item_sem.pronto_para_previa);
        assert_eq!(
            item_sem.recomendacao.recomendado.as_ref().map(|r| r.agente),
            Some(AgentePermitido::Codex)
        );

        let item_com = visao
            .itens
            .iter()
            .find(|i| i.task_id == "t-com-reserva")
            .expect("tarefa reservada pelo dono deve aparecer na fila");
        assert!(item_com.pronto_para_previa);
    }

    #[test]
    fn fila_provedor_ausente_recusa_antes_da_cota() {
        let t = tarefa("t-1", EstadoTarefa::Pronto);
        let p = proj(true, false, 3, None);
        let rec = avaliar_candidatos(
            &RegrasDono::default(),
            Some(&p),
            None,
            &t,
            std::slice::from_ref(&t),
            &[],
            ModoDelegacao::Escrever,
            None,
            &[AgentePermitido::Codex],
            &[
                cota_ok(AgentePermitido::Claude, 99.0, 99.0),
                cota_ok(AgentePermitido::Codex, 60.0, 60.0),
            ],
            3,
            0,
            NOW_MS,
        );
        assert_eq!(
            rec.recomendado.as_ref().map(|r| r.agente),
            Some(AgentePermitido::Codex)
        );
        assert!(rec
            .recusados
            .iter()
            .any(|r| r.agente == AgentePermitido::Claude && r.codigo == "agente_ausente"));
    }

    // 8
    #[test]
    fn fila_disparo_incerto_bloqueia_nova_recomendacao_de_escrita() {
        let t = tarefa("t-1", EstadoTarefa::Pronto);
        let p = proj(true, false, 3, None);
        let incerta = RegistroDelegacao {
            id: "del-1".into(),
            task_id: "t-1".into(),
            project_repo: REPO.into(),
            estado: EstadoDelegacao::Incerta,
            modo: ModoDelegacao::Escrever,
            ..RegistroDelegacao::default()
        };
        let rec = avaliar_candidatos(
            &RegrasDono::default(),
            Some(&p),
            None,
            &t,
            std::slice::from_ref(&t),
            &[incerta],
            ModoDelegacao::Escrever,
            None,
            &[AgentePermitido::Claude],
            &[cota_ok(AgentePermitido::Claude, 80.0, 80.0)],
            3,
            0,
            NOW_MS,
        );
        assert!(rec.recomendado.is_none());
        assert_eq!(rec.bloqueio_tarefa.as_deref(), Some("disparo_incerto"));
    }

    // 9
    #[test]
    fn fila_preferencia_dono_nao_fura_restricao_nem_troca_conta() {
        let t = tarefa("t-1", EstadoTarefa::Pronto);
        let mut p = proj(true, false, 3, None);
        p.agentes_permitidos = vec![AgentePermitido::Antigravity];
        let agy = normalizar_cota_antigravity(
            &Consulta::Sugestao(Sugestao {
                recommendation: Some(Candidata {
                    alias: "agy-demo".into(),
                    provider_instance_id: "antigravity".into(),
                    reason: Some("margem".into()),
                }),
                alternatives: vec![],
                rejected: vec![],
                no_recommendation: None,
            }),
            NOW,
        );
        let rec = avaliar_candidatos(
            &RegrasDono::default(),
            Some(&p),
            None,
            &t,
            std::slice::from_ref(&t),
            &[],
            ModoDelegacao::Escrever,
            Some(AgentePermitido::Claude), // preferido, mas proibido no projeto
            &[AgentePermitido::Claude, AgentePermitido::Antigravity],
            &[cota_ok(AgentePermitido::Claude, 95.0, 95.0), agy],
            3,
            0,
            NOW_MS,
        );
        assert_eq!(
            rec.recomendado.as_ref().map(|r| r.agente),
            Some(AgentePermitido::Antigravity)
        );
        assert!(rec
            .recomendado
            .as_ref()
            .unwrap()
            .motivo
            .contains(AVISO_ANTIGRAVITY));
        assert!(rec
            .recusados
            .iter()
            .any(|r| r.agente == AgentePermitido::Claude && r.codigo == "agente_nao_permitido"));
    }

    // 10
    #[test]
    fn fila_motivo_legivel_presente_no_vencedor_e_nos_recusados() {
        let t = tarefa("t-1", EstadoTarefa::Pronto);
        let p = proj(true, false, 3, None);
        let codex_venc = normalizar_cota_codex(
            &CodexQuotaReading {
                session_used_pct: Some(10.0),
                session_resets_at: None,
                week_used_pct: Some(10.0),
                week_resets_at: None,
                mtime_sec: Some(NOW - MAX_IDADE_COTA_SEC - 10),
            },
            NOW,
            MAX_IDADE_COTA_SEC,
        );
        let rec = avaliar_candidatos(
            &RegrasDono::default(),
            Some(&p),
            None,
            &t,
            std::slice::from_ref(&t),
            &[],
            ModoDelegacao::Escrever,
            None,
            &[
                AgentePermitido::Claude,
                AgentePermitido::Codex,
                AgentePermitido::Antigravity,
            ],
            &[
                cota_ok(AgentePermitido::Claude, 70.0, 65.0),
                codex_venc,
                normalizar_cota_antigravity(&Consulta::Indisponivel("ausente"), NOW),
            ],
            3,
            0,
            NOW_MS,
        );
        let venc = rec.recomendado.unwrap();
        assert!(!venc.motivo.trim().is_empty());
        assert!(!rec.resumo_motivo.trim().is_empty());
        assert_eq!(rec.recusados.len(), 2);
        for r in &rec.recusados {
            assert!(!r.motivo.trim().is_empty());
        }
    }

    struct AmbienteCancelamento {
        base: PathBuf,
        cancelar_apos_preparar: bool,
    }

    impl AmbienteDelegacao for AmbienteCancelamento {
        fn agente_disponivel(&self, _: LaunchAgent) -> bool {
            true
        }
        fn git_status_sujo(&self, _: &Path) -> Result<bool, String> {
            Ok(false)
        }
        fn git_branch_atual(&self, _: &Path) -> Option<String> {
            Some("main".into())
        }
        fn git_head_sha(&self, _: &Path) -> Result<String, String> {
            Ok("a".repeat(40))
        }
        fn git_merge_base(&self, _: &Path, _: &str) -> Result<String, String> {
            Ok("a".repeat(40))
        }
        fn git_tree_fingerprint(&self, _: &Path) -> Result<String, String> {
            Ok("b".repeat(40))
        }
        fn git_diff_resumo(&self, _: &Path, _: &str, _: &str) -> Result<ResumoDiff, String> {
            Ok(ResumoDiff::default())
        }
        fn criar_worktree(&self, _: &Path, _: &Path, _: &str, _: &str) -> Result<(), String> {
            Ok(())
        }
        fn recarregar_tarefa(
            &self,
            task_id: &str,
        ) -> Result<(TarefaTecnica, Option<ProjetoRegra>, bool), crate::mc_delegar::ErroDelegar>
        {
            let mut t = tarefa(task_id, EstadoTarefa::Pronto);
            if self.cancelar_apos_preparar {
                t.estado = EstadoTarefa::Cancelado;
            }
            t.reserva = Some(Reserva {
                titular_id: "dono".into(),
                origem: "manual".into(),
                reservado_em: 1,
                version_reserva: 1,
                expira_em: None,
                geracao: 1,
            });
            let mut p = proj(true, false, 3, None);
            p.pasta_local = Some(self.base.to_string_lossy().into_owned());
            let _ = CheckpointDelegacao::default();
            Ok((t, Some(p), false))
        }
        fn lancar(&self, _: &Path, _: &str, _: LaunchAgent, _: bool) -> LaunchResult {
            LaunchResult {
                ok: false,
                error: Some(LaunchError::TerminalStartFailed),
            }
        }
        fn registrar_sessao(&self, _: &str, _: &str, _: &str, _: bool, _: Option<&str>) -> String {
            "card".into()
        }
        fn aviso_antigravity(&self) -> String {
            AVISO_ANTIGRAVITY.into()
        }
    }

    // 11
    #[test]
    fn fila_cancelamento_apos_listagem_bloqueia_no_preparar_ou_confirmar() {
        let dir = std::env::temp_dir().join(format!("lumen-mc09-cancel-{}", std::process::id()));
        let base = dir.join("repo");
        let worktrees = dir.join("worktrees");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&base).unwrap();
        std::fs::create_dir_all(&worktrees).unwrap();

        let store = StoreDelegar::abrir(dir.clone(), worktrees);
        let mut t = tarefa("t-cancel-after", EstadoTarefa::Pronto);
        t.reserva = Some(Reserva {
            titular_id: "dono".into(),
            origem: "manual".into(),
            reservado_em: 1,
            version_reserva: 1,
            expira_em: None,
            geracao: 1,
        });
        let mut p = proj(true, false, 3, None);
        p.pasta_local = Some(base.to_string_lossy().into_owned());

        let amb_ok = AmbienteCancelamento {
            base: base.clone(),
            cancelar_apos_preparar: false,
        };
        let pedido = PedidoPrevia {
            task_id: t.task_id.clone(),
            agente: AgentePermitido::Claude,
            modo: ModoDelegacao::Planejar,
            prompt: "Planejar a tarefa".into(),
            idempotency_key: Some("idem-mc09-cancel".into()),
        };
        let previa = store
            .preparar(&t, Some(&p), &pedido, false, &amb_ok, 1000)
            .unwrap();

        // Tarefa é cancelada antes do confirmar.
        let mut t_cancel = t.clone();
        t_cancel.estado = EstadoTarefa::Cancelado;
        let amb_cancel = AmbienteCancelamento {
            base,
            cancelar_apos_preparar: true,
        };
        let err = store
            .confirmar(
                &previa.token,
                &previa.idempotency_key,
                &t_cancel,
                Some(&p),
                false,
                &amb_cancel,
                2000,
            )
            .unwrap_err();
        assert_eq!(err.codigo, "tarefa_cancelada");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn fila_lease_mcp_expirado_volta_para_fila_e_libera_wip() {
        let mut mcp_expirada = tarefa("t-mcp", EstadoTarefa::Pronto);
        mcp_expirada.created_at = 1;
        mcp_expirada.reserva = Some(Reserva {
            titular_id: "mcp-a".into(),
            origem: "mcp".into(),
            reservado_em: 1_000,
            version_reserva: 1,
            expira_em: Some(61_000),
            geracao: 1,
        });
        let mut irma = tarefa("t-irma", EstadoTarefa::Pronto);
        irma.created_at = 2;

        let env = EnvelopeMc {
            projetos: vec![proj(true, false, 1, Some(1))],
            tarefas: vec![mcp_expirada.clone(), irma],
            ..EnvelopeMc::default()
        };

        // Enquanto o lease MCP está ativo, t-mcp fica bloqueada e t-irma sofre wip_excedido.
        let visao_ativa = montar_fila_projeto(
            &env,
            REPO,
            &RegrasDono::default(),
            None,
            &[],
            &[AgentePermitido::Claude],
            &[cota_ok(AgentePermitido::Claude, 80.0, 80.0)],
            None,
            60_999,
        );
        assert_eq!(visao_ativa.em_andamento, 1);
        assert!(visao_ativa.itens.is_empty());

        let rec_ativa = avaliar_candidatos(
            &RegrasDono::default(),
            Some(&env.projetos[0]),
            None,
            &mcp_expirada,
            &env.tarefas,
            &[],
            ModoDelegacao::Escrever,
            None,
            &[AgentePermitido::Claude],
            &[cota_ok(AgentePermitido::Claude, 80.0, 80.0)],
            1,
            0,
            60_999,
        );
        assert_eq!(
            rec_ativa.bloqueio_tarefa.as_deref(),
            Some("reserva_externa")
        );

        // Após o vencimento do lease MCP, ambas entram na fila e em_andamento zera.
        let visao_expirada = montar_fila_projeto(
            &env,
            REPO,
            &RegrasDono::default(),
            None,
            &[],
            &[AgentePermitido::Claude],
            &[cota_ok(AgentePermitido::Claude, 80.0, 80.0)],
            None,
            61_000,
        );
        assert_eq!(visao_expirada.em_andamento, 0);
        let ids: Vec<&str> = visao_expirada
            .itens
            .iter()
            .map(|i| i.task_id.as_str())
            .collect();
        assert_eq!(ids, vec!["t-mcp", "t-irma"]);

        // Tarefa em Executando com lease expirado continua contando WIP e bloqueada como escritor_ativo.
        let mut exec_exp = mcp_expirada;
        exec_exp.estado = EstadoTarefa::Executando;
        let env_exec = EnvelopeMc {
            projetos: vec![proj(true, false, 1, Some(1))],
            tarefas: vec![exec_exp.clone(), tarefa("t-outra", EstadoTarefa::Pronto)],
            ..EnvelopeMc::default()
        };
        let visao_exec = montar_fila_projeto(
            &env_exec,
            REPO,
            &RegrasDono::default(),
            None,
            &[],
            &[AgentePermitido::Claude],
            &[cota_ok(AgentePermitido::Claude, 80.0, 80.0)],
            None,
            61_000,
        );
        assert_eq!(visao_exec.em_andamento, 1);
        assert!(visao_exec.itens.is_empty());

        let rec_exec = avaliar_candidatos(
            &RegrasDono::default(),
            Some(&env_exec.projetos[0]),
            None,
            &exec_exp,
            &env_exec.tarefas,
            &[],
            ModoDelegacao::Escrever,
            None,
            &[AgentePermitido::Claude],
            &[cota_ok(AgentePermitido::Claude, 80.0, 80.0)],
            1,
            0,
            61_000,
        );
        assert_eq!(rec_exec.bloqueio_tarefa.as_deref(), Some("escritor_ativo"));
    }
}
