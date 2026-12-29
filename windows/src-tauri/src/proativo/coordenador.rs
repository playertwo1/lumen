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

use std::collections::{BTreeSet, HashMap};
use std::future::Future;
use std::pin::Pin;
use std::sync::{LazyLock, Mutex, MutexGuard, PoisonError};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

use super::broker;
use super::canais;
use super::dose::{Clock, SystemClock};
use super::missao::{
    self, Acao, Decisao, EstadoEfeito, Missao, Modo, OrigemChamada, Passo, Registro, Risco,
    Tentativa,
};
use super::observacao;
use super::observacao_vigia::{self, TransicaoJanela};
use crate::mochi::guardas::PRAZO_TURNO;
use crate::mochi::registry::{RiskLevel, ToolError};
use crate::mochi::MochiRuntime;
use crate::rotinas::executor::ConfirmedCardApprovalRequester;

/// Margem padrão antes de uma reunião para oferecer "Abrir pauta" durante a observação ativa.
pub const MARGEM_OFERTA_PAUTA_MS: i64 = 10 * 60_000;
const MAX_REUNIOES_OFERTADAS: usize = 64;

/// Carga enviada à ilha para a oferta "Abrir pauta". Sem título de janela, nome de app ou `janela_id`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OfertaPautaIlha {
    pub oferta_id: String,
    pub rotulo: String,
    pub motivo: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OfertaPautaPendente {
    pub oferta_id: String,
    pub reuniao_chave: String,
    pub janela_id: String,
    pub inicio_reuniao_ms: i64,
}

/// Estado em memória das ofertas pré-reunião: deduplica por reunião e guarda a oferta pendente
/// para revalidação de foco no clique. Nunca persiste em disco nem vai ao log.
#[derive(Default)]
pub struct OfertasPautaState {
    next_seq: u64,
    reunioes_ofertadas: BTreeSet<String>,
    pendente: Option<OfertaPautaPendente>,
}

static OFERTAS_PAUTA: LazyLock<Mutex<OfertasPautaState>> =
    LazyLock::new(|| Mutex::new(OfertasPautaState::default()));

fn ofertas_guard() -> MutexGuard<'static, OfertasPautaState> {
    OFERTAS_PAUTA.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Suprime ofertas pré-reunião na ilha em pausa global, concentração absoluta, tela compartilhada,
/// tela bloqueada ou ausência no PC.
pub fn situacao_permite_oferta_ilha(sit: &canais::Situacao) -> bool {
    !sit.pausa_global
        && !sit.concentracao_absoluta
        && !sit.compartilhando_tela
        && !sit.tela_bloqueada
        && !sit.fora_do_pc
}

/// Avalia `observacao::sugerir` para uma transição de janela, respeitando `Situacao` e
/// deduplicando por reunião para que cada compromisso ofereça "Abrir pauta" no máximo uma vez.
#[allow(clippy::too_many_arguments)]
pub fn avaliar_oferta_pauta(
    estado: &mut OfertasPautaState,
    sessao: &observacao::Sessao,
    transicao: &TransicaoJanela,
    situacao: &canais::Situacao,
    reuniao: Option<(&str, i64, bool)>,
    agora_ms: i64,
    margem_ms: i64,
) -> Option<OfertaPautaIlha> {
    if !situacao_permite_oferta_ilha(situacao) {
        return None;
    }
    let (reuniao_chave, inicio_ms, pauta_disponivel) = reuniao?;
    if reuniao_chave.is_empty() || estado.reunioes_ofertadas.contains(reuniao_chave) {
        return None;
    }
    let sugestao = observacao::sugerir(
        sessao,
        &transicao.app,
        &transicao.janela_id,
        agora_ms,
        Some(inicio_ms),
        pauta_disponivel,
        margem_ms,
    )?;
    estado.next_seq = estado.next_seq.wrapping_add(1);
    let oferta_id = format!("pauta-{}", estado.next_seq);
    if estado.reunioes_ofertadas.len() >= MAX_REUNIOES_OFERTADAS {
        if let Some(primeira) = estado.reunioes_ofertadas.iter().next().cloned() {
            estado.reunioes_ofertadas.remove(&primeira);
        }
    }
    estado.reunioes_ofertadas.insert(reuniao_chave.to_string());
    estado.pendente = Some(OfertaPautaPendente {
        oferta_id: oferta_id.clone(),
        reuniao_chave: reuniao_chave.to_string(),
        janela_id: sugestao.janela_id,
        inicio_reuniao_ms: inicio_ms,
    });
    Some(OfertaPautaIlha {
        oferta_id,
        rotulo: sugestao.rotulo,
        motivo: sugestao.motivo,
    })
}

/// Revalida o clique na oferta pendente usando `observacao::revalidar_clique`.
pub fn confirmar_oferta_pauta_com(
    estado: &mut OfertasPautaState,
    oferta_id: &str,
    sessao: &observacao::Sessao,
    janela_atual: Option<&str>,
    pauta_disponivel: bool,
) -> Result<(), String> {
    let Some(pendente) = estado.pendente.as_ref() else {
        return Err("A pauta não está mais disponível.".to_string());
    };
    if pendente.oferta_id != oferta_id {
        return Err("A pauta não está mais disponível.".to_string());
    }
    let res = observacao::revalidar_clique(
        sessao,
        &pendente.janela_id,
        janela_atual.unwrap_or(""),
        pauta_disponivel,
    );
    estado.pendente = None;
    res
}

fn proxima_reuniao_em_cache(agora_ms: i64) -> Option<(String, i64, bool)> {
    crate::vigia::proxima_reuniao_em_cache(agora_ms)
        .or_else(|| crate::google::proxima_reuniao_em_cache(agora_ms))
}

fn reuniao_disponivel_em_cache(chave: &str, agora_ms: i64) -> bool {
    crate::vigia::reuniao_em_cache_disponivel(chave, agora_ms)
        || crate::google::reuniao_em_cache_disponivel(chave, agora_ms)
}

fn janela_atual_para_revalidar() -> Option<String> {
    let (_, hwnd) = crate::flow::os::foreground_target();
    if let Some(id) = hwnd {
        return Some(id.to_string());
    }
    observacao_vigia::ultima_leitura().map(|l| l.janela_id)
}

/// Revalida o clique do dono em "Abrir pauta" contra a sessão atual, a janela em foco e a pauta.
pub fn confirmar_oferta_pauta(oferta_id: &str) -> Result<(), String> {
    let agora_ms = SystemClock.now_ms();
    let sessao = super::sessao_observacao();
    let janela_atual = janela_atual_para_revalidar();
    let reuniao_chave = ofertas_guard()
        .pendente
        .as_ref()
        .filter(|p| p.oferta_id == oferta_id)
        .map(|p| p.reuniao_chave.clone());
    let pauta_disponivel = reuniao_chave
        .as_deref()
        .is_some_and(|chave| reuniao_disponivel_em_cache(chave, agora_ms));
    let mut ofertas = ofertas_guard();
    confirmar_oferta_pauta_com(
        &mut ofertas,
        oferta_id,
        &sessao,
        janela_atual.as_deref(),
        pauta_disponivel,
    )
}

/// Missões em execução no coordenador (evita disparo simultâneo da mesma missão). O valor diz se
/// chegou outro disparo durante a rodada, para não perder o clique do dono dado nesse intervalo.
static EM_EXECUCAO: LazyLock<Mutex<HashMap<String, bool>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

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

fn risco_do_motor(risco: Risco) -> RiskLevel {
    match risco {
        Risco::Baixo => RiskLevel::Low,
        Risco::Medio => RiskLevel::Medium,
        Risco::Alto => RiskLevel::High,
    }
}

/// Verificador real contra o `ToolRegistry`: a lista permitida não pode estar vazia, a ferramenta
/// precisa estar registrada e habilitada, e o risco dela tem de ser o que o dono aprovou. Uma
/// atualização que mude o risco nega o passo, em vez de rodar com a regra antiga.
struct VerificadorRegistro<'a> {
    registro: &'a crate::mochi::registry::ToolRegistry,
}

impl VerificadorPermissao for VerificadorRegistro<'_> {
    fn permissao_vigente(&self, missao: &Missao, passo: &Passo) -> bool {
        if missao.ferramentas_permitidas.is_empty() {
            return false;
        }
        missao.ferramentas_permitidas.contains(&passo.ferramenta)
            && self
                .registro
                .definition(&passo.ferramenta)
                .is_some_and(|d| d.risk == risco_do_motor(passo.risco))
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
        let argumentos = passo.argumentos.clone();
        let escreve = passo.escreve();
        // Todo passo acima de risco baixo só chega aqui com o clique do dono já consumido no portão:
        // o motor de permissão recebe esse clique, sem abrir um segundo pedido fora do broker.
        let confirmado =
            ConfirmedCardApprovalRequester::new(ferramenta.clone(), risco_do_motor(passo.risco));
        Box::pin(async move {
            let tool_ctx = crate::mochi::host::context(super::pausa_global_ativa()).await;
            let res = crate::rotinas::executor::executar_passo_unico(
                &runtime,
                &tool_ctx,
                move |_| Box::new(confirmado),
                &app,
                &ferramenta,
                argumentos,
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
                    "O passo foi interrompido e pode já ter sido feito. Confira antes: aprovar faz de novo.".into(),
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
        if m.cancelada {
            return ResultadoMissao::Parada("A missão foi cancelada.".into());
        }
        if m.pausada {
            return ResultadoMissao::Parada("A missão está pausada.".into());
        }
        let chave = chave_ocorrencia(m, passo, ctx.janela_atual.as_ref());
        let imp_atual = missao::impressao(m);

        // 1. Retomada / reconciliação de tentativas anteriores (efeito confirmado nunca repete).
        let mut permite_reexecutar_apos_ausente = false;
        // Efeito incerto: só o clique do dono libera uma nova tentativa, e ele vale uma vez.
        let mut confirmado = false;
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
                        Acao::PedirDecisaoDoDono | Acao::Revalidar
                            if portao.consumir(&m.id, &passo.id, &imp_atual) =>
                        {
                            confirmado = true;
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
                Acao::PedirDecisaoDoDono if portao.consumir(&m.id, &passo.id, &imp_atual) => {
                    confirmado = true;
                    permite_reexecutar_apos_ausente = true;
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
                if !confirmado && !portao.consumir(&m.id, &passo.id, &imp_atual) {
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
                if passo.escreve() && !confirmado && !portao.consumir(&m.id, &passo.id, &imp_atual)
                {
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

/// Com a missão já rodando devolve `false`; `repetir` pede outra rodada quando ela terminar.
fn adquirir_missao(missao_id: &str, repetir: bool) -> bool {
    let mut em_execucao = EM_EXECUCAO.lock().unwrap_or_else(PoisonError::into_inner);
    if let Some(pendente) = em_execucao.get_mut(missao_id) {
        *pendente |= repetir;
        return false;
    }
    em_execucao.insert(missao_id.to_string(), false);
    true
}

/// Libera a missão e devolve `true` quando outro disparo chegou durante a rodada.
fn liberar_missao(missao_id: &str) -> bool {
    EM_EXECUCAO
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .remove(missao_id)
        .unwrap_or(false)
}

fn contexto_atual(janela: Option<TransicaoJanela>) -> ContextoExecucao {
    let modos = super::silencio::modos_no_app();
    let global_pausada = super::pausa_global_ativa();
    let observacao_ativa = super::observacao_ativa();
    let janela_atual = janela.or_else(|| {
        observacao_vigia::ultima_leitura().map(|l| TransicaoJanela {
            geracao: 0,
            janela_id: l.janela_id,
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
    // Troca de janela não repete: outra virá. O clique do dono, sim.
    if !adquirir_missao(missao_id, janela.is_none()) {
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
        if liberar_missao(&id) {
            disparar_missao(&app_handle, &id);
        }
        broker::emitir_missoes_changed(&app_handle);
    });
}

fn missoes_elegiveis_na_transicao(
    missoes: &missao::Missoes,
    transicao: &TransicaoJanela,
) -> Vec<String> {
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
}

/// Chamado por `observacao_vigia` quando uma janela autorizada muda durante `Estado::Ativa`.
/// Aciona missões `Modo::SomenteNaSessao` aprovadas e não pausadas que aceitam esse app.
pub fn ao_transicionar_janela(app: &AppHandle, transicao: TransicaoJanela) {
    if super::pausa_global_ativa() {
        return;
    }
    let elegiveis: Vec<String> = {
        let missoes = missao::trancar();
        missoes_elegiveis_na_transicao(&missoes, &transicao)
    };
    for id in elegiveis {
        disparar_missao_com_janela(app, &id, Some(transicao.clone()));
    }
    let agora_ms = SystemClock.now_ms();
    let situacao = broker::situacao_atual(agora_ms);
    let sessao = super::sessao_observacao();
    let reuniao = proxima_reuniao_em_cache(agora_ms);
    let reuniao_ref = reuniao
        .as_ref()
        .map(|(chave, inicio_ms, pronta)| (chave.as_str(), *inicio_ms, *pronta));
    let oferta = {
        let mut ofertas = ofertas_guard();
        avaliar_oferta_pauta(
            &mut ofertas,
            &sessao,
            &transicao,
            &situacao,
            reuniao_ref,
            agora_ms,
            MARGEM_OFERTA_PAUTA_MS,
        )
    };
    if let Some(oferta) = oferta {
        let _ = app.emit_to(crate::island::WINDOW_LABEL, "proativo-oferta-pauta", oferta);
    }
}

/// Chamado quando a observação para (encerramento, pausa, bloqueio, privado ou pausa global).
/// Limpa confirmações de passo de missões restritas à sessão e invalida oferta pré-reunião pendente.
pub fn ao_parar_observacao() {
    ofertas_guard().pendente = None;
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
                motivo: String::new(),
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
                    argumentos: missao::sem_argumentos(),
                    envia_a_terceiros: false,
                },
                Passo {
                    id: "p2".into(),
                    ferramenta: "editor_inserir".into(),
                    risco: Risco::Medio,
                    destino: "editor:rascunho".into(),
                    exclusivo_do_chat: false,
                    argumentos: missao::sem_argumentos(),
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
                janela_id: "hwnd-1".into(),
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
    fn risco_da_ferramenta_diferente_do_aprovado_nega_o_passo() {
        let registro = crate::mochi::registry::ToolRegistry::with_default_tools();
        let risco = registro.definition("ping").unwrap().risk;
        let mut m = missao_leitura_e_escrita().missao;
        m.ferramentas_permitidas = vec!["ping".into()];
        m.passos[0].ferramenta = "ping".into();
        let verificador = VerificadorRegistro {
            registro: &registro,
        };
        for r in [Risco::Baixo, Risco::Medio, Risco::Alto] {
            m.passos[0].risco = r;
            assert_eq!(
                verificador.permissao_vigente(&m, &m.passos[0]),
                risco_do_motor(r) == risco
            );
        }
    }

    #[test]
    fn efeito_incerto_repete_uma_vez_so_com_novo_clique() {
        let mut reg = missao_leitura_e_escrita();
        reg.missao.passos.remove(0);
        let imp = missao::impressao(&reg.missao);
        missao::aprovar(&mut reg.missao, &imp).unwrap();
        let arm = ArmazenamentoMemoria::com(reg);
        let portao = PortaoMemoria::novo();
        let clicar = || {
            portao.broker.lock().unwrap().passos_confirmados.insert((
                "ms-coord-1".into(),
                "p2".into(),
                imp.clone(),
            ));
        };
        let perm = PermissoesFixas {
            permitidas: vec!["editor_inserir".into()],
        };
        let exec = ExecutorFake::com(vec![
            ResultadoPasso::Incerto("queda".into()),
            ResultadoPasso::Confirmado,
        ]);
        let ctx = ctx_sessao_ativa();
        let rodar = || {
            run_async(executar_missao_com(
                "ms-coord-1",
                &ctx,
                &arm,
                &perm,
                &portao,
                &exec,
                &ReconciliadorPadrao,
            ))
        };
        let feitos = || exec.executados.lock().unwrap().len();

        clicar();
        assert!(matches!(
            rodar(),
            ResultadoMissao::AguardandoConfirmacao { .. }
        ));
        // Sem clique novo não repete, por mais que rode.
        assert!(matches!(
            rodar(),
            ResultadoMissao::AguardandoConfirmacao { .. }
        ));
        assert_eq!(feitos(), 1);
        clicar();
        assert_eq!(rodar(), ResultadoMissao::Concluida);
        assert_eq!(rodar(), ResultadoMissao::Concluida);
        assert_eq!(feitos(), 2);
    }

    #[test]
    fn clique_durante_a_rodada_pede_outra_e_troca_de_janela_nao() {
        let id = "ms-teste-em-execucao";
        assert!(adquirir_missao(id, true));
        assert!(!adquirir_missao(id, false));
        assert!(!liberar_missao(id));
        assert!(adquirir_missao(id, true));
        assert!(!adquirir_missao(id, true));
        assert!(!adquirir_missao(id, false));
        assert!(liberar_missao(id));
        assert!(!liberar_missao(id));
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
            janela_id: "hwnd-1".into(),
            app: "outlook".into(),
            titulo: "Pauta\n\tsecreta".into(),
        });
        let trans = sanitizar_transicao(&obs, &None, &leitura).expect("ativa emite transição");
        assert_eq!(trans.janela_id, "hwnd-1");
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

    #[test]
    fn oferta_pauta_emite_uma_vez_por_reuniao_e_respeita_sessao_margem_e_situacao() {
        let obs = Observacao::default().aplicar(
            Evento::LigarManual {
                apps: vec!["outlook".into()],
            },
            1_000,
        );
        let trans = TransicaoJanela {
            geracao: obs.sessao.geracao,
            janela_id: "hwnd-42".into(),
            app: "outlook".into(),
            titulo: "Reunião".into(),
        };
        let agora = 1_000_000;
        let inicio = agora + 5 * 60_000;
        let livre = canais::Situacao::default();
        let mut estado = OfertasPautaState::default();

        // Fora da margem não sugere.
        assert!(avaliar_oferta_pauta(
            &mut estado,
            &obs.sessao,
            &trans,
            &livre,
            Some(("ev-1", agora + 20 * 60_000, true)),
            agora,
            MARGEM_OFERTA_PAUTA_MS,
        )
        .is_none());

        // Sem pauta disponível não sugere.
        assert!(avaliar_oferta_pauta(
            &mut estado,
            &obs.sessao,
            &trans,
            &livre,
            Some(("ev-1", inicio, false)),
            agora,
            MARGEM_OFERTA_PAUTA_MS,
        )
        .is_none());

        // Situações de silêncio/privacidade suprimem a oferta na ilha.
        for sit in [
            canais::Situacao {
                pausa_global: true,
                ..livre.clone()
            },
            canais::Situacao {
                concentracao_absoluta: true,
                ..livre.clone()
            },
            canais::Situacao {
                compartilhando_tela: true,
                ..livre.clone()
            },
            canais::Situacao {
                tela_bloqueada: true,
                ..livre.clone()
            },
            canais::Situacao {
                fora_do_pc: true,
                ..livre.clone()
            },
        ] {
            assert!(avaliar_oferta_pauta(
                &mut estado,
                &obs.sessao,
                &trans,
                &sit,
                Some(("ev-1", inicio, true)),
                agora,
                MARGEM_OFERTA_PAUTA_MS,
            )
            .is_none());
        }

        // Sessão pausada ou privada não sugere.
        let pausada = obs.aplicar(Evento::Pausar, agora);
        assert!(avaliar_oferta_pauta(
            &mut estado,
            &pausada.sessao,
            &trans,
            &livre,
            Some(("ev-1", inicio, true)),
            agora,
            MARGEM_OFERTA_PAUTA_MS,
        )
        .is_none());
        let privada = obs.aplicar(Evento::ModoPrivado(true), agora);
        assert!(avaliar_oferta_pauta(
            &mut estado,
            &privada.sessao,
            &trans,
            &livre,
            Some(("ev-1", inicio, true)),
            agora,
            MARGEM_OFERTA_PAUTA_MS,
        )
        .is_none());

        // Sessão ativa, dentro da margem e com pauta disponível: emite uma oferta pt-BR.
        let oferta = avaliar_oferta_pauta(
            &mut estado,
            &obs.sessao,
            &trans,
            &livre,
            Some(("ev-1", inicio, true)),
            agora,
            MARGEM_OFERTA_PAUTA_MS,
        )
        .expect("deveria emitir oferta");
        assert_eq!(oferta.rotulo, "Abrir pauta");
        assert_eq!(
            oferta.motivo,
            "Há uma reunião em 5 min e a pauta está disponível."
        );

        // Nova transição para a mesma reunião é deduplicada (no máximo uma oferta por reunião).
        assert!(avaliar_oferta_pauta(
            &mut estado,
            &obs.sessao,
            &trans,
            &livre,
            Some(("ev-1", inicio, true)),
            agora + 10_000,
            MARGEM_OFERTA_PAUTA_MS,
        )
        .is_none());
    }

    #[test]
    fn revalidacao_de_clique_exige_sessao_ativa_mesma_janela_e_pauta_disponivel() {
        let obs = Observacao::default().aplicar(
            Evento::LigarManual {
                apps: vec!["outlook".into()],
            },
            1_000,
        );
        let trans = TransicaoJanela {
            geracao: obs.sessao.geracao,
            janela_id: "hwnd-42".into(),
            app: "outlook".into(),
            titulo: "Reunião".into(),
        };
        let agora = 1_000_000;
        let inicio = agora + 5 * 60_000;
        let livre = canais::Situacao::default();

        // 1. Clique válido: sessão ativa, não privada, mesma janela e pauta disponível.
        let mut estado = OfertasPautaState::default();
        let oferta = avaliar_oferta_pauta(
            &mut estado,
            &obs.sessao,
            &trans,
            &livre,
            Some(("ev-ok", inicio, true)),
            agora,
            MARGEM_OFERTA_PAUTA_MS,
        )
        .unwrap();
        assert!(confirmar_oferta_pauta_com(
            &mut estado,
            &oferta.oferta_id,
            &obs.sessao,
            Some("hwnd-42"),
            true,
        )
        .is_ok());

        // 2. Janela mudou antes do clique -> erro em pt-BR.
        let mut estado = OfertasPautaState::default();
        let oferta = avaliar_oferta_pauta(
            &mut estado,
            &obs.sessao,
            &trans,
            &livre,
            Some(("ev-win", inicio, true)),
            agora,
            MARGEM_OFERTA_PAUTA_MS,
        )
        .unwrap();
        let err = confirmar_oferta_pauta_com(
            &mut estado,
            &oferta.oferta_id,
            &obs.sessao,
            Some("hwnd-99"),
            true,
        )
        .unwrap_err();
        assert_eq!(err, "A janela mudou desde a sugestão; nada foi aberto.");

        // 3. Sessão pausada ou modo privado -> erro em pt-BR.
        let mut estado = OfertasPautaState::default();
        let oferta = avaliar_oferta_pauta(
            &mut estado,
            &obs.sessao,
            &trans,
            &livre,
            Some(("ev-pausa", inicio, true)),
            agora,
            MARGEM_OFERTA_PAUTA_MS,
        )
        .unwrap();
        let pausada = obs.aplicar(Evento::Pausar, agora + 1_000);
        let err = confirmar_oferta_pauta_com(
            &mut estado,
            &oferta.oferta_id,
            &pausada.sessao,
            Some("hwnd-42"),
            true,
        )
        .unwrap_err();
        assert_eq!(
            err,
            "A observação não está ativa; a sugestão foi cancelada."
        );

        // 4. Pauta indisponível no momento do clique -> erro em pt-BR.
        let mut estado = OfertasPautaState::default();
        let oferta = avaliar_oferta_pauta(
            &mut estado,
            &obs.sessao,
            &trans,
            &livre,
            Some(("ev-sem-pauta", inicio, true)),
            agora,
            MARGEM_OFERTA_PAUTA_MS,
        )
        .unwrap();
        let err = confirmar_oferta_pauta_com(
            &mut estado,
            &oferta.oferta_id,
            &obs.sessao,
            Some("hwnd-42"),
            false,
        )
        .unwrap_err();
        assert_eq!(err, "A pauta não está mais disponível.");
    }

    #[test]
    fn recusar_passo_pausa_missao_e_transicao_de_janela_nao_repede_ate_retomar() {
        let arm = ArmazenamentoMemoria::com(missao_leitura_e_escrita());
        let portao = PortaoMemoria::novo();
        let perm = PermissoesFixas {
            permitidas: vec!["pagina_ler".into(), "editor_inserir".into()],
        };
        let exec = ExecutorFake::com(vec![ResultadoPasso::Confirmado, ResultadoPasso::Confirmado]);
        let ctx = ctx_sessao_ativa();
        let transicao = ctx.janela_atual.clone().unwrap();

        // Antes da recusa, a missão é elegível na transição de janela.
        assert_eq!(
            missoes_elegiveis_na_transicao(&arm.missoes.lock().unwrap(), &transicao),
            vec!["ms-coord-1".to_string()]
        );

        // p1 (leitura) roda; p2 (escrita) pede confirmação.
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

        // Dono recusa o passo: pausa a missão e limpa confirmações abertas.
        let perm_canal = Permissoes {
            canais_autorizados: vec![Canal::Hub, Canal::Ilha],
            aprovacao_habilitada: vec![Canal::Hub, Canal::Ilha],
            ..Permissoes::default()
        };
        let (aceite, foto) = aplicar_resposta(
            &mut portao.broker.lock().unwrap(),
            &mut arm.missoes.lock().unwrap(),
            &RespostaDoCanal {
                canal: Canal::Ilha,
                ocorrencia_id: &ocorrencia_id,
                versao_pedido: 1,
                decisao: DecisaoCanal::Recusar,
                impressao_vista: None,
                agora_ms: 11_000,
            },
            &perm_canal,
        );
        assert_eq!(aceite, crate::proativo::canais::Aceite::Efeito);
        assert!(foto.is_some());
        assert!(arm.carregar("ms-coord-1").unwrap().missao.pausada);
        assert!(portao
            .broker
            .lock()
            .unwrap()
            .confirmacoes_de_passo
            .is_empty());

        // Próxima transição de janela pula a missão pausada e não dispara novo pedido.
        assert!(
            missoes_elegiveis_na_transicao(&arm.missoes.lock().unwrap(), &transicao).is_empty()
        );

        let r_pausada = run_async(executar_missao_com(
            "ms-coord-1",
            &ctx,
            &arm,
            &perm,
            &portao,
            &exec,
            &ReconciliadorPadrao,
        ));
        assert!(matches!(r_pausada, ResultadoMissao::Parada(_)));
        assert!(portao
            .broker
            .lock()
            .unwrap()
            .confirmacoes_de_passo
            .is_empty());

        // Retomar explicitamente devolve elegibilidade na transição e permite novo pedido de passo.
        arm.missoes
            .lock()
            .unwrap()
            .retomar("ms-coord-1")
            .expect("retomar missão aprovada");
        assert_eq!(
            missoes_elegiveis_na_transicao(&arm.missoes.lock().unwrap(), &transicao),
            vec!["ms-coord-1".to_string()]
        );

        let r_retomada = run_async(executar_missao_com(
            "ms-coord-1",
            &ctx,
            &arm,
            &perm,
            &portao,
            &exec,
            &ReconciliadorPadrao,
        ));
        assert!(matches!(
            r_retomada,
            ResultadoMissao::AguardandoConfirmacao { passo_id, .. } if passo_id == "p2"
        ));
    }
}
