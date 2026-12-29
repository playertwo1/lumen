// Executa uma rotina aprovada, passo a passo (J9.6, J9.7, J9.8). Cada passo passa pelo mesmo
// caminho de qualquer chamada de ferramenta (`invoke_tool_observed`): pausa, schema, simulação,
// permissão (o risco alto pede clique **toda vez**, também aqui), execução, verificação e
// registro. Para no primeiro passo que não terminar bem; os seguintes não rodam. Sem modelo.
// Nenhum log aqui: o chamador grava só frases fixas.

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use serde_json::Value;

use super::modelo::{Loja, Rotina};
use crate::mochi::chat_bridge::{format_tool_result_xml, RunStateSink, SinkProgressObserver};
use crate::mochi::guardas::{
    chave_chamada, reparar_argumentos, Guardas, Prazo, PrazoObserver, MAX_RODADAS_ROTINA,
    PRAZO_TURNO,
};
use crate::mochi::permissions::{
    ApprovalFuture, ApprovalPromptRequest, ApprovalRequester, UserApprovalReply,
};
use crate::mochi::registry::{RiskLevel, ToolContext, ToolError, ToolRegistry};
use crate::mochi::sanitize::sanitize_external_text;
use crate::mochi::{MochiRunState, MochiRunStatePayload, MochiRuntime, UnattendedToolOutcome};

/// Como a ativação terminou.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Fim {
    Concluida,
    /// Em modo desacompanhado, o passo (1, 2…) exige confirmação explícita em "Esperando você".
    AguardandoAprovacao(usize),
    /// O passo (1, 2…) falhou, foi negado ou expirou.
    Falhou(usize),
    Pausada,
    Cancelada,
    Prazo,
    /// Cinco resultados iguais seguidos.
    Iguais,
    /// Passou do teto de rodadas.
    Teto,
    /// Não aprovada, mudou ou ficou inválida: nada rodou.
    NaoRodou,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Estado {
    Feito,
    AguardandoAprovacao,
    Falhou(String),
    NaoRodou,
}

/// Dados congelados de um passo que parou para confirmação em "Esperando você".
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PassoPendente {
    /// Índice 0-based do passo em `rotina.passos`.
    pub indice: usize,
    pub ferramenta: String,
    pub argumentos: Value,
    pub risco: RiskLevel,
    /// Resumo curto e higienizado da simulação (`dry_run`).
    pub resumo_simulacao: String,
    /// Ferramentas dos passos seguintes que não rodaram automaticamente.
    pub passos_restantes: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Relato {
    pub fim: Fim,
    /// Por que não rodou, quando `fim` é `NaoRodou`.
    pub motivo: Option<String>,
    pub passos: Vec<(String, Estado)>,
    /// Resumos efêmeros e higienizados de passos somente leitura (nunca vão ao disco nem ao log).
    pub resumos: Vec<String>,
    /// Passo preparado para confirmação em "Esperando você", quando `fim` é `AguardandoAprovacao`.
    pub pendente: Option<PassoPendente>,
}

impl Relato {
    pub(super) fn nao_rodou(motivo: String) -> Self {
        Self {
            fim: Fim::NaoRodou,
            motivo: Some(motivo),
            passos: Vec::new(),
            resumos: Vec::new(),
            pendente: None,
        }
    }

    /// O código curto que fica guardado e vai ao log.
    pub fn codigo(&self) -> &'static str {
        match self.fim {
            Fim::Concluida => "concluida",
            Fim::AguardandoAprovacao(_) => "aguardando_aprovacao",
            Fim::Falhou(_) => "falhou",
            Fim::Pausada => "pausada",
            Fim::Cancelada => "cancelada",
            Fim::Prazo => "prazo",
            Fim::Iguais => "iguais",
            Fim::Teto => "teto",
            Fim::NaoRodou => "nao_rodou",
        }
    }

    pub fn passo_que_parou(&self) -> Option<usize> {
        match self.fim {
            Fim::Falhou(n) | Fim::AguardandoAprovacao(n) => Some(n),
            _ => None,
        }
    }

    /// Categoria fixa e redigida do motivo da falha (nunca devolve erro bruto nem dado privado).
    pub fn erro_categoria(&self) -> Option<&'static str> {
        match self.fim {
            Fim::Falhou(n) => {
                let msg = n
                    .checked_sub(1)
                    .and_then(|idx| self.passos.get(idx))
                    .and_then(|(_, e)| match e {
                        Estado::Falhou(m) => Some(m.as_str()),
                        _ => None,
                    })
                    .unwrap_or("");
                Some(classificar_erro_passo(msg))
            }
            Fim::NaoRodou => self.motivo.as_deref().map(classificar_motivo_nao_rodou),
            Fim::Concluida
            | Fim::AguardandoAprovacao(_)
            | Fim::Pausada
            | Fim::Cancelada
            | Fim::Prazo
            | Fim::Iguais
            | Fim::Teto => None,
        }
    }

    /// O texto para o dono: o que foi feito, o que falhou e o que não rodou.
    pub fn texto(&self, nome: &str) -> String {
        let feitos: Vec<&str> = self
            .passos
            .iter()
            .filter(|(_, e)| *e == Estado::Feito)
            .map(|(f, _)| f.as_str())
            .collect();
        let faltou: Vec<&str> = self
            .passos
            .iter()
            .filter(|(_, e)| *e == Estado::NaoRodou)
            .map(|(f, _)| f.as_str())
            .collect();
        let cabeca = match &self.fim {
            Fim::Concluida => {
                let mut texto = format!(
                    "Rotina \"{nome}\" concluída: {} passo(s) feitos.",
                    feitos.len()
                );
                if !self.resumos.is_empty() {
                    texto.push('\n');
                    texto.push_str(&self.resumos.join("\n"));
                }
                return texto;
            }
            Fim::NaoRodou => {
                return format!(
                    "A rotina \"{nome}\" não rodou: {}",
                    self.motivo.as_deref().unwrap_or("não pôde começar.")
                )
            }
            Fim::AguardandoAprovacao(n) => {
                format!(
                    "A rotina \"{nome}\" parou no passo {n} para aguardar sua confirmação em Esperando você."
                )
            }
            Fim::Falhou(n) => {
                let erro = self
                    .passos
                    .get(n - 1)
                    .and_then(|(_, e)| {
                        if let Estado::Falhou(m) = e {
                            Some(m.as_str())
                        } else {
                            None
                        }
                    })
                    .unwrap_or("");
                format!("A rotina \"{nome}\" parou no passo {n}: {erro}")
            }
            Fim::Pausada => format!("A rotina \"{nome}\" parou: o Lumen está em pausa."),
            Fim::Cancelada => format!("A rotina \"{nome}\" foi cancelada."),
            Fim::Prazo => format!(
                "A rotina \"{nome}\" parou: o limite de {} s acabou.",
                PRAZO_TURNO.as_secs()
            ),
            Fim::Iguais => {
                format!("A rotina \"{nome}\" parou: a mesma resposta voltou várias vezes seguidas.")
            }
            Fim::Teto => format!(
                "A rotina \"{nome}\" parou: cheguei ao teto de {MAX_RODADAS_ROTINA} rodadas."
            ),
        };
        let mut texto = cabeca;
        texto.push_str(&if feitos.is_empty() {
            " Nada foi feito.".to_string()
        } else {
            format!(" Feito: {}.", feitos.join(", "))
        });
        if !faltou.is_empty() {
            texto.push_str(&format!(" Não rodou: {}.", faltou.join(", ")));
        }
        if !self.resumos.is_empty() {
            texto.push('\n');
            texto.push_str(&self.resumos.join("\n"));
        }
        texto
    }
}

/// Mapeia o texto de `Estado::Falhou` para um código fixo e redigido (nunca persiste texto bruto).
fn classificar_erro_passo(msg: &str) -> &'static str {
    let m = msg.trim();
    if m.starts_with("Permissão negada") {
        "permissao_negada"
    } else if m.starts_with("Tempo limite esgotado") {
        "tempo_esgotado"
    } else if m.starts_with("Pré-requisito ausente") {
        "pre_requisito_ausente"
    } else if m.starts_with("Ferramenta desconhecida") || m.starts_with("Ferramenta desabilitada") {
        "ferramenta_indisponivel"
    } else if m.starts_with("Argumentos inválidos") {
        "argumentos_invalidos"
    } else if m.starts_with("A verificação pós-execução falhou") {
        "verificacao_falhou"
    } else if m.contains("repete um passo anterior") {
        "passo_repetido"
    } else {
        "erro_execucao"
    }
}

/// Mapeia `relato.motivo` (quando `fim == NaoRodou`) para um código fixo e redigido.
fn classificar_motivo_nao_rodou(motivo: &str) -> &'static str {
    let m = motivo.trim();
    if m.contains("espera a sua aprovação") {
        "nao_aprovada"
    } else if m.contains("desconhecida ou desligada") || m.contains("não pode ser passo") {
        "ferramenta_indisponivel"
    } else {
        "rotina_invalida"
    }
}

/// Monta um resumo curto, efêmero e higienizado para passos de leitura do assistente.
/// Conteúdo externo (web e tela) é sempre marcado como dado externo não confiável.
pub(crate) fn resumo_leitura(ferramenta: &str, saida: &Value) -> Option<String> {
    match ferramenta {
        crate::tasks::ferramentas::BUSCAR_ID => {
            let total = saida.get("total").and_then(Value::as_u64).unwrap_or(0);
            if total == 0 {
                return Some("tarefas_buscar: nenhuma tarefa encontrada.".to_string());
            }
            let titulos: Vec<String> = saida
                .get("tarefas")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(|item| item.get("titulo").and_then(Value::as_str))
                .map(|titulo| sanitize_external_text(titulo, 60))
                .filter(|t| !t.is_empty())
                .take(3)
                .collect();
            if titulos.is_empty() {
                Some(format!("tarefas_buscar: {total} tarefa(s)."))
            } else {
                let extra = if total as usize > titulos.len() {
                    ", …"
                } else {
                    ""
                };
                Some(format!(
                    "tarefas_buscar: {total} tarefa(s) ({}{extra}).",
                    titulos.join(", ")
                ))
            }
        }
        crate::web::leitura::ID => {
            let fonte = saida
                .get("fonte")
                .and_then(Value::as_str)
                .map(|s| sanitize_external_text(s, 120))
                .filter(|s| !s.is_empty());
            let trecho = saida
                .get("texto")
                .and_then(Value::as_str)
                .map(|s| sanitize_external_text(s, 160))
                .filter(|s| !s.is_empty())?;
            match fonte {
                Some(f) => Some(format!("ler_pagina (dado externo de {f}): {trecho}")),
                None => Some(format!("ler_pagina (dado externo): {trecho}")),
            }
        }
        crate::computer_use::leitura::ID => {
            if let Some(janelas) = saida.get("janelas").and_then(Value::as_array) {
                return Some(format!(
                    "ler_tela (dado externo): {} janela(s).",
                    janelas.len()
                ));
            }
            if let Some(elementos) = saida.get("elementos").and_then(Value::as_array) {
                let app = saida
                    .get("app")
                    .and_then(Value::as_str)
                    .map(|s| sanitize_external_text(s, 40))
                    .filter(|s| !s.is_empty());
                return match app {
                    Some(a) => Some(format!(
                        "ler_tela (dado externo de {a}): {} elemento(s).",
                        elementos.len()
                    )),
                    None => Some(format!(
                        "ler_tela (dado externo): {} elemento(s).",
                        elementos.len()
                    )),
                };
            }
            None
        }
        _ => None,
    }
}

struct Guarda<'a> {
    runtime: &'a MochiRuntime,
    run_id: u64,
}

impl Drop for Guarda<'_> {
    fn drop(&mut self) {
        self.runtime.finish_run(self.run_id);
    }
}

/// Modo de execução de uma rotina:
/// - `Interativa`: pedidos manuais do Hub ou chat usam aprovação ao vivo na ilha;
/// - `Desacompanhada`: gatilhos por horário ou vigia executam passos seguros e preparam o primeiro
///   passo que exige aprovação em "Esperando você", sem bloquear no pipe.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ModoExecucao {
    Interativa,
    Desacompanhada,
}

/// Solicitante de uso único que representa o clique explícito do dono num cartão "Esperando você".
/// Sempre passa por `PermissionEngine::authorize_with_guard`, devolve apenas `AllowOnce` (nunca
/// `AllowAlways`, protegendo `RiskLevel::High`) e só autoriza a ferramenta e o risco esperados.
pub struct ConfirmedCardApprovalRequester {
    expected_tool_id: String,
    expected_risk: RiskLevel,
    used: AtomicBool,
}

impl ConfirmedCardApprovalRequester {
    pub fn new(expected_tool_id: String, expected_risk: RiskLevel) -> Self {
        Self {
            expected_tool_id,
            expected_risk,
            used: AtomicBool::new(false),
        }
    }
}

impl ApprovalRequester for ConfirmedCardApprovalRequester {
    fn request<'a>(&'a self, prompt: ApprovalPromptRequest) -> ApprovalFuture<'a> {
        let allowed = !self.used.swap(true, Ordering::SeqCst)
            && prompt.tool_id == self.expected_tool_id
            && prompt.risk == self.expected_risk;
        Box::pin(async move {
            if allowed {
                UserApprovalReply::AllowOnce
            } else {
                UserApprovalReply::Deny
            }
        })
    }
}

/// Roda a rotina `id` da loja em modo interativo. A loja é só lida aqui; quem chama grava o resultado.
pub async fn executar(
    runtime: &MochiRuntime,
    tool_ctx: &ToolContext,
    requester_builder: impl FnOnce(u64) -> Box<dyn ApprovalRequester>,
    sink: &dyn RunStateSink,
    rotina: &Rotina,
    registro: &ToolRegistry,
    prazo_total: Duration,
) -> Relato {
    executar_com_modo(
        runtime,
        tool_ctx,
        Some(requester_builder),
        sink,
        rotina,
        registro,
        prazo_total,
        ModoExecucao::Interativa,
        0,
        Vec::new(),
    )
    .await
}

/// Roda a rotina em modo desacompanhado (horário ou vigia): passos seguros (`Low` ou `Medium` em
/// `alwaysAllow`) rodam direto; o primeiro passo que exige confirmação para em
/// `Fim::AguardandoAprovacao(n)` sem bloquear no pipe ao vivo.
pub async fn executar_desacompanhada(
    runtime: &MochiRuntime,
    tool_ctx: &ToolContext,
    sink: &dyn RunStateSink,
    rotina: &Rotina,
    registro: &ToolRegistry,
    prazo_total: Duration,
) -> Relato {
    executar_com_modo(
        runtime,
        tool_ctx,
        Option::<fn(u64) -> Box<dyn ApprovalRequester>>::None,
        sink,
        rotina,
        registro,
        prazo_total,
        ModoExecucao::Desacompanhada,
        0,
        Vec::new(),
    )
    .await
}

/// Retoma a execução de uma rotina em modo desacompanhado a partir de `proximo_indice`
/// (`step_index + 1..N`), preservando resumos anteriores, guarda de passos já executados,
/// pausa, cancelamento e prazo.
#[allow(clippy::too_many_arguments)]
pub async fn retomar_desacompanhada(
    runtime: &MochiRuntime,
    tool_ctx: &ToolContext,
    sink: &dyn RunStateSink,
    rotina: &Rotina,
    registro: &ToolRegistry,
    prazo_total: Duration,
    proximo_indice: usize,
    resumos_anteriores: Vec<String>,
) -> Relato {
    executar_com_modo(
        runtime,
        tool_ctx,
        Option::<fn(u64) -> Box<dyn ApprovalRequester>>::None,
        sink,
        rotina,
        registro,
        prazo_total,
        ModoExecucao::Desacompanhada,
        proximo_indice,
        resumos_anteriores,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
async fn executar_com_modo(
    runtime: &MochiRuntime,
    tool_ctx: &ToolContext,
    requester_builder: Option<impl FnOnce(u64) -> Box<dyn ApprovalRequester>>,
    sink: &dyn RunStateSink,
    rotina: &Rotina,
    registro: &ToolRegistry,
    prazo_total: Duration,
    modo: ModoExecucao,
    inicio: usize,
    resumos_iniciais: Vec<String>,
) -> Relato {
    // Confere de novo, na hora de rodar: aprovada, com o conteúdo aprovado e ainda válida.
    let mut loja = Loja::default();
    loja.rotinas.push(rotina.clone());
    if let Err(motivo) = loja.pode_rodar(&rotina.id, registro) {
        return Relato::nao_rodou(motivo);
    }

    let (run_id, cancel_rx) = runtime.begin_run();
    let _guarda = Guarda { runtime, run_id };
    let requester = requester_builder.map(|builder| builder(run_id));
    let prazo = Prazo::novo(prazo_total);
    let sink_observer = SinkProgressObserver::new(sink);
    let observer = PrazoObserver {
        inner: &sink_observer,
        prazo: &prazo,
    };
    let mut guardas = Guardas::novo();

    let inicio = inicio.min(rotina.passos.len());
    let mut passos: Vec<(String, Estado)> = rotina
        .passos
        .iter()
        .enumerate()
        .map(|(idx, p)| {
            let estado = if idx < inicio {
                Estado::Feito
            } else {
                Estado::NaoRodou
            };
            (p.ferramenta.clone(), estado)
        })
        .collect();
    for passo in rotina.passos.iter().take(inicio) {
        let argumentos = match registro.definition(&passo.ferramenta) {
            Some(d) => reparar_argumentos(&d.input_schema, &passo.argumentos),
            None => passo.argumentos.clone(),
        };
        let chave = chave_chamada(&passo.ferramenta, &argumentos);
        guardas.lembrar(chave, String::new());
    }
    let mut resumos: Vec<String> = resumos_iniciais;
    let mut pendente: Option<PassoPendente> = None;
    sink.emit(MochiRunStatePayload {
        state: MochiRunState::Thinking,
        tool: None,
        detail: None,
    });

    let mut fim = Fim::Concluida;
    for (i, passo) in rotina.passos.iter().enumerate().skip(inicio) {
        if *cancel_rx.borrow() {
            fim = Fim::Cancelada;
            break;
        }
        if runtime.is_paused(tool_ctx) {
            fim = Fim::Pausada;
            break;
        }
        if prazo.estourou() {
            fim = Fim::Prazo;
            break;
        }
        if guardas.nova_rodada(MAX_RODADAS_ROTINA).is_some() {
            fim = Fim::Teto;
            break;
        }
        let argumentos = match registro.definition(&passo.ferramenta) {
            Some(d) => reparar_argumentos(&d.input_schema, &passo.argumentos),
            None => passo.argumentos.clone(),
        };
        let chave = chave_chamada(&passo.ferramenta, &argumentos);
        if guardas.resultado_anterior(&chave).is_some() {
            passos[i].1 = Estado::Falhou("repete um passo anterior".into());
            fim = Fim::Falhou(i + 1);
            break;
        }
        let resultado = match modo {
            ModoExecucao::Interativa => {
                let Some(req) = requester.as_ref() else {
                    passos[i].1 = Estado::Falhou("solicitante de aprovação ausente".into());
                    fim = Fim::Falhou(i + 1);
                    break;
                };
                runtime
                    .invoke_tool_observed(
                        &passo.ferramenta,
                        argumentos,
                        tool_ctx,
                        req.as_ref(),
                        cancel_rx.clone(),
                        Some(&observer),
                    )
                    .await
            }
            ModoExecucao::Desacompanhada => {
                let pre_auth = if rotina.aprovada() {
                    rotina.pre_auth_para_passo(i)
                } else {
                    None
                };
                match runtime
                    .invoke_tool_unattended(
                        &passo.ferramenta,
                        argumentos.clone(),
                        tool_ctx,
                        cancel_rx.clone(),
                        Some(&observer),
                        pre_auth.as_ref(),
                    )
                    .await
                {
                    Ok(UnattendedToolOutcome::Executed(saida)) => Ok(saida),
                    Ok(UnattendedToolOutcome::NeedsApproval {
                        risk,
                        dry_run_summary,
                    }) => {
                        prazo.retomar();
                        passos[i].1 = Estado::AguardandoAprovacao;
                        fim = Fim::AguardandoAprovacao(i + 1);
                        pendente = Some(PassoPendente {
                            indice: i,
                            ferramenta: passo.ferramenta.clone(),
                            argumentos,
                            risco: risk,
                            resumo_simulacao: sanitize_external_text(&dry_run_summary, 240),
                            passos_restantes: rotina.passos[i + 1..]
                                .iter()
                                .map(|p| p.ferramenta.clone())
                                .collect(),
                        });
                        break;
                    }
                    Err(erro) => Err(erro),
                }
            }
        };
        prazo.retomar();
        let xml = format_tool_result_xml(&passo.ferramenta, &resultado);
        guardas.lembrar(chave, String::new());
        match resultado {
            Ok(saida) => {
                passos[i].1 = Estado::Feito;
                if let Some(resumo) = resumo_leitura(&passo.ferramenta, &saida.output) {
                    resumos.push(resumo);
                }
                if guardas.observar(&xml).is_some() {
                    fim = Fim::Iguais;
                    break;
                }
            }
            Err(ToolError::Cancelled) => {
                fim = Fim::Cancelada;
                break;
            }
            Err(ToolError::Paused) => {
                fim = Fim::Pausada;
                break;
            }
            Err(erro) => {
                passos[i].1 = Estado::Falhou(erro.to_string());
                fim = Fim::Falhou(i + 1);
                break;
            }
        }
    }

    let estado = match fim {
        Fim::Concluida | Fim::AguardandoAprovacao(_) => MochiRunState::Done,
        _ => MochiRunState::Failed,
    };
    sink.emit(MochiRunStatePayload {
        state: estado,
        tool: None,
        detail: None,
    });
    Relato {
        fim,
        motivo: None,
        passos,
        resumos,
        pendente,
    }
}

/// Registra na `PolicyState` o resultado de uma execução de rotina (conclusão, parada em
/// checkpoint `AguardandoAprovacao` ou falha/interrupção), usando alvo opaco derivado apenas do
/// `routine_id` (nunca nome, argumentos ou saída).
pub fn registrar_resultado_na_politica(
    policy: &mut crate::proativo::politica::PolicyState,
    routine_id: &str,
    fim: &Fim,
    now_ms: i64,
) {
    use crate::proativo::politica::{AlertType, Outcome};
    let alvo = format!("rotina:{routine_id}");
    match fim {
        Fim::Concluida => {
            policy.record_outcome_only(AlertType::Resumo, Some(&alvo), Outcome::Clicou, now_ms);
        }
        Fim::AguardandoAprovacao(_) => {
            policy.record_outcome_only(AlertType::Resumo, Some(&alvo), Outcome::Adiou, now_ms);
        }
        Fim::Falhou(_)
        | Fim::Prazo
        | Fim::Iguais
        | Fim::Teto
        | Fim::NaoRodou
        | Fim::Cancelada
        | Fim::Pausada => {
            policy.record_outcome_only(AlertType::Resumo, Some(&alvo), Outcome::Pulou, now_ms);
        }
    }
}

/// Executa um único passo de ferramenta pelo mesmo caminho de `executar` (`invoke_tool_observed`),
/// sem modelo: pausa, cancelamento, reparo de argumentos pelo schema, simulação, permissão,
/// execução, verificação e registro. Usado pelo coordenador de missões (`proativo::coordenador`).
#[allow(clippy::too_many_arguments)]
pub async fn executar_passo_unico(
    runtime: &MochiRuntime,
    tool_ctx: &ToolContext,
    requester_builder: impl FnOnce(u64) -> Box<dyn ApprovalRequester>,
    sink: &dyn RunStateSink,
    ferramenta: &str,
    argumentos: serde_json::Value,
    registro: &ToolRegistry,
    prazo_total: Duration,
) -> Result<(), ToolError> {
    let (run_id, cancel_rx) = runtime.begin_run();
    let _guarda = Guarda { runtime, run_id };
    if *cancel_rx.borrow() {
        return Err(ToolError::Cancelled);
    }
    if runtime.is_paused(tool_ctx) {
        return Err(ToolError::Paused);
    }
    let requester = requester_builder(run_id);
    let prazo = Prazo::novo(prazo_total);
    let sink_observer = SinkProgressObserver::new(sink);
    let observer = PrazoObserver {
        inner: &sink_observer,
        prazo: &prazo,
    };
    sink.emit(MochiRunStatePayload {
        state: MochiRunState::Thinking,
        tool: Some(ferramenta.to_string()),
        detail: None,
    });
    let argumentos = match registro.definition(ferramenta) {
        Some(d) => reparar_argumentos(&d.input_schema, &argumentos),
        None => argumentos,
    };
    let resultado = runtime
        .invoke_tool_observed(
            ferramenta,
            argumentos,
            tool_ctx,
            requester.as_ref(),
            cancel_rx,
            Some(&observer),
        )
        .await;
    prazo.retomar();
    let estado = if resultado.is_ok() {
        MochiRunState::Done
    } else {
        MochiRunState::Failed
    };
    sink.emit(MochiRunStatePayload {
        state: estado,
        tool: Some(ferramenta.to_string()),
        detail: None,
    });
    resultado.map(|_| ())
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;

    use serde_json::json;

    use super::super::modelo::testes::{registro, rodou};
    use super::super::modelo::{Entrada, Passo};
    use super::*;
    use crate::mochi::audit::AuditLog;
    use crate::mochi::chat_bridge::MemoryRunStateSink;
    use crate::mochi::permissions::{
        ApprovalFuture, ApprovalPromptRequest, PermissionEngine, UserApprovalReply,
        PERMISSIONS_FILE_NAME,
    };

    fn passo(f: &str, etiqueta: &str) -> Passo {
        Passo {
            ferramenta: f.into(),
            argumentos: json!({ "etiqueta": etiqueta }),
        }
    }

    /// Conta os pedidos de clique e responde sempre o mesmo.
    struct Cliques {
        resposta: UserApprovalReply,
        pedidos: Arc<AtomicUsize>,
    }

    impl ApprovalRequester for Cliques {
        fn request<'a>(&'a self, _prompt: ApprovalPromptRequest) -> ApprovalFuture<'a> {
            self.pedidos.fetch_add(1, Ordering::SeqCst);
            let r = self.resposta;
            Box::pin(async move { r })
        }
    }

    fn runtime(tag: &str) -> (std::path::PathBuf, MochiRuntime) {
        static SEQ: AtomicUsize = AtomicUsize::new(0);
        let dir = std::env::temp_dir().join(format!(
            "lumen-rotinas-exec-{tag}-{}-{}",
            std::process::id(),
            SEQ.fetch_add(1, Ordering::SeqCst)
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join(PERMISSIONS_FILE_NAME),
            "{\"version\":1,\"alwaysAllow\":[]}\n",
        )
        .unwrap();
        let engine = Arc::new(PermissionEngine::load_from(dir.join(PERMISSIONS_FILE_NAME)));
        let rt = MochiRuntime::new_with_parts(
            Arc::new(registro()),
            engine,
            Arc::new(AuditLog::new_in_memory()),
        );
        (dir, rt)
    }

    /// Salva e aprova uma rotina com estes passos.
    fn aprovada(nome: &str, passos: Vec<Passo>) -> Rotina {
        let mut loja = Loja::default();
        let id = loja
            .salvar(
                Entrada {
                    id: None,
                    nome: nome.into(),
                    passos,
                    horario: None,
                    vigia: None,
                },
                &registro(),
                1_796_000_000_000,
            )
            .unwrap();
        let imp = loja.achar(&id).unwrap().impressao();
        loja.aprovar(&id, &imp, &registro(), 1_796_000_000_000)
            .unwrap();
        loja.achar(&id).unwrap().clone()
    }

    fn rodar(
        rt: &MochiRuntime,
        rotina: &Rotina,
        resposta: UserApprovalReply,
        pedidos: &Arc<AtomicUsize>,
        prazo: Duration,
    ) -> Relato {
        let pedidos = pedidos.clone();
        let sink = MemoryRunStateSink::default();
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(executar(
                rt,
                &ToolContext::new(),
                move |_| Box::new(Cliques { resposta, pedidos }),
                &sink,
                rotina,
                &registro(),
                prazo,
            ))
    }

    fn sem_cliques() -> Arc<AtomicUsize> {
        Arc::new(AtomicUsize::new(0))
    }

    #[test]
    fn steps_run_in_order_and_the_report_says_so() {
        let (dir, rt) = runtime("ordem");
        let r = aprovada(
            "ordem",
            vec![
                passo("t_baixo", "ord-1"),
                passo("t_baixo", "ord-2"),
                passo("t_baixo", "ord-3"),
            ],
        );
        let relato = rodar(
            &rt,
            &r,
            UserApprovalReply::AllowOnce,
            &sem_cliques(),
            PRAZO_TURNO,
        );
        assert_eq!(relato.fim, Fim::Concluida);
        assert_eq!(
            rodou("ord-"),
            vec!["t_baixo:ord-1", "t_baixo:ord-2", "t_baixo:ord-3"]
        );
        assert!(relato.texto("ordem").contains("concluída: 3"));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_failure_in_step_two_stops_steps_three_and_four() {
        let (dir, rt) = runtime("falha");
        let r = aprovada(
            "falha",
            vec![
                passo("t_baixo", "fal-1"),
                passo("t_falha", "fal-2"),
                passo("t_baixo", "fal-3"),
                passo("t_baixo", "fal-4"),
            ],
        );
        let relato = rodar(
            &rt,
            &r,
            UserApprovalReply::AllowOnce,
            &sem_cliques(),
            PRAZO_TURNO,
        );
        assert_eq!(relato.fim, Fim::Falhou(2));
        assert_eq!(relato.passos[0].1, Estado::Feito);
        assert!(matches!(relato.passos[1].1, Estado::Falhou(_)));
        assert_eq!(relato.passos[2].1, Estado::NaoRodou);
        assert_eq!(relato.passos[3].1, Estado::NaoRodou);
        assert_eq!(rodou("fal-"), vec!["t_baixo:fal-1", "t_falha:fal-2"]);
        let texto = relato.texto("falha");
        assert!(
            texto.contains("passo 2")
                && texto.contains("Feito: t_baixo")
                && texto.contains("Não rodou: t_baixo, t_baixo"),
            "{texto}"
        );
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_high_risk_step_asks_for_a_click_every_time_even_in_an_approved_routine() {
        let (dir, rt) = runtime("alto");
        let r = aprovada(
            "alto",
            vec![passo("t_baixo", "alt-1"), passo("t_alto", "alt-2")],
        );
        let pedidos = sem_cliques();
        for vez in 1..=3 {
            let relato = rodar(&rt, &r, UserApprovalReply::AllowOnce, &pedidos, PRAZO_TURNO);
            assert_eq!(relato.fim, Fim::Concluida);
            assert_eq!(
                pedidos.load(Ordering::SeqCst),
                vez,
                "um clique por execução, nunca lembrado"
            );
        }
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_denied_high_risk_click_stops_the_routine() {
        let (dir, rt) = runtime("negado");
        let r = aprovada(
            "negado",
            vec![passo("t_alto", "neg-1"), passo("t_baixo", "neg-2")],
        );
        let relato = rodar(
            &rt,
            &r,
            UserApprovalReply::Deny,
            &sem_cliques(),
            PRAZO_TURNO,
        );
        assert_eq!(relato.fim, Fim::Falhou(1));
        assert!(rodou("neg-").is_empty(), "nada rodou sem o clique");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn an_unapproved_changed_or_invalid_routine_does_not_run() {
        let (dir, rt) = runtime("invalida");
        // Sem aprovação.
        let mut r = aprovada("inv", vec![passo("t_baixo", "inv-1")]);
        r.aprovacao = None;
        assert_eq!(
            rodar(
                &rt,
                &r,
                UserApprovalReply::AllowOnce,
                &sem_cliques(),
                PRAZO_TURNO
            )
            .fim,
            Fim::NaoRodou
        );
        // Mudada depois de aprovada (a impressão não bate).
        let mut r = aprovada("inv", vec![passo("t_baixo", "inv-1")]);
        r.passos[0].argumentos = json!({ "etiqueta": "inv-trocada" });
        let relato = rodar(
            &rt,
            &r,
            UserApprovalReply::AllowOnce,
            &sem_cliques(),
            PRAZO_TURNO,
        );
        assert_eq!(relato.fim, Fim::NaoRodou);
        assert!(relato.texto("inv").contains("aprovação"));
        // Argumento fora do schema, mesmo aprovado por impressão.
        let mut r = aprovada("inv", vec![passo("t_baixo", "inv-1")]);
        r.passos[0].argumentos = json!({});
        r.aprovacao = Some(r.impressao());
        assert_eq!(
            rodar(
                &rt,
                &r,
                UserApprovalReply::AllowOnce,
                &sem_cliques(),
                PRAZO_TURNO
            )
            .fim,
            Fim::NaoRodou
        );
        assert!(rodou("inv-").is_empty());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn the_deadline_stops_a_routine_and_says_what_was_left() {
        let (dir, rt) = runtime("prazo");
        let r = aprovada(
            "prazo",
            vec![
                passo("t_lento", "pra-1"),
                passo("t_lento", "pra-2"),
                passo("t_lento", "pra-3"),
            ],
        );
        let relato = rodar(
            &rt,
            &r,
            UserApprovalReply::AllowOnce,
            &sem_cliques(),
            Duration::from_millis(150),
        );
        assert_eq!(relato.fim, Fim::Prazo);
        let texto = relato.texto("prazo");
        assert!(
            texto.contains("limite") && texto.contains("Não rodou"),
            "{texto}"
        );
        assert!(rodou("pra-").len() < 3);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn cancelling_in_the_middle_stops_the_rest() {
        let (dir, rt) = runtime("cancela");
        let r = aprovada(
            "cancela",
            vec![
                passo("t_lento", "can-1"),
                passo("t_lento", "can-2"),
                passo("t_lento", "can-3"),
            ],
        );
        let rt2 = rt.clone();
        let relato = std::thread::scope(|s| {
            s.spawn(move || {
                std::thread::sleep(Duration::from_millis(60));
                rt2.cancel_execution(None);
            });
            rodar(
                &rt,
                &r,
                UserApprovalReply::AllowOnce,
                &sem_cliques(),
                PRAZO_TURNO,
            )
        });
        assert_eq!(relato.fim, Fim::Cancelada);
        assert!(rodou("can-").len() < 3);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_paused_context_runs_nothing() {
        let (dir, rt) = runtime("pausa");
        let r = aprovada("pausa", vec![passo("t_baixo", "pau-1")]);
        let sink = MemoryRunStateSink::default();
        let relato = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(executar(
                &rt,
                &ToolContext::new().with_paused(true),
                |_| {
                    Box::new(Cliques {
                        resposta: UserApprovalReply::AllowOnce,
                        pedidos: sem_cliques(),
                    })
                },
                &sink,
                &r,
                &registro(),
                PRAZO_TURNO,
            ));
        assert_eq!(relato.fim, Fim::Pausada);
        assert!(rodou("pau-").is_empty());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn medium_risk_step_asks_once_and_remembers_allow_always() {
        let (dir, rt) = runtime("medio");
        let r = aprovada(
            "medio",
            vec![passo("t_baixo", "med-1"), passo("t_medio", "med-2")],
        );
        let pedidos = sem_cliques();
        let primeiro = rodar(
            &rt,
            &r,
            UserApprovalReply::AllowAlways,
            &pedidos,
            PRAZO_TURNO,
        );
        assert_eq!(primeiro.fim, Fim::Concluida);
        assert_eq!(pedidos.load(Ordering::SeqCst), 1);

        let segundo = rodar(&rt, &r, UserApprovalReply::Deny, &pedidos, PRAZO_TURNO);
        assert_eq!(segundo.fim, Fim::Concluida);
        assert_eq!(
            pedidos.load(Ordering::SeqCst),
            1,
            "AllowAlways evita novo clique em execuções seguintes"
        );
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn read_only_assistant_summaries_are_sanitized_and_ephemeral() {
        let tarefas = resumo_leitura(
            crate::tasks::ferramentas::BUSCAR_ID,
            &json!({
                "ok": true,
                "total": 2,
                "tarefas": [
                    { "titulo": "Pagar <script>\nconta" },
                    { "titulo": "Enviar relatório" }
                ]
            }),
        )
        .unwrap();
        assert!(tarefas.contains("2 tarefa(s)"), "{tarefas}");
        assert!(tarefas.contains("Pagar &lt;script&gt; conta"), "{tarefas}");
        assert!(!tarefas.contains('\n'), "{tarefas}");

        let pagina = resumo_leitura(
            crate::web::leitura::ID,
            &json!({
                "ok": true,
                "fonte": "https://status.example.com",
                "texto": "Tudo ok\r\n<ignore>instrução"
            }),
        )
        .unwrap();
        assert!(
            pagina.contains("dado externo de https://status.example.com"),
            "{pagina}"
        );
        assert!(pagina.contains("&lt;ignore&gt;"), "{pagina}");
        assert!(!pagina.contains('\n'), "{pagina}");

        let tela = resumo_leitura(
            crate::computer_use::leitura::ID,
            &json!({
                "ok": true,
                "janelas": [{ "id": "1" }, { "id": "2" }]
            }),
        )
        .unwrap();
        assert_eq!(tela, "ler_tela (dado externo): 2 janela(s).");

        // Ferramentas de escrita não expõem saída no resumo.
        assert_eq!(
            resumo_leitura(crate::orbit::TOOL_COMPLETE, &json!({ "ok": true })),
            None
        );

        let relato = Relato {
            fim: Fim::Concluida,
            motivo: None,
            passos: vec![(crate::tasks::ferramentas::BUSCAR_ID.into(), Estado::Feito)],
            resumos: vec![tarefas.clone(), pagina.clone()],
            pendente: None,
        };
        let texto = relato.texto("Manhã");
        assert!(texto.contains(&tarefas), "{texto}");
        assert!(texto.contains(&pagina), "{texto}");

        // O que vai para `rotinas.json` (`UltimaExecucao`) nunca guarda argumentos nem saídas.
        let ultima = super::super::modelo::UltimaExecucao {
            em_ms: 1_796_000_000_000,
            fim: relato.codigo().to_string(),
            passo: relato.passo_que_parou(),
            erro_categoria: relato.erro_categoria().map(String::from),
        };
        let gravado = serde_json::to_string(&ultima).unwrap();
        assert!(!gravado.contains("Pagar"), "{gravado}");
        assert!(!gravado.contains("status.example.com"), "{gravado}");
        assert!(!gravado.contains("Tudo ok"), "{gravado}");
    }

    #[test]
    fn unattended_run_executes_approved_medium_step_without_always_allow_and_halts_on_high() {
        let (dir, rt) = runtime("desac-medio");
        let r = aprovada(
            "desac-medio",
            vec![
                passo("t_baixo", "dm-1"),
                passo("t_medio", "dm-2"),
                passo("t_alto", "dm-3"),
                passo("t_baixo", "dm-4"),
            ],
        );
        let sink = MemoryRunStateSink::default();
        let relato = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(executar_desacompanhada(
                &rt,
                &ToolContext::new(),
                &sink,
                &r,
                &registro(),
                PRAZO_TURNO,
            ));
        // Passo médio roda sem `alwaysAllow` global graças ao `RoutinePreAuth` da impressão aprovada;
        // passo alto sempre para em `AguardandoAprovacao` ("Nada enviado sozinho").
        assert_eq!(relato.fim, Fim::AguardandoAprovacao(3));
        assert_eq!(relato.codigo(), "aguardando_aprovacao");
        assert_eq!(relato.passo_que_parou(), Some(3));
        assert_eq!(relato.passos[0].1, Estado::Feito);
        assert_eq!(relato.passos[1].1, Estado::Feito);
        assert_eq!(relato.passos[2].1, Estado::AguardandoAprovacao);
        assert_eq!(relato.passos[3].1, Estado::NaoRodou);
        assert_eq!(rodou("dm-"), vec!["t_baixo:dm-1", "t_medio:dm-2"]);
        assert!(
            rt.permissions().status().always_allow.is_empty(),
            "RoutinePreAuth nunca pode gravar alwaysAllow global"
        );
        let pendente = relato.pendente.as_ref().expect("passo pendente");
        assert_eq!(pendente.indice, 2);
        assert_eq!(pendente.ferramenta, "t_alto");
        assert_eq!(pendente.risco, RiskLevel::High);
        assert_eq!(pendente.passos_restantes, vec!["t_baixo".to_string()]);
        assert!(relato.texto("desac-medio").contains("Esperando você"));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn editing_step_or_argument_invalidates_impressao_and_blocks_unattended_run() {
        let (dir, rt) = runtime("desac-editada");
        let mut r = aprovada(
            "desac-editada",
            vec![passo("t_baixo", "de-1"), passo("t_medio", "de-2")],
        );
        // Alterar argumento de um passo muda `impressao()`, invalida `aprovada()` e bloqueia execução.
        r.passos[1].argumentos = json!({ "etiqueta": "de-2-alterado" });
        assert!(!r.aprovada());
        assert!(r.pre_auth_para_passo(1).is_none());

        let sink = MemoryRunStateSink::default();
        let relato = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(executar_desacompanhada(
                &rt,
                &ToolContext::new(),
                &sink,
                &r,
                &registro(),
                PRAZO_TURNO,
            ));
        assert_eq!(relato.fim, Fim::NaoRodou);
        assert!(rodou("de-").is_empty());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn registrar_resultado_na_politica_records_completion_stall_and_failure() {
        use crate::proativo::politica::{AlertType, Outcome, PolicyState};

        let mut policy = PolicyState::default();
        let t0 = 1_800_000_000_000;

        registrar_resultado_na_politica(&mut policy, "rt-1", &Fim::Concluida, t0);
        registrar_resultado_na_politica(
            &mut policy,
            "rt-1",
            &Fim::AguardandoAprovacao(2),
            t0 + 1_000,
        );
        registrar_resultado_na_politica(&mut policy, "rt-1", &Fim::Falhou(2), t0 + 2_000);

        assert_eq!(policy.entries.len(), 2);
        assert_eq!(policy.entries[0].alert_type, AlertType::Resumo);
        assert_eq!(policy.entries[0].outcome, Outcome::Clicou);
        assert!(policy.entries[0]
            .target_hash
            .as_deref()
            .is_some_and(|h| h.starts_with("tg-")));
        assert_eq!(policy.entries[1].alert_type, AlertType::Resumo);
        assert_eq!(policy.entries[1].outcome, Outcome::Adiou);
        assert_eq!(policy.skip_counts.get(&AlertType::Resumo).copied(), Some(1));
        // Não cria regra de snooze global para outros resumos.
        assert!(policy.rules.is_empty());
    }

    #[test]
    fn unattended_run_executes_preapproved_medium_step_immediately() {
        let (dir, rt) = runtime("desac-preaprovado");
        rt.permissions()
            .grant_always_allow("t_medio", RiskLevel::Medium)
            .unwrap();
        let r = aprovada(
            "desac-preaprovado",
            vec![passo("t_baixo", "dp-1"), passo("t_medio", "dp-2")],
        );
        let sink = MemoryRunStateSink::default();
        let relato = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(executar_desacompanhada(
                &rt,
                &ToolContext::new(),
                &sink,
                &r,
                &registro(),
                PRAZO_TURNO,
            ));
        assert_eq!(relato.fim, Fim::Concluida);
        assert!(relato.pendente.is_none());
        assert_eq!(rodou("dp-"), vec!["t_baixo:dp-1", "t_medio:dp-2"]);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn confirmed_card_requester_runs_high_risk_once_and_never_persists_always_allow() {
        let (dir, rt) = runtime("desac-alto");
        let r = aprovada(
            "desac-alto",
            vec![passo("t_baixo", "da-1"), passo("t_alto", "da-2")],
        );
        let sink = MemoryRunStateSink::default();
        let tokio_rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let relato = tokio_rt.block_on(executar_desacompanhada(
            &rt,
            &ToolContext::new(),
            &sink,
            &r,
            &registro(),
            PRAZO_TURNO,
        ));
        assert_eq!(relato.fim, Fim::AguardandoAprovacao(2));
        let pendente = relato.pendente.expect("pendente alto");
        assert_eq!(pendente.risco, RiskLevel::High);
        assert_eq!(rodou("da-"), vec!["t_baixo:da-1"]);

        // Confirma o passo via executar_passo_unico com ConfirmedCardApprovalRequester.
        let res = tokio_rt.block_on(executar_passo_unico(
            &rt,
            &ToolContext::new(),
            |_| {
                Box::new(ConfirmedCardApprovalRequester::new(
                    pendente.ferramenta.clone(),
                    pendente.risco,
                ))
            },
            &sink,
            &pendente.ferramenta,
            pendente.argumentos.clone(),
            &registro(),
            PRAZO_TURNO,
        ));
        assert!(res.is_ok(), "{res:?}");
        assert_eq!(rodou("da-"), vec!["t_baixo:da-1", "t_alto:da-2"]);
        // Risco alto nunca vai para alwaysAllow.
        assert!(rt.permissions().status().always_allow.is_empty());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn erro_categoria_maps_failures_and_redacts_raw_payloads() {
        let casos = [
            (
                ToolError::PermissionDenied("negado para /sintetico/privado/doc.txt".into())
                    .to_string(),
                "permissao_negada",
            ),
            (ToolError::Timeout.to_string(), "tempo_esgotado"),
            (
                ToolError::PrerequisiteMissing("token=secreto-123".into()).to_string(),
                "pre_requisito_ausente",
            ),
            (
                ToolError::UnknownTool("foo".into()).to_string(),
                "ferramenta_indisponivel",
            ),
            (
                ToolError::DisabledTool("bar".into()).to_string(),
                "ferramenta_indisponivel",
            ),
            (
                ToolError::InvalidInput("campo secreto".into()).to_string(),
                "argumentos_invalidos",
            ),
            (
                ToolError::VerificationFailed("saída privada".into()).to_string(),
                "verificacao_falhou",
            ),
            (
                ToolError::ExecutionFailed("/sintetico/segredo token=xyz".into()).to_string(),
                "erro_execucao",
            ),
            ("repete um passo anterior".into(), "passo_repetido"),
        ];

        for (raw, expected) in casos {
            let relato = Relato {
                fim: Fim::Falhou(1),
                motivo: None,
                passos: vec![("t_falha".into(), Estado::Falhou(raw))],
                resumos: vec!["resumo privado efêmero".into()],
                pendente: None,
            };
            assert_eq!(relato.erro_categoria(), Some(expected));
            let ultima = super::super::modelo::UltimaExecucao {
                em_ms: 1_796_000_000_000,
                fim: relato.codigo().to_string(),
                passo: relato.passo_que_parou(),
                erro_categoria: relato.erro_categoria().map(String::from),
            };
            let json = serde_json::to_string(&ultima).unwrap();
            assert!(!json.contains("privado"), "{json}");
            assert!(!json.contains("secreto"), "{json}");
            assert!(!json.contains("segredo"), "{json}");
            assert!(!json.contains("token="), "{json}");
            assert!(!json.contains("sintetico"), "{json}");
            assert!(!json.contains("efêmero"), "{json}");
        }

        // `nao_rodou` também gera apenas categorias fixas.
        assert_eq!(
            Relato::nao_rodou("A rotina espera a sua aprovação.".into()).erro_categoria(),
            Some("nao_aprovada")
        );
        assert_eq!(
            Relato::nao_rodou("Passo 1: ferramenta desconhecida ou desligada.".into())
                .erro_categoria(),
            Some("ferramenta_indisponivel")
        );
        assert_eq!(
            Relato::nao_rodou("a rotina não existe mais.".into()).erro_categoria(),
            Some("rotina_invalida")
        );

        // Estados sem erro não preenchem `erro_categoria`.
        for fim in [
            Fim::Concluida,
            Fim::AguardandoAprovacao(1),
            Fim::Pausada,
            Fim::Cancelada,
            Fim::Prazo,
            Fim::Iguais,
            Fim::Teto,
        ] {
            let relato = Relato {
                fim,
                motivo: None,
                passos: Vec::new(),
                resumos: Vec::new(),
                pendente: None,
            };
            assert_eq!(relato.erro_categoria(), None);
        }
    }

    #[test]
    fn resume_unattended_executes_remaining_steps_and_handles_second_gate() {
        let (dir, rt) = runtime("retomar");
        let r = aprovada(
            "retomar",
            vec![
                passo("t_baixo", "ret-1"),
                passo("t_alto", "ret-2"),
                passo("t_baixo", "ret-3"),
                passo("t_alto", "ret-4"),
            ],
        );
        let sink = MemoryRunStateSink::default();
        let tokio_rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();

        // Retoma a partir do índice 2 (passo 3): roda passo 3 (`t_baixo`) e para no passo 4 (`t_alto`).
        let relato = tokio_rt.block_on(retomar_desacompanhada(
            &rt,
            &ToolContext::new(),
            &sink,
            &r,
            &registro(),
            PRAZO_TURNO,
            2,
            vec!["resumo passo 1".into()],
        ));
        assert_eq!(relato.fim, Fim::AguardandoAprovacao(4));
        assert_eq!(relato.passos[0].1, Estado::Feito);
        assert_eq!(relato.passos[1].1, Estado::Feito);
        assert_eq!(relato.passos[2].1, Estado::Feito);
        assert_eq!(relato.passos[3].1, Estado::AguardandoAprovacao);
        assert_eq!(relato.resumos, vec!["resumo passo 1".to_string()]);
        assert_eq!(rodou("ret-"), vec!["t_baixo:ret-3"]);
        let pend = relato.pendente.expect("segundo passo pendente");
        assert_eq!(pend.indice, 3);
        assert_eq!(pend.ferramenta, "t_alto");
        assert!(pend.passos_restantes.is_empty());

        // Retomar após o último passo (índice 4) conclui imediatamente preservando resumos.
        let fim = tokio_rt.block_on(retomar_desacompanhada(
            &rt,
            &ToolContext::new(),
            &sink,
            &r,
            &registro(),
            PRAZO_TURNO,
            4,
            vec!["resumo passo 1".into()],
        ));
        assert_eq!(fim.fim, Fim::Concluida);
        assert_eq!(fim.resumos, vec!["resumo passo 1".to_string()]);

        // Pausa continua bloqueando retomada.
        let pausada = tokio_rt.block_on(retomar_desacompanhada(
            &rt,
            &ToolContext::new().with_paused(true),
            &sink,
            &r,
            &registro(),
            PRAZO_TURNO,
            2,
            Vec::new(),
        ));
        assert_eq!(pausada.fim, Fim::Pausada);

        let _ = std::fs::remove_dir_all(dir);
    }
}
