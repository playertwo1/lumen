// Coordenador pró-ativo de runtime: conecta observação de janela (`observacao_vigia`),
// máquina de estados de missões (`missao`), portões de clique/decisão (`broker`) e execução
// de ferramentas (`rotinas::executor`).
//
// Orientado a eventos: não cria timer nem laço periódico próprio (CPU 0 % em repouso, D10).
// Só reage a:
// - aprovação/retomada de missão no Hub (`proativo_missao_acao`);
// - confirmação de passo pelo dono no broker (`proativo_responder`);
// - transição sanitizada de janela autorizada durante sessão de observação ativa (`observacao_vigia`).
//
// Privacidade e segurança:
// - nunca grava nem loga título ou conteúdo de janela;
// - toda escrita, envio a terceiros ou risco alto exige clique explícito vinculado a `(id, impressao)`;
// - falha fechado se pausa global, modo privado, permissão ausente ou versão/impressão desatualizada;
// - `EstadoEfeito::Incerto` após queda/timeout/cancelamento é reconciliado antes de tentar de novo
//   ou escalado ao dono pelo broker.

use std::collections::HashSet;
use std::future::Future;
use std::pin::Pin;
use std::sync::{LazyLock, Mutex, PoisonError};

use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager};

use super::broker;
use super::dose::{Clock, SystemClock};
use super::missao::{
    self, Acao, Decisao, EstadoEfeito, Missao, Modo, OrigemChamada, Passo, Registro, Risco,
    Tentativa,
};
use super::observacao_vigia::{self, TransicaoJanela};
use crate::mochi::approval_bridge::TauriApprovalRequester;
use crate::mochi::guardas::PRAZO_TURNO;
use crate::mochi::registry::ToolError;
use crate::mochi::MochiRuntime;

/// Missões atualmente em execução no coordenador (evita disparo simultâneo da mesma missão).
static EM_EXECUCAO: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(|| Mutex::new(HashSet::new()));

/// Resultado de executar um passo individual de missão.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ResultadoPasso {
    /// O efeito foi verificado e confirmado.
    Confirmado,
    /// Queda, timeout ou cancelamento durante escrita: o efeito pode ou não ter ocorrido.
    Incerto(String),
    /// Falha antes de alterar o destino (ex.: entrada inválida, negado, ferramenta indisponível).
    Ausente(String),
}

/// Resultado de uma rodada do coordenador para uma missão.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ResultadoMissao {
    Concluida,
    AguardandoConfirmacao {
        passo_id: String,
        ocorrencia_id: String,
        motivo: String,
    },
    Parada(String),
    Negada(String),
    Falhou(String),
}

/// Contexto ambiental avaliado antes de cada passo (puro, injetável nos testes).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ContextoExecucao {
    pub origem: Option<OrigemChamada>,
    pub global_pausada: bool,
    pub modo_privado: bool,
    pub observacao_ativa: bool,
    pub janela_atual: Option<TransicaoJanela>,
    pub agora_ms: i64,
}

impl ContextoExecucao {
    fn origem_efetiva(&self) -> OrigemChamada {
        self.origem.unwrap_or(OrigemChamada::Agendador)
    }
}

/// Executor de passo injetável. Em produção delega a `rotinas::executor::executar_passo_unico`.
pub trait ExecutorDePasso: Send + Sync {
    fn executar<'a>(
        &'a self,
        missao: &'a Missao,
        passo: &'a Passo,
        janela: Option<&'a TransicaoJanela>,
    ) -> Pin<Box<dyn Future<Output = ResultadoPasso> + Send + 'a>>;
}

/// Reconciliador de efeito incerto: relê o destino antes de repetir ou escalar ao dono.
/// `Some(true)` = efeito já presente; `Some(false)` = comprovadamente ausente; `None` = sem prova.
pub trait ReconciliadorEfeito: Send + Sync {
    fn verificar_efeito(&self, missao: &Missao, passo: &Passo, chave: &str) -> Option<bool>;
}

/// Reconciliador padrão quando o destino não oferece releitura automática: devolve `None`,
/// forçando escalonamento ao dono pelo broker (falha fechado, nunca repete escrita às cegas).
pub struct ReconciliadorPadrao;

impl ReconciliadorEfeito for ReconciliadorPadrao {
    fn verificar_efeito(&self, _missao: &Missao, _passo: &Passo, _chave: &str) -> Option<bool> {
        None
    }
}

/// Verificador de permissão vigente (falha fechado: lista vazia ou ferramenta não habilitada -> `false`).
pub trait VerificadorPermissao: Send + Sync {
    fn permissao_vigente(&self, missao: &Missao, passo: &Passo) -> bool;
}

/// Verificador real contra o `ToolRegistry`: a lista permitida não pode estar vazia e a ferramenta
/// precisa estar registrada e habilitada.
struct VerificadorRegistro<'a> {
    registro: &'a crate::mochi::registry::ToolRegistry,
}

impl VerificadorPermissao for VerificadorRegistro<'_> {
    fn permissao_vigente(&self, missao: &Missao, passo: &Passo) -> bool {
        if missao.ferramentas_permitidas.is_empty() {
            return false;
        }
        missao.ferramentas_permitidas.contains(&passo.ferramenta)
            && self.registro.definition(&passo.ferramenta).is_some()
    }
}

/// Portão de confirmação de passo (em produção roteia pelo `proativo::broker`).
pub trait PortaoConfirmacao: Send + Sync {
    fn consumir(&self, missao_id: &str, passo_id: &str, impressao: &str) -> bool;
    fn solicitar(
        &self,
        missao: &Missao,
        passo: &Passo,
        motivo: &str,
        risco_alto: bool,
        agora_ms: i64,
    ) -> String;
}

struct PortaoBroker<'a> {
    app: Option<&'a AppHandle>,
}

impl PortaoConfirmacao for PortaoBroker<'_> {
    fn consumir(&self, missao_id: &str, passo_id: &str, impressao: &str) -> bool {
        broker::consumir_confirmacao_passo(missao_id, passo_id, impressao)
    }

    fn solicitar(
        &self,
        missao: &Missao,
        passo: &Passo,
        motivo: &str,
        risco_alto: bool,
        agora_ms: i64,
    ) -> String {
        broker::solicitar_confirmacao_passo(self.app, missao, passo, motivo, risco_alto, agora_ms)
    }
}

/// Persiste reservas, tentativas e último passo verificado. Em produção chama as funções
/// `*_no_app` de `missao.rs`; em testes pode usar um `Missoes` isolado.
pub trait ArmazenamentoMissao: Send + Sync {
    fn carregar(&self, missao_id: &str) -> Option<Registro>;
    fn reservar(&self, missao_id: &str, chave: &str) -> Result<bool, String>;
    fn registrar_tentativa(&self, missao_id: &str, tentativa: Tentativa) -> Result<(), String>;
    fn registrar_ultimo_passo(&self, missao_id: &str, passo_id: &str) -> Result<(), String>;
}

struct ArmazenamentoApp;

impl ArmazenamentoMissao for ArmazenamentoApp {
    fn carregar(&self, missao_id: &str) -> Option<Registro> {
        let missoes = missao::trancar();
        missoes
            .registros()
            .iter()
            .find(|r| r.missao.id == missao_id)
            .cloned()
    }

    fn reservar(&self, missao_id: &str, chave: &str) -> Result<bool, String> {
        missao::reservar_no_app(missao_id, chave)
    }

    fn registrar_tentativa(&self, missao_id: &str, tentativa: Tentativa) -> Result<(), String> {
        missao::registrar_tentativa_no_app(missao_id, tentativa)
    }

    fn registrar_ultimo_passo(&self, missao_id: &str, passo_id: &str) -> Result<(), String> {
        missao::registrar_ultimo_passo_no_app(missao_id, passo_id)
    }
}

/// Executor real que delega cada passo para `rotinas::executor::executar_passo_unico`.
struct ExecutorRotinas {
    app: AppHandle,
    runtime: MochiRuntime,
}

impl ExecutorDePasso for ExecutorRotinas {
    fn executar<'a>(
        &'a self,
        _missao: &'a Missao,
        passo: &'a Passo,
        _janela: Option<&'a TransicaoJanela>,
    ) -> Pin<Box<dyn Future<Output = ResultadoPasso> + Send + 'a>> {
        let app = self.app.clone();
        let runtime = self.runtime.clone();
        let ferramenta = passo.ferramenta.clone();
        let escreve = passo.escreve();
        Box::pin(async move {
            let tool_ctx = crate::mochi::host::context(super::pausa_global_ativa()).await;
            let app_req = app.clone();
            let rt_req = runtime.clone();
            let res = crate::rotinas::executor::executar_passo_unico(
                &runtime,
                &tool_ctx,
                move |run_id| Box::new(TauriApprovalRequester::for_run(app_req, rt_req, run_id)),
                &app,
                &ferramenta,
                Value::Object(serde_json::Map::new()),
                &runtime.registry,
                PRAZO_TURNO,
            )
            .await;
            match res {
                Ok(_) => ResultadoPasso::Confirmado,
                Err(
                    ToolError::Cancelled
                    | ToolError::Timeout
                    | ToolError::ExecutionFailed(_)
                    | ToolError::VerificationFailed(_),
                ) if escreve => ResultadoPasso::Incerto(
                    "O passo de escrita foi interrompido; o efeito precisa ser verificado.".into(),
                ),
                Err(e) => ResultadoPasso::Ausente(e.to_string()),
            }
        })
    }
}

/// Verifica se o ambiente exigido pelo modo da missão está disponível (sem trocar o modo).
pub fn ambiente_disponivel(missao: &Missao, ctx: &ContextoExecucao) -> bool {
    if ctx.global_pausada {
        return false;
    }
    match missao.modo {
        Modo::SomenteNaSessao => {
            if ctx.modo_privado || !ctx.observacao_ativa {
                return false;
            }
            let Some(janela) = ctx.janela_atual.as_ref() else {
                return false;
            };
            if missao.fontes.is_empty() {
                return true;
            }
            missao
                .fontes
                .iter()
                .any(|f| f.eq_ignore_ascii_case(&janela.app))
        }
        Modo::ServidorFuturo => false,
        Modo::SegundoPlanoLocal
        | Modo::NavegadorPessoal
        | Modo::NavegadorIsolado
        | Modo::PcDisponivel => true,
    }
}

/// Chave determinística de ocorrência: `missao:versao:fonte:evento`.
pub fn chave_ocorrencia(
    missao: &Missao,
    passo: &Passo,
    janela: Option<&TransicaoJanela>,
) -> String {
    let fonte = janela
        .map(|j| j.app.as_str())
        .or_else(|| missao.fontes.first().map(String::as_str))
        .unwrap_or("local");
    format!("{}:{}:{}:{}", missao.id, missao.versao, fonte, passo.id)
}

/// Executa os passos elegíveis de uma missão usando o núcleo `missao::decidir_passo`, portões do
/// `broker`, reconciliação de `EstadoEfeito::Incerto` e o executor injetado.
pub async fn executar_missao_com(
    missao_id: &str,
    ctx: &ContextoExecucao,
    armazenamento: &dyn ArmazenamentoMissao,
    permissoes: &dyn VerificadorPermissao,
    portao: &dyn PortaoConfirmacao,
    executor: &dyn ExecutorDePasso,
    reconciliador: &dyn ReconciliadorEfeito,
) -> ResultadoMissao {
    let Some(inicial) = armazenamento.carregar(missao_id) else {
        return ResultadoMissao::Parada("Missão desconhecida.".into());
    };
    let passos = inicial.missao.passos.clone();

    for passo in &passos {
        // Relê a missão antes de cada passo: pausa, cancelamento ou edição de escopo param na hora.
        let Some(registro) = armazenamento.carregar(missao_id) else {
            return ResultadoMissao::Parada("Missão removida durante a execução.".into());
        };
        let m = &registro.missao;
        let chave = chave_ocorrencia(m, passo, ctx.janela_atual.as_ref());
        let imp_atual = missao::impressao(m);

        // 1. Retomada / reconciliação de tentativas anteriores (efeito confirmado nunca repete).
        let mut permite_reexecutar_apos_ausente = false;
        if let Some(tentativa) = registro
            .tentativas
            .iter()
            .find(|t| t.passo_id == passo.id && t.chave == chave)
        {
            match missao::retomar(tentativa) {
                Acao::AvancarSemRepetir => continue,
                Acao::Revalidar => {
                    let releitura = reconciliador.verificar_efeito(m, passo, &chave);
                    match missao::apos_releitura(tentativa, releitura) {
                        Acao::AvancarSemRepetir => {
                            let _ = armazenamento.registrar_tentativa(
                                &m.id,
                                Tentativa {
                                    passo_id: passo.id.clone(),
                                    chave: chave.clone(),
                                    estado: EstadoEfeito::Confirmado,
                                },
                            );
                            let _ = armazenamento.registrar_ultimo_passo(&m.id, &passo.id);
                            continue;
                        }
                        Acao::Reexecutar => {
                            let _ = armazenamento.registrar_tentativa(
                                &m.id,
                                Tentativa {
                                    passo_id: passo.id.clone(),
                                    chave: chave.clone(),
                                    estado: EstadoEfeito::ComprovadamenteAusente,
                                },
                            );
                            permite_reexecutar_apos_ausente = true;
                        }
                        Acao::PedirDecisaoDoDono | Acao::Revalidar => {
                            let Decisao::PedirDecisaoDoDono(motivo) = Decisao::PedirDecisaoDoDono(
                                "Efeito incerto após interrupção: não foi possível comprovar se o passo ocorreu. Confirme antes de tentar de novo.".into(),
                            ) else {
                                unreachable!()
                            };
                            let ocorrencia_id =
                                portao.solicitar(m, passo, &motivo, true, ctx.agora_ms);
                            return ResultadoMissao::AguardandoConfirmacao {
                                passo_id: passo.id.clone(),
                                ocorrencia_id,
                                motivo,
                            };
                        }
                    }
                }
                Acao::Reexecutar => {
                    if tentativa.estado == EstadoEfeito::ComprovadamenteAusente {
                        permite_reexecutar_apos_ausente = true;
                    }
                }
                Acao::PedirDecisaoDoDono => {
                    let motivo = "Confirme este passo antes de continuar.";
                    let ocorrencia_id = portao.solicitar(m, passo, motivo, true, ctx.agora_ms);
                    return ResultadoMissao::AguardandoConfirmacao {
                        passo_id: passo.id.clone(),
                        ocorrencia_id,
                        motivo: motivo.into(),
                    };
                }
            }
        }

        // 2. Decisão por passo pelo núcleo puro `decidir_passo`.
        let permissao_ok = permissoes.permissao_vigente(m, passo);
        let ambiente_ok = ambiente_disponivel(m, ctx);
        let decisao = missao::decidir_passo(
            m,
            passo,
            ctx.origem_efetiva(),
            ctx.global_pausada,
            permissao_ok,
            ambiente_ok,
        );

        match decisao {
            Decisao::Parar(motivo) => return ResultadoMissao::Parada(motivo),
            Decisao::Negar(motivo) => return ResultadoMissao::Negada(motivo),
            Decisao::PedirClique(motivo) | Decisao::PedirDecisaoDoDono(motivo) => {
                if !portao.consumir(&m.id, &passo.id, &imp_atual) {
                    let risco_alto = passo.risco == Risco::Alto || passo.envia_a_terceiros;
                    let ocorrencia_id =
                        portao.solicitar(m, passo, &motivo, risco_alto, ctx.agora_ms);
                    return ResultadoMissao::AguardandoConfirmacao {
                        passo_id: passo.id.clone(),
                        ocorrencia_id,
                        motivo,
                    };
                }
            }
            Decisao::Executar => {
                // Toda escrita ou mutação exige clique explícito do dono vinculado à impressão atual.
                if passo.escreve() && !portao.consumir(&m.id, &passo.id, &imp_atual) {
                    let motivo = "Este passo faz uma alteração: confirme antes de executar.";
                    let risco_alto = passo.risco == Risco::Alto || passo.envia_a_terceiros;
                    let ocorrencia_id =
                        portao.solicitar(m, passo, motivo, risco_alto, ctx.agora_ms);
                    return ResultadoMissao::AguardandoConfirmacao {
                        passo_id: passo.id.clone(),
                        ocorrencia_id,
                        motivo: motivo.into(),
                    };
                }
            }
        }

        // 3. Reserva antes do primeiro efeito (evita disparo duplicado da mesma ocorrência).
        match armazenamento.reservar(&m.id, &chave) {
            Ok(true) if !permite_reexecutar_apos_ausente => {
                return ResultadoMissao::Parada(
                    "Esta ocorrência já foi reservada por outra tentativa.".into(),
                );
            }
            Err(e) => return ResultadoMissao::Falhou(e),
            Ok(_) => {}
        }

        // Intenção antes de agir em passos de escrita: em caso de queda súbita, o estado já fica Incerto.
        if passo.escreve() {
            let _ = armazenamento.registrar_tentativa(
                &m.id,
                Tentativa {
                    passo_id: passo.id.clone(),
                    chave: chave.clone(),
                    estado: EstadoEfeito::Incerto,
                },
            );
        }

        // 4. Execução delegada ao executor de ferramentas.
        match executor.executar(m, passo, ctx.janela_atual.as_ref()).await {
            ResultadoPasso::Confirmado => {
                let _ = armazenamento.registrar_tentativa(
                    &m.id,
                    Tentativa {
                        passo_id: passo.id.clone(),
                        chave: chave.clone(),
                        estado: EstadoEfeito::Confirmado,
                    },
                );
                let _ = armazenamento.registrar_ultimo_passo(&m.id, &passo.id);
            }
            ResultadoPasso::Incerto(motivo) => {
                let incerta = Tentativa {
                    passo_id: passo.id.clone(),
                    chave: chave.clone(),
                    estado: EstadoEfeito::Incerto,
                };
                let _ = armazenamento.registrar_tentativa(&m.id, incerta.clone());
                let releitura = reconciliador.verificar_efeito(m, passo, &chave);
                match missao::apos_releitura(&incerta, releitura) {
                    Acao::AvancarSemRepetir => {
                        let _ = armazenamento.registrar_tentativa(
                            &m.id,
                            Tentativa {
                                passo_id: passo.id.clone(),
                                chave: chave.clone(),
                                estado: EstadoEfeito::Confirmado,
                            },
                        );
                        let _ = armazenamento.registrar_ultimo_passo(&m.id, &passo.id);
                    }
                    Acao::Reexecutar => {
                        let _ = armazenamento.registrar_tentativa(
                            &m.id,
                            Tentativa {
                                passo_id: passo.id.clone(),
                                chave: chave.clone(),
                                estado: EstadoEfeito::ComprovadamenteAusente,
                            },
                        );
                        return ResultadoMissao::Falhou(motivo);
                    }
                    Acao::PedirDecisaoDoDono | Acao::Revalidar => {
                        let ocorrencia_id = portao.solicitar(m, passo, &motivo, true, ctx.agora_ms);
                        return ResultadoMissao::AguardandoConfirmacao {
                            passo_id: passo.id.clone(),
                            ocorrencia_id,
                            motivo,
                        };
                    }
                }
            }
            ResultadoPasso::Ausente(motivo) => {
                let _ = armazenamento.registrar_tentativa(
                    &m.id,
                    Tentativa {
                        passo_id: passo.id.clone(),
                        chave: chave.clone(),
                        estado: EstadoEfeito::ComprovadamenteAusente,
                    },
                );
                return ResultadoMissao::Falhou(motivo);
            }
        }
    }

    ResultadoMissao::Concluida
}

// ── Ligação ao runtime Tauri ──────────────────────────────────────────────────

fn adquirir_missao(missao_id: &str) -> bool {
    EM_EXECUCAO
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .insert(missao_id.to_string())
}

fn liberar_missao(missao_id: &str) {
    EM_EXECUCAO
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .remove(missao_id);
}

fn contexto_atual(janela: Option<TransicaoJanela>) -> ContextoExecucao {
    let modos = super::silencio::modos_no_app();
    let global_pausada = super::pausa_global_ativa();
    let observacao_ativa = super::observacao_ativa();
    let janela_atual = janela.or_else(|| {
        observacao_vigia::ultima_leitura().map(|l| TransicaoJanela {
            geracao: 0,
            app: l.app.to_lowercase(),
            titulo: l.titulo,
        })
    });
    ContextoExecucao {
        origem: Some(OrigemChamada::Agendador),
        global_pausada,
        modo_privado: modos.privado,
        observacao_ativa,
        janela_atual,
        agora_ms: SystemClock.now_ms(),
    }
}

/// Dispara a execução assíncrona de uma missão aprovada/retomada sem bloquear a UI.
/// Não cria timer nem laço: roda os passos prontos agora e encerra.
pub fn disparar_missao(app: &AppHandle, missao_id: &str) {
    disparar_missao_com_janela(app, missao_id, None);
}

fn disparar_missao_com_janela(app: &AppHandle, missao_id: &str, janela: Option<TransicaoJanela>) {
    if super::pausa_global_ativa() {
        return;
    }
    let Some(runtime) = app.try_state::<MochiRuntime>() else {
        return;
    };
    if !adquirir_missao(missao_id) {
        return;
    }
    let app_handle = app.clone();
    let runtime = runtime.inner().clone();
    let id = missao_id.to_string();
    tauri::async_runtime::spawn(async move {
        let ctx = contexto_atual(janela);
        let armazenamento = ArmazenamentoApp;
        let permissoes = VerificadorRegistro {
            registro: &runtime.registry,
        };
        let portao = PortaoBroker {
            app: Some(&app_handle),
        };
        let executor = ExecutorRotinas {
            app: app_handle.clone(),
            runtime: runtime.clone(),
        };
        let _resultado = executar_missao_com(
            &id,
            &ctx,
            &armazenamento,
            &permissoes,
            &portao,
            &executor,
            &ReconciliadorPadrao,
        )
        .await;
        liberar_missao(&id);
        let _ = app_handle.emit_to(crate::HUB_LABEL, "proativo-missoes-changed", ());
    });
}

/// Chamado por `observacao_vigia` quando uma janela autorizada muda durante `Estado::Ativa`.
/// Aciona missões `Modo::SomenteNaSessao` aprovadas e não pausadas que aceitam esse app.
pub fn ao_transicionar_janela(app: &AppHandle, transicao: TransicaoJanela) {
    if super::pausa_global_ativa() {
        return;
    }
    let elegiveis: Vec<String> = {
        let missoes = missao::trancar();
        missoes
            .registros()
            .iter()
            .filter(|r| {
                let m = &r.missao;
                m.modo == Modo::SomenteNaSessao
                    && !m.cancelada
                    && !m.pausada
                    && missao::aprovada(m)
                    && (m.fontes.is_empty()
                        || m.fontes
                            .iter()
                            .any(|f| f.eq_ignore_ascii_case(&transicao.app)))
            })
            .map(|r| r.missao.id.clone())
            .collect()
    };
    for id in elegiveis {
        disparar_missao_com_janela(app, &id, Some(transicao.clone()));
    }
}

/// Chamado quando a observação para (encerramento, pausa, bloqueio, privado ou pausa global).
/// Limpa confirmações de passo de missões restritas à sessão.
pub fn ao_parar_observacao() {
    let ids: Vec<String> = {
        let missoes = missao::trancar();
        missoes
            .registros()
            .iter()
            .filter(|r| r.missao.modo == Modo::SomenteNaSessao)
            .map(|r| r.missao.id.clone())
            .collect()
    };
    for id in ids {
        broker::limpar_confirmacoes_missao(&id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::proativo::broker::{aplicar_resposta, BrokerState, RespostaDoCanal};
    use crate::proativo::canais::{Canal, Decisao as DecisaoCanal, Permissoes};
    use crate::proativo::missao::{Missoes, Origem};
    use crate::proativo::observacao::{Estado, Evento, Observacao};
    use crate::proativo::observacao_vigia::{sanitizar_transicao, Leitura};
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Mutex;

    struct ArmazenamentoMemoria {
        missoes: Mutex<Missoes>,
    }

    impl ArmazenamentoMemoria {
        fn com(registro: Registro) -> Self {
            let mut m = Missoes::carregar(PathBuf::from("/tmp/lumen-coordenador-nao-existe"));
            m.adicionar(registro);
            Self {
                missoes: Mutex::new(m),
            }
        }
    }

    impl ArmazenamentoMissao for ArmazenamentoMemoria {
        fn carregar(&self, missao_id: &str) -> Option<Registro> {
            self.missoes
                .lock()
                .unwrap()
                .registros()
                .iter()
                .find(|r| r.missao.id == missao_id)
                .cloned()
        }

        fn reservar(&self, missao_id: &str, chave: &str) -> Result<bool, String> {
            self.missoes
                .lock()
                .unwrap()
                .reservar(missao_id, chave)
                .map(|(ja, _)| ja)
        }

        fn registrar_tentativa(&self, missao_id: &str, tentativa: Tentativa) -> Result<(), String> {
            self.missoes
                .lock()
                .unwrap()
                .registrar_tentativa(missao_id, tentativa)
                .map(|_| ())
        }

        fn registrar_ultimo_passo(&self, missao_id: &str, passo_id: &str) -> Result<(), String> {
            self.missoes
                .lock()
                .unwrap()
                .registrar_ultimo_passo(missao_id, passo_id)
                .map(|_| ())
        }
    }

    struct PortaoMemoria {
        broker: Mutex<BrokerState>,
    }

    impl PortaoMemoria {
        fn novo() -> Self {
            Self {
                broker: Mutex::new(BrokerState::default()),
            }
        }
    }

    impl PortaoConfirmacao for PortaoMemoria {
        fn consumir(&self, missao_id: &str, passo_id: &str, impressao: &str) -> bool {
            broker::consumir_confirmacao_passo_em(
                &mut self.broker.lock().unwrap(),
                missao_id,
                passo_id,
                impressao,
            )
        }

        fn solicitar(
            &self,
            missao: &Missao,
            passo: &Passo,
            _motivo: &str,
            risco_alto: bool,
            agora_ms: i64,
        ) -> String {
            let conf = broker::ConfirmacaoDePasso {
                missao_id: missao.id.clone(),
                versao_pedido: u64::from(missao.versao),
                passo_id: passo.id.clone(),
                impressao_esperada: missao::impressao(missao),
                vence_ms: agora_ms + 60_000,
                risco_alto,
            };
            broker::registrar_confirmacao_passo(
                &mut self.broker.lock().unwrap(),
                &conf,
                Canal::Hub,
                crate::proativo::canais::Entrega::Ok,
                agora_ms,
            )
        }
    }

    struct PermissoesFixas {
        permitidas: Vec<String>,
    }

    impl VerificadorPermissao for PermissoesFixas {
        fn permissao_vigente(&self, missao: &Missao, passo: &Passo) -> bool {
            !missao.ferramentas_permitidas.is_empty()
                && missao.ferramentas_permitidas.contains(&passo.ferramenta)
                && self.permitidas.contains(&passo.ferramenta)
        }
    }

    struct ExecutorFake {
        resultados: Mutex<Vec<ResultadoPasso>>,
        executados: Mutex<Vec<String>>,
    }

    impl ExecutorFake {
        fn com(resultados: Vec<ResultadoPasso>) -> Self {
            Self {
                resultados: Mutex::new(resultados),
                executados: Mutex::new(Vec::new()),
            }
        }
    }

    impl ExecutorDePasso for ExecutorFake {
        fn executar<'a>(
            &'a self,
            _missao: &'a Missao,
            passo: &'a Passo,
            _janela: Option<&'a TransicaoJanela>,
        ) -> Pin<Box<dyn Future<Output = ResultadoPasso> + Send + 'a>> {
            self.executados.lock().unwrap().push(passo.id.clone());
            let next = {
                let mut fila = self.resultados.lock().unwrap();
                if fila.is_empty() {
                    ResultadoPasso::Confirmado
                } else {
                    fila.remove(0)
                }
            };
            Box::pin(async move { next })
        }
    }

    struct ReconciliadorFake {
        resposta: Option<bool>,
        chamadas: AtomicUsize,
    }

    impl ReconciliadorEfeito for ReconciliadorFake {
        fn verificar_efeito(&self, _missao: &Missao, _passo: &Passo, _chave: &str) -> Option<bool> {
            self.chamadas.fetch_add(1, Ordering::SeqCst);
            self.resposta
        }
    }

    fn missao_leitura_e_escrita() -> Registro {
        let mut m = Missao {
            id: "ms-coord-1".into(),
            versao: 1,
            origem: Origem::PedidoDireto,
            modo: Modo::SomenteNaSessao,
            objetivo: "Ler pauta e atualizar rascunho sintético".into(),
            fontes: vec!["outlook".into()],
            ferramentas_permitidas: vec!["pagina_ler".into(), "editor_inserir".into()],
            so_leitura: false,
            passos: vec![
                Passo {
                    id: "p1".into(),
                    ferramenta: "pagina_ler".into(),
                    risco: Risco::Baixo,
                    destino: "leitura:pauta".into(),
                    exclusivo_do_chat: false,
                    envia_a_terceiros: false,
                },
                Passo {
                    id: "p2".into(),
                    ferramenta: "editor_inserir".into(),
                    risco: Risco::Medio,
                    destino: "editor:rascunho".into(),
                    exclusivo_do_chat: false,
                    envia_a_terceiros: false,
                },
            ],
            aprovada_impressao: None,
            pausada: false,
            cancelada: false,
        };
        let imp = missao::impressao(&m);
        missao::aprovar(&mut m, &imp).unwrap();
        Registro {
            missao: m,
            reservas: Vec::new(),
            tentativas: Vec::new(),
            ultimo_passo_verificado: None,
            cancelada_em_ms: None,
            permissao_vigente: true,
        }
    }

    fn ctx_sessao_ativa() -> ContextoExecucao {
        ContextoExecucao {
            origem: Some(OrigemChamada::Agendador),
            global_pausada: false,
            modo_privado: false,
            observacao_ativa: true,
            janela_atual: Some(TransicaoJanela {
                geracao: 1,
                app: "outlook".into(),
                titulo: "Pauta semanal".into(),
            }),
            agora_ms: 10_000,
        }
    }

    fn run_async<F: Future>(f: F) -> F::Output {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(f)
    }

    #[test]
    fn leitura_roda_automatica_e_escrita_bloqueia_ate_clique_na_impressao_certa() {
        let arm = ArmazenamentoMemoria::com(missao_leitura_e_escrita());
        let portao = PortaoMemoria::novo();
        let perm = PermissoesFixas {
            permitidas: vec!["pagina_ler".into(), "editor_inserir".into()],
        };
        let exec = ExecutorFake::com(vec![ResultadoPasso::Confirmado, ResultadoPasso::Confirmado]);
        let ctx = ctx_sessao_ativa();

        // Primeira passada: p1 (somente leitura) roda; p2 (escrita) para pedindo clique no broker.
        let r1 = run_async(executar_missao_com(
            "ms-coord-1",
            &ctx,
            &arm,
            &perm,
            &portao,
            &exec,
            &ReconciliadorPadrao,
        ));
        let ResultadoMissao::AguardandoConfirmacao {
            passo_id,
            ocorrencia_id,
            ..
        } = r1
        else {
            panic!("esperava AguardandoConfirmacao, veio {r1:?}");
        };
        assert_eq!(passo_id, "p2");
        assert_eq!(*exec.executados.lock().unwrap(), vec!["p1"]);

        // Impressão errada falha fechado.
        let perm_canal = Permissoes {
            canais_autorizados: vec![Canal::Hub],
            aprovacao_habilitada: vec![Canal::Hub],
            ..Permissoes::default()
        };
        let (aceite_errado, _) = aplicar_resposta(
            &mut portao.broker.lock().unwrap(),
            &mut arm.missoes.lock().unwrap(),
            &RespostaDoCanal {
                canal: Canal::Hub,
                ocorrencia_id: &ocorrencia_id,
                versao_pedido: 1,
                decisao: DecisaoCanal::Aprovar,
                impressao_vista: Some("impressao-velha"),
                agora_ms: 11_000,
            },
            &perm_canal,
        );
        assert!(matches!(
            aceite_errado,
            crate::proativo::canais::Aceite::Recusada(_)
        ));

        // Clique com a impressão certa confirma p2; na segunda passada p1 não repete e p2 roda.
        let imp_atual = missao::impressao(&arm.carregar("ms-coord-1").unwrap().missao);
        let (aceite_ok, _) = aplicar_resposta(
            &mut portao.broker.lock().unwrap(),
            &mut arm.missoes.lock().unwrap(),
            &RespostaDoCanal {
                canal: Canal::Hub,
                ocorrencia_id: &ocorrencia_id,
                versao_pedido: 1,
                decisao: DecisaoCanal::Aprovar,
                impressao_vista: Some(&imp_atual),
                agora_ms: 12_000,
            },
            &perm_canal,
        );
        assert_eq!(aceite_ok, crate::proativo::canais::Aceite::Efeito);

        let r2 = run_async(executar_missao_com(
            "ms-coord-1",
            &ctx,
            &arm,
            &perm,
            &portao,
            &exec,
            &ReconciliadorPadrao,
        ));
        assert_eq!(r2, ResultadoMissao::Concluida);
        assert_eq!(*exec.executados.lock().unwrap(), vec!["p1", "p2"]);
        assert_eq!(
            arm.carregar("ms-coord-1")
                .unwrap()
                .ultimo_passo_verificado
                .as_deref(),
            Some("p2")
        );
    }

    #[test]
    fn editar_escopo_invalida_aprovacao_e_confirmacao_anterior() {
        let arm = ArmazenamentoMemoria::com(missao_leitura_e_escrita());
        let portao = PortaoMemoria::novo();
        let perm = PermissoesFixas {
            permitidas: vec!["pagina_ler".into(), "editor_inserir".into()],
        };
        let exec = ExecutorFake::com(vec![ResultadoPasso::Confirmado]);
        let ctx = ctx_sessao_ativa();

        // Edita o objetivo sem reaprovar -> decidir_passo nega antes de qualquer passo.
        {
            let mut reg = arm.carregar("ms-coord-1").unwrap();
            reg.missao.objetivo.push_str(" (editado)");
            arm.missoes.lock().unwrap().adicionar(reg);
        }
        let r = run_async(executar_missao_com(
            "ms-coord-1",
            &ctx,
            &arm,
            &perm,
            &portao,
            &exec,
            &ReconciliadorPadrao,
        ));
        assert!(matches!(r, ResultadoMissao::Negada(_)));
        assert!(exec.executados.lock().unwrap().is_empty());
    }

    #[test]
    fn queda_em_escrita_marca_incerto_e_reconcilia_antes_de_repetir_ou_escalar() {
        let mut reg = missao_leitura_e_escrita();
        reg.missao.passos.remove(0); // só o passo de escrita p2
        let imp = missao::impressao(&reg.missao);
        missao::aprovar(&mut reg.missao, &imp).unwrap();
        let arm = ArmazenamentoMemoria::com(reg);
        let portao = PortaoMemoria::novo();
        // Simula clique já concedido pelo dono para p2.
        portao.broker.lock().unwrap().passos_confirmados.insert((
            "ms-coord-1".into(),
            "p2".into(),
            imp,
        ));
        let perm = PermissoesFixas {
            permitidas: vec!["editor_inserir".into()],
        };
        let exec = ExecutorFake::com(vec![ResultadoPasso::Incerto(
            "queda durante escrita".into(),
        )]);
        let rec_incerto = ReconciliadorFake {
            resposta: None,
            chamadas: AtomicUsize::new(0),
        };
        let ctx = ctx_sessao_ativa();

        // Queda durante escrita sem prova -> marca Incerto e escala ao dono pelo broker.
        let r1 = run_async(executar_missao_com(
            "ms-coord-1",
            &ctx,
            &arm,
            &perm,
            &portao,
            &exec,
            &rec_incerto,
        ));
        assert!(matches!(r1, ResultadoMissao::AguardandoConfirmacao { .. }));
        assert_eq!(rec_incerto.chamadas.load(Ordering::SeqCst), 1);
        let tentativa = &arm.carregar("ms-coord-1").unwrap().tentativas[0];
        assert_eq!(tentativa.estado, EstadoEfeito::Incerto);

        // Na retomada, se a releitura comprova que o efeito já existe (Some(true)), avança sem repetir!
        let rec_confirmado = ReconciliadorFake {
            resposta: Some(true),
            chamadas: AtomicUsize::new(0),
        };
        let r2 = run_async(executar_missao_com(
            "ms-coord-1",
            &ctx,
            &arm,
            &perm,
            &portao,
            &exec,
            &rec_confirmado,
        ));
        assert_eq!(r2, ResultadoMissao::Concluida);
        assert_eq!(rec_confirmado.chamadas.load(Ordering::SeqCst), 1);
        assert_eq!(
            exec.executados.lock().unwrap().len(),
            1,
            "efeito já presente não se repete"
        );
    }

    #[test]
    fn pausa_global_e_fim_da_observacao_bloqueiam_execucao_e_transicoes() {
        let arm = ArmazenamentoMemoria::com(missao_leitura_e_escrita());
        let portao = PortaoMemoria::novo();
        let perm = PermissoesFixas {
            permitidas: vec!["pagina_ler".into(), "editor_inserir".into()],
        };
        let exec = ExecutorFake::com(vec![]);

        // Pausa global ligada para tudo.
        let mut ctx = ctx_sessao_ativa();
        ctx.global_pausada = true;
        let r = run_async(executar_missao_com(
            "ms-coord-1",
            &ctx,
            &arm,
            &perm,
            &portao,
            &exec,
            &ReconciliadorPadrao,
        ));
        assert!(matches!(r, ResultadoMissao::Parada(_)));
        assert!(exec.executados.lock().unwrap().is_empty());

        // Observação encerrada bloqueia transição sanitizada e missão da sessão.
        let mut obs = Observacao::default().aplicar(
            Evento::LigarManual {
                apps: vec!["outlook".into()],
            },
            1_000,
        );
        let leitura = Some(Leitura {
            app: "outlook".into(),
            titulo: "Pauta\n\tsecreta".into(),
        });
        let trans = sanitizar_transicao(&obs, &None, &leitura).expect("ativa emite transição");
        assert_eq!(trans.app, "outlook");
        assert_eq!(trans.titulo, "Pautasecreta");
        // Mesma leitura repetida não reemite transição.
        assert!(sanitizar_transicao(&obs, &leitura, &leitura).is_none());
        // Encerrar bloqueia qualquer transição.
        obs = obs.aplicar(Evento::Encerrar, 2_000);
        assert_eq!(obs.sessao.estado, Estado::Encerrada);
        assert!(sanitizar_transicao(&obs, &None, &leitura).is_none());

        let mut ctx_sem_obs = ctx_sessao_ativa();
        ctx_sem_obs.observacao_ativa = false;
        let r_sem_obs = run_async(executar_missao_com(
            "ms-coord-1",
            &ctx_sem_obs,
            &arm,
            &perm,
            &portao,
            &exec,
            &ReconciliadorPadrao,
        ));
        assert!(matches!(r_sem_obs, ResultadoMissao::Parada(_)));
    }
}
