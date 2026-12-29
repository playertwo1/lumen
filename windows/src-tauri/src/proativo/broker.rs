// Broker unificado de entrega pró-ativa: compartilha um único `Doser` entre `proativo` e `vigia`,
// respeita `falaCaladas` (`settings.json`) em todas as superfícies, evita disparo simultâneo em
// ilha + Windows Toast + chat próprio e registra entregas de resumo do dia e de compromissos para
// que `Falas.checkBomDia` e `IlhaInfo` não repitam um aviso já entregue.
//
// Ordem dos travamentos (sem deadlock):
// `pessoal::with_store` → `proativo::RUNTIME` → `vigia::RUNTIME` → `BROKER`.
// Este módulo nunca trava `pessoal`, `proativo` nem `vigia`.
//
// CPU (D10): nenhum timer nem tarefa de fundo.
// Privacidade (D2, D24): em disco vão só a data do resumo e hashes opacos (`ev-…`) de eventos.

use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;
use std::sync::atomic::Ordering;
use std::sync::{LazyLock, Mutex, MutexGuard, OnceLock, PoisonError};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

use super::canais::{
    self, Aceite, Aviso, Canal, Decisao, Entrega, Escolha, Permissoes, ProximaAcao, Resposta,
};
use super::dose::{Clock, Doser, SystemClock};
use super::estado::{self, hash_id};
use super::missao::{self, FotoMissoes, Missoes, Risco};
use super::motor::{day_string, Released};
use super::permissoes;
use super::politica::{self, AlertType, Outcome, PolicyState};
use super::silencio::{self, Prioridade, PREFIXO_PROATIVO, PREFIXO_VIGIA};
use crate::tasks::model::{local_parts_at, TODO_TIME_ZONE};
use crate::vigia::estado::{Pend, What};

const ZONE: &str = TODO_TIME_ZONE;
const MAX_MEETING_KEYS: usize = 100;
const MAX_PENDING_DELIVERIES: usize = 32;
const MAX_OCORRENCIAS_CANAIS: usize = 256;
const FILE_NAME: &str = "broker.json";

// Ordem de preferência de cada escolha de superfície. Repete a ordem que o broker já usava e que
// os testes existentes fixam. Não é a ordem global de `canais::ORDEM` (que põe Windows antes do
// WhatsApp próprio). Decisão de produto pendente: unificar ou manter duas ordens.
const ORDEM_PROATIVO: [Canal; 3] = [Canal::Ilha, Canal::WhatsAppProprio, Canal::Windows];
const ORDEM_VIGIA: [Canal; 3] = [Canal::WhatsAppProprio, Canal::Ilha, Canal::Windows];
const ORDEM_ROTINA_TEXTO: [Canal; 3] = [Canal::WhatsAppProprio, Canal::Windows, Canal::Ilha];
const ORDEM_PROATIVO_FALLBACK: [Canal; 2] = [Canal::WhatsAppProprio, Canal::Windows];
const ORDEM_VIGIA_FALLBACK: [Canal; 1] = [Canal::Windows];

/// Tempo sem teclado nem mouse (em segundos) a partir do qual o dono é considerado fora do PC.
pub const FORA_DO_PC_IDLE_SECS: f64 = 300.0;

/// Mapeia sinais locais em `canais::Situacao` (puro, sem E/S nem relógio).
pub fn situacao_de(
    contexto: silencio::Contexto,
    modos: &silencio::Modos,
    tela_bloqueada: bool,
    pausa_global: bool,
    idle_secs: Option<f64>,
    agora_ms: i64,
) -> canais::Situacao {
    canais::Situacao {
        pausa_global: pausa_global || modos.pausa_global,
        concentracao_absoluta: modos
            .concentracao_absoluta_ate_ms
            .is_some_and(|ate| agora_ms < ate),
        compartilhando_tela: matches!(
            contexto,
            silencio::Contexto::CompartilhandoTela | silencio::Contexto::Apresentacao
        ),
        tela_bloqueada,
        em_reuniao: contexto == silencio::Contexto::Reuniao,
        fora_do_pc: idle_secs.is_some_and(|s| s >= FORA_DO_PC_IDLE_SECS),
        fones_conectados: false,
    }
}

/// Amostra a situação atual sob demanda (sem timer, sem log e sempre antes de travar `BROKER`).
pub(crate) fn situacao_atual(agora_ms: i64) -> canais::Situacao {
    let contexto = silencio::contexto_atual();
    let modos = silencio::modos_no_app();
    let tela_bloqueada = crate::avisos_windows::tela_bloqueada();
    let pausa_global = super::pausa_global_ativa();
    let idle_secs = crate::vitals::idle_seconds();
    situacao_de(
        contexto,
        &modos,
        tela_bloqueada,
        pausa_global,
        idle_secs,
        agora_ms,
    )
}

/// Superfície escolhida para entregar um aviso (no máximo uma por ciclo, sem duplicar).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Surface {
    Island,
    SelfChat,
    Toast,
}

impl Surface {
    /// Superfícies desktop interativas onde o dono pode clicar no aviso (contam para pausa automática).
    pub fn is_interactive_desktop(self) -> bool {
        matches!(self, Surface::Island | Surface::Toast)
    }
}

/// Quais superfícies estão disponíveis neste momento.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct SurfaceAvailability {
    pub island_available: bool,
    pub toast_available: bool,
    pub self_chat_enabled: bool,
    /// O Windows reporta tela bloqueada, tela cheia, apresentação ou "não perturbe".
    pub os_quiet: bool,
}

/// Origem do aviso na ilha: permite texto específico e abrir a página certa no Hub.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum IslandNoticeSource {
    Proativo,
    Vigia,
    Routine,
}

/// Carga do evento `proativo-aviso` na ilha (`{ waiting, others, source, deliveryId?, routineName?, routineFailure? }`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IslandNotice {
    pub waiting: usize,
    pub others: usize,
    pub source: IslandNoticeSource,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub delivery_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub routine_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub routine_failure: Option<bool>,
}

/// Aviso efêmero de rotina retido só em memória durante silêncio (nunca vai ao disco nem a log).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HeldRoutineNotice {
    pub routine_name: String,
    pub msg: String,
    pub is_failure: bool,
    pub created_at_ms: i64,
}

/// Tipo de entrega pendente aguardando confirmação visual da ilha.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PendingDeliveryKind {
    Proativo {
        plan: ProativoPlan,
        mostrou_items: Vec<(AlertType, Option<String>)>,
        now_ms: i64,
    },
    Vigia {
        plan: VigiaPlan,
        now_ms: i64,
    },
    Routine {
        target_hash: Option<String>,
        now_ms: i64,
    },
}

/// Registro em memória de um aviso emitido para a ilha enquanto aguarda confirmação.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PendingIslandDelivery {
    pub id: String,
    pub kind: PendingDeliveryKind,
    /// Ocorrência do núcleo de canais (AP05b) que aguarda a confirmação da ilha.
    pub ocorrencia: Option<String>,
}

/// Resultado informado pela ilha sobre a tentativa de exibir um aviso `proativo-aviso`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum IslandAckOutcome {
    /// Aviso exibido na ilha (cartão de fala ou aviso compacto).
    Displayed,
    /// Aviso suprimido (perfil silencioso, ilha expandida ou pausada): tenta superfície alternativa.
    Suppressed,
    /// Categoria silenciada pelo dono (`falaCaladas`) ou horário de silêncio: sem fallback nem `Mostrou`.
    Muted,
}

/// Próxima ação de fallback quando a ilha reporta supressão.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum FallbackAction {
    None,
    ProativoSelfChat {
        waiting: usize,
        others: usize,
    },
    ProativoToast {
        waiting: usize,
        others: usize,
        mostrou_items: Vec<(AlertType, Option<String>)>,
        now_ms: i64,
    },
    VigiaToast {
        plan: VigiaPlan,
        now_ms: i64,
    },
}

/// Estado compartilhado do broker: um único `Doser` + registro opaco de resumo e compromissos.
#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct BrokerState {
    #[serde(skip)]
    pub doser: Doser,
    #[serde(skip)]
    pub next_delivery_seq: u64,
    #[serde(skip)]
    pub pending_island: Vec<PendingIslandDelivery>,
    /// Ocorrências de entrega e resposta por canal (AP05b). Só em memória, como `pending_island`.
    #[serde(skip)]
    pub canais: canais::Registro,
    /// Metadados originais de cada ocorrência registrada no núcleo (sensibilidade e vencimento).
    /// Só em memória; podado junto com `canais`.
    #[serde(skip)]
    pub avisos_registrados: BTreeMap<String, Aviso>,
    /// Vínculo de cada aviso de missão à missão e à versão do pedido (AP05b.3). Só em memória.
    #[serde(skip)]
    pub avisos_de_missao: BTreeMap<String, AvisoDeMissao>,
    /// Pedidos de confirmação de passo (`PedirClique` / `PedirDecisaoDoDono`) vinculados a missão,
    /// versão, passo e impressão. Só em memória.
    #[serde(skip)]
    pub confirmacoes_de_passo: BTreeMap<String, ConfirmacaoDePasso>,
    /// Missões paradas num passo que pediu decisão quando nenhum canal podia avisar. Só em memória;
    /// `tentar_pendentes` pede de novo quando a situação permite.
    #[serde(skip)]
    pub passos_sem_canal: BTreeSet<String>,
    /// Cliques já confirmados pelo dono para passos específicos: `(missao_id, passo_id, impressao)`.
    /// Consumidos uma única vez; edição de escopo muda a impressão e invalida o clique anterior.
    #[serde(skip)]
    pub passos_confirmados: BTreeSet<(String, String, String)>,
    #[serde(skip)]
    pub canal_seq: u64,
    /// Avisos de rotina retidos em memória durante silêncio do sistema ou do app (nunca persistidos).
    #[serde(skip)]
    pub held_routine_notices: Vec<HeldRoutineNotice>,
    /// Último dia (`aaaa-mm-dd`) em que o resumo/bom-dia já foi entregue.
    pub briefing_day: String,
    /// Chaves opacas (`ev-…`) de compromissos já avisados (vigia 30 min ou ilha 10 min).
    pub meeting_keys: Vec<String>,
}

impl BrokerState {
    pub fn register_pending_island(&mut self, kind: PendingDeliveryKind) -> String {
        self.next_delivery_seq = self.next_delivery_seq.wrapping_add(1);
        let id = format!("dlv-{}", self.next_delivery_seq);
        self.pending_island.push(PendingIslandDelivery {
            id: id.clone(),
            kind,
            ocorrencia: None,
        });
        if self.pending_island.len() > MAX_PENDING_DELIVERIES {
            let drop = self.pending_island.len() - MAX_PENDING_DELIVERIES;
            self.pending_island.drain(..drop);
        }
        id
    }

    /// Liga a entrega pendente da ilha à ocorrência do núcleo que a registrou.
    pub fn vincular_ocorrencia(&mut self, delivery_id: &str, ocorrencia: String) {
        if let Some(pending) = self.pending_island.iter_mut().find(|p| p.id == delivery_id) {
            pending.ocorrencia = Some(ocorrencia);
        }
    }

    pub fn take_pending_island(&mut self, id: &str) -> Option<PendingIslandDelivery> {
        let pos = self.pending_island.iter().position(|p| p.id == id)?;
        Some(self.pending_island.remove(pos))
    }
    pub fn briefing_delivered(&self, day: &str) -> bool {
        !day.is_empty() && self.briefing_day == day
    }

    pub fn mark_briefing(&mut self, day: &str) -> bool {
        if day.is_empty() || self.briefing_day == day {
            return false;
        }
        self.briefing_day = day.to_string();
        true
    }

    pub fn meeting_delivered(&self, event_key: &str) -> bool {
        !event_key.is_empty() && self.meeting_keys.iter().any(|k| k == event_key)
    }

    pub fn mark_meeting_key(&mut self, event_key: &str) -> bool {
        if event_key.is_empty() || self.meeting_delivered(event_key) {
            return false;
        }
        self.meeting_keys.push(event_key.to_string());
        if self.meeting_keys.len() > MAX_MEETING_KEYS {
            let drop = self.meeting_keys.len() - MAX_MEETING_KEYS;
            self.meeting_keys.drain(..drop);
        }
        true
    }

    /// Retém em memória um aviso de rotina durante silêncio, respeitando `MAX_RETIDOS`. O texto
    /// fica inteiro (já vem higienizado da rotina); só o nome é higienizado de novo.
    pub fn hold_routine_notice(&mut self, notice: HeldRoutineNotice) {
        if notice.msg.trim().is_empty() {
            return;
        }
        self.held_routine_notices.push(HeldRoutineNotice {
            routine_name: crate::mochi::sanitize::sanitize_external_text(&notice.routine_name, 60),
            msg: notice.msg,
            is_failure: notice.is_failure,
            created_at_ms: notice.created_at_ms,
        });
        if self.held_routine_notices.len() > silencio::MAX_RETIDOS {
            let drop = self.held_routine_notices.len() - silencio::MAX_RETIDOS;
            self.held_routine_notices.drain(..drop);
        }
    }

    /// Esvazia a fila de avisos de rotina retidos; quem chama devolve o que não sair (`hold_routine_notice`).
    pub fn take_held_routine_notices(&mut self) -> Vec<HeldRoutineNotice> {
        std::mem::take(&mut self.held_routine_notices)
    }
}

// ── Núcleo de canais (AP05b): um canal por aviso e entrega registrada nele ────

/// Aviso do broker com metadados explícitos de sensibilidade, risco e validade.
/// Leva apenas identificador opaco: o texto fica com quem monta a mensagem.
fn aviso_do_broker(
    ocorrencia_id: &str,
    e_aprovacao: bool,
    contem_dado_pessoal: bool,
    risco_alto: bool,
    vence_ms: i64,
) -> Aviso {
    Aviso {
        ocorrencia_id: ocorrencia_id.to_string(),
        prioridade_alta: false,
        contem_dado_pessoal,
        e_aprovacao,
        versao_pedido: 1,
        vence_ms,
        risco_alto,
    }
}

fn canal_da_superficie(surface: Surface) -> Canal {
    match surface {
        Surface::Island => Canal::Ilha,
        Surface::SelfChat => Canal::WhatsAppProprio,
        Surface::Toast => Canal::Windows,
    }
}

fn superficie_do_canal(canal: Canal) -> Option<Surface> {
    match canal {
        Canal::Ilha => Some(Surface::Island),
        Canal::WhatsAppProprio => Some(Surface::SelfChat),
        Canal::Windows => Some(Surface::Toast),
        Canal::Hub => None,
        #[cfg(test)]
        Canal::Voz | Canal::SegundaMente => None,
    }
}

/// Escolhe um único canal pelo núcleo, entre os disponíveis, na ordem dada, aplicando a situação
/// atual e a sensibilidade do aviso (discrição em tela compartilhada/bloqueada e ausência no PC).
fn escolher_superficie(
    ordem: &[Canal],
    disponiveis: &[Option<Canal>],
    situacao: &canais::Situacao,
    contem_dado_pessoal: bool,
    risco_alto: bool,
    vence_ms: i64,
    agora_ms: i64,
) -> Option<Surface> {
    let perm = Permissoes {
        canais_autorizados: disponiveis.iter().flatten().copied().collect(),
        ..Permissoes::default()
    };
    let aviso = aviso_do_broker("", false, contem_dado_pessoal, risco_alto, vence_ms);
    match canais::escolher_canal_na_ordem(&aviso, &perm, situacao, agora_ms, ordem) {
        Escolha::Canal(canal) => superficie_do_canal(canal),
        Escolha::Aguardar(_) | Escolha::Bloquear(_) => None,
    }
}

fn resultado_de(entregue: bool) -> Entrega {
    if entregue {
        Entrega::Ok
    } else {
        Entrega::FalhaConfirmada
    }
}

fn podar_vinculos(state: &mut BrokerState) {
    state.canais.limitar(MAX_OCORRENCIAS_CANAIS);
    let registro = &state.canais;
    state
        .avisos_registrados
        .retain(|chave, _| registro.ocorrencia(chave).is_some());
    state
        .avisos_de_missao
        .retain(|chave, _| registro.ocorrencia(chave).is_some());
    state
        .confirmacoes_de_passo
        .retain(|chave, _| registro.ocorrencia(chave).is_some());
}

/// Registra no núcleo uma ocorrência nova entregue (ou em andamento) por `canal` guardando a
/// sensibilidade e o vencimento originais; devolve o id opaco.
fn registrar_entrega_com(
    state: &mut BrokerState,
    canal: Canal,
    resultado: Entrega,
    contem_dado_pessoal: bool,
    vence_ms: i64,
) -> String {
    state.canal_seq = state.canal_seq.wrapping_add(1);
    // Largura fixa: a ordem das chaves do `BTreeMap` é a ordem de criação.
    let id = format!("cnl-{:012}", state.canal_seq);
    let aviso = aviso_do_broker(&id, false, contem_dado_pessoal, false, vence_ms);
    canais::entregar(&mut state.canais, &aviso, canal, resultado);
    state.avisos_registrados.insert(id.clone(), aviso);
    podar_vinculos(state);
    id
}

#[cfg(test)]
fn registrar_entrega(state: &mut BrokerState, canal: Canal, resultado: Entrega) -> String {
    registrar_entrega_com(state, canal, resultado, false, i64::MAX)
}

/// Confere antes do envio se a ocorrência original ainda pode ir para `canal` em `agora_ms`,
/// respeitando vencimento e `contem_dado_pessoal` da ocorrência original.
fn pode_revalidar_fallback(
    state: &BrokerState,
    ocorrencia: &str,
    canal: Canal,
    situacao: &canais::Situacao,
    agora_ms: i64,
) -> Option<Aviso> {
    let aviso = state.avisos_registrados.get(ocorrencia)?.clone();
    if agora_ms >= aviso.vence_ms {
        return None;
    }
    if situacao.pausa_global || situacao.concentracao_absoluta {
        return None;
    }
    if canais::aviso_discreto(&aviso, situacao) && !matches!(canal, Canal::WhatsAppProprio) {
        return None;
    }
    Some(aviso)
}

/// Troca de canal depois da ilha suprimir ou falhar: revalida respeitando vencimento e dado
/// pessoal da ocorrência original, libera o canal de fallback e registra a tentativa nele.
fn registrar_fallback_com(
    state: &mut BrokerState,
    ocorrencia: &str,
    canal: Canal,
    resultado: Entrega,
    situacao: &canais::Situacao,
    agora_ms: i64,
) -> ProximaAcao {
    let Some(aviso) = pode_revalidar_fallback(state, ocorrencia, canal, situacao, agora_ms) else {
        return ProximaAcao::Nada;
    };
    if canais::revalidar(&mut state.canais, &aviso, agora_ms).is_err()
        || canais::retomar_em_outro_canal(&mut state.canais, ocorrencia, canal).is_err()
    {
        return ProximaAcao::Nada;
    }
    canais::entregar(&mut state.canais, &aviso, canal, resultado)
}

#[cfg(test)]
fn registrar_fallback(
    state: &mut BrokerState,
    ocorrencia: &str,
    canal: Canal,
    resultado: Entrega,
    agora_ms: i64,
) -> ProximaAcao {
    registrar_fallback_com(
        state,
        ocorrencia,
        canal,
        resultado,
        &canais::Situacao::default(),
        agora_ms,
    )
}

/// Valida uma resposta de canal contra a ocorrência registrada. Só a primeira válida produz efeito;
/// as seguintes (duplicadas ou de outro canal) são ignoradas e não executam nada de novo.
/// Produção: `aplicar_resposta`, que também liga à missão. Esta função fica para o núcleo puro.
#[cfg_attr(not(test), allow(dead_code))]
pub(crate) fn resposta_no_broker(
    state: &mut BrokerState,
    resp: &Resposta,
    aviso: &Aviso,
    perm: &Permissoes,
    agora_ms: i64,
) -> Aceite {
    canais::aceitar_resposta(&mut state.canais, resp, aviso, perm, agora_ms)
}

// ── Resposta vinculada à missão e ao pedido vigente (AP05b.3) ─────────────────

/// Aviso de aprovação de uma missão. Liga a ocorrência do núcleo à missão e à versão do pedido que o
/// dono viu. Só em memória, como o resto do registro de canais.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct AvisoDeMissao {
    pub missao_id: String,
    pub versao_pedido: u64,
    pub vence_ms: i64,
    pub e_aprovacao: bool,
}

/// Pedido de confirmação de um passo de missão (`PedirClique` ou `PedirDecisaoDoDono`), vinculado
/// ao id da missão, à versão do pedido, ao id do passo e à impressão vigente. Só em memória.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct ConfirmacaoDePasso {
    pub missao_id: String,
    pub versao_pedido: u64,
    pub passo_id: String,
    pub impressao_esperada: String,
    pub vence_ms: i64,
    pub risco_alto: bool,
    pub motivo: String,
}

pub(crate) const TEXTO_DECISAO_CHAT_PROPRIO: &str =
    "O Lumen precisa da sua decisão no PC. Responda NÃO MISSÃO para recusar.";

static APP: OnceLock<AppHandle> = OnceLock::new();

fn registrar_app(app: &AppHandle) {
    let _ = APP.set(app.clone());
}

/// Notifica Hub e ilha que o estado das missões mudou (sempre chamar fora de travas). A ilha recebe
/// os ids que ainda esperam o dono: só os cartões fora dessa lista saem da tela.
pub(crate) fn emitir_missoes_changed(app: &AppHandle) {
    registrar_app(app);
    let _ = app.emit_to(crate::HUB_LABEL, "proativo-missoes-changed", ());
    let abertas: Vec<String> = {
        let broker = lock();
        let missoes = missao::trancar();
        pendencias_em(&broker, Some(&missoes), None, SystemClock.now_ms())
            .into_iter()
            .map(|p| p.ocorrencia_id)
            .collect()
    };
    let _ = app.emit_to(
        crate::island::WINDOW_LABEL,
        "proativo-missoes-changed",
        abertas,
    );
}

/// Carga sanitizada emitida ao Hub/ilha quando uma missão ou passo exige decisão do dono.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfirmacaoPassoEvento {
    pub ocorrencia_id: String,
    pub missao_id: String,
    pub versao_pedido: u64,
    pub passo_id: String,
    pub ferramenta: String,
    pub impressao: String,
    pub motivo: String,
    pub risco_alto: bool,
    pub tipo: &'static str,
    pub discreto: bool,
}

fn permissoes_disponiveis(perm: &Permissoes, avail: SurfaceAvailability) -> Permissoes {
    let canal_disponivel = |c: Canal| match c {
        Canal::Ilha => !avail.os_quiet && avail.island_available,
        Canal::WhatsAppProprio => avail.self_chat_enabled,
        Canal::Windows => !avail.os_quiet && avail.toast_available,
        Canal::Hub => true,
        #[cfg(test)]
        Canal::Voz | Canal::SegundaMente => false,
    };
    Permissoes {
        canais_autorizados: perm
            .canais_autorizados
            .iter()
            .copied()
            .filter(|&c| canal_disponivel(c))
            .collect(),
        aprovacao_habilitada: perm
            .aprovacao_habilitada
            .iter()
            .copied()
            .filter(|&c| canal_disponivel(c))
            .collect(),
        voz_autorizada: perm.voz_autorizada,
    }
}

fn escolher_canal_confirmacao(
    aviso: &Aviso,
    perm: &Permissoes,
    situacao: &canais::Situacao,
    avail: SurfaceAvailability,
    agora_ms: i64,
) -> Option<Canal> {
    let disp = permissoes_disponiveis(perm, avail);
    // O Hub aberto só entra quando nenhuma superfície que chama a atenção serve.
    [&ORDEM_PROATIVO[..], &[Canal::Hub]]
        .into_iter()
        .find_map(|ordem| {
            match canais::escolher_canal_na_ordem(aviso, &disp, situacao, agora_ms, ordem) {
                Escolha::Canal(canal) => Some(canal),
                Escolha::Aguardar(_) | Escolha::Bloquear(_) => None,
            }
        })
}

/// Permissões do dono sem o Hub quando a janela dele não está à vista: ali ninguém veria o pedido.
fn permissoes_com_hub_visivel(app: &AppHandle) -> Permissoes {
    let mut perm = permissoes_de_resposta();
    let visivel = app
        .get_webview_window(crate::HUB_LABEL)
        .is_some_and(|w| w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(true));
    if !visivel {
        perm.canais_autorizados.retain(|c| *c != Canal::Hub);
    }
    perm
}

/// Pedido ainda válido cuja entrega falhou: volta pelo mesmo id, de preferência por um canal
/// diferente do último que falhou. `None` quando não há o que reentregar ou não há canal agora.
fn reentregar(
    state: &mut BrokerState,
    id: &str,
    perm: &Permissoes,
    situacao: &canais::Situacao,
    avail: SurfaceAvailability,
    agora_ms: i64,
    entrega: Entrega,
) -> Option<Canal> {
    let aviso = state.avisos_registrados.get(id)?.clone();
    let ultimo = state.canais.ocorrencia(id)?.canais_tentados.last().copied();
    let mut outros = perm.clone();
    outros.canais_autorizados.retain(|c| Some(*c) != ultimo);
    let canal = escolher_canal_confirmacao(&aviso, &outros, situacao, avail, agora_ms)
        .or_else(|| escolher_canal_confirmacao(&aviso, perm, situacao, avail, agora_ms))?;
    canais::revalidar(&mut state.canais, &aviso, agora_ms).ok()?;
    canais::entregar(&mut state.canais, &aviso, canal, entrega);
    Some(canal)
}

/// Pedido não respondido e no prazo que ficou sem canal porque a entrega falhou.
fn entrega_falhou(state: &BrokerState, id: &str) -> bool {
    state
        .canais
        .ocorrencia(id)
        .is_some_and(|occ| !occ.respondida && occ.canal_atual.is_none())
}

/// Fecha a entrega. Falhou: o passo volta pelo ciclo; o aviso de missão já é relido nele.
fn concluir_entrega(state: &mut BrokerState, id: &str, entregue: bool) {
    let proxima = canais::reconciliar(&mut state.canais, id, entregue);
    if proxima != ProximaAcao::RevalidarAviso {
        return;
    }
    if let Some(conf) = state.confirmacoes_de_passo.get(id) {
        state.passos_sem_canal.insert(conf.missao_id.clone());
    }
}

/// O que o dono confirma: o motivo e o que vai para a ferramenta.
fn motivo_do_passo(motivo: &str, passo: &missao::Passo) -> String {
    if passo.argumentos == missao::sem_argumentos() {
        return motivo.to_string();
    }
    let argumentos =
        crate::mochi::sanitize::sanitize_external_text(&passo.argumentos.to_string(), 600);
    format!("{motivo} {argumentos}")
}

/// Envia ou emite a confirmação no canal escolhido. Deve ser chamado **sem** nenhuma trava segura.
fn despachar_confirmacao_em_canal(app: &AppHandle, canal: Canal, evento: ConfirmacaoPassoEvento) {
    let ocorrencia_id = evento.ocorrencia_id.clone();
    match canal {
        Canal::Ilha | Canal::Hub => {
            // O Hub sempre recebe a cópia para a lista dele; a ilha, só quando foi a escolhida.
            let mut ok = app
                .emit_to(crate::HUB_LABEL, "proativo-missao-confirmacao", &evento)
                .is_ok();
            if canal == Canal::Ilha {
                ok = app
                    .emit_to(
                        crate::island::WINDOW_LABEL,
                        "proativo-missao-confirmacao",
                        &evento,
                    )
                    .is_ok();
            }
            concluir_entrega(&mut lock(), &ocorrencia_id, ok);
        }
        Canal::WhatsAppProprio => {
            tauri::async_runtime::spawn(async move {
                let ok = crate::chat_proprio::notify_text(TEXTO_DECISAO_CHAT_PROPRIO).await;
                concluir_entrega(&mut lock(), &ocorrencia_id, ok);
            });
        }
        Canal::Windows => {
            let ok = emit_toast_page(
                app,
                crate::i18n::t("Lumen notice"),
                "O Lumen precisa da sua decisão no PC.".to_string(),
                "rotinas",
            );
            concluir_entrega(&mut lock(), &ocorrencia_id, ok);
        }
        #[cfg(test)]
        Canal::Voz | Canal::SegundaMente => {}
    }
}

fn confirmacao_aberta(
    state: &BrokerState,
    conf: &ConfirmacaoDePasso,
    agora_ms: i64,
) -> Option<String> {
    state
        .confirmacoes_de_passo
        .iter()
        .find(|(id, c)| {
            c.missao_id == conf.missao_id
                && c.versao_pedido == conf.versao_pedido
                && c.passo_id == conf.passo_id
                && c.impressao_esperada == conf.impressao_esperada
                && agora_ms < c.vence_ms
                && state
                    .canais
                    .ocorrencia(id)
                    .is_some_and(|occ| !occ.respondida && occ.canal_atual.is_some())
        })
        .map(|(id, _)| id.clone())
}

/// Registra no núcleo um pedido de confirmação de passo, sem duplicar um pedido ainda aberto para
/// a mesma `(missao_id, versao_pedido, passo_id, impressao_esperada)`. Devolve o id da ocorrência.
pub(crate) fn registrar_confirmacao_passo(
    state: &mut BrokerState,
    conf: &ConfirmacaoDePasso,
    canal: Canal,
    resultado: Entrega,
    agora_ms: i64,
) -> String {
    if let Some(existente_id) = confirmacao_aberta(state, conf, agora_ms) {
        return existente_id;
    }
    state.canal_seq = state.canal_seq.wrapping_add(1);
    let id = format!("cnl-{:012}", state.canal_seq);
    let do_nucleo = Aviso {
        ocorrencia_id: id.clone(),
        prioridade_alta: conf.risco_alto,
        contem_dado_pessoal: false,
        e_aprovacao: true,
        versao_pedido: conf.versao_pedido,
        vence_ms: conf.vence_ms,
        risco_alto: conf.risco_alto,
    };
    canais::entregar(&mut state.canais, &do_nucleo, canal, resultado);
    state.avisos_registrados.insert(id.clone(), do_nucleo);
    state.confirmacoes_de_passo.insert(id.clone(), conf.clone());
    podar_vinculos(state);
    id
}

#[allow(clippy::too_many_arguments)]
fn solicitar_confirmacao_passo_com(
    state: &mut BrokerState,
    m: &missao::Missao,
    passo: &missao::Passo,
    motivo: &str,
    risco_alto: bool,
    situacao: &canais::Situacao,
    perm: &Permissoes,
    avail: SurfaceAvailability,
    agora_ms: i64,
    entrega_inicial: Entrega,
) -> (String, Option<(Canal, ConfirmacaoPassoEvento)>) {
    let motivo = motivo_do_passo(motivo, passo);
    let imp = missao::impressao(m);
    let versao = u64::from(m.versao);
    let conf = ConfirmacaoDePasso {
        missao_id: m.id.clone(),
        versao_pedido: versao,
        passo_id: passo.id.clone(),
        impressao_esperada: imp.clone(),
        vence_ms: agora_ms.saturating_add(VENCIMENTO_APROVACAO_MS),
        risco_alto,
        motivo: motivo.clone(),
    };
    if let Some(existente) = confirmacao_aberta(state, &conf, agora_ms) {
        return (existente, None);
    }
    let falhou = state
        .confirmacoes_de_passo
        .iter()
        .find(|(id, c)| {
            c.missao_id == conf.missao_id
                && c.versao_pedido == conf.versao_pedido
                && c.passo_id == conf.passo_id
                && c.impressao_esperada == conf.impressao_esperada
                && agora_ms < c.vence_ms
                && entrega_falhou(state, id)
        })
        .map(|(id, _)| id.clone());
    let entregue = if let Some(id) = falhou {
        reentregar(state, &id, perm, situacao, avail, agora_ms, entrega_inicial)
            .map(|canal| (id, canal))
    } else {
        let aviso_nucleo = Aviso {
            ocorrencia_id: String::new(),
            prioridade_alta: risco_alto,
            contem_dado_pessoal: false,
            e_aprovacao: true,
            versao_pedido: versao,
            vence_ms: conf.vence_ms,
            risco_alto,
        };
        escolher_canal_confirmacao(&aviso_nucleo, perm, situacao, avail, agora_ms).map(|canal| {
            let id = registrar_confirmacao_passo(state, &conf, canal, entrega_inicial, agora_ms);
            (id, canal)
        })
    };
    let Some((ocorrencia_id, canal)) = entregue else {
        state.passos_sem_canal.insert(m.id.clone());
        return (String::new(), None);
    };
    let discreto = situacao.compartilhando_tela || situacao.tela_bloqueada;
    let payload = ConfirmacaoPassoEvento {
        ocorrencia_id: ocorrencia_id.clone(),
        missao_id: m.id.clone(),
        versao_pedido: versao,
        passo_id: passo.id.clone(),
        ferramenta: if discreto {
            String::new()
        } else {
            passo.ferramenta.clone()
        },
        impressao: imp,
        motivo: if discreto { String::new() } else { motivo },
        risco_alto,
        tipo: "passo",
        discreto,
    };
    (ocorrencia_id, Some((canal, payload)))
}

/// Registra a confirmação de passo no broker escolhendo o canal real pela situação e permissões, e
/// despacha para o canal escolhido fora da trava. Sem canal disponível: não registra entrega.
pub(crate) fn solicitar_confirmacao_passo(
    app: Option<&AppHandle>,
    m: &missao::Missao,
    passo: &missao::Passo,
    motivo: &str,
    risco_alto: bool,
    agora_ms: i64,
) -> String {
    if let Some(app) = app {
        registrar_app(app);
    }
    let app_ref = app.or_else(|| APP.get());
    let Some(app_ref) = app_ref else {
        return String::new();
    };
    let avail = availability(app_ref);
    let situacao = situacao_atual(agora_ms);
    let perm = permissoes_com_hub_visivel(app_ref);
    let (ocorrencia_id, despacho) = {
        let mut broker = lock();
        solicitar_confirmacao_passo_com(
            &mut broker,
            m,
            passo,
            motivo,
            risco_alto,
            &situacao,
            &perm,
            avail,
            agora_ms,
            Entrega::Incerta,
        )
    };
    if let Some((canal, payload)) = despacho {
        despachar_confirmacao_em_canal(app_ref, canal, payload);
    }
    ocorrencia_id
}

/// Consome uma confirmação de passo já aprovada pelo dono para esta `(missao_id, passo_id, impressao)`.
/// Versão ou escopo editado produz impressão diferente e falha fechado (`false`).
pub(crate) fn consumir_confirmacao_passo_em(
    state: &mut BrokerState,
    missao_id: &str,
    passo_id: &str,
    impressao_atual: &str,
) -> bool {
    state.passos_confirmados.remove(&(
        missao_id.to_string(),
        passo_id.to_string(),
        impressao_atual.to_string(),
    ))
}

/// Consome uma confirmação de passo no estado vivo do broker.
pub(crate) fn consumir_confirmacao_passo(
    missao_id: &str,
    passo_id: &str,
    impressao_atual: &str,
) -> bool {
    let mut broker = lock();
    consumir_confirmacao_passo_em(&mut broker, missao_id, passo_id, impressao_atual)
}

/// Remove confirmações pendentes ou já concedidas de uma missão (ex.: ao pausar ou cancelar).
pub(crate) fn limpar_confirmacoes_missao(missao_id: &str) {
    let mut broker = lock();
    broker
        .passos_confirmados
        .retain(|(id, _, _)| id != missao_id);
    broker
        .confirmacoes_de_passo
        .retain(|_, conf| conf.missao_id != missao_id);
}

/// Registra no núcleo um aviso de aprovação de missão entregue por `canal` e guarda o vínculo com a
/// missão. Devolve o id opaco da ocorrência. Quem chama é `avisar_aprovacoes_com`.
pub(crate) fn registrar_aviso_de_missao(
    state: &mut BrokerState,
    aviso: &AvisoDeMissao,
    canal: Canal,
    resultado: Entrega,
) -> String {
    state.canal_seq = state.canal_seq.wrapping_add(1);
    // Largura fixa: a ordem das chaves do `BTreeMap` é a ordem de criação.
    let id = format!("cnl-{:012}", state.canal_seq);
    let do_nucleo = Aviso {
        ocorrencia_id: id.clone(),
        prioridade_alta: false,
        contem_dado_pessoal: false,
        e_aprovacao: aviso.e_aprovacao,
        versao_pedido: aviso.versao_pedido,
        vence_ms: aviso.vence_ms,
        risco_alto: false,
    };
    canais::entregar(&mut state.canais, &do_nucleo, canal, resultado);
    state.avisos_registrados.insert(id.clone(), do_nucleo);
    state.avisos_de_missao.insert(id.clone(), aviso.clone());
    podar_vinculos(state);
    id
}

/// Vida de um aviso de aprovação. Passado o prazo a resposta é recusada e um aviso novo é registrado
/// na próxima vez que a missão for avisada. Vencer nunca aprova.
const VENCIMENTO_APROVACAO_MS: i64 = 24 * 60 * 60 * 1000;

/// Registra o aviso de aprovação de cada missão que espera o dono usando `canais::escolher_canal*`,
/// situação real e permissões. Sem canal disponível: não registra entrega, para tentar depois.
fn avisar_aprovacoes_com(
    state: &mut BrokerState,
    missoes: &Missoes,
    agora_ms: i64,
    situacao: &canais::Situacao,
    perm: &Permissoes,
    avail: SurfaceAvailability,
    entrega_inicial: Entrega,
) -> Vec<(Canal, ConfirmacaoPassoEvento)> {
    let mut novos = Vec::new();
    let discreto = situacao.compartilhando_tela || situacao.tela_bloqueada;
    for registro in missoes.registros() {
        let m = &registro.missao;
        if m.cancelada || missao::aprovada(m) {
            continue;
        }
        let versao = u64::from(m.versao);
        if aviso_aberto(state, &m.id, versao, agora_ms) {
            continue;
        }
        let risco_alto = m.passos.iter().any(|p| p.risco == Risco::Alto);
        let vence_ms = agora_ms.saturating_add(VENCIMENTO_APROVACAO_MS);
        let aviso_nucleo = Aviso {
            ocorrencia_id: String::new(),
            prioridade_alta: false,
            contem_dado_pessoal: false,
            e_aprovacao: true,
            versao_pedido: versao,
            vence_ms,
            risco_alto,
        };
        let falhou = state
            .avisos_de_missao
            .iter()
            .find(|(id, v)| {
                v.missao_id == m.id
                    && v.versao_pedido == versao
                    && agora_ms < v.vence_ms
                    && entrega_falhou(state, id)
            })
            .map(|(id, _)| id.clone());
        let entregue = if let Some(id) = falhou {
            reentregar(state, &id, perm, situacao, avail, agora_ms, entrega_inicial)
                .map(|canal| (id, canal))
        } else {
            escolher_canal_confirmacao(&aviso_nucleo, perm, situacao, avail, agora_ms).map(
                |canal| {
                    let aviso = AvisoDeMissao {
                        missao_id: m.id.clone(),
                        versao_pedido: versao,
                        vence_ms,
                        e_aprovacao: true,
                    };
                    let id = registrar_aviso_de_missao(state, &aviso, canal, entrega_inicial);
                    (id, canal)
                },
            )
        };
        let Some((id, canal)) = entregue else {
            continue;
        };
        let evento = ConfirmacaoPassoEvento {
            ocorrencia_id: id,
            missao_id: m.id.clone(),
            versao_pedido: versao,
            passo_id: String::new(),
            ferramenta: String::new(),
            impressao: missao::impressao(m),
            motivo: if discreto {
                String::new()
            } else {
                m.objetivo.clone()
            },
            risco_alto,
            tipo: "missao",
            discreto,
        };
        novos.push((canal, evento));
    }
    novos
}

#[cfg(test)]
fn avisar_aprovacoes(state: &mut BrokerState, missoes: &Missoes, agora_ms: i64) -> Vec<String> {
    let avail = SurfaceAvailability {
        island_available: true,
        toast_available: true,
        self_chat_enabled: false,
        os_quiet: false,
    };
    avisar_aprovacoes_com(
        state,
        missoes,
        agora_ms,
        &canais::Situacao::default(),
        &permissoes::PADRAO.permissoes(),
        avail,
        Entrega::Ok,
    )
    .into_iter()
    .map(|(_, ev)| ev.ocorrencia_id)
    .collect()
}

fn aviso_aberto(state: &BrokerState, missao_id: &str, versao: u64, agora_ms: i64) -> bool {
    state.avisos_de_missao.iter().any(|(id, vinculo)| {
        vinculo.missao_id == missao_id
            && vinculo.versao_pedido == versao
            && state.canais.ocorrencia(id).is_some_and(|occ| {
                occ.respondida || (agora_ms < vinculo.vence_ms && occ.canal_atual.is_some())
            })
    })
}

/// Reavisa as missões que esperam o dono usando o `AppHandle` disponível (ou o guardado).
/// Trava sempre `BROKER` e depois `MISSOES`, e despacha fora das travas.
pub(crate) fn avisar_pendentes_no_app(app: Option<&AppHandle>) {
    if let Some(app) = app {
        registrar_app(app);
    }
    let Some(app) = app.or_else(|| APP.get()) else {
        return;
    };
    let agora = SystemClock.now_ms();
    let avail = availability(app);
    let situacao = situacao_atual(agora);
    let perm = permissoes_com_hub_visivel(app);
    let despachos = {
        let mut broker = lock();
        let missoes = missao::trancar();
        avisar_aprovacoes_com(
            &mut broker,
            &missoes,
            agora,
            &situacao,
            &perm,
            avail,
            Entrega::Incerta,
        )
    };
    for (canal, evento) in despachos {
        despachar_confirmacao_em_canal(app, canal, evento);
    }
}

/// Fim de cada ciclo do pró-ativo (sem timer próprio): reavisa o que não teve canal. Um passo que
/// ficou sem canal volta pelo coordenador, que pede a decisão de novo sem repetir passo já feito.
pub(crate) fn tentar_pendentes(app: &AppHandle) {
    let situacao = situacao_atual(SystemClock.now_ms());
    if situacao.pausa_global || situacao.concentracao_absoluta {
        return;
    }
    avisar_pendentes_no_app(Some(app));
    let missoes = std::mem::take(&mut lock().passos_sem_canal);
    for id in missoes {
        super::coordenador::disparar_missao(app, &id);
    }
}

/// Reavisa as missões que esperam o dono. Roda na partida e ao abrir a lista de missões do Hub.
/// Trava: `BROKER` e depois `MISSOES`.
pub(crate) fn avisar_pendentes() {
    avisar_pendentes_no_app(None);
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct PendenciaCanal {
    pub ocorrencia_id: String,
    pub versao_pedido: u64,
}

/// Pedidos que ainda esperam o dono, do mais novo ao mais antigo; com `canal`, só os entregues por ele.
fn pendencias_em(
    state: &BrokerState,
    missoes: Option<&Missoes>,
    canal: Option<Canal>,
    agora_ms: i64,
) -> Vec<PendenciaCanal> {
    let mut out = Vec::new();
    let missao_valida = |missao_id: &str, versao: u64, exigir_nao_aprovada: bool| -> bool {
        let Some(ms) = missoes else {
            return true;
        };
        ms.registros()
            .iter()
            .find(|r| r.missao.id == missao_id)
            .is_some_and(|r| {
                !r.missao.cancelada
                    && u64::from(r.missao.versao) == versao
                    && (!exigir_nao_aprovada || !missao::aprovada(&r.missao))
            })
    };
    for (id, vinculo) in &state.avisos_de_missao {
        if agora_ms >= vinculo.vence_ms
            || !missao_valida(&vinculo.missao_id, vinculo.versao_pedido, true)
        {
            continue;
        }
        if state.canais.ocorrencia(id).is_some_and(|occ| {
            canal.is_none_or(|c| occ.canal_atual == Some(c))
                && !occ.respondida
                && !occ.acao_da_missao_executada
        }) {
            out.push(PendenciaCanal {
                ocorrencia_id: id.clone(),
                versao_pedido: vinculo.versao_pedido,
            });
        }
    }
    for (id, conf) in &state.confirmacoes_de_passo {
        if agora_ms >= conf.vence_ms || !missao_valida(&conf.missao_id, conf.versao_pedido, false) {
            continue;
        }
        if state.canais.ocorrencia(id).is_some_and(|occ| {
            canal.is_none_or(|c| occ.canal_atual == Some(c))
                && !occ.respondida
                && !occ.acao_da_missao_executada
        }) {
            out.push(PendenciaCanal {
                ocorrencia_id: id.clone(),
                versao_pedido: conf.versao_pedido,
            });
        }
    }
    // `cnl-000000000001`..: ordem decrescente coloca o mais novo primeiro.
    out.sort_by(|a, b| b.ocorrencia_id.cmp(&a.ocorrencia_id));
    out
}

/// Pedidos abertos e não vencidos entregues pelo WhatsApp próprio, do mais novo ao mais antigo.
pub(crate) fn pendencias_do_chat_proprio() -> Vec<PendenciaCanal> {
    let agora_ms = SystemClock.now_ms();
    let broker = lock();
    let missoes = missao::trancar();
    pendencias_em(
        &broker,
        Some(&missoes),
        Some(Canal::WhatsAppProprio),
        agora_ms,
    )
}

/// Passos que esperam o dono, para o Hub aberto depois do aviso.
fn passos_abertos_em(
    state: &BrokerState,
    missoes: &Missoes,
    discreto: bool,
    agora_ms: i64,
) -> Vec<ConfirmacaoPassoEvento> {
    pendencias_em(state, Some(missoes), None, agora_ms)
        .into_iter()
        .filter_map(|p| {
            let conf = state.confirmacoes_de_passo.get(&p.ocorrencia_id)?;
            let passo = missoes
                .registros()
                .iter()
                .find(|r| r.missao.id == conf.missao_id && !r.missao.pausada)?
                .missao
                .passos
                .iter()
                .find(|passo| passo.id == conf.passo_id)?;
            let visivel = |texto: &str| {
                if discreto {
                    String::new()
                } else {
                    texto.to_string()
                }
            };
            Some(ConfirmacaoPassoEvento {
                ocorrencia_id: p.ocorrencia_id,
                missao_id: conf.missao_id.clone(),
                versao_pedido: conf.versao_pedido,
                passo_id: conf.passo_id.clone(),
                ferramenta: visivel(&passo.ferramenta),
                impressao: conf.impressao_esperada.clone(),
                motivo: visivel(&conf.motivo),
                risco_alto: conf.risco_alto,
                tipo: "passo",
                discreto,
            })
        })
        .collect()
}

#[tauri::command]
pub fn proativo_confirmacoes(window: WebviewWindow) -> Result<Vec<ConfirmacaoPassoEvento>, String> {
    crate::window_guard::only_hub(&window)?;
    let agora_ms = SystemClock.now_ms();
    let situacao = situacao_atual(agora_ms);
    let broker = lock();
    let missoes = missao::trancar();
    Ok(passos_abertos_em(
        &broker,
        &missoes,
        situacao.compartilhando_tela || situacao.tela_bloqueada,
        agora_ms,
    ))
}

fn recusar_pelo_chat_proprio_em(
    state: &mut BrokerState,
    missoes: &mut Missoes,
    ocorrencia_id: &str,
    versao_pedido: u64,
    perm: &Permissoes,
    agora_ms: i64,
) -> (Aceite, Option<FotoMissoes>) {
    let pedido = RespostaDoCanal {
        canal: Canal::WhatsAppProprio,
        ocorrencia_id: ocorrencia_id.trim(),
        versao_pedido,
        decisao: Decisao::Recusar,
        impressao_vista: None,
        agora_ms,
    };
    aplicar_resposta(state, missoes, &pedido, perm)
}

/// Só recusa. Aprovar por aqui não existe.
pub(crate) fn recusar_pelo_chat_proprio(
    ocorrencia_id: &str,
    versao_pedido: u64,
) -> RespostaPublica {
    let perm = permissoes_de_resposta();
    let (aceite, foto) = {
        let mut broker = lock();
        let mut missoes = missao::trancar();
        recusar_pelo_chat_proprio_em(
            &mut broker,
            &mut missoes,
            ocorrencia_id,
            versao_pedido,
            &perm,
            SystemClock.now_ms(),
        )
    };
    missao::gravar_depois(foto);
    if aceite == Aceite::Efeito {
        if let Some(app) = APP.get() {
            emitir_missoes_changed(app);
        }
    }
    resposta_publica(aceite)
}

/// Resposta do dono a um aviso de missão, já com o canal que a recebeu.
#[derive(Debug)]
pub(crate) struct RespostaDoCanal<'a> {
    pub canal: Canal,
    pub ocorrencia_id: &'a str,
    pub versao_pedido: u64,
    pub decisao: Decisao,
    /// Impressão que o dono viu na ficha. Obrigatória para aprovar.
    pub impressao_vista: Option<&'a str>,
    pub agora_ms: i64,
}

/// Aplica a resposta do dono a um aviso de missão. Confere, nesta ordem: o aviso existe e pertence a
/// uma missão; a versão do pedido e a da missão batem; o aviso não venceu; o canal pode responder e
/// aprovar (`canais::aceitar_resposta`). Só a primeira resposta válida vale; as seguintes são ignoradas.
/// Aprovar passa por `missao::aprovar` com a impressão vista, e só a missão do aviso muda. Recusar não
/// altera a missão. Devolve a decisão e a foto a gravar, se a missão mudou.
pub(crate) fn aplicar_resposta(
    state: &mut BrokerState,
    missoes: &mut Missoes,
    pedido: &RespostaDoCanal<'_>,
    perm: &Permissoes,
) -> (Aceite, Option<FotoMissoes>) {
    let recusa = |motivo: &str| (Aceite::Recusada(motivo.into()), None);
    if let Some(conf) = state
        .confirmacoes_de_passo
        .get(pedido.ocorrencia_id)
        .cloned()
    {
        let Some(registro) = missoes
            .registros()
            .iter()
            .find(|r| r.missao.id == conf.missao_id)
        else {
            return recusa(canais::RESPOSTA_NAO_ACEITA);
        };
        if registro.missao.cancelada {
            return recusa("A missão foi cancelada e não pode ser aprovada.");
        }
        if u64::from(registro.missao.versao) != conf.versao_pedido {
            return recusa(canais::PEDIDO_MUDOU);
        }
        let imp_atual = missao::impressao(&registro.missao);
        if imp_atual != conf.impressao_esperada {
            return recusa(canais::PEDIDO_MUDOU);
        }
        let ja_respondida = state
            .canais
            .ocorrencia(pedido.ocorrencia_id)
            .is_some_and(|occ| occ.respondida);
        if pedido.decisao == Decisao::Aprovar && !ja_respondida {
            let Some(vista) = pedido.impressao_vista else {
                return recusa("Revise a missão antes de aprovar.");
            };
            if vista != imp_atual {
                return recusa("A missão mudou desde que você a viu. Revise e aprove de novo.");
            }
        }
        let aviso = Aviso {
            ocorrencia_id: pedido.ocorrencia_id.to_string(),
            prioridade_alta: conf.risco_alto,
            contem_dado_pessoal: false,
            e_aprovacao: true,
            versao_pedido: conf.versao_pedido,
            vence_ms: conf.vence_ms,
            risco_alto: conf.risco_alto,
        };
        let resposta = Resposta {
            ocorrencia_id: pedido.ocorrencia_id.to_string(),
            versao_pedido: pedido.versao_pedido,
            canal: pedido.canal,
            decisao: pedido.decisao,
            identidade_ok: true,
            em_ms: pedido.agora_ms,
        };
        let aceite =
            canais::aceitar_resposta(&mut state.canais, &resposta, &aviso, perm, pedido.agora_ms);
        if aceite == Aceite::Efeito && pedido.decisao == Decisao::Aprovar {
            state.passos_confirmados.insert((
                conf.missao_id,
                conf.passo_id,
                conf.impressao_esperada,
            ));
        }
        return (aceite, None);
    }
    let Some(vinculo) = state.avisos_de_missao.get(pedido.ocorrencia_id).cloned() else {
        return recusa(canais::RESPOSTA_NAO_ACEITA);
    };
    let Some(registro) = missoes
        .registros()
        .iter()
        .find(|r| r.missao.id == vinculo.missao_id)
    else {
        return recusa(canais::RESPOSTA_NAO_ACEITA);
    };
    if u64::from(registro.missao.versao) != vinculo.versao_pedido {
        return recusa(canais::PEDIDO_MUDOU);
    }
    let ja_respondida = state
        .canais
        .ocorrencia(pedido.ocorrencia_id)
        .is_some_and(|occ| occ.respondida);
    if pedido.decisao == Decisao::Aprovar && !ja_respondida {
        let Some(vista) = pedido.impressao_vista else {
            return recusa("Revise a missão antes de aprovar.");
        };
        // Pré-checagem no clone, pelo mesmo caminho de `missao::aprovar`: aprovação recusada (impressão
        // mudou, missão cancelada) não consome a primeira resposta.
        if let Err(motivo) = missao::aprovar(&mut registro.missao.clone(), vista) {
            return recusa(&motivo);
        }
    }
    let aviso = Aviso {
        ocorrencia_id: pedido.ocorrencia_id.to_string(),
        prioridade_alta: false,
        contem_dado_pessoal: false,
        e_aprovacao: vinculo.e_aprovacao,
        versao_pedido: vinculo.versao_pedido,
        vence_ms: vinculo.vence_ms,
        risco_alto: registro
            .missao
            .passos
            .iter()
            .any(|p| p.risco == Risco::Alto),
    };
    let resposta = Resposta {
        ocorrencia_id: pedido.ocorrencia_id.to_string(),
        versao_pedido: pedido.versao_pedido,
        canal: pedido.canal,
        decisao: pedido.decisao,
        // A janela de origem já foi conferida pelo comando (ilha ou Hub).
        identidade_ok: true,
        em_ms: pedido.agora_ms,
    };
    let aceite =
        canais::aceitar_resposta(&mut state.canais, &resposta, &aviso, perm, pedido.agora_ms);
    if aceite != Aceite::Efeito || pedido.decisao != Decisao::Aprovar {
        return (aceite, None);
    }
    let Some(vista) = pedido.impressao_vista else {
        return (
            Aceite::Recusada("Revise a missão antes de aprovar.".into()),
            None,
        );
    };
    match missoes.aprovar(&vinculo.missao_id, vista) {
        Ok(foto) => (aceite, foto),
        // Inalcançável: a pré-checagem acima usou esta mesma impressão, sob a mesma trava.
        Err(motivo) => (Aceite::Recusada(motivo), None),
    }
}

/// Resultado público de uma resposta: `efeito`, `ignorada`, `encaminhada` ou `recusada`, com um motivo
/// curto. Não leva conteúdo da missão.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RespostaPublica {
    pub resultado: &'static str,
    pub mensagem: String,
}

fn resposta_publica(aceite: Aceite) -> RespostaPublica {
    let (resultado, mensagem) = match aceite {
        Aceite::Efeito => ("efeito", String::new()),
        Aceite::Ignorada(m) => ("ignorada", m),
        Aceite::EncaminharAoPc(m) => ("encaminhada", m),
        Aceite::Recusada(m) => ("recusada", m),
    };
    RespostaPublica {
        resultado,
        mensagem,
    }
}

/// Permissões de resposta por canal e ação, como estão gravadas (ou o padrão seguro, AP05b.4).
fn permissoes_de_resposta() -> Permissoes {
    permissoes::permissoes_atuais()
}

/// O dono responde a um aviso de missão pela ilha ou pelo Hub. `decisao` é `aprovar` ou `recusar`;
/// aprovar exige a impressão que o dono viu. Nenhuma aprovação vem de silêncio ou de tempo.
/// Trava: `BROKER` e depois `MISSOES`, a mesma ordem de `avisar_pendentes`.
#[tauri::command]
pub fn proativo_responder(
    app: AppHandle,
    window: WebviewWindow,
    ocorrencia_id: String,
    versao_pedido: u64,
    decisao: String,
    impressao: Option<String>,
) -> Result<RespostaPublica, String> {
    crate::window_guard::only_any(&window, &[crate::HUB_LABEL, crate::island::WINDOW_LABEL])?;
    registrar_app(&app);
    let canal = if window.label() == crate::island::WINDOW_LABEL {
        Canal::Ilha
    } else {
        Canal::Hub
    };
    let decisao = match decisao.trim() {
        "aprovar" => Decisao::Aprovar,
        "recusar" => Decisao::Recusar,
        _ => return Err("Decisão desconhecida.".into()),
    };
    let ocorrencia_limpa = ocorrencia_id.trim();
    let pedido = RespostaDoCanal {
        canal,
        ocorrencia_id: ocorrencia_limpa,
        versao_pedido,
        decisao,
        impressao_vista: impressao.as_deref(),
        agora_ms: SystemClock.now_ms(),
    };
    let perm = permissoes_de_resposta();
    let (aceite, foto, missao_alvo) = {
        let mut broker = lock();
        let alvo = broker
            .confirmacoes_de_passo
            .get(ocorrencia_limpa)
            .map(|c| c.missao_id.clone())
            .or_else(|| {
                broker
                    .avisos_de_missao
                    .get(ocorrencia_limpa)
                    .map(|v| v.missao_id.clone())
            });
        let mut missoes = missao::trancar();
        let (aceite, foto) = aplicar_resposta(&mut broker, &mut missoes, &pedido, &perm);
        (aceite, foto, alvo)
    };
    missao::gravar_depois(foto);
    if aceite == Aceite::Efeito {
        emitir_missoes_changed(&app);
        if decisao == Decisao::Aprovar {
            if let Some(id) = missao_alvo {
                super::coordenador::disparar_missao(&app, &id);
            }
        }
    }
    Ok(resposta_publica(aceite))
}

/// Plano puro de entrega para avisos do `proativo`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ProativoPlan {
    pub surface: Option<Surface>,
    pub waiting: usize,
    pub others: usize,
    /// `true` quando ao menos um item entregue neste plano permite Windows Toast.
    pub allow_toast: bool,
}

impl ProativoPlan {
    pub fn is_empty(&self) -> bool {
        self.surface.is_none() || (self.waiting == 0 && self.others == 0)
    }
}

/// Plano puro de entrega para itens liberados pelo `vigia`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct VigiaPlan {
    pub surface: Option<Surface>,
    pub deliver_summary: bool,
    pub alerts: usize,
    pub alert_items: Vec<Pend>,
    pub disabled: usize,
    pub disabled_items: Vec<Pend>,
    pub befores: Vec<Pend>,
    pub afters: Vec<Pend>,
    pub skipped: Vec<(AlertType, Option<String>)>,
    /// `true` quando ao menos um item entregue neste plano permite Windows Toast.
    pub allow_toast: bool,
    /// Plano desktop paralelo para alertas de PR (`Kind::PrStatus`) quando um lote misto
    /// seleciona `Surface::SelfChat` para os demais itens.
    pub desktop_pr_plan: Option<Box<VigiaPlan>>,
    /// Ids de vigia cujos `What::Alert` ficaram retidos pelo silêncio neste ciclo.
    pub retained_alert_whos: BTreeSet<String>,
}

impl VigiaPlan {
    pub fn total(&self) -> usize {
        usize::from(self.deliver_summary)
            + self.alerts
            + self.disabled
            + self.befores.len()
            + self.afters.len()
    }

    pub fn is_empty(&self) -> bool {
        self.surface.is_none() || self.total() == 0
    }
}

/// Uma categoria em `falaCaladas` está calada enquanto o prazo for estritamente maior que `now_ms`.
pub fn is_muted(caladas: &BTreeMap<String, i64>, category: &str, now_ms: i64) -> bool {
    caladas
        .get(category)
        .is_some_and(|&until_ms| until_ms > now_ms)
}

/// A ilha só está disponível como superfície de entrega quando a janela está visível,
/// não minimizada e não escondida por tela cheia ou perfil "Esconder a ilha".
pub fn island_is_available(
    window_visible: bool,
    window_minimized: bool,
    fullscreen_or_profile_hidden: bool,
) -> bool {
    window_visible && !window_minimized && !fullscreen_or_profile_hidden
}

/// Escolhe uma única superfície para alertas diretos (tarefas e cotas), respeitando pausa,
/// horário de silêncio e estado silencioso do Windows, evitando disparo duplicado (Ilha + Toast).
pub fn pick_direct_surface(
    avail: SurfaceAvailability,
    paused: bool,
    quiet: bool,
) -> Option<Surface> {
    if paused || quiet || avail.os_quiet {
        return None;
    }
    if avail.island_available {
        Some(Surface::Island)
    } else if avail.toast_available {
        Some(Surface::Toast)
    } else {
        None
    }
}

/// Escolhe uma única superfície para `proativo`: ilha primeiro (cartão interativo), depois chat
/// próprio, por último Windows Toast. No silêncio do Windows, superfícies desktop ficam bloqueadas.
pub fn pick_proativo_surface(
    avail: SurfaceAvailability,
    situacao: &canais::Situacao,
    contem_dado_pessoal: bool,
) -> Option<Surface> {
    escolher_superficie(
        &ORDEM_PROATIVO,
        &[
            (!avail.os_quiet && avail.island_available).then_some(Canal::Ilha),
            avail.self_chat_enabled.then_some(Canal::WhatsAppProprio),
            (!avail.os_quiet && avail.toast_available).then_some(Canal::Windows),
        ],
        situacao,
        contem_dado_pessoal,
        false,
        i64::MAX,
        0,
    )
}

/// Escolhe uma única superfície para `vigia`: chat próprio primeiro (texto completo do resumo e dos
/// alertas), depois ilha, por último Windows Toast. No silêncio do Windows, só o chat próprio segue elegível.
pub fn pick_vigia_surface(
    avail: SurfaceAvailability,
    situacao: &canais::Situacao,
    contem_dado_pessoal: bool,
) -> Option<Surface> {
    escolher_superficie(
        &ORDEM_VIGIA,
        &[
            avail.self_chat_enabled.then_some(Canal::WhatsAppProprio),
            (!avail.os_quiet && avail.island_available).then_some(Canal::Ilha),
            (!avail.os_quiet && avail.toast_available).then_some(Canal::Windows),
        ],
        situacao,
        contem_dado_pessoal,
        false,
        i64::MAX,
        0,
    )
}

/// Escolhe uma superfície desktop para `vigia` (ilha, depois Windows Toast), ignorando o chat
/// próprio. Usado para alertas de PR (`Kind::PrStatus`, MC10), que nunca saem para o WhatsApp.
pub fn pick_vigia_desktop_surface(
    mut avail: SurfaceAvailability,
    situacao: &canais::Situacao,
    contem_dado_pessoal: bool,
) -> Option<Surface> {
    avail.self_chat_enabled = false;
    pick_vigia_surface(avail, situacao, contem_dado_pessoal)
}

/// Escolhe uma única superfície para avisos de rotina com texto (resumos de leitura ou falhas):
/// prefere superfícies que entregam o texto completo (chat próprio, depois Windows Toast) e só
/// recorre à ilha quando nenhuma superfície textual estiver disponível. No silêncio do Windows,
/// só o chat próprio segue elegível.
pub fn pick_routine_surface(
    avail: SurfaceAvailability,
    situacao: &canais::Situacao,
    contem_dado_pessoal: bool,
) -> Option<Surface> {
    escolher_superficie(
        &ORDEM_ROTINA_TEXTO,
        &[
            avail.self_chat_enabled.then_some(Canal::WhatsAppProprio),
            (!avail.os_quiet && avail.toast_available).then_some(Canal::Windows),
            (!avail.os_quiet && avail.island_available).then_some(Canal::Ilha),
        ],
        situacao,
        contem_dado_pessoal,
        false,
        i64::MAX,
        0,
    )
}

/// Superfície de fallback para `proativo` quando a ilha suprime ou falha a exibição:
/// chat próprio primeiro, depois Windows Toast.
pub fn pick_proativo_fallback(
    avail: SurfaceAvailability,
    situacao: &canais::Situacao,
    contem_dado_pessoal: bool,
) -> Option<Surface> {
    escolher_superficie(
        &ORDEM_PROATIVO_FALLBACK,
        &[
            avail.self_chat_enabled.then_some(Canal::WhatsAppProprio),
            avail.toast_available.then_some(Canal::Windows),
        ],
        situacao,
        contem_dado_pessoal,
        false,
        i64::MAX,
        0,
    )
}

/// Superfície de fallback para `vigia` quando a ilha suprime ou falha a exibição:
/// Windows Toast (chat próprio já tem prioridade sobre a ilha quando ligado).
pub fn pick_vigia_fallback(
    avail: SurfaceAvailability,
    situacao: &canais::Situacao,
    contem_dado_pessoal: bool,
) -> Option<Surface> {
    escolher_superficie(
        &ORDEM_VIGIA_FALLBACK,
        &[avail.toast_available.then_some(Canal::Windows)],
        situacao,
        contem_dado_pessoal,
        false,
        i64::MAX,
        0,
    )
}

/// Resolve uma confirmação ou supressão vinda da ilha contra `BrokerState` e `PolicyState`,
/// aplicando `situacao` na escolha do fallback. Devolve `(broker_changed, fallback_action)` sem E/S.
pub fn resolve_island_ack_com_situacao(
    broker: &mut BrokerState,
    policy: &mut PolicyState,
    delivery_id: &str,
    outcome: IslandAckOutcome,
    avail: SurfaceAvailability,
    situacao: &canais::Situacao,
    zone: &str,
) -> (bool, FallbackAction) {
    let Some(pending) = broker.take_pending_island(delivery_id) else {
        return (false, FallbackAction::None);
    };
    // A ilha confirma ou recusa a entrega que o núcleo registrou como incerta.
    if let Some(ocorrencia) = pending.ocorrencia.as_deref() {
        match outcome {
            IslandAckOutcome::Displayed => {
                canais::reconciliar(&mut broker.canais, ocorrencia, true);
            }
            IslandAckOutcome::Suppressed => {
                canais::reconciliar(&mut broker.canais, ocorrencia, false);
            }
            IslandAckOutcome::Muted => canais::encerrar_sem_entrega(&mut broker.canais, ocorrencia),
        }
    }
    match outcome {
        IslandAckOutcome::Displayed => match pending.kind {
            PendingDeliveryKind::Proativo {
                mostrou_items,
                now_ms,
                ..
            } => {
                for (alert_type, target) in &mostrou_items {
                    policy.record(*alert_type, target.as_deref(), Outcome::Mostrou, now_ms);
                }
                (false, FallbackAction::None)
            }
            PendingDeliveryKind::Vigia { plan, now_ms } => {
                let day = day_string(now_ms, zone);
                let meetings: Vec<String> = plan.befores.iter().map(|p| p.who.clone()).collect();
                let changed = commit_vigia_delivery(broker, &day, plan.deliver_summary, &meetings);
                record_vigia_delivered(policy, &plan, now_ms);
                (changed, FallbackAction::None)
            }
            PendingDeliveryKind::Routine {
                target_hash,
                now_ms,
            } => {
                policy.record(
                    AlertType::Rotina,
                    target_hash.as_deref(),
                    Outcome::Mostrou,
                    now_ms,
                );
                (false, FallbackAction::None)
            }
        },
        IslandAckOutcome::Muted => (false, FallbackAction::None),
        IslandAckOutcome::Suppressed => match pending.kind {
            PendingDeliveryKind::Proativo {
                plan,
                mostrou_items,
                now_ms,
            } => {
                let mut fallback_avail = avail;
                fallback_avail.toast_available &= plan.allow_toast;
                match pick_proativo_fallback(fallback_avail, situacao, true) {
                    Some(Surface::SelfChat) => {
                        for (alert_type, target) in &mostrou_items {
                            policy.record_passive_shown(*alert_type, target.as_deref(), now_ms);
                        }
                        (
                            false,
                            FallbackAction::ProativoSelfChat {
                                waiting: plan.waiting,
                                others: plan.others,
                            },
                        )
                    }
                    Some(Surface::Toast) => (
                        false,
                        FallbackAction::ProativoToast {
                            waiting: plan.waiting,
                            others: plan.others,
                            mostrou_items,
                            now_ms,
                        },
                    ),
                    _ => (false, FallbackAction::None),
                }
            }
            PendingDeliveryKind::Vigia { plan, now_ms } => {
                let mut fallback_avail = avail;
                fallback_avail.toast_available &= plan.allow_toast;
                let contem_dado_pessoal = plan.deliver_summary
                    || !plan.befores.is_empty()
                    || !plan.afters.is_empty()
                    || plan.alerts > 0;
                match pick_vigia_fallback(fallback_avail, situacao, contem_dado_pessoal) {
                    Some(Surface::Toast) => {
                        let mut fallback_plan = plan;
                        fallback_plan.surface = Some(Surface::Toast);
                        (
                            false,
                            FallbackAction::VigiaToast {
                                plan: fallback_plan,
                                now_ms,
                            },
                        )
                    }
                    _ => (false, FallbackAction::None),
                }
            }
            PendingDeliveryKind::Routine { .. } => (false, FallbackAction::None),
        },
    }
}

/// Resolve uma confirmação ou supressão vinda da ilha usando situação padrão (compatibilidade de testes).
#[cfg(test)]
pub fn resolve_island_ack(
    broker: &mut BrokerState,
    policy: &mut PolicyState,
    delivery_id: &str,
    outcome: IslandAckOutcome,
    avail: SurfaceAvailability,
    zone: &str,
) -> (bool, FallbackAction) {
    resolve_island_ack_com_situacao(
        broker,
        policy,
        delivery_id,
        outcome,
        avail,
        &canais::Situacao::default(),
        zone,
    )
}

/// Decide o que entregar de `proativo` respeitando `falaCaladas`, limites de canal vindos de
/// `silencio::triar`, a situação atual e a sensibilidade pessoal do aviso.
#[allow(clippy::too_many_arguments)]
pub fn plan_proativo_com_situacao(
    waiting: usize,
    others: usize,
    caladas: &BTreeMap<String, i64>,
    now_ms: i64,
    avail: SurfaceAvailability,
    situacao: &canais::Situacao,
    waiting_allows_toast: bool,
    others_allows_toast: bool,
) -> ProativoPlan {
    let waiting = if waiting > 0 && is_muted(caladas, "conversa", now_ms) {
        0
    } else {
        waiting
    };
    if waiting == 0 && others == 0 {
        return ProativoPlan {
            surface: None,
            waiting: 0,
            others: 0,
            allow_toast: false,
        };
    }
    let allow_toast = (waiting > 0 && waiting_allows_toast) || (others > 0 && others_allows_toast);
    let mut capped_avail = avail;
    capped_avail.toast_available &= allow_toast;
    let surface = pick_proativo_surface(capped_avail, situacao, true);
    ProativoPlan {
        surface,
        waiting,
        others,
        allow_toast,
    }
}

/// Decide o que entregar de `proativo` respeitando `falaCaladas`, limites de canal vindos de
/// `silencio::triar` e escolhendo uma única superfície.
#[cfg(test)]
pub fn plan_proativo_com_canais(
    waiting: usize,
    others: usize,
    caladas: &BTreeMap<String, i64>,
    now_ms: i64,
    avail: SurfaceAvailability,
    waiting_allows_toast: bool,
    others_allows_toast: bool,
) -> ProativoPlan {
    plan_proativo_com_situacao(
        waiting,
        others,
        caladas,
        now_ms,
        avail,
        &canais::Situacao::default(),
        waiting_allows_toast,
        others_allows_toast,
    )
}

/// Decide o que entregar de `proativo` respeitando `falaCaladas` e escolhendo uma única superfície.
#[cfg(test)]
pub fn plan_proativo(
    waiting: usize,
    others: usize,
    caladas: &BTreeMap<String, i64>,
    now_ms: i64,
    avail: SurfaceAvailability,
) -> ProativoPlan {
    plan_proativo_com_canais(waiting, others, caladas, now_ms, avail, true, true)
}

/// Decide o que entregar de `vigia` respeitando `falaCaladas`, `proativo::politica`, os limites
/// de canal por item vindos de `silencio::triar` e a situação atual.
#[allow(clippy::too_many_arguments)]
pub fn plan_vigia_com_situacao(
    broker: &BrokerState,
    policy: &PolicyState,
    released: &[silencio::Entregavel<Pend>],
    caladas: &BTreeMap<String, i64>,
    now_ms: i64,
    zone: &str,
    avail: SurfaceAvailability,
    situacao: &canais::Situacao,
    desktop_only_vigias: &BTreeSet<String>,
) -> VigiaPlan {
    let day = day_string(now_ms, zone);
    let mut skipped: Vec<(AlertType, Option<String>)> = Vec::new();
    let mut allow_toast = false;

    let has_summary = released.iter().any(|e| e.item.what == What::Summary);
    let summary_deduped = has_summary && broker.briefing_delivered(&day);
    let summary_blocked = has_summary
        && !summary_deduped
        && (is_muted(caladas, "bomDia", now_ms)
            || policy.is_blocked(AlertType::Resumo, None, now_ms));
    if summary_blocked {
        skipped.push((AlertType::Resumo, None));
    }
    let deliver_summary = has_summary && !summary_deduped && !summary_blocked;
    if deliver_summary
        && released
            .iter()
            .filter(|e| e.item.what == What::Summary)
            .any(|e| e.canais.contains(&silencio::Canal::Toast))
    {
        allow_toast = true;
    }

    let mut alert_items: Vec<Pend> = Vec::new();
    let mut pr_alert_items: Vec<Pend> = Vec::new();
    let mut pr_allow_toast = false;
    for e in released.iter().filter(|e| e.item.what == What::Alert) {
        if policy.is_blocked(AlertType::Vigia, Some(&e.item.who), now_ms) {
            skipped.push((AlertType::Vigia, Some(e.item.who.clone())));
        } else {
            let toast_ok = e.canais.contains(&silencio::Canal::Toast);
            if toast_ok {
                allow_toast = true;
            }
            if desktop_only_vigias.contains(&e.item.who) {
                if toast_ok {
                    pr_allow_toast = true;
                }
                pr_alert_items.push(e.item.clone());
            }
            alert_items.push(e.item.clone());
        }
    }
    let alerts = alert_items.len();

    let mut disabled_items: Vec<Pend> = Vec::new();
    for e in released.iter().filter(|e| {
        e.item.what == What::Disabled
            && !policy.is_blocked(AlertType::Vigia, Some(&e.item.who), now_ms)
    }) {
        if e.canais.contains(&silencio::Canal::Toast) {
            allow_toast = true;
        }
        disabled_items.push(e.item.clone());
    }
    let disabled = disabled_items.len();

    let meeting_blocked = is_muted(caladas, "compromisso", now_ms)
        || policy.is_blocked(AlertType::Antes, None, now_ms);
    let mut befores: Vec<Pend> = Vec::new();
    for e in released.iter().filter(|e| e.item.what == What::Before) {
        if broker.meeting_delivered(&e.item.who) {
            continue;
        }
        if meeting_blocked {
            skipped.push((AlertType::Antes, None));
        } else {
            if e.canais.contains(&silencio::Canal::Toast) {
                allow_toast = true;
            }
            befores.push(e.item.clone());
        }
    }

    let after_blocked = is_muted(caladas, "compromisso", now_ms)
        || policy.is_blocked(AlertType::Depois, None, now_ms);
    let mut afters: Vec<Pend> = Vec::new();
    for e in released.iter().filter(|e| e.item.what == What::After) {
        if after_blocked {
            skipped.push((AlertType::Depois, None));
        } else {
            if e.canais.contains(&silencio::Canal::Toast) {
                allow_toast = true;
            }
            afters.push(e.item.clone());
        }
    }

    let total = usize::from(deliver_summary) + alerts + disabled + befores.len() + afters.len();
    if total == 0 {
        return VigiaPlan {
            surface: None,
            deliver_summary: false,
            alerts: 0,
            alert_items: Vec::new(),
            disabled: 0,
            disabled_items: Vec::new(),
            befores: Vec::new(),
            afters: Vec::new(),
            skipped,
            allow_toast: false,
            desktop_pr_plan: None,
            retained_alert_whos: BTreeSet::new(),
        };
    }

    let all_desktop_only_pr = !pr_alert_items.is_empty() && pr_alert_items.len() == total;
    let mut capped_avail = avail;
    capped_avail.toast_available &= if all_desktop_only_pr {
        pr_allow_toast
    } else {
        allow_toast
    };
    let contem_dado_pessoal =
        deliver_summary || !befores.is_empty() || !afters.is_empty() || alerts > 0;
    let surface = if all_desktop_only_pr {
        pick_vigia_desktop_surface(capped_avail, situacao, contem_dado_pessoal)
    } else {
        pick_vigia_surface(capped_avail, situacao, contem_dado_pessoal)
    };

    let desktop_pr_plan =
        if !all_desktop_only_pr && surface == Some(Surface::SelfChat) && !pr_alert_items.is_empty()
        {
            let mut pr_capped_avail = avail;
            pr_capped_avail.toast_available &= pr_allow_toast;
            pick_vigia_desktop_surface(pr_capped_avail, situacao, true).map(|pr_surface| {
                Box::new(VigiaPlan {
                    surface: Some(pr_surface),
                    deliver_summary: false,
                    alerts: pr_alert_items.len(),
                    alert_items: pr_alert_items,
                    disabled: 0,
                    disabled_items: Vec::new(),
                    befores: Vec::new(),
                    afters: Vec::new(),
                    skipped: Vec::new(),
                    allow_toast: pr_allow_toast,
                    desktop_pr_plan: None,
                    retained_alert_whos: BTreeSet::new(),
                })
            })
        } else {
            None
        };

    VigiaPlan {
        surface,
        deliver_summary,
        alerts,
        alert_items,
        disabled,
        disabled_items,
        befores,
        afters,
        skipped,
        allow_toast,
        desktop_pr_plan,
        retained_alert_whos: BTreeSet::new(),
    }
}

/// Decide o que entregar de `vigia` usando situação padrão (compatibilidade de testes).
#[cfg(test)]
pub fn plan_vigia_com_canais(
    broker: &BrokerState,
    policy: &PolicyState,
    released: &[silencio::Entregavel<Pend>],
    caladas: &BTreeMap<String, i64>,
    now_ms: i64,
    zone: &str,
    avail: SurfaceAvailability,
) -> VigiaPlan {
    let empty = BTreeSet::new();
    plan_vigia_com_situacao(
        broker,
        policy,
        released,
        caladas,
        now_ms,
        zone,
        avail,
        &canais::Situacao::default(),
        &empty,
    )
}

/// Decide o que entregar de `vigia` respeitando `falaCaladas` e `proativo::politica`,
/// deduplicando resumo do dia e compromissos já entregues, e escolhendo uma única superfície.
/// Não marca entrega no estado: a confirmação só é gravada em `broker.json` após `commit_vigia_delivery`.
#[cfg(test)]
pub fn plan_vigia(
    broker: &BrokerState,
    policy: &PolicyState,
    released: &[Pend],
    caladas: &BTreeMap<String, i64>,
    now_ms: i64,
    zone: &str,
    avail: SurfaceAvailability,
) -> VigiaPlan {
    let entregaveis: Vec<silencio::Entregavel<Pend>> = released
        .iter()
        .cloned()
        .map(|item| silencio::Entregavel {
            item,
            canais: silencio::canais_padrao(Prioridade::Alta),
        })
        .collect();
    plan_vigia_com_canais(broker, policy, &entregaveis, caladas, now_ms, zone, avail)
}

/// Registra em `BrokerState` apenas o que foi realmente entregue com confirmação.
/// Retorna `true` se o estado mudou e precisa ser persistido em `broker.json`.
pub fn commit_vigia_delivery(
    broker: &mut BrokerState,
    day: &str,
    delivered_summary: bool,
    delivered_meetings: &[String],
) -> bool {
    let mut changed = false;
    if delivered_summary && broker.mark_briefing(day) {
        changed = true;
    }
    for key in delivered_meetings {
        if broker.mark_meeting_key(key) {
            changed = true;
        }
    }
    changed
}

/// Registra `Outcome::Pulou` na política para itens filtrados por silêncio ou regras ativas.
pub fn record_vigia_skipped(policy: &mut PolicyState, plan: &VigiaPlan, now_ms: i64) {
    for (alert_type, target) in &plan.skipped {
        policy.record(*alert_type, target.as_deref(), Outcome::Pulou, now_ms);
    }
}

/// Coleta os alvos opacos de `PolicyState` contidos em um `VigiaPlan`.
pub fn vigia_policy_targets(plan: &VigiaPlan) -> Vec<(AlertType, Option<String>)> {
    let mut items = Vec::new();
    if plan.deliver_summary {
        items.push((AlertType::Resumo, None));
    }
    for p in &plan.alert_items {
        items.push((AlertType::Vigia, Some(p.who.clone())));
    }
    for _ in &plan.befores {
        items.push((AlertType::Antes, None));
    }
    for _ in &plan.afters {
        items.push((AlertType::Depois, None));
    }
    items
}

/// Registra entregas do `vigia` na política: superfícies desktop interativas (`Island` ou `Toast`)
/// gravam `Outcome::Mostrou` em `entries`; entregas passivas em `SelfChat` gravam via
/// `record_passive_shown` (rollups + contador passivo, sem disparar `AutoPause` desktop).
pub fn record_vigia_delivered(policy: &mut PolicyState, plan: &VigiaPlan, now_ms: i64) {
    let Some(surface) = plan.surface else {
        return;
    };
    if plan.is_empty() {
        return;
    }
    let items = vigia_policy_targets(plan);
    if surface.is_interactive_desktop() {
        for (alert_type, target) in &items {
            policy.record(*alert_type, target.as_deref(), Outcome::Mostrou, now_ms);
        }
    } else {
        for (alert_type, target) in &items {
            policy.record_passive_shown(*alert_type, target.as_deref(), now_ms);
        }
    }
}

/// Tipo de interação vinda do chat próprio (WhatsApp SelfChat) para realimentar `PolicyState`.
#[allow(dead_code)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SelfChatReplyOutcome {
    Engaged,
    Dismissed,
    Snoozed,
}

/// Registra resultado de clique ou dispensa de um Toast Windows no `PolicyState` informado (puro).
pub fn record_toast_outcome_in(
    policy: &mut PolicyState,
    targets: &[(AlertType, Option<String>)],
    outcome: Outcome,
    now_ms: i64,
) {
    for (alert_type, target) in targets {
        policy.record(*alert_type, target.as_deref(), outcome, now_ms);
    }
}

/// Registra clique ou dispensa de um Toast Windows na política global.
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn record_toast_outcome(targets: &[(AlertType, Option<String>)], outcome: Outcome) {
    if targets.is_empty() {
        return;
    }
    let now_ms = SystemClock.now_ms();
    politica::with_policy_mut(|policy| record_toast_outcome_in(policy, targets, outcome, now_ms));
}

/// Registra interação do dono no chat próprio (WhatsApp SelfChat) no `PolicyState` informado (puro).
pub fn record_self_chat_reply_in(
    policy: &mut PolicyState,
    alert_type: AlertType,
    target_hash: Option<&str>,
    reply: SelfChatReplyOutcome,
    now_ms: i64,
) {
    match reply {
        SelfChatReplyOutcome::Engaged => {
            policy.record(alert_type, target_hash, Outcome::Clicou, now_ms);
        }
        SelfChatReplyOutcome::Dismissed => {
            policy.record(alert_type, target_hash, Outcome::Dispensou, now_ms);
        }
        SelfChatReplyOutcome::Snoozed => {
            policy.record_snooze(alert_type, target_hash, politica::DEFAULT_SNOOZE_MS, now_ms);
        }
    }
}

/// Registra interação do dono no chat próprio na política global.
pub(crate) fn record_self_chat_reply(
    alert_type: AlertType,
    target_hash: Option<&str>,
    reply: SelfChatReplyOutcome,
) {
    let now_ms = SystemClock.now_ms();
    politica::with_policy_mut(|policy| {
        record_self_chat_reply_in(policy, alert_type, target_hash, reply, now_ms)
    });
}

// ── Persistência (só data e hashes opacos) ────────────────────────────────────

pub fn load_from(dir: &Path) -> BrokerState {
    std::fs::read(dir.join(FILE_NAME))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

pub fn save_to(dir: &Path, state: &BrokerState) -> bool {
    serde_json::to_vec(state)
        .map_err(|e| e.to_string())
        .and_then(|bytes| crate::tasks::store::write_atomic(&dir.join(FILE_NAME), &bytes))
        .is_ok()
}

static BROKER: LazyLock<Mutex<BrokerState>> =
    LazyLock::new(|| Mutex::new(load_from(&estado::dir())));

fn lock() -> MutexGuard<'static, BrokerState> {
    BROKER.lock().unwrap_or_else(PoisonError::into_inner)
}

fn persist(state: &BrokerState) {
    if !save_to(&estado::dir(), state) {
        crate::log::line("proativo: não foi possível gravar o estado do broker");
    }
}

/// Acesso ao `Doser` único compartilhado por `proativo` e `vigia`.
pub(crate) fn with_doser<R>(f: impl FnOnce(&mut Doser) -> R) -> R {
    let mut guard = lock();
    f(&mut guard.doser)
}

fn current_caladas(app: &AppHandle) -> BTreeMap<String, i64> {
    if let Some(shared) = app.try_state::<crate::Shared>() {
        shared
            .settings
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .fala_caladas
            .clone()
    } else {
        crate::settings::load().fala_caladas
    }
}

fn availability_with_os_quiet(app: &AppHandle, os_quiet: bool) -> SurfaceAvailability {
    let (window_visible, window_minimized) = app
        .get_webview_window(crate::island::WINDOW_LABEL)
        .map(|win| {
            (
                win.is_visible().unwrap_or(false),
                win.is_minimized().unwrap_or(false),
            )
        })
        .unwrap_or((false, false));
    let fullscreen_hidden = app
        .try_state::<crate::fullscreen::FullscreenControl>()
        .is_some_and(|fc| fc.is_hidden());
    let island_available = island_is_available(window_visible, window_minimized, fullscreen_hidden);
    let self_chat_enabled = crate::chat_proprio::enabled();
    let toast_available = app
        .try_state::<crate::permission_notifications::PermissionToasts>()
        .is_some();
    SurfaceAvailability {
        island_available,
        toast_available,
        self_chat_enabled,
        os_quiet,
    }
}

fn availability(app: &AppHandle) -> SurfaceAvailability {
    availability_with_os_quiet(app, crate::avisos_windows::is_os_quiet())
}

/// Superfície única para alertas diretos (tarefas e cotas), aplicando pausa e horário de silêncio.
pub(crate) fn direct_surface_for_app(app: &AppHandle) -> Option<Surface> {
    let paused = crate::integrations::PAUSED.load(Ordering::Relaxed);
    let quiet = super::is_quiet_now();
    pick_direct_surface(availability(app), paused, quiet)
}

fn emit_island(app: &AppHandle, notice: IslandNotice) -> bool {
    app.emit_to(crate::island::WINDOW_LABEL, "proativo-aviso", notice)
        .is_ok()
}

#[cfg(windows)]
fn emit_toast_with_targets(
    app: &AppHandle,
    title: String,
    msg: String,
    policy_targets: Vec<(AlertType, Option<String>)>,
) -> bool {
    if let Some(toasts) = app.try_state::<crate::permission_notifications::PermissionToasts>() {
        crate::permission_notifications::show_aviso_with_targets(
            &toasts,
            title,
            msg,
            policy_targets,
        )
    } else {
        false
    }
}

#[cfg(windows)]
fn emit_toast_page(app: &AppHandle, title: String, msg: String, page: &'static str) -> bool {
    emit_toast_page_with_targets(app, title, msg, page, Vec::new())
}

#[cfg(windows)]
fn emit_toast_page_with_targets(
    app: &AppHandle,
    title: String,
    msg: String,
    page: &'static str,
    policy_targets: Vec<(AlertType, Option<String>)>,
) -> bool {
    if let Some(toasts) = app.try_state::<crate::permission_notifications::PermissionToasts>() {
        crate::permission_notifications::show_aviso_page_with_targets(
            &toasts,
            title,
            msg,
            page,
            policy_targets,
        )
    } else {
        false
    }
}

#[cfg(not(windows))]
fn emit_toast_with_targets(
    _app: &AppHandle,
    _title: String,
    _msg: String,
    _policy_targets: Vec<(AlertType, Option<String>)>,
) -> bool {
    false
}

#[cfg(not(windows))]
fn emit_toast_page(_app: &AppHandle, _title: String, _msg: String, _page: &'static str) -> bool {
    false
}

#[cfg(not(windows))]
fn emit_toast_page_with_targets(
    _app: &AppHandle,
    _title: String,
    _msg: String,
    _page: &'static str,
    _policy_targets: Vec<(AlertType, Option<String>)>,
) -> bool {
    false
}

fn record_proativo_mostrou_items(items: &[(AlertType, Option<String>)], now_ms: i64) {
    if items.is_empty() {
        return;
    }
    politica::with_policy_mut(|policy| {
        for (alert_type, target) in items {
            policy.record(*alert_type, target.as_deref(), Outcome::Mostrou, now_ms);
        }
    });
}

fn record_proativo_passive_mostrou_items(items: &[(AlertType, Option<String>)], now_ms: i64) {
    if items.is_empty() {
        return;
    }
    politica::with_policy_mut(|policy| {
        for (alert_type, target) in items {
            policy.record_passive_shown(*alert_type, target.as_deref(), now_ms);
        }
    });
}

fn fallback_autorizado(
    ocorrencia: Option<&str>,
    canal: Canal,
    situacao: &canais::Situacao,
    agora_ms: i64,
) -> bool {
    let Some(oc) = ocorrencia else {
        return true;
    };
    let guard = lock();
    pode_revalidar_fallback(&guard, oc, canal, situacao, agora_ms).is_some()
}

fn execute_fallback_action(
    app: &AppHandle,
    action: FallbackAction,
    ocorrencia: Option<&str>,
    situacao: &canais::Situacao,
    agora_ms: i64,
) -> bool {
    match action {
        FallbackAction::None => false,
        FallbackAction::ProativoSelfChat { waiting, others } => {
            if !fallback_autorizado(ocorrencia, Canal::WhatsAppProprio, situacao, agora_ms) {
                return false;
            }
            crate::chat_proprio::notify_avisos(waiting, others);
            // `notify_avisos` não devolve confirmação: a entrega fica incerta no núcleo.
            if let Some(oc) = ocorrencia {
                registrar_fallback_com(
                    &mut lock(),
                    oc,
                    Canal::WhatsAppProprio,
                    Entrega::Incerta,
                    situacao,
                    agora_ms,
                );
            }
            true
        }
        FallbackAction::ProativoToast {
            waiting,
            others,
            mostrou_items,
            now_ms,
        } => {
            if !fallback_autorizado(ocorrencia, Canal::Windows, situacao, agora_ms) {
                return false;
            }
            let (title, msg) = super::toast_text(waiting, others);
            let ok = emit_toast_with_targets(app, title, msg, mostrou_items.clone());
            if let Some(oc) = ocorrencia {
                registrar_fallback_com(
                    &mut lock(),
                    oc,
                    Canal::Windows,
                    resultado_de(ok),
                    situacao,
                    agora_ms,
                );
            }
            if ok {
                record_proativo_mostrou_items(&mostrou_items, now_ms);
            }
            ok
        }
        FallbackAction::VigiaToast { plan, now_ms } => {
            if !fallback_autorizado(ocorrencia, Canal::Windows, situacao, agora_ms) {
                return false;
            }
            let (title, msg) = crate::vigia::toast_text_full(
                plan.deliver_summary,
                plan.alerts,
                plan.disabled,
                plan.befores.len(),
                plan.afters.len(),
            );
            let entregue =
                emit_toast_page_with_targets(app, title, msg, "vigia", vigia_policy_targets(&plan));
            if let Some(oc) = ocorrencia {
                registrar_fallback_com(
                    &mut lock(),
                    oc,
                    Canal::Windows,
                    resultado_de(entregue),
                    situacao,
                    agora_ms,
                );
            }
            if entregue {
                let meetings: Vec<String> = plan.befores.iter().map(|p| p.who.clone()).collect();
                if plan.deliver_summary || !meetings.is_empty() {
                    let day = day_string(now_ms, ZONE);
                    let mut guard = lock();
                    if commit_vigia_delivery(&mut guard, &day, plan.deliver_summary, &meetings) {
                        persist(&guard);
                    }
                }
                politica::with_policy_mut(|policy| record_vigia_delivered(policy, &plan, now_ms));
                crate::log::line(format!(
                    "vigia: fallback toast resumo={} alertas={} desligados={} antes={} depois={}",
                    u8::from(plan.deliver_summary),
                    plan.alerts,
                    plan.disabled,
                    meetings.len(),
                    plan.afters.len()
                ));
                true
            } else {
                crate::log::line("vigia: fallback toast não confirmado");
                false
            }
        }
    }
}

fn confirm_island_delivery(app: &AppHandle, delivery_id: &str, outcome: IslandAckOutcome) {
    if delivery_id.is_empty() {
        return;
    }
    let agora_ms = SystemClock.now_ms();
    let avail = if outcome == IslandAckOutcome::Suppressed {
        availability(app)
    } else {
        SurfaceAvailability::default()
    };
    let situacao = if outcome == IslandAckOutcome::Suppressed {
        situacao_atual(agora_ms)
    } else {
        canais::Situacao::default()
    };
    let (action, ocorrencia) = {
        let mut guard = lock();
        let ocorrencia = guard
            .pending_island
            .iter()
            .find(|p| p.id == delivery_id)
            .and_then(|p| p.ocorrencia.clone());
        let (broker_changed, action) = politica::with_policy_mut(|policy| {
            resolve_island_ack_com_situacao(
                &mut guard,
                policy,
                delivery_id,
                outcome,
                avail,
                &situacao,
                ZONE,
            )
        });
        if broker_changed {
            persist(&guard);
        }
        (action, ocorrencia)
    };
    let _ = execute_fallback_action(app, action, ocorrencia.as_deref(), &situacao, agora_ms);
}

// ── Silêncio (AP05): o broker passa cada lote pelo núcleo antes de entregar ──
//
// Sem modo ativo, `silencio::triar` devolve tudo como `Entregar` e nada é retido nem liberado: o
// comportamento é o de antes. Com concentração, o lote novo vai aos retidos (`silencio.json`) e os
// retidos de cada origem saem agrupados quando o modo termina: no primeiro tick depois do fim
// (o ciclo de 60 s que já existe, `proativo::after_cycle` e o agendador do vigia, sem timer novo;
// AP05.3). Pausa global descarta. Os ids guardados não levam texto nem chat real.

/// Minuto do dia no fuso do dono, para a janela de silêncio do núcleo.
pub(super) fn minuto_do_dia(now_ms: i64) -> u32 {
    let (_, _, _, hora, minuto) = local_parts_at(now_ms, ZONE);
    (hora * 60 + minuto) as u32
}

/// Aviso do silêncio para um item do `proativo`. Id, assunto e alvo saem com hash (sem chat real no disco).
fn aviso_proativo(aviso: &estado::Aviso, prioridade: Prioridade) -> silencio::Aviso {
    let chave = if aviso.chat_id.is_empty() {
        &aviso.key
    } else {
        &aviso.chat_id
    };
    let alvo_opaco = (!aviso.chat_id.is_empty())
        .then_some(aviso.chat_id.as_str())
        .and_then(|raw| politica::opaque_target(Some(raw)));
    silencio::Aviso {
        id: format!("{PREFIXO_PROATIVO}{}", hash_id("pr", &aviso.key)),
        assunto: silencio::id_do_assunto(chave),
        prioridade,
        e_pedido_de_aprovacao: false,
        vence_ms: None,
        resolvido: false,
        criado_ms: aviso.at_ms,
        tipo_alerta: AlertType::from_kind(aviso.kind),
        alvo_opaco,
    }
}

/// Aviso do silêncio para um `Pend` do `vigia`. O assunto é o id opaco do vigia ou do evento.
fn aviso_de_pend(pend: &Pend) -> silencio::Aviso {
    let (prioridade, vence_ms) = match pend.what {
        What::Summary => (Prioridade::Informativa, None),
        What::Alert => (Prioridade::Alta, None),
        // O compromisso deixa de valer quando começa.
        What::Before => (Prioridade::Media, Some(pend.start_ms)),
        // Pós-reunião respeita silêncio/foco e expira ao fim da janela de acompanhamento.
        What::After => (
            Prioridade::Informativa,
            Some(
                pend.start_ms
                    .saturating_add(crate::vigia::motor::AFTER_WINDOW_MS),
            ),
        ),
        What::Disabled => (Prioridade::Baixa, None),
    };
    silencio::Aviso {
        id: format!("{PREFIXO_VIGIA}{}", pend.key),
        assunto: pend.who.clone(),
        prioridade,
        e_pedido_de_aprovacao: false,
        vence_ms,
        resolvido: false,
        criado_ms: pend.at_ms,
        tipo_alerta: None,
        alvo_opaco: None,
    }
}

/// Volta um aviso retido ao `Pend` que o `vigia` entrega. Inverso de `aviso_de_pend`.
fn pend_de_aviso(aviso: &silencio::Aviso) -> Option<Pend> {
    let key = aviso.id.strip_prefix(PREFIXO_VIGIA)?.to_string();
    let (what, start_ms) = if key.starts_with("p-") {
        let end_ms = aviso
            .vence_ms
            .map(|v| v.saturating_sub(crate::vigia::motor::AFTER_WINDOW_MS))
            .unwrap_or(0);
        (What::After, end_ms)
    } else {
        let what = match aviso.prioridade {
            Prioridade::Informativa => What::Summary,
            Prioridade::Media => What::Before,
            Prioridade::Baixa => What::Disabled,
            Prioridade::Critica | Prioridade::Alta => What::Alert,
        };
        (what, aviso.vence_ms.unwrap_or(0))
    };
    Some(Pend {
        key,
        what,
        who: aviso.assunto.clone(),
        at_ms: aviso.criado_ms,
        start_ms,
    })
}

/// Retidos do `proativo` liberados: os de prioridade alta são conversas esperando resposta.
fn contar_liberados_proativo(liberados: &[silencio::Aviso]) -> (usize, usize) {
    let alta = liberados
        .iter()
        .filter(|a| a.prioridade == Prioridade::Alta)
        .count();
    (alta, liberados.len() - alta)
}

struct ProativoPortao {
    filtrado: Released,
    liberados: Vec<silencio::Aviso>,
    waiting_allows_toast: bool,
    others_allows_toast: bool,
}

/// Aplica o silêncio ao lote do `proativo`. Antes, libera os retidos de um modo ou contexto que
/// terminou. Propaga os limites de canal (`Canal::Toast`) e os retidos liberados para telemetria.
fn portao_proativo(out: &Released, now_ms: i64) -> ProativoPortao {
    let liberados = silencio::retorno_no_app(now_ms, PREFIXO_PROATIVO);
    let modos = silencio::modos_no_app();
    let contexto = silencio::contexto_atual();
    let minuto = minuto_do_dia(now_ms);
    let (urgentes, grupo) = politica::with_policy(|policy| {
        let pref_of = |a: &estado::Aviso| {
            let alert_type = AlertType::from_kind(a.kind)?;
            let target = (!a.chat_id.is_empty()).then_some(a.chat_id.as_str());
            policy.inferred_preference(alert_type, target, now_ms)
        };
        let urgentes = silencio::triar(
            out.urgent.clone(),
            contexto,
            &modos,
            now_ms,
            minuto,
            |a| aviso_proativo(a, Prioridade::Alta),
            pref_of,
        );
        let grupo = silencio::triar(
            out.group.clone(),
            contexto,
            &modos,
            now_ms,
            minuto,
            |a| aviso_proativo(a, Prioridade::Media),
            pref_of,
        );
        (urgentes, grupo)
    });
    let waiting_allows_toast = urgentes
        .entregar
        .iter()
        .any(|e| e.canais.contains(&silencio::Canal::Toast))
        || liberados.iter().any(|a| {
            a.prioridade == Prioridade::Alta
                && silencio::canais_padrao(a.prioridade).contains(&silencio::Canal::Toast)
        });
    let others_allows_toast = grupo
        .entregar
        .iter()
        .any(|e| e.canais.contains(&silencio::Canal::Toast))
        || liberados.iter().any(|a| {
            a.prioridade != Prioridade::Alta
                && silencio::canais_padrao(a.prioridade).contains(&silencio::Canal::Toast)
        });
    let mut retidos = urgentes.retidos;
    retidos.extend(grupo.retidos);
    silencio::reter_no_app(retidos);
    let filtrado = Released {
        urgent: urgentes.entregar.into_iter().map(|e| e.item).collect(),
        group: grupo.entregar.into_iter().map(|e| e.item).collect(),
        held: Vec::new(),
        blocked: Vec::new(),
        changed: out.changed,
    };
    ProativoPortao {
        filtrado,
        liberados,
        waiting_allows_toast,
        others_allows_toast,
    }
}

struct VigiaPortao {
    lote: Vec<silencio::Entregavel<Pend>>,
    retained_alert_whos: BTreeSet<String>,
}

struct TriagemPortaoVigia {
    entregar: Vec<silencio::Entregavel<Pend>>,
    retidos: Vec<silencio::Aviso>,
    retained_alert_whos: BTreeSet<String>,
}

fn retained_alert_whos_de(retidos: &[silencio::Aviso]) -> BTreeSet<String> {
    retidos
        .iter()
        .filter_map(pend_de_aviso)
        .filter(|pend| pend.what == What::Alert)
        .map(|pend| pend.who)
        .collect()
}

fn triar_portao_vigia(
    released: &[Pend],
    contexto: silencio::Contexto,
    modos: &silencio::Modos,
    policy: &PolicyState,
    now_ms: i64,
) -> TriagemPortaoVigia {
    let minuto = minuto_do_dia(now_ms);
    let triado = silencio::triar(
        released.to_vec(),
        contexto,
        modos,
        now_ms,
        minuto,
        aviso_de_pend,
        |p| {
            let (alert_type, target) = match p.what {
                What::Summary => (AlertType::Resumo, None),
                What::Alert | What::Disabled => (AlertType::Vigia, Some(p.who.as_str())),
                What::Before => (AlertType::Antes, None),
                What::After => (AlertType::Depois, None),
            };
            policy.inferred_preference(alert_type, target, now_ms)
        },
    );
    let retained_alert_whos = retained_alert_whos_de(&triado.retidos);
    TriagemPortaoVigia {
        entregar: triado.entregar,
        retidos: triado.retidos,
        retained_alert_whos,
    }
}

/// Aplica o silêncio ao lote do `vigia`: devolve os `Pend` que saem agora junto com seus canais
/// permitidos, incluindo os retidos liberados, e os ids de vigia cujos alertas ficaram retidos.
/// O resto fica retido ou é descartado pela pausa.
fn portao_vigia(released: &[Pend], now_ms: i64) -> VigiaPortao {
    let mut lote: Vec<silencio::Entregavel<Pend>> = silencio::retorno_no_app(now_ms, PREFIXO_VIGIA)
        .iter()
        .filter_map(|aviso| {
            Some(silencio::Entregavel {
                item: pend_de_aviso(aviso)?,
                canais: silencio::canais_padrao(aviso.prioridade),
            })
        })
        .collect();
    let modos = silencio::modos_no_app();
    let contexto = silencio::contexto_atual();
    let triado = politica::with_policy(|policy| {
        triar_portao_vigia(released, contexto, &modos, policy, now_ms)
    });
    silencio::reter_no_app(triado.retidos);
    lote.extend(triado.entregar);
    VigiaPortao {
        lote,
        retained_alert_whos: triado.retained_alert_whos,
    }
}

/// Entrega os avisos liberados por `proativo::after_cycle` em no máximo uma superfície e devolve
/// o plano efetivamente executado. `Outcome::Mostrou` só é registrado quando a superfície confirma
/// exibição (imediatamente no Toast, ou após `proativo_confirmar_entrega` na ilha).
pub(crate) fn deliver_proativo(app: &AppHandle, out: &Released, now_ms: i64) -> ProativoPlan {
    registrar_app(app);
    let _ = app.emit("proativo-changed", ());
    if crate::integrations::PAUSED.load(Ordering::Relaxed) {
        return ProativoPlan {
            surface: None,
            waiting: 0,
            others: 0,
            allow_toast: false,
        };
    }
    let caladas = current_caladas(app);
    let avail = availability(app);
    let situacao = situacao_atual(now_ms);
    let portao = portao_proativo(out, now_ms);
    let (liberados_urgentes, liberados_outros) = contar_liberados_proativo(&portao.liberados);
    let plan = plan_proativo_com_situacao(
        portao.filtrado.urgent.len() + liberados_urgentes,
        portao.filtrado.group.len() + liberados_outros,
        &caladas,
        now_ms,
        avail,
        &situacao,
        portao.waiting_allows_toast,
        portao.others_allows_toast,
    );
    if plan.is_empty() {
        return plan;
    }
    let mostrou_items = super::collect_mostrou_items(&portao.filtrado, &portao.liberados, &plan);
    crate::log::line(format!(
        "proativo: avisos urgentes={} grupo={}",
        plan.waiting, plan.others
    ));
    match plan.surface {
        Some(Surface::Island) => {
            let delivery_id = {
                let mut guard = lock();
                let id = guard.register_pending_island(PendingDeliveryKind::Proativo {
                    plan,
                    mostrou_items,
                    now_ms,
                });
                // Incerta até a ilha confirmar exibição (ou recusar, o que dispara a troca de canal).
                let ocorrencia = registrar_entrega_com(
                    &mut guard,
                    Canal::Ilha,
                    Entrega::Incerta,
                    true,
                    i64::MAX,
                );
                guard.vincular_ocorrencia(&id, ocorrencia);
                id
            };
            if !emit_island(
                app,
                IslandNotice {
                    waiting: plan.waiting,
                    others: plan.others,
                    source: IslandNoticeSource::Proativo,
                    delivery_id: Some(delivery_id.clone()),
                    routine_name: None,
                    routine_failure: None,
                },
            ) {
                confirm_island_delivery(app, &delivery_id, IslandAckOutcome::Suppressed);
            }
        }
        Some(Surface::SelfChat) => {
            crate::chat_proprio::notify_avisos(plan.waiting, plan.others);
            // `notify_avisos` não devolve confirmação: a entrega fica incerta no núcleo e entra
            // como passiva na política (rollups + contador passivo, sem disparar AutoPause desktop).
            record_proativo_passive_mostrou_items(&mostrou_items, now_ms);
            registrar_entrega_com(
                &mut lock(),
                Canal::WhatsAppProprio,
                Entrega::Incerta,
                true,
                i64::MAX,
            );
        }
        Some(Surface::Toast) => {
            let (title, msg) = super::toast_text(plan.waiting, plan.others);
            let ok = emit_toast_with_targets(app, title, msg, mostrou_items.clone());
            registrar_entrega_com(
                &mut lock(),
                Canal::Windows,
                resultado_de(ok),
                true,
                i64::MAX,
            );
            if ok {
                record_proativo_mostrou_items(&mostrou_items, now_ms);
            }
        }
        None => {}
    }
    plan
}

/// Planeja a entrega do `vigia` sob o lock do broker (sem gravar em `broker.json` ainda) para que
/// `vigia::deliver` só monte os textos realmente necessários.
pub(crate) fn plan_vigia_for_app(
    app: &AppHandle,
    released: &[Pend],
    desktop_only_vigias: &BTreeSet<String>,
    now_ms: i64,
) -> VigiaPlan {
    registrar_app(app);
    if crate::integrations::PAUSED.load(Ordering::Relaxed) {
        return VigiaPlan {
            surface: None,
            deliver_summary: false,
            alerts: 0,
            alert_items: Vec::new(),
            disabled: 0,
            disabled_items: Vec::new(),
            befores: Vec::new(),
            afters: Vec::new(),
            skipped: Vec::new(),
            allow_toast: false,
            desktop_pr_plan: None,
            retained_alert_whos: BTreeSet::new(),
        };
    }
    let caladas = current_caladas(app);
    let avail = availability(app);
    let situacao = situacao_atual(now_ms);
    let portao = portao_vigia(released, now_ms);
    let mut plan = {
        let guard = lock();
        politica::with_policy(|policy| {
            plan_vigia_com_situacao(
                &guard,
                policy,
                &portao.lote,
                &caladas,
                now_ms,
                ZONE,
                avail,
                &situacao,
                desktop_only_vigias,
            )
        })
    };
    plan.retained_alert_whos = portao.retained_alert_whos;
    if !plan.skipped.is_empty() {
        politica::with_policy_mut(|policy| record_vigia_skipped(policy, &plan, now_ms));
    }
    plan
}

fn vigia_plan_vence_ms(plan: &VigiaPlan) -> i64 {
    if plan.deliver_summary || plan.alerts > 0 || plan.disabled > 0 {
        return i64::MAX;
    }
    let before_max = plan.befores.iter().map(|p| p.start_ms).max();
    let after_max = plan
        .afters
        .iter()
        .map(|p| {
            p.start_ms
                .saturating_add(crate::vigia::motor::AFTER_WINDOW_MS)
        })
        .max();
    match (before_max, after_max) {
        (Some(a), Some(b)) => a.max(b),
        (Some(a), None) | (None, Some(a)) => a,
        (None, None) => i64::MAX,
    }
}

/// Despacha o plano desktop paralelo de alertas de PR (`Kind::PrStatus`) na Ilha ou Toast.
fn execute_vigia_desktop(app: &AppHandle, plan: &VigiaPlan, now_ms: i64) -> bool {
    if plan.is_empty() {
        return false;
    }
    let contem_dado_pessoal = plan.deliver_summary
        || !plan.befores.is_empty()
        || !plan.afters.is_empty()
        || plan.alerts > 0;
    let vence_ms = vigia_plan_vence_ms(plan);
    match plan.surface {
        Some(Surface::Island) => {
            let delivery_id = {
                let mut guard = lock();
                let id = guard.register_pending_island(PendingDeliveryKind::Vigia {
                    plan: plan.clone(),
                    now_ms,
                });
                let ocorrencia = registrar_entrega_com(
                    &mut guard,
                    Canal::Ilha,
                    Entrega::Incerta,
                    contem_dado_pessoal,
                    vence_ms,
                );
                guard.vincular_ocorrencia(&id, ocorrencia);
                id
            };
            if emit_island(
                app,
                IslandNotice {
                    waiting: 0,
                    others: plan.total(),
                    source: IslandNoticeSource::Vigia,
                    delivery_id: Some(delivery_id.clone()),
                    routine_name: None,
                    routine_failure: None,
                },
            ) {
                return false;
            }
            confirm_island_delivery(app, &delivery_id, IslandAckOutcome::Suppressed);
            false
        }
        Some(Surface::Toast) => {
            let (title, msg) = crate::vigia::toast_text_full(
                plan.deliver_summary,
                plan.alerts,
                plan.disabled,
                plan.befores.len(),
                plan.afters.len(),
            );
            let delivered =
                emit_toast_page_with_targets(app, title, msg, "vigia", vigia_policy_targets(plan));
            registrar_entrega_com(
                &mut lock(),
                Canal::Windows,
                resultado_de(delivered),
                contem_dado_pessoal,
                vence_ms,
            );
            if delivered {
                politica::with_policy_mut(|policy| record_vigia_delivered(policy, plan, now_ms));
                crate::log::line(format!(
                    "vigia: entregue desktop_pr alertas={}",
                    plan.alerts
                ));
            }
            delivered
        }
        Some(Surface::SelfChat) | None => false,
    }
}

/// Executa a entrega planejada do `vigia` na superfície selecionada e só grava em
/// `broker.json` os itens cuja entrega foi realmente confirmada.
pub(crate) async fn execute_vigia(
    app: &AppHandle,
    plan: &VigiaPlan,
    now_ms: i64,
    summary_msg: Option<&str>,
    alerts_msg: Option<&str>,
    before_msgs: &[String],
    after_msgs: &[String],
) -> bool {
    registrar_app(app);
    if plan.is_empty() {
        return false;
    }
    let contem_dado_pessoal = plan.deliver_summary
        || !plan.befores.is_empty()
        || !plan.afters.is_empty()
        || plan.alerts > 0;
    let vence_ms = vigia_plan_vence_ms(plan);
    let mut summary_delivered = false;
    let mut delivered_meetings: Vec<String> = Vec::new();
    let mut any_delivered = false;
    let mut self_chat_attempted = false;
    let mut desktop_pr_delivered = false;

    match plan.surface {
        Some(Surface::SelfChat) => {
            if plan.deliver_summary {
                if let Some(msg) = summary_msg {
                    self_chat_attempted = true;
                    if crate::chat_proprio::notify_text(msg).await {
                        summary_delivered = true;
                        any_delivered = true;
                    }
                }
            }
            if let Some(msg) = alerts_msg {
                self_chat_attempted = true;
                if crate::chat_proprio::notify_text(msg).await {
                    any_delivered = true;
                }
            }
            for (pend, msg) in plan.befores.iter().zip(before_msgs.iter()) {
                self_chat_attempted = true;
                if crate::chat_proprio::notify_text(msg).await {
                    delivered_meetings.push(pend.who.clone());
                    any_delivered = true;
                }
            }
            for msg in after_msgs {
                self_chat_attempted = true;
                if crate::chat_proprio::notify_text(msg).await {
                    any_delivered = true;
                }
            }
            if let Some(pr_plan) = plan.desktop_pr_plan.as_deref() {
                desktop_pr_delivered = execute_vigia_desktop(app, pr_plan, now_ms);
            }
        }
        Some(Surface::Island) => {
            let delivery_id = {
                let mut guard = lock();
                let id = guard.register_pending_island(PendingDeliveryKind::Vigia {
                    plan: plan.clone(),
                    now_ms,
                });
                let ocorrencia = registrar_entrega_com(
                    &mut guard,
                    Canal::Ilha,
                    Entrega::Incerta,
                    contem_dado_pessoal,
                    vence_ms,
                );
                guard.vincular_ocorrencia(&id, ocorrencia);
                id
            };
            if emit_island(
                app,
                IslandNotice {
                    waiting: 0,
                    others: plan.total(),
                    source: IslandNoticeSource::Vigia,
                    delivery_id: Some(delivery_id.clone()),
                    routine_name: None,
                    routine_failure: None,
                },
            ) {
                // Deduplicação (`briefing_day`, `meeting_keys`) e `Outcome::Mostrou` só são
                // gravados quando a ilha confirmar exibição via `proativo_confirmar_entrega`.
                return false;
            }
            confirm_island_delivery(app, &delivery_id, IslandAckOutcome::Suppressed);
            return false;
        }
        Some(Surface::Toast) => {
            let (title, msg) = crate::vigia::toast_text_full(
                plan.deliver_summary,
                plan.alerts,
                plan.disabled,
                plan.befores.len(),
                plan.afters.len(),
            );
            if emit_toast_page_with_targets(app, title, msg, "vigia", vigia_policy_targets(plan)) {
                summary_delivered = plan.deliver_summary;
                delivered_meetings = plan.befores.iter().map(|p| p.who.clone()).collect();
                any_delivered = true;
            }
        }
        None => {}
    }
    // Chat próprio e Toast confirmam (ou não) na hora: o lote inteiro vira uma ocorrência no canal.
    if let Some(surface) = plan
        .surface
        .filter(|&surface| surface != Surface::SelfChat || self_chat_attempted)
    {
        registrar_entrega_com(
            &mut lock(),
            canal_da_superficie(surface),
            resultado_de(any_delivered),
            contem_dado_pessoal,
            vence_ms,
        );
    }
    if summary_delivered || !delivered_meetings.is_empty() {
        let day = day_string(now_ms, ZONE);
        let mut guard = lock();
        if commit_vigia_delivery(&mut guard, &day, summary_delivered, &delivered_meetings) {
            persist(&guard);
        }
    }

    if any_delivered {
        politica::with_policy_mut(|policy| record_vigia_delivered(policy, plan, now_ms));
        crate::log::line(format!(
            "vigia: entregue resumo={} alertas={} desligados={} antes={} depois={}",
            u8::from(summary_delivered),
            plan.alerts,
            plan.disabled,
            delivered_meetings.len(),
            plan.afters.len()
        ));
    } else if !desktop_pr_delivered && plan.desktop_pr_plan.is_none() {
        crate::log::line("vigia: entrega não confirmada");
    }
    any_delivered || desktop_pr_delivered
}

/// Entrega do "Enviar o resumo agora" (clique manual do dono no Hub): escolhe uma única superfície,
/// sem marcar o dia automático como feito e sem bloquear por silêncio automático do sistema.
pub(crate) async fn deliver_vigia_summary_now(app: &AppHandle, summary_msg: &str) -> bool {
    let avail = availability_with_os_quiet(app, false);
    let situacao = situacao_atual(SystemClock.now_ms());
    match pick_vigia_surface(avail, &situacao, true) {
        Some(Surface::SelfChat) => crate::chat_proprio::notify_text(summary_msg).await,
        Some(Surface::Island) => emit_island(
            app,
            IslandNotice {
                waiting: 0,
                others: 1,
                source: IslandNoticeSource::Vigia,
                delivery_id: None,
                routine_name: None,
                routine_failure: None,
            },
        ),
        Some(Surface::Toast) => {
            let (title, msg) = crate::vigia::toast_text(true, 0, 0, 0);
            emit_toast_page(app, title, msg, "vigia")
        }
        None => false,
    }
}

/// Aviso da ilha para uma rotina: só o nome e se concluiu ou falhou, sem a prévia do resumo.
/// `quantidade` > 1 quando um lote de avisos retidos sai junto (sem nome, a ilha conta).
pub fn build_routine_island_notice(
    routine_name: &str,
    is_failure: bool,
    quantidade: usize,
) -> IslandNotice {
    let clean_name = crate::mochi::sanitize::sanitize_external_text(routine_name, 60);
    IslandNotice {
        waiting: 0,
        others: quantidade.max(1),
        source: IslandNoticeSource::Routine,
        delivery_id: None,
        routine_name: (!clean_name.is_empty()).then_some(clean_name),
        routine_failure: Some(is_failure),
    }
}

/// Superfície de um aviso de rotina. Com silêncio do app em vigor, só o chat próprio segue (toast e
/// ilha ficam de fora); sem silêncio vale a escolha de `pick_routine_surface`.
pub(crate) fn superficie_de_rotina(aberto: bool, escolhida: Option<Surface>) -> Option<Surface> {
    match escolhida {
        Some(Surface::SelfChat) => Some(Surface::SelfChat),
        outra if aberto => outra,
        _ => None,
    }
}

/// Até este número de avisos retidos, cada um sai sozinho com o texto inteiro.
const LOTE_UM_A_UM: usize = 3;

/// Texto de um lote acima de `LOTE_UM_A_UM`: quantas rotinas terminaram e a situação de cada uma
/// (até três nomes). Não promete o resumo: a página Rotinas mostra só a última execução.
fn montar_lote_de_rotinas(held: &[HeldRoutineNotice]) -> String {
    let nomes: Vec<String> = held
        .iter()
        .take(3)
        .map(|h| {
            let situacao = if h.is_failure { "falhou" } else { "concluída" };
            format!("{} ({situacao})", h.routine_name)
        })
        .collect();
    let mais = held.len().saturating_sub(3);
    let resto = if mais > 0 {
        format!(" e mais {mais}")
    } else {
        String::new()
    };
    format!(
        "{} rotinas terminaram durante o silêncio: {}{}.",
        held.len(),
        nomes.join(", "),
        resto
    )
}

/// Agrupa o que sai junto: até `LOTE_UM_A_UM` avisos, um grupo por aviso; mais que isso, um grupo só.
fn grupos_do_lote(held: Vec<HeldRoutineNotice>) -> Vec<Vec<HeldRoutineNotice>> {
    if held.len() <= LOTE_UM_A_UM {
        held.into_iter().map(|h| vec![h]).collect()
    } else {
        vec![held]
    }
}

/// Tenta cada grupo na ordem. Quem não sai volta para a fila, na ordem original, com o texto inteiro.
async fn liberar_grupos<F, Fut>(
    grupos: Vec<Vec<HeldRoutineNotice>>,
    mut tentar: F,
) -> (usize, Vec<HeldRoutineNotice>)
where
    F: FnMut(Vec<HeldRoutineNotice>) -> Fut,
    Fut: std::future::Future<Output = Result<(), Vec<HeldRoutineNotice>>>,
{
    let mut entregues = 0;
    let mut voltar = Vec::new();
    for grupo in grupos {
        match tentar(grupo).await {
            Ok(()) => entregues += 1,
            Err(sobra) => voltar.extend(sobra),
        }
    }
    (entregues, voltar)
}

/// Decisão da política local (`AlertType::Rotina`) antes de entregar um aviso de rotina.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RoutinePolicyDecision {
    Allow,
    Snoozed,
    Suppressed,
}

/// Avalia silêncio, recuo, pausa automática e adiamento em `PolicyState` para `AlertType::Rotina`.
/// Registra `Outcome::Pulou` sempre que a entrega for bloqueada pela política.
pub fn evaluate_routine_delivery(
    policy: &mut PolicyState,
    routine_name: &str,
    now_ms: i64,
    zone: &str,
) -> RoutinePolicyDecision {
    let target = (!routine_name.trim().is_empty()).then_some(routine_name.trim());
    let decision = policy.check_delivery(AlertType::Rotina, target, now_ms, zone);
    if decision.allowed {
        RoutinePolicyDecision::Allow
    } else {
        policy.record(AlertType::Rotina, target, Outcome::Pulou, now_ms);
        if decision.muted {
            RoutinePolicyDecision::Suppressed
        } else {
            RoutinePolicyDecision::Snoozed
        }
    }
}

/// Registra entrega confirmada de rotina em `PolicyState`: `Outcome::Mostrou` em superfícies
/// desktop interativas (`Island` ou `Toast`) e `record_passive_shown` em `SelfChat`.
pub fn record_routine_delivered(
    policy: &mut PolicyState,
    routine_name: &str,
    surface: Surface,
    now_ms: i64,
) {
    let target = (!routine_name.trim().is_empty()).then_some(routine_name.trim());
    if surface.is_interactive_desktop() {
        policy.record(AlertType::Rotina, target, Outcome::Mostrou, now_ms);
    } else {
        policy.record_passive_shown(AlertType::Rotina, target, now_ms);
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum RoutineAttempt {
    Delivered,
    Deferred,
    Suppressed,
}

/// Tenta entregar um aviso de rotina agora, sem reter nada. Respeita `PolicyState` (`AlertType::Rotina`),
/// registra `Outcome::Mostrou`/`Outcome::Pulou` (e passivo no `SelfChat`), e com silêncio em vigor
/// só permite o chat próprio (nunca toast nem ilha durante o silêncio).
async fn tentar_entregar_rotina(
    app: &AppHandle,
    routine_name: &str,
    msg: &str,
    is_failure: bool,
    quantidade: usize,
) -> RoutineAttempt {
    if crate::proativo::pausa_global_ativa() || msg.trim().is_empty() {
        return RoutineAttempt::Deferred;
    }
    let now_ms = SystemClock.now_ms();
    let policy_decision = politica::with_policy_mut(|policy| {
        evaluate_routine_delivery(policy, routine_name, now_ms, ZONE)
    });
    match policy_decision {
        RoutinePolicyDecision::Suppressed => return RoutineAttempt::Suppressed,
        RoutinePolicyDecision::Snoozed => return RoutineAttempt::Deferred,
        RoutinePolicyDecision::Allow => {}
    }

    let routine_target = (!routine_name.trim().is_empty()).then(|| routine_name.trim().to_string());
    let toast_targets = vec![(AlertType::Rotina, routine_target.clone())];
    let aberto = silencio::aberto_no_app(now_ms);
    let avail = availability(app);
    let situacao = situacao_atual(now_ms);
    // Resumo traz conteúdo de tela ou de conversa; falha traz só o motivo (mesma regra do pró-ativo).
    let contem_dado_pessoal = !is_failure;
    let desktop_permitido = !avail.os_quiet
        && !situacao.fora_do_pc
        && !(contem_dado_pessoal && (situacao.compartilhando_tela || situacao.tela_bloqueada));
    let ilha = || {
        let delivery_id = lock().register_pending_island(PendingDeliveryKind::Routine {
            target_hash: routine_target.clone(),
            now_ms,
        });
        let mut notice = build_routine_island_notice(routine_name, is_failure, quantidade);
        notice.delivery_id = Some(delivery_id.clone());
        if emit_island(app, notice) {
            true
        } else {
            confirm_island_delivery(app, &delivery_id, IslandAckOutcome::Suppressed);
            false
        }
    };
    let toast = || {
        let ok = emit_toast_page_with_targets(
            app,
            crate::i18n::t("Lumen notice"),
            msg.to_string(),
            "rotinas",
            toast_targets.clone(),
        );
        if ok {
            politica::with_policy_mut(|policy| {
                record_routine_delivered(policy, routine_name, Surface::Toast, now_ms);
            });
        }
        ok
    };
    let escolhida = pick_routine_surface(avail, &situacao, contem_dado_pessoal);
    let delivered = match superficie_de_rotina(aberto, escolhida) {
        Some(Surface::SelfChat) => {
            if crate::chat_proprio::notify_text(msg).await {
                politica::with_policy_mut(|policy| {
                    record_routine_delivered(policy, routine_name, Surface::SelfChat, now_ms);
                });
                return RoutineAttempt::Delivered;
            }
            // Com silêncio em vigor, o chat próprio é a única superfície: se falhou, não há fallback.
            if !aberto {
                return RoutineAttempt::Deferred;
            }
            (desktop_permitido && avail.toast_available && toast())
                || (desktop_permitido && avail.island_available && ilha())
        }
        Some(Surface::Toast) => toast() || (desktop_permitido && avail.island_available && ilha()),
        Some(Surface::Island) => ilha(),
        None => false,
    };
    if delivered {
        RoutineAttempt::Delivered
    } else {
        RoutineAttempt::Deferred
    }
}

/// Entrega um aviso efêmero de rotina (resumo ou falha). Se não couber agora, retém em memória com o
/// texto inteiro (nunca vai ao disco nem a log) e sai no próximo silêncio aberto. Avisos suprimidos
/// pela política (`Mute`, `Backoff`, `AutoPause`) são descartados sem reter.
async fn deliver_routine_text(
    app: &AppHandle,
    routine_name: &str,
    msg: &str,
    is_failure: bool,
) -> bool {
    match tentar_entregar_rotina(app, routine_name, msg, is_failure, 1).await {
        RoutineAttempt::Delivered => return true,
        RoutineAttempt::Suppressed => return false,
        RoutineAttempt::Deferred => {}
    }
    if !crate::proativo::pausa_global_ativa() {
        lock().hold_routine_notice(HeldRoutineNotice {
            routine_name: routine_name.to_string(),
            msg: msg.to_string(),
            is_failure,
            created_at_ms: SystemClock.now_ms(),
        });
    }
    false
}

/// Notifica o dono quando uma rotina em segundo plano falha, evitando que falhas fiquem silenciosas.
pub(crate) async fn deliver_routine_failure(
    app: &AppHandle,
    routine_name: &str,
    msg: &str,
) -> bool {
    deliver_routine_text(app, routine_name, msg, true).await
}

/// Entrega de forma efêmera os resumos higienizados de leitura produzidos por uma rotina concluída
/// em segundo plano (nunca persiste o conteúdo em disco nem em logs).
pub(crate) async fn deliver_routine_summary(
    app: &AppHandle,
    routine_name: &str,
    msg: &str,
) -> bool {
    deliver_routine_text(app, routine_name, msg, false).await
}

/// Pode liberar os avisos de rotina retidos agora? Não com pausa global nem com silêncio em vigor.
pub(crate) fn pode_liberar_retidos_de_rotina(pausa_global: bool, silencio_aberto: bool) -> bool {
    !pausa_global && silencio_aberto
}

/// Libera os avisos de rotina retidos quando o silêncio do app termina. Chamado pelo ciclo do
/// pró-ativo, pelo foco da ilha e ao abrir Rotinas: nunca fura o silêncio nem a pausa. Até
/// `LOTE_UM_A_UM` avisos saem um por um; mais que isso, um aviso só com nome e situação de cada rotina.
pub(crate) async fn flush_held_routine_notices(app: &AppHandle) -> usize {
    registrar_app(app);
    let now_ms = SystemClock.now_ms();
    if !pode_liberar_retidos_de_rotina(
        crate::proativo::pausa_global_ativa(),
        silencio::aberto_no_app(now_ms),
    ) {
        return 0;
    }
    let grupos = grupos_do_lote(lock().take_held_routine_notices());
    let (entregues, voltar) = liberar_grupos(grupos, |grupo| async move {
        let attempt = match grupo.as_slice() {
            [um] => tentar_entregar_rotina(app, &um.routine_name, &um.msg, um.is_failure, 1).await,
            _ => {
                let falhou_todos = grupo.iter().all(|h| h.is_failure);
                let texto = montar_lote_de_rotinas(&grupo);
                tentar_entregar_rotina(app, "", &texto, falhou_todos, grupo.len()).await
            }
        };
        match attempt {
            RoutineAttempt::Delivered => Ok(()),
            // Suprimido pela política: não volta para a fila de retidos.
            RoutineAttempt::Suppressed => Err(Vec::new()),
            RoutineAttempt::Deferred => Err(grupo),
        }
    })
    .await;
    if !voltar.is_empty() && !crate::proativo::pausa_global_ativa() {
        let mut l = lock();
        for aviso in voltar {
            l.hold_routine_notice(aviso);
        }
    }
    entregues
}

// ── Comandos da ilha (deduplicação de bom-dia e compromissos) ─────────────────

fn only_island(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == crate::island::WINDOW_LABEL {
        Ok(())
    } else {
        Err("not from this window".into())
    }
}

/// A ilha pergunta se o resumo/bom-dia já foi entregue neste dia (`aaaa-mm-dd`).
#[tauri::command]
pub fn proativo_briefing_entregue(window: WebviewWindow, day: String) -> Result<bool, String> {
    only_island(&window)?;
    Ok(lock().briefing_delivered(day.trim()))
}

/// A ilha registra que mostrou o bom-dia neste dia (`aaaa-mm-dd`).
#[tauri::command]
pub fn proativo_marcar_briefing(window: WebviewWindow, day: String) -> Result<(), String> {
    only_island(&window)?;
    let mut guard = lock();
    if guard.mark_briefing(day.trim()) {
        persist(&guard);
    }
    Ok(())
}

/// A ilha pergunta se este compromisso já recebeu aviso (30 min no vigia ou 10 min na ilha).
#[tauri::command]
pub fn proativo_compromisso_entregue(
    window: WebviewWindow,
    event_id: String,
) -> Result<bool, String> {
    only_island(&window)?;
    let key = hash_id("ev", event_id.trim());
    Ok(lock().meeting_delivered(&key))
}

/// A ilha registra que avisou este compromisso (guarda apenas o hash opaco `ev-…`).
#[tauri::command]
pub fn proativo_marcar_compromisso(window: WebviewWindow, event_id: String) -> Result<(), String> {
    only_island(&window)?;
    let trimmed = event_id.trim();
    if trimmed.is_empty() {
        return Ok(());
    }
    let key = hash_id("ev", trimmed);
    let mut guard = lock();
    if guard.mark_meeting_key(&key) {
        persist(&guard);
    }
    Ok(())
}

/// A ilha confirma se um aviso `proativo-aviso` foi exibido na tela (`"displayed"`), silenciado
/// (`"muted"`) ou suprimido (`"suppressed"`). Na supressão, o broker tenta a próxima superfície
/// elegível; `Outcome::Mostrou` e deduplicação do Vigia só gravam após confirmação.
#[tauri::command]
pub fn proativo_confirmar_entrega(
    app: AppHandle,
    window: WebviewWindow,
    delivery_id: String,
    status: String,
) -> Result<(), String> {
    only_island(&window)?;
    registrar_app(&app);
    let outcome = match status.trim() {
        "displayed" => IslandAckOutcome::Displayed,
        "muted" => IslandAckOutcome::Muted,
        _ => IslandAckOutcome::Suppressed,
    };
    confirm_island_delivery(&app, delivery_id.trim(), outcome);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agenda::plano::QUIET;
    use crate::proativo::dose::tests::{FakeClock, ZONE as TZ};
    use crate::proativo::dose::Clock;
    use crate::proativo::estado::State as ProativoState;
    use crate::proativo::missao::{Missao, Modo, Origem, Passo, Registro as RegistroMissao};
    use crate::proativo::motor::{self as proativo_motor, Env as ProativoEnv};
    use crate::vigia::estado::{Kind as VigiaKind, State as VigiaState, Vigia};
    use crate::vigia::motor::{self as vigia_motor, Env as VigiaEnv, Evento, Fontes, Reading};
    use crate::whatsapp::resposta::Status;
    use crate::whatsapp::store::{Store, StoredMessage};

    struct FakeFontes {
        readings: BTreeMap<String, Reading>,
        events: Vec<Evento>,
    }

    impl Fontes for FakeFontes {
        fn reading(&self, vigia: &Vigia) -> Reading {
            self.readings
                .get(&vigia.id)
                .cloned()
                .unwrap_or(Reading::Failed)
        }
        fn events(&self) -> Vec<Evento> {
            self.events.clone()
        }
    }

    fn temp_store(tag: &str) -> Store {
        let dir = std::env::temp_dir().join(format!("lumen-broker-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        Store::open(&dir.join("pessoal.lumen"), [7u8; 32]).unwrap()
    }

    fn msg(id: &str, from_me: bool, text: &str, ts: i64) -> StoredMessage {
        StoredMessage {
            id: id.into(),
            sender: String::new(),
            sender_name: String::new(),
            text: text.into(),
            ts,
            from_me,
            media: String::new(),
        }
    }

    fn pend(key: &str, what: What, who: &str, at_ms: i64, start_ms: i64) -> Pend {
        Pend {
            key: key.into(),
            what,
            who: who.into(),
            at_ms,
            start_ms,
        }
    }

    #[test]
    fn shared_doser_enforces_one_two_hour_window_and_quiet_hours_across_proativo_and_vigia() {
        let clock = FakeClock::at(2026, 12, 7, 9, 0);
        let mut broker = BrokerState::default();

        // 1) proativo releases a non-urgent promise at 09:00 -> opens & consumes the 2h group window.
        let mut store = temp_store("shared-doser");
        store.upsert(
            "5500000000001@s.whatsapp.net",
            "Ana Sintetica",
            vec![msg(
                "m1",
                true,
                "te envio o contrato hoje",
                clock.now_ms() - 60_000,
            )],
        );
        let mut p_state = ProativoState::default();
        let p_out = proativo_motor::tick_with_policy(
            &store,
            &mut p_state,
            &mut broker.doser,
            &ProativoEnv {
                now_ms: clock.now_ms(),
                zone: TZ,
                quota: Status::Ok,
                proposals: None,
                auto_paused: false,
                email_snapshot: None,
                tasks: &[],
                manual_runs: &[],
            },
            |_, _, _| false,
        );
        assert_eq!(p_out.group.len(), 1, "proativo consumes the 09:00 window");

        // 2) 30 min later (09:30), vigia has a non-urgent watcher alert: held back by the SAME doser!
        clock.advance_min(30);
        let mut v_state = VigiaState::default();
        v_state.vigias.push(Vigia {
            id: "vg-1".into(),
            kind: VigiaKind::Quota,
            interval_min: 15,
            enabled: true,
            ..Vigia::default()
        });
        let mut readings = BTreeMap::new();
        readings.insert("vg-1".into(), Reading::Quota(Some(10.0)));
        let fontes = FakeFontes {
            readings,
            events: Vec::new(),
        };
        let v_held = vigia_motor::tick(
            &mut v_state,
            &mut broker.doser,
            &VigiaEnv {
                now_ms: clock.now_ms(),
                zone: TZ,
                quiet: QUIET,
            },
            &fontes,
        );
        assert!(
            v_held.released.is_empty(),
            "vigia non-urgent alert waits for the shared 2h window"
        );
        assert_eq!(v_state.pending.len(), 1);

        // 3) At 10:59 (1h59m after 09:00), still held.
        clock.advance_min(89);
        let v_still_held = vigia_motor::tick(
            &mut v_state,
            &mut broker.doser,
            &VigiaEnv {
                now_ms: clock.now_ms(),
                zone: TZ,
                quiet: QUIET,
            },
            &fontes,
        );
        assert!(v_still_held.released.is_empty());

        // 4) At 11:00 (2h after 09:00), vigia releases its queued alert.
        clock.advance_min(1);
        let v_released = vigia_motor::tick(
            &mut v_state,
            &mut broker.doser,
            &VigiaEnv {
                now_ms: clock.now_ms(),
                zone: TZ,
                quiet: QUIET,
            },
            &fontes,
        );
        assert_eq!(v_released.released.len(), 1);
        assert_eq!(v_released.released[0].what, What::Alert);

        // 5) Quiet hours (22:30): neither proativo nor vigia releases anything through the shared doser.
        let night = FakeClock::at(2026, 12, 7, 22, 30);
        let mut quiet_v_state = VigiaState {
            summary_on: true,
            ..VigiaState::default()
        };
        let v_night = vigia_motor::tick(
            &mut quiet_v_state,
            &mut broker.doser,
            &VigiaEnv {
                now_ms: night.now_ms(),
                zone: TZ,
                quiet: QUIET,
            },
            &FakeFontes {
                readings: BTreeMap::new(),
                events: Vec::new(),
            },
        );
        assert!(v_night.released.is_empty());
    }

    #[test]
    fn active_fala_caladas_blocks_island_toast_and_self_chat_for_muted_category() {
        let clock = FakeClock::at(2026, 12, 10, 10, 0);
        let now = clock.now_ms();
        let mut caladas = BTreeMap::new();
        caladas.insert("conversa".into(), now + 7 * 86_400_000);
        caladas.insert("compromisso".into(), now + 7 * 86_400_000);

        // Test across all surface availability combinations (Island, SelfChat, Toast).
        for avail in [
            SurfaceAvailability {
                island_available: true,
                toast_available: true,
                self_chat_enabled: true,
                os_quiet: false,
            },
            SurfaceAvailability {
                island_available: false,
                toast_available: true,
                self_chat_enabled: true,
                os_quiet: false,
            },
            SurfaceAvailability {
                island_available: false,
                toast_available: true,
                self_chat_enabled: false,
                os_quiet: false,
            },
        ] {
            // Muted "conversa" blocks waiting-only proativo alert on every surface.
            let p = plan_proativo(2, 0, &caladas, now, avail);
            assert!(p.is_empty(), "muted conversa must block {avail:?}");

            // Non-muted "others" still passes, with waiting stripped to 0.
            let p_mixed = plan_proativo(2, 1, &caladas, now, avail);
            assert_eq!(p_mixed.waiting, 0);
            assert_eq!(p_mixed.others, 1);
            assert!(p_mixed.surface.is_some());

            // Muted "compromisso" blocks Before meeting alert on every surface.
            let broker = BrokerState::default();
            let policy = PolicyState::default();
            let v = plan_vigia(
                &broker,
                &policy,
                &[pend("b1", What::Before, "ev-1", now, now + 1_800_000)],
                &caladas,
                now,
                TZ,
                avail,
            );
            assert!(v.is_empty(), "muted compromisso must block {avail:?}");
            assert!(!broker.meeting_delivered("ev-1"));
        }

        // Once the 7-day mute expires, alerts flow again.
        let after_mute = now + 7 * 86_400_000 + 1;
        let avail = SurfaceAvailability {
            island_available: true,
            toast_available: true,
            self_chat_enabled: false,
            os_quiet: false,
        };
        let p_after = plan_proativo(1, 0, &caladas, after_mute, avail);
        assert_eq!(p_after.surface, Some(Surface::Island));
        assert_eq!(p_after.waiting, 1);

        let broker = BrokerState::default();
        let policy = PolicyState::default();
        let v_after = plan_vigia(
            &broker,
            &policy,
            &[pend(
                "b1",
                What::Before,
                "ev-1",
                after_mute,
                after_mute + 1_800_000,
            )],
            &caladas,
            after_mute,
            TZ,
            avail,
        );
        assert_eq!(v_after.surface, Some(Surface::Island));
        assert_eq!(v_after.befores.len(), 1);
    }

    #[test]
    fn broker_deduplicates_multi_surface_fanout_to_a_single_surface() {
        let now = FakeClock::at(2026, 12, 10, 8, 0).now_ms();
        let empty = BTreeMap::new();

        // All 3 surfaces available: proativo picks Island only; vigia picks SelfChat only.
        let all = SurfaceAvailability {
            island_available: true,
            toast_available: true,
            self_chat_enabled: true,
            os_quiet: false,
        };
        assert_eq!(
            plan_proativo(1, 0, &empty, now, all).surface,
            Some(Surface::Island)
        );
        let broker = BrokerState::default();
        let policy = PolicyState::default();
        let v_all = plan_vigia(
            &broker,
            &policy,
            &[pend("s1", What::Summary, "resumo", now, 0)],
            &empty,
            now,
            TZ,
            all,
        );
        assert_eq!(v_all.surface, Some(Surface::SelfChat));

        // Self-chat off, Island + Toast on: vigia picks Island only (no Toast duplicate).
        let no_chat = SurfaceAvailability {
            island_available: true,
            toast_available: true,
            self_chat_enabled: false,
            os_quiet: false,
        };
        let broker2 = BrokerState::default();
        let v_island = plan_vigia(
            &broker2,
            &policy,
            &[pend("s1", What::Summary, "resumo", now, 0)],
            &empty,
            now,
            TZ,
            no_chat,
        );
        assert_eq!(v_island.surface, Some(Surface::Island));

        // Only Toast available: falls back cleanly to Toast.
        let only_toast = SurfaceAvailability {
            island_available: false,
            toast_available: true,
            self_chat_enabled: false,
            os_quiet: false,
        };
        assert_eq!(
            plan_proativo(1, 0, &empty, now, only_toast).surface,
            Some(Surface::Toast)
        );
        let broker3 = BrokerState::default();
        let v_toast = plan_vigia(
            &broker3,
            &policy,
            &[pend("s1", What::Summary, "resumo", now, 0)],
            &empty,
            now,
            TZ,
            only_toast,
        );
        assert_eq!(v_toast.surface, Some(Surface::Toast));
    }

    #[test]
    fn daily_briefing_and_meeting_deliveries_are_tracked_only_after_confirmation() {
        let now = FakeClock::at(2026, 12, 10, 8, 0).now_ms();
        let day = day_string(now, TZ);
        let empty = BTreeMap::new();
        let avail = SurfaceAvailability {
            island_available: true,
            toast_available: true,
            self_chat_enabled: true,
            os_quiet: false,
        };

        // 1) Planning alone NEVER marks briefing or meeting as delivered (e.g. Wi-Fi offline fails send).
        let mut broker = BrokerState::default();
        let policy = PolicyState::default();
        let first = plan_vigia(
            &broker,
            &policy,
            &[pend("s1", What::Summary, "resumo", now, 0)],
            &empty,
            now,
            TZ,
            avail,
        );
        assert!(first.deliver_summary);
        assert!(
            !broker.briefing_delivered(&day),
            "planejar sem confirmar envio não grava entrega"
        );

        // Retry still plans the summary while delivery was not confirmed.
        let retry = plan_vigia(
            &broker,
            &policy,
            &[pend("s1", What::Summary, "resumo", now + 60_000, 0)],
            &empty,
            now + 60_000,
            TZ,
            avail,
        );
        assert!(retry.deliver_summary);

        // 2) Confirming delivery records today so Falas.checkBomDia and subsequent ticks skip it.
        assert!(commit_vigia_delivery(&mut broker, &day, true, &[]));
        assert!(broker.briefing_delivered(&day));

        // Second summary on the same day is suppressed.
        let second = plan_vigia(
            &broker,
            &policy,
            &[pend("s2", What::Summary, "resumo", now + 120_000, 0)],
            &empty,
            now + 120_000,
            TZ,
            avail,
        );
        assert!(second.is_empty());

        // 3) Meeting delivered by vigia (30 min before) is marked only after confirmation.
        let ev_key = hash_id("ev", "google-evt-42");
        let m1 = plan_vigia(
            &broker,
            &policy,
            &[pend("b1", What::Before, &ev_key, now, now + 1_800_000)],
            &empty,
            now,
            TZ,
            avail,
        );
        assert_eq!(m1.befores.len(), 1);
        assert!(!broker.meeting_delivered(&ev_key));

        assert!(commit_vigia_delivery(
            &mut broker,
            &day,
            false,
            std::slice::from_ref(&ev_key),
        ));
        assert!(broker.meeting_delivered(&ev_key));

        // Repeating the same meeting key is suppressed.
        let m2 = plan_vigia(
            &broker,
            &policy,
            &[pend(
                "b2",
                What::Before,
                &ev_key,
                now + 60_000,
                now + 1_800_000,
            )],
            &empty,
            now + 60_000,
            TZ,
            avail,
        );
        assert!(m2.is_empty());

        // Persistence round-trip keeps only date and opaque hashes.
        let dir = std::env::temp_dir().join(format!("lumen-broker-io-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        assert!(save_to(&dir, &broker));
        let loaded = load_from(&dir);
        assert!(loaded.briefing_delivered(&day));
        assert!(loaded.meeting_delivered(&ev_key));
        let raw = std::fs::read_to_string(dir.join(FILE_NAME)).unwrap();
        assert!(!raw.contains("google-evt-42"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn hidden_or_fullscreen_island_falls_back_to_self_chat_and_toast() {
        assert!(island_is_available(true, false, false));
        assert!(!island_is_available(false, false, false));
        assert!(!island_is_available(true, true, false));
        assert!(!island_is_available(true, false, true));

        // Island hidden by fullscreen: proativo falls back to SelfChat, then Toast.
        let avail_fullscreen_with_chat = SurfaceAvailability {
            island_available: island_is_available(true, false, true),
            toast_available: true,
            self_chat_enabled: true,
            os_quiet: false,
        };
        assert_eq!(
            pick_proativo_surface(
                avail_fullscreen_with_chat,
                &canais::Situacao::default(),
                false
            ),
            Some(Surface::SelfChat)
        );

        let avail_fullscreen_no_chat = SurfaceAvailability {
            island_available: island_is_available(true, false, true),
            toast_available: true,
            self_chat_enabled: false,
            os_quiet: false,
        };
        assert_eq!(
            pick_proativo_surface(
                avail_fullscreen_no_chat,
                &canais::Situacao::default(),
                false
            ),
            Some(Surface::Toast)
        );
        assert_eq!(
            pick_vigia_surface(
                avail_fullscreen_no_chat,
                &canais::Situacao::default(),
                false
            ),
            Some(Surface::Toast)
        );
    }

    #[test]
    fn direct_surface_enforces_pause_quiet_hours_and_single_surface() {
        let both = SurfaceAvailability {
            island_available: true,
            toast_available: true,
            self_chat_enabled: true,
            os_quiet: false,
        };
        // Normal: Island only (never Toast at the same time).
        assert_eq!(
            pick_direct_surface(both, false, false),
            Some(Surface::Island)
        );
        // Paused or quiet hours: suppressed completely.
        assert_eq!(pick_direct_surface(both, true, false), None);
        assert_eq!(pick_direct_surface(both, false, true), None);
        assert_eq!(pick_direct_surface(both, true, true), None);

        // Island hidden/fullscreen: falls back to Toast.
        let hidden = SurfaceAvailability {
            island_available: false,
            toast_available: true,
            self_chat_enabled: true,
            os_quiet: false,
        };
        assert_eq!(
            pick_direct_surface(hidden, false, false),
            Some(Surface::Toast)
        );
        assert_eq!(pick_direct_surface(hidden, false, true), None);
    }

    #[test]
    fn blocked_proativo_non_urgent_item_does_not_delay_subsequent_vigia_notice() {
        let clock = FakeClock::at(2026, 12, 7, 9, 0);
        let mut broker = BrokerState::default();
        let mut policy = PolicyState::default();
        policy.record(AlertType::Promise, None, Outcome::Calou, clock.now_ms());

        // 1) proativo has a non-urgent promise at 09:00, but PolicyState mutes Promise.
        let mut store = temp_store("blocked-no-cooldown");
        store.upsert(
            "5500000000001@s.whatsapp.net",
            "Ana Sintetica",
            vec![msg(
                "m1",
                true,
                "te envio o contrato hoje",
                clock.now_ms() - 60_000,
            )],
        );
        let mut p_state = ProativoState::default();
        let p_out = proativo_motor::tick_with_policy(
            &store,
            &mut p_state,
            &mut broker.doser,
            &ProativoEnv {
                now_ms: clock.now_ms(),
                zone: TZ,
                quota: Status::Ok,
                proposals: None,
                auto_paused: false,
                email_snapshot: None,
                tasks: &[],
                manual_runs: &[],
            },
            |alert_type, target, now| policy.is_blocked(alert_type, target, now),
        );
        assert_eq!(p_out.count(), 0);
        assert_eq!(p_out.blocked.len(), 1);

        // 2) 5 min later (09:05), vigia has an unblocked non-urgent alert: must release IMMEDIATELY
        //    because the blocked proativo item never mutated the shared Doser's last_group_ms.
        clock.advance_min(5);
        let mut v_state = VigiaState::default();
        v_state.vigias.push(Vigia {
            id: "vg-1".into(),
            kind: VigiaKind::Quota,
            interval_min: 15,
            enabled: true,
            ..Vigia::default()
        });
        let mut readings = BTreeMap::new();
        readings.insert("vg-1".into(), Reading::Quota(Some(10.0)));
        let fontes = FakeFontes {
            readings,
            events: Vec::new(),
        };
        let v_out = vigia_motor::tick(
            &mut v_state,
            &mut broker.doser,
            &VigiaEnv {
                now_ms: clock.now_ms(),
                zone: TZ,
                quiet: QUIET,
            },
            &fontes,
        );
        assert_eq!(
            v_out.released.len(),
            1,
            "unblocked vigia alert must not wait 2 hours after a blocked proativo item"
        );
        assert_eq!(v_out.released[0].what, What::Alert);
    }

    #[test]
    fn bom_dia_mute_blocks_vigia_summary_without_marking_day_and_records_pulou() {
        let now = FakeClock::at(2026, 12, 10, 8, 0).now_ms();
        let day = day_string(now, TZ);
        let mut caladas = BTreeMap::new();
        caladas.insert("bomDia".into(), now + 7 * 86_400_000);

        for avail in [
            SurfaceAvailability {
                island_available: true,
                toast_available: true,
                self_chat_enabled: true,
                os_quiet: false,
            },
            SurfaceAvailability {
                island_available: true,
                toast_available: false,
                self_chat_enabled: false,
                os_quiet: false,
            },
            SurfaceAvailability {
                island_available: false,
                toast_available: true,
                self_chat_enabled: false,
                os_quiet: false,
            },
        ] {
            let broker = BrokerState::default();
            let mut policy = PolicyState::default();
            let plan = plan_vigia(
                &broker,
                &policy,
                &[pend("s1", What::Summary, "resumo", now, 0)],
                &caladas,
                now,
                TZ,
                avail,
            );
            assert!(plan.is_empty(), "bomDia mute must block {avail:?}");
            assert!(!plan.deliver_summary);
            assert!(
                !broker.briefing_delivered(&day),
                "briefing_day must stay unchanged when muted"
            );
            record_vigia_skipped(&mut policy, &plan, now);
            assert!(policy.entries.is_empty());
            assert_eq!(policy.skip_counts.get(&AlertType::Resumo).copied(), Some(1));
            assert_eq!(
                policy
                    .outcome_summary_7d(now, TZ)
                    .by_type
                    .get(&AlertType::Resumo)
                    .map(|c| c.pulou),
                Some(1)
            );
        }
    }

    #[test]
    fn policy_auto_pause_mute_and_backoff_block_vigia_on_every_surface() {
        let now = FakeClock::at(2026, 12, 10, 9, 0).now_ms();
        let day = day_string(now, TZ);
        let empty = BTreeMap::new();
        let ev_key = hash_id("ev", "evt-policy-1");
        let released = vec![
            pend("s1", What::Summary, "resumo", now, 0),
            pend("b1", What::Before, &ev_key, now, now + 1_800_000),
            pend("a1", What::Alert, "vg-ci-1", now, 0),
        ];

        // 1) Active AutoPause blocks Summary, Before, and Alert on Island, Toast, and SelfChat.
        let mut paused_policy = PolicyState::default();
        for d in 0..politica::AUTO_PAUSE_DAYS {
            paused_policy.record(
                AlertType::Vigia,
                Some("vg-ci-1"),
                Outcome::Mostrou,
                now - ((politica::AUTO_PAUSE_DAYS - d) as i64) * politica::DAY_MS,
            );
        }
        assert!(paused_policy.evaluate_auto_pause(now, TZ));
        assert!(paused_policy.is_auto_paused(now));

        for avail in [
            SurfaceAvailability {
                island_available: true,
                toast_available: true,
                self_chat_enabled: true,
                os_quiet: false,
            },
            SurfaceAvailability {
                island_available: true,
                toast_available: true,
                self_chat_enabled: false,
                os_quiet: false,
            },
            SurfaceAvailability {
                island_available: false,
                toast_available: true,
                self_chat_enabled: false,
                os_quiet: false,
            },
        ] {
            let broker = BrokerState::default();
            let mut policy = paused_policy.clone();
            let plan = plan_vigia(&broker, &policy, &released, &empty, now, TZ, avail);
            assert!(plan.is_empty(), "AutoPause must block {avail:?}");
            assert!(!broker.briefing_delivered(&day));
            assert!(!broker.meeting_delivered(&ev_key));
            assert_eq!(plan.skipped.len(), 3);
            let before_entries = policy.entries.len();
            record_vigia_skipped(&mut policy, &plan, now);
            assert_eq!(policy.entries.len(), before_entries);
            assert_eq!(policy.outcome_summary_7d(now, TZ).totals.pulou, 3);
        }

        // 2) Type-level Mute blocks only the matching AlertType and lets others pass.
        let mut muted_resumo = PolicyState::default();
        muted_resumo.record(AlertType::Resumo, None, Outcome::Calou, now);
        let broker = BrokerState::default();
        let island_only = SurfaceAvailability {
            island_available: true,
            toast_available: false,
            self_chat_enabled: false,
            os_quiet: false,
        };
        let plan = plan_vigia(
            &broker,
            &muted_resumo,
            &released,
            &empty,
            now,
            TZ,
            island_only,
        );
        assert!(!plan.deliver_summary);
        assert!(!broker.briefing_delivered(&day));
        assert_eq!(plan.alerts, 1);
        assert_eq!(plan.befores.len(), 1);
        assert_eq!(plan.skipped, vec![(AlertType::Resumo, None)]);

        // 3) Backoff on AlertType::Vigia blocks What::Alert while Summary passes.
        let mut backoff_vigia = PolicyState::default();
        for _ in 0..politica::BACKOFF_THRESHOLD {
            backoff_vigia.record(AlertType::Vigia, None, Outcome::Dispensou, now);
        }
        let broker2 = BrokerState::default();
        let plan2 = plan_vigia(
            &broker2,
            &backoff_vigia,
            &released,
            &empty,
            now,
            TZ,
            island_only,
        );
        assert!(plan2.deliver_summary);
        assert_eq!(plan2.alerts, 0);
        assert!(plan2.alert_items.is_empty());
        assert_eq!(
            plan2.skipped,
            vec![(AlertType::Vigia, Some("vg-ci-1".to_string()))]
        );
    }

    #[test]
    fn desktop_delivery_records_mostrou_while_self_chat_and_held_alerts_do_not() {
        let clock = FakeClock::at(2026, 12, 10, 9, 0);
        let now = clock.now_ms();
        let empty = BTreeMap::new();

        // 1) Held alert waiting in state.pending during quiet hours produces zero Mostrou entries.
        let night = FakeClock::at(2026, 12, 10, 23, 0).now_ms();
        let mut broker = BrokerState::default();
        let mut v_state = VigiaState::default();
        v_state.vigias.push(Vigia {
            id: "vg-held".into(),
            kind: VigiaKind::Quota,
            interval_min: 15,
            enabled: true,
            ..Vigia::default()
        });
        let mut readings = BTreeMap::new();
        readings.insert("vg-held".into(), Reading::Quota(Some(10.0)));
        let fontes = FakeFontes {
            readings,
            events: Vec::new(),
        };
        let out = vigia_motor::tick(
            &mut v_state,
            &mut broker.doser,
            &VigiaEnv {
                now_ms: night,
                zone: TZ,
                quiet: QUIET,
            },
            &fontes,
        );
        assert!(out.released.is_empty());
        assert_eq!(v_state.pending.len(), 1);
        let mut policy = PolicyState::default();
        let held_plan = plan_vigia(
            &broker,
            &policy,
            &out.released,
            &empty,
            night,
            TZ,
            SurfaceAvailability {
                island_available: true,
                toast_available: true,
                self_chat_enabled: false,
                os_quiet: false,
            },
        );
        record_vigia_delivered(&mut policy, &held_plan, night);
        assert!(
            policy.entries.is_empty(),
            "held alert must produce zero Mostrou entries"
        );

        // 2) SelfChat delivery over 6 distinct days never records Mostrou or triggers AutoPause.
        let mut self_chat_policy = PolicyState::default();
        let self_chat_avail = SurfaceAvailability {
            island_available: true,
            toast_available: true,
            self_chat_enabled: true,
            os_quiet: false,
        };
        for day_idx in 0..6 {
            let ts = now + day_idx * politica::DAY_MS;
            let b = BrokerState::default();
            let p = plan_vigia(
                &b,
                &self_chat_policy,
                &[pend("a1", What::Alert, "vg-1", ts, 0)],
                &empty,
                ts,
                TZ,
                self_chat_avail,
            );
            assert_eq!(p.surface, Some(Surface::SelfChat));
            record_vigia_delivered(&mut self_chat_policy, &p, ts);
        }
        assert!(self_chat_policy.entries.is_empty());
        assert!(!self_chat_policy.evaluate_auto_pause(now + 6 * politica::DAY_MS, TZ));

        // 3) Island and Toast deliveries record Mostrou once with opaque target hashes.
        for (surface, avail) in [
            (
                Surface::Island,
                SurfaceAvailability {
                    island_available: true,
                    toast_available: true,
                    self_chat_enabled: false,
                    os_quiet: false,
                },
            ),
            (
                Surface::Toast,
                SurfaceAvailability {
                    island_available: false,
                    toast_available: true,
                    self_chat_enabled: false,
                    os_quiet: false,
                },
            ),
        ] {
            let b = BrokerState::default();
            let mut pol = PolicyState::default();
            let p = plan_vigia(
                &b,
                &pol,
                &[
                    pend("s1", What::Summary, "resumo", now, 0),
                    pend("a1", What::Alert, "vg-secret-watcher", now, 0),
                ],
                &empty,
                now,
                TZ,
                avail,
            );
            assert_eq!(p.surface, Some(surface));
            record_vigia_delivered(&mut pol, &p, now);
            assert_eq!(pol.entries.len(), 2);
            assert_eq!(pol.entries[0].alert_type, AlertType::Resumo);
            assert_eq!(pol.entries[0].outcome, Outcome::Mostrou);
            assert_eq!(pol.entries[1].alert_type, AlertType::Vigia);
            assert_eq!(pol.entries[1].outcome, Outcome::Mostrou);
            assert_ne!(
                pol.entries[1].target_hash.as_deref(),
                Some("vg-secret-watcher"),
                "watcher ID must be hashed opaquely"
            );
        }
    }

    #[test]
    fn island_notice_serializes_source_in_camel_case_with_counts() {
        let proativo = IslandNotice {
            waiting: 2,
            others: 1,
            source: IslandNoticeSource::Proativo,
            delivery_id: None,
            routine_name: None,
            routine_failure: None,
        };
        let proativo_json = serde_json::to_value(proativo).unwrap();
        assert_eq!(
            proativo_json,
            serde_json::json!({
                "waiting": 2,
                "others": 1,
                "source": "proativo",
            })
        );

        let vigia = IslandNotice {
            waiting: 0,
            others: 3,
            source: IslandNoticeSource::Vigia,
            delivery_id: Some("dlv-7".into()),
            routine_name: None,
            routine_failure: None,
        };
        let vigia_json = serde_json::to_value(vigia).unwrap();
        assert_eq!(
            vigia_json,
            serde_json::json!({
                "waiting": 0,
                "others": 3,
                "source": "vigia",
                "deliveryId": "dlv-7",
            })
        );
    }

    #[test]
    fn os_quiet_suppresses_desktop_surfaces_preserves_self_chat_and_does_not_mark_state() {
        let now = FakeClock::at(2026, 12, 10, 9, 0).now_ms();
        let day = day_string(now, TZ);
        let empty = BTreeMap::new();
        let ev_key = hash_id("ev", "evt-os-quiet");
        let released = vec![
            pend("s1", What::Summary, "resumo", now, 0),
            pend("b1", What::Before, &ev_key, now, now + 1_800_000),
            pend("a1", What::Alert, "vg-1", now, 0),
        ];

        // 1) OS quiet without SelfChat: Island and Toast are suppressed; briefing_day, meeting_keys, and Mostrou stay untouched.
        let quiet_desktop_only = SurfaceAvailability {
            island_available: true,
            toast_available: true,
            self_chat_enabled: false,
            os_quiet: true,
        };
        assert_eq!(pick_direct_surface(quiet_desktop_only, false, false), None);

        let p_quiet = plan_proativo(2, 1, &empty, now, quiet_desktop_only);
        assert_eq!(p_quiet.surface, None);
        assert!(p_quiet.is_empty());

        let broker = BrokerState::default();
        let mut policy = PolicyState::default();
        let v_quiet = plan_vigia(
            &broker,
            &policy,
            &released,
            &empty,
            now,
            TZ,
            quiet_desktop_only,
        );
        assert_eq!(v_quiet.surface, None);
        assert!(v_quiet.is_empty());
        assert!(!broker.briefing_delivered(&day));
        assert!(!broker.meeting_delivered(&ev_key));
        record_vigia_delivered(&mut policy, &v_quiet, now);
        assert!(
            policy.entries.is_empty(),
            "OS quiet suppression must not record Mostrou"
        );

        // 2) OS quiet with SelfChat enabled: desktop surfaces are skipped, SelfChat stays eligible.
        let quiet_with_self_chat = SurfaceAvailability {
            island_available: true,
            toast_available: true,
            self_chat_enabled: true,
            os_quiet: true,
        };
        assert_eq!(
            pick_direct_surface(quiet_with_self_chat, false, false),
            None
        );

        let p_chat = plan_proativo(1, 0, &empty, now, quiet_with_self_chat);
        assert_eq!(p_chat.surface, Some(Surface::SelfChat));
        assert!(!p_chat.is_empty());

        let v_chat = plan_vigia(
            &broker,
            &policy,
            &released,
            &empty,
            now,
            TZ,
            quiet_with_self_chat,
        );
        assert_eq!(v_chat.surface, Some(Surface::SelfChat));
        assert!(v_chat.deliver_summary);
        assert_eq!(v_chat.befores.len(), 1);
    }

    #[test]
    fn suppressed_island_proativo_falls_back_to_self_chat_then_toast_and_tracks_mostrou_only_on_confirmation(
    ) {
        let clock = FakeClock::at(2026, 12, 10, 10, 0);
        let now = clock.now_ms();
        let plan = ProativoPlan {
            surface: Some(Surface::Island),
            waiting: 1,
            others: 2,
            allow_toast: true,
        };
        let items = vec![
            (AlertType::Waiting, Some("chat-1".to_string())),
            (AlertType::Promise, Some("chat-1".to_string())),
        ];

        // 1) Displayed confirmation records Outcome::Mostrou and requests no fallback.
        let mut broker = BrokerState::default();
        let mut policy = PolicyState::default();
        let id = broker.register_pending_island(PendingDeliveryKind::Proativo {
            plan,
            mostrou_items: items.clone(),
            now_ms: now,
        });
        let (changed, action) = resolve_island_ack(
            &mut broker,
            &mut policy,
            &id,
            IslandAckOutcome::Displayed,
            SurfaceAvailability::default(),
            TZ,
        );
        assert!(!changed);
        assert_eq!(action, FallbackAction::None);
        assert_eq!(policy.entries.len(), 2);
        assert!(policy.entries.iter().all(|e| e.outcome == Outcome::Mostrou));
        // Duplicate ack is idempotent.
        let (_, dup) = resolve_island_ack(
            &mut broker,
            &mut policy,
            &id,
            IslandAckOutcome::Displayed,
            SurfaceAvailability::default(),
            TZ,
        );
        assert_eq!(dup, FallbackAction::None);
        assert_eq!(policy.entries.len(), 2);

        // 2) Suppressed with SelfChat enabled falls back to SelfChat without advancing desktop Mostrou.
        let mut broker = BrokerState::default();
        let mut policy = PolicyState::default();
        let id = broker.register_pending_island(PendingDeliveryKind::Proativo {
            plan,
            mostrou_items: items.clone(),
            now_ms: now,
        });
        let (_, action) = resolve_island_ack(
            &mut broker,
            &mut policy,
            &id,
            IslandAckOutcome::Suppressed,
            SurfaceAvailability {
                island_available: true,
                self_chat_enabled: true,
                toast_available: true,
                os_quiet: false,
            },
            TZ,
        );
        assert_eq!(
            action,
            FallbackAction::ProativoSelfChat {
                waiting: 1,
                others: 2
            }
        );
        assert!(policy.entries.is_empty());

        // 3) Suppressed with SelfChat disabled and Toast available falls back to Toast.
        let mut broker = BrokerState::default();
        let mut policy = PolicyState::default();
        let id = broker.register_pending_island(PendingDeliveryKind::Proativo {
            plan,
            mostrou_items: items.clone(),
            now_ms: now,
        });
        let (_, action) = resolve_island_ack(
            &mut broker,
            &mut policy,
            &id,
            IslandAckOutcome::Suppressed,
            SurfaceAvailability {
                island_available: true,
                self_chat_enabled: false,
                toast_available: true,
                os_quiet: false,
            },
            TZ,
        );
        assert_eq!(
            action,
            FallbackAction::ProativoToast {
                waiting: 1,
                others: 2,
                mostrou_items: items.clone(),
                now_ms: now,
            }
        );
        assert!(
            policy.entries.is_empty(),
            "Mostrou waits until Toast actually succeeds"
        );

        // 4) Suppressed with no fallback surfaces leaves Mostrou empty so auto-pause clock does not advance.
        let mut broker = BrokerState::default();
        let mut policy = PolicyState::default();
        for day_idx in 0..6 {
            let ts = now + day_idx * politica::DAY_MS;
            let id = broker.register_pending_island(PendingDeliveryKind::Proativo {
                plan,
                mostrou_items: items.clone(),
                now_ms: ts,
            });
            let (_, action) = resolve_island_ack(
                &mut broker,
                &mut policy,
                &id,
                IslandAckOutcome::Suppressed,
                SurfaceAvailability {
                    island_available: true,
                    self_chat_enabled: false,
                    toast_available: false,
                    os_quiet: false,
                },
                TZ,
            );
            assert_eq!(action, FallbackAction::None);
        }
        assert!(policy.entries.is_empty());
        assert!(!policy.evaluate_auto_pause(now + 6 * politica::DAY_MS, TZ));

        // 5) Muted never falls back and never records Mostrou.
        let mut broker = BrokerState::default();
        let mut policy = PolicyState::default();
        let id = broker.register_pending_island(PendingDeliveryKind::Proativo {
            plan,
            mostrou_items: items,
            now_ms: now,
        });
        let (_, action) = resolve_island_ack(
            &mut broker,
            &mut policy,
            &id,
            IslandAckOutcome::Muted,
            SurfaceAvailability {
                island_available: true,
                self_chat_enabled: true,
                toast_available: true,
                os_quiet: false,
            },
            TZ,
        );
        assert_eq!(action, FallbackAction::None);
        assert!(policy.entries.is_empty());
    }

    #[test]
    fn vigia_island_ack_persists_dedup_keys_only_after_confirmed_delivery_and_falls_back_to_toast()
    {
        let clock = FakeClock::at(2026, 12, 10, 9, 0);
        let now = clock.now_ms();
        let day = day_string(now, TZ);
        let empty = BTreeMap::new();
        let ev_key = hash_id("ev", "evt-900");
        let released = vec![
            pend("s1", What::Summary, "resumo", now, 0),
            pend("b1", What::Before, &ev_key, now, 0),
        ];
        let island_only = SurfaceAvailability {
            island_available: true,
            self_chat_enabled: false,
            toast_available: false,
            os_quiet: false,
        };

        // 1) Suppressed with no Toast fallback: briefing_day and meeting_keys are NOT persisted,
        //    allowing the next cycle to retry.
        let mut broker = BrokerState::default();
        let mut policy = PolicyState::default();
        let plan = plan_vigia(&broker, &policy, &released, &empty, now, TZ, island_only);
        assert_eq!(plan.surface, Some(Surface::Island));
        let id = broker.register_pending_island(PendingDeliveryKind::Vigia {
            plan: plan.clone(),
            now_ms: now,
        });
        let (changed, action) = resolve_island_ack(
            &mut broker,
            &mut policy,
            &id,
            IslandAckOutcome::Suppressed,
            island_only,
            TZ,
        );
        assert!(!changed);
        assert_eq!(action, FallbackAction::None);
        assert!(!broker.briefing_delivered(&day));
        assert!(!broker.meeting_delivered(&ev_key));
        assert!(policy.entries.is_empty());

        // Retry on next cycle still plans both items.
        let retry_plan = plan_vigia(&broker, &policy, &released, &empty, now, TZ, island_only);
        assert!(retry_plan.deliver_summary);
        assert_eq!(retry_plan.befores.len(), 1);

        // 2) Suppressed with Toast available returns VigiaToast fallback without prematurely persisting.
        let id = broker.register_pending_island(PendingDeliveryKind::Vigia {
            plan: retry_plan,
            now_ms: now,
        });
        let (changed, action) = resolve_island_ack(
            &mut broker,
            &mut policy,
            &id,
            IslandAckOutcome::Suppressed,
            SurfaceAvailability {
                island_available: true,
                self_chat_enabled: false,
                toast_available: true,
                os_quiet: false,
            },
            TZ,
        );
        assert!(!changed);
        assert!(!broker.briefing_delivered(&day));
        assert!(!broker.meeting_delivered(&ev_key));
        match action {
            FallbackAction::VigiaToast {
                plan: fb_plan,
                now_ms: fb_now,
            } => {
                assert_eq!(fb_plan.surface, Some(Surface::Toast));
                assert!(fb_plan.deliver_summary);
                assert_eq!(fb_plan.befores.len(), 1);
                assert_eq!(fb_now, now);
            }
            other => panic!("expected VigiaToast fallback, got {other:?}"),
        }

        // 3) Displayed confirmation persists briefing_day, meeting_keys, and records Mostrou.
        let id = broker.register_pending_island(PendingDeliveryKind::Vigia { plan, now_ms: now });
        let (changed, action) = resolve_island_ack(
            &mut broker,
            &mut policy,
            &id,
            IslandAckOutcome::Displayed,
            island_only,
            TZ,
        );
        assert!(changed);
        assert_eq!(action, FallbackAction::None);
        assert!(broker.briefing_delivered(&day));
        assert!(broker.meeting_delivered(&ev_key));
        assert_eq!(policy.entries.len(), 2);
        assert!(policy.entries.iter().all(|e| e.outcome == Outcome::Mostrou));
    }

    // ── Ligação ao núcleo de canais (AP05b) ────────────────────────────────────

    /// Escolhas anteriores à ligação ao núcleo. Oráculo: a ordem de superfícies não pode mudar.
    fn legado_proativo(avail: SurfaceAvailability) -> Option<Surface> {
        if !avail.os_quiet && avail.island_available {
            Some(Surface::Island)
        } else if avail.self_chat_enabled {
            Some(Surface::SelfChat)
        } else if !avail.os_quiet && avail.toast_available {
            Some(Surface::Toast)
        } else {
            None
        }
    }

    fn legado_vigia(avail: SurfaceAvailability) -> Option<Surface> {
        if avail.self_chat_enabled {
            Some(Surface::SelfChat)
        } else if !avail.os_quiet && avail.island_available {
            Some(Surface::Island)
        } else if !avail.os_quiet && avail.toast_available {
            Some(Surface::Toast)
        } else {
            None
        }
    }

    fn legado_proativo_fallback(avail: SurfaceAvailability) -> Option<Surface> {
        if avail.self_chat_enabled {
            Some(Surface::SelfChat)
        } else if avail.toast_available {
            Some(Surface::Toast)
        } else {
            None
        }
    }

    fn legado_vigia_fallback(avail: SurfaceAvailability) -> Option<Surface> {
        avail.toast_available.then_some(Surface::Toast)
    }

    fn todas_as_disponibilidades() -> Vec<SurfaceAvailability> {
        (0u8..16)
            .map(|bits| SurfaceAvailability {
                island_available: bits & 1 != 0,
                toast_available: bits & 2 != 0,
                self_chat_enabled: bits & 4 != 0,
                os_quiet: bits & 8 != 0,
            })
            .collect()
    }

    fn permissoes_de_aprovacao() -> Permissoes {
        Permissoes {
            canais_autorizados: vec![Canal::Windows, Canal::WhatsAppProprio],
            aprovacao_habilitada: vec![Canal::Windows, Canal::WhatsAppProprio],
            voz_autorizada: false,
        }
    }

    fn resposta_de(ocorrencia: &str, canal: Canal) -> Resposta {
        Resposta {
            ocorrencia_id: ocorrencia.into(),
            versao_pedido: 1,
            canal,
            decisao: Decisao::Aprovar,
            identidade_ok: true,
            em_ms: 0,
        }
    }

    fn plano_ilha() -> ProativoPlan {
        ProativoPlan {
            surface: Some(Surface::Island),
            waiting: 1,
            others: 0,
            allow_toast: true,
        }
    }

    #[test]
    fn escolha_pelo_nucleo_mantem_a_ordem_atual_em_todas_as_disponibilidades() {
        let sit = canais::Situacao::default();
        for avail in todas_as_disponibilidades() {
            assert_eq!(
                pick_proativo_surface(avail, &sit, false),
                legado_proativo(avail),
                "proativo {avail:?}"
            );
            assert_eq!(
                pick_vigia_surface(avail, &sit, false),
                legado_vigia(avail),
                "vigia {avail:?}"
            );
            assert_eq!(
                pick_proativo_fallback(avail, &sit, false),
                legado_proativo_fallback(avail),
                "fallback proativo {avail:?}"
            );
            assert_eq!(
                pick_vigia_fallback(avail, &sit, false),
                legado_vigia_fallback(avail),
                "fallback vigia {avail:?}"
            );
        }
    }

    #[test]
    fn cada_entrega_fica_registrada_no_canal_escolhido_com_id_opaco() {
        let mut broker = BrokerState::default();
        let oc = registrar_entrega(&mut broker, Canal::Ilha, Entrega::Ok);
        let registro = broker
            .canais
            .ocorrencia(&oc)
            .expect("ocorrência registrada");
        assert_eq!(registro.canal_atual, Some(Canal::Ilha));
        assert_eq!(registro.canais_tentados, vec![Canal::Ilha]);
        assert_eq!(registro.tentativas, 1);
        assert!(oc.starts_with("cnl-"));
        let outra = registrar_entrega(&mut broker, Canal::Windows, Entrega::Ok);
        assert_ne!(oc, outra);
    }

    #[test]
    fn entrega_da_ilha_incerta_nao_duplica_e_so_muda_com_a_confirmacao() {
        let now = FakeClock::at(2026, 12, 10, 10, 0).now_ms();
        let mut broker = BrokerState::default();
        let mut policy = PolicyState::default();
        let id = broker.register_pending_island(PendingDeliveryKind::Proativo {
            plan: plano_ilha(),
            mostrou_items: Vec::new(),
            now_ms: now,
        });
        let oc = registrar_entrega(&mut broker, Canal::Ilha, Entrega::Incerta);
        broker.vincular_ocorrencia(&id, oc.clone());

        // Incerta: outro canal antes da reconciliação não envia nada.
        assert_eq!(
            registrar_fallback(&mut broker, &oc, Canal::WhatsAppProprio, Entrega::Ok, now),
            ProximaAcao::Nada
        );
        assert_eq!(broker.canais.ocorrencia(&oc).unwrap().tentativas, 1);

        // A ilha confirma a exibição: a ocorrência fica entregue no canal dela, sem nova tentativa.
        let (_, action) = resolve_island_ack(
            &mut broker,
            &mut policy,
            &id,
            IslandAckOutcome::Displayed,
            SurfaceAvailability::default(),
            TZ,
        );
        assert_eq!(action, FallbackAction::None);
        let registro = broker.canais.ocorrencia(&oc).unwrap();
        assert_eq!(registro.canal_atual, Some(Canal::Ilha));
        assert_eq!(registro.tentativas, 1);

        // Confirmação repetida não muda nada.
        let (changed, dup) = resolve_island_ack(
            &mut broker,
            &mut policy,
            &id,
            IslandAckOutcome::Displayed,
            SurfaceAvailability::default(),
            TZ,
        );
        assert!(!changed);
        assert_eq!(dup, FallbackAction::None);
        assert_eq!(broker.canais.ocorrencia(&oc).unwrap().tentativas, 1);
    }

    #[test]
    fn ilha_suprimida_troca_de_canal_uma_vez_e_ack_repetido_nao_repete() {
        let now = FakeClock::at(2026, 12, 10, 10, 0).now_ms();
        let mut broker = BrokerState::default();
        let mut policy = PolicyState::default();
        let id = broker.register_pending_island(PendingDeliveryKind::Proativo {
            plan: plano_ilha(),
            mostrou_items: Vec::new(),
            now_ms: now,
        });
        let oc = registrar_entrega(&mut broker, Canal::Ilha, Entrega::Incerta);
        broker.vincular_ocorrencia(&id, oc.clone());
        let avail = SurfaceAvailability {
            island_available: true,
            toast_available: true,
            self_chat_enabled: true,
            os_quiet: false,
        };

        let (_, action) = resolve_island_ack(
            &mut broker,
            &mut policy,
            &id,
            IslandAckOutcome::Suppressed,
            avail,
            TZ,
        );
        assert!(matches!(action, FallbackAction::ProativoSelfChat { .. }));
        // Mesma chamada que `execute_fallback_action` faz no chat próprio (sem confirmação).
        assert_eq!(
            registrar_fallback(
                &mut broker,
                &oc,
                Canal::WhatsAppProprio,
                Entrega::Incerta,
                now
            ),
            ProximaAcao::Reconciliar
        );
        let registro = broker.canais.ocorrencia(&oc).unwrap();
        assert_eq!(registro.canal_atual, Some(Canal::WhatsAppProprio));
        assert_eq!(
            registro.canais_tentados,
            vec![Canal::Ilha, Canal::WhatsAppProprio]
        );

        // Ack repetido da ilha: não há entrega pendente, então nada muda nem troca de novo.
        let (changed, dup) = resolve_island_ack(
            &mut broker,
            &mut policy,
            &id,
            IslandAckOutcome::Suppressed,
            avail,
            TZ,
        );
        assert!(!changed);
        assert_eq!(dup, FallbackAction::None);
        assert_eq!(broker.canais.ocorrencia(&oc).unwrap().tentativas, 2);
    }

    #[test]
    fn ilha_silenciada_encerra_a_ocorrencia_sem_fallback() {
        let now = FakeClock::at(2026, 12, 10, 10, 0).now_ms();
        let mut broker = BrokerState::default();
        let mut policy = PolicyState::default();
        let id = broker.register_pending_island(PendingDeliveryKind::Proativo {
            plan: plano_ilha(),
            mostrou_items: Vec::new(),
            now_ms: now,
        });
        let oc = registrar_entrega(&mut broker, Canal::Ilha, Entrega::Incerta);
        broker.vincular_ocorrencia(&id, oc.clone());
        let avail = SurfaceAvailability {
            island_available: true,
            toast_available: true,
            self_chat_enabled: true,
            os_quiet: false,
        };
        let (_, action) = resolve_island_ack(
            &mut broker,
            &mut policy,
            &id,
            IslandAckOutcome::Muted,
            avail,
            TZ,
        );
        assert_eq!(action, FallbackAction::None);
        assert!(broker.canais.ocorrencia(&oc).is_none());
    }

    #[test]
    fn resposta_so_a_primeira_valida_executa_e_as_seguintes_nao_repetem() {
        let mut broker = BrokerState::default();
        let oc = registrar_entrega(&mut broker, Canal::Windows, Entrega::Ok);
        let aviso = aviso_do_broker(&oc, true, false, false, i64::MAX);
        let perm = permissoes_de_aprovacao();

        assert_eq!(
            resposta_no_broker(
                &mut broker,
                &resposta_de(&oc, Canal::Windows),
                &aviso,
                &perm,
                0
            ),
            Aceite::Efeito
        );
        // Segunda resposta, de outro canal, e a mesma de novo: nenhuma executa.
        assert!(matches!(
            resposta_no_broker(
                &mut broker,
                &resposta_de(&oc, Canal::WhatsAppProprio),
                &aviso,
                &perm,
                0
            ),
            Aceite::Ignorada(_)
        ));
        assert!(matches!(
            resposta_no_broker(
                &mut broker,
                &resposta_de(&oc, Canal::Windows),
                &aviso,
                &perm,
                0
            ),
            Aceite::Ignorada(_)
        ));
        assert!(
            broker
                .canais
                .ocorrencia(&oc)
                .unwrap()
                .acao_da_missao_executada
        );
    }

    #[test]
    fn aprovacao_nunca_e_aceita_por_silencio_nem_em_canal_sem_permissao() {
        let mut broker = BrokerState::default();
        let oc = registrar_entrega(&mut broker, Canal::Windows, Entrega::Ok);
        let aviso = aviso_do_broker(&oc, true, false, false, i64::MAX);
        let perm = permissoes_de_aprovacao();

        // Identidade inválida: recusada e nada executa.
        let mut sem_identidade = resposta_de(&oc, Canal::Windows);
        sem_identidade.identidade_ok = false;
        assert!(matches!(
            resposta_no_broker(&mut broker, &sem_identidade, &aviso, &perm, 0),
            Aceite::Recusada(_)
        ));

        // Canal autorizado sem aprovação habilitada: encaminha ao PC e não consome a decisão.
        let so_ilha = Permissoes {
            canais_autorizados: vec![Canal::Ilha],
            aprovacao_habilitada: Vec::new(),
            voz_autorizada: false,
        };
        assert!(matches!(
            resposta_no_broker(
                &mut broker,
                &resposta_de(&oc, Canal::Ilha),
                &aviso,
                &so_ilha,
                0
            ),
            Aceite::EncaminharAoPc(_)
        ));
        assert!(
            !broker
                .canais
                .ocorrencia(&oc)
                .unwrap()
                .acao_da_missao_executada
        );

        assert_eq!(
            resposta_no_broker(
                &mut broker,
                &resposta_de(&oc, Canal::Windows),
                &aviso,
                &perm,
                0
            ),
            Aceite::Efeito
        );
    }

    #[test]
    fn registro_do_nucleo_e_limitado_e_descarta_as_mais_antigas() {
        let mut broker = BrokerState::default();
        let primeira = registrar_entrega(&mut broker, Canal::Ilha, Entrega::Ok);
        for _ in 0..MAX_OCORRENCIAS_CANAIS {
            registrar_entrega(&mut broker, Canal::Windows, Entrega::Ok);
        }
        assert_eq!(broker.canais.len(), MAX_OCORRENCIAS_CANAIS);
        assert!(broker.canais.ocorrencia(&primeira).is_none());
    }

    fn pend_de(what: What, key: &str, who: &str, start_ms: i64) -> Pend {
        Pend {
            key: key.into(),
            what,
            who: who.into(),
            at_ms: 1_000,
            start_ms,
        }
    }

    #[test]
    fn retido_do_vigia_volta_ao_mesmo_pend_depois_do_modo() {
        // Ida e volta: o que a concentração segura sai igual ao que entrou.
        for pend in [
            pend_de(What::Alert, "a-3", "vg-1", 0),
            pend_de(What::Before, "b-4", "ev-abc", 9_000),
            pend_de(What::Summary, "s-5", "", 0),
            pend_de(What::Disabled, "d-6", "vg-2", 0),
        ] {
            let aviso = aviso_de_pend(&pend);
            assert!(aviso.id.starts_with(PREFIXO_VIGIA));
            assert!(!aviso.e_pedido_de_aprovacao);
            let volta = pend_de_aviso(&aviso).expect("id do vigia");
            assert_eq!(volta.key, pend.key);
            assert_eq!(volta.what, pend.what);
            assert_eq!(volta.who, pend.who);
            assert_eq!(volta.at_ms, pend.at_ms);
            if pend.what == What::Before {
                assert_eq!(volta.start_ms, 9_000);
            }
        }
    }

    #[test]
    fn portao_vigia_registra_apenas_alertas_retidos_no_silencio() {
        let now_ms = 2_000;
        let policy = PolicyState::default();
        let released = vec![
            pend_de(What::Alert, "a-1", "vg-pr-1", 0),
            pend_de(What::Alert, "a-2", "vg-pr-2", 0),
            pend_de(What::Summary, "s-1", "", 0),
            pend_de(What::Before, "b-1", "ev-1", now_ms + 300_000),
            pend_de(What::Disabled, "d-1", "vg-desligado", 0),
            pend_de(What::After, "p-1", "ev-2", now_ms),
        ];

        // Concentração absoluta retém tudo, mas `retained_alert_whos` inclui só `What::Alert`.
        let modos_silencio = silencio::Modos {
            concentracao_absoluta_ate_ms: Some(now_ms + 60_000),
            ..silencio::Modos::default()
        };
        let triado_silencio = triar_portao_vigia(
            &released,
            silencio::Contexto::Normal,
            &modos_silencio,
            &policy,
            now_ms,
        );
        assert!(triado_silencio.entregar.is_empty());
        assert_eq!(
            triado_silencio.retained_alert_whos,
            BTreeSet::from(["vg-pr-1".to_string(), "vg-pr-2".to_string()])
        );

        // Pausa global bloqueia em vez de reter: nenhum id fica em `retained_alert_whos`.
        let modos_pausa = silencio::Modos {
            pausa_global: true,
            ..silencio::Modos::default()
        };
        let triado_pausa = triar_portao_vigia(
            &released,
            silencio::Contexto::Normal,
            &modos_pausa,
            &policy,
            now_ms,
        );
        assert!(triado_pausa.entregar.is_empty());
        assert!(triado_pausa.retidos.is_empty());
        assert!(triado_pausa.retained_alert_whos.is_empty());

        // Sem modo de silêncio: tudo sai imediatamente e `retained_alert_whos` fica vazio.
        let triado_normal = triar_portao_vigia(
            &released,
            silencio::Contexto::Normal,
            &silencio::Modos::default(),
            &policy,
            now_ms,
        );
        assert_eq!(triado_normal.entregar.len(), released.len());
        assert!(triado_normal.retained_alert_whos.is_empty());
    }

    #[test]
    fn retido_de_outra_origem_nao_vira_pend_do_vigia() {
        let aviso = silencio::Aviso {
            id: format!("{PREFIXO_PROATIVO}x"),
            assunto: "as-x".into(),
            prioridade: Prioridade::Alta,
            e_pedido_de_aprovacao: false,
            vence_ms: None,
            resolvido: false,
            criado_ms: 1,
            tipo_alerta: None,
            alvo_opaco: None,
        };
        assert!(pend_de_aviso(&aviso).is_none());
    }

    #[test]
    fn aviso_do_proativo_nao_leva_o_chat_no_id_nem_no_assunto() {
        let aviso = estado::Aviso {
            key: "cobrar:contato-ficticio@c.us:m1".into(),
            kind: crate::proativo::dose::Kind::Waiting,
            chat_id: "contato-ficticio@c.us".into(),
            ref_id: String::new(),
            at_ms: 7,
            state: estado::AState::New,
        };
        let s = aviso_proativo(&aviso, Prioridade::Alta);
        assert!(s.id.starts_with(PREFIXO_PROATIVO));
        assert!(!s.id.contains("contato-ficticio") && !s.assunto.contains("contato-ficticio"));
        assert_eq!(s.prioridade, Prioridade::Alta);
        assert_eq!(s.criado_ms, 7);
        assert_eq!(s.tipo_alerta, Some(AlertType::Waiting));
        assert_eq!(
            s.alvo_opaco,
            politica::opaque_target(Some("contato-ficticio@c.us"))
        );
        assert!(!s
            .alvo_opaco
            .as_deref()
            .unwrap()
            .contains("contato-ficticio"));
    }

    #[test]
    fn contagem_liberada_separa_conversa_esperando_das_demais() {
        let aviso = |id: &str, prioridade| silencio::Aviso {
            id: format!("{PREFIXO_PROATIVO}{id}"),
            assunto: id.into(),
            prioridade,
            e_pedido_de_aprovacao: false,
            vence_ms: None,
            resolvido: false,
            criado_ms: 1,
            tipo_alerta: None,
            alvo_opaco: None,
        };
        let liberados = [
            aviso("a", Prioridade::Alta),
            aviso("b", Prioridade::Media),
            aviso("c", Prioridade::Media),
        ];
        assert_eq!(contar_liberados_proativo(&liberados), (1, 2));
        assert_eq!(contar_liberados_proativo(&[]), (0, 0));
    }

    #[test]
    fn broker_bloqueia_toast_e_fallback_quando_canal_toast_esta_ausente() {
        let now = FakeClock::at(2026, 12, 15, 14, 0).now_ms();
        let empty = BTreeMap::new();
        let only_toast = SurfaceAvailability {
            island_available: false,
            toast_available: true,
            self_chat_enabled: false,
            os_quiet: false,
        };
        let island_and_toast = SurfaceAvailability {
            island_available: true,
            toast_available: true,
            self_chat_enabled: false,
            os_quiet: false,
        };

        // 1) Proativo restrito a Canal::Ilha não seleciona Toast mesmo quando só Toast está livre.
        let p_no_toast = plan_proativo_com_canais(1, 0, &empty, now, only_toast, false, false);
        assert_eq!(p_no_toast.surface, None);
        assert!(!p_no_toast.allow_toast);

        // 2) Proativo com conversa calada e apenas `others` sem Toast também bloqueia Toast.
        let mut caladas = BTreeMap::new();
        caladas.insert("conversa".to_string(), now + 3_600_000);
        let p_muted = plan_proativo_com_canais(1, 1, &caladas, now, only_toast, true, false);
        assert_eq!(p_muted.waiting, 0);
        assert_eq!(p_muted.others, 1);
        assert_eq!(p_muted.surface, None);
        assert!(!p_muted.allow_toast);

        // 3) Proativo restrito a Canal::Ilha selecionado na Ilha não cai para Toast quando suprimido.
        let p_island = plan_proativo_com_canais(1, 0, &empty, now, island_and_toast, false, false);
        assert_eq!(p_island.surface, Some(Surface::Island));
        assert!(!p_island.allow_toast);
        let mut broker = BrokerState::default();
        let mut policy = PolicyState::default();
        let id = broker.register_pending_island(PendingDeliveryKind::Proativo {
            plan: p_island,
            mostrou_items: vec![(AlertType::Waiting, None)],
            now_ms: now,
        });
        let (_, action) = resolve_island_ack(
            &mut broker,
            &mut policy,
            &id,
            IslandAckOutcome::Suppressed,
            island_and_toast,
            TZ,
        );
        assert_eq!(action, FallbackAction::None);

        // 4) Vigia restrito a Canal::Ilha ou Canal::Resumo não seleciona Toast nem cai para Toast.
        let vigia_itens = vec![
            silencio::Entregavel {
                item: pend("a1", What::Alert, "v-1", now, 0),
                canais: vec![silencio::Canal::Ilha],
            },
            silencio::Entregavel {
                item: pend("s1", What::Summary, "resumo", now, 0),
                canais: vec![silencio::Canal::Resumo],
            },
        ];
        let v_no_toast =
            plan_vigia_com_canais(&broker, &policy, &vigia_itens, &empty, now, TZ, only_toast);
        assert_eq!(v_no_toast.surface, None);
        assert!(!v_no_toast.allow_toast);

        let v_island = plan_vigia_com_canais(
            &broker,
            &policy,
            &vigia_itens,
            &empty,
            now,
            TZ,
            island_and_toast,
        );
        assert_eq!(v_island.surface, Some(Surface::Island));
        assert!(!v_island.allow_toast);
        let vid = broker.register_pending_island(PendingDeliveryKind::Vigia {
            plan: v_island,
            now_ms: now,
        });
        let (_, v_action) = resolve_island_ack(
            &mut broker,
            &mut policy,
            &vid,
            IslandAckOutcome::Suppressed,
            island_and_toast,
            TZ,
        );
        assert_eq!(v_action, FallbackAction::None);
    }

    // ── Resposta vinculada à missão e ao pedido vigente (AP05b.3) ─────────────

    const VENCE_LONGE: i64 = 1_000_000;

    fn passo_sintetico(id: &str, risco: Risco) -> Passo {
        Passo {
            id: id.into(),
            ferramenta: "pagina_ler".into(),
            risco,
            destino: "leitura:sintetico".into(),
            exclusivo_do_chat: false,
            argumentos: missao::sem_argumentos(),
            envia_a_terceiros: false,
        }
    }

    fn missao_sintetica(id: &str, versao: u32) -> Missao {
        Missao {
            id: id.into(),
            versao,
            origem: Origem::PedidoDireto,
            modo: Modo::NavegadorIsolado,
            objetivo: format!("Objetivo sintético {id}"),
            fontes: vec!["fonte-sintetica".into()],
            ferramentas_permitidas: vec!["pagina_ler".into()],
            so_leitura: false,
            passos: vec![passo_sintetico("p1", Risco::Baixo)],
            aprovada_impressao: None,
            pausada: false,
            cancelada: false,
        }
    }

    fn registro_sintetico(id: &str, versao: u32) -> RegistroMissao {
        RegistroMissao {
            missao: missao_sintetica(id, versao),
            reservas: Vec::new(),
            tentativas: Vec::new(),
            ultimo_passo_verificado: None,
            cancelada_em_ms: None,
            permissao_vigente: false,
        }
    }

    fn aviso_de(missao_id: &str, versao: u64, vence_ms: i64) -> AvisoDeMissao {
        AvisoDeMissao {
            missao_id: missao_id.into(),
            versao_pedido: versao,
            vence_ms,
            e_aprovacao: true,
        }
    }

    /// Missões sintéticas no estado vivo (sem disco: `carregar` de pasta inexistente vazia) e um aviso
    /// de aprovação para cada uma. Devolve os ids opacos das ocorrências, na ordem das missões.
    fn cenario(missoes_ids: &[&str]) -> (BrokerState, Missoes, Vec<String>) {
        let mut state = BrokerState::default();
        let mut missoes = Missoes::carregar(std::path::PathBuf::from("sem-missoes-sinteticas"));
        let mut ocorrencias = Vec::new();
        for id in missoes_ids {
            missoes.adicionar(registro_sintetico(id, 1));
            ocorrencias.push(registrar_aviso_de_missao(
                &mut state,
                &aviso_de(id, 1, VENCE_LONGE),
                Canal::Ilha,
                Entrega::Ok,
            ));
        }
        (state, missoes, ocorrencias)
    }

    fn impressao_em(missoes: &Missoes, id: &str) -> String {
        let registro = missoes
            .registros()
            .iter()
            .find(|r| r.missao.id == id)
            .expect("missão sintética");
        missao::impressao(&registro.missao)
    }

    fn aprovada_em(missoes: &Missoes, id: &str) -> bool {
        missoes
            .registros()
            .iter()
            .find(|r| r.missao.id == id)
            .is_some_and(|r| missao::aprovada(&r.missao))
    }

    fn perm_com(autorizados: &[Canal], aprovam: &[Canal]) -> Permissoes {
        Permissoes {
            canais_autorizados: autorizados.to_vec(),
            aprovacao_habilitada: aprovam.to_vec(),
            voz_autorizada: false,
        }
    }

    fn pedido_de<'a>(
        canal: Canal,
        ocorrencia: &'a str,
        versao: u64,
        decisao: Decisao,
        impressao: Option<&'a str>,
        agora_ms: i64,
    ) -> RespostaDoCanal<'a> {
        RespostaDoCanal {
            canal,
            ocorrencia_id: ocorrencia,
            versao_pedido: versao,
            decisao,
            impressao_vista: impressao,
            agora_ms,
        }
    }

    #[test]
    fn primeira_resposta_valida_vale_e_a_segunda_e_ignorada() {
        let (mut state, mut missoes, oc) = cenario(&["ms-a"]);
        let oc = &oc[0];
        let perm = perm_com(&[Canal::Hub, Canal::Ilha], &[Canal::Hub, Canal::Ilha]);
        let imp = impressao_em(&missoes, "ms-a");
        let (primeira, foto) = aplicar_resposta(
            &mut state,
            &mut missoes,
            &pedido_de(Canal::Hub, oc, 1, Decisao::Aprovar, Some(&imp), 0),
            &perm,
        );
        assert_eq!(primeira, Aceite::Efeito);
        assert!(foto.is_some(), "a aprovação muda a missão e pede gravação");
        assert!(aprovada_em(&missoes, "ms-a"));
        let (segunda, foto) = aplicar_resposta(
            &mut state,
            &mut missoes,
            &pedido_de(Canal::Ilha, oc, 1, Decisao::Aprovar, Some(&imp), 0),
            &perm,
        );
        assert!(matches!(segunda, Aceite::Ignorada(_)));
        assert!(foto.is_none(), "a duplicada não muda nada");
        assert_eq!(state.canais.ocorrencia(oc).unwrap().respostas_duplicadas, 1);
    }

    #[test]
    fn versao_antiga_do_pedido_e_recusada_e_nao_consome_a_resposta() {
        let (mut state, mut missoes, oc) = cenario(&["ms-a"]);
        let oc = &oc[0];
        let perm = perm_com(&[Canal::Hub], &[Canal::Hub]);
        let imp = impressao_em(&missoes, "ms-a");
        let (antiga, _) = aplicar_resposta(
            &mut state,
            &mut missoes,
            &pedido_de(Canal::Hub, oc, 0, Decisao::Aprovar, Some(&imp), 0),
            &perm,
        );
        assert_eq!(antiga, Aceite::Recusada(canais::PEDIDO_MUDOU.into()));
        assert!(!aprovada_em(&missoes, "ms-a"));
        let (atual, _) = aplicar_resposta(
            &mut state,
            &mut missoes,
            &pedido_de(Canal::Hub, oc, 1, Decisao::Aprovar, Some(&imp), 0),
            &perm,
        );
        assert_eq!(
            atual,
            Aceite::Efeito,
            "a recusa por versão não consome o aviso"
        );
    }

    #[test]
    fn versao_da_missao_que_mudou_recusa_a_resposta_antiga() {
        let mut state = BrokerState::default();
        let mut missoes = Missoes::carregar(std::path::PathBuf::from("sem-missoes-sinteticas"));
        // A missão já está na versão 2; o aviso foi feito para a versão 1.
        missoes.adicionar(registro_sintetico("ms-v", 2));
        let oc = registrar_aviso_de_missao(
            &mut state,
            &aviso_de("ms-v", 1, VENCE_LONGE),
            Canal::Ilha,
            Entrega::Ok,
        );
        let perm = perm_com(&[Canal::Hub], &[Canal::Hub]);
        let imp = impressao_em(&missoes, "ms-v");
        let (aceite, _) = aplicar_resposta(
            &mut state,
            &mut missoes,
            &pedido_de(Canal::Hub, &oc, 1, Decisao::Aprovar, Some(&imp), 0),
            &perm,
        );
        assert_eq!(aceite, Aceite::Recusada(canais::PEDIDO_MUDOU.into()));
        assert!(!aprovada_em(&missoes, "ms-v"));
    }

    #[test]
    fn aviso_expirado_e_recusado_e_nao_aprova() {
        let mut state = BrokerState::default();
        let mut missoes = Missoes::carregar(std::path::PathBuf::from("sem-missoes-sinteticas"));
        missoes.adicionar(registro_sintetico("ms-e", 1));
        let oc = registrar_aviso_de_missao(
            &mut state,
            &aviso_de("ms-e", 1, 500),
            Canal::Ilha,
            Entrega::Ok,
        );
        let perm = perm_com(&[Canal::Hub], &[Canal::Hub]);
        let imp = impressao_em(&missoes, "ms-e");
        let (aceite, _) = aplicar_resposta(
            &mut state,
            &mut missoes,
            &pedido_de(Canal::Hub, &oc, 1, Decisao::Aprovar, Some(&imp), 500),
            &perm,
        );
        assert_eq!(aceite, Aceite::Recusada(canais::PEDIDO_EXPIRADO.into()));
        assert!(!aprovada_em(&missoes, "ms-e"));
    }

    #[test]
    fn canal_sem_permissao_e_recusado_e_nao_aprova() {
        let (mut state, mut missoes, oc) = cenario(&["ms-a"]);
        let oc = &oc[0];
        let imp = impressao_em(&missoes, "ms-a");
        // Só a ilha está autorizada: o Hub não pode responder.
        let so_ilha = perm_com(&[Canal::Ilha], &[Canal::Ilha]);
        let (aceite, foto) = aplicar_resposta(
            &mut state,
            &mut missoes,
            &pedido_de(Canal::Hub, oc, 1, Decisao::Aprovar, Some(&imp), 0),
            &so_ilha,
        );
        assert_eq!(aceite, Aceite::Recusada(canais::CANAL_SEM_PERMISSAO.into()));
        assert!(foto.is_none());
        assert!(!aprovada_em(&missoes, "ms-a"));
        // A recusa por permissão não consome: um canal autorizado ainda responde.
        let (depois, _) = aplicar_resposta(
            &mut state,
            &mut missoes,
            &pedido_de(Canal::Ilha, oc, 1, Decisao::Aprovar, Some(&imp), 0),
            &so_ilha,
        );
        assert_eq!(depois, Aceite::Efeito);
        assert!(aprovada_em(&missoes, "ms-a"));
    }

    #[test]
    fn canal_sem_aprovacao_habilitada_encaminha_ao_pc_e_nao_aprova() {
        let (mut state, mut missoes, oc) = cenario(&["ms-a"]);
        let oc = &oc[0];
        let imp = impressao_em(&missoes, "ms-a");
        let so_leitura = perm_com(&[Canal::Hub], &[]);
        let (aceite, _) = aplicar_resposta(
            &mut state,
            &mut missoes,
            &pedido_de(Canal::Hub, oc, 1, Decisao::Aprovar, Some(&imp), 0),
            &so_leitura,
        );
        assert!(matches!(aceite, Aceite::EncaminharAoPc(_)));
        assert!(!aprovada_em(&missoes, "ms-a"));
    }

    #[test]
    fn aprovar_exige_a_impressao_vista_e_mudanca_nao_consome() {
        let (mut state, mut missoes, oc) = cenario(&["ms-a"]);
        let oc = &oc[0];
        let perm = perm_com(&[Canal::Hub], &[Canal::Hub]);
        // Sem impressão: recusa, sem aprovar e sem consumir.
        let (sem, _) = aplicar_resposta(
            &mut state,
            &mut missoes,
            &pedido_de(Canal::Hub, oc, 1, Decisao::Aprovar, None, 0),
            &perm,
        );
        assert!(matches!(sem, Aceite::Recusada(_)));
        // Impressão de outro conteúdo: a missão mudou desde que o dono viu.
        let (errada, foto) = aplicar_resposta(
            &mut state,
            &mut missoes,
            &pedido_de(
                Canal::Hub,
                oc,
                1,
                Decisao::Aprovar,
                Some("impressao-antiga"),
                0,
            ),
            &perm,
        );
        match errada {
            Aceite::Recusada(msg) => assert!(msg.contains("mudou"), "{msg}"),
            outro => panic!("esperava recusa por mudança, veio {outro:?}"),
        }
        assert!(foto.is_none());
        assert!(!aprovada_em(&missoes, "ms-a"));
        assert!(!state.canais.ocorrencia(oc).unwrap().respondida);
        // Com a impressão vista, vale e passa por missao::aprovar.
        let imp = impressao_em(&missoes, "ms-a");
        let (ok, foto) = aplicar_resposta(
            &mut state,
            &mut missoes,
            &pedido_de(Canal::Hub, oc, 1, Decisao::Aprovar, Some(&imp), 0),
            &perm,
        );
        assert_eq!(ok, Aceite::Efeito);
        assert!(foto.is_some());
        assert!(aprovada_em(&missoes, "ms-a"));
    }

    #[test]
    fn missao_cancelada_nao_e_aprovada_nem_consome_a_resposta() {
        let (mut state, mut missoes, oc) = cenario(&["ms-a"]);
        let oc = &oc[0];
        let perm = perm_com(&[Canal::Hub], &[Canal::Hub]);
        let imp = impressao_em(&missoes, "ms-a");
        missoes
            .cancelar("ms-a", 0)
            .expect("cancelar missão sintética");
        let (aceite, _) = aplicar_resposta(
            &mut state,
            &mut missoes,
            &pedido_de(Canal::Hub, oc, 1, Decisao::Aprovar, Some(&imp), 0),
            &perm,
        );
        assert!(matches!(aceite, Aceite::Recusada(_)));
        assert!(!aprovada_em(&missoes, "ms-a"));
        assert!(!state.canais.ocorrencia(oc).unwrap().respondida);
    }

    #[test]
    fn recusar_nao_altera_a_missao_e_encerra_o_aviso() {
        let (mut state, mut missoes, oc) = cenario(&["ms-a"]);
        let oc = &oc[0];
        let perm = perm_com(&[Canal::Hub], &[Canal::Hub]);
        let imp = impressao_em(&missoes, "ms-a");
        let (recusa, foto) = aplicar_resposta(
            &mut state,
            &mut missoes,
            &pedido_de(Canal::Hub, oc, 1, Decisao::Recusar, None, 0),
            &perm,
        );
        assert_eq!(recusa, Aceite::Efeito);
        assert!(foto.is_none(), "recusar não muda a missão");
        // Depois da recusa, a aprovação chega tarde: não vale.
        let (tarde, _) = aplicar_resposta(
            &mut state,
            &mut missoes,
            &pedido_de(Canal::Hub, oc, 1, Decisao::Aprovar, Some(&imp), 0),
            &perm,
        );
        assert!(matches!(tarde, Aceite::Ignorada(_)));
        assert!(!aprovada_em(&missoes, "ms-a"));
    }

    #[test]
    fn resposta_de_uma_missao_nao_toca_outra() {
        let (mut state, mut missoes, oc) = cenario(&["ms-a", "ms-b"]);
        let perm = perm_com(&[Canal::Hub], &[Canal::Hub]);
        let imp_a = impressao_em(&missoes, "ms-a");
        let (aceite, _) = aplicar_resposta(
            &mut state,
            &mut missoes,
            &pedido_de(Canal::Hub, &oc[0], 1, Decisao::Aprovar, Some(&imp_a), 0),
            &perm,
        );
        assert_eq!(aceite, Aceite::Efeito);
        assert!(aprovada_em(&missoes, "ms-a"));
        assert!(
            !aprovada_em(&missoes, "ms-b"),
            "a outra missão continua pendente"
        );
        // A outra missão ainda aceita a própria resposta.
        let imp_b = impressao_em(&missoes, "ms-b");
        let (propria, _) = aplicar_resposta(
            &mut state,
            &mut missoes,
            &pedido_de(Canal::Hub, &oc[1], 1, Decisao::Aprovar, Some(&imp_b), 0),
            &perm,
        );
        assert_eq!(propria, Aceite::Efeito);
        assert!(aprovada_em(&missoes, "ms-b"));
    }

    #[test]
    fn aviso_desconhecido_e_recusado_sem_aprovar_nada() {
        let (mut state, mut missoes, _) = cenario(&["ms-a"]);
        let perm = perm_com(&[Canal::Hub], &[Canal::Hub]);
        let imp = impressao_em(&missoes, "ms-a");
        let (aceite, foto) = aplicar_resposta(
            &mut state,
            &mut missoes,
            &pedido_de(
                Canal::Hub,
                "cnl-999999999999",
                1,
                Decisao::Aprovar,
                Some(&imp),
                0,
            ),
            &perm,
        );
        assert_eq!(aceite, Aceite::Recusada(canais::RESPOSTA_NAO_ACEITA.into()));
        assert!(foto.is_none());
        assert!(!aprovada_em(&missoes, "ms-a"));
    }

    #[test]
    fn padrao_aprova_so_pela_ilha_e_pelo_hub() {
        let perm = permissoes::PADRAO.permissoes();
        for canal in [Canal::Ilha, Canal::Hub] {
            let (mut state, mut missoes, oc) = cenario(&["ms-a"]);
            let imp = impressao_em(&missoes, "ms-a");
            let (aceite, foto) = aplicar_resposta(
                &mut state,
                &mut missoes,
                &pedido_de(canal, &oc[0], 1, Decisao::Aprovar, Some(&imp), 0),
                &perm,
            );
            assert_eq!(aceite, Aceite::Efeito, "{canal:?}");
            assert!(foto.is_some());
            assert!(aprovada_em(&missoes, "ms-a"));
        }
    }

    #[test]
    fn windows_e_chat_proprio_recusam_mas_nao_aprovam_no_padrao() {
        let perm = permissoes::PADRAO.permissoes();
        let (mut state, mut missoes, oc) = cenario(&["ms-a"]);
        let imp = impressao_em(&missoes, "ms-a");
        for canal in [Canal::Windows, Canal::WhatsAppProprio] {
            let (aceite, _) = aplicar_resposta(
                &mut state,
                &mut missoes,
                &pedido_de(canal, &oc[0], 1, Decisao::Aprovar, Some(&imp), 0),
                &perm,
            );
            assert!(
                matches!(aceite, Aceite::EncaminharAoPc(_)),
                "{canal:?}: {aceite:?}"
            );
        }
        assert!(!aprovada_em(&missoes, "ms-a"));
        // Encaminhar ao PC não consome a resposta: recusar pelo Windows vale.
        let (recusa, foto) = aplicar_resposta(
            &mut state,
            &mut missoes,
            &pedido_de(Canal::Windows, &oc[0], 1, Decisao::Recusar, None, 0),
            &perm,
        );
        assert_eq!(recusa, Aceite::Efeito);
        assert!(foto.is_none());
        // Depois da recusa, a aprovação chega tarde e não vale.
        let (tarde, _) = aplicar_resposta(
            &mut state,
            &mut missoes,
            &pedido_de(Canal::Hub, &oc[0], 1, Decisao::Aprovar, Some(&imp), 0),
            &perm,
        );
        assert!(matches!(tarde, Aceite::Ignorada(_)));
        assert!(!aprovada_em(&missoes, "ms-a"));
    }

    #[test]
    fn canal_externo_e_canal_removido_recusam_sem_aprovar() {
        let (mut state, mut missoes, oc) = cenario(&["ms-a"]);
        let imp = impressao_em(&missoes, "ms-a");
        let perm = permissoes::PADRAO.permissoes();
        for canal in [Canal::Voz, Canal::SegundaMente] {
            let (aceite, _) = aplicar_resposta(
                &mut state,
                &mut missoes,
                &pedido_de(canal, &oc[0], 1, Decisao::Aprovar, Some(&imp), 0),
                &perm,
            );
            assert_eq!(
                aceite,
                Aceite::Recusada(canais::CANAL_SEM_PERMISSAO.into()),
                "{canal:?}"
            );
        }
        assert!(!aprovada_em(&missoes, "ms-a"));
        // Hub sem recusar gravado: canal removido, recusa a resposta.
        let mut tabela = permissoes::PADRAO;
        tabela
            .permitir(Canal::Hub, permissoes::Acao::Recusar, false)
            .unwrap();
        let (aceite, _) = aplicar_resposta(
            &mut state,
            &mut missoes,
            &pedido_de(Canal::Hub, &oc[0], 1, Decisao::Aprovar, Some(&imp), 0),
            &tabela.permissoes(),
        );
        assert_eq!(aceite, Aceite::Recusada(canais::CANAL_SEM_PERMISSAO.into()));
        assert!(!aprovada_em(&missoes, "ms-a"));
        assert!(!state.canais.ocorrencia(&oc[0]).unwrap().respondida);
    }

    #[test]
    fn aprovacao_pela_ilha_passa_por_missao_com_impressao_vista() {
        let (mut state, mut missoes, oc) = cenario(&["ms-a"]);
        let perm = permissoes::PADRAO.permissoes();
        // Impressão de outra versão: recusada, e a resposta não se gasta.
        let (errada, foto) = aplicar_resposta(
            &mut state,
            &mut missoes,
            &pedido_de(
                Canal::Ilha,
                &oc[0],
                1,
                Decisao::Aprovar,
                Some("impressao-antiga"),
                0,
            ),
            &perm,
        );
        assert!(matches!(errada, Aceite::Recusada(_)));
        assert!(foto.is_none());
        assert!(!aprovada_em(&missoes, "ms-a"));
        assert!(!state.canais.ocorrencia(&oc[0]).unwrap().respondida);
        // Sem impressão: recusada.
        let (sem, _) = aplicar_resposta(
            &mut state,
            &mut missoes,
            &pedido_de(Canal::Ilha, &oc[0], 1, Decisao::Aprovar, None, 0),
            &perm,
        );
        assert!(matches!(sem, Aceite::Recusada(_)));
        // Com a impressão vista: efeito, pelo caminho de missao::aprovar, e só esta missão muda.
        let imp = impressao_em(&missoes, "ms-a");
        let (ok, foto) = aplicar_resposta(
            &mut state,
            &mut missoes,
            &pedido_de(Canal::Ilha, &oc[0], 1, Decisao::Aprovar, Some(&imp), 0),
            &perm,
        );
        assert_eq!(ok, Aceite::Efeito);
        assert!(foto.is_some());
        assert!(aprovada_em(&missoes, "ms-a"));
    }

    #[test]
    fn id_de_aviso_desconhecido_e_recusado() {
        let (mut state, mut missoes, _) = cenario(&["ms-a"]);
        let perm = permissoes::PADRAO.permissoes();
        let (aceite, foto) = aplicar_resposta(
            &mut state,
            &mut missoes,
            &pedido_de(
                Canal::Ilha,
                "cnl-999999999999",
                1,
                Decisao::Recusar,
                None,
                0,
            ),
            &perm,
        );
        assert_eq!(aceite, Aceite::Recusada(canais::RESPOSTA_NAO_ACEITA.into()));
        assert!(foto.is_none());
    }

    #[test]
    fn missao_que_espera_o_dono_ganha_um_aviso_so() {
        let mut state = BrokerState::default();
        let mut missoes = Missoes::carregar(std::path::PathBuf::from("sem-missoes-sinteticas"));
        missoes.adicionar(registro_sintetico("ms-a", 1));
        missoes.adicionar(registro_sintetico("ms-b", 1));
        let imp_b = impressao_em(&missoes, "ms-b");
        missoes.aprovar("ms-b", &imp_b).unwrap();
        let mut cancelada = registro_sintetico("ms-c", 1);
        cancelada.missao.cancelada = true;
        missoes.adicionar(cancelada);
        let novos = avisar_aprovacoes(&mut state, &missoes, 1_000);
        assert_eq!(novos.len(), 1);
        let vinculo = &state.avisos_de_missao[&novos[0]];
        assert_eq!(vinculo.missao_id, "ms-a");
        assert_eq!(vinculo.versao_pedido, 1);
        assert_eq!(vinculo.vence_ms, 1_000 + VENCIMENTO_APROVACAO_MS);
        // Enquanto o aviso estiver aberto, não duplica.
        assert!(avisar_aprovacoes(&mut state, &missoes, 2_000).is_empty());
        // Vencido, reavisa.
        assert_eq!(
            avisar_aprovacoes(&mut state, &missoes, 1_000 + VENCIMENTO_APROVACAO_MS).len(),
            1
        );
    }

    #[test]
    fn nova_versao_reavisa_e_aprovada_nao_avisa_mais() {
        let mut state = BrokerState::default();
        let mut missoes = Missoes::carregar(std::path::PathBuf::from("sem-missoes-sinteticas"));
        missoes.adicionar(registro_sintetico("ms-a", 1));
        assert_eq!(avisar_aprovacoes(&mut state, &missoes, 0).len(), 1);
        missoes.adicionar(registro_sintetico("ms-a", 2));
        assert_eq!(avisar_aprovacoes(&mut state, &missoes, 0).len(), 1);
        let imp = impressao_em(&missoes, "ms-a");
        missoes.aprovar("ms-a", &imp).unwrap();
        assert!(avisar_aprovacoes(&mut state, &missoes, 0).is_empty());
    }

    #[test]
    fn avisos_de_missao_sao_limitados_junto_com_o_registro() {
        let mut state = BrokerState::default();
        let primeiro = registrar_aviso_de_missao(
            &mut state,
            &aviso_de("ms-l", 1, VENCE_LONGE),
            Canal::Ilha,
            Entrega::Ok,
        );
        for _ in 0..MAX_OCORRENCIAS_CANAIS {
            registrar_aviso_de_missao(
                &mut state,
                &aviso_de("ms-l", 1, VENCE_LONGE),
                Canal::Ilha,
                Entrega::Ok,
            );
        }
        assert!(state.canais.ocorrencia(&primeiro).is_none());
        assert!(!state.avisos_de_missao.contains_key(&primeiro));
        assert_eq!(state.avisos_de_missao.len(), state.canais.len());
    }

    #[test]
    fn pick_routine_surface_prefers_text_surfaces_over_island() {
        let sit = canais::Situacao::default();
        // Quando o chat próprio está desligado e ilha + toast estão disponíveis,
        // `pick_vigia_surface` escolheria `Island`, mas avisos textuais de rotina escolhem `Toast`.
        let island_and_toast = SurfaceAvailability {
            island_available: true,
            toast_available: true,
            self_chat_enabled: false,
            os_quiet: false,
        };
        assert_eq!(
            pick_vigia_surface(island_and_toast, &sit, false),
            Some(Surface::Island)
        );
        assert_eq!(
            pick_routine_surface(island_and_toast, &sit, false),
            Some(Surface::Toast)
        );

        // Com chat próprio ligado, prefere `SelfChat` mesmo em `os_quiet`.
        let self_chat_quiet = SurfaceAvailability {
            island_available: true,
            toast_available: true,
            self_chat_enabled: true,
            os_quiet: true,
        };
        assert_eq!(
            pick_routine_surface(self_chat_quiet, &sit, false),
            Some(Surface::SelfChat)
        );

        // Só cai na ilha quando nenhuma superfície textual está disponível.
        let island_only = SurfaceAvailability {
            island_available: true,
            toast_available: false,
            self_chat_enabled: false,
            os_quiet: false,
        };
        assert_eq!(
            pick_routine_surface(island_only, &sit, false),
            Some(Surface::Island)
        );

        // Em `os_quiet` sem chat próprio, respeita o silêncio do sistema.
        let quiet_no_chat = SurfaceAvailability {
            island_available: true,
            toast_available: true,
            self_chat_enabled: false,
            os_quiet: true,
        };
        assert_eq!(pick_routine_surface(quiet_no_chat, &sit, false), None);
    }

    #[test]
    fn after_meeting_routes_through_broker_and_round_trips_through_silencio() {
        let now = 1_765_000_000_000;
        let end_ms = now - 5 * 60_000;
        let p = Pend {
            key: "p-7".into(),
            what: What::After,
            who: "ev-post-1".into(),
            at_ms: now,
            start_ms: end_ms,
        };

        // Round-trip pelo portão de silêncio preserva `What::After` e `end_ms`.
        let aviso = aviso_de_pend(&p);
        assert_eq!(aviso.prioridade, Prioridade::Informativa);
        assert_eq!(
            aviso.vence_ms,
            Some(end_ms + crate::vigia::motor::AFTER_WINDOW_MS)
        );
        assert_eq!(pend_de_aviso(&aviso), Some(p.clone()));

        let mut broker = BrokerState::default();
        // Mesmo que o evento já tenha recebido aviso antes (`meeting_keys`), o pós-reunião ainda passa.
        broker.mark_meeting_key("ev-post-1");
        let policy = PolicyState::default();
        let caladas = BTreeMap::new();
        let avail = SurfaceAvailability {
            island_available: true,
            toast_available: true,
            self_chat_enabled: false,
            os_quiet: false,
        };
        let plan = plan_vigia(
            &broker,
            &policy,
            std::slice::from_ref(&p),
            &caladas,
            now,
            ZONE,
            avail,
        );
        assert_eq!(plan.surface, Some(Surface::Island));
        assert_eq!(plan.afters, vec![p.clone()]);
        assert_eq!(plan.total(), 1);

        // Quando a categoria "compromisso" está calada, o pós-reunião é pulado.
        let mut muted = BTreeMap::new();
        muted.insert("compromisso".to_string(), now + 3_600_000);
        let skipped = plan_vigia(&broker, &policy, &[p], &muted, now, ZONE, avail);
        assert!(skipped.is_empty());
        assert_eq!(skipped.skipped, vec![(AlertType::Depois, None)]);
    }

    #[test]
    fn situacao_de_mapeia_sinais_locais_para_canais() {
        let now = 1_000_000;
        let modos = silencio::Modos {
            concentracao_absoluta_ate_ms: Some(now + 60_000),
            pausa_global: false,
            ..silencio::Modos::default()
        };
        let sit_apresentando = situacao_de(
            silencio::Contexto::Apresentacao,
            &modos,
            false,
            false,
            Some(12.0),
            now,
        );
        assert!(!sit_apresentando.pausa_global);
        assert!(sit_apresentando.concentracao_absoluta);
        assert!(sit_apresentando.compartilhando_tela);
        assert!(!sit_apresentando.tela_bloqueada);
        assert!(!sit_apresentando.em_reuniao);
        assert!(!sit_apresentando.fora_do_pc);
        assert!(!sit_apresentando.fones_conectados);

        let modos_livre = silencio::Modos {
            concentracao_absoluta_ate_ms: Some(now - 1),
            ..silencio::Modos::default()
        };
        let sit_ausente = situacao_de(
            silencio::Contexto::Reuniao,
            &modos_livre,
            true,
            true,
            Some(FORA_DO_PC_IDLE_SECS),
            now,
        );
        assert!(sit_ausente.pausa_global);
        assert!(!sit_ausente.concentracao_absoluta);
        assert!(!sit_ausente.compartilhando_tela);
        assert!(sit_ausente.tela_bloqueada);
        assert!(sit_ausente.em_reuniao);
        assert!(sit_ausente.fora_do_pc);
    }

    #[test]
    fn dado_pessoal_em_tela_compartilhada_ou_bloqueada_usa_so_canal_privado() {
        let tudo = SurfaceAvailability {
            island_available: true,
            toast_available: true,
            self_chat_enabled: true,
            os_quiet: false,
        };
        let so_desktop = SurfaceAvailability {
            island_available: true,
            toast_available: true,
            self_chat_enabled: false,
            os_quiet: false,
        };

        for sit in [
            canais::Situacao {
                compartilhando_tela: true,
                ..canais::Situacao::default()
            },
            canais::Situacao {
                tela_bloqueada: true,
                ..canais::Situacao::default()
            },
        ] {
            // Com dado pessoal e chat próprio ligado: pula ilha/toast e vai ao SelfChat.
            assert_eq!(
                pick_proativo_surface(tudo, &sit, true),
                Some(Surface::SelfChat)
            );
            assert_eq!(
                pick_vigia_surface(tudo, &sit, true),
                Some(Surface::SelfChat)
            );
            assert_eq!(
                pick_routine_surface(tudo, &sit, true),
                Some(Surface::SelfChat)
            );
            assert_eq!(
                pick_proativo_fallback(tudo, &sit, true),
                Some(Surface::SelfChat)
            );

            // Sem canal privado: segura (None), nunca vaza em ilha ou Windows Toast.
            assert_eq!(pick_proativo_surface(so_desktop, &sit, true), None);
            assert_eq!(pick_vigia_surface(so_desktop, &sit, true), None);
            assert_eq!(pick_routine_surface(so_desktop, &sit, true), None);
            assert_eq!(pick_proativo_fallback(so_desktop, &sit, true), None);
            assert_eq!(pick_vigia_fallback(so_desktop, &sit, true), None);
        }
    }

    #[test]
    fn fora_do_pc_bloqueia_superficies_desktop_e_roteia_para_self_chat() {
        let tudo = SurfaceAvailability {
            island_available: true,
            toast_available: true,
            self_chat_enabled: true,
            os_quiet: false,
        };
        let so_desktop = SurfaceAvailability {
            island_available: true,
            toast_available: true,
            self_chat_enabled: false,
            os_quiet: false,
        };
        let ausente = canais::Situacao {
            fora_do_pc: true,
            ..canais::Situacao::default()
        };

        // Sem chat próprio: todas as superfícies desktop retornam None (mesmo sem dado pessoal).
        assert_eq!(pick_proativo_surface(so_desktop, &ausente, false), None);
        assert_eq!(pick_vigia_surface(so_desktop, &ausente, false), None);
        assert_eq!(pick_routine_surface(so_desktop, &ausente, false), None);
        assert_eq!(pick_proativo_fallback(so_desktop, &ausente, false), None);
        assert_eq!(pick_vigia_fallback(so_desktop, &ausente, false), None);

        // Com chat próprio ligado: roteia ao SelfChat.
        assert_eq!(
            pick_proativo_surface(tudo, &ausente, true),
            Some(Surface::SelfChat)
        );
        assert_eq!(
            pick_vigia_surface(tudo, &ausente, true),
            Some(Surface::SelfChat)
        );
        assert_eq!(
            pick_routine_surface(tudo, &ausente, false),
            Some(Surface::SelfChat)
        );
        assert_eq!(
            pick_proativo_fallback(tudo, &ausente, true),
            Some(Surface::SelfChat)
        );
    }

    #[test]
    fn build_routine_island_notice_keeps_only_sanitized_name_and_status() {
        let notice = build_routine_island_notice("Resumo <script>\nMatinal", false, 1);
        assert_eq!(notice.source, IslandNoticeSource::Routine);
        assert_eq!(notice.waiting, 0);
        assert_eq!(notice.others, 1);
        assert_eq!(notice.delivery_id, None);
        assert_eq!(notice.routine_failure, Some(false));
        let name = notice.routine_name.as_deref().expect("routine_name");
        assert!(!name.contains("<script>"));
        assert!(!name.contains('\n'));

        // A prévia do resumo (que pode trazer tarefa, e-mail ou página) nunca vai à ilha.
        let json = serde_json::to_value(&notice).expect("serialize routine notice");
        assert_eq!(json["source"], serde_json::json!("routine"));
        assert_eq!(json["routineFailure"], serde_json::json!(false));
        assert!(json["routineName"].is_string());
        assert!(json.get("routinePreview").is_none());

        // Lote de avisos sem nome só traz a contagem.
        let lote = build_routine_island_notice("", true, 3);
        assert_eq!(lote.others, 3);
        assert_eq!(lote.routine_name, None);
    }

    #[test]
    fn held_routine_notices_stay_in_memory_bounded_by_max_retidos_and_release_once() {
        let mut state = BrokerState::default();
        for i in 0..(silencio::MAX_RETIDOS + 5) {
            state.hold_routine_notice(HeldRoutineNotice {
                routine_name: format!("Rotina {i}"),
                msg: format!("Resumo higienizado {i}"),
                is_failure: i % 2 == 1,
                created_at_ms: 1_000 + i as i64,
            });
        }
        assert_eq!(state.held_routine_notices.len(), silencio::MAX_RETIDOS);
        assert_eq!(state.held_routine_notices[0].routine_name, "Rotina 5");

        // Nunca serializa avisos efêmeros de rotina para disco.
        let serialized = serde_json::to_string(&state).expect("serialize broker state");
        assert!(!serialized.contains("Resumo higienizado"));
        assert!(!serialized.contains("Rotina 5"));

        // Liberar esvazia a fila em memória; a segunda chamada não repete nada.
        let released = state.take_held_routine_notices();
        assert_eq!(released.len(), silencio::MAX_RETIDOS);
        assert_eq!(released[0].routine_name, "Rotina 5");
        assert!(state.held_routine_notices.is_empty());
        assert!(state.take_held_routine_notices().is_empty());
    }

    #[test]
    fn retidos_de_rotina_so_saem_com_silencio_aberto_e_sem_pausa() {
        assert!(pode_liberar_retidos_de_rotina(false, true));
        assert!(!pode_liberar_retidos_de_rotina(false, false));
        assert!(!pode_liberar_retidos_de_rotina(true, true));
        assert!(!pode_liberar_retidos_de_rotina(true, false));
    }

    #[test]
    fn retidos_que_nao_saem_voltam_para_a_fila_sem_se_perder() {
        let mut state = BrokerState::default();
        state.hold_routine_notice(HeldRoutineNotice {
            routine_name: "Manhã".into(),
            msg: "Resumo higienizado".into(),
            is_failure: false,
            created_at_ms: 1_000,
        });
        // O flush tira a fila e devolve o que a entrega não conseguiu levar.
        let tirados = state.take_held_routine_notices();
        assert!(state.held_routine_notices.is_empty());
        for aviso in tirados {
            state.hold_routine_notice(aviso);
        }
        assert_eq!(state.held_routine_notices.len(), 1);
        assert_eq!(state.held_routine_notices[0].routine_name, "Manhã");
    }

    #[test]
    fn superficie_de_rotina_com_silencio_so_deixa_o_chat_proprio() {
        assert_eq!(
            superficie_de_rotina(false, Some(Surface::SelfChat)),
            Some(Surface::SelfChat)
        );
        assert_eq!(superficie_de_rotina(false, Some(Surface::Toast)), None);
        assert_eq!(superficie_de_rotina(false, Some(Surface::Island)), None);
        assert_eq!(superficie_de_rotina(false, None), None);
        assert_eq!(
            superficie_de_rotina(true, Some(Surface::Toast)),
            Some(Surface::Toast)
        );
        assert_eq!(
            superficie_de_rotina(true, Some(Surface::Island)),
            Some(Surface::Island)
        );
        assert_eq!(superficie_de_rotina(true, None), None);
    }

    fn aviso_de_teste(nome: &str, falhou: bool) -> HeldRoutineNotice {
        HeldRoutineNotice {
            routine_name: nome.into(),
            msg: format!("texto de {nome}"),
            is_failure: falhou,
            created_at_ms: 1,
        }
    }

    #[test]
    fn lote_de_ate_tres_sai_um_a_um_e_acima_vira_um_aviso_so() {
        let tres = vec![
            aviso_de_teste("A", false),
            aviso_de_teste("B", true),
            aviso_de_teste("C", false),
        ];
        assert_eq!(grupos_do_lote(tres).len(), 3);

        let quatro = vec![
            aviso_de_teste("A", false),
            aviso_de_teste("B", true),
            aviso_de_teste("C", false),
            aviso_de_teste("D", false),
        ];
        assert_eq!(grupos_do_lote(quatro.clone()), vec![quatro.clone()]);
        assert_eq!(
            montar_lote_de_rotinas(&quatro),
            "4 rotinas terminaram durante o silêncio: A (concluída), B (falhou), C (concluída) e mais 1."
        );
    }

    #[tokio::test]
    async fn lote_que_nao_sai_volta_para_a_fila_com_os_avisos_originais_na_ordem() {
        let tres = vec![
            aviso_de_teste("A", false),
            aviso_de_teste("B", true),
            aviso_de_teste("C", false),
        ];
        // B não sai: A e C saem; B volta inteiro para a fila.
        let (entregues, voltar) = liberar_grupos(grupos_do_lote(tres.clone()), |g| {
            let sai = g[0].routine_name != "B";
            async move {
                if sai {
                    Ok(())
                } else {
                    Err(g)
                }
            }
        })
        .await;
        assert_eq!(entregues, 2);
        assert_eq!(voltar, vec![tres[1].clone()]);

        // Lote acima de três que não sai: volta tudo, original, na mesma ordem.
        let quatro = vec![
            aviso_de_teste("A", false),
            aviso_de_teste("B", true),
            aviso_de_teste("C", false),
            aviso_de_teste("D", false),
        ];
        let (entregues, voltar) =
            liberar_grupos(grupos_do_lote(quatro.clone()), |g| async move { Err(g) }).await;
        assert_eq!(entregues, 0);
        assert_eq!(voltar, quatro);
    }

    #[test]
    fn pick_vigia_desktop_surface_ignores_self_chat_and_respects_os_quiet() {
        let sit = canais::Situacao::default();
        let all = SurfaceAvailability {
            island_available: true,
            toast_available: true,
            self_chat_enabled: true,
            os_quiet: false,
        };
        assert_eq!(
            pick_vigia_desktop_surface(all, &sit, true),
            Some(Surface::Island)
        );

        let toast_only = SurfaceAvailability {
            island_available: false,
            toast_available: true,
            self_chat_enabled: true,
            os_quiet: false,
        };
        assert_eq!(
            pick_vigia_desktop_surface(toast_only, &sit, true),
            Some(Surface::Toast)
        );

        let quiet = SurfaceAvailability {
            os_quiet: true,
            ..all
        };
        assert_eq!(pick_vigia_desktop_surface(quiet, &sit, true), None);
    }

    #[test]
    fn pr_only_batch_routes_to_desktop_when_self_chat_enabled() {
        let broker = BrokerState::default();
        let policy = PolicyState::default();
        let caladas = BTreeMap::new();
        let sit = canais::Situacao::default();
        let now = 1_700_000_000_000;
        let pr_ids = BTreeSet::from(["vigia-pr-1".to_string()]);
        let pr_pend = Pend {
            key: "a:vigia-pr-1".into(),
            what: What::Alert,
            who: "vigia-pr-1".into(),
            at_ms: now,
            start_ms: 0,
        };
        let released = vec![silencio::Entregavel {
            item: pr_pend.clone(),
            canais: silencio::canais_padrao(Prioridade::Alta),
        }];

        // Com SelfChat ligado e ilha disponível: lote só de PR vai para Island.
        let avail_all = SurfaceAvailability {
            island_available: true,
            toast_available: true,
            self_chat_enabled: true,
            os_quiet: false,
        };
        let plan_island = plan_vigia_com_situacao(
            &broker, &policy, &released, &caladas, now, ZONE, avail_all, &sit, &pr_ids,
        );
        assert_eq!(plan_island.surface, Some(Surface::Island));
        assert_eq!(plan_island.alerts, 1);
        assert_eq!(plan_island.alert_items, vec![pr_pend.clone()]);
        assert!(plan_island.desktop_pr_plan.is_none());

        // Sem ilha, com Toast disponível e SelfChat ligado: vai para Toast.
        let avail_toast = SurfaceAvailability {
            island_available: false,
            toast_available: true,
            self_chat_enabled: true,
            os_quiet: false,
        };
        let plan_toast = plan_vigia_com_situacao(
            &broker,
            &policy,
            &released,
            &caladas,
            now,
            ZONE,
            avail_toast,
            &sit,
            &pr_ids,
        );
        assert_eq!(plan_toast.surface, Some(Surface::Toast));
        assert!(plan_toast.desktop_pr_plan.is_none());

        // Em os_quiet com SelfChat ligado: suprime entrega sem vazar para WhatsApp.
        let avail_quiet = SurfaceAvailability {
            os_quiet: true,
            ..avail_all
        };
        let plan_quiet = plan_vigia_com_situacao(
            &broker,
            &policy,
            &released,
            &caladas,
            now,
            ZONE,
            avail_quiet,
            &sit,
            &pr_ids,
        );
        assert_eq!(plan_quiet.surface, None);
        assert!(plan_quiet.is_empty());
        assert!(plan_quiet.desktop_pr_plan.is_none());
    }

    #[test]
    fn mixed_batch_selects_self_chat_and_builds_desktop_pr_plan() {
        let broker = BrokerState::default();
        let policy = PolicyState::default();
        let caladas = BTreeMap::new();
        let sit = canais::Situacao::default();
        let now = 1_700_000_000_000;
        let pr_ids = BTreeSet::from(["vigia-pr-1".to_string()]);
        let pr_pend = Pend {
            key: "a:vigia-pr-1".into(),
            what: What::Alert,
            who: "vigia-pr-1".into(),
            at_ms: now,
            start_ms: 0,
        };
        let ci_pend = Pend {
            key: "a:vigia-ci-1".into(),
            what: What::Alert,
            who: "vigia-ci-1".into(),
            at_ms: now,
            start_ms: 0,
        };
        let released = vec![
            silencio::Entregavel {
                item: ci_pend.clone(),
                canais: silencio::canais_padrao(Prioridade::Alta),
            },
            silencio::Entregavel {
                item: pr_pend.clone(),
                canais: silencio::canais_padrao(Prioridade::Alta),
            },
        ];

        // Lote misto com SelfChat ligado e ilha disponível: SelfChat + desktop_pr_plan na Island.
        let avail_all = SurfaceAvailability {
            island_available: true,
            toast_available: true,
            self_chat_enabled: true,
            os_quiet: false,
        };
        let plan = plan_vigia_com_situacao(
            &broker, &policy, &released, &caladas, now, ZONE, avail_all, &sit, &pr_ids,
        );
        assert_eq!(plan.surface, Some(Surface::SelfChat));
        assert_eq!(plan.alerts, 2);
        let pr_plan = plan
            .desktop_pr_plan
            .as_deref()
            .expect("desktop_pr_plan esperado em lote misto");
        assert_eq!(pr_plan.surface, Some(Surface::Island));
        assert_eq!(pr_plan.alerts, 1);
        assert_eq!(pr_plan.alert_items, vec![pr_pend.clone()]);
        assert!(pr_plan.allow_toast);
        assert!(pr_plan.desktop_pr_plan.is_none());

        // Sem ilha e PR sem permissão de Toast (mesmo com o outro item permitindo Toast): não cria Toast.
        let released_no_pr_toast = vec![
            silencio::Entregavel {
                item: ci_pend,
                canais: silencio::canais_padrao(Prioridade::Alta),
            },
            silencio::Entregavel {
                item: pr_pend,
                canais: vec![silencio::Canal::Ilha],
            },
        ];
        let avail_toast_only = SurfaceAvailability {
            island_available: false,
            toast_available: true,
            self_chat_enabled: true,
            os_quiet: false,
        };
        let plan_no_toast = plan_vigia_com_situacao(
            &broker,
            &policy,
            &released_no_pr_toast,
            &caladas,
            now,
            ZONE,
            avail_toast_only,
            &sit,
            &pr_ids,
        );
        assert_eq!(plan_no_toast.surface, Some(Surface::SelfChat));
        assert!(plan_no_toast.desktop_pr_plan.is_none());

        // Em os_quiet: itens não-PR continuam no SelfChat e PR não gera plano desktop nem vaza.
        let avail_quiet = SurfaceAvailability {
            os_quiet: true,
            ..avail_all
        };
        let plan_quiet = plan_vigia_com_situacao(
            &broker,
            &policy,
            &released,
            &caladas,
            now,
            ZONE,
            avail_quiet,
            &sit,
            &pr_ids,
        );
        assert_eq!(plan_quiet.surface, Some(Surface::SelfChat));
        assert!(plan_quiet.desktop_pr_plan.is_none());
    }

    // ── P1: canais reais, discreto, fallback vencido e chat próprio ───────────

    fn tudo_disponivel() -> SurfaceAvailability {
        SurfaceAvailability {
            island_available: true,
            toast_available: true,
            self_chat_enabled: true,
            os_quiet: false,
        }
    }

    fn sem_hub() -> Permissoes {
        let mut perm = permissoes::PADRAO.permissoes();
        perm.canais_autorizados.retain(|c| *c != Canal::Hub);
        perm
    }

    #[test]
    fn entrega_que_falha_volta_com_o_mesmo_id_por_outro_canal() {
        let mut state = BrokerState::default();
        let mut missoes = Missoes::carregar(std::path::PathBuf::from("sem-missoes-falha"));
        missoes.adicionar(registro_sintetico("ms-falha", 1));
        let sit = canais::Situacao::default();
        let sem_ilha = SurfaceAvailability {
            island_available: false,
            ..tudo_disponivel()
        };

        // Aviso de missão: o ciclo não acumula ocorrências.
        let avisar = |state: &mut BrokerState, agora| {
            avisar_aprovacoes_com(
                state,
                &missoes,
                agora,
                &sit,
                &sem_hub(),
                sem_ilha,
                Entrega::Incerta,
            )
        };
        let primeiro = avisar(&mut state, 1_000);
        concluir_entrega(&mut state, &primeiro[0].1.ocorrencia_id, false);
        let segundo = avisar(&mut state, 61_000);
        assert_eq!(segundo[0].1.ocorrencia_id, primeiro[0].1.ocorrencia_id);
        assert_ne!(segundo[0].0, primeiro[0].0);
        assert_eq!(state.avisos_de_missao.len(), 1);
        concluir_entrega(&mut state, &segundo[0].1.ocorrencia_id, true);
        assert!(avisar(&mut state, 121_000).is_empty());

        // Passo: a falha agenda a volta pelo ciclo.
        let mut passo = passo_sintetico("p1", Risco::Medio);
        passo.argumentos = serde_json::json!({ "texto": "sintético" });
        let pedir = |state: &mut BrokerState, agora| {
            solicitar_confirmacao_passo_com(
                state,
                &missoes.registros()[0].missao,
                &passo,
                "Confirmar passo",
                false,
                &sit,
                &sem_hub(),
                sem_ilha,
                agora,
                Entrega::Incerta,
            )
        };
        let (id, despacho) = pedir(&mut state, 1_000);
        let (canal, evento) = despacho.unwrap();
        assert!(evento.motivo.contains("sintético"));
        concluir_entrega(&mut state, &id, false);
        assert!(state.passos_sem_canal.contains("ms-falha"));
        let (de_novo, despacho) = pedir(&mut state, 61_000);
        assert_eq!(de_novo, id);
        assert_ne!(despacho.unwrap().0, canal);
        assert_eq!(state.confirmacoes_de_passo.len(), 1);
    }

    #[test]
    fn hub_aberto_recebe_o_pedido_quando_nada_mais_serve() {
        let aviso = aviso_do_broker("cnl-x", true, false, false, i64::MAX);
        let perm = permissoes::PADRAO.permissoes();
        let sit = canais::Situacao::default();
        let escolher =
            |perm: &Permissoes, avail| escolher_canal_confirmacao(&aviso, perm, &sit, avail, 0);
        let nada = SurfaceAvailability::default();
        assert_eq!(escolher(&perm, nada), Some(Canal::Hub));
        assert_eq!(escolher(&sem_hub(), nada), None);
        assert_eq!(escolher(&perm, tudo_disponivel()), Some(Canal::Ilha));
    }

    #[test]
    fn pausa_e_concentracao_absoluta_nao_entregam_e_tentam_depois() {
        let mut state = BrokerState::default();
        let mut missoes = Missoes::carregar(std::path::PathBuf::from("sem-missoes-p1-sit"));
        missoes.adicionar(registro_sintetico("ms-sit", 1));
        let perm = permissoes::PADRAO.permissoes();
        let avail = tudo_disponivel();

        // Pausa global bloqueia aviso de missão e confirmação de passo, sem registrar entrega.
        let pausa = canais::Situacao {
            pausa_global: true,
            ..canais::Situacao::default()
        };
        assert!(avisar_aprovacoes_com(
            &mut state,
            &missoes,
            1_000,
            &pausa,
            &perm,
            avail,
            Entrega::Ok
        )
        .is_empty());
        assert!(state.avisos_de_missao.is_empty());

        let passo = passo_sintetico("p1", Risco::Medio);
        let (oc_pausa, desp_pausa) = solicitar_confirmacao_passo_com(
            &mut state,
            &missoes.registros()[0].missao,
            &passo,
            "Confirmar passo",
            false,
            &pausa,
            &perm,
            avail,
            1_000,
            Entrega::Ok,
        );
        assert!(oc_pausa.is_empty());
        assert!(state.passos_sem_canal.contains("ms-sit"));
        assert!(desp_pausa.is_none());
        assert!(state.confirmacoes_de_passo.is_empty());

        // Concentração absoluta bloqueia inclusive o celular (WhatsApp próprio).
        let conc = canais::Situacao {
            concentracao_absoluta: true,
            fora_do_pc: true,
            ..canais::Situacao::default()
        };
        assert!(avisar_aprovacoes_com(
            &mut state,
            &missoes,
            1_000,
            &conc,
            &perm,
            avail,
            Entrega::Ok
        )
        .is_empty());
        assert!(state.avisos_de_missao.is_empty());
        let (oc_conc, desp_conc) = solicitar_confirmacao_passo_com(
            &mut state,
            &missoes.registros()[0].missao,
            &passo,
            "Confirmar passo",
            false,
            &conc,
            &perm,
            avail,
            1_000,
            Entrega::Ok,
        );
        assert!(oc_conc.is_empty());
        assert!(desp_conc.is_none());

        // Sem canal disponível também não registra como entregue.
        assert!(avisar_aprovacoes_com(
            &mut state,
            &missoes,
            1_000,
            &canais::Situacao::default(),
            &sem_hub(),
            SurfaceAvailability::default(),
            Entrega::Ok,
        )
        .is_empty());
        assert!(state.avisos_de_missao.is_empty());

        // Quando a situação libera, tenta novamente e entrega.
        let entregues = avisar_aprovacoes_com(
            &mut state,
            &missoes,
            2_000,
            &canais::Situacao::default(),
            &perm,
            avail,
            Entrega::Ok,
        );
        assert_eq!(entregues.len(), 1);
        assert_eq!(entregues[0].0, Canal::Ilha);
        assert_eq!(entregues[0].1.tipo, "missao");
        assert!(!entregues[0].1.discreto);
        assert_eq!(entregues[0].1.motivo, "Objetivo sintético ms-sit");
        assert_eq!(entregues[0].1.passo_id, "");
        assert_eq!(entregues[0].1.ferramenta, "");
    }

    #[test]
    fn tela_compartilhada_manda_evento_discreto_sem_motivo_nem_ferramenta() {
        let mut state = BrokerState::default();
        let mut missoes = Missoes::carregar(std::path::PathBuf::from("sem-missoes-p1-disc"));
        missoes.adicionar(registro_sintetico("ms-disc", 1));
        let perm = permissoes::PADRAO.permissoes();
        let avail = tudo_disponivel();
        let sit = canais::Situacao {
            compartilhando_tela: true,
            ..canais::Situacao::default()
        };

        let entregues =
            avisar_aprovacoes_com(&mut state, &missoes, 5_000, &sit, &perm, avail, Entrega::Ok);
        assert_eq!(entregues.len(), 1);
        let (canal, ev_missao) = &entregues[0];
        assert_eq!(*canal, Canal::Ilha);
        assert_eq!(ev_missao.tipo, "missao");
        assert!(ev_missao.discreto);
        assert_eq!(ev_missao.motivo, "");
        assert_eq!(ev_missao.ferramenta, "");
        assert_eq!(ev_missao.passo_id, "");
        assert_eq!(ev_missao.impressao, impressao_em(&missoes, "ms-disc"));

        // Passo em tela compartilhada também vai discreto.
        let passo = passo_sintetico("p-step", Risco::Alto);
        let (_, desp) = solicitar_confirmacao_passo_com(
            &mut state,
            &missoes.registros()[0].missao,
            &passo,
            "Motivo sensível",
            true,
            &sit,
            &perm,
            avail,
            5_000,
            Entrega::Ok,
        );
        let (canal_p, ev_passo) = desp.expect("deve emitir passo discreto");
        assert_eq!(canal_p, Canal::Ilha);
        assert_eq!(ev_passo.tipo, "passo");
        assert!(ev_passo.discreto);
        assert_eq!(ev_passo.motivo, "");
        assert_eq!(ev_passo.ferramenta, "");
        assert_eq!(ev_passo.passo_id, "p-step");
        assert!(ev_passo.risco_alto);
    }

    #[test]
    fn fallback_vencido_ou_com_dado_pessoal_exposto_nao_envia() {
        let mut broker = BrokerState::default();
        let vence_em = 10_000;
        let oc = registrar_entrega_com(&mut broker, Canal::Ilha, Entrega::Incerta, true, vence_em);
        canais::reconciliar(&mut broker.canais, &oc, false);

        // Dado pessoal em tela compartilhada não cai para Windows Toast.
        let sit_comp = canais::Situacao {
            compartilhando_tela: true,
            ..canais::Situacao::default()
        };
        assert_eq!(
            registrar_fallback_com(
                &mut broker,
                &oc,
                Canal::Windows,
                Entrega::Ok,
                &sit_comp,
                5_000
            ),
            ProximaAcao::Nada
        );
        assert_eq!(broker.canais.ocorrencia(&oc).unwrap().tentativas, 1);

        // Após o vencimento, o fallback também não envia nem em canal privado.
        assert_eq!(
            registrar_fallback_com(
                &mut broker,
                &oc,
                Canal::WhatsAppProprio,
                Entrega::Incerta,
                &canais::Situacao::default(),
                vence_em,
            ),
            ProximaAcao::Nada
        );
        assert_eq!(broker.canais.ocorrencia(&oc).unwrap().tentativas, 1);

        // Antes do vencimento, em canal permitido, envia uma vez.
        assert_eq!(
            registrar_fallback_com(
                &mut broker,
                &oc,
                Canal::WhatsAppProprio,
                Entrega::Incerta,
                &canais::Situacao::default(),
                9_000,
            ),
            ProximaAcao::Reconciliar
        );
        assert_eq!(broker.canais.ocorrencia(&oc).unwrap().tentativas, 2);
    }

    #[test]
    fn dois_canais_respondem_e_so_o_primeiro_vale() {
        let mut state = BrokerState::default();
        let mut missoes = Missoes::carregar(std::path::PathBuf::from("sem-missoes-p1-2canais"));
        missoes.adicionar(registro_sintetico("ms-dup", 1));
        let perm = permissoes::PADRAO.permissoes();
        let avail = tudo_disponivel();

        let entregues = avisar_aprovacoes_com(
            &mut state,
            &missoes,
            1_000,
            &canais::Situacao::default(),
            &perm,
            avail,
            Entrega::Ok,
        );
        let oc = entregues[0].1.ocorrencia_id.clone();
        let imp = impressao_em(&missoes, "ms-dup");

        // Primeiro canal (WhatsApp próprio) recusa; segundo (Hub) tenta aprovar depois.
        let (primeira, _) =
            recusar_pelo_chat_proprio_em(&mut state, &mut missoes, &oc, 1, &perm, 2_000);
        assert_eq!(primeira, Aceite::Efeito);
        let (segunda, _) = aplicar_resposta(
            &mut state,
            &mut missoes,
            &pedido_de(Canal::Hub, &oc, 1, Decisao::Aprovar, Some(&imp), 3_000),
            &perm,
        );
        assert!(matches!(segunda, Aceite::Ignorada(_)));
        assert!(!aprovada_em(&missoes, "ms-dup"));
        assert_eq!(
            state.canais.ocorrencia(&oc).unwrap().respostas_duplicadas,
            1
        );
    }

    #[test]
    fn passo_aberto_continua_na_lista_ate_a_resposta_e_o_discreto_vai_vazio() {
        let mut state = BrokerState::default();
        let mut missoes = Missoes::carregar(std::path::PathBuf::from("sem-missoes-abertos"));
        missoes.adicionar(registro_sintetico("ms-ab", 1));
        let m = missoes.registros()[0].missao.clone();
        let perm = permissoes::PADRAO.permissoes();
        let (oc, _) = solicitar_confirmacao_passo_com(
            &mut state,
            &m,
            &m.passos[0],
            "Confirmar passo",
            false,
            &canais::Situacao::default(),
            &perm,
            tudo_disponivel(),
            1_000,
            Entrega::Ok,
        );
        let abertos = passos_abertos_em(&state, &missoes, false, 2_000);
        assert_eq!(abertos.len(), 1);
        assert_eq!(abertos[0].ocorrencia_id, oc);
        assert_eq!(abertos[0].motivo, "Confirmar passo");
        let discreto = passos_abertos_em(&state, &missoes, true, 2_000);
        assert!(discreto[0].motivo.is_empty() && discreto[0].ferramenta.is_empty());

        let (aceite, _) =
            recusar_pelo_chat_proprio_em(&mut state, &mut missoes, &oc, 1, &perm, 3_000);
        assert_eq!(aceite, Aceite::Efeito);
        assert!(passos_abertos_em(&state, &missoes, false, 4_000).is_empty());
    }

    #[test]
    fn recusar_pelo_chat_proprio_nao_aprova_nao_executa_e_lista_pendencias_em_ordem() {
        let mut state = BrokerState::default();
        let mut missoes = Missoes::carregar(std::path::PathBuf::from("sem-missoes-p1-chat"));
        missoes.adicionar(registro_sintetico("ms-c1", 1));
        missoes.adicionar(registro_sintetico("ms-c2", 1));
        let perm = permissoes::PADRAO.permissoes();
        let avail = tudo_disponivel();
        // Dono fora do PC: escolha vai para o WhatsApp próprio.
        let fora = canais::Situacao {
            fora_do_pc: true,
            ..canais::Situacao::default()
        };

        let entregues = avisar_aprovacoes_com(
            &mut state,
            &missoes,
            1_000,
            &fora,
            &perm,
            avail,
            Entrega::Ok,
        );
        assert_eq!(entregues.len(), 2);
        assert!(entregues.iter().all(|(c, _)| *c == Canal::WhatsAppProprio));

        let pendencias = pendencias_em(&state, Some(&missoes), Some(Canal::WhatsAppProprio), 2_000);
        assert_eq!(pendencias.len(), 2);
        // Mais novo primeiro.
        assert_eq!(pendencias[0].ocorrencia_id, entregues[1].1.ocorrencia_id);
        assert_eq!(pendencias[1].ocorrencia_id, entregues[0].1.ocorrencia_id);

        // Vencido não aparece nas pendências.
        assert!(pendencias_em(
            &state,
            Some(&missoes),
            Some(Canal::WhatsAppProprio),
            1_000 + VENCIMENTO_APROVACAO_MS
        )
        .is_empty());

        // Tentativa de aprovar pelo chat próprio é encaminhada ao PC e não aprova.
        let imp1 = impressao_em(&missoes, "ms-c1");
        let (tent_aprovar, _) = aplicar_resposta(
            &mut state,
            &mut missoes,
            &pedido_de(
                Canal::WhatsAppProprio,
                &pendencias[1].ocorrencia_id,
                1,
                Decisao::Aprovar,
                Some(&imp1),
                2_000,
            ),
            &perm,
        );
        assert!(matches!(tent_aprovar, Aceite::EncaminharAoPc(_)));
        assert!(!aprovada_em(&missoes, "ms-c1"));

        // Recusar pelo chat próprio produz efeito sem aprovar a missão.
        let (recusa, foto) = recusar_pelo_chat_proprio_em(
            &mut state,
            &mut missoes,
            &pendencias[1].ocorrencia_id,
            pendencias[1].versao_pedido,
            &perm,
            2_500,
        );
        assert_eq!(recusa, Aceite::Efeito);
        assert!(foto.is_none());
        assert!(!aprovada_em(&missoes, "ms-c1"));
        assert!(
            !state
                .canais
                .ocorrencia(&pendencias[1].ocorrencia_id)
                .unwrap()
                .acao_da_missao_executada
        );
        // Não duplica novo aviso para a versão recusada.
        assert!(avisar_aprovacoes_com(
            &mut state,
            &missoes,
            3_000,
            &fora,
            &perm,
            avail,
            Entrega::Ok
        )
        .is_empty());
        // Só resta a outra pendência aberta.
        let restantes = pendencias_em(&state, Some(&missoes), Some(Canal::WhatsAppProprio), 3_000);
        assert_eq!(restantes, vec![pendencias[0].clone()]);

        // Coordenador nega executar a missão recusada (nunca executa sem aprovação).
        let m1 = missoes
            .registros()
            .iter()
            .find(|r| r.missao.id == "ms-c1")
            .unwrap()
            .missao
            .clone();
        let decisao = missao::decidir_passo(
            &m1,
            &m1.passos[0],
            missao::OrigemChamada::Agendador,
            false,
            true,
            true,
        );
        assert!(matches!(decisao, missao::Decisao::Negar(_)));
    }

    #[test]
    fn what_after_gates_and_logs_under_alert_type_depois_independently_of_follow_up() {
        let now = FakeClock::at(2026, 12, 12, 15, 0).now_ms();
        let p = pend("p-ev-1", What::After, "ev-after-1", now, now - 60_000);
        let broker = BrokerState::default();
        let empty = BTreeMap::new();
        let avail = SurfaceAvailability {
            island_available: true,
            toast_available: true,
            self_chat_enabled: false,
            os_quiet: false,
        };

        // Silenciar `FollowUp` NÃO bloqueia pós-reunião (`What::After`).
        let mut policy_followup_muted = PolicyState::default();
        policy_followup_muted.record(AlertType::FollowUp, None, Outcome::Calou, now);
        let plan_allowed = plan_vigia(
            &broker,
            &policy_followup_muted,
            std::slice::from_ref(&p),
            &empty,
            now,
            TZ,
            avail,
        );
        assert_eq!(plan_allowed.afters.len(), 1);
        assert!(plan_allowed.skipped.is_empty());

        // Entregar `What::After` registra `AlertType::Depois`, nunca `AlertType::FollowUp`.
        record_vigia_delivered(&mut policy_followup_muted, &plan_allowed, now);
        assert!(policy_followup_muted
            .entries
            .iter()
            .any(|e| e.alert_type == AlertType::Depois && e.outcome == Outcome::Mostrou));
        assert!(!policy_followup_muted
            .entries
            .iter()
            .any(|e| e.alert_type == AlertType::FollowUp && e.outcome == Outcome::Mostrou));

        // Silenciar `Depois` bloqueia `What::After` e mantém `FollowUp` livre.
        let mut policy_depois_muted = PolicyState::default();
        policy_depois_muted.record(AlertType::Depois, None, Outcome::Calou, now);
        let plan_blocked = plan_vigia(&broker, &policy_depois_muted, &[p], &empty, now, TZ, avail);
        assert!(plan_blocked.is_empty());
        assert_eq!(plan_blocked.skipped, vec![(AlertType::Depois, None)]);
        assert!(!policy_depois_muted.is_blocked(AlertType::FollowUp, None, now));
    }

    #[test]
    fn routine_delivery_honors_policy_mutes_backoff_auto_pause_and_logs_outcomes() {
        let clock = FakeClock::at(2026, 12, 12, 10, 0);
        let now = clock.now_ms();
        let mut policy = PolicyState::default();

        // Liberado inicialmente.
        assert_eq!(
            evaluate_routine_delivery(&mut policy, "Resumo Matinal", now, TZ),
            RoutinePolicyDecision::Allow
        );

        // Entrega desktop registra Mostrou em entries com alvo opaco.
        record_routine_delivered(&mut policy, "Resumo Matinal", Surface::Toast, now);
        assert_eq!(policy.entries.len(), 1);
        assert_eq!(policy.entries[0].alert_type, AlertType::Rotina);
        assert_eq!(policy.entries[0].outcome, Outcome::Mostrou);
        assert_ne!(
            policy.entries[0].target_hash.as_deref(),
            Some("Resumo Matinal")
        );

        // Entrega SelfChat registra passivo (rollups + passive_shown_counts), sem entries.
        record_routine_delivered(
            &mut policy,
            "Resumo Matinal",
            Surface::SelfChat,
            now + 1_000,
        );
        assert_eq!(policy.entries.len(), 1);
        assert_eq!(
            policy.passive_shown_counts.get(&AlertType::Rotina),
            Some(&1)
        );

        // Mute por rotina bloqueia só essa rotina e registra Outcome::Pulou.
        policy.record(
            AlertType::Rotina,
            Some("Resumo Matinal"),
            Outcome::Calou,
            now + 2_000,
        );
        assert_eq!(
            evaluate_routine_delivery(&mut policy, "Resumo Matinal", now + 3_000, TZ),
            RoutinePolicyDecision::Suppressed
        );
        assert_eq!(policy.skip_counts.get(&AlertType::Rotina), Some(&1));
        assert_eq!(
            evaluate_routine_delivery(&mut policy, "Outra Rotina", now + 3_000, TZ),
            RoutinePolicyDecision::Allow
        );

        // Backoff após 3 dispensas bloqueia toda categoria AlertType::Rotina.
        let mut backoff_policy = PolicyState::default();
        for i in 0..politica::BACKOFF_THRESHOLD {
            backoff_policy.record(
                AlertType::Rotina,
                None,
                Outcome::Dispensou,
                now + i as i64 * 1_000,
            );
        }
        assert_eq!(
            evaluate_routine_delivery(&mut backoff_policy, "Qualquer", now + 5_000, TZ),
            RoutinePolicyDecision::Suppressed
        );
        assert_eq!(backoff_policy.skip_counts.get(&AlertType::Rotina), Some(&1));

        // AutoPause global bloqueia rotinas.
        let mut ap_policy = PolicyState::default();
        for d in 0..politica::AUTO_PAUSE_DAYS {
            ap_policy.record(
                AlertType::BomDia,
                None,
                Outcome::Mostrou,
                now + d as i64 * politica::DAY_MS,
            );
        }
        assert_eq!(
            evaluate_routine_delivery(
                &mut ap_policy,
                "Resumo",
                now + politica::AUTO_PAUSE_DAYS as i64 * politica::DAY_MS,
                TZ,
            ),
            RoutinePolicyDecision::Suppressed
        );
        assert!(ap_policy.is_auto_paused(now + politica::AUTO_PAUSE_DAYS as i64 * politica::DAY_MS));
    }

    #[test]
    fn cross_surface_toast_and_self_chat_feedback_updates_policy_without_false_auto_pause() {
        let clock = FakeClock::at(2026, 12, 1, 9, 0);
        let mut policy = PolicyState::default();
        let broker = BrokerState::default();
        let empty = BTreeMap::new();
        let self_chat_avail = SurfaceAvailability {
            island_available: false,
            toast_available: true,
            self_chat_enabled: true,
            os_quiet: false,
        };

        // 6 dias seguidos de entrega via SelfChat registram passive_shown e rollups sem disparar AutoPause.
        for _ in 0..6 {
            let now = clock.now_ms();
            let plan = plan_vigia(
                &broker,
                &policy,
                &[pend("s1", What::Summary, "resumo", now, 0)],
                &empty,
                now,
                TZ,
                self_chat_avail,
            );
            assert_eq!(plan.surface, Some(Surface::SelfChat));
            record_vigia_delivered(&mut policy, &plan, now);
            assert!(!policy.evaluate_auto_pause(now, TZ));
            clock.advance_min(24 * 60);
        }
        assert_eq!(
            policy.passive_shown_counts.get(&AlertType::Resumo),
            Some(&6)
        );
        assert!(!policy.is_auto_paused(clock.now_ms()));

        // Toast click e dismissal gravam Clicou e Dispensou no mesmo PolicyState.
        let t = clock.now_ms();
        let targets = vec![(AlertType::Rotina, Some("rotina-diaria".to_string()))];
        record_toast_outcome_in(&mut policy, &targets, Outcome::Clicou, t);
        record_toast_outcome_in(&mut policy, &targets, Outcome::Dispensou, t + 1_000);
        assert!(policy
            .entries
            .iter()
            .any(|e| e.alert_type == AlertType::Rotina && e.outcome == Outcome::Clicou));
        assert!(policy
            .entries
            .iter()
            .any(|e| e.alert_type == AlertType::Rotina && e.outcome == Outcome::Dispensou));

        // Respostas no SelfChat (engajamento, dispensa e adiamento) atualizam o mesmo ledger.
        record_self_chat_reply_in(
            &mut policy,
            AlertType::Waiting,
            None,
            SelfChatReplyOutcome::Engaged,
            t + 2_000,
        );
        record_self_chat_reply_in(
            &mut policy,
            AlertType::Rotina,
            Some("rotina-diaria"),
            SelfChatReplyOutcome::Snoozed,
            t + 3_000,
        );
        assert!(policy
            .entries
            .iter()
            .any(|e| e.alert_type == AlertType::Waiting && e.outcome == Outcome::Clicou));
        assert_eq!(
            policy.block_kind(AlertType::Rotina, Some("rotina-diaria"), t + 4_000),
            politica::BlockKind::Snoozed
        );
    }
}
