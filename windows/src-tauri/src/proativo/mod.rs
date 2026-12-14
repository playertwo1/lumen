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
pub mod dose;
pub mod estado;
pub mod motor;
pub mod politica;
pub mod promessa;
pub mod sugestao;

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex, MutexGuard, PoisonError};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

use self::dose::{Clock, Kind, SystemClock};
use self::estado::{hash_id, AState, Aviso, PState, RuleKind, State, SuppressionRule};
use self::motor::Env;
use crate::tasks::model::{local_parts_at, TODO_TIME_ZONE};
use crate::whatsapp::kanban::{self, Column};
use crate::whatsapp::resposta::{
    self, Effective, Status, KIND_COLUMN, KIND_DRAFT, KIND_SEEN, KIND_SUMMARY,
};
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
    if state.auto_paused {
        politica::migrate_legacy_auto_pause_now();
        state.auto_paused = false;
        persist(&state);
    }
    Mutex::new(Runtime {
        state,
        held: Vec::new(),
    })
});

fn ensure_legacy_migrated() {
    let _ = LazyLock::force(&RUNTIME);
}

/// Ordem dos travamentos: primeiro a cópia cifrada (`pessoal::with_store`), depois este estado,
/// depois `vigia`, por último o broker compartilhado.
fn runtime() -> MutexGuard<'static, Runtime> {
    RUNTIME.lock().unwrap_or_else(PoisonError::into_inner)
}

/// J9: o silêncio do dono (o mesmo dos avisos da J6), para o resumo e os vigias.
pub(crate) fn quiet() -> crate::agenda::plano::Quiet {
    let rt = runtime();
    dose::quiet_of(rt.state.quiet_start, rt.state.quiet_end)
}

/// Contagens do WhatsApp para o resumo do dia (J9.1): conversas esperando você e conversas esperando
/// o outro, excluindo conversas silenciadas. Deve ser chamado dentro de `pessoal::with_store` para
/// preservar a ordem de travamentos (`with_store` antes de `proativo::runtime()`).
pub(crate) fn summary_chat_counts(store: &Store, now_ms: i64) -> (usize, usize) {
    let rt = runtime();
    summary_chat_counts_with_state(store, &rt.state, now_ms)
}

pub(crate) fn summary_chat_counts_with_state(
    store: &Store,
    state: &State,
    now_ms: i64,
) -> (usize, usize) {
    let waiting = store
        .chat_ids()
        .iter()
        .filter(|c| {
            !state.is_chat_muted(&kanban::card_id(c))
                && kanban::column_of(store, c) == Some(Column::NeedsYou)
                && resposta::effective(store, c) == Effective::Needs
        })
        .count();
    let waiting_other = motor::waiting_other_count(store, state, now_ms);
    (waiting, waiting_other)
}

/// Se o silêncio configurado pelo dono vale agora (22h às 7h por padrão, ou o que ele escolheu).
pub(crate) fn is_quiet_now() -> bool {
    motor::is_quiet(&runtime().state, SystemClock.now_ms(), ZONE)
}

/// J9.4: quantas promessas em aberto há com estas conversas (ids de cartão).
pub(crate) fn open_promises_of(chat_ids: &[String]) -> usize {
    open_promises_in(&runtime().state, chat_ids)
}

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

/// Chamado no fim de cada ciclo de leitura da ponte pessoal (o de 60 s). Sem a cópia aberta não faz
/// nada. Não cria timer nem tarefa de fundo.
pub fn after_cycle(app: &AppHandle) {
    ensure_legacy_migrated();
    let now = SystemClock.now_ms();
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
    let released = crate::whatsapp::pessoal::with_store(|store| {
        let mut rt = runtime();
        let env = Env {
            now_ms: now,
            zone: ZONE,
            quota,
            proposals: proposals.as_deref(),
            auto_paused,
        };
        let mut out = broker::with_doser(|doser| motor::tick(store, &mut rt.state, doser, &env));
        let mut blocked_keys: Vec<(String, politica::AlertType, String)> = Vec::new();
        out.urgent.retain(|a| {
            let Some(alert_type) = politica::AlertType::from_kind(a.kind) else {
                return true;
            };
            let target = (!a.chat_id.is_empty()).then_some(a.chat_id.as_str());
            if politica::is_blocked_now(alert_type, target, now) {
                blocked_keys.push((a.key.clone(), alert_type, a.chat_id.clone()));
                false
            } else {
                true
            }
        });
        out.group.retain(|a| {
            let Some(alert_type) = politica::AlertType::from_kind(a.kind) else {
                return true;
            };
            let target = (!a.chat_id.is_empty()).then_some(a.chat_id.as_str());
            if politica::is_blocked_now(alert_type, target, now) {
                blocked_keys.push((a.key.clone(), alert_type, a.chat_id.clone()));
                false
            } else {
                true
            }
        });
        for (key, alert_type, chat_id) in &blocked_keys {
            if let Some(a) = rt.state.avisos.iter_mut().find(|a| a.key == *key) {
                a.state = AState::Dismissed;
                out.changed = true;
            }
            let target = (!chat_id.is_empty()).then_some(chat_id.as_str());
            politica::record_now(*alert_type, target, politica::Outcome::Pulou);
        }
        if out.changed {
            persist(&rt.state);
        }
        held_changed = rt.held != out.held;
        rt.held = out.held.clone();
        out
    });
    if let Some(out) = released.filter(|o| o.count() > 0) {
        for a in out.urgent.iter().chain(out.group.iter()) {
            if let Some(alert_type) = politica::AlertType::from_kind(a.kind) {
                let target = (!a.chat_id.is_empty()).then_some(a.chat_id.as_str());
                politica::record_now(alert_type, target, politica::Outcome::Mostrou);
            }
        }
        broker::deliver_proativo(app, &out, now);
    } else if held_changed {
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

fn promise_view(store: &Store, p: &estado::Promise) -> PromiseView {
    let (name, said, context) = match locate(store, &p.chat_id) {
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
    };
    PromiseView {
        id: p.id.clone(),
        name,
        date: p.date.clone(),
        why: p.why.clone(),
        state: p.state,
        said,
        context,
    }
}

fn aviso_view(store: &Store, state: &State, a: &Aviso, now: i64) -> AvisoView {
    let loc = locate(store, &a.chat_id);
    let name = loc.as_ref().map(|l| l.name.clone()).unwrap_or_default();
    let mut text = String::new();
    let mut has_draft = false;
    let mut sub = "";
    match a.kind {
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
                has_draft = resposta::live_draft(store, &l.chat, now).is_some();
            }
        }
        Kind::Promise => {
            if let Some(p) = state.promises.iter().find(|p| p.id == a.ref_id) {
                let v = promise_view(store, p);
                text = v.said;
                return AvisoView {
                    id: a.key.clone(),
                    kind: a.kind,
                    sub,
                    at_ms: a.at_ms,
                    name: v.name,
                    text,
                    has_draft,
                    promise_id: p.id.clone(),
                };
            }
        }
        Kind::Suggestion if a.key.starts_with("sug:agenda:") => sub = "agenda",
        Kind::Suggestion => {
            sub = "rotina";
            if let Some(l) = &loc {
                text = l
                    .copy
                    .messages
                    .iter()
                    .find(|m| m.id == a.ref_id)
                    .map(|m| excerpt(&m.text))
                    .unwrap_or_default();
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
    }
}

/// A visão toda. Pura: o que entra é a cópia, o estado, os segurados e o relógio.
pub fn build_view(
    store: &Store,
    state: &State,
    held_raw: &[Aviso],
    now: i64,
    brain: Status,
) -> View {
    let mut avisos: Vec<AvisoView> = state
        .avisos
        .iter()
        .filter(|a| a.state == AState::New)
        .map(|a| aviso_view(store, state, a, now))
        .collect();
    avisos.sort_by_key(|a| std::cmp::Reverse(a.at_ms));
    let held: Vec<AvisoView> = held_raw
        .iter()
        .filter(|a| !state.has_key(&a.key))
        .map(|a| aviso_view(store, state, a, now))
        .collect();
    let mut promises: Vec<PromiseView> = state
        .promises
        .iter()
        .filter(|p| matches!(p.state, PState::Open | PState::Reminded))
        .map(|p| promise_view(store, p))
        .collect();
    promises.sort_by(|a, b| {
        (a.date.is_none(), a.date.clone()).cmp(&(b.date.is_none(), b.date.clone()))
    });
    let names: HashMap<String, String> = store
        .chat_ids()
        .into_iter()
        .map(|c| {
            let name = store
                .chat(&c)
                .map(|x| x.name.clone())
                .filter(|n| !n.trim().is_empty())
                .unwrap_or_else(|| crate::whatsapp::model::display_number(&c));
            (kanban::card_id(&c), name)
        })
        .collect();
    let rules: Vec<RuleView> = state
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
    let mut chats: Vec<ChatView> = names
        .into_iter()
        .map(|(chat_id, name)| ChatView {
            hours: state.limit_hours(&chat_id),
            chat_id,
            name,
        })
        .collect();
    chats.sort_by(|a, b| a.name.cmp(&b.name));
    let quiet = dose::quiet_of(state.quiet_start, state.quiet_end);
    View {
        avisos,
        held,
        promises,
        chats,
        rules,
        quiet_start: quiet.start_hour,
        quiet_end: quiet.end_hour,
        is_quiet: motor::is_quiet(state, now, ZONE),
        auto_paused: false,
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
    ensure_legacy_migrated();
    let now = SystemClock.now_ms();
    let brain = resposta::status();
    let auto_paused = politica::is_auto_paused_now();
    let mut view = crate::whatsapp::pessoal::with_store(|store| {
        let rt = runtime();
        build_view(store, &rt.state, &rt.held, now, brain)
    })
    .unwrap_or_else(|| {
        // Sem a cópia aberta (ponte desligada ou sem chave): a tela mostra vazio e o estado do cérebro.
        let (quiet, followup_days, rules) = {
            let rt = runtime();
            let rules = rt
                .state
                .rules
                .iter()
                .map(|r| RuleView {
                    id: r.id.clone(),
                    kind: r.kind,
                    name: String::new(),
                })
                .collect();
            (
                dose::quiet_of(rt.state.quiet_start, rt.state.quiet_end),
                rt.state.followup_days(),
                rules,
            )
        };
        View {
            avisos: Vec::new(),
            held: Vec::new(),
            promises: Vec::new(),
            chats: Vec::new(),
            rules,
            quiet_start: quiet.start_hour,
            quiet_end: quiet.end_hour,
            is_quiet: false,
            auto_paused,
            default_hours: estado::DEFAULT_WAIT_H,
            group_hours: dose::GROUP_MS / 3_600_000,
            followup_days,
            default_followup_days: estado::DEFAULT_FOLLOWUP_DAYS,
            brain: "idle",
        }
    });
    view.auto_paused = auto_paused;
    view
}

fn mutate_state<T>(f: impl FnOnce(&mut State) -> Result<T, String>) -> Result<T, String> {
    let mut rt = runtime();
    let out = f(&mut rt.state)?;
    rt.state.last_interaction_ms = Some(SystemClock.now_ms());
    persist(&rt.state);
    Ok(out)
}

/// Muda o estado e grava. Cada comando abaixo é um clique do dono; nenhum fala com ninguém.
fn change(f: impl FnOnce(&mut State) -> Result<(), String>) -> Result<View, String> {
    mutate_state(f)?;
    Ok(current_view())
}

fn record_click_now(alert_type: politica::AlertType, chat_id: &str) {
    let target = (!chat_id.is_empty()).then_some(chat_id);
    politica::record_now(alert_type, target, politica::Outcome::Clicou);
}

/// Religa os avisos proativos em uma única via: limpa o estado legado em `proativo.json`, remove
/// `RuleKind::AutoPause` em `politica.json` e avisa todas as janelas abertas via `proativo-changed`.
fn resume_auto_pause(app: &AppHandle) {
    let now = SystemClock.now_ms();
    {
        let mut rt = runtime();
        let before = rt.state.clone();
        motor::resume(&mut rt.state, now);
        if rt.state != before {
            persist(&rt.state);
        }
    }
    politica::resume_auto_pause_now();
    let _ = app.emit("proativo-changed", ());
}

#[tauri::command]
pub fn proativo_view(window: WebviewWindow) -> Result<View, String> {
    crate::window_guard::only_hub(&window)?;
    Ok(current_view())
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

/// "Dispensar": o aviso some da lista e a chave dele continua guardada (não volta).
#[tauri::command]
pub fn proativo_dismiss(window: WebviewWindow, id: String) -> Result<View, String> {
    crate::window_guard::only_hub(&window)?;
    let (kind, chat_id) = mutate_state(|state| {
        let aviso = state
            .avisos
            .iter_mut()
            .find(|a| a.key == id)
            .ok_or("aviso não encontrado")?;
        aviso.state = AState::Dismissed;
        Ok((aviso.kind, aviso.chat_id.clone()))
    })?;
    if let Some(alert_type) = politica::AlertType::from_kind(kind) {
        let target = (!chat_id.is_empty()).then_some(chat_id.as_str());
        politica::record_now(alert_type, target, politica::Outcome::Dispensou);
    }
    Ok(current_view())
}

/// Registra um resultado opaco vindo da ilha ou do Hub.
#[tauri::command]
pub fn proativo_registrar(
    window: WebviewWindow,
    alert_type: politica::AlertType,
    outcome: politica::Outcome,
    target_hash: Option<String>,
) -> Result<(), String> {
    crate::window_guard::only_any(&window, &[crate::HUB_LABEL, crate::island::WINDOW_LABEL])?;
    politica::record_now(alert_type, target_hash.as_deref(), outcome);
    Ok(())
}

/// Confere se um tipo de fala pode sair agora e se a pausa automática deve mostrar o aviso único de "Religar".
#[tauri::command]
pub fn proativo_pode_avisar(
    window: WebviewWindow,
    alert_type: politica::AlertType,
) -> Result<politica::DeliveryDecision, String> {
    crate::window_guard::only_any(&window, &[crate::HUB_LABEL, crate::island::WINDOW_LABEL])?;
    ensure_legacy_migrated();
    Ok(politica::check_delivery_now(alert_type, None))
}

/// Lista todas as regras ativas (manuais e aprendidas) como frases simples para Ajustes.
#[tauri::command]
pub fn proativo_regras(window: WebviewWindow) -> Result<Vec<politica::RuleView>, String> {
    crate::window_guard::only_hub(&window)?;
    ensure_legacy_migrated();
    Ok(politica::active_rules_now())
}

/// Apaga uma regra ativa em Ajustes e restaura a entrega na hora.
#[tauri::command]
pub fn proativo_apagar_regra(
    window: WebviewWindow,
    id: String,
) -> Result<Vec<politica::RuleView>, String> {
    crate::window_guard::only_hub(&window)?;
    if id == politica::AUTO_PAUSE_RULE_ID || politica::is_auto_pause_rule_now(&id) {
        resume_auto_pause(window.app_handle());
        return Ok(politica::active_rules_now());
    }
    Ok(politica::delete_rule_now(&id))
}

/// "Religar": encerra a pausa automática global e restaura os avisos proativos.
#[tauri::command]
pub fn proativo_religar(window: WebviewWindow) -> Result<View, String> {
    crate::window_guard::only_any(&window, &[crate::HUB_LABEL, crate::island::WINDOW_LABEL])?;
    resume_auto_pause(window.app_handle());
    Ok(current_view())
}

/// "Avisar agora" (O3): libera na hora um aviso que a dose segurou e grava a chave no estado.
#[tauri::command]
pub fn proativo_release_held(window: WebviewWindow, id: String) -> Result<View, String> {
    crate::window_guard::only_hub(&window)?;
    let now = SystemClock.now_ms();
    let released = {
        let mut rt = runtime();
        let Runtime { state, held } = &mut *rt;
        let aviso = motor::release_held(state, held, &id, now).map_err(String::from)?;
        persist(state);
        aviso
    };
    if let Some(alert_type) = politica::AlertType::from_kind(released.kind) {
        record_click_now(alert_type, &released.chat_id);
    }
    Ok(current_view())
}

/// "Religar" (O4): sai da pausa automática, zera a contagem de inatividade e limpa chaves antigas.
#[tauri::command]
pub fn proativo_resume(window: WebviewWindow) -> Result<View, String> {
    crate::window_guard::only_hub(&window)?;
    resume_auto_pause(window.app_handle());
    Ok(current_view())
}

/// "Feita" ou "Dispensar" numa promessa.
#[tauri::command]
pub fn proativo_promise_close(
    window: WebviewWindow,
    id: String,
    done: bool,
) -> Result<View, String> {
    crate::window_guard::only_hub(&window)?;
    let chat_id = mutate_state(|state| {
        let promise = state.promise_mut(&id).ok_or("promessa não encontrada")?;
        promise.state = if done {
            PState::Done
        } else {
            PState::Dismissed
        };
        Ok(promise.chat_id.clone())
    })?;
    record_click_now(politica::AlertType::Promise, &chat_id);
    Ok(current_view())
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
    let chat_id = mutate_state(|state| {
        motor::set_promise_date(state, &id, date.trim(), now, ZONE).map_err(String::from)?;
        Ok(state
            .promises
            .iter()
            .find(|p| p.id == id)
            .map(|p| p.chat_id.clone())
            .unwrap_or_default())
    })?;
    record_click_now(politica::AlertType::Promise, &chat_id);
    Ok(current_view())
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

/// Prepara um rascunho local de cobrança no quadro (nunca envia nada nem chama modelo).
fn prepare_followup_draft(store: &mut Store, chat_id: &str, now: i64) -> Result<(), String> {
    let chat = store
        .chat_ids()
        .into_iter()
        .find(|c| kanban::card_id(c) == chat_id)
        .ok_or_else(|| "conversa não encontrada".to_string())?;
    let last_id = store
        .chat(&chat)
        .and_then(|c| c.messages.last())
        .map(|m| m.id.clone())
        .ok_or_else(|| "conversa sem mensagens".to_string())?;
    resposta::put(store, KIND_SEEN, &chat, last_id, now);
    resposta::put(
        store,
        KIND_SUMMARY,
        &chat,
        "Aguardando resposta desde sua última mensagem.".to_string(),
        now,
    );
    resposta::put(
        store,
        KIND_DRAFT,
        &chat,
        "Olá! Passando para saber se conseguiu ver minha última mensagem.".to_string(),
        now,
    );
    resposta::put(
        store,
        KIND_COLUMN,
        &chat,
        Column::NeedsYou.slug().to_string(),
        now,
    );
    Ok(())
}

/// Monta a proposta de rotina em memória para uma sugestão `rotina` (nunca salva nem aprova).
fn routine_proposal_for_aviso(
    store: Option<&Store>,
    aviso: &Aviso,
) -> crate::rotinas::modelo::Entrada {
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
    let nome: String = raw_name
        .chars()
        .take(crate::rotinas::modelo::MAX_NOME)
        .collect();
    let horario = msg_ts.and_then(|ts| {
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
    });
    crate::rotinas::modelo::Entrada {
        id: None,
        nome,
        passos: vec![crate::rotinas::modelo::Passo {
            ferramenta: "apps".to_string(),
            argumentos: serde_json::json!({ "acao": "abrir", "nome": "WhatsApp" }),
        }],
        horario,
        vigia: None,
    }
}

/// "Cobrar": cria o rascunho de cobrança no quadro sem enviar nenhuma mensagem.
#[tauri::command]
pub fn proativo_followup_draft(window: WebviewWindow, id: String) -> Result<View, String> {
    crate::window_guard::only_hub(&window)?;
    let chat_id = {
        let rt = runtime();
        let aviso = rt
            .state
            .avisos
            .iter()
            .find(|a| a.key == id)
            .ok_or("aviso não encontrado")?;
        if aviso.kind != Kind::FollowUp {
            return Err("aviso não é de cobrança".into());
        }
        aviso.chat_id.clone()
    };
    let now = SystemClock.now_ms();
    crate::whatsapp::pessoal::with_store_saved(|store| {
        prepare_followup_draft(store, &chat_id, now)
    })
    .ok_or_else(|| "A cópia das conversas não está aberta.".to_string())??;
    record_click_now(politica::AlertType::FollowUp, &chat_id);
    Ok(current_view())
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
    let entrada = crate::whatsapp::pessoal::with_store(|store| {
        routine_proposal_for_aviso(Some(store), &aviso)
    })
    .unwrap_or_else(|| routine_proposal_for_aviso(None, &aviso));
    crate::rotinas::propor_em_memoria(entrada)?;
    record_click_now(politica::AlertType::Suggestion, &aviso.chat_id);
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

/// O silêncio: de `start` (1 a 24) até `end` (0 a 23) do dia seguinte. Valor inválido é recusado.
#[tauri::command]
pub fn proativo_set_quiet(window: WebviewWindow, start: i64, end: i64) -> Result<View, String> {
    crate::window_guard::only_hub(&window)?;
    change(|state| {
        if !(1..=24).contains(&start) || !(0..=23).contains(&end) || start == end {
            return Err("horário inválido".into());
        }
        state.quiet_start = Some(start);
        state.quiet_end = Some(end);
        Ok(())
    })
}

/// Aplica o feedback do dono sobre um aviso no estado local (sem rede, sem modelo, sem texto).
pub fn apply_feedback(
    state: &mut State,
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

    match action {
        "useful" => {
            state.avisos[pos].state = AState::Dismissed;
            state.useful_count = state.useful_count.saturating_add(1);
            Ok(())
        }
        "notUseful" => {
            state.avisos[pos].state = AState::Dismissed;
            state.not_useful_count = state.not_useful_count.saturating_add(1);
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
            state.push_rule(SuppressionRule {
                id: hash_id("rl", &format!("mute-chat:{chat_id}")),
                kind: RuleKind::MuteChat,
                chat_id,
                at_ms: now_ms,
            });
            state.not_useful_count = state.not_useful_count.saturating_add(1);
            Ok(())
        }
        "waitMore" => {
            if kind != Kind::Waiting || chat_id.is_empty() {
                return Err("ação inválida para este aviso");
            }
            state.avisos[pos].state = AState::Dismissed;
            let next = estado::step_up_hours(state.limit_hours(&chat_id));
            state.limits.insert(chat_id, next);
            state.not_useful_count = state.not_useful_count.saturating_add(1);
            Ok(())
        }
        "muteSuggestion" => {
            if kind != Kind::Suggestion {
                return Err("ação inválida para este aviso");
            }
            let (rule_kind, seed) = if key.starts_with("sug:agenda:") {
                (RuleKind::MuteSuggestionAgenda, "mute-sug:agenda")
            } else {
                (RuleKind::MuteSuggestionRotina, "mute-sug:rotina")
            };
            state.avisos[pos].state = AState::Dismissed;
            state.push_rule(SuppressionRule {
                id: hash_id("rl", seed),
                kind: rule_kind,
                chat_id: String::new(),
                at_ms: now_ms,
            });
            state.not_useful_count = state.not_useful_count.saturating_add(1);
            Ok(())
        }
        _ => Err("ação inválida"),
    }
}

/// Remove uma regra aprendida pelo id opaco.
pub fn delete_rule(state: &mut State, id: &str) -> Result<(), &'static str> {
    if state.remove_rule(id) {
        Ok(())
    } else {
        Err("regra não encontrada")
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
    let target_info = mutate_state(|state| {
        let info = state
            .avisos
            .iter()
            .find(|a| a.key == id)
            .map(|a| (a.kind, a.chat_id.clone()));
        apply_feedback(state, &id, &action, now).map_err(String::from)?;
        Ok(info)
    })?;
    if let Some((kind, chat_id)) = target_info {
        if let Some(alert_type) = politica::AlertType::from_kind(kind) {
            let target = (!chat_id.is_empty()).then_some(chat_id.as_str());
            let outcome = match action.as_str() {
                "useful" => politica::Outcome::Clicou,
                "muteChat" | "muteSuggestion" => politica::Outcome::Calou,
                _ => politica::Outcome::Dispensou,
            };
            politica::record_now(alert_type, target, outcome);
        }
    }
    Ok(current_view())
}

/// Apaga uma regra da lista "O que o Lumen aprendeu".
#[tauri::command]
pub fn proativo_delete_rule(window: WebviewWindow, id: String) -> Result<View, String> {
    crate::window_guard::only_hub(&window)?;
    change(|state| delete_rule(state, &id).map_err(String::from))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::proativo::dose::tests::{FakeClock, ZONE as TZ};
    use crate::whatsapp::store::StoredMessage;

    const A: &str = "5500000000001@s.whatsapp.net";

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
        let dir = std::env::temp_dir().join(format!("lumen-proativo-view-{}", std::process::id()));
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
        };
        let out = motor::tick(&store, &mut state, &mut doser, &env);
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

        motor::tick(
            &store,
            &mut state,
            &mut doser,
            &Env {
                now_ms: said,
                zone: TZ,
                quota: Status::Ok,
                proposals: None,
                auto_paused: false,
            },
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
        motor::tick(
            &store,
            &mut state,
            &mut doser,
            &Env {
                now_ms: fri,
                zone: TZ,
                quota: Status::Ok,
                proposals: None,
                auto_paused: false,
            },
        );
        assert_eq!(open_promises_in(&state, &chat_ids), 1);
        let before_done = build_view(&store, &state, &[], fri, Status::Ok);
        assert_eq!(before_done.promises.len(), 1);
        assert_eq!(before_done.avisos.len(), 1);

        // Dono cumpre depois: sai da contagem de briefing e da visão do Hub.
        clock.advance_min(15);
        let done_ts = clock.now_ms();
        store.upsert(A, "", vec![msg("a2", true, "Pronto, enviei!", done_ts)]);
        motor::tick(
            &store,
            &mut state,
            &mut doser,
            &Env {
                now_ms: done_ts,
                zone: TZ,
                quota: Status::Ok,
                proposals: None,
                auto_paused: false,
            },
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
            ("motor", include_str!("motor.rs")),
            ("politica", include_str!("politica.rs")),
            ("promessa", include_str!("promessa.rs")),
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
        // Quem chama é o ciclo que já existia.
        let pessoal = include_str!("../whatsapp/pessoal.rs");
        assert_eq!(pessoal.matches("proativo::after_cycle").count(), 1);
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
        prepare_followup_draft(&mut store, &chat_id, now).unwrap();
        assert_eq!(kanban::column_of(&store, A), Some(Column::NeedsYou));
        assert!(resposta::live_draft(&store, A, now).is_some());
        let mut tokens = HashMap::new();
        let cards = kanban::build(&store, Status::Ok, &mut tokens, now);
        assert_eq!(cards.len(), 1);
        assert_eq!(cards[0].column, Column::NeedsYou);
        assert!(cards[0].draft.as_deref().is_some_and(|d| !d.is_empty()));
    }

    #[test]
    fn routine_proposal_from_suggestion_is_valid_and_in_memory_only() {
        let clock = FakeClock::at(2026, 12, 7, 9, 30);
        let now = clock.now_ms();
        let mut store = store();
        store.upsert(
            A,
            "Ana Sintetica",
            vec![msg(
                "r3",
                true,
                "Bom dia! Segue o link da reunião semanal.",
                now,
            )],
        );
        let aviso = Aviso {
            key: "sug:rot-0123456789abcdef".into(),
            kind: Kind::Suggestion,
            chat_id: kanban::card_id(A),
            ref_id: "r3".into(),
            at_ms: now,
            state: AState::New,
        };
        let entrada = routine_proposal_for_aviso(Some(&store), &aviso);
        assert!(entrada.nome.contains("Ana Sintetica"));
        assert_eq!(entrada.passos.len(), 1);
        assert_eq!(entrada.passos[0].ferramenta, "apps");
        assert!(entrada.horario.is_some());
        let id = crate::rotinas::propor_em_memoria(entrada).unwrap();
        assert!(id.starts_with("pr-"));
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
            &store,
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
            &store,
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
    fn single_engine_auto_pause_respects_clicks_and_synchronized_resume() {
        let clock = FakeClock::at(2026, 12, 1, 9, 0);
        let mut store = store();
        let mut state = State::default();
        let mut doser = dose::Doser::default();
        let mut policy = politica::PolicyState::default();

        // 4 active days with shown alerts, then an island click on day 4 resets the counter.
        for _ in 0..4 {
            policy.record(
                politica::AlertType::Waiting,
                None,
                politica::Outcome::Mostrou,
                clock.now_ms(),
            );
            assert!(!policy.evaluate_auto_pause(clock.now_ms(), TZ));
            clock.advance_min(24 * 60);
        }
        policy.record(
            politica::AlertType::BomDia,
            None,
            politica::Outcome::Clicou,
            clock.now_ms(),
        );
        assert!(!policy.is_auto_paused(clock.now_ms()));

        // Hub tick continues delivering notices because politica is not paused.
        let proposals = vec!["ev-active".to_string()];
        let out = motor::tick(
            &store,
            &mut state,
            &mut doser,
            &Env {
                now_ms: clock.now_ms(),
                zone: TZ,
                quota: Status::Ok,
                proposals: Some(&proposals),
                auto_paused: policy.is_auto_paused(clock.now_ms()),
            },
        );
        assert_eq!(out.group.len(), 1);

        // Now 5 active days with shown alerts and zero clicks trigger auto-pause in politica.
        for _ in 0..5 {
            clock.advance_min(24 * 60);
            policy.record(
                politica::AlertType::Waiting,
                None,
                politica::Outcome::Mostrou,
                clock.now_ms(),
            );
        }
        assert!(policy.evaluate_auto_pause(clock.now_ms(), TZ));
        assert!(policy.is_auto_paused(clock.now_ms()));

        // While politica is paused, motor::tick releases nothing.
        store.upsert(
            A,
            "Ana Sintetica",
            vec![msg(
                "m-paused",
                false,
                "Pode mandar o contrato?",
                clock.now_ms() - 5 * 3_600_000,
            )],
        );
        let paused_out = motor::tick(
            &store,
            &mut state,
            &mut doser,
            &Env {
                now_ms: clock.now_ms(),
                zone: TZ,
                quota: Status::Ok,
                proposals: None,
                auto_paused: policy.is_auto_paused(clock.now_ms()),
            },
        );
        assert_eq!(paused_out.count(), 0);
        assert!(paused_out.held.is_empty());

        // Legacy state + synchronized resume clears both engines cleanly.
        state.auto_paused = true;
        state.push_aviso(Aviso {
            key: "pausa-auto".into(),
            kind: Kind::AutoPaused,
            chat_id: String::new(),
            ref_id: String::new(),
            at_ms: clock.now_ms(),
            state: AState::New,
        });
        motor::resume(&mut state, clock.now_ms());
        policy.resume_auto_pause(clock.now_ms());
        assert!(!state.auto_paused);
        assert!(state.avisos.iter().all(|a| a.kind != Kind::AutoPaused));
        assert!(!policy.is_auto_paused(clock.now_ms()));

        let resumed_out = motor::tick(
            &store,
            &mut state,
            &mut doser,
            &Env {
                now_ms: clock.now_ms(),
                zone: TZ,
                quota: Status::Ok,
                proposals: None,
                auto_paused: policy.is_auto_paused(clock.now_ms()),
            },
        );
        assert_eq!(resumed_out.urgent.len(), 1);
    }

    #[test]
    fn all_hub_actions_record_click_and_reset_five_day_counter() {
        let cases = [
            politica::AlertType::Waiting,
            politica::AlertType::Promise,
            politica::AlertType::FollowUp,
            politica::AlertType::Suggestion,
        ];
        for alert_type in cases {
            let clock = FakeClock::at(2026, 12, 1, 9, 0);
            let mut policy = politica::PolicyState::default();
            for _ in 0..4 {
                policy.record(
                    politica::AlertType::Waiting,
                    None,
                    politica::Outcome::Mostrou,
                    clock.now_ms(),
                );
                clock.advance_min(24 * 60);
            }
            policy.record(
                alert_type,
                Some("0123456789abcdef"),
                politica::Outcome::Clicou,
                clock.now_ms(),
            );
            assert!(policy.entries.last().is_some_and(
                |e| e.alert_type == alert_type && e.outcome == politica::Outcome::Clicou
            ));
            clock.advance_min(60);
            policy.record(
                politica::AlertType::Waiting,
                None,
                politica::Outcome::Mostrou,
                clock.now_ms(),
            );
            assert!(
                !policy.evaluate_auto_pause(clock.now_ms(), TZ),
                "{alert_type:?} click must reset the 5-day active-day counter"
            );
        }
    }

    #[test]
    fn legacy_auto_paused_state_migrates_once_and_resumes_on_single_click() {
        let clock = FakeClock::at(2026, 12, 10, 9, 0);
        let raw = r#"{"autoPaused":true,"avisos":[{"key":"pausa-auto","kind":"autoPaused","chatId":"","refId":"","atMs":100,"state":"new"}]}"#;
        let mut state: State = serde_json::from_str(raw).unwrap();
        let mut policy = politica::PolicyState::default();

        assert!(state.auto_paused);
        if state.auto_paused {
            assert!(policy.migrate_legacy_auto_pause(clock.now_ms()));
            state.auto_paused = false;
        }
        assert!(!state.auto_paused);
        assert!(policy.is_auto_paused(clock.now_ms()));

        // One resume click clears both PolicyState rule and legacy AutoPaused aviso.
        motor::resume(&mut state, clock.now_ms());
        policy.resume_auto_pause(clock.now_ms());
        assert!(!policy.is_auto_paused(clock.now_ms()));
        assert!(state.avisos.iter().all(|a| a.kind != Kind::AutoPaused));
    }

    #[test]
    fn command_sources_route_resume_and_record_clicks_consistently() {
        let src = include_str!("mod.rs").split("#[cfg(test)]").next().unwrap();
        // All three resume paths call the single resume_auto_pause helper.
        assert_eq!(
            src.matches("resume_auto_pause(window.app_handle())")
                .count(),
            3
        );
        // 1 definition + 5 Hub action commands recording Outcome::Clicou via record_click_now.
        assert_eq!(src.matches("record_click_now(").count(), 6);
    }
}
