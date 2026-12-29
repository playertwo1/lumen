// O Lumen pró-ativo (J6, D22, D25, D27, D28): avisa conversa esperando, cobra promessas do dono e
// sugere por regra, na dose combinada, na ilha e no Windows Toast. **Propõe; não grava nem envia
// nada**: dispensar, marcar como feita ou preencher a data de uma promessa são cliques do dono.
//
// Mapa:
// - `dose`     o relógio, o silêncio e o agrupamento (J6.4);
// - `promessa` a frase do dono que vira promessa (J6.2);
// - `sugestao` as regras de sugestão (J6.3);
// - `estado`   o que persiste (ids, datas, estados; nunca texto);
// - `motor`    o `tick` que junta tudo, testável com relógio falso.
//
// CPU (D10): não há timer aqui. `after_cycle` é chamado no fim do ciclo de 60 s que a ponte pessoal
// já tem; sem a ponte ligada, nada roda. Um teste varre estes arquivos atrás de qualquer timer.
//
// Privacidade (D2, D24): o log recebe só contagens ("proativo: avisos urgentes=1 grupo=2"). O texto
// de conversas só é lido da cópia cifrada para a janela do Hub; o toast e a ilha são genéricos.

pub mod broker;
pub mod canais;
pub mod coordenador;
pub mod cotas_escolha;
pub mod dose;
pub mod escolha;
pub mod escolha_hub;
pub mod estado;
pub mod fixadas;
pub mod memoria;
pub mod memoria_hub;
pub mod missao;
pub mod motor;
pub mod observacao;
pub mod observacao_vigia;
pub mod pauta_avisada;
pub mod permissoes;
pub mod politica;
pub mod promessa;
pub mod proposta;
pub mod proposta_hub;
pub mod reserva;
pub mod silencio;
pub mod sugestao;

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{LazyLock, Mutex, MutexGuard, PoisonError};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

use self::dose::{Clock, Kind, SystemClock};
use self::estado::{hash_id, AState, Aviso, PState, RuleKind, State, SuppressionRule};
use self::motor::Env;
use crate::tasks::model::{local_parts_at, TODO_TIME_ZONE};
use crate::vigia::pauta::Sinal;
use crate::whatsapp::kanban::{self, Column};
use crate::whatsapp::resposta::{self, Effective, Status};
use crate::whatsapp::store::Store;

const ZONE: &str = TODO_TIME_ZONE;
/// Quanto de uma mensagem a tela do Hub mostra.
const EXCERPT_CHARS: usize = 200;

struct Runtime {
    state: State,
    held: Vec<Aviso>,
}

static RUNTIME: LazyLock<Mutex<Runtime>> = LazyLock::new(|| {
    let mut state = estado::load_from(&estado::dir());
    let mut settings = crate::settings::load();
    let now = SystemClock.now_ms();
    let (mut state_changed, _) = politica::with_policy_mut(|policy| {
        migrate_legacy_estado(&mut state, policy, &settings.fala_caladas, now)
    });
    if clear_migrated_instrucao_caladas(&mut settings.fala_caladas) {
        let _ = crate::settings::save(&settings);
    }
    if silencio::migrar_horario_legado_no_app(&mut state) {
        state_changed = true;
    }
    if state_changed {
        persist(&state);
    }
    Mutex::new(Runtime {
        state,
        held: Vec::new(),
    })
});

/// Ordem dos travamentos: primeiro a cópia cifrada (`pessoal::with_store`), depois este estado,
/// depois `vigia`, por último o broker compartilhado.
fn runtime() -> MutexGuard<'static, Runtime> {
    RUNTIME.lock().unwrap_or_else(PoisonError::into_inner)
}

/// J9: o silêncio do dono (fonte única em `Silencio`), para o resumo e os vigias.
pub(crate) fn quiet() -> crate::agenda::plano::Quiet {
    match silencio::horario_no_app() {
        Some((ini, fim)) => crate::agenda::plano::Quiet {
            start_hour: if ini == 0 { 24 } else { (ini / 60) as i64 },
            end_hour: (fim / 60) as i64,
        },
        None => crate::agenda::plano::Quiet {
            start_hour: 24,
            end_hour: 0,
        },
    }
}

fn is_chat_muted_in(
    state: &State,
    policy: Option<&politica::PolicyState>,
    chat_id: &str,
    now_ms: i64,
) -> bool {
    state.is_chat_muted(chat_id) || policy.is_some_and(|p| p.is_chat_muted(chat_id, now_ms))
}

/// Contagens do WhatsApp para o resumo do dia (J9.1): conversas esperando você e conversas esperando
/// o outro, excluindo conversas silenciadas. Deve ser chamado dentro de `pessoal::with_store` para
/// preservar a ordem de travamentos (`with_store` antes de `proativo::runtime()`).
pub(crate) fn summary_chat_counts(store: &Store, now_ms: i64) -> (usize, usize) {
    let rt = runtime();
    politica::with_policy(|policy| {
        summary_chat_counts_with_state_and_policy(store, &rt.state, Some(policy), now_ms)
    })
}

/// Itens do WhatsApp aguardando resposta do outro, para o resumo do dia (só nome e dias).
pub(crate) fn summary_waiting_other_items(
    store: &Store,
    now_ms: i64,
) -> Vec<crate::vigia::resumo::WaitingOtherItem> {
    let rt = runtime();
    politica::with_policy(|policy| {
        motor::waiting_other_items(store, &rt.state, Some(policy), now_ms)
    })
}

/// Conversas do WhatsApp esperando resposta sua, para ações preparadas do resumo do dia.
pub(crate) fn summary_waiting_reply_items(
    store: &Store,
    now_ms: i64,
) -> Vec<crate::vigia::resumo::WaitingReplyItem> {
    let rt = runtime();
    politica::with_policy(|policy| {
        motor::waiting_reply_items(store, &rt.state, Some(policy), now_ms)
    })
}

/// Promessas em aberto (Open ou Reminded), excluindo conversas silenciadas, para o resumo e a pauta
/// do dia. Preserva a ordem de travamentos (`with_store` antes de `proativo::runtime()`).
pub(crate) fn open_promises_summary(now_ms: i64) -> Vec<crate::vigia::resumo::OpenPromiseItem> {
    let open: Vec<estado::Promise> = {
        let rt = runtime();
        politica::with_policy(|policy| {
            rt.state
                .promises
                .iter()
                .filter(|p| {
                    matches!(p.state, PState::Open | PState::Reminded)
                        && !is_chat_muted_in(&rt.state, Some(policy), &p.chat_id, now_ms)
                })
                .cloned()
                .collect()
        })
    };
    if open.is_empty() {
        return Vec::new();
    }
    let mail_snap = crate::mail::nativo::followup::cached_snapshot();
    let names: Vec<String> = crate::whatsapp::pessoal::with_store(|store| {
        open.iter()
            .map(|p| {
                if p.channel == estado::PromiseChannel::Email {
                    mail_snap
                        .as_ref()
                        .and_then(|s| {
                            s.sent
                                .iter()
                                .find(|m| m.thread_opaque_id == p.chat_id)
                                .map(|m| m.recipient_name.clone())
                        })
                        .unwrap_or_else(|| "E-mail".to_string())
                } else {
                    locate(store, &p.chat_id)
                        .map(|l| l.name)
                        .unwrap_or_default()
                }
            })
            .collect()
    })
    .unwrap_or_else(|| {
        open.iter()
            .map(|p| {
                if p.channel == estado::PromiseChannel::Email {
                    mail_snap
                        .as_ref()
                        .and_then(|s| {
                            s.sent
                                .iter()
                                .find(|m| m.thread_opaque_id == p.chat_id)
                                .map(|m| m.recipient_name.clone())
                        })
                        .unwrap_or_else(|| "E-mail".to_string())
                } else {
                    String::new()
                }
            })
            .collect()
    });
    open.into_iter()
        .zip(names)
        .map(|(p, contact)| crate::vigia::resumo::OpenPromiseItem {
            id: p.id,
            chat_id: p.chat_id,
            contact,
            date: p.date,
            why: p.why,
        })
        .collect()
}

/// Limite configurado de dias sem resposta para cobrança (WhatsApp e e-mail pessoal).
pub(crate) fn followup_days() -> i64 {
    runtime().state.followup_days()
}

/// Se o id opaco (conversa ou contato/conversa de e-mail) está silenciado nas regras do pró-ativo.
pub(crate) fn is_muted_id(id: &str) -> bool {
    let rt = runtime();
    let now_ms = SystemClock.now_ms();
    politica::with_policy(|policy| is_chat_muted_in(&rt.state, Some(policy), id, now_ms))
}

#[cfg(test)]
pub(crate) fn summary_chat_counts_with_state(
    store: &Store,
    state: &State,
    now_ms: i64,
) -> (usize, usize) {
    summary_chat_counts_with_state_and_policy(store, state, None, now_ms)
}

fn summary_chat_counts_with_state_and_policy(
    store: &Store,
    state: &State,
    policy: Option<&politica::PolicyState>,
    now_ms: i64,
) -> (usize, usize) {
    let waiting = store
        .chat_ids()
        .iter()
        .filter(|c| {
            !is_chat_muted_in(state, policy, &kanban::card_id(c), now_ms)
                && kanban::column_of(store, c) == Some(Column::NeedsYou)
                && resposta::effective(store, c) == Effective::Needs
        })
        .count();
    let threshold_days = state.followup_days();
    let waiting_other = store
        .chat_ids()
        .iter()
        .filter(|chat| {
            !is_chat_muted_in(state, policy, &kanban::card_id(chat), now_ms)
                && motor::is_waiting_other(store, chat, now_ms, threshold_days)
        })
        .count();
    (waiting, waiting_other)
}

/// AP01.3: as conversas da pauta do dia, cada uma com o id do cartão (hash do id da conversa) e o
/// sinal. Sem silenciadas e sem as que já foram respondidas. Deve ser chamado dentro de
/// `pessoal::with_store`, como `summary_chat_counts`. Não guarda nem devolve texto de mensagem.
pub(crate) fn conversas_da_pauta(store: &Store, now_ms: i64) -> Vec<(String, Sinal)> {
    let rt = runtime();
    politica::with_policy(|policy| {
        conversas_da_pauta_with_state_and_policy(store, &rt.state, Some(policy), now_ms)
    })
}

#[cfg(test)]
pub(crate) fn conversas_da_pauta_with_state(
    store: &Store,
    state: &State,
    now_ms: i64,
) -> Vec<(String, Sinal)> {
    conversas_da_pauta_with_state_and_policy(store, state, None, now_ms)
}

fn conversas_da_pauta_with_state_and_policy(
    store: &Store,
    state: &State,
    policy: Option<&politica::PolicyState>,
    now_ms: i64,
) -> Vec<(String, Sinal)> {
    let threshold_days = state.followup_days();
    store
        .chat_ids()
        .iter()
        .filter_map(|chat| {
            let cartao = kanban::card_id(chat);
            if is_chat_muted_in(state, policy, &cartao, now_ms) {
                return None;
            }
            // Mesma regra da contagem "esperando você": coluna "Precisa de você" e veredito.
            let precisa = if kanban::column_of(store, chat) == Some(Column::NeedsYou) {
                match resposta::effective(store, chat) {
                    Effective::Needs => Some(Sinal::DevoResponder),
                    Effective::Pending => Some(Sinal::OrigemAmbigua),
                    Effective::NoReply => None,
                }
            } else {
                None
            };
            let sinal = precisa.or_else(|| {
                motor::is_waiting_other(store, chat, now_ms, threshold_days)
                    .then_some(Sinal::AguardoResposta)
            })?;
            Some((cartao, sinal))
        })
        .collect()
}

/// Se o horário de silêncio AP05 configurado pelo dono vale agora (fonte única em `SILENCIO`).
pub(crate) fn is_quiet_now() -> bool {
    silencio::em_horario_no_app(SystemClock.now_ms())
}

/// Detalhe estruturado em memória de uma promessa em aberto para briefings de reunião (zero PII em log/disco).
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct MeetingPromiseDetail {
    pub channel: estado::PromiseChannel,
    pub date: Option<String>,
    pub why: Option<String>,
    pub reminded: bool,
}

/// Lista detalhes estruturados das promessas em aberto (`Open` ou `Reminded`) ligadas aos ids
/// informados (conversas do WhatsApp e threads de e-mail pessoal).
pub(crate) fn open_promise_details_of(target_ids: &[String]) -> Vec<MeetingPromiseDetail> {
    if target_ids.is_empty() {
        return Vec::new();
    }
    open_promise_details_in(&runtime().state, target_ids)
}

pub(crate) fn open_promise_details_in(
    state: &State,
    target_ids: &[String],
) -> Vec<MeetingPromiseDetail> {
    state
        .promises
        .iter()
        .filter(|p| {
            matches!(p.state, PState::Open | PState::Reminded) && target_ids.contains(&p.chat_id)
        })
        .map(|p| MeetingPromiseDetail {
            channel: p.channel,
            date: p.date.clone(),
            why: p.why.clone(),
            reminded: p.state == PState::Reminded,
        })
        .collect()
}

#[cfg(test)]
fn open_promises_in(state: &State, chat_ids: &[String]) -> usize {
    state
        .promises
        .iter()
        .filter(|p| {
            matches!(p.state, PState::Open | PState::Reminded) && chat_ids.contains(&p.chat_id)
        })
        .count()
}

fn persist(state: &State) {
    if !estado::save_to(&estado::dir(), state) {
        crate::log::line("proativo: não foi possível gravar o estado");
    }
}

// ── O ciclo ───────────────────────────────────────────────────────────────────

/// Migra o campo legado `State::auto_paused` para `politica::PolicyState` e limpa o campo em `State`.
/// Devolve `(state_changed, policy_changed)`.
pub(crate) fn migrate_legacy_auto_pause(
    state: &mut State,
    policy: &mut politica::PolicyState,
    now_ms: i64,
) -> (bool, bool) {
    if !state.auto_paused {
        return (false, false);
    }
    let policy_changed = policy.adopt_legacy_auto_pause(now_ms);
    state.auto_paused = false;
    state.avisos.retain(|a| a.kind != Kind::AutoPaused);
    (true, policy_changed)
}

/// Migra todo o legado de `estado::State` (`auto_paused`, `rules`, `useful_count`/`not_useful_count`)
/// e `settings.falaCaladas` para `politica::PolicyState` como fonte única de verdade.
/// Devolve `(state_changed, policy_changed)`.
pub(crate) fn migrate_legacy_estado(
    state: &mut State,
    policy: &mut politica::PolicyState,
    caladas: &std::collections::BTreeMap<String, i64>,
    now_ms: i64,
) -> (bool, bool) {
    let (mut state_changed, mut policy_changed) = migrate_legacy_auto_pause(state, policy, now_ms);
    if policy.adopt_legacy_feedback(state.useful_count, state.not_useful_count) {
        policy_changed = true;
    }
    if !state.rules.is_empty() {
        if policy.adopt_legacy_suppression_rules(&state.rules, now_ms) {
            policy_changed = true;
        }
        state.rules.clear();
        state_changed = true;
    }
    if policy.adopt_legacy_caladas(caladas, now_ms) {
        policy_changed = true;
    }
    (state_changed, policy_changed)
}

/// Remove chaves legadas `"instrucao:<id>"` de `settings.fala_caladas` depois que
/// `migrate_legacy_estado` já as incorporou em `PolicyState`, evitando recriação após exclusão.
pub(crate) fn clear_migrated_instrucao_caladas(
    caladas: &mut std::collections::BTreeMap<String, i64>,
) -> bool {
    let before = caladas.len();
    caladas.retain(|key, _| !key.starts_with("instrucao:"));
    caladas.len() != before
}

/// Coleta os pares `(AlertType, target)` elegíveis para `Outcome::Mostrou` de acordo com o plano
/// entregue pelo broker (excluindo `Kind::Waiting` quando `plan.waiting == 0`), incluindo os
/// avisos retidos que foram liberados neste ciclo.
pub(crate) fn collect_mostrou_items(
    out: &motor::Released,
    liberados: &[silencio::Aviso],
    plan: &broker::ProativoPlan,
) -> Vec<(politica::AlertType, Option<String>)> {
    let mut items = Vec::new();
    record_delivered_mostrou(out, liberados, plan, |alert_type, target| {
        items.push((alert_type, target.map(str::to_string)));
    });
    items
}

/// Registra `Outcome::Mostrou` apenas quando `broker::deliver_proativo` entregou numa superfície e
/// somente para categorias com contagem entregue maior que zero (excluindo `Kind::Waiting` quando
/// `plan.waiting == 0`).
fn record_delivered_mostrou(
    out: &motor::Released,
    liberados: &[silencio::Aviso],
    plan: &broker::ProativoPlan,
    mut record: impl FnMut(politica::AlertType, Option<&str>),
) {
    if plan.surface.is_none() {
        return;
    }
    if plan.waiting > 0 {
        for a in &out.urgent {
            if let Some(alert_type) = politica::AlertType::from_kind(a.kind) {
                let target = (!a.chat_id.is_empty()).then_some(a.chat_id.as_str());
                record(alert_type, target);
            }
        }
        for a in liberados
            .iter()
            .filter(|a| a.prioridade == silencio::Prioridade::Alta)
        {
            if let Some(alert_type) = a.tipo_alerta {
                record(alert_type, a.alvo_opaco.as_deref());
            }
        }
    }
    if plan.others > 0 {
        for a in &out.group {
            if a.kind == Kind::Waiting && plan.waiting == 0 {
                continue;
            }
            if let Some(alert_type) = politica::AlertType::from_kind(a.kind) {
                let target = (!a.chat_id.is_empty()).then_some(a.chat_id.as_str());
                record(alert_type, target);
            }
        }
        for a in liberados
            .iter()
            .filter(|a| a.prioridade != silencio::Prioridade::Alta)
        {
            if let Some(alert_type) = a.tipo_alerta {
                if alert_type == politica::AlertType::Waiting && plan.waiting == 0 {
                    continue;
                }
                record(alert_type, a.alvo_opaco.as_deref());
            }
        }
    }
}

/// Intervalo mínimo entre passadas de manutenção vindas de laços diferentes (`vigia`, `mail` e
/// WhatsApp), evitando trabalho repetido em ciclos sobrepostos.
const HOUSEKEEPING_DEBOUNCE_MS: i64 = 30_000;

/// Timestamp da última manutenção executada (`after_cycle` ou `housekeeping_cycle`).
static LAST_HOUSEKEEPING_MS: AtomicI64 = AtomicI64::new(i64::MIN);

/// Reserva a janela de manutenção no instante `now_ms`. Devolve `true` se já se passaram pelo menos
/// `min_interval_ms` desde a última execução (ou se é a primeira execução / o relógio recuou).
fn claim_housekeeping_slot(slot: &AtomicI64, now_ms: i64, min_interval_ms: i64) -> bool {
    let mut prev = slot.load(Ordering::Acquire);
    loop {
        if prev != i64::MIN && now_ms >= prev && now_ms.saturating_sub(prev) < min_interval_ms {
            return false;
        }
        match slot.compare_exchange_weak(prev, now_ms, Ordering::AcqRel, Ordering::Acquire) {
            Ok(_) => return true,
            Err(actual) => prev = actual,
        }
    }
}

fn is_whatsapp_routine_suggestion_key(key: &str) -> bool {
    !key.starts_with("sug:agenda:")
        && !key.starts_with("sug:rot-mail:")
        && !key.starts_with("sug:rot-task:")
        && !key.starts_with("sug:rot-manual:")
}

/// Preserva itens segurados exclusivos do WhatsApp quando a manutenção roda sem a cópia aberta.
fn merge_housekeeping_held(existing: &[Aviso], housekeeping_held: &[Aviso]) -> Vec<Aviso> {
    let mut merged: Vec<Aviso> = existing
        .iter()
        .filter(|a| {
            a.kind == Kind::Waiting
                || (a.kind == Kind::FollowUp && !a.chat_id.starts_with("em-"))
                || (a.kind == Kind::Suggestion && is_whatsapp_routine_suggestion_key(&a.key))
        })
        .cloned()
        .collect();
    merged.extend(housekeeping_held.iter().cloned());
    merged
}

fn collect_task_samples() -> Vec<sugestao::TaskSample> {
    crate::tasks::all_open_and_done()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|item| {
            let ts = crate::mail::nativo::iso_para_ms(&item.created_at)?;
            Some(sugestao::TaskSample {
                task_id: item.id,
                title: item.text,
                ts,
                has_recurrence: item.recurrence.is_some(),
            })
        })
        .collect()
}

fn collect_manual_runs() -> Vec<sugestao::ManualRun> {
    crate::rotinas::execucoes_manuais_em_memoria()
        .into_iter()
        .map(|e| sugestao::ManualRun {
            routine_id: e.rotina_id,
            week: e.semana,
            weekday: e.dia_semana,
            hour: e.hora,
        })
        .collect()
}

fn tick_in_runtime(
    store: Option<&Store>,
    now: i64,
    quota: Status,
    proposals: Option<&[String]>,
    auto_paused: bool,
    held_changed: &mut bool,
) -> motor::Released {
    let mail_snapshot = crate::mail::nativo::followup::cached_snapshot();
    let task_samples = if proposals.is_some() {
        collect_task_samples()
    } else {
        Vec::new()
    };
    let manual_runs = if proposals.is_some() {
        collect_manual_runs()
    } else {
        Vec::new()
    };
    let mut rt = runtime();
    let env = Env {
        now_ms: now,
        zone: ZONE,
        quota,
        proposals,
        auto_paused,
        email_snapshot: mail_snapshot.as_ref(),
        tasks: &task_samples,
        manual_runs: &manual_runs,
    };
    let out = broker::with_doser(|doser| match store {
        Some(store) => motor::tick(store, &mut rt.state, doser, &env),
        None => motor::tick_housekeeping(&mut rt.state, doser, &env),
    });
    if out.changed {
        persist(&rt.state);
    }
    let next_held = if store.is_some() {
        out.held.clone()
    } else {
        merge_housekeeping_held(&rt.held, &out.held)
    };
    *held_changed = rt.held != next_held;
    rt.held = next_held;
    out
}

fn run_cycle(app: &AppHandle, now: i64, scan_whatsapp: bool) {
    broker::tentar_pendentes(app);
    if politica::evaluate_auto_pause_now(now) {
        let _ = app.emit_to("island", "proativo-pausa", ());
        let _ = app.emit("proativo-changed", ());
    }
    let auto_paused = politica::is_auto_paused_now();
    let want = motor::wants_suggestions(&runtime().state, now);
    // As propostas da J4 abrem a cópia por conta própria: lidas antes de pegar a cópia aqui.
    let proposals = want.then(crate::agenda::pending_proposal_ids);
    let quota = resposta::status();
    let mut held_changed = false;
    let out = if scan_whatsapp {
        crate::whatsapp::pessoal::with_store(|store| {
            tick_in_runtime(
                Some(store),
                now,
                quota,
                proposals.as_deref(),
                auto_paused,
                &mut held_changed,
            )
        })
        .unwrap_or_else(|| {
            tick_in_runtime(
                None,
                now,
                quota,
                proposals.as_deref(),
                auto_paused,
                &mut held_changed,
            )
        })
    } else {
        tick_in_runtime(
            None,
            now,
            quota,
            proposals.as_deref(),
            auto_paused,
            &mut held_changed,
        )
    };
    for a in &out.blocked {
        if let Some(alert_type) = politica::AlertType::from_kind(a.kind) {
            let target = (!a.chat_id.is_empty()).then_some(a.chat_id.as_str());
            politica::record_now(alert_type, target, politica::Outcome::Pulou);
        }
    }
    // AP05.3: retidos de um modo que terminou saem no primeiro ciclo depois do fim, mesmo sem aviso novo.
    let liberar = silencio::liberacao_devida_no_app(silencio::PREFIXO_PROATIVO, now);
    if out.count() > 0 || liberar {
        let _ = broker::deliver_proativo(app, &out, now);
    } else if held_changed {
        let _ = app.emit("proativo-changed", ());
    }
    let app_for_routines = app.clone();
    tauri::async_runtime::spawn(async move {
        let _ = broker::flush_held_routine_notices(&app_for_routines).await;
    });
    // AP05a: consolidação diária da memória, na primeira passada depois da virada (sem timer novo).
    memoria_hub::consolidar_no_ciclo(now);
    // Sinais comportamentais determinísticos dos alertas (sem IA, sem timer novo, zero PII).
    for (alert_type, allow) in politica::inferred_alert_preferences_now(now) {
        let sinal = memoria_hub::sinal_politica_alerta(alert_type, allow, now);
        let _ = memoria_hub::registrar_inferencia_no_app(sinal, now);
    }
}

/// Manutenção pró-ativa independente do WhatsApp: avalia pausa automática, promessas devidas,
/// propostas da J4, cota, liberação de retidos do silêncio e consolidação diária da memória.
/// Chamada pelos laços já existentes (`vigia::cycle` e `mail::poll`), com debounce atômico e sem
/// criar timer nem tarefa de fundo (D10).
pub fn housekeeping_cycle(app: &AppHandle) {
    let now = SystemClock.now_ms();
    if !claim_housekeeping_slot(&LAST_HOUSEKEEPING_MS, now, HOUSEKEEPING_DEBOUNCE_MS) {
        return;
    }
    run_cycle(app, now, false);
}

/// Chamado no fim de cada ciclo de leitura da ponte pessoal (o de 60 s). Sem a cópia aberta, ainda
/// executa a manutenção independente do WhatsApp. Não cria timer nem tarefa de fundo.
pub fn after_cycle(app: &AppHandle) {
    let now = SystemClock.now_ms();
    LAST_HOUSEKEEPING_MS.store(now, Ordering::Release);
    run_cycle(app, now, true);
}

/// Chamado após a transcrição local de um áudio do WhatsApp: avalia apenas a mensagem recém-transcrita
/// para detecção de promessa dentro de `PROMISE_WINDOW_MS`, independente de `SCAN_OVERLAP_MS`.
/// Preserva a ordem de travamentos (`pessoal::with_store` antes de `runtime()`), sem timer nem thread.
pub fn on_transcribed_message(app: &AppHandle, chat: &str, msg_id: &str) {
    let now = SystemClock.now_ms();
    let added = crate::whatsapp::pessoal::with_store(|store| {
        motor::scan_single_promise(store, &mut runtime().state, chat, msg_id, now, ZONE)
    })
    .unwrap_or(false);
    if added {
        // Fora da trava da cópia do WhatsApp: gravar em disco não segura a leitura das conversas.
        persist(&runtime().state);
        let _ = app.emit("proativo-changed", ());
    }
}

/// O texto do toast: sempre genérico.
pub fn toast_text(waiting: usize, others: usize) -> (String, String) {
    use crate::i18n::{t, tf};
    let title = t("Lumen notice");
    let first = match waiting {
        0 => String::new(),
        1 => t("A conversation is waiting for your reply."),
        n => tf(
            "{n} conversations are waiting for your reply.",
            &[("n", &n.to_string())],
        ),
    };
    let second = if others > 0 {
        tf(
            "{n} new notices: promises and suggestions.",
            &[("n", &others.to_string())],
        )
    } else {
        String::new()
    };
    let body = [first, second]
        .into_iter()
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    (title, body)
}

// ── A visão do Hub ────────────────────────────────────────────────────────────

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Message {
    pub who: &'static str,
    pub text: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AvisoView {
    pub id: String,
    pub kind: Kind,
    /// "agenda" ou "rotina" nas sugestões.
    pub sub: &'static str,
    pub at_ms: i64,
    pub name: String,
    /// A frase a que o aviso se refere (a última da outra pessoa, a do dono…), só para a tela.
    pub text: String,
    /// A conversa esperando tem rascunho pronto no quadro.
    pub has_draft: bool,
    /// Em que semanas a mesma resposta se repete (só "rotina").
    pub promise_id: String,
    /// Canal de origem ("email" ou "whatsapp").
    pub channel: &'static str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PromiseView {
    pub id: String,
    pub name: String,
    pub date: Option<String>,
    pub why: Option<String>,
    pub state: PState,
    pub said: String,
    pub context: Vec<Message>,
    /// Canal de origem ("email" ou "whatsapp").
    pub channel: &'static str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatView {
    pub chat_id: String,
    pub name: String,
    pub hours: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuleView {
    pub id: String,
    pub kind: RuleKind,
    /// Nome da conversa resolvido em tempo de leitura a partir da cópia cifrada (só em `MuteChat`).
    pub name: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub avisos: Vec<AvisoView>,
    pub held: Vec<AvisoView>,
    pub promises: Vec<PromiseView>,
    pub chats: Vec<ChatView>,
    pub rules: Vec<RuleView>,
    pub quiet_start: i64,
    pub quiet_end: i64,
    pub is_quiet: bool,
    pub auto_paused: bool,
    pub default_hours: i64,
    pub group_hours: i64,
    pub followup_days: i64,
    pub default_followup_days: i64,
    /// "ok", "noQuota", "noBrain" ou "idle": o mesmo estado do cérebro do quadro.
    pub brain: &'static str,
}

fn excerpt(text: &str) -> String {
    text.chars().take(EXCERPT_CHARS).collect()
}

struct Located<'a> {
    name: String,
    copy: &'a crate::whatsapp::store::ChatCopy,
    chat: String,
}

fn locate<'a>(store: &'a Store, chat_id: &str) -> Option<Located<'a>> {
    store
        .chat_ids()
        .into_iter()
        .find(|c| kanban::card_id(c) == chat_id)
        .and_then(|chat| {
            let copy = store.chat(&chat)?;
            let name = if copy.name.trim().is_empty() {
                crate::whatsapp::model::display_number(&chat)
            } else {
                copy.name.clone()
            };
            Some(Located { name, copy, chat })
        })
}

fn promise_view(
    store: Option<&Store>,
    mail: Option<&crate::mail::nativo::followup::PersonalMailSnapshot>,
    p: &estado::Promise,
) -> PromiseView {
    let (name, said, context) = if p.channel == estado::PromiseChannel::Email {
        let found = mail.and_then(|s| {
            s.sent
                .iter()
                .find(|m| m.thread_opaque_id == p.chat_id && m.msg_opaque_id == p.msg_id)
                .or_else(|| s.sent.iter().find(|m| m.thread_opaque_id == p.chat_id))
        });
        match found {
            Some(m) => {
                let name = if m.recipient_name.trim().is_empty() {
                    "E-mail".to_string()
                } else {
                    m.recipient_name.clone()
                };
                let cleaned = promessa::clean_email_text(&m.preview);
                let said = if !cleaned.is_empty() {
                    excerpt(&cleaned)
                } else {
                    excerpt(&m.subject)
                };
                let context = if m.subject.trim().is_empty() {
                    Vec::new()
                } else {
                    vec![Message {
                        who: "me",
                        text: format!("Assunto: {}", excerpt(m.subject.trim())),
                    }]
                };
                (name, said, context)
            }
            None => ("E-mail".to_string(), String::new(), Vec::new()),
        }
    } else {
        match store.and_then(|s| locate(s, &p.chat_id)) {
            Some(loc) => {
                let at = loc.copy.messages.iter().position(|m| m.id == p.msg_id);
                let said = at
                    .map(|i| excerpt(&loc.copy.messages[i].text))
                    .unwrap_or_default();
                let context = at
                    .map(|i| {
                        loc.copy.messages[i.saturating_sub(2)..i]
                            .iter()
                            .map(|m| Message {
                                who: if m.from_me { "me" } else { "them" },
                                text: excerpt(&m.text),
                            })
                            .collect()
                    })
                    .unwrap_or_default();
                (loc.name, said, context)
            }
            None => (String::new(), String::new(), Vec::new()),
        }
    };
    let channel = promise_reply_channel(p.channel).as_str();
    PromiseView {
        id: p.id.clone(),
        name,
        date: p.date.clone(),
        why: p.why.clone(),
        state: p.state,
        said,
        context,
        channel,
    }
}

fn parse_manual_ref_id(ref_id: &str) -> Option<(&str, u8, u8)> {
    let (routine_id, slot) = ref_id.rsplit_once('@')?;
    if routine_id.trim().is_empty() {
        return None;
    }
    let (day_s, hour_s) = slot.split_once(':')?;
    let weekday: u8 = day_s.parse().ok()?;
    let hour: u8 = hour_s.parse().ok()?;
    if weekday > 6 || hour > 23 {
        return None;
    }
    Some((routine_id, weekday, hour))
}

fn weekday_label_pt(weekday: u8) -> &'static str {
    match weekday {
        0 => "segundas",
        1 => "terças",
        2 => "quartas",
        3 => "quintas",
        4 => "sextas",
        5 => "sábados",
        6 => "domingos",
        _ => "toda semana",
    }
}

fn aviso_view(
    store: Option<&Store>,
    mail: Option<&crate::mail::nativo::followup::PersonalMailSnapshot>,
    tasks: Option<&[crate::tasks::model::TodoItem]>,
    routines: Option<&[crate::rotinas::modelo::Rotina]>,
    state: &State,
    a: &Aviso,
    now: i64,
) -> AvisoView {
    let loc = store.and_then(|s| locate(s, &a.chat_id));
    let mut name = loc.as_ref().map(|l| l.name.clone()).unwrap_or_default();
    let mut text = String::new();
    let mut has_draft = false;
    let mut sub = "";
    let mut channel = followup_draft_channel(&a.chat_id).as_str();
    match a.kind {
        Kind::FollowUp if a.chat_id.starts_with("em-") => {
            if let Some(f) = mail.and_then(|s| s.followups.iter().find(|f| f.id_opaco == a.chat_id))
            {
                name = if f.recipient_name.trim().is_empty() {
                    "E-mail".to_string()
                } else {
                    f.recipient_name.clone()
                };
                let elapsed = if f.elapsed_days <= 1 {
                    "há 1 dia".to_string()
                } else {
                    format!("há {} dias", f.elapsed_days)
                };
                text = if f.subject.trim().is_empty() {
                    format!("E-mail enviado {elapsed} sem resposta.")
                } else {
                    excerpt(&format!("{} — enviado {elapsed}", f.subject.trim()))
                };
                has_draft = true;
            } else if let Some(m) =
                mail.and_then(|s| s.sent.iter().find(|m| m.thread_opaque_id == a.chat_id))
            {
                name = if m.recipient_name.trim().is_empty() {
                    "E-mail".to_string()
                } else {
                    m.recipient_name.clone()
                };
                text = if !m.subject.trim().is_empty() {
                    excerpt(m.subject.trim())
                } else {
                    excerpt(&promessa::clean_email_text(&m.preview))
                };
            } else {
                name = "E-mail".to_string();
            }
        }
        Kind::Waiting | Kind::FollowUp => {
            if let Some(l) = &loc {
                text = l
                    .copy
                    .messages
                    .iter()
                    .find(|m| m.id == a.ref_id)
                    .or_else(|| l.copy.messages.last())
                    .map(|m| excerpt(&m.text))
                    .unwrap_or_default();
                if let Some(s) = store {
                    has_draft = resposta::live_draft(s, &l.chat, now).is_some();
                }
            }
        }
        Kind::Promise => {
            if let Some(p) = state.promises.iter().find(|p| p.id == a.ref_id) {
                let v = promise_view(store, mail, p);
                text = v.said;
                return AvisoView {
                    id: a.key.clone(),
                    kind: a.kind,
                    sub,
                    at_ms: a.at_ms,
                    name: v.name,
                    text,
                    has_draft: p.channel == estado::PromiseChannel::Email,
                    promise_id: p.id.clone(),
                    channel: v.channel,
                };
            }
        }
        Kind::Suggestion if a.key.starts_with("sug:agenda:") => sub = "agenda",
        Kind::Suggestion if a.key.starts_with("sug:rot-mail:") => {
            sub = "rotina";
            channel = DraftChannel::Email.as_str();
            let found = mail.and_then(|s| {
                s.sent
                    .iter()
                    .find(|m| m.thread_opaque_id == a.chat_id && m.msg_opaque_id == a.ref_id)
                    .or_else(|| {
                        s.sent
                            .iter()
                            .rev()
                            .find(|m| m.thread_opaque_id == a.chat_id)
                    })
            });
            match found {
                Some(m) => {
                    let recipient = m.recipient_name.trim();
                    name = if !recipient.is_empty() && !recipient.contains('@') {
                        format!("E-mail · {recipient}")
                    } else {
                        "E-mail".to_string()
                    };
                    let subj = m.subject.trim();
                    text = if subj.is_empty() {
                        "E-mail recorrente para preparar como rascunho".to_string()
                    } else {
                        format!("Assunto recorrente: {}", excerpt(subj))
                    };
                }
                None => {
                    name = "E-mail".to_string();
                    text = "E-mail recorrente para preparar como rascunho".to_string();
                }
            }
        }
        Kind::Suggestion if a.key.starts_with("sug:rot-task:") => {
            sub = "rotina";
            name = "Tarefas".to_string();
            let title = tasks
                .and_then(|list| list.iter().find(|t| t.id == a.ref_id))
                .map(|t| t.text.trim())
                .filter(|t| !t.is_empty());
            text = match title {
                Some(t) => format!("Tarefa recorrente: {}", excerpt(t)),
                None => "Tarefa criada toda semana".to_string(),
            };
        }
        Kind::Suggestion if a.key.starts_with("sug:rot-manual:") => {
            sub = "rotina";
            name = "Rotina manual".to_string();
            text = match parse_manual_ref_id(&a.ref_id) {
                Some((routine_id, weekday, hour)) => {
                    let routine_name = routines
                        .and_then(|list| list.iter().find(|r| r.id == routine_id))
                        .map(|r| r.nome.trim())
                        .filter(|n| !n.is_empty());
                    let dia = weekday_label_pt(weekday);
                    match routine_name {
                        Some(rn) => format!("“{}” executada às {dia} ({hour:02}:00)", excerpt(rn)),
                        None => format!("Rotina executada às {dia} ({hour:02}:00)"),
                    }
                }
                None => "Rotina executada manualmente toda semana".to_string(),
            };
        }
        Kind::Suggestion => {
            sub = "rotina";
            name = if name.trim().is_empty() {
                "WhatsApp".to_string()
            } else {
                format!("WhatsApp · {}", name.trim())
            };
            if let Some(l) = &loc {
                text = l
                    .copy
                    .messages
                    .iter()
                    .find(|m| m.id == a.ref_id)
                    .map(|m| excerpt(&m.text))
                    .unwrap_or_default();
            }
            if text.is_empty() {
                text = "Resposta recorrente no WhatsApp".to_string();
            }
        }
        Kind::Quota | Kind::AutoPaused => {}
    }
    AvisoView {
        id: a.key.clone(),
        kind: a.kind,
        sub,
        at_ms: a.at_ms,
        name,
        text,
        has_draft,
        promise_id: String::new(),
        channel,
    }
}

fn project_policy_rules(
    state: &State,
    policy: Option<&politica::PolicyState>,
    names: &HashMap<String, String>,
    now: i64,
) -> Vec<RuleView> {
    let mut rules: Vec<RuleView> = state
        .rules
        .iter()
        .map(|r| RuleView {
            id: r.id.clone(),
            kind: r.kind,
            name: if r.kind == RuleKind::MuteChat {
                names.get(&r.chat_id).cloned().unwrap_or_default()
            } else {
                String::new()
            },
        })
        .collect();
    let Some(policy) = policy else {
        return rules;
    };
    let hash_to_name: HashMap<String, String> = names
        .iter()
        .filter_map(|(chat_id, name)| {
            politica::opaque_target(Some(chat_id)).map(|hash| (hash, name.clone()))
        })
        .collect();
    let agenda_hash = politica::target_suggestion_agenda();
    let rotina_hash = politica::target_suggestion_rotina();
    for r in &policy.rules {
        if !r.is_active(now) || r.kind != politica::RuleKind::Mute {
            continue;
        }
        if rules.iter().any(|existing| existing.id == r.id) {
            continue;
        }
        match (r.alert_type, r.target_hash.as_deref()) {
            (None, Some(target_hash)) => {
                rules.push(RuleView {
                    id: r.id.clone(),
                    kind: RuleKind::MuteChat,
                    name: hash_to_name.get(target_hash).cloned().unwrap_or_default(),
                });
            }
            (Some(politica::AlertType::Suggestion), Some(target_hash))
                if target_hash == agenda_hash =>
            {
                rules.push(RuleView {
                    id: r.id.clone(),
                    kind: RuleKind::MuteSuggestionAgenda,
                    name: String::new(),
                });
            }
            (Some(politica::AlertType::Suggestion), Some(target_hash))
                if target_hash == rotina_hash =>
            {
                rules.push(RuleView {
                    id: r.id.clone(),
                    kind: RuleKind::MuteSuggestionRotina,
                    name: String::new(),
                });
            }
            _ => {}
        }
    }
    rules
}

/// A visão toda. Pura: o que entra é a cópia, o estado, os segurados e o relógio.
#[cfg(test)]
pub fn build_view(
    store: &Store,
    state: &State,
    held_raw: &[Aviso],
    now: i64,
    brain: Status,
) -> View {
    build_view_with_policy(store, state, None, held_raw, now, brain)
}

#[allow(dead_code)]
pub fn build_view_with_policy(
    store: &Store,
    state: &State,
    policy: Option<&politica::PolicyState>,
    held_raw: &[Aviso],
    now: i64,
    brain: Status,
) -> View {
    build_view_with_sources(Some(store), None, state, policy, held_raw, now, brain)
}

pub fn build_view_with_sources(
    store: Option<&Store>,
    mail: Option<&crate::mail::nativo::followup::PersonalMailSnapshot>,
    state: &State,
    policy: Option<&politica::PolicyState>,
    held_raw: &[Aviso],
    now: i64,
    brain: Status,
) -> View {
    build_view_with_all_sources(store, mail, None, None, state, policy, held_raw, now, brain)
}

#[allow(clippy::too_many_arguments)]
pub fn build_view_with_all_sources(
    store: Option<&Store>,
    mail: Option<&crate::mail::nativo::followup::PersonalMailSnapshot>,
    tasks: Option<&[crate::tasks::model::TodoItem]>,
    routines: Option<&[crate::rotinas::modelo::Rotina]>,
    state: &State,
    policy: Option<&politica::PolicyState>,
    held_raw: &[Aviso],
    now: i64,
    brain: Status,
) -> View {
    build_view_with_all_sources_and_snoozed(
        store,
        mail,
        tasks,
        routines,
        state,
        policy,
        held_raw,
        now,
        brain,
        &HashSet::new(),
    )
}

#[allow(clippy::too_many_arguments)]
fn build_view_with_all_sources_and_snoozed(
    store: Option<&Store>,
    mail: Option<&crate::mail::nativo::followup::PersonalMailSnapshot>,
    tasks: Option<&[crate::tasks::model::TodoItem]>,
    routines: Option<&[crate::rotinas::modelo::Rotina]>,
    state: &State,
    policy: Option<&politica::PolicyState>,
    held_raw: &[Aviso],
    now: i64,
    brain: Status,
    snoozed: &HashSet<String>,
) -> View {
    let mut avisos: Vec<AvisoView> = state
        .avisos
        .iter()
        .filter(|a| {
            a.state == AState::New
                && !crate::prepared_actions::is_notice_snoozed_in(
                    &a.key, a.kind, &a.chat_id, snoozed,
                )
        })
        .map(|a| aviso_view(store, mail, tasks, routines, state, a, now))
        .collect();
    avisos.sort_by_key(|a| std::cmp::Reverse(a.at_ms));
    let held: Vec<AvisoView> = held_raw
        .iter()
        .filter(|a| !state.has_key(&a.key))
        .map(|a| aviso_view(store, mail, tasks, routines, state, a, now))
        .collect();
    let mut promises: Vec<PromiseView> = state
        .promises
        .iter()
        .filter(|p| matches!(p.state, PState::Open | PState::Reminded))
        .map(|p| promise_view(store, mail, p))
        .collect();
    promises.sort_by(|a, b| {
        (a.date.is_none(), a.date.clone()).cmp(&(b.date.is_none(), b.date.clone()))
    });
    let mut names: HashMap<String, String> = store
        .map(|s| {
            s.chat_ids()
                .into_iter()
                .map(|c| {
                    let name = s
                        .chat(&c)
                        .map(|x| x.name.clone())
                        .filter(|n| !n.trim().is_empty())
                        .unwrap_or_else(|| crate::whatsapp::model::display_number(&c));
                    (kanban::card_id(&c), name)
                })
                .collect()
        })
        .unwrap_or_default();
    let mut chats: Vec<ChatView> = names
        .iter()
        .map(|(chat_id, name)| ChatView {
            hours: state.limit_hours(chat_id),
            chat_id: chat_id.clone(),
            name: name.clone(),
        })
        .collect();
    chats.sort_by(|a, b| a.name.cmp(&b.name));
    if let Some(snap) = mail {
        for f in &snap.followups {
            names
                .entry(f.id_opaco.clone())
                .or_insert_with(|| f.recipient_name.clone());
        }
        for m in &snap.sent {
            names
                .entry(m.thread_opaque_id.clone())
                .or_insert_with(|| m.recipient_name.clone());
        }
    }
    let rules = project_policy_rules(state, policy, &names, now);
    let (quiet_start, quiet_end) = match silencio::horario_no_app() {
        Some((ini, fim)) => (
            if ini == 0 { 24 } else { (ini / 60) as i64 },
            (fim / 60) as i64,
        ),
        None => (
            crate::agenda::plano::QUIET.start_hour,
            crate::agenda::plano::QUIET.end_hour,
        ),
    };
    View {
        avisos,
        held,
        promises,
        chats,
        rules,
        quiet_start,
        quiet_end,
        is_quiet: motor::is_quiet(state, now, ZONE),
        auto_paused: policy.map_or(state.auto_paused, |p| p.is_auto_paused(now)),
        default_hours: estado::DEFAULT_WAIT_H,
        group_hours: dose::GROUP_MS / 3_600_000,
        followup_days: state.followup_days(),
        default_followup_days: estado::DEFAULT_FOLLOWUP_DAYS,
        brain: match brain {
            Status::Idle => "idle",
            Status::Ok => "ok",
            Status::NoQuota => "noQuota",
            Status::NoBrain => "noBrain",
        },
    }
}

fn current_view() -> View {
    let now = SystemClock.now_ms();
    let snoozed = crate::prepared_actions::active_snoozed_hashes(now);
    let brain = resposta::status();
    let mail = crate::mail::nativo::followup::cached_snapshot();
    let tasks = crate::tasks::all_open_and_done();
    let routines = crate::rotinas::rotinas_em_memoria();
    crate::whatsapp::pessoal::with_store(|store| {
        let rt = runtime();
        politica::with_policy(|policy| {
            build_view_with_all_sources_and_snoozed(
                Some(store),
                mail.as_ref(),
                tasks.as_deref(),
                Some(&routines),
                &rt.state,
                Some(policy),
                &rt.held,
                now,
                brain,
                &snoozed,
            )
        })
    })
    .unwrap_or_else(|| {
        // Sem a cópia do WhatsApp aberta: ainda resolve promessas, cobranças e sugestões locais.
        let rt = runtime();
        politica::with_policy(|policy| {
            build_view_with_all_sources_and_snoozed(
                None,
                mail.as_ref(),
                tasks.as_deref(),
                Some(&routines),
                &rt.state,
                Some(policy),
                &rt.held,
                now,
                Status::Idle,
                &snoozed,
            )
        })
    })
}

/// Muda o estado e grava. Cada comando abaixo é um clique do dono; nenhum fala com ninguém.
fn change(f: impl FnOnce(&mut State) -> Result<(), String>) -> Result<View, String> {
    {
        let mut rt = runtime();
        f(&mut rt.state)?;
        rt.state.last_interaction_ms = Some(SystemClock.now_ms());
        persist(&rt.state);
    }
    Ok(current_view())
}

/// Conta avisos ativos (`New`, excluindo adiados) + promessas abertas (`Open` ou `Reminded`) sem montar visões.
fn count_pending_excluding_snoozed(state: &State, snoozed: &HashSet<String>) -> usize {
    let active_notices = state
        .avisos
        .iter()
        .filter(|a| {
            a.state == AState::New
                && !crate::prepared_actions::is_notice_snoozed_in(
                    &a.key, a.kind, &a.chat_id, snoozed,
                )
        })
        .count();
    let open_promises = state
        .promises
        .iter()
        .filter(|p| matches!(p.state, PState::Open | PState::Reminded))
        .count();
    active_notices + open_promises
}

/// Contagem leve de avisos e promessas pendentes para a barra lateral do Hub.
pub(crate) fn sidebar_pending_count() -> usize {
    let snoozed = crate::prepared_actions::active_snoozed_hashes(SystemClock.now_ms());
    let rt = runtime();
    count_pending_excluding_snoozed(&rt.state, &snoozed)
}

#[tauri::command]
pub fn proativo_view(window: WebviewWindow) -> Result<View, String> {
    crate::window_guard::only_hub(&window)?;
    Ok(current_view())
}

/// Resumo seguro de uma promessa em aberto (sem corpo de mensagem) para a ilha e o painel do Hub.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenPromiseSummary {
    pub id: String,
    pub channel: estado::PromiseChannel,
    pub at_ms: i64,
    pub date: Option<String>,
    pub why: Option<String>,
    pub label: String,
}

/// Monta a lista ordenada de promessas em aberto (`Open` ou `Reminded`) sem expor trechos de conversa.
pub(crate) fn open_promises_summary_from(
    state: &State,
    store: Option<&Store>,
    show_names: bool,
) -> Vec<OpenPromiseSummary> {
    let mut out: Vec<OpenPromiseSummary> = state
        .promises
        .iter()
        .filter(|p| matches!(p.state, PState::Open | PState::Reminded))
        .map(|p| {
            let label = match p.channel {
                estado::PromiseChannel::Whatsapp => {
                    if show_names {
                        store
                            .and_then(|s| {
                                s.chat_ids()
                                    .into_iter()
                                    .find(|id| kanban::card_id(id) == p.chat_id)
                                    .and_then(|id| s.chat(&id))
                            })
                            .map(|c| c.name.trim().to_string())
                            .filter(|name| !name.is_empty())
                            .map(|name| format!("Promessa para {name}"))
                            .unwrap_or_else(|| "Promessa no WhatsApp".to_string())
                    } else {
                        "Promessa no WhatsApp".to_string()
                    }
                }
                estado::PromiseChannel::Email => "Promessa em e-mail".to_string(),
            };
            OpenPromiseSummary {
                id: p.id.clone(),
                channel: p.channel,
                at_ms: p.at_ms,
                date: p.date.clone(),
                why: p.why.clone(),
                label,
            }
        })
        .collect();
    out.sort_by_key(|p| p.at_ms);
    out
}

/// Comando somente leitura acessível pela ilha e pelo Hub com o resumo das promessas em aberto
/// (sem trechos de conversa). Mantém `proativo_view` restrito ao Hub.
#[tauri::command]
pub fn proativo_open_promises_summary(
    window: WebviewWindow,
    show_names: Option<bool>,
) -> Result<Vec<OpenPromiseSummary>, String> {
    crate::window_guard::only_any(&window, &[crate::island::WINDOW_LABEL, crate::HUB_LABEL])?;
    let allow_names = show_names.unwrap_or(false);
    // Ordem de travamento obrigatória: `pessoal::with_store` antes de `runtime()`.
    let out = crate::whatsapp::pessoal::with_store(|store| {
        let rt = runtime();
        open_promises_summary_from(&rt.state, Some(store), allow_names)
    })
    .unwrap_or_else(|| {
        let rt = runtime();
        open_promises_summary_from(&rt.state, None, allow_names)
    });
    Ok(out)
}

/// Lumen (bom dia): a ilha pergunta se o silêncio do dono vale agora (22h às 7h, ou o que ele escolheu).
/// Só lê um bool; a ilha não tem a tela do hub, então este é o único pedido dela.
#[tauri::command]
pub fn proativo_em_silencio(window: WebviewWindow) -> Result<bool, String> {
    if window.label() != crate::island::WINDOW_LABEL {
        return Err("not from this window".into());
    }
    Ok(is_quiet_now())
}

/// AP03: a observação supervisionada. Em memória e desligada ao abrir o app (o lado seguro). Só o dono
/// liga, no Hub (`proativo_observacao_ligar`); a leitura da janela roda no `observacao_vigia`.
static OBSERVACAO: LazyLock<Mutex<observacao::Observacao>> =
    LazyLock::new(|| Mutex::new(observacao_inicial()));

/// Desligada ao abrir. Se o modo privado já estava ligado no disco, a sessão nasce com ele, para que
/// não se possa ligar a observação antes de o dono desligar o privado.
fn observacao_inicial() -> observacao::Observacao {
    let privado = silencio::modos_no_app().privado;
    observacao::Observacao::default().aplicar(observacao::Evento::ModoPrivado(privado), 0)
}

fn observacao_guard() -> MutexGuard<'static, observacao::Observacao> {
    OBSERVACAO.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Pausa global ativa por qualquer controle (`silencio` ou pausa rápida `integrations::PAUSED`).
pub fn pausa_global_ativa() -> bool {
    crate::pausa_global::is_paused()
}

/// Se a observação supervisionada está `Estado::Ativa` e fora do modo privado.
pub(crate) fn observacao_ativa() -> bool {
    let obs = observacao_guard();
    obs.sessao.estado == observacao::Estado::Ativa && !obs.sessao.privado
}

/// Cópia em memória da sessão de observação atual (sem disco nem log).
pub(crate) fn sessao_observacao() -> observacao::Sessao {
    observacao_guard().sessao.clone()
}

/// Pausa global ligada: para a observação, limpa `ULTIMA` imediatamente e encerra confirmações da sessão.
pub(crate) fn pausar_observacao_por_pausa_global(agora_ms: i64) -> observacao::Visao {
    let visao = {
        let mut obs = observacao_guard();
        *obs = obs.aplicar(observacao::Evento::Pausar, agora_ms);
        observacao_vigia::limpar_ultima();
        obs.visao()
    };
    coordenador::ao_parar_observacao();
    visao
}

/// O modo privado mudou (AP05a.4). Suspende a observação (a sessão encerra e a última leitura some) e
/// registra o período na memória, para que nada com instante nele entre depois. Desligar não liga a
/// observação: o dono liga de novo. Devolve a situação nova, para quem chamou avisar a ilha e o Hub.
pub(crate) fn privado_mudou(ligado: bool, agora_ms: i64) -> observacao::Visao {
    let visao = {
        let mut obs = observacao_guard();
        *obs = obs.aplicar(observacao::Evento::ModoPrivado(ligado), agora_ms);
        observacao_vigia::limpar_ultima();
        obs.visao()
    };
    if ligado {
        coordenador::ao_parar_observacao();
    }
    memoria_hub::marcar_privado(ligado, agora_ms);
    visao
}

/// Situação e desde quando da observação (`observando`, `pausada` ou `encerrada`). Nunca o que foi lido.
/// Ilha e Hub (o Hub mostra o botão Observar ou Encerrar).
#[tauri::command]
pub fn proativo_observacao(window: WebviewWindow) -> Result<observacao::Visao, String> {
    crate::window_guard::only_any(&window, &[crate::island::WINDOW_LABEL, crate::HUB_LABEL])?;
    Ok(observacao_guard().visao())
}

/// AP03: o dono liga a observação, só pelo Hub. Os apps são a lista de "Controle do PC" (sem os de
/// "Todos os apps"): só eles podem ser lidos. Sem lista, não liga.
#[tauri::command]
pub fn proativo_observacao_ligar(
    app: AppHandle,
    window: WebviewWindow,
) -> Result<observacao::Visao, String> {
    crate::window_guard::only_hub(&window)?;
    let autorizados =
        crate::computer_use::autorizacao::carregar_de(&crate::computer_use::autorizacao::arquivo())
            .apps;
    let mut apps: Vec<String> = autorizados
        .iter()
        .map(|nome| crate::computer_use::autorizacao::chave_app(nome))
        .collect();
    apps.sort();
    apps.dedup();
    if apps.is_empty() {
        return Err(
            "Nenhum aplicativo na lista de Controle do PC. Autorize um app ali antes de observar."
                .into(),
        );
    }
    let visao = {
        let mut obs = observacao_guard();
        *obs = obs.aplicar(
            observacao::Evento::LigarManual { apps },
            SystemClock.now_ms(),
        );
        if obs.sessao.estado != observacao::Estado::Ativa {
            return Err("A observação não pode começar agora.".into());
        }
        observacao_vigia::garantir_rodando(app.clone());
        obs.visao()
    };
    let _ = app.emit("proativo-observacao-changed", visao);
    Ok(visao)
}

/// O clique do indicador da ilha ou o botão "Encerrar" do Hub: encerra a sessão, e com ela toda leitura
/// contextual. Avisa as outras janelas com a mesma visão, para que o indicador some em todas.
#[tauri::command]
pub fn proativo_observacao_encerrar(
    app: AppHandle,
    window: WebviewWindow,
) -> Result<observacao::Visao, String> {
    crate::window_guard::only_any(&window, &[crate::island::WINDOW_LABEL, crate::HUB_LABEL])?;
    let visao = {
        let mut obs = observacao_guard();
        *obs = obs.aplicar(observacao::Evento::Encerrar, SystemClock.now_ms());
        observacao_vigia::limpar_ultima();
        obs.visao()
    };
    coordenador::ao_parar_observacao();
    let _ = app.emit("proativo-observacao-changed", visao);
    Ok(visao)
}

/// Revalida o clique da oferta "Abrir pauta" na ilha antes de abrir a agenda do Hub.
#[tauri::command]
pub fn proativo_observacao_abrir_pauta(
    window: WebviewWindow,
    oferta_id: String,
) -> Result<(), String> {
    crate::window_guard::only_any(&window, &[crate::island::WINDOW_LABEL])?;
    coordenador::confirmar_oferta_pauta(oferta_id.trim())
}

/// "Dispensar": o aviso some da lista e a chave dele continua guardada (não volta).
#[tauri::command]
pub fn proativo_dismiss(window: WebviewWindow, id: String) -> Result<View, String> {
    crate::window_guard::only_hub(&window)?;
    let mut dismissed: Option<(Kind, String)> = None;
    let res = change(|state| {
        let aviso = state
            .avisos
            .iter_mut()
            .find(|a| a.key == id)
            .ok_or("aviso não encontrado")?;
        aviso.state = AState::Dismissed;
        dismissed = Some((aviso.kind, aviso.chat_id.clone()));
        Ok(())
    });
    if let Some((kind, chat_id)) = dismissed {
        if let Some(alert_type) = politica::AlertType::from_kind(kind) {
            let target = (!chat_id.is_empty()).then_some(chat_id.as_str());
            politica::record_now(alert_type, target, politica::Outcome::Dispensou);
        }
        crate::prepared_actions::emit_changed(window.app_handle());
    }
    res
}

fn dismiss_notice_in(state: &mut State, key: &str) -> bool {
    if key.is_empty() {
        return false;
    }
    if key.ends_with(':') {
        let mut changed = false;
        for aviso in state
            .avisos
            .iter_mut()
            .filter(|a| a.key.starts_with(key) && a.state == AState::New)
        {
            aviso.state = AState::Dismissed;
            changed = true;
        }
        changed
    } else if let Some(aviso) = state
        .avisos
        .iter_mut()
        .find(|a| a.key == key && a.state == AState::New)
    {
        aviso.state = AState::Dismissed;
        true
    } else {
        false
    }
}

/// Marca um aviso aberto como `Dismissed` sem gerar erro se já foi tratado (usado ao concluir uma
/// ação preparada correspondente na fila "Esperando você"). Chaves terminadas em `:` (ex.:
/// `cobrar:{mail_id}:`) descartam os avisos abertos com esse prefixo.
pub(crate) fn dismiss_notice_silently(key: &str) -> bool {
    let mut rt = runtime();
    let changed = dismiss_notice_in(&mut rt.state, key);
    if changed {
        persist(&rt.state);
    }
    changed
}

/// Registra um resultado opaco vindo da ilha ou do Hub.
#[tauri::command]
pub fn proativo_registrar(
    window: WebviewWindow,
    alert_type: politica::AlertType,
    outcome: politica::Outcome,
    target_hash: Option<String>,
    snooze_ms: Option<i64>,
) -> Result<(), String> {
    crate::window_guard::only_any(&window, &[crate::HUB_LABEL, crate::island::WINDOW_LABEL])?;
    if outcome == politica::Outcome::Adiou {
        politica::record_snooze_now(
            alert_type,
            target_hash.as_deref(),
            snooze_ms.unwrap_or(politica::DEFAULT_SNOOZE_MS),
        );
    } else {
        politica::record_now(alert_type, target_hash.as_deref(), outcome);
    }
    Ok(())
}

/// Confere se um tipo de fala pode sair agora e se a pausa automática deve mostrar o aviso único de "Religar".
#[tauri::command]
pub fn proativo_pode_avisar(
    window: WebviewWindow,
    alert_type: politica::AlertType,
    target_hash: Option<String>,
) -> Result<politica::DeliveryDecision, String> {
    crate::window_guard::only_any(&window, &[crate::HUB_LABEL, crate::island::WINDOW_LABEL])?;
    Ok(politica::check_delivery_now(
        alert_type,
        target_hash.as_deref(),
    ))
}

/// Lista todas as regras ativas (manuais e aprendidas) como frases simples para Ajustes.
#[tauri::command]
pub fn proativo_regras(window: WebviewWindow) -> Result<Vec<politica::RuleView>, String> {
    crate::window_guard::only_hub(&window)?;
    Ok(politica::active_rules_now())
}

/// Resumo local dos últimos 7 dias por tipo de alerta (somente leitura, sem PII e sem rede).
#[tauri::command]
pub fn proativo_outcome_summary_7d(
    window: WebviewWindow,
) -> Result<politica::OutcomeSummary7d, String> {
    crate::window_guard::only_hub(&window)?;
    Ok(politica::outcome_summary_7d_now())
}

/// Exporta o resumo local dos últimos 7 dias em JSON ou CSV (somente Hub, sem PII e sem rede).
#[tauri::command]
pub fn proativo_export_outcome_summary_7d(
    window: WebviewWindow,
    format: politica::OutcomeExportFormat,
) -> Result<politica::OutcomeSummaryExport, String> {
    crate::window_guard::only_hub(&window)?;
    let summary = politica::outcome_summary_7d_now();
    politica::export_outcome_summary_7d(&summary, format)
}

/// Núcleo puro de reativação compartilhado entre `proativo_religar`, `proativo_resume` e
/// `proativo_apagar_regra` (para regras `RuleKind::AutoPause`).
pub(crate) fn resume_auto_pause_in(
    state: &mut State,
    policy: &mut politica::PolicyState,
    now_ms: i64,
) {
    policy.resume_auto_pause(now_ms);
    motor::resume(state, now_ms);
}

/// Núcleo puro de `proativo_apagar_regra`: quando a regra é `AutoPause` (ou id `"auto-pause"`),
/// passa pela rotina única de reativação para limpar `politica` e qualquer flag legada em `estado`.
/// Para demais regras, apaga em `politica` (fonte única) e remove eventual resquício legado em `estado`.
pub(crate) fn delete_policy_rule_in(
    state: &mut State,
    policy: &mut politica::PolicyState,
    id: &str,
    now_ms: i64,
    zone: &str,
) -> (Vec<politica::RuleView>, bool) {
    let is_auto_pause = id == politica::AUTO_PAUSE_RULE_ID
        || policy
            .rules
            .iter()
            .any(|r| r.id == id && r.kind == politica::RuleKind::AutoPause);
    if is_auto_pause {
        resume_auto_pause_in(state, policy, now_ms);
        return (policy.active_rules(now_ms, zone), true);
    }
    policy.delete_rule(id, now_ms);
    let legacy_removed = state.remove_rule(id);
    (policy.active_rules(now_ms, zone), legacy_removed)
}

/// Rotina única de reativação em runtime: limpa a pausa automática em `politica`, limpa qualquer
/// resquício legado em `estado` e emite `proativo-changed` para manter Hub e Ajustes sincronizados.
/// Ordem de travamentos preservada: `proativo::RUNTIME` -> `politica::POLICY` (trava folha).
fn resume_auto_pause_runtime(app: &AppHandle) {
    let now = SystemClock.now_ms();
    {
        let mut rt = runtime();
        politica::with_policy_mut(|policy| resume_auto_pause_in(&mut rt.state, policy, now));
        persist(&rt.state);
    }
    let _ = app.emit("proativo-changed", ());
}

/// Apaga uma regra ativa em Ajustes ou no Hub e restaura a entrega na hora.
#[tauri::command]
pub fn proativo_apagar_regra(
    app: AppHandle,
    window: WebviewWindow,
    id: String,
) -> Result<Vec<politica::RuleView>, String> {
    crate::window_guard::only_hub(&window)?;
    let now = SystemClock.now_ms();
    let rules = {
        let mut rt = runtime();
        let (rules, state_changed) = politica::with_policy_mut(|policy| {
            delete_policy_rule_in(&mut rt.state, policy, &id, now, ZONE)
        });
        if state_changed {
            persist(&rt.state);
        }
        rules
    };
    let _ = app.emit("proativo-changed", ());
    Ok(rules)
}

/// "Religar": encerra a pausa automática global e restaura os avisos proativos.
#[tauri::command]
pub fn proativo_religar(app: AppHandle, window: WebviewWindow) -> Result<View, String> {
    crate::window_guard::only_any(&window, &[crate::HUB_LABEL, crate::island::WINDOW_LABEL])?;
    resume_auto_pause_runtime(&app);
    Ok(current_view())
}

/// "Avisar agora" (O3): libera na hora um aviso que a dose segurou e grava a chave no estado.
#[tauri::command]
pub fn proativo_release_held(window: WebviewWindow, id: String) -> Result<View, String> {
    crate::window_guard::only_hub(&window)?;
    let now = SystemClock.now_ms();
    {
        let mut rt = runtime();
        let Runtime { state, held } = &mut *rt;
        motor::release_held(state, held, &id, now).map_err(String::from)?;
        persist(state);
    }
    Ok(current_view())
}

/// "Religar" (O4): sai da pausa automática, zera a contagem de inatividade e limpa chaves antigas.
#[tauri::command]
pub fn proativo_resume(app: AppHandle, window: WebviewWindow) -> Result<View, String> {
    crate::window_guard::only_hub(&window)?;
    resume_auto_pause_runtime(&app);
    Ok(current_view())
}

fn record_action_outcome(
    policy: &mut politica::PolicyState,
    alert_type: politica::AlertType,
    chat_id: &str,
    outcome: politica::Outcome,
    now_ms: i64,
) {
    let target = (!chat_id.is_empty()).then_some(chat_id);
    policy.record(alert_type, target, outcome, now_ms);
}

fn close_promise_in(
    state: &mut State,
    policy: &mut politica::PolicyState,
    id: &str,
    done: bool,
    now_ms: i64,
) -> Result<(), &'static str> {
    let promise = state.promise_mut(id).ok_or("promessa não encontrada")?;
    let chat_id = promise.chat_id.clone();
    promise.state = if done {
        PState::Done
    } else {
        PState::Dismissed
    };
    let outcome = if done {
        politica::Outcome::Clicou
    } else {
        politica::Outcome::Dispensou
    };
    record_action_outcome(
        policy,
        politica::AlertType::Promise,
        &chat_id,
        outcome,
        now_ms,
    );
    Ok(())
}

fn set_promise_date_in(
    state: &mut State,
    policy: &mut politica::PolicyState,
    id: &str,
    date: &str,
    now_ms: i64,
    zone: &str,
) -> Result<(), String> {
    let chat_id = state
        .promises
        .iter()
        .find(|p| p.id == id)
        .map(|p| p.chat_id.clone())
        .ok_or_else(|| "promessa não encontrada".to_string())?;
    motor::set_promise_date(state, id, date, now_ms, zone).map_err(String::from)?;
    record_action_outcome(
        policy,
        politica::AlertType::Promise,
        &chat_id,
        politica::Outcome::Clicou,
        now_ms,
    );
    Ok(())
}

/// "Feita" ou "Dispensar" numa promessa.
#[tauri::command]
pub fn proativo_promise_close(
    window: WebviewWindow,
    id: String,
    done: bool,
) -> Result<View, String> {
    crate::window_guard::only_hub(&window)?;
    let now = SystemClock.now_ms();
    change(|state| {
        politica::with_policy_mut(|policy| close_promise_in(state, policy, &id, done, now))
            .map_err(String::from)
    })
}

/// O dono preenche (ou corrige) a data de uma promessa. Só `aaaa-mm-dd`, de hoje em diante.
#[tauri::command]
pub fn proativo_promise_date(
    window: WebviewWindow,
    id: String,
    date: String,
) -> Result<View, String> {
    crate::window_guard::only_hub(&window)?;
    let now = SystemClock.now_ms();
    change(|state| {
        politica::with_policy_mut(|policy| {
            set_promise_date_in(state, policy, &id, date.trim(), now, ZONE)
        })
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum DraftChannel {
    Email,
    Whatsapp,
}

impl DraftChannel {
    fn as_str(self) -> &'static str {
        match self {
            Self::Email => "email",
            Self::Whatsapp => "whatsapp",
        }
    }
}

fn followup_draft_channel(chat_id: &str) -> DraftChannel {
    if chat_id.starts_with("em-") {
        DraftChannel::Email
    } else {
        DraftChannel::Whatsapp
    }
}

fn promise_reply_channel(channel: estado::PromiseChannel) -> DraftChannel {
    match channel {
        estado::PromiseChannel::Email => DraftChannel::Email,
        estado::PromiseChannel::Whatsapp => DraftChannel::Whatsapp,
    }
}

fn build_email_promise_reply_draft(
    mail: Option<&crate::mail::nativo::followup::PersonalMailSnapshot>,
    chat_id: &str,
    msg_id: &str,
) -> String {
    let said = mail
        .and_then(|s| {
            s.sent
                .iter()
                .find(|m| m.thread_opaque_id == chat_id && m.msg_opaque_id == msg_id)
        })
        .map(|m| promessa::clean_email_text(&m.preview))
        .unwrap_or_default();
    let clean = crate::whatsapp::rascunho_tool::clean_single_line(&said, FOLLOWUP_EXCERPT_CHARS);
    if clean.is_empty() {
        "Olá! Passando para dar retorno sobre o que combinamos.".to_string()
    } else {
        format!("Olá! Passando para dar retorno sobre o que combinei (“{clean}”).")
    }
}

/// "Preparar resposta" numa promessa: cria um rascunho de WhatsApp na cópia cifrada para o dono
/// revisar e aprovar no Approval Gate local (`whatsapp/aprovar.rs`), ou abre um rascunho de e-mail
/// pessoal quando a promessa veio de e-mail. Nunca envia sozinho.
#[tauri::command]
pub async fn proativo_promise_prepare_reply(
    app: AppHandle,
    window: WebviewWindow,
    id: String,
) -> Result<View, String> {
    crate::window_guard::only_any(&window, &[crate::HUB_LABEL, crate::island::WINDOW_LABEL])?;
    let (channel, chat_id, msg_id) = {
        let rt = runtime();
        let p = rt
            .state
            .promises
            .iter()
            .find(|p| p.id == id)
            .ok_or("promessa não encontrada")?;
        (p.channel, p.chat_id.clone(), p.msg_id.clone())
    };
    let now = SystemClock.now_ms();
    if promise_reply_channel(channel) == DraftChannel::Email {
        let mail = crate::mail::nativo::followup::cached_snapshot();
        let draft = build_email_promise_reply_draft(mail.as_ref(), &chat_id, &msg_id);
        crate::mail::nativo::followup::abrir_rascunho_thread(&chat_id, Some(&draft)).await?;
        politica::with_policy_mut(|policy| {
            record_action_outcome(
                policy,
                politica::AlertType::Promise,
                &chat_id,
                politica::Outcome::Clicou,
                now,
            );
        });
        crate::prepared_actions::emit_changed(&app);
        return Ok(current_view());
    }
    let draft = crate::whatsapp::pessoal::with_store(|store| {
        let loc = locate(store, &chat_id)?;
        let said = loc
            .copy
            .messages
            .iter()
            .find(|m| m.id == msg_id)
            .map(|m| m.text.as_str())
            .unwrap_or("");
        let clean = crate::whatsapp::rascunho_tool::clean_single_line(said, FOLLOWUP_EXCERPT_CHARS);
        Some(if clean.is_empty() {
            "Olá! Passando para dar retorno sobre o que combinamos.".to_string()
        } else {
            format!("Olá! Passando para dar retorno sobre o que combinei (“{clean}”).")
        })
    })
    .flatten()
    .unwrap_or_else(|| "Olá! Passando para dar retorno sobre o que combinamos.".to_string());
    stage_whatsapp_draft_for_approval(&chat_id, &draft, Some(&id), now)?;
    politica::with_policy_mut(|policy| {
        record_action_outcome(
            policy,
            politica::AlertType::Promise,
            &chat_id,
            politica::Outcome::Clicou,
            now,
        );
    });
    let _ = app.emit_to(crate::HUB_LABEL, "whatsapp-pessoal", ());
    let _ = app.emit_to(crate::island::WINDOW_LABEL, "whatsapp-pessoal", ());
    crate::prepared_actions::emit_changed(&app);
    Ok(current_view())
}

/// Abre a página de Avisos no Hub e, quando há `promise_id`, foca a promessa correspondente.
#[tauri::command]
pub fn proativo_open_promise(app: AppHandle, promise_id: Option<String>) {
    crate::show_hub(&app, Some("avisos"));
    if let Some(id) = promise_id.filter(|s| !s.trim().is_empty()) {
        let _ = app.emit_to(crate::HUB_LABEL, "promise-focus", id);
    }
}

/// Grava um rascunho preparado de WhatsApp na cópia cifrada para revisão e aprovação no Approval Gate.
/// Nunca chama rota de envio nem grava texto em log.
pub fn stage_whatsapp_draft_for_approval(
    chat_id: &str,
    draft: &str,
    promise_id: Option<&str>,
    now: i64,
) -> Result<(), String> {
    let draft_clean = draft.trim();
    if draft_clean.is_empty() {
        return Err("rascunho vazio".into());
    }
    let ref_msg = promise_id.and_then(|pid| {
        runtime()
            .state
            .promises
            .iter()
            .find(|p| p.id == pid)
            .map(|p| p.msg_id.clone())
    });
    crate::whatsapp::pessoal::with_store_saved(|store| {
        let chat = store
            .chat_ids()
            .into_iter()
            .find(|c| kanban::card_id(c) == chat_id)
            .ok_or_else(|| "conversa não encontrada".to_string())?;
        let (last_id, target_id) = {
            let copy = store
                .chat(&chat)
                .ok_or_else(|| "conversa não encontrada".to_string())?;
            let last = copy
                .messages
                .last()
                .ok_or_else(|| "conversa sem mensagens".to_string())?;
            let target = ref_msg
                .as_deref()
                .and_then(|mid| copy.messages.iter().find(|m| m.id == mid))
                .unwrap_or(last);
            (last.id.clone(), target.id.clone())
        };
        let summary_prefix = if promise_id.is_some() {
            "Resposta preparada para promessa pendente ".to_string()
        } else {
            "Rascunho preparado aguardando aprovação ".to_string()
        };
        crate::whatsapp::rascunho_tool::stage_cited_draft(
            store,
            &chat,
            last_id,
            target_id,
            summary_prefix,
            draft_clean.to_string(),
            now,
        );
        Ok(())
    })
    .ok_or_else(|| "A cópia das conversas não está aberta.".to_string())?
}

/// Especificações de ações preparadas para promessas abertas (WhatsApp e e-mail pessoal) na fila "Esperando você".
pub fn prepared_promise_specs(_now: i64) -> Vec<crate::prepared_actions::PreparedActionSpec> {
    let promises: Vec<estado::Promise> = runtime()
        .state
        .promises
        .iter()
        .filter(|p| matches!(p.state, PState::Open | PState::Reminded))
        .cloned()
        .collect();
    if promises.is_empty() {
        return Vec::new();
    }
    let mail = crate::mail::nativo::followup::cached_snapshot();
    let resolve_email = |p: &estado::Promise| -> (String, String, String) {
        let found = mail.as_ref().and_then(|s| {
            s.sent
                .iter()
                .find(|m| m.thread_opaque_id == p.chat_id && m.msg_opaque_id == p.msg_id)
                .or_else(|| s.sent.iter().find(|m| m.thread_opaque_id == p.chat_id))
        });
        match found {
            Some(m) => (
                m.recipient_name.clone(),
                m.subject.clone(),
                promessa::clean_email_text(&m.preview),
            ),
            None => ("E-mail".to_string(), String::new(), String::new()),
        }
    };
    let details: Vec<(String, String, String)> = crate::whatsapp::pessoal::with_store(|store| {
        promises
            .iter()
            .map(|p| {
                if p.channel == estado::PromiseChannel::Email {
                    resolve_email(p)
                } else {
                    let loc = locate(store, &p.chat_id);
                    let name = loc.as_ref().map(|l| l.name.clone()).unwrap_or_default();
                    let said = loc
                        .and_then(|l| {
                            l.copy
                                .messages
                                .iter()
                                .find(|m| m.id == p.msg_id)
                                .map(|m| m.text.clone())
                        })
                        .unwrap_or_default();
                    (name, String::new(), said)
                }
            })
            .collect()
    })
    .unwrap_or_else(|| {
        promises
            .iter()
            .map(|p| {
                if p.channel == estado::PromiseChannel::Email {
                    resolve_email(p)
                } else {
                    (String::new(), String::new(), String::new())
                }
            })
            .collect()
    });

    let mut out = Vec::new();
    for (p, (name, subject, said)) in promises.iter().zip(details.iter()) {
        out.extend(motor::promise_prepared_actions_with_subject(
            p, name, subject, said,
        ));
    }
    out
}

/// Especificações `OpenMailDraft` para cobranças proativas de e-mail pessoal ainda abertas (`AState::New`).
pub fn prepared_email_followup_specs(
    _now: i64,
) -> Vec<crate::prepared_actions::PreparedActionSpec> {
    let open_notice_keys: std::collections::HashSet<String> = runtime()
        .state
        .avisos
        .iter()
        .filter(|a| {
            a.kind == Kind::FollowUp && a.state == AState::New && a.chat_id.starts_with("em-")
        })
        .map(|a| a.key.clone())
        .collect();
    if open_notice_keys.is_empty() {
        return Vec::new();
    }
    let Some(mail) = crate::mail::nativo::followup::cached_snapshot() else {
        return Vec::new();
    };
    mail.followups
        .iter()
        .filter(|f| open_notice_keys.contains(&motor::email_followup_notice_key(f)))
        .map(motor::email_followup_prepared_action)
        .collect()
}

/// Especificações `WhatsAppApprovalDraft` para avisos `Kind::Waiting` abertos (`AState::New`) que
/// já possuem um rascunho vivo (`resposta::live_draft`) na cópia cifrada. Nunca chama modelo.
pub fn prepared_waiting_specs(now: i64) -> Vec<crate::prepared_actions::PreparedActionSpec> {
    let open_waiting: Vec<estado::Aviso> = runtime()
        .state
        .avisos
        .iter()
        .filter(|a| a.kind == Kind::Waiting && a.state == AState::New)
        .cloned()
        .collect();
    if open_waiting.is_empty() {
        return Vec::new();
    }
    crate::whatsapp::pessoal::with_store(|store| {
        let mut out = Vec::new();
        for a in &open_waiting {
            let Some(loc) = locate(store, &a.chat_id) else {
                continue;
            };
            let Some(draft_item) = resposta::live_draft(store, &loc.chat, now) else {
                continue;
            };
            if draft_item.text.trim().is_empty() {
                continue;
            }
            let last_msg = loc
                .copy
                .messages
                .iter()
                .find(|m| m.id == a.ref_id)
                .or_else(|| loc.copy.messages.last())
                .map(|m| m.text.as_str())
                .unwrap_or("");
            out.push(motor::waiting_prepared_action(
                &a.key,
                &a.chat_id,
                &loc.name,
                last_msg,
                &draft_item.text,
            ));
        }
        out
    })
    .unwrap_or_default()
}

/// Especificações `FollowUpDraft` (`chat_id: Some(...)`) para cobranças proativas de WhatsApp
/// ainda abertas (`Kind::FollowUp`, `AState::New`, sem prefixo `em-`). Usa o rascunho vivo se já
/// existir ou o modelo determinístico local, sem chamar LLM.
pub fn prepared_whatsapp_followup_specs(
    now: i64,
) -> Vec<crate::prepared_actions::PreparedActionSpec> {
    let open_followups: Vec<estado::Aviso> = runtime()
        .state
        .avisos
        .iter()
        .filter(|a| {
            a.kind == Kind::FollowUp && a.state == AState::New && !a.chat_id.starts_with("em-")
        })
        .cloned()
        .collect();
    if open_followups.is_empty() {
        return Vec::new();
    }
    crate::whatsapp::pessoal::with_store(|store| {
        let mut out = Vec::new();
        for a in &open_followups {
            let Some(loc) = locate(store, &a.chat_id) else {
                continue;
            };
            let Some(last) = loc.copy.messages.last() else {
                continue;
            };
            let target = (!a.ref_id.is_empty())
                .then(|| loc.copy.messages.iter().find(|m| m.id == a.ref_id))
                .flatten()
                .or_else(|| loc.copy.messages.iter().rev().find(|m| m.from_me))
                .unwrap_or(last);
            let (summary_prefix, deterministic_draft) =
                build_whatsapp_followup_draft(&target.text, target.ts, now);
            let draft = resposta::live_draft(store, &loc.chat, now)
                .map(|d| d.text.trim())
                .filter(|t| !t.is_empty())
                .map(str::to_string)
                .unwrap_or(deterministic_draft);
            out.push(motor::whatsapp_followup_prepared_action(
                &a.key,
                &a.chat_id,
                &loc.name,
                summary_prefix.trim(),
                &draft,
            ));
        }
        out
    })
    .unwrap_or_default()
}

/// Especificações `AgendaProposal` para propostas pendentes em `agenda` que correspondem a avisos
/// `sug:agenda:*` ainda abertos (`AState::New`). Só leitura: nunca cria evento.
pub fn prepared_agenda_proposal_specs(
    _now: i64,
) -> Vec<crate::prepared_actions::PreparedActionSpec> {
    let open_proposal_ids: std::collections::HashSet<String> = runtime()
        .state
        .avisos
        .iter()
        .filter(|a| a.kind == Kind::Suggestion && a.state == AState::New)
        .filter_map(|a| a.key.strip_prefix("sug:agenda:").map(str::to_string))
        .collect();
    if open_proposal_ids.is_empty() {
        return Vec::new();
    }
    crate::agenda::pending_proposals_for_ids(&open_proposal_ids)
        .iter()
        .map(motor::agenda_proposal_prepared_action)
        .collect()
}

/// O limite de "conversa esperando" de uma conversa, em horas (1 a 72).
#[tauri::command]
pub fn proativo_set_limit(
    window: WebviewWindow,
    chat_id: String,
    hours: i64,
) -> Result<View, String> {
    crate::window_guard::only_hub(&window)?;
    change(|state| {
        if chat_id.is_empty() || chat_id.len() > 32 {
            return Err("conversa inválida".into());
        }
        let hours = estado::clamp_hours(hours);
        if hours == estado::DEFAULT_WAIT_H {
            state.limits.remove(&chat_id);
        } else {
            state.limits.insert(chat_id, hours);
        }
        Ok(())
    })
}

const FOLLOWUP_EXCERPT_CHARS: usize = 80;

fn followup_media_phrase(trimmed: &str) -> Option<&'static str> {
    match trimmed {
        "[imagem]" => Some("a imagem"),
        "[vídeo]" => Some("o vídeo"),
        "[documento]" => Some("o documento"),
        "[áudio]" => Some("o áudio"),
        "[localização]" => Some("a localização"),
        "[contato]" => Some("o contato"),
        "[mensagem]" => Some("a mensagem"),
        _ => None,
    }
}

fn followup_elapsed_label(now: i64, msg_ts: i64) -> String {
    let days = now.saturating_sub(msg_ts).max(0) / 86_400_000;
    match days {
        0 => "hoje".to_string(),
        1 => "há 1 dia".to_string(),
        n => format!("há {n} dias"),
    }
}

fn build_whatsapp_followup_draft(target_text: &str, target_ts: i64, now: i64) -> (String, String) {
    let elapsed = followup_elapsed_label(now, target_ts);
    let trimmed = target_text.trim();
    let media_phrase = followup_media_phrase(trimmed);
    let body_for_excerpt = if media_phrase.is_some() {
        ""
    } else if let Some(rest) = trimmed.strip_prefix("[áudio]") {
        rest.trim()
    } else {
        trimmed
    };
    let clean_excerpt =
        crate::whatsapp::rascunho_tool::clean_single_line(body_for_excerpt, FOLLOWUP_EXCERPT_CHARS);

    if let Some(media) = media_phrase {
        (
            format!("Sem resposta {elapsed} para {media} enviada "),
            format!("Olá! Passando para saber se conseguiu ver {media} que enviei."),
        )
    } else if !clean_excerpt.is_empty() {
        let draft = if clean_excerpt.ends_with('?') {
            format!("Olá! Passando para retomar minha mensagem: “{clean_excerpt}”")
        } else {
            format!(
                "Olá! Passando para saber se conseguiu ver minha mensagem sobre “{clean_excerpt}”."
            )
        };
        (
            format!("Sem resposta {elapsed} sobre “{clean_excerpt}” "),
            draft,
        )
    } else {
        (
            format!("Sem resposta {elapsed} desde sua última mensagem "),
            format!("Olá! Passando para saber se conseguiu ver a mensagem que enviei {elapsed}."),
        )
    }
}

/// Prepara um rascunho local de cobrança no quadro (nunca envia nada nem chama modelo).
fn prepare_followup_draft(
    store: &mut Store,
    chat_id: &str,
    ref_id: Option<&str>,
    now: i64,
) -> Result<(), String> {
    let chat = store
        .chat_ids()
        .into_iter()
        .find(|c| kanban::card_id(c) == chat_id)
        .ok_or_else(|| "conversa não encontrada".to_string())?;
    let (last_id, target_id, target_text, target_ts) = {
        let copy = store
            .chat(&chat)
            .ok_or_else(|| "conversa não encontrada".to_string())?;
        let last = copy
            .messages
            .last()
            .ok_or_else(|| "conversa sem mensagens".to_string())?;
        let target = ref_id
            .filter(|id| !id.is_empty())
            .and_then(|id| copy.messages.iter().find(|m| m.id == id))
            .or_else(|| copy.messages.iter().rev().find(|m| m.from_me))
            .unwrap_or(last);
        (
            last.id.clone(),
            target.id.clone(),
            target.text.clone(),
            target.ts,
        )
    };

    let (summary_prefix, draft) = build_whatsapp_followup_draft(&target_text, target_ts, now);

    crate::whatsapp::rascunho_tool::stage_cited_draft(
        store,
        &chat,
        last_id,
        target_id,
        summary_prefix,
        draft,
        now,
    );
    Ok(())
}

fn clean_routine_name(raw: &str, fallback: &str) -> String {
    let clean: String = raw
        .chars()
        .filter(|c| !c.is_control())
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let base = if clean.is_empty() { fallback } else { &clean };
    base.chars()
        .take(crate::rotinas::modelo::MAX_NOME)
        .collect()
}

fn weekly_horario_from_ts(ts: i64) -> Option<crate::rotinas::modelo::Horario> {
    let (_, _, _, hour, min) = local_parts_at(ts, ZONE);
    let dia = crate::rotinas::modelo::dia_de(ts);
    let weekday = crate::rotinas::modelo::dia_da_semana(&dia)?;
    Some(crate::rotinas::modelo::Horario {
        hora: u8::try_from(hour).ok()?,
        minuto: u8::try_from(min).ok()?,
        ate: None,
        dias: vec![weekday],
        em: None,
    })
}

/// Monta a proposta de rotina em memória para uma sugestão `rotina` despachando pelo prefixo da
/// chave (`sug:rot-wa:`, `sug:rot-mail:`, `sug:rot-task:`, `sug:rot-manual:` e legado `sug:rot-`).
/// Nunca salva em disco nem aprova sozinha.
fn routine_proposal_for_aviso(
    store: Option<&Store>,
    mail: Option<&crate::mail::nativo::followup::PersonalMailSnapshot>,
    tasks: Option<&[crate::tasks::model::TodoItem]>,
    routines: Option<&[crate::rotinas::modelo::Rotina]>,
    aviso: &Aviso,
) -> Result<crate::rotinas::modelo::Entrada, String> {
    if aviso.key.starts_with("sug:rot-mail:") {
        let found = mail.and_then(|s| {
            s.sent
                .iter()
                .find(|m| m.thread_opaque_id == aviso.chat_id && m.msg_opaque_id == aviso.ref_id)
                .or_else(|| {
                    s.sent
                        .iter()
                        .rev()
                        .find(|m| m.thread_opaque_id == aviso.chat_id)
                })
        });
        let label = found
            .map(|m| m.recipient_name.trim())
            .filter(|r| !r.is_empty() && !r.contains('@'))
            .or_else(|| found.map(|m| m.subject.trim()).filter(|s| !s.is_empty()))
            .unwrap_or("");
        let raw_name = if label.is_empty() {
            "Rascunho semanal de e-mail".to_string()
        } else {
            format!("Rascunho semanal: {label}")
        };
        let nome = clean_routine_name(&raw_name, "Rascunho semanal de e-mail");
        let horario = weekly_horario_from_ts(found.map_or(aviso.at_ms, |m| m.sent_ms));
        return Ok(crate::rotinas::modelo::Entrada {
            id: None,
            nome,
            passos: vec![crate::rotinas::modelo::Passo {
                ferramenta: crate::mail::rascunho_tool::TOOL_ID.to_string(),
                argumentos: serde_json::json!({
                    "thread_id": aviso.chat_id,
                    "msg_id": aviso.ref_id,
                }),
            }],
            horario,
            vigia: None,
        });
    }

    if aviso.key.starts_with("sug:rot-task:") {
        let found = tasks.and_then(|list| list.iter().find(|t| t.id == aviso.ref_id));
        let clean_title = found
            .map(|t| {
                t.text
                    .chars()
                    .filter(|c| !c.is_control())
                    .collect::<String>()
                    .split_whitespace()
                    .collect::<Vec<_>>()
                    .join(" ")
            })
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "Tarefa semanal".to_string());
        let title_for_tool: String = clean_title.chars().take(200).collect();
        let raw_name = format!("Tarefa semanal: {clean_title}");
        let nome = clean_routine_name(&raw_name, "Tarefa semanal");
        let ts = found
            .and_then(|t| crate::mail::nativo::iso_para_ms(&t.created_at))
            .unwrap_or(aviso.at_ms);
        let horario = weekly_horario_from_ts(ts);
        return Ok(crate::rotinas::modelo::Entrada {
            id: None,
            nome,
            passos: vec![crate::rotinas::modelo::Passo {
                ferramenta: crate::tasks::ferramentas::PROPOR_ID.to_string(),
                argumentos: serde_json::json!({
                    "itens": [{
                        "title": title_for_tool,
                        "date_state": "unspecified",
                        "time_state": "unspecified",
                    }]
                }),
            }],
            horario,
            vigia: None,
        });
    }

    if aviso.key.starts_with("sug:rot-manual:") {
        let (routine_id, weekday, hour) = parse_manual_ref_id(&aviso.ref_id)
            .ok_or_else(|| "Sugestão de rotina manual inválida.".to_string())?;
        let rotina = routines
            .and_then(|list| list.iter().find(|r| r.id == routine_id))
            .ok_or_else(|| "A rotina original não existe mais.".to_string())?;
        if rotina.passos.is_empty() {
            return Err("A rotina original não possui passos válidos.".to_string());
        }
        let nome = clean_routine_name(&format!("Agendar: {}", rotina.nome), "Rotina semanal");
        let horario = Some(crate::rotinas::modelo::Horario {
            hora: hour.min(23),
            minuto: 0,
            ate: None,
            dias: vec![weekday.min(6)],
            em: None,
        });
        return Ok(crate::rotinas::modelo::Entrada {
            id: None,
            nome,
            passos: rotina.passos.clone(),
            horario,
            vigia: None,
        });
    }

    // WhatsApp (`sug:rot-wa:` e legado `sug:rot-`): rascunho local no quadro.
    let (contact, msg_ts) = store
        .and_then(|s| locate(s, &aviso.chat_id))
        .map(|loc| {
            let ts = loc
                .copy
                .messages
                .iter()
                .find(|m| m.id == aviso.ref_id)
                .map(|m| m.ts);
            (loc.name, ts)
        })
        .unwrap_or_default();
    let clean_contact: String = contact
        .chars()
        .filter(|c| !c.is_control())
        .collect::<String>()
        .trim()
        .to_string();
    let raw_name = if clean_contact.is_empty() {
        "Resposta semanal".to_string()
    } else {
        format!("Resposta semanal: {clean_contact}")
    };
    let nome = clean_routine_name(&raw_name, "Resposta semanal");
    let horario = msg_ts.and_then(weekly_horario_from_ts);
    Ok(crate::rotinas::modelo::Entrada {
        id: None,
        nome,
        passos: vec![crate::rotinas::modelo::Passo {
            ferramenta: crate::whatsapp::rascunho_tool::TOOL_ID.to_string(),
            argumentos: serde_json::json!({
                "chat_id": aviso.chat_id,
                "msg_id": aviso.ref_id,
            }),
        }],
        horario,
        vigia: None,
    })
}

fn dismiss_aviso_in(state: &mut State, id: &str) -> Result<(), String> {
    let aviso = state
        .avisos
        .iter_mut()
        .find(|a| a.key == id)
        .ok_or_else(|| "aviso não encontrado".to_string())?;
    aviso.state = AState::Dismissed;
    Ok(())
}

/// "Cobrar": cria o rascunho de cobrança no quadro (WhatsApp) ou na conta pessoal de e-mail
/// (`em-`), sem enviar nenhuma mensagem.
/// Aceita o Hub (por chave do aviso) e a ilha / Meu dia (por id opaco do cartão da conversa).
#[tauri::command]
pub async fn proativo_followup_draft(
    app: AppHandle,
    window: WebviewWindow,
    id: String,
) -> Result<View, String> {
    crate::window_guard::only_any(&window, &[crate::HUB_LABEL, crate::island::WINDOW_LABEL])?;
    let (chat_id, ref_id, dismiss_key) = {
        let rt = runtime();
        if let Some(aviso) = rt.state.avisos.iter().find(|a| a.key == id) {
            if aviso.kind != Kind::FollowUp {
                return Err("aviso não é de cobrança".into());
            }
            (
                aviso.chat_id.clone(),
                Some(aviso.ref_id.clone()),
                Some(id.clone()),
            )
        } else if window.label() == crate::island::WINDOW_LABEL && !id.trim().is_empty() {
            let matching_key = rt
                .state
                .avisos
                .iter()
                .find(|a| a.kind == Kind::FollowUp && a.state == AState::New && a.chat_id == id)
                .map(|a| a.key.clone());
            (id.clone(), None, matching_key)
        } else {
            return Err("aviso não encontrado".into());
        }
    };
    let now = SystemClock.now_ms();
    let is_email = followup_draft_channel(&chat_id) == DraftChannel::Email;
    if is_email {
        crate::mail::nativo::followup::abrir_rascunho_thread(&chat_id, None).await?;
    } else {
        crate::whatsapp::pessoal::with_store_saved(|store| {
            prepare_followup_draft(store, &chat_id, ref_id.as_deref(), now)
        })
        .ok_or_else(|| "A cópia das conversas não está aberta.".to_string())??;
    }
    let res = if let Some(key) = dismiss_key {
        change(|state| dismiss_aviso_in(state, &key))
    } else {
        Ok(current_view())
    };
    if res.is_ok() {
        politica::with_policy_mut(|policy| {
            record_action_outcome(
                policy,
                politica::AlertType::FollowUp,
                &chat_id,
                politica::Outcome::Clicou,
                now,
            );
        });
        if is_email {
            crate::prepared_actions::emit_changed(&app);
        } else {
            let _ = app.emit_to(crate::HUB_LABEL, "whatsapp-pessoal", ());
            let _ = app.emit_to(crate::island::WINDOW_LABEL, "whatsapp-pessoal", ());
        }
    }
    res
}

/// "Criar rotina": envia uma proposta em memória para `rotinas` (nunca salva nem aprova sozinha).
#[tauri::command]
pub fn proativo_propose_routine(window: WebviewWindow, id: String) -> Result<View, String> {
    crate::window_guard::only_hub(&window)?;
    let aviso = {
        let rt = runtime();
        let aviso = rt
            .state
            .avisos
            .iter()
            .find(|a| a.key == id)
            .ok_or("aviso não encontrado")?;
        if aviso.kind != Kind::Suggestion || aviso.key.starts_with("sug:agenda:") {
            return Err("aviso não é sugestão de rotina".into());
        }
        aviso.clone()
    };
    let mail = crate::mail::nativo::followup::cached_snapshot();
    let tasks = crate::tasks::all_open_and_done();
    let routines = crate::rotinas::rotinas_em_memoria();
    let entrada = crate::whatsapp::pessoal::with_store(|store| {
        routine_proposal_for_aviso(
            Some(store),
            mail.as_ref(),
            tasks.as_deref(),
            Some(&routines),
            &aviso,
        )
    })
    .unwrap_or_else(|| {
        routine_proposal_for_aviso(
            None,
            mail.as_ref(),
            tasks.as_deref(),
            Some(&routines),
            &aviso,
        )
    })?;
    crate::rotinas::propor_em_memoria(entrada)?;
    let now = SystemClock.now_ms();
    politica::with_policy_mut(|policy| {
        record_action_outcome(
            policy,
            politica::AlertType::Suggestion,
            &aviso.chat_id,
            politica::Outcome::Clicou,
            now,
        );
    });
    Ok(current_view())
}

/// O limite de "esperando resposta do outro", em dias (1 a 30; padrão 3).
#[tauri::command]
pub fn proativo_set_followup_days(window: WebviewWindow, days: i64) -> Result<View, String> {
    crate::window_guard::only_hub(&window)?;
    change(|state| {
        let clamped = estado::clamp_followup_days(days);
        state.followup_days = if clamped == estado::DEFAULT_FOLLOWUP_DAYS {
            None
        } else {
            Some(clamped)
        };
        Ok(())
    })
}

/// Aplica o feedback do dono sobre um aviso no estado local (sem rede, sem modelo, sem texto).
#[cfg(test)]
pub fn apply_feedback(
    state: &mut State,
    id: &str,
    action: &str,
    now_ms: i64,
) -> Result<(), &'static str> {
    apply_feedback_with_policy(state, None, id, action, now_ms)
}

/// Aplica o feedback do dono gravando regras de silêncio diretamente em `PolicyState` quando presente.
pub(crate) fn apply_feedback_with_policy(
    state: &mut State,
    policy: Option<&mut politica::PolicyState>,
    id: &str,
    action: &str,
    now_ms: i64,
) -> Result<(), &'static str> {
    let pos = state
        .avisos
        .iter()
        .position(|a| a.key == id)
        .ok_or("aviso não encontrado")?;
    let kind = state.avisos[pos].kind;
    let chat_id = state.avisos[pos].chat_id.clone();
    let key = state.avisos[pos].key.clone();

    let record_in_policy = |policy: Option<&mut politica::PolicyState>, target: Option<&str>| {
        if let Some(policy) = policy {
            if let Some(alert_type) = politica::AlertType::from_kind(kind) {
                policy.record(alert_type, target, feedback_outcome(action), now_ms);
            }
        }
    };

    match action {
        "useful" => {
            state.avisos[pos].state = AState::Dismissed;
            state.useful_count = state.useful_count.saturating_add(1);
            let target = (!chat_id.is_empty()).then_some(chat_id.as_str());
            record_in_policy(policy, target);
            Ok(())
        }
        "notUseful" => {
            state.avisos[pos].state = AState::Dismissed;
            state.not_useful_count = state.not_useful_count.saturating_add(1);
            let target = (!chat_id.is_empty()).then_some(chat_id.as_str());
            record_in_policy(policy, target);
            Ok(())
        }
        "muteChat" => {
            if chat_id.is_empty() {
                return Err("conversa inválida");
            }
            state.avisos[pos].state = AState::Dismissed;
            for other in state.avisos.iter_mut() {
                if other.state == AState::New
                    && other.chat_id == chat_id
                    && matches!(other.kind, Kind::Waiting | Kind::FollowUp | Kind::Promise)
                {
                    other.state = AState::Dismissed;
                }
            }
            if let Some(policy) = policy {
                policy.mute_chat(&chat_id, now_ms);
                if let Some(alert_type) = politica::AlertType::from_kind(kind) {
                    policy.record_outcome_only(
                        alert_type,
                        Some(&chat_id),
                        politica::Outcome::Calou,
                        now_ms,
                    );
                }
            } else {
                state.push_rule(SuppressionRule {
                    id: hash_id("rl", &format!("mute-chat:{chat_id}")),
                    kind: RuleKind::MuteChat,
                    chat_id,
                    at_ms: now_ms,
                });
            }
            state.not_useful_count = state.not_useful_count.saturating_add(1);
            Ok(())
        }
        "waitMore" => {
            if kind != Kind::Waiting || chat_id.is_empty() {
                return Err("ação inválida para este aviso");
            }
            state.avisos[pos].state = AState::Dismissed;
            let next = estado::step_up_hours(state.limit_hours(&chat_id));
            state.limits.insert(chat_id.clone(), next);
            state.not_useful_count = state.not_useful_count.saturating_add(1);
            record_in_policy(policy, Some(&chat_id));
            Ok(())
        }
        "muteSuggestion" => {
            if kind != Kind::Suggestion {
                return Err("ação inválida para este aviso");
            }
            let (rule_kind, seed, sub) = if key.starts_with("sug:agenda:") {
                (RuleKind::MuteSuggestionAgenda, "mute-sug:agenda", "agenda")
            } else {
                (RuleKind::MuteSuggestionRotina, "mute-sug:rotina", "rotina")
            };
            state.avisos[pos].state = AState::Dismissed;
            if let Some(policy) = policy {
                policy.mute_suggestion(sub, now_ms);
                policy.record_outcome_only(
                    politica::AlertType::Suggestion,
                    Some(&format!("sug:{sub}")),
                    politica::Outcome::Calou,
                    now_ms,
                );
            } else {
                state.push_rule(SuppressionRule {
                    id: hash_id("rl", seed),
                    kind: rule_kind,
                    chat_id: String::new(),
                    at_ms: now_ms,
                });
            }
            state.not_useful_count = state.not_useful_count.saturating_add(1);
            Ok(())
        }
        _ => Err("ação inválida"),
    }
}

/// Remove uma regra aprendida pelo id opaco.
#[cfg(test)]
pub fn delete_rule(state: &mut State, id: &str) -> Result<(), &'static str> {
    if state.remove_rule(id) {
        Ok(())
    } else {
        Err("regra não encontrada")
    }
}

/// Resultado registrado na política para o feedback do Hub. "waitMore" só ajusta o limite de
/// espera daquela conversa: conta como `Pulou`, para não disparar o recuo global de "waiting".
fn feedback_outcome(action: &str) -> politica::Outcome {
    match action {
        "useful" => politica::Outcome::Clicou,
        "muteChat" | "muteSuggestion" => politica::Outcome::Calou,
        "waitMore" => politica::Outcome::Pulou,
        _ => politica::Outcome::Dispensou,
    }
}

/// Feedback do dono em um aviso do Hub: "useful", "notUseful", "muteChat", "waitMore" ou "muteSuggestion".
#[tauri::command]
pub fn proativo_feedback(
    window: WebviewWindow,
    id: String,
    action: String,
) -> Result<View, String> {
    crate::window_guard::only_hub(&window)?;
    let now = SystemClock.now_ms();
    {
        let mut rt = runtime();
        politica::with_policy_mut(|policy| {
            apply_feedback_with_policy(&mut rt.state, Some(policy), &id, &action, now)
                .map_err(String::from)
        })?;
        rt.state.last_interaction_ms = Some(now);
        persist(&rt.state);
    }
    crate::prepared_actions::emit_changed(window.app_handle());
    Ok(current_view())
}

#[cfg(test)]
thread_local! {
    /// Só o teste que segura `pausa_global_test_guard` enxerga a pausa global.
    pub(crate) static PAUSA_NESTE_TESTE: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

#[cfg(test)]
pub(crate) struct PausaGlobalTestGuard {
    _lock: std::sync::MutexGuard<'static, ()>,
    prev_silencio: bool,
    prev_integrations: bool,
}

#[cfg(test)]
impl Drop for PausaGlobalTestGuard {
    fn drop(&mut self) {
        silencio::definir_pausa_global_em_memoria_para_teste(self.prev_silencio);
        crate::integrations::set_paused(self.prev_integrations);
        PAUSA_NESTE_TESTE.set(false);
    }
}

#[cfg(test)]
pub(crate) fn pausa_global_test_guard() -> PausaGlobalTestGuard {
    static LOCK: std::sync::LazyLock<std::sync::Mutex<()>> =
        std::sync::LazyLock::new(|| std::sync::Mutex::new(()));
    let lock = LOCK
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let prev_silencio = silencio::modos_no_app().pausa_global;
    let prev_integrations = crate::integrations::PAUSED.load(std::sync::atomic::Ordering::Relaxed);
    silencio::definir_pausa_global_em_memoria_para_teste(false);
    crate::integrations::set_paused(false);
    PAUSA_NESTE_TESTE.set(true);
    PausaGlobalTestGuard {
        _lock: lock,
        prev_silencio,
        prev_integrations,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::proativo::dose::tests::{FakeClock, ZONE as TZ};
    use crate::whatsapp::resposta::KIND_CITES;
    use crate::whatsapp::store::StoredMessage;

    const A: &str = "5500000000001@s.whatsapp.net";

    #[test]
    fn feedback_outcome_wait_more_nao_conta_como_dispensa() {
        assert_eq!(feedback_outcome("waitMore"), politica::Outcome::Pulou);
        assert_eq!(feedback_outcome("notUseful"), politica::Outcome::Dispensou);
        assert_eq!(feedback_outcome("useful"), politica::Outcome::Clicou);
        assert_eq!(feedback_outcome("muteChat"), politica::Outcome::Calou);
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

    fn store() -> Store {
        // Uma pasta por chamada: os testes rodam em paralelo e uma pasta
        // compartilhada dava AlreadyExists numa corrida entre eles.
        static NEXT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let n = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let dir =
            std::env::temp_dir().join(format!("lumen-proativo-view-{}-{n}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        Store::open(&dir.join("pessoal.lumen"), [4u8; 32]).unwrap()
    }

    #[test]
    fn the_view_shows_the_waiting_notice_and_the_promise_with_their_context_only_for_the_hub() {
        let clock = FakeClock::at(2026, 12, 2, 10, 0);
        let now = clock.now_ms();
        let mut store = store();
        store.upsert(
            A,
            "Ana Sintetica",
            vec![
                msg("a1", false, "Consegue o contrato?", now - 120_000),
                msg("a2", false, "Preciso até sexta", now - 60_000),
                msg("a3", true, "te envio o contrato dia 11", now),
            ],
        );
        let mut state = State::default();
        let mut doser = dose::Doser::default();
        let env = Env {
            now_ms: now,
            zone: TZ,
            quota: Status::Ok,
            proposals: None,
            auto_paused: false,
            email_snapshot: None,
            tasks: &[],
            manual_runs: &[],
        };
        let out = motor::tick_with_policy(&store, &mut state, &mut doser, &env, |_, _, _| false);
        let view = build_view(&store, &state, &out.held, now, Status::Ok);
        assert!(view.held.is_empty());
        assert!(!view.auto_paused);
        assert_eq!(view.promises.len(), 1);
        assert_eq!(view.promises[0].name, "Ana Sintetica");
        assert_eq!(view.promises[0].said, "te envio o contrato dia 11");
        assert_eq!(view.promises[0].context.len(), 2);
        assert_eq!(view.promises[0].context[0].who, "them");
        assert_eq!(
            (
                view.quiet_start,
                view.quiet_end,
                view.default_hours,
                view.group_hours
            ),
            (22, 7, 4, 2)
        );
        assert_eq!(view.chats.len(), 1);
        assert_eq!(view.brain, "ok");
        // O estado em disco não leva o texto.
        let json = serde_json::to_string(&state).unwrap();
        assert!(!json.contains("contrato") && !json.contains("Ana"));
    }

    #[test]
    fn auto_completed_promises_are_excluded_from_view_and_open_promises_count() {
        let clock = FakeClock::at(2026, 12, 2, 10, 0);
        let said = clock.now_ms();
        let mut store = store();
        store.upsert(
            A,
            "Ana Sintetica",
            vec![msg("a1", true, "te envio o contrato dia 4", said)],
        );
        let mut state = State::default();
        let mut doser = dose::Doser::default();
        let chat_ids = vec![kanban::card_id(A)];

        motor::tick_with_policy(
            &store,
            &mut state,
            &mut doser,
            &Env {
                now_ms: said,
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
        assert_eq!(open_promises_in(&state, &chat_ids), 1);
        assert_eq!(
            build_view(&store, &state, &[], said, Status::Ok)
                .promises
                .len(),
            1
        );

        // Sexta: lembrete sai.
        clock.advance_min(48 * 60);
        let fri = clock.now_ms();
        motor::tick_with_policy(
            &store,
            &mut state,
            &mut doser,
            &Env {
                now_ms: fri,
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
        assert_eq!(open_promises_in(&state, &chat_ids), 1);
        let before_done = build_view(&store, &state, &[], fri, Status::Ok);
        assert_eq!(before_done.promises.len(), 1);
        assert_eq!(before_done.avisos.len(), 1);

        // Dono cumpre depois: sai da contagem de briefing e da visão do Hub.
        clock.advance_min(15);
        let done_ts = clock.now_ms();
        store.upsert(A, "", vec![msg("a2", true, "Pronto, enviei!", done_ts)]);
        motor::tick_with_policy(
            &store,
            &mut state,
            &mut doser,
            &Env {
                now_ms: done_ts,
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
        assert_eq!(open_promises_in(&state, &chat_ids), 0);
        let after_done = build_view(&store, &state, &[], done_ts, Status::Ok);
        assert!(after_done.promises.is_empty());
        assert!(after_done.avisos.is_empty());
    }

    #[test]
    fn the_toast_and_the_island_are_generic() {
        let (title, body) = toast_text(2, 3);
        assert!(!title.is_empty());
        assert!(body.contains('2') && body.contains('3'));
        let (_, one) = toast_text(1, 0);
        assert!(!one.contains("Ana") && !one.is_empty());
    }

    #[test]
    fn there_is_no_timer_here_and_nothing_from_a_conversation_reaches_the_log() {
        // D10: nada de timer, intervalo ou tarefa de fundo neste módulo; o ciclo é o da ponte pessoal.
        for (name, src) in [
            ("mod", include_str!("mod.rs")),
            ("broker", include_str!("broker.rs")),
            ("dose", include_str!("dose.rs")),
            ("estado", include_str!("estado.rs")),
            ("missao", include_str!("missao.rs")),
            ("memoria", include_str!("memoria.rs")),
            ("canais", include_str!("canais.rs")),
            ("proposta", include_str!("proposta.rs")),
            ("escolha", include_str!("escolha.rs")),
            ("fixadas", include_str!("fixadas.rs")),
            ("motor", include_str!("motor.rs")),
            ("observacao", include_str!("observacao.rs")),
            ("politica", include_str!("politica.rs")),
            ("promessa", include_str!("promessa.rs")),
            ("permissoes", include_str!("permissoes.rs")),
            ("silencio", include_str!("silencio.rs")),
            ("sugestao", include_str!("sugestao.rs")),
        ] {
            let code = src.split("#[cfg(test)]").next().unwrap();
            for banned in [
                "sleep(",
                "interval(",
                "thread::spawn",
                "spawn_blocking",
                "async_runtime::spawn",
                "set_interval",
                "Timer",
            ] {
                assert!(!code.contains(banned), "{name}.rs usa {banned}");
            }
            for line in code.lines().filter(|l| l.contains("log::line")) {
                assert!(
                    !line.contains("text")
                        && !line.contains("said")
                        && !line.contains("name")
                        && !line.contains("body"),
                    "{name}.rs põe texto no log: {line}"
                );
            }
        }
        // Quem chama são os ciclos que já existiam (ponte pessoal, vigia e e-mail pessoal).
        let pessoal = include_str!("../whatsapp/pessoal.rs");
        assert_eq!(pessoal.matches("proativo::after_cycle").count(), 1);
        let vigia = include_str!("../vigia/mod.rs");
        let vigia_code = vigia.split("#[cfg(test)]").next().unwrap();
        assert_eq!(
            vigia_code.matches("proativo::housekeeping_cycle").count(),
            1
        );
        let mail = include_str!("../mail/mod.rs");
        let mail_code = mail.split("#[cfg(test)]").next().unwrap();
        assert!(
            mail_code.contains("proativo::housekeeping_cycle"),
            "mail/mod.rs deve chamar proativo::housekeeping_cycle após ciclo ativo"
        );
    }

    #[test]
    fn followup_draft_places_card_on_board_with_draft_without_sending() {
        let clock = FakeClock::at(2026, 12, 10, 10, 0);
        let now = clock.now_ms();
        let mut store = store();
        store.upsert(
            A,
            "Ana Sintetica",
            vec![msg(
                "o1",
                true,
                "Conseguiu ver o contrato?",
                now - 4 * 86_400_000,
            )],
        );
        let chat_id = kanban::card_id(A);
        prepare_followup_draft(&mut store, &chat_id, Some("o1"), now).unwrap();
        assert_eq!(kanban::column_of(&store, A), Some(Column::NeedsYou));
        assert!(resposta::live_draft(&store, A, now).is_some());
        assert_eq!(
            resposta::get(&store, KIND_CITES, A).map(|i| i.text.as_str()),
            Some("1\to1")
        );
        let mut tokens = HashMap::new();
        let cards = kanban::build(&store, Status::Ok, &mut tokens, now);
        assert_eq!(cards.len(), 1);
        assert_eq!(cards[0].column, Column::NeedsYou);
        let summary = cards[0].summary.as_deref().unwrap_or("");
        assert!(
            summary.contains("4 dias"),
            "resumo deve citar dias: {summary}"
        );
        assert!(
            summary.contains("Conseguiu ver o contrato?"),
            "resumo deve citar trecho: {summary}"
        );
        assert_eq!(cards[0].sources.len(), 1);
        assert_eq!(cards[0].sources[0].message_id, "o1");
        let draft = cards[0].draft.as_deref().unwrap_or("");
        assert!(
            draft.contains("Conseguiu ver o contrato?"),
            "rascunho deve ser contextual: {draft}"
        );
    }

    #[test]
    fn followup_draft_handles_media_labels_with_citation() {
        let clock = FakeClock::at(2026, 12, 10, 10, 0);
        let now = clock.now_ms();
        let mut store = store();
        store.upsert(
            A,
            "Ana Sintetica",
            vec![msg("doc1", true, "[documento]", now - 2 * 86_400_000)],
        );
        let chat_id = kanban::card_id(A);
        prepare_followup_draft(&mut store, &chat_id, Some("doc1"), now).unwrap();
        let mut tokens = HashMap::new();
        let cards = kanban::build(&store, Status::Ok, &mut tokens, now);
        assert_eq!(cards.len(), 1);
        assert!(cards[0]
            .summary
            .as_deref()
            .is_some_and(|s| s.contains("2 dias") && s.contains("documento")));
        assert!(cards[0]
            .draft
            .as_deref()
            .is_some_and(|d| d.contains("documento")));
        assert_eq!(cards[0].sources.len(), 1);
        assert_eq!(cards[0].sources[0].message_id, "doc1");
    }

    #[test]
    fn routine_proposal_from_suggestion_is_valid_and_in_memory_only() {
        let clock = FakeClock::at(2026, 12, 7, 9, 30);
        let now = clock.now_ms();
        let mut store = store();
        let reply = "Bom dia! Segue o link da reunião semanal.";
        store.upsert(A, "Ana Sintetica", vec![msg("r3", true, reply, now)]);
        let chat_id = kanban::card_id(A);
        let aviso = Aviso {
            key: "sug:rot-0123456789abcdef".into(),
            kind: Kind::Suggestion,
            chat_id: chat_id.clone(),
            ref_id: "r3".into(),
            at_ms: now,
            state: AState::New,
        };
        let entrada = routine_proposal_for_aviso(Some(&store), None, None, None, &aviso).unwrap();
        assert!(entrada.nome.contains("Ana Sintetica"));
        assert_eq!(entrada.passos.len(), 1);
        assert_eq!(
            entrada.passos[0].ferramenta,
            crate::whatsapp::rascunho_tool::TOOL_ID
        );
        assert_eq!(
            entrada.passos[0].argumentos,
            serde_json::json!({ "chat_id": chat_id, "msg_id": "r3" })
        );
        // Nenhum texto privado da mensagem vaza para a Entrada serializada.
        let serialized = serde_json::to_string(&entrada).unwrap();
        assert!(!serialized.contains(reply));
        assert!(entrada.horario.is_some());
        let id = crate::rotinas::propor_em_memoria(entrada).unwrap();
        assert!(id.starts_with("prop-"));
    }

    #[test]
    fn dismissed_followup_aviso_disappears_from_view_and_does_not_retrigger() {
        let clock = FakeClock::at(2026, 12, 10, 10, 0);
        let now = clock.now_ms();
        let mut store = store();
        store.upsert(
            A,
            "Ana Sintetica",
            vec![msg(
                "o1",
                true,
                "Conseguiu revisar o orçamento?",
                now - 4 * 86_400_000,
            )],
        );
        let mut state = State::default();
        let mut doser = dose::Doser::default();
        let policy = politica::PolicyState::default();
        let env = Env {
            now_ms: now,
            zone: TZ,
            quota: Status::Ok,
            proposals: None,
            auto_paused: false,
            email_snapshot: None,
            tasks: &[],
            manual_runs: &[],
        };
        let first = motor::tick_with_policy_state(&store, &mut state, &mut doser, &env, &policy);
        assert_eq!(first.group.len(), 1);
        let aviso_id = first.group[0].key.clone();
        assert_eq!(
            build_view(&store, &state, &[], now, Status::Ok)
                .avisos
                .len(),
            1
        );

        // Falha antes de dispensar não altera o estado do aviso.
        assert!(prepare_followup_draft(&mut store, "inexistente", Some("o1"), now).is_err());
        assert_eq!(state.avisos[0].state, AState::New);

        // Sucesso prepara o rascunho e dispensa o aviso.
        prepare_followup_draft(&mut store, &first.group[0].chat_id, Some("o1"), now).unwrap();
        dismiss_aviso_in(&mut state, &aviso_id).unwrap();
        assert_eq!(state.avisos[0].state, AState::Dismissed);
        assert!(
            build_view(&store, &state, &[], now, Status::Ok)
                .avisos
                .is_empty(),
            "aviso dispensado deve sair da View imediatamente"
        );

        // Próximo passe de motor::followups não reabre o aviso dispensado.
        let second = motor::tick_with_policy_state(&store, &mut state, &mut doser, &env, &policy);
        assert!(second.group.is_empty());
        assert!(build_view(&store, &state, &[], now, Status::Ok)
            .avisos
            .is_empty());
    }

    #[test]
    fn feedback_useful_mute_chat_wait_more_suggestion_and_delete_rule_work_without_plaintext() {
        let clock = FakeClock::at(2026, 12, 7, 14, 0);
        let now = clock.now_ms();
        let mut store = store();
        store.upsert(
            A,
            "Ana Sintetica",
            vec![msg(
                "a1",
                false,
                "Pode mandar o contrato hoje?",
                now - 5 * 3_600_000,
            )],
        );
        let chat_id = kanban::card_id(A);
        let mut state = State::default();
        state.push_aviso(Aviso {
            key: format!("espera:{chat_id}:m1"),
            kind: Kind::Waiting,
            chat_id: chat_id.clone(),
            ref_id: "a1".into(),
            at_ms: now,
            state: AState::New,
        });
        state.push_aviso(Aviso {
            key: "sug:agenda:ev-1".into(),
            kind: Kind::Suggestion,
            chat_id: String::new(),
            ref_id: "ev-1".into(),
            at_ms: now,
            state: AState::New,
        });
        state.push_aviso(Aviso {
            key: "sug:rep:abc".into(),
            kind: Kind::Suggestion,
            chat_id: chat_id.clone(),
            ref_id: "a1".into(),
            at_ms: now,
            state: AState::New,
        });

        // "waitMore" dobra o limite (4 -> 8 h) e dispensa o aviso sem criar regra de silêncio.
        let wait_key = format!("espera:{chat_id}:m1");
        assert!(apply_feedback(&mut state, &wait_key, "waitMore", now).is_ok());
        assert_eq!(state.limit_hours(&chat_id), 8);
        assert!(state.rules.is_empty());

        // "useful" dispensa sem criar regra de supressão.
        state.push_aviso(Aviso {
            key: format!("espera:{chat_id}:m2"),
            kind: Kind::Waiting,
            chat_id: chat_id.clone(),
            ref_id: "a1".into(),
            at_ms: now + 1,
            state: AState::New,
        });
        assert!(apply_feedback(
            &mut state,
            &format!("espera:{chat_id}:m2"),
            "useful",
            now + 2
        )
        .is_ok());
        assert_eq!(state.useful_count, 1);
        assert!(state.rules.is_empty());

        // "muteChat" cria regra opaca e build_view resolve o nome a partir da cópia cifrada.
        state.push_aviso(Aviso {
            key: format!("espera:{chat_id}:m3"),
            kind: Kind::Waiting,
            chat_id: chat_id.clone(),
            ref_id: "a1".into(),
            at_ms: now + 3,
            state: AState::New,
        });
        assert!(apply_feedback(
            &mut state,
            &format!("espera:{chat_id}:m3"),
            "muteChat",
            now + 4
        )
        .is_ok());
        assert!(apply_feedback(&mut state, "sug:agenda:ev-1", "muteSuggestion", now + 5).is_ok());
        assert!(apply_feedback(&mut state, "sug:rep:abc", "muteSuggestion", now + 6).is_ok());
        assert_eq!(state.rules.len(), 3);

        // O estado serializado não tem nenhum nome nem texto de conversa.
        let json = serde_json::to_string(&state).unwrap();
        assert!(!json.contains("Ana") && !json.contains("contrato"));

        // A visão do Hub resolve o nome da conversa silenciada em tempo de leitura.
        let view = build_view(&store, &state, &[], now + 10, Status::Ok);
        assert_eq!(view.rules.len(), 3);
        assert_eq!(view.rules[0].kind, RuleKind::MuteChat);
        assert_eq!(view.rules[0].name, "Ana Sintetica");
        assert_eq!(view.rules[1].kind, RuleKind::MuteSuggestionAgenda);
        assert_eq!(view.rules[2].kind, RuleKind::MuteSuggestionRotina);
        assert_eq!(view.chats[0].hours, 8);

        // Apagar uma regra remove do estado.
        let rule_id = view.rules[0].id.clone();
        assert!(delete_rule(&mut state, &rule_id).is_ok());
        assert!(!state.is_chat_muted(&chat_id));
        assert!(delete_rule(&mut state, &rule_id).is_err());
    }

    #[test]
    fn record_delivered_mostrou_skips_suppressed_and_undelivered_items() {
        use std::collections::BTreeMap;

        let clock = FakeClock::at(2026, 12, 10, 10, 0);
        let now = clock.now_ms();
        let chat_id = kanban::card_id(A);
        let waiting_aviso = Aviso {
            key: format!("espera:{chat_id}:m1"),
            kind: Kind::Waiting,
            chat_id: chat_id.clone(),
            ref_id: "m1".into(),
            at_ms: now,
            state: AState::New,
        };
        let promise_aviso = Aviso {
            key: "promessa:pr-1".into(),
            kind: Kind::Promise,
            chat_id: chat_id.clone(),
            ref_id: "pr-1".into(),
            at_ms: now,
            state: AState::New,
        };
        let island_avail = broker::SurfaceAvailability {
            island_available: true,
            toast_available: false,
            self_chat_enabled: false,
            os_quiet: false,
        };
        let no_surface = broker::SurfaceAvailability::default();

        // 1) falaCaladas mutes "conversa" with waiting-only -> zero Mostrou entries.
        let mut caladas = BTreeMap::new();
        caladas.insert("conversa".to_string(), now + 7 * 86_400_000);
        let waiting_only = motor::Released {
            urgent: vec![waiting_aviso.clone()],
            ..motor::Released::default()
        };
        let plan_muted_only = broker::plan_proativo(1, 0, &caladas, now, island_avail);
        assert!(plan_muted_only.surface.is_none());
        let mut policy = politica::PolicyState::default();
        record_delivered_mostrou(&waiting_only, &[], &plan_muted_only, |at, tg| {
            policy.record(at, tg, politica::Outcome::Mostrou, now);
        });
        assert!(
            policy.entries.is_empty(),
            "suppressed waiting-only must record zero Mostrou"
        );

        // 2) falaCaladas mutes "conversa" with waiting + promise -> Mostrou only for Promise.
        let mixed = motor::Released {
            urgent: vec![waiting_aviso.clone()],
            group: vec![promise_aviso.clone()],
            ..motor::Released::default()
        };
        let plan_mixed = broker::plan_proativo(1, 1, &caladas, now, island_avail);
        assert_eq!(plan_mixed.surface, Some(broker::Surface::Island));
        assert_eq!(plan_mixed.waiting, 0);
        assert_eq!(plan_mixed.others, 1);
        record_delivered_mostrou(&mixed, &[], &plan_mixed, |at, tg| {
            policy.record(at, tg, politica::Outcome::Mostrou, now);
        });
        assert_eq!(policy.entries.len(), 1);
        assert_eq!(policy.entries[0].alert_type, politica::AlertType::Promise);

        // 3) pick_proativo_surface returns None -> zero Mostrou entries even when unmuted.
        let empty_caladas = BTreeMap::new();
        let plan_none = broker::plan_proativo(1, 1, &empty_caladas, now, no_surface);
        assert!(plan_none.surface.is_none());
        let mut policy_none = politica::PolicyState::default();
        record_delivered_mostrou(&mixed, &[], &plan_none, |at, tg| {
            policy_none.record(at, tg, politica::Outcome::Mostrou, now);
        });
        assert!(
            policy_none.entries.is_empty(),
            "undelivered notice with surface None must record zero Mostrou"
        );

        // 4) Unmuted with available surface -> records Mostrou for both Waiting and Promise.
        let plan_full = broker::plan_proativo(1, 1, &empty_caladas, now, island_avail);
        assert_eq!(plan_full.surface, Some(broker::Surface::Island));
        let mut policy_full = politica::PolicyState::default();
        record_delivered_mostrou(&mixed, &[], &plan_full, |at, tg| {
            policy_full.record(at, tg, politica::Outcome::Mostrou, now);
        });
        assert_eq!(policy_full.entries.len(), 2);
        assert_eq!(
            policy_full.entries[0].alert_type,
            politica::AlertType::Waiting
        );
        assert_eq!(
            policy_full.entries[1].alert_type,
            politica::AlertType::Promise
        );
    }

    #[test]
    fn collect_mostrou_items_inclui_retidos_liberados_mesmo_com_filtrado_vazio() {
        use std::collections::BTreeMap;

        let clock = FakeClock::at(2026, 12, 15, 15, 0);
        let now = clock.now_ms();
        let alvo_waiting = politica::opaque_target(Some("contato-a@c.us"));
        let alvo_promise = politica::opaque_target(Some("contato-b@c.us"));
        let liberados = vec![
            silencio::Aviso {
                id: format!("{}1", silencio::PREFIXO_PROATIVO),
                assunto: silencio::id_do_assunto("contato-a@c.us"),
                prioridade: silencio::Prioridade::Alta,
                e_pedido_de_aprovacao: false,
                vence_ms: None,
                resolvido: false,
                criado_ms: now - 120_000,
                tipo_alerta: Some(politica::AlertType::Waiting),
                alvo_opaco: alvo_waiting.clone(),
            },
            silencio::Aviso {
                id: format!("{}2", silencio::PREFIXO_PROATIVO),
                assunto: silencio::id_do_assunto("contato-b@c.us"),
                prioridade: silencio::Prioridade::Media,
                e_pedido_de_aprovacao: false,
                vence_ms: None,
                resolvido: false,
                criado_ms: now - 60_000,
                tipo_alerta: Some(politica::AlertType::Promise),
                alvo_opaco: alvo_promise.clone(),
            },
        ];

        let vazio = motor::Released::default();
        let empty_caladas = BTreeMap::new();
        let island_avail = broker::SurfaceAvailability {
            island_available: true,
            toast_available: true,
            self_chat_enabled: false,
            os_quiet: false,
        };
        let plan = broker::plan_proativo(1, 1, &empty_caladas, now, island_avail);
        let items = collect_mostrou_items(&vazio, &liberados, &plan);
        assert_eq!(
            items,
            vec![
                (politica::AlertType::Waiting, alvo_waiting.clone()),
                (politica::AlertType::Promise, alvo_promise.clone()),
            ]
        );

        // Quando a ilha confirma exibição, ambos entram na política como Outcome::Mostrou.
        let mut broker_state = broker::BrokerState::default();
        let mut policy = politica::PolicyState::default();
        let delivery_id =
            broker_state.register_pending_island(broker::PendingDeliveryKind::Proativo {
                plan,
                mostrou_items: items,
                now_ms: now,
            });
        broker::resolve_island_ack(
            &mut broker_state,
            &mut policy,
            &delivery_id,
            broker::IslandAckOutcome::Displayed,
            island_avail,
            ZONE,
        );
        assert_eq!(policy.entries.len(), 2);
        assert_eq!(policy.entries[0].alert_type, politica::AlertType::Waiting);
        assert_eq!(policy.entries[0].target_hash, alvo_waiting);
        assert_eq!(policy.entries[0].outcome, politica::Outcome::Mostrou);
        assert_eq!(policy.entries[1].alert_type, politica::AlertType::Promise);
        assert_eq!(policy.entries[1].target_hash, alvo_promise);
        assert_eq!(policy.entries[1].outcome, politica::Outcome::Mostrou);
    }

    #[test]
    fn legacy_estado_auto_paused_migrates_into_politica_and_clears_legacy_flag() {
        let clock = FakeClock::at(2026, 12, 10, 10, 0);
        let now = clock.now_ms();
        let legacy_json = r#"{"quietStart":22,"quietEnd":7,"limits":{},"promises":[],"avisos":[{"key":"pausa-auto","kind":"autoPaused","chatId":"","refId":"","atMs":100,"state":"new"}],"scanMs":10,"suggestMs":20,"quotaTold":false,"autoPaused":true}"#;
        let mut state: State = serde_json::from_str(legacy_json).unwrap();
        assert!(state.auto_paused);
        let mut policy = politica::PolicyState::default();

        let (state_changed, policy_changed) =
            migrate_legacy_auto_pause(&mut state, &mut policy, now);
        assert!(state_changed);
        assert!(policy_changed);
        assert!(
            !state.auto_paused,
            "legacy flag must be cleared on migration"
        );
        assert!(state.avisos.iter().all(|a| a.kind != Kind::AutoPaused));
        assert!(policy.is_auto_paused(now));
        assert!(policy.resume_notice_sent);

        // Idempotent on second run.
        assert_eq!(
            migrate_legacy_auto_pause(&mut state, &mut policy, now),
            (false, false)
        );
    }

    #[test]
    fn all_three_reactivation_paths_clear_politica_and_legacy_estado_auto_pause() {
        let clock = FakeClock::at(2026, 12, 10, 10, 0);
        let now = clock.now_ms();
        let mut store = store();
        store.upsert(
            A,
            "Ana Sintetica",
            vec![msg("a1", false, "Pode mandar hoje?", now - 5 * 3_600_000)],
        );

        // Path 1: Settings `proativo_apagar_regra("auto-pause")` via `delete_policy_rule_in`.
        let mut state = State {
            auto_paused: true,
            ..State::default()
        };
        let mut policy = politica::PolicyState::default();
        policy.adopt_legacy_auto_pause(now);
        policy.record(
            politica::AlertType::BomDia,
            None,
            politica::Outcome::Calou,
            now,
        );
        assert!(policy.is_auto_paused(now));

        // Deleting a non-auto-pause rule leaves auto-pause intact.
        let (rules_after_mute, resumed_mute) =
            delete_policy_rule_in(&mut state, &mut policy, "mute:bomDia", now, TZ);
        assert!(!resumed_mute);
        assert!(policy.is_auto_paused(now));
        assert_eq!(rules_after_mute.len(), 1);
        assert_eq!(rules_after_mute[0].kind, politica::RuleKind::AutoPause);

        // Deleting "auto-pause" clears both PolicyState and legacy State.auto_paused.
        let (rules_after_auto, resumed_auto) = delete_policy_rule_in(
            &mut state,
            &mut policy,
            politica::AUTO_PAUSE_RULE_ID,
            now,
            TZ,
        );
        assert!(resumed_auto);
        assert!(rules_after_auto.is_empty());
        assert!(!policy.is_auto_paused(now));
        assert!(!state.auto_paused);

        // Next motor::tick runs normally after reactivation.
        let mut doser = dose::Doser::default();
        let env = Env {
            now_ms: now,
            zone: TZ,
            quota: Status::Ok,
            proposals: None,
            auto_paused: policy.is_auto_paused(now),
            email_snapshot: None,
            tasks: &[],
            manual_runs: &[],
        };
        let out = motor::tick_with_policy(&store, &mut state, &mut doser, &env, |at, tg, ms| {
            policy.is_blocked(at, tg, ms)
        });
        assert_eq!(out.urgent.len(), 1, "next tick resumes alerts normally");

        // Paths 2 & 3: Island `proativo_religar` and Hub `proativo_resume` both use
        // `resume_auto_pause_in`, clearing PolicyState and legacy State.auto_paused identically.
        let mut state_island = State {
            auto_paused: true,
            ..State::default()
        };
        let mut policy_island = politica::PolicyState::default();
        policy_island.adopt_legacy_auto_pause(now);
        resume_auto_pause_in(&mut state_island, &mut policy_island, now);
        assert!(!policy_island.is_auto_paused(now));
        assert!(!state_island.auto_paused);
        assert_eq!(policy_island.resumed_at_ms, now);
        assert_eq!(state_island.last_interaction_ms, Some(now));
    }

    #[test]
    fn aviso_view_waiting_resolves_ref_id_and_falls_back_to_last_when_evicted() {
        let clock = FakeClock::at(2026, 12, 7, 14, 0);
        let now = clock.now_ms();
        let mut store = store();
        store.upsert(
            A,
            "Ana Sintetica",
            vec![
                msg(
                    "m1",
                    false,
                    "Pode mandar o contrato até sexta?",
                    now - 6 * 3_600_000,
                ),
                msg("m2", true, "Mando ainda hoje!", now - 1_000),
            ],
        );
        let chat_id = kanban::card_id(A);
        let state = State::default();

        let matched = aviso_view(
            Some(&store),
            None,
            None,
            None,
            &state,
            &Aviso {
                key: format!("espera:{chat_id}:m1"),
                kind: Kind::Waiting,
                chat_id: chat_id.clone(),
                ref_id: "m1".into(),
                at_ms: now,
                state: AState::New,
            },
            now,
        );
        assert_eq!(matched.text, "Pode mandar o contrato até sexta?");

        let evicted = aviso_view(
            Some(&store),
            None,
            None,
            None,
            &state,
            &Aviso {
                key: format!("espera:{chat_id}:old"),
                kind: Kind::Waiting,
                chat_id,
                ref_id: "evicted-id".into(),
                at_ms: now,
                state: AState::New,
            },
            now,
        );
        assert_eq!(evicted.text, "Mando ainda hoje!");
    }

    #[test]
    fn summary_chat_counts_excludes_muted_chats() {
        let clock = FakeClock::at(2026, 12, 10, 10, 0);
        let now = clock.now_ms();
        let b = "5500000000002@s.whatsapp.net";
        let mut store = store();
        store.upsert(
            A,
            "Ana Sintetica",
            vec![msg(
                "a1",
                false,
                "Pode mandar o contrato?",
                now - 5 * 3_600_000,
            )],
        );
        store.upsert(
            b,
            "Bruno Sintetico",
            vec![msg(
                "b1",
                true,
                "Conseguiu revisar o orçamento?",
                now - 4 * 86_400_000,
            )],
        );
        let mut state = State::default();
        assert_eq!(summary_chat_counts_with_state(&store, &state, now), (1, 1));

        let a_id = kanban::card_id(A);
        let b_id = kanban::card_id(b);
        state.push_rule(SuppressionRule {
            id: hash_id("rl", &format!("mute-chat:{b_id}")),
            kind: RuleKind::MuteChat,
            chat_id: b_id,
            at_ms: now,
        });
        assert_eq!(summary_chat_counts_with_state(&store, &state, now), (1, 0));

        state.push_rule(SuppressionRule {
            id: hash_id("rl", &format!("mute-chat:{a_id}")),
            kind: RuleKind::MuteChat,
            chat_id: a_id,
            at_ms: now,
        });
        assert_eq!(summary_chat_counts_with_state(&store, &state, now), (0, 0));
    }

    #[test]
    fn conversas_da_pauta_separam_devo_responder_aguardo_e_ambiguo() {
        let clock = FakeClock::at(2026, 12, 10, 10, 0);
        let now = clock.now_ms();
        let aguardo = "5500000000003@s.whatsapp.net";
        let ambigua = "5500000000004@s.whatsapp.net";
        let respondida = "5500000000005@s.whatsapp.net";
        let mut store = store();
        // Precisa de resposta: a última é do outro e pergunta.
        store.upsert(
            A,
            "Ana Sintetica",
            vec![msg(
                "a1",
                false,
                "Pode mandar o contrato?",
                now - 5 * 3_600_000,
            )],
        );
        // Aguardo: o dono falou por último há quatro dias.
        store.upsert(
            aguardo,
            "Bruno Sintetico",
            vec![msg("b1", true, "Conseguiu revisar?", now - 4 * 86_400_000)],
        );
        // Origem ambígua: "ok" com outras palavras, o modelo ainda não classificou.
        store.upsert(
            ambigua,
            "Carla Sintetica",
            vec![msg(
                "c1",
                false,
                "ok, vou ver e te falo",
                now - 5 * 3_600_000,
            )],
        );
        // Respondida: o dono respondeu depois da pergunta.
        store.upsert(
            respondida,
            "Dani Sintetica",
            vec![
                msg("d1", false, "Pode mandar?", now - 6 * 3_600_000),
                msg("d2", true, "Mandei agora", now - 3_600_000),
            ],
        );
        let state = State::default();
        let mut got = conversas_da_pauta_with_state(&store, &state, now);
        got.sort_by(|x, y| x.0.cmp(&y.0));
        let esperado = {
            let mut v = vec![
                (kanban::card_id(A), Sinal::DevoResponder),
                (kanban::card_id(aguardo), Sinal::AguardoResposta),
                (kanban::card_id(ambigua), Sinal::OrigemAmbigua),
            ];
            v.sort_by(|x, y| x.0.cmp(&y.0));
            v
        };
        assert_eq!(got, esperado, "a respondida fica de fora");

        // A origem ambígua não entra na contagem "esperando você" do resumo.
        assert_eq!(summary_chat_counts_with_state(&store, &state, now).0, 1);

        // Cartão estável e sem o número da conversa.
        let cartao = kanban::card_id(A);
        assert!(got.iter().any(|(c, _)| *c == cartao));
        assert!(!cartao.contains("5500000000001"));
        assert_eq!(
            conversas_da_pauta_with_state(&store, &state, now),
            conversas_da_pauta_with_state(&store, &state, now),
            "a mesma leitura dá o mesmo id"
        );
    }

    #[test]
    fn conversa_silenciada_sai_da_pauta() {
        let clock = FakeClock::at(2026, 12, 10, 10, 0);
        let now = clock.now_ms();
        let mut store = store();
        store.upsert(
            A,
            "Ana Sintetica",
            vec![msg(
                "a1",
                false,
                "Pode mandar o contrato?",
                now - 5 * 3_600_000,
            )],
        );
        let mut state = State::default();
        assert_eq!(conversas_da_pauta_with_state(&store, &state, now).len(), 1);
        let a_id = kanban::card_id(A);
        state.push_rule(SuppressionRule {
            id: hash_id("rl", &format!("mute-chat:{a_id}")),
            kind: RuleKind::MuteChat,
            chat_id: a_id,
            at_ms: now,
        });
        assert!(conversas_da_pauta_with_state(&store, &state, now).is_empty());
    }

    #[test]
    fn legacy_suppression_rules_feedback_and_caladas_migrate_into_policy_state_and_delete() {
        use std::collections::BTreeMap;

        let clock = FakeClock::at(2026, 12, 10, 10, 0);
        let now = clock.now_ms();
        let mut store = store();
        store.upsert(
            A,
            "Ana Sintetica",
            vec![msg(
                "a1",
                false,
                "Pode mandar o contrato?",
                now - 5 * 3_600_000,
            )],
        );
        let a_id = kanban::card_id(A);
        let mut state = State {
            useful_count: 4,
            not_useful_count: 1,
            ..State::default()
        };
        state.push_rule(SuppressionRule {
            id: hash_id("rl", &format!("mute-chat:{a_id}")),
            kind: RuleKind::MuteChat,
            chat_id: a_id.clone(),
            at_ms: now - 1_000,
        });
        state.push_rule(SuppressionRule {
            id: hash_id("rl", "mute-sug:agenda"),
            kind: RuleKind::MuteSuggestionAgenda,
            chat_id: String::new(),
            at_ms: now - 1_000,
        });
        let mut caladas = BTreeMap::new();
        caladas.insert("bomDia".to_string(), now + 3 * politica::DAY_MS);

        let mut policy = politica::PolicyState::default();
        let (state_changed, policy_changed) =
            migrate_legacy_estado(&mut state, &mut policy, &caladas, now);
        assert!(state_changed);
        assert!(policy_changed);
        assert!(
            state.rules.is_empty(),
            "legacy rules must be cleared after migration"
        );
        assert!(policy.is_chat_muted(&a_id, now));
        assert!(policy.is_suggestion_muted("agenda", now));
        assert!(policy.is_blocked(politica::AlertType::BomDia, None, now));
        assert_eq!(policy.legacy_useful_count, 4);
        assert_eq!(policy.legacy_not_useful_count, 1);

        // Hub view resolves migrated chat mute name from encrypted store without plaintext on disk.
        let view = build_view_with_policy(&store, &state, Some(&policy), &[], now, Status::Ok);
        assert_eq!(view.rules.len(), 2);
        let chat_rule = view
            .rules
            .iter()
            .find(|r| r.kind == RuleKind::MuteChat)
            .expect("muteChat rule projected from PolicyState");
        assert_eq!(chat_rule.name, "Ana Sintetica");

        // Deleting via unified delete_policy_rule_in removes rule from PolicyState.
        let (remaining, _) = delete_policy_rule_in(&mut state, &mut policy, &chat_rule.id, now, TZ);
        assert!(!policy.is_chat_muted(&a_id, now));
        assert!(remaining.iter().all(|r| r.id != chat_rule.id));
    }

    #[test]
    fn promise_followup_and_routine_actions_record_expected_outcomes_in_policy() {
        let clock = FakeClock::at(2026, 12, 10, 10, 0);
        let now = clock.now_ms();
        let chat_a = kanban::card_id(A);
        let mut state = State::default();
        state.promises.push(estado::Promise {
            id: "pr-done".into(),
            channel: estado::PromiseChannel::Whatsapp,
            chat_id: chat_a.clone(),
            msg_id: "m1".into(),
            date: None,
            why: None,
            state: PState::Open,
            at_ms: now - 3_600_000,
        });
        state.promises.push(estado::Promise {
            id: "pr-dismiss".into(),
            channel: estado::PromiseChannel::Whatsapp,
            chat_id: chat_a.clone(),
            msg_id: "m2".into(),
            date: None,
            why: None,
            state: PState::Open,
            at_ms: now - 3_600_000,
        });
        state.promises.push(estado::Promise {
            id: "pr-date".into(),
            channel: estado::PromiseChannel::Whatsapp,
            chat_id: chat_a.clone(),
            msg_id: "m3".into(),
            date: None,
            why: None,
            state: PState::Open,
            at_ms: now - 3_600_000,
        });

        let mut policy = politica::PolicyState::default();

        // 1) proativo_promise_close (done=true -> Clicou; done=false -> Dispensou)
        close_promise_in(&mut state, &mut policy, "pr-done", true, now).unwrap();
        assert_eq!(state.promise_mut("pr-done").unwrap().state, PState::Done);
        assert_eq!(
            policy.entries.last().unwrap().alert_type,
            politica::AlertType::Promise
        );
        assert_eq!(
            policy.entries.last().unwrap().outcome,
            politica::Outcome::Clicou
        );
        assert_eq!(
            policy.entries.last().unwrap().target_hash.as_deref(),
            Some(chat_a.as_str())
        );

        close_promise_in(&mut state, &mut policy, "pr-dismiss", false, now).unwrap();
        assert_eq!(
            state.promise_mut("pr-dismiss").unwrap().state,
            PState::Dismissed
        );
        assert_eq!(
            policy.entries.last().unwrap().alert_type,
            politica::AlertType::Promise
        );
        assert_eq!(
            policy.entries.last().unwrap().outcome,
            politica::Outcome::Dispensou
        );
        assert_eq!(
            policy.entries.last().unwrap().target_hash.as_deref(),
            Some(chat_a.as_str())
        );

        // 2) proativo_promise_date -> Clicou
        set_promise_date_in(&mut state, &mut policy, "pr-date", "2026-12-12", now, TZ).unwrap();
        assert_eq!(
            state.promise_mut("pr-date").unwrap().date.as_deref(),
            Some("2026-12-12")
        );
        assert_eq!(
            policy.entries.last().unwrap().alert_type,
            politica::AlertType::Promise
        );
        assert_eq!(
            policy.entries.last().unwrap().outcome,
            politica::Outcome::Clicou
        );
        assert_eq!(
            policy.entries.last().unwrap().target_hash.as_deref(),
            Some(chat_a.as_str())
        );

        // 3) proativo_promise_prepare_reply -> Clicou
        record_action_outcome(
            &mut policy,
            politica::AlertType::Promise,
            &chat_a,
            politica::Outcome::Clicou,
            now,
        );
        assert_eq!(
            policy.entries.last().unwrap().alert_type,
            politica::AlertType::Promise
        );
        assert_eq!(
            policy.entries.last().unwrap().outcome,
            politica::Outcome::Clicou
        );

        // 4) proativo_followup_draft -> Clicou (FollowUp)
        record_action_outcome(
            &mut policy,
            politica::AlertType::FollowUp,
            &chat_a,
            politica::Outcome::Clicou,
            now,
        );
        assert_eq!(
            policy.entries.last().unwrap().alert_type,
            politica::AlertType::FollowUp
        );
        assert_eq!(
            policy.entries.last().unwrap().outcome,
            politica::Outcome::Clicou
        );

        // 5) proativo_propose_routine -> Clicou (Suggestion)
        record_action_outcome(
            &mut policy,
            politica::AlertType::Suggestion,
            &chat_a,
            politica::Outcome::Clicou,
            now,
        );
        assert_eq!(
            policy.entries.last().unwrap().alert_type,
            politica::AlertType::Suggestion
        );
        assert_eq!(
            policy.entries.last().unwrap().outcome,
            politica::Outcome::Clicou
        );

        let summary = policy.outcome_summary_7d(now, TZ);
        assert_eq!(summary.totals.clicou, 5);
        assert_eq!(summary.totals.dispensou, 1);
    }

    #[test]
    fn housekeeping_slot_debounces_rapid_back_to_back_calls() {
        let slot = AtomicI64::new(i64::MIN);
        let clock = FakeClock::at(2026, 12, 11, 10, 0);
        let t0 = clock.now_ms();

        // Primeira chamada passa.
        assert!(claim_housekeeping_slot(&slot, t0, HOUSEKEEPING_DEBOUNCE_MS));
        // Chamadas imediatas e dentro da janela de 30 s são debounced.
        assert!(!claim_housekeeping_slot(
            &slot,
            t0,
            HOUSEKEEPING_DEBOUNCE_MS
        ));
        assert!(!claim_housekeeping_slot(
            &slot,
            t0 + HOUSEKEEPING_DEBOUNCE_MS - 1,
            HOUSEKEEPING_DEBOUNCE_MS
        ));
        // Exatamente ao completar 30 s, passa de novo.
        assert!(claim_housekeeping_slot(
            &slot,
            t0 + HOUSEKEEPING_DEBOUNCE_MS,
            HOUSEKEEPING_DEBOUNCE_MS
        ));
        // Nova chamada logo em seguida é debounced novamente.
        assert!(!claim_housekeeping_slot(
            &slot,
            t0 + HOUSEKEEPING_DEBOUNCE_MS + 5_000,
            HOUSEKEEPING_DEBOUNCE_MS
        ));
    }

    #[test]
    fn merge_housekeeping_held_preserves_whatsapp_items_and_updates_housekeeping_items() {
        let wa_waiting = Aviso {
            key: "wait:c1:m1".into(),
            kind: Kind::Waiting,
            chat_id: "c1".into(),
            ref_id: "m1".into(),
            at_ms: 100,
            state: AState::New,
        };
        let wa_rotina = Aviso {
            key: "sug:rotina:r1".into(),
            kind: Kind::Suggestion,
            chat_id: "c1".into(),
            ref_id: "m2".into(),
            at_ms: 100,
            state: AState::New,
        };
        let old_agenda = Aviso {
            key: "sug:agenda:old".into(),
            kind: Kind::Suggestion,
            chat_id: String::new(),
            ref_id: "old".into(),
            at_ms: 100,
            state: AState::New,
        };
        let new_agenda = Aviso {
            key: "sug:agenda:new".into(),
            kind: Kind::Suggestion,
            chat_id: String::new(),
            ref_id: "new".into(),
            at_ms: 200,
            state: AState::New,
        };

        let merged = merge_housekeeping_held(
            &[wa_waiting.clone(), wa_rotina.clone(), old_agenda],
            std::slice::from_ref(&new_agenda),
        );
        assert_eq!(merged, vec![wa_waiting, wa_rotina, new_agenda]);
    }

    #[test]
    fn pausa_global_ativa_unifica_silencio_e_integrations_paused() {
        let _guard = super::pausa_global_test_guard();
        assert!(!super::pausa_global_ativa());

        super::silencio::definir_pausa_global_em_memoria_para_teste(true);
        assert!(super::pausa_global_ativa());

        super::silencio::definir_pausa_global_em_memoria_para_teste(false);
        assert!(!super::pausa_global_ativa());

        crate::integrations::set_paused(true);
        assert!(super::pausa_global_ativa());

        crate::integrations::set_paused(false);
        assert!(!super::pausa_global_ativa());
    }

    #[test]
    fn build_view_with_sources_resolves_email_promises_and_followups_while_toast_stays_generic() {
        use crate::mail::nativo::followup::{
            EmailFollowUp, PersonalMailSnapshot, SentEmailPreview,
        };
        use crate::mail::nativo::Provedor;
        use estado::{PState, Promise, PromiseChannel};

        let clock = FakeClock::at(2026, 12, 11, 10, 0);
        let now = clock.now_ms();
        let snap = PersonalMailSnapshot {
            followups: vec![EmailFollowUp {
                id_opaco: "em-followview0001".into(),
                entry_id: "gm:acct1:mf1".into(),
                conta_id: "acct1".into(),
                provedor: Provedor::Gmail,
                recipient_name: "Carla Sintética".into(),
                recipient_address: "carla@sintetico.test".into(),
                subject: "Proposta revisada".into(),
                sent_ms: now - 4 * 86_400_000,
                elapsed_days: 4,
            }],
            sent: vec![SentEmailPreview {
                thread_opaque_id: "em-promview000001".into(),
                msg_opaque_id: "em-msgview0000001".into(),
                entry_id: "gm:acct1:mp1".into(),
                conta_id: "acct1".into(),
                provedor: Provedor::Gmail,
                recipient_name: "Bruno Sintético".into(),
                recipient_address: "bruno@sintetico.test".into(),
                subject: "Contrato Q4".into(),
                preview: "Encaminho o contrato assinado até amanhã.\n\n--\nAssinatura".into(),
                sent_ms: now - 3_600_000,
                has_attachment: false,
            }],
        };

        let mut state = State::default();
        state.promises.push(Promise {
            id: "pr-em-1".into(),
            chat_id: "em-promview000001".into(),
            msg_id: "em-msgview0000001".into(),
            channel: PromiseChannel::Email,
            date: Some("2026-12-12".into()),
            why: None,
            state: PState::Open,
            at_ms: now - 3_600_000,
        });
        state.avisos.push(Aviso {
            key: "em-follow:em-followview0001".into(),
            kind: Kind::FollowUp,
            chat_id: "em-followview0001".into(),
            ref_id: "em-followview0001".into(),
            at_ms: now,
            state: AState::New,
        });

        let view = build_view_with_sources(None, Some(&snap), &state, None, &[], now, Status::Ok);
        assert_eq!(view.promises.len(), 1);
        assert_eq!(view.promises[0].name, "Bruno Sintético");
        assert!(view.promises[0].said.contains("Encaminho o contrato"));
        assert!(!view.promises[0].said.contains("Assinatura"));
        assert_eq!(view.promises[0].context.len(), 1);
        assert!(view.promises[0].context[0]
            .text
            .contains("Assunto: Contrato Q4"));

        assert_eq!(view.avisos.len(), 1);
        assert_eq!(view.avisos[0].name, "Carla Sintética");
        assert!(view.avisos[0].text.contains("Proposta revisada"));
        assert!(view.avisos[0].text.contains("há 4 dias"));

        // Toast e ilha continuam genéricos sem nome/assunto.
        let (title, body) = toast_text(1, 1);
        assert!(!title.contains("Bruno") && !title.contains("Carla"));
        assert!(!body.contains("Contrato") && !body.contains("Proposta"));
    }

    #[test]
    fn multi_source_routine_proposals_and_aviso_views_dispatch_and_submit_to_proposta_hub() {
        use crate::mail::nativo::followup::{PersonalMailSnapshot, SentEmailPreview};
        use crate::mail::nativo::Provedor;
        use crate::rotinas::modelo::{Passo, Rotina};
        use crate::tasks::model::{TodoItem, TodoPriority};

        let clock = FakeClock::at(2026, 12, 21, 9, 30);
        let now = clock.now_ms();
        let mut wa_store = store();
        let reply = "Bom dia! Segue o link da reunião semanal.";
        wa_store.upsert(A, "Ana Sintetica", vec![msg("w3", true, reply, now)]);
        let chat_id = kanban::card_id(A);

        let mail_snap = PersonalMailSnapshot {
            followups: Vec::new(),
            sent: vec![SentEmailPreview {
                thread_opaque_id: "em-th0000000001".into(),
                msg_opaque_id: "em-ms0000000001".into(),
                entry_id: "gm:acct1:m1".into(),
                conta_id: "acct1".into(),
                provedor: Provedor::Gmail,
                recipient_name: "Carla Sintética".into(),
                recipient_address: "carla@sintetico.test".into(),
                subject: "Resumo semanal de projetos".into(),
                preview: "Corpo privado que nunca deve aparecer no Hub.".into(),
                sent_ms: now,
                has_attachment: false,
            }],
        };
        let tasks = vec![TodoItem {
            id: "tk-weekly-1".into(),
            text: "Fechar planilha semanal".into(),
            due: String::new(),
            due_date: None,
            due_time: None,
            time_zone: crate::tasks::model::TODO_TIME_ZONE.into(),
            alert_minutes: 20,
            priority: TodoPriority::Normal,
            tags: Vec::new(),
            subtasks: Vec::new(),
            recurrence: None,
            series_id: None,
            done: false,
            created_at: "2026-12-21T12:30:00Z".into(),
            done_at: None,
            snoozed_until: None,
            source: None,
            source_stale: false,
            original_due_date: None,
            rollover_count: 0,
            last_rollover_at: None,
            version: 1,
            deleted_at: None,
        }];
        let routines = vec![Rotina {
            id: "rt-manual-1".into(),
            nome: "Conferir status".into(),
            passos: vec![Passo {
                ferramenta: "ping".into(),
                argumentos: serde_json::json!({}),
            }],
            horario: None,
            vigia: None,
            aprovacao: None,
            aprovada_em_ms: None,
            ultimo_dia: None,
            ultima: None,
            pendente: None,
        }];

        let aviso_wa = Aviso {
            key: "sug:rot-wa:0123456789abcdef".into(),
            kind: Kind::Suggestion,
            chat_id: chat_id.clone(),
            ref_id: "w3".into(),
            at_ms: now,
            state: AState::New,
        };
        let aviso_mail = Aviso {
            key: "sug:rot-mail:0123456789abcdef".into(),
            kind: Kind::Suggestion,
            chat_id: "em-th0000000001".into(),
            ref_id: "em-ms0000000001".into(),
            at_ms: now,
            state: AState::New,
        };
        let aviso_task = Aviso {
            key: "sug:rot-task:0123456789abcdef".into(),
            kind: Kind::Suggestion,
            chat_id: String::new(),
            ref_id: "tk-weekly-1".into(),
            at_ms: now,
            state: AState::New,
        };
        let aviso_manual = Aviso {
            key: "sug:rot-manual:0123456789abcdef".into(),
            kind: Kind::Suggestion,
            chat_id: String::new(),
            ref_id: "rt-manual-1@0:09".into(),
            at_ms: now,
            state: AState::New,
        };

        // 1) AvisoView renderiza rótulo da fonte e prévia concisa em pt-BR sem vazar e-mail/corpo.
        let state = State {
            avisos: vec![
                aviso_wa.clone(),
                aviso_mail.clone(),
                aviso_task.clone(),
                aviso_manual.clone(),
            ],
            ..State::default()
        };
        let view = build_view_with_all_sources(
            Some(&wa_store),
            Some(&mail_snap),
            Some(&tasks),
            Some(&routines),
            &state,
            None,
            &[],
            now,
            Status::Ok,
        );
        assert_eq!(view.avisos.len(), 4);
        let find_view = |prefix: &str| {
            view.avisos
                .iter()
                .find(|v| v.id.starts_with(prefix))
                .expect(prefix)
        };
        let v_wa = find_view("sug:rot-wa:");
        assert_eq!(v_wa.sub, "rotina");
        assert!(v_wa.name.contains("WhatsApp"));
        assert!(v_wa.text.contains("reunião semanal"));

        let v_mail = find_view("sug:rot-mail:");
        assert_eq!(v_mail.sub, "rotina");
        assert!(v_mail.name.contains("E-mail"));
        assert!(!v_mail.name.contains('@'));
        assert!(v_mail.text.contains("Resumo semanal"));
        assert!(!v_mail.text.contains("carla@sintetico.test"));
        assert!(!v_mail.text.contains("Corpo privado"));

        let v_task = find_view("sug:rot-task:");
        assert_eq!(v_task.sub, "rotina");
        assert_eq!(v_task.name, "Tarefas");
        assert!(v_task.text.contains("Fechar planilha semanal"));

        let v_manual = find_view("sug:rot-manual:");
        assert_eq!(v_manual.sub, "rotina");
        assert_eq!(v_manual.name, "Rotina manual");
        assert!(v_manual.text.contains("Conferir status"));
        assert!(v_manual.text.contains("segundas"));

        // 2) Cada uma das quatro fontes monta uma Entrada válida e entra em proposta_hub.
        for (aviso, expected_tool) in [
            (&aviso_wa, crate::whatsapp::rascunho_tool::TOOL_ID),
            (&aviso_mail, crate::mail::rascunho_tool::TOOL_ID),
            (&aviso_task, crate::tasks::ferramentas::PROPOR_ID),
            (&aviso_manual, "ping"),
        ] {
            let entrada = routine_proposal_for_aviso(
                Some(&wa_store),
                Some(&mail_snap),
                Some(&tasks),
                Some(&routines),
                aviso,
            )
            .expect("proposta válida");
            assert_eq!(entrada.passos[0].ferramenta, expected_tool);
            assert!(entrada.horario.is_some());
            let serialized = serde_json::to_string(&entrada).unwrap();
            assert!(!serialized.contains("carla@sintetico.test"));
            assert!(!serialized.contains("Corpo privado"));
            let prop_id = crate::rotinas::propor_em_memoria(entrada).unwrap();
            assert!(prop_id.starts_with("prop-"));
        }
    }

    #[test]
    fn email_views_serialize_channel_and_email_actions_bypass_whatsapp_store() {
        use crate::mail::nativo::followup::{
            EmailFollowUp, PersonalMailSnapshot, SentEmailPreview,
        };
        use crate::mail::nativo::Provedor;
        use estado::{Promise, PromiseChannel};

        let clock = FakeClock::at(2026, 12, 10, 10, 0);
        let now = clock.now_ms();
        let snap = PersonalMailSnapshot {
            followups: vec![EmailFollowUp {
                id_opaco: "em-followchan0001".into(),
                entry_id: "gm:acct1:m1".into(),
                conta_id: "acct1".into(),
                provedor: Provedor::Gmail,
                recipient_name: "Carla Sintética".into(),
                recipient_address: "carla@sintetico.test".into(),
                subject: "Proposta revisada".into(),
                sent_ms: now - 4 * 86_400_000,
                elapsed_days: 4,
            }],
            sent: vec![SentEmailPreview {
                thread_opaque_id: "em-promchan000001".into(),
                msg_opaque_id: "em-msgchan0000001".into(),
                entry_id: "gm:acct1:mp1".into(),
                conta_id: "acct1".into(),
                provedor: Provedor::Gmail,
                recipient_name: "Bruno Sintético".into(),
                recipient_address: "bruno@sintetico.test".into(),
                subject: "Contrato Q4".into(),
                preview: "Encaminho o contrato assinado até amanhã.\n\n--\nAssinatura".into(),
                sent_ms: now - 3_600_000,
                has_attachment: false,
            }],
        };

        let mut wa_store = store();
        wa_store.upsert(
            A,
            "Ana Sintética",
            vec![msg(
                "m-wa-1",
                true,
                "Te mando o resumo hoje",
                now - 3_600_000,
            )],
        );
        let wa_id = kanban::card_id(A);

        let mut state = State::default();
        state.promises.push(Promise {
            id: "pr-em-chan".into(),
            chat_id: "em-promchan000001".into(),
            msg_id: "em-msgchan0000001".into(),
            channel: PromiseChannel::Email,
            date: Some("2026-12-12".into()),
            why: None,
            state: PState::Open,
            at_ms: now - 3_600_000,
        });
        state.promises.push(Promise {
            id: "pr-wa-chan".into(),
            chat_id: wa_id.clone(),
            msg_id: "m-wa-1".into(),
            channel: PromiseChannel::Whatsapp,
            date: None,
            why: None,
            state: PState::Open,
            at_ms: now - 3_600_000,
        });
        state.avisos.push(Aviso {
            key: "em-follow:em-followchan0001".into(),
            kind: Kind::FollowUp,
            chat_id: "em-followchan0001".into(),
            ref_id: "em-followchan0001".into(),
            at_ms: now,
            state: AState::New,
        });
        state.avisos.push(Aviso {
            key: format!("cobrar:{wa_id}:m-wa-1"),
            kind: Kind::FollowUp,
            chat_id: wa_id.clone(),
            ref_id: "m-wa-1".into(),
            at_ms: now,
            state: AState::New,
        });

        let view = build_view_with_sources(
            Some(&wa_store),
            Some(&snap),
            &state,
            None,
            &[],
            now,
            Status::Ok,
        );
        let serialized = serde_json::to_value(&view).expect("serializa View");
        let em_aviso = serialized["avisos"]
            .as_array()
            .unwrap()
            .iter()
            .find(|v| v["id"] == "em-follow:em-followchan0001")
            .unwrap();
        let wa_aviso = serialized["avisos"]
            .as_array()
            .unwrap()
            .iter()
            .find(|v| v["id"] == format!("cobrar:{wa_id}:m-wa-1"))
            .unwrap();
        assert_eq!(em_aviso["channel"], "email");
        assert_eq!(wa_aviso["channel"], "whatsapp");

        let em_promise = serialized["promises"]
            .as_array()
            .unwrap()
            .iter()
            .find(|v| v["id"] == "pr-em-chan")
            .unwrap();
        let wa_promise = serialized["promises"]
            .as_array()
            .unwrap()
            .iter()
            .find(|v| v["id"] == "pr-wa-chan")
            .unwrap();
        assert_eq!(em_promise["channel"], "email");
        assert_eq!(wa_promise["channel"], "whatsapp");

        // Roteamento por canal: e-mail nunca toca a cópia de WhatsApp.
        assert_eq!(
            followup_draft_channel("em-followchan0001"),
            DraftChannel::Email
        );
        assert_eq!(followup_draft_channel(&wa_id), DraftChannel::Whatsapp);
        assert_eq!(
            promise_reply_channel(PromiseChannel::Email),
            DraftChannel::Email
        );
        assert_eq!(
            promise_reply_channel(PromiseChannel::Whatsapp),
            DraftChannel::Whatsapp
        );

        // Rascunho de promessa por e-mail limpa assinatura e tem fallback sem snapshot.
        let draft =
            build_email_promise_reply_draft(Some(&snap), "em-promchan000001", "em-msgchan0000001");
        assert!(draft.contains("Encaminho o contrato assinado até amanhã."));
        assert!(!draft.contains("Assinatura"));
        let fallback =
            build_email_promise_reply_draft(None, "em-promchan000001", "em-msgchan0000001");
        assert_eq!(
            fallback,
            "Olá! Passando para dar retorno sobre o que combinamos."
        );
        // Mensagem da promessa ausente com outra mensagem na mesma conversa: não cita outro e-mail.
        let missing_msg =
            build_email_promise_reply_draft(Some(&snap), "em-promchan000001", "em-msg-inexistente");
        assert_eq!(
            missing_msg,
            "Olá! Passando para dar retorno sobre o que combinamos."
        );
    }

    #[test]
    fn dismiss_notice_in_matches_exact_key_or_colon_prefix_without_crossing_ids() {
        let mut state = State::default();
        let now = 1_700_000_000_000;
        for (key, kind, chat_id) in [
            ("espera:c1:m1", Kind::Waiting, "c1"),
            ("cobrar:em-abc:em-1", Kind::FollowUp, "em-abc"),
            ("cobrar:em-abcd:em-2", Kind::FollowUp, "em-abcd"),
        ] {
            state.push_aviso(Aviso {
                key: key.into(),
                kind,
                chat_id: chat_id.into(),
                ref_id: "r1".into(),
                at_ms: now,
                state: AState::New,
            });
        }
        assert!(dismiss_notice_in(&mut state, "cobrar:em-abc:"));
        assert!(!dismiss_notice_in(&mut state, "cobrar:em-abc:"));
        assert_eq!(
            state
                .avisos
                .iter()
                .find(|a| a.key == "cobrar:em-abc:em-1")
                .unwrap()
                .state,
            AState::Dismissed
        );
        assert_eq!(
            state
                .avisos
                .iter()
                .find(|a| a.key == "cobrar:em-abcd:em-2")
                .unwrap()
                .state,
            AState::New
        );
        assert!(dismiss_notice_in(&mut state, "espera:c1:m1"));
        assert!(!dismiss_notice_in(&mut state, "espera:c1:m2"));
        assert_eq!(
            state
                .avisos
                .iter()
                .find(|a| a.key == "espera:c1:m1")
                .unwrap()
                .state,
            AState::Dismissed
        );
    }

    #[test]
    fn dismiss_notice_in_clears_all_four_notice_backed_origin_keys() {
        let mut state = State::default();
        let now = 1_700_000_000_000;
        for (key, kind, chat_id) in [
            ("espera:c1:m1", Kind::Waiting, "c1"),
            ("cobrar:c2:m2", Kind::FollowUp, "c2"),
            ("cobrar:em-abc:em-1", Kind::FollowUp, "em-abc"),
            ("sug:agenda:ev-1", Kind::Suggestion, ""),
            ("cobrar:em-abcd:em-2", Kind::FollowUp, "em-abcd"),
        ] {
            state.push_aviso(Aviso {
                key: key.into(),
                kind,
                chat_id: chat_id.into(),
                ref_id: "r1".into(),
                at_ms: now,
                state: AState::New,
            });
        }

        for origin_key in [
            "espera:c1:m1",
            "cobrar:c2:m2",
            "cobrar:em-abc:",
            "sug:agenda:ev-1",
        ] {
            assert!(
                dismiss_notice_in(&mut state, origin_key),
                "esperava descartar {origin_key}"
            );
            assert!(
                !dismiss_notice_in(&mut state, origin_key),
                "descarte repetido de {origin_key} deve ser idempotente"
            );
        }

        for key in [
            "espera:c1:m1",
            "cobrar:c2:m2",
            "cobrar:em-abc:em-1",
            "sug:agenda:ev-1",
        ] {
            assert_eq!(
                state.avisos.iter().find(|a| a.key == key).unwrap().state,
                AState::Dismissed
            );
        }
        assert_eq!(
            state
                .avisos
                .iter()
                .find(|a| a.key == "cobrar:em-abcd:em-2")
                .unwrap()
                .state,
            AState::New
        );
    }

    #[test]
    fn snoozed_notices_are_hidden_from_view_and_pending_count_until_expiry_while_staying_new() {
        let mut state = State::default();
        let now = 1_700_000_000_000;
        let hour = 60 * 60 * 1_000;
        for (key, kind, chat_id) in [
            ("espera:c1:m1", Kind::Waiting, "c1"),
            ("cobrar:c2:m2", Kind::FollowUp, "c2"),
            ("cobrar:em-abc:em-1", Kind::FollowUp, "em-abc"),
            ("sug:agenda:ev-1", Kind::Suggestion, ""),
            ("sug:rotina:r1", Kind::Suggestion, ""),
        ] {
            state.push_aviso(Aviso {
                key: key.into(),
                kind,
                chat_id: chat_id.into(),
                ref_id: "r1".into(),
                at_ms: now,
                state: AState::New,
            });
        }

        let pa_store = crate::prepared_actions::PreparedActionStore::new();
        for (i, idempotency_key) in [
            "proativo:waiting:espera:c1:m1",
            "proativo:wa-followup:cobrar:c2:m2",
            "proativo:email-followup:em-abc",
            "proativo:agenda:ev-1",
        ]
        .into_iter()
        .enumerate()
        {
            let spec = crate::prepared_actions::PreparedActionSpec {
                idempotency_key: idempotency_key.to_string(),
                source: crate::prepared_actions::ActionSource::Promise,
                kind: crate::prepared_actions::PreparedActionKind::InspectTarget,
                title: "Cartão sintético".to_string(),
                context: "Contexto sintético".to_string(),
                action_label: "Abrir".to_string(),
                quota_state: crate::prepared_actions::DraftQuotaState::Deterministic,
                ttl_ms: None,
                policy_target: None,
                payload: crate::prepared_actions::PreparedPayload::InspectTarget {
                    target: format!("t-{i}"),
                    route: "avisos".to_string(),
                },
            };
            let card = pa_store.propose(spec, now + i as i64).expect("propose");
            let tok = card.decision_token.clone().expect("token");
            pa_store
                .snooze(&card.id, &tok, hour, now + 1_000)
                .expect("snooze");
        }

        let active_snoozed = pa_store.active_snoozed_hashes(now + 30 * 60_000);
        let view_during_snooze = build_view_with_all_sources_and_snoozed(
            None,
            None,
            None,
            None,
            &state,
            None,
            &[],
            now + 30 * 60_000,
            Status::Idle,
            &active_snoozed,
        );
        assert_eq!(view_during_snooze.avisos.len(), 1);
        assert_eq!(view_during_snooze.avisos[0].id, "sug:rotina:r1");
        assert_eq!(count_pending_excluding_snoozed(&state, &active_snoozed), 1);

        // Todos os avisos continuam AState::New em State para reconcile_live_prefix preservar os cartões adiados.
        assert!(state.avisos.iter().all(|a| a.state == AState::New));

        // Após o vencimento do adiamento, todos os quatro avisos reaparecem automaticamente.
        let expired_snoozed = pa_store.active_snoozed_hashes(now + 1_000 + hour);
        assert!(expired_snoozed.is_empty());
        let view_after_expiry = build_view_with_all_sources_and_snoozed(
            None,
            None,
            None,
            None,
            &state,
            None,
            &[],
            now + 1_000 + hour,
            Status::Idle,
            &expired_snoozed,
        );
        assert_eq!(view_after_expiry.avisos.len(), 5);
        assert_eq!(count_pending_excluding_snoozed(&state, &expired_snoozed), 5);
    }

    #[test]
    fn outcome_summary_export_command_is_hub_guarded_and_produces_zero_pii_json_and_csv() {
        let raw_src = include_str!("mod.rs").replace("\r\n", "\n");
        let src = raw_src.split("\nmod tests {").next().unwrap_or(&raw_src);
        let export_fn = src
            .split("pub fn proativo_export_outcome_summary_7d(")
            .nth(1)
            .expect("proativo_export_outcome_summary_7d deve existir");
        let export_body = export_fn.split("\n}\n").next().unwrap_or(export_fn);
        assert!(
            export_body.contains("crate::window_guard::only_hub(&window)?"),
            "proativo_export_outcome_summary_7d deve exigir only_hub(&window)?"
        );

        let clock = FakeClock::at(2026, 12, 20, 10, 0);
        let now = clock.now_ms();
        let mut policy = politica::PolicyState::default();
        policy.record(
            politica::AlertType::Mail,
            Some("Assunto confidencial"),
            politica::Outcome::Executou,
            now,
        );
        policy.record_outcome_only(
            politica::AlertType::Rotina,
            Some("rotina-privada"),
            politica::Outcome::Falhou,
            now,
        );
        let summary = policy.outcome_summary_7d(now, "America/Sao_Paulo");

        let json_out =
            politica::export_outcome_summary_7d(&summary, politica::OutcomeExportFormat::Json)
                .expect("json export");
        assert!(json_out.content.contains("\"executou\": 1"));
        assert!(json_out.content.contains("\"rotina\""));
        assert!(!json_out.content.contains("Assunto confidencial"));
        assert!(!json_out.content.contains("rotina-privada"));

        let csv_out =
            politica::export_outcome_summary_7d(&summary, politica::OutcomeExportFormat::Csv)
                .expect("csv export");
        assert!(csv_out.content.contains("alert_type"));
        assert!(csv_out.content.contains(",rotina,"));
        assert!(!csv_out.content.contains("Assunto confidencial"));
        assert!(!csv_out.content.contains("rotina-privada"));
    }
}
