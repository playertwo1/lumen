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

use self::dose::{Clock, Doser, Kind, SystemClock};
use self::estado::{AState, Aviso, PState, State};
use self::motor::{Env, Released};
use crate::tasks::model::TODO_TIME_ZONE;
use crate::whatsapp::kanban;
use crate::whatsapp::resposta::{self, Status};
use crate::whatsapp::store::Store;

const ZONE: &str = TODO_TIME_ZONE;
/// Quanto de uma mensagem a tela do Hub mostra.
const EXCERPT_CHARS: usize = 200;

struct Runtime {
    state: State,
    doser: Doser,
}

static RUNTIME: LazyLock<Mutex<Runtime>> = LazyLock::new(|| {
    Mutex::new(Runtime {
        state: estado::load_from(&estado::dir()),
        doser: Doser::default(),
    })
});

/// Ordem dos travamentos: primeiro a cópia cifrada (`pessoal::with_store`), depois este estado.
fn runtime() -> MutexGuard<'static, Runtime> {
    RUNTIME.lock().unwrap_or_else(PoisonError::into_inner)
}

/// J9: o silêncio do dono (o mesmo dos avisos da J6), para o resumo e os vigias.
pub(crate) fn quiet() -> crate::agenda::plano::Quiet {
    let rt = runtime();
    dose::quiet_of(rt.state.quiet_start, rt.state.quiet_end)
}

/// Se o silêncio configurado pelo dono vale agora (22h às 7h por padrão, ou o que ele escolheu).
pub(crate) fn is_quiet_now() -> bool {
    motor::is_quiet(&runtime().state, SystemClock.now_ms(), ZONE)
}

/// J9.4: quantas promessas em aberto há com estas conversas (ids de cartão).
pub(crate) fn open_promises_of(chat_ids: &[String]) -> usize {
    runtime()
        .state
        .promises
        .iter()
        .filter(|p| {
            matches!(p.state, PState::Open | PState::Reminded) && chat_ids.contains(&p.chat_id)
        })
        .count()
}

fn only_hub(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == crate::HUB_LABEL {
        Ok(())
    } else {
        Err("not from this window".into())
    }
}

fn hub_or_island(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == crate::HUB_LABEL || window.label() == crate::island::WINDOW_LABEL {
        Ok(())
    } else {
        Err("not from this window".into())
    }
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
    let now = SystemClock.now_ms();
    if politica::evaluate_auto_pause_now(now) {
        let _ = app.emit_to("island", "proativo-pausa", ());
        let _ = app.emit("proativo-changed", ());
    }
    let want = motor::wants_suggestions(&runtime().state, now);
    // As propostas da J4 abrem a cópia por conta própria: lidas antes de pegar a cópia aqui.
    let proposals = want.then(crate::agenda::pending_proposal_ids);
    let quota = resposta::status();
    let released = crate::whatsapp::pessoal::with_store(|store| {
        let mut rt = runtime();
        let Runtime { state, doser } = &mut *rt;
        let env = Env {
            now_ms: now,
            zone: ZONE,
            quota,
            proposals: proposals.as_deref(),
        };
        let mut out = motor::tick(store, state, doser, &env);
        let mut blocked_keys: Vec<(String, Kind, String)> = Vec::new();
        out.urgent.retain(|a| {
            let target = (!a.chat_id.is_empty()).then_some(a.chat_id.as_str());
            if politica::is_blocked_now(a.kind.into(), target, now) {
                blocked_keys.push((a.key.clone(), a.kind, a.chat_id.clone()));
                false
            } else {
                true
            }
        });
        out.group.retain(|a| {
            let target = (!a.chat_id.is_empty()).then_some(a.chat_id.as_str());
            if politica::is_blocked_now(a.kind.into(), target, now) {
                blocked_keys.push((a.key.clone(), a.kind, a.chat_id.clone()));
                false
            } else {
                true
            }
        });
        for (key, kind, chat_id) in &blocked_keys {
            if let Some(a) = state.avisos.iter_mut().find(|a| a.key == *key) {
                a.state = AState::Dismissed;
                out.changed = true;
            }
            let target = (!chat_id.is_empty()).then_some(chat_id.as_str());
            politica::record_now((*kind).into(), target, politica::Outcome::Pulou);
        }
        if out.changed {
            persist(state);
        }
        out
    });
    if let Some(out) = released.filter(|o| o.count() > 0) {
        for a in out.urgent.iter().chain(out.group.iter()) {
            let target = (!a.chat_id.is_empty()).then_some(a.chat_id.as_str());
            politica::record_now(a.kind.into(), target, politica::Outcome::Mostrou);
        }
        deliver(app, &out);
    }
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
struct IslandNotice {
    waiting: usize,
    others: usize,
}

/// A ilha e o toast. Só contagens e frases fixas: nome e texto de conversa ficam no Hub.
fn deliver(app: &AppHandle, out: &Released) {
    let waiting = out.urgent.len();
    let others = out.group.len();
    crate::log::line(format!(
        "proativo: avisos urgentes={waiting} grupo={others}"
    ));
    let _ = app.emit_to("island", "proativo-aviso", IslandNotice { waiting, others });
    let _ = app.emit("proativo-changed", ());
    // J7.2: o mesmo aviso, na mesma dose, no chat "Mensagem para você mesmo" (se o dono ligou).
    crate::chat_proprio::notify_avisos(waiting, others);
    #[cfg(windows)]
    if let Some(toasts) = app.try_state::<crate::permission_notifications::PermissionToasts>() {
        let (title, body) = toast_text(waiting, others);
        crate::permission_notifications::show_aviso(&toasts, title, body);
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
pub struct View {
    pub avisos: Vec<AvisoView>,
    pub promises: Vec<PromiseView>,
    pub chats: Vec<ChatView>,
    pub quiet_start: i64,
    pub quiet_end: i64,
    pub is_quiet: bool,
    pub default_hours: i64,
    pub group_hours: i64,
    /// "ok", "noQuota", "noBrain" ou "idle": o mesmo estado do cérebro do quadro.
    pub brain: &'static str,
    /// Pausa automática ativa após 5 dias ativos sem cliques (A3).
    pub auto_paused: bool,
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
        Kind::Waiting => {
            if let Some(l) = &loc {
                text = l
                    .copy
                    .messages
                    .last()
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
        Kind::Quota => {}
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

/// A visão toda. Pura: o que entra é a cópia, o estado e o relógio.
pub fn build_view(store: &Store, state: &State, now: i64, brain: Status) -> View {
    let mut avisos: Vec<AvisoView> = state
        .avisos
        .iter()
        .filter(|a| a.state == AState::New)
        .map(|a| aviso_view(store, state, a, now))
        .collect();
    avisos.sort_by_key(|a| std::cmp::Reverse(a.at_ms));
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
        promises,
        chats,
        quiet_start: quiet.start_hour,
        quiet_end: quiet.end_hour,
        is_quiet: motor::is_quiet(state, now, ZONE),
        default_hours: estado::DEFAULT_WAIT_H,
        group_hours: dose::GROUP_MS / 3_600_000,
        brain: match brain {
            Status::Idle => "idle",
            Status::Ok => "ok",
            Status::NoQuota => "noQuota",
            Status::NoBrain => "noBrain",
        },
        auto_paused: false,
    }
}

fn current_view() -> View {
    let now = SystemClock.now_ms();
    let brain = resposta::status();
    let auto_paused = politica::is_auto_paused_now();
    let mut view = crate::whatsapp::pessoal::with_store(|store| {
        build_view(store, &runtime().state, now, brain)
    })
    .unwrap_or_else(|| {
        // Sem a cópia aberta (ponte desligada ou sem chave): a tela mostra vazio e o estado do cérebro.
        let quiet = {
            let rt = runtime();
            dose::quiet_of(rt.state.quiet_start, rt.state.quiet_end)
        };
        View {
            avisos: Vec::new(),
            promises: Vec::new(),
            chats: Vec::new(),
            quiet_start: quiet.start_hour,
            quiet_end: quiet.end_hour,
            is_quiet: false,
            default_hours: estado::DEFAULT_WAIT_H,
            group_hours: dose::GROUP_MS / 3_600_000,
            brain: "idle",
            auto_paused,
        }
    });
    view.auto_paused = auto_paused;
    view
}

/// Muda o estado e grava. Cada comando abaixo é um clique do dono; nenhum fala com ninguém.
fn change(f: impl FnOnce(&mut State) -> Result<(), String>) -> Result<View, String> {
    {
        let mut rt = runtime();
        f(&mut rt.state)?;
        persist(&rt.state);
    }
    Ok(current_view())
}

#[tauri::command]
pub fn proativo_view(window: WebviewWindow) -> Result<View, String> {
    only_hub(&window)?;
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
    only_hub(&window)?;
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
        let target = (!chat_id.is_empty()).then_some(chat_id.as_str());
        politica::record_now(kind.into(), target, politica::Outcome::Dispensou);
    }
    res
}

/// "Útil" ou "Não foi útil" num aviso do Hub (A1): grava resultado opaco no registro local e, se
/// não foi útil, dispensa o aviso e salva uma regra determinística (por conversa ou por 7 dias).
#[tauri::command]
pub fn proativo_feedback(window: WebviewWindow, id: String, useful: bool) -> Result<View, String> {
    only_hub(&window)?;
    let mut target_info: Option<(Kind, String)> = None;
    let res = change(|state| {
        let aviso = state
            .avisos
            .iter_mut()
            .find(|a| a.key == id)
            .ok_or("aviso não encontrado")?;
        target_info = Some((aviso.kind, aviso.chat_id.clone()));
        if !useful {
            aviso.state = AState::Dismissed;
        }
        Ok(())
    });
    if let Some((kind, chat_id)) = target_info {
        let target = (!chat_id.is_empty()).then_some(chat_id.as_str());
        let outcome = if useful {
            politica::Outcome::Clicou
        } else {
            politica::Outcome::Calou
        };
        politica::record_now(kind.into(), target, outcome);
    }
    res
}

/// Registra um resultado opaco vindo da ilha ou do Hub.
#[tauri::command]
pub fn proativo_registrar(
    window: WebviewWindow,
    alert_type: politica::AlertType,
    outcome: politica::Outcome,
    target_hash: Option<String>,
) -> Result<(), String> {
    hub_or_island(&window)?;
    politica::record_now(alert_type, target_hash.as_deref(), outcome);
    Ok(())
}

/// Confere se um tipo de fala pode sair agora e se a pausa automática deve mostrar o aviso único de "Religar".
#[tauri::command]
pub fn proativo_pode_avisar(
    window: WebviewWindow,
    alert_type: politica::AlertType,
) -> Result<politica::DeliveryDecision, String> {
    hub_or_island(&window)?;
    Ok(politica::check_delivery_now(alert_type, None))
}

/// Lista todas as regras ativas (manuais e aprendidas) como frases simples para Ajustes.
#[tauri::command]
pub fn proativo_regras(window: WebviewWindow) -> Result<Vec<politica::RuleView>, String> {
    only_hub(&window)?;
    Ok(politica::active_rules_now())
}

/// Apaga uma regra ativa em Ajustes e restaura a entrega na hora.
#[tauri::command]
pub fn proativo_apagar_regra(
    window: WebviewWindow,
    id: String,
) -> Result<Vec<politica::RuleView>, String> {
    only_hub(&window)?;
    Ok(politica::delete_rule_now(&id))
}

/// "Religar": encerra a pausa automática global e restaura os avisos proativos.
#[tauri::command]
pub fn proativo_religar(window: WebviewWindow) -> Result<View, String> {
    hub_or_island(&window)?;
    politica::resume_auto_pause_now();
    Ok(current_view())
}

/// "Feita" ou "Dispensar" numa promessa.
#[tauri::command]
pub fn proativo_promise_close(
    window: WebviewWindow,
    id: String,
    done: bool,
) -> Result<View, String> {
    only_hub(&window)?;
    change(|state| {
        let promise = state.promise_mut(&id).ok_or("promessa não encontrada")?;
        promise.state = if done {
            PState::Done
        } else {
            PState::Dismissed
        };
        Ok(())
    })
}

/// O dono preenche (ou corrige) a data de uma promessa. Só `aaaa-mm-dd`, de hoje em diante.
#[tauri::command]
pub fn proativo_promise_date(
    window: WebviewWindow,
    id: String,
    date: String,
) -> Result<View, String> {
    only_hub(&window)?;
    let now = SystemClock.now_ms();
    change(|state| {
        motor::set_promise_date(state, &id, date.trim(), now, ZONE).map_err(String::from)
    })
}

/// O limite de "conversa esperando" de uma conversa, em horas (1 a 72).
#[tauri::command]
pub fn proativo_set_limit(
    window: WebviewWindow,
    chat_id: String,
    hours: i64,
) -> Result<View, String> {
    only_hub(&window)?;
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

/// O silêncio: de `start` (1 a 24) até `end` (0 a 23) do dia seguinte. Valor inválido é recusado.
#[tauri::command]
pub fn proativo_set_quiet(window: WebviewWindow, start: i64, end: i64) -> Result<View, String> {
    only_hub(&window)?;
    change(|state| {
        if !(1..=24).contains(&start) || !(0..=23).contains(&end) || start == end {
            return Err("horário inválido".into());
        }
        state.quiet_start = Some(start);
        state.quiet_end = Some(end);
        Ok(())
    })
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
        let mut doser = Doser::default();
        let env = Env {
            now_ms: now,
            zone: TZ,
            quota: Status::Ok,
            proposals: None,
        };
        motor::tick(&store, &mut state, &mut doser, &env);
        let view = build_view(&store, &state, now, Status::Ok);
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
}
