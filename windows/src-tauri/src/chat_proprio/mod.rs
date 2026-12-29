// O chat "Mensagem para você mesmo" do WhatsApp pessoal como painel do ajudante (J7, D3, D4, D23,
// D25, D35). **É a única exceção em que o Lumen envia sozinho, e só para o número do próprio dono**
// (a rota `POST /api/self-send` da ponte recusa qualquer outro destino). Para outra pessoa, tudo
// continua rascunho com clique.
//
// Mapa:
// - `comando`  a gramática fechada (o único texto que vira comando);
// - `nucleo`   quem é o dono, o que cada entrada faz (puro, testado com relógio e cofre falsos);
// - `pedido`   os tickets de aprovação por número (J7.4);
// - `pin`      o PIN do risco alto: hash com sal, bloqueio, Credential Manager (J7.5);
// - este arquivo: estado, envio, leitura no ciclo da ponte, consultas e comandos dos Ajustes.
//
// Privacidade (D2, D24): o log só recebe palavras fixas e contagens. O texto do chat próprio não
// é guardado em lugar nenhum (nem na cópia cifrada: a ponte pessoal trata o chat próprio como
// "não é conversa"); o PIN nunca é registrado nem repetido.
//
// CPU (D10): nenhum timer. `after_cycle` roda no fim do ciclo de 60 s que a ponte pessoal já tem.

pub mod comando;
pub mod nucleo;
pub mod pedido;
pub mod pin;

use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::{Arc, LazyLock, Mutex, MutexGuard, OnceLock, PoisonError};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Manager, WebviewWindow};

use self::comando::{fold, parse, MARK};
use self::nucleo::{Action, Asked, Core, SentIds};
use self::pedido::{Risk, TrackedOutcomes};
use crate::whatsapp::gateway::now_ms;
use crate::whatsapp::kanban::{self, Column};
use crate::whatsapp::model;
use crate::whatsapp::provider::{Provider, WaError};
use crate::whatsapp::resposta::{self, Effective, KIND_SUMMARY};
use crate::whatsapp::store::Store;
use crate::whatsapp::{citacao, pessoal};

/// No máximo tantas mensagens por hora para o dono; passou disso o Lumen se cala até a hora virar.
pub const MAX_PER_HOUR: usize = 20;
const HOUR_MS: i64 = 3_600_000;
const MAX_SEEN: usize = 500;
/// Quanto de um texto longo (o resumo de uma conversa) vai ao chat.
const MAX_BODY_CHARS: usize = 1500;

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase")]
struct Prefs {
    enabled: bool,
}

struct Rt {
    prefs: Prefs,
    core: Core,
    tracked_outcomes: TrackedOutcomes,
    sent: SentIds,
    /// Só entra o que o dono escreveu depois disto (começa no instante em que o Lumen abre).
    since_ms: i64,
    seen: VecDeque<String>,
    hourly: VecDeque<i64>,
    busy: bool,
    /// A ponte respondeu que não tem a rota de envio para si (ponte sem o PR, ou subida à mão).
    route_missing: bool,
}

static RT: LazyLock<Mutex<Rt>> = LazyLock::new(|| {
    Mutex::new(Rt {
        prefs: Prefs::default(),
        core: Core::default(),
        tracked_outcomes: TrackedOutcomes::default(),
        sent: SentIds::default(),
        since_ms: 0,
        seen: VecDeque::new(),
        hourly: VecDeque::new(),
        busy: false,
        route_missing: false,
    })
});
static APP: OnceLock<AppHandle> = OnceLock::new();

fn rt() -> MutexGuard<'static, Rt> {
    RT.lock().unwrap_or_else(PoisonError::into_inner)
}

fn prefs_path() -> PathBuf {
    crate::platform::config_dir().join("chat-proprio.json")
}

fn save_prefs(prefs: &Prefs) {
    let path = prefs_path();
    let Some(dir) = path.parent() else { return };
    let temp = path.with_extension(format!("json.lumen-{}", std::process::id()));
    let written = crate::platform::ensure_private_dir(dir)
        .and_then(|()| serde_json::to_vec_pretty(prefs).map_err(std::io::Error::other))
        .and_then(|json| std::fs::write(&temp, json))
        .and_then(|()| std::fs::rename(&temp, &path));
    if written.is_err() {
        let _ = std::fs::remove_file(&temp);
        crate::log::line("chat-proprio: preferências não gravadas");
    }
}

/// O Lumen abre: lê a escolha do dono e começa a olhar o chat só dali para a frente.
pub fn start(app: &AppHandle) {
    let _ = APP.set(app.clone());
    let prefs = std::fs::read(prefs_path())
        .ok()
        .and_then(|b| serde_json::from_slice::<Prefs>(&b).ok())
        .unwrap_or_default();
    let mut s = rt();
    s.prefs = prefs;
    s.since_ms = now_ms();
}

/// A ponte pessoal sobe com a rota de envio para si? (`WHATSAPP_SELF_SEND`, J7.1)
pub fn enabled() -> bool {
    rt().prefs.enabled
}

fn is_paused() -> bool {
    crate::integrations::PAUSED.load(std::sync::atomic::Ordering::SeqCst)
}

/// Há algum pedido de aprovação aberto esperando resposta no chat próprio?
pub fn has_pending_tickets() -> bool {
    let mut s = rt();
    if !s.prefs.enabled {
        return false;
    }
    s.core.tickets.expire(now_ms());
    s.core.tickets.len() > 0
}

// ── Envio (J7.2) ──────────────────────────────────────────────────────────────

/// A mensagem do Lumen no chat próprio: o marcador fixo e o texto.
pub fn framed(body: &str) -> String {
    let body: String = body.chars().take(MAX_BODY_CHARS).collect();
    format!("{MARK}: {body}")
}

/// O teto por hora: puro, para o teste andar o relógio.
pub fn allow_send(hourly: &mut VecDeque<i64>, now: i64) -> bool {
    while hourly
        .front()
        .is_some_and(|t| now.saturating_sub(*t) >= HOUR_MS)
    {
        hourly.pop_front();
    }
    if hourly.len() >= MAX_PER_HOUR {
        return false;
    }
    hourly.push_back(now);
    true
}

fn route_missing_error(error: &WaError) -> bool {
    matches!(error, WaError::Refused(why) if why.contains("self-send") || why.starts_with("HTTP 404"))
}

/// Envia ao próprio dono pela rota da ponte. Guarda o id enviado para nunca relê-lo como pedido.
async fn send(body: &str) -> bool {
    if !enabled() || is_paused() {
        return false;
    }
    let Some((provider, me)) = pessoal::own_channel() else {
        return false;
    };
    if !allow_send(&mut rt().hourly, now_ms()) {
        crate::log::line("chat-proprio: teto por hora, nada enviado");
        return false;
    }
    match provider.send_to_self(&me, &framed(body)).await {
        Ok(id) => {
            let mut s = rt();
            s.sent.add(&id);
            s.route_missing = false;
            true
        }
        Err(error) => {
            rt().route_missing = route_missing_error(&error);
            crate::log::line("chat-proprio: envio recusado");
            false
        }
    }
}

fn spawn_send(body: String) {
    tauri::async_runtime::spawn(async move {
        send(&body).await;
    });
}

/// J7.2: os avisos da J6 também vão para o chat, com a mesma dose (já saem filtrados pelo
/// silêncio e pelo agrupamento). Só a frase genérica do toast: contagens, nunca nome nem texto.
pub fn notify_avisos(waiting: usize, others: usize) {
    if !enabled() || is_paused() {
        return;
    }
    let (_, body) = crate::proativo::toast_text(waiting, others);
    spawn_send(body);
}

/// J9: um texto do resumo ou dos vigias para o chat, pelo mesmo envio (só o próprio número do dono,
/// marcador, teto por hora). Retorna `true` apenas quando o envio foi realmente confirmado pela
/// ponte (evitando marcar entrega quando o Wi-Fi estiver offline ou a ponte indisponível).
pub async fn notify_text(body: &str) -> bool {
    send(body).await
}

/// Envio em segundo plano para chamadores síncronos que não precisam aguardar confirmação.
pub fn notify_text_background(body: &str) {
    if enabled() && !is_paused() {
        spawn_send(body.to_string());
    }
}

// ── Pedidos de permissão (J7.4, J7.5) ─────────────────────────────────────────

fn risk_word(risk: Risk) -> &'static str {
    match risk {
        Risk::Low => "baixo",
        Risk::Medium => "médio",
        Risk::High => "alto",
    }
}

fn one_line(text: &str, max: usize) -> String {
    text.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(max)
        .collect()
}

/// Quantos caracteres do resumo do pedido vão ao chat. O `delegar_codigo` (J11.5) mostra o projeto e o
/// texto inteiro do pedido antes do "1": o dono não pode aprovar um texto cortado.
fn summary_cap(tool: &str) -> usize {
    if tool == crate::delegar::ID {
        700
    } else {
        160
    }
}

/// Um pedido de ferramenta do Mochi abriu na ilha: abre o ticket e manda o cartão ao chat.
pub fn on_request(request_id: &str, payload: &Value) {
    if !enabled() || is_paused() {
        return;
    }
    let risk = Risk::of(
        payload
            .get("mochi_risk")
            .and_then(Value::as_str)
            .unwrap_or(""),
    );
    let tool = payload
        .get("tool_name")
        .and_then(Value::as_str)
        .unwrap_or("");
    let summary = one_line(
        payload
            .get("mochi_summary")
            .and_then(Value::as_str)
            .unwrap_or(""),
        summary_cap(tool),
    );
    let (code, alone) = {
        let mut s = rt();
        let Some(code) = s.core.tickets.open(request_id, risk, now_ms()) else {
            return;
        };
        s.tracked_outcomes.remember(request_id, code);
        (code, s.core.tickets.len() == 1)
    };
    let how = match (risk, alone) {
        (Risk::High, true) => {
            "Responda \"1 <PIN>\" (1 e o PIN de 4 dígitos) para permitir, ou 2 para negar."
                .to_string()
        }
        (Risk::High, false) => {
            format!(
                "Responda \"1{code} <PIN>\" (1{code} e o PIN de 4 dígitos) para permitir, ou 2{code} para negar."
            )
        }
        (_, true) => "Responda 1 para permitir ou 2 para negar.".to_string(),
        (_, false) => format!("Responda 1{code} para permitir ou 2{code} para negar."),
    };
    spawn_send(format!(
        "Pedido {code}: {summary}. Risco {}. {how}",
        risk_word(risk)
    ));
    pessoal::wake_approval_poll();
}

/// O pedido fechou (clique na ilha, prazo ou cancelamento): o ticket sai e "1" não vale mais.
pub fn on_closed(request_id: &str) {
    rt().core.tickets.close(request_id);
}

/// Formata o retorno curto e redigido em pt-BR para o chat próprio após uma execução adiada.
pub fn format_deferred_outcome_reply(
    code: char,
    payload: &crate::mochi::DeferredToolOutcomePayload,
) -> String {
    let summary = crate::mochi::audit::redact_summary(&payload.summary);
    let body = if summary.is_empty() {
        match payload.status {
            crate::mochi::DeferredOutcomeStatus::Succeeded => "Ação concluída.".to_string(),
            crate::mochi::DeferredOutcomeStatus::VerificationFailed => {
                "Falha na verificação pós-execução.".to_string()
            }
            crate::mochi::DeferredOutcomeStatus::ExecutionFailed => {
                "Falha ao executar a ação.".to_string()
            }
            crate::mochi::DeferredOutcomeStatus::Denied => "Ação negada.".to_string(),
            crate::mochi::DeferredOutcomeStatus::TimedOut => {
                "Ação expirada por tempo limite.".to_string()
            }
            crate::mochi::DeferredOutcomeStatus::Cancelled => "Ação cancelada.".to_string(),
            crate::mochi::DeferredOutcomeStatus::Paused => {
                "Ação bloqueada pela pausa rápida.".to_string()
            }
        }
    } else {
        summary
    };
    format!("Pedido {code}: {body}")
}

/// Envia o resultado terminal de uma ferramenta adiada ao chat próprio quando o pedido foi rastreado ali.
pub fn on_deferred_outcome(payload: &crate::mochi::DeferredToolOutcomePayload) {
    let code = rt().tracked_outcomes.take(&payload.request_id);
    let Some(code) = code else {
        return;
    };
    let reply = format_deferred_outcome_reply(code, payload);
    notify_text_background(&reply);
}

// ── Perguntas (J7.7) ──────────────────────────────────────────────────────────

/// O laço de ferramentas parou para perguntar ao dono: registra a pergunta e a manda ao chat.
pub fn question_set(text: &str, options: &[String]) {
    rt().core.question = Some(Asked {
        asked_ms: now_ms(),
        options: options.to_vec(),
    });
    if !enabled() || is_paused() {
        return;
    }
    let mut body = format!("Pergunta: {}", one_line(text, 400));
    if options.is_empty() {
        body.push_str(" Responda aqui com texto, ou \"cancelar\".");
    } else {
        for (i, o) in options.iter().enumerate() {
            body.push_str(&format!("\nq{}: {}", i + 1, one_line(o, 80)));
        }
        body.push_str("\nResponda q1, q2… ou com texto, ou \"cancelar\".");
    }
    spawn_send(body);
}

pub fn question_clear() {
    rt().core.question = None;
}

/// Limpa a fila de mensagens do chat próprio (chamado na pausa rápida ou no cancelamento).
pub fn clear_queue() {
    rt().core.clear_queue();
}

// ── A leitura do chat (J7.3) ──────────────────────────────────────────────────

/// No fim de cada ciclo da ponte pessoal: lê o chat próprio e age sobre o que o dono escreveu.
pub async fn after_cycle(provider: Arc<Provider>, me: String) {
    if is_paused() {
        return;
    }
    {
        let mut s = rt();
        if !s.prefs.enabled || s.busy {
            return;
        }
        s.busy = true;
    }
    let result = poll(&provider, &me).await;
    rt().busy = false;
    if let Err(error) = result {
        // Ponte fora do ar: o ciclo da ponte já mostra isso. Aqui só uma palavra no log.
        let _ = error;
        crate::log::line("chat-proprio: leitura falhou");
    }
}

async fn poll(provider: &Provider, me: &str) -> Result<(), WaError> {
    let since = rt().since_ms;
    let messages = provider
        .bridge_messages(me, 30, Some(since), Some(me))
        .await?;
    let mut inputs = Vec::new();
    {
        let mut s = rt();
        let since = s.since_ms;
        for m in &messages {
            if s.seen.iter().any(|id| id == &m.id) {
                continue;
            }
            if s.seen.len() >= MAX_SEEN {
                s.seen.pop_front();
            }
            s.seen.push_back(m.id.clone());
            if !nucleo::is_owner_message(m, me, &s.sent, since) {
                continue;
            }
            s.since_ms = s.since_ms.max(m.date);
            if let Some(input) = parse(&m.text) {
                inputs.push(input);
            }
        }
    }
    for input in inputs {
        let actions = {
            let mut s = rt();
            let mut vault = pin::CredVault;
            s.core.decide(input, now_ms(), &mut vault)
        };
        run_actions(actions).await;
    }
    Ok(())
}

async fn run_actions(actions: Vec<Action>) {
    if is_paused() {
        return;
    }
    let mut skip_say = false;
    for action in actions {
        if is_paused() {
            return;
        }
        match action {
            Action::Say(text) => {
                if std::mem::take(&mut skip_say) {
                    continue;
                }
                send(&text).await;
            }
            Action::Decide { request_id, allow } => {
                if !allow {
                    rt().tracked_outcomes.forget(&request_id);
                }
                let done = APP.get().is_some_and(|app| {
                    crate::pipe::answer(app, &request_id, if allow { "allow" } else { "deny" })
                });
                crate::log::line(match (done, allow) {
                    (false, _) => "chat-proprio: pedido já resolvido",
                    (true, true) => "chat-proprio: pedido permitido",
                    (true, false) => "chat-proprio: pedido negado",
                });
                if !done {
                    skip_say = true;
                    send("Esse pedido já tinha sido resolvido.").await;
                }
            }
            Action::Waiting => {
                crate::proativo::broker::record_self_chat_reply(
                    crate::proativo::politica::AlertType::Waiting,
                    None,
                    crate::proativo::broker::SelfChatReplyOutcome::Engaged,
                );
                let text = pessoal::with_store(|store| waiting_text(store, now_ms()))
                    .unwrap_or_else(|| "A cópia das conversas não está aberta.".into());
                send(&text).await;
            }
            Action::Summarize(name) => {
                crate::proativo::broker::record_self_chat_reply(
                    crate::proativo::politica::AlertType::Waiting,
                    None,
                    crate::proativo::broker::SelfChatReplyOutcome::Engaged,
                );
                let text = pessoal::with_store(|store| summary_text(store, &name))
                    .unwrap_or_else(|| "A cópia das conversas não está aberta.".into());
                send(&text).await;
            }
            // Uma rotina pode esperar cliques por minutos: roda à parte, sem parar a leitura do chat.
            Action::RunRoutine(name) => match APP.get().cloned() {
                Some(app) => {
                    crate::proativo::broker::record_self_chat_reply(
                        crate::proativo::politica::AlertType::Rotina,
                        Some(&name),
                        crate::proativo::broker::SelfChatReplyOutcome::Engaged,
                    );
                    tauri::async_runtime::spawn(async move {
                        if is_paused() {
                            return;
                        }
                        let text = crate::rotinas::pedido_no_chat_proprio(&app, &name).await;
                        send(&text).await;
                    });
                }
                None => {
                    send("Não consegui rodar agora. Abra o Lumen no computador.").await;
                }
            },
            Action::Resume(answer) => {
                spawn_turn(answer, true);
            }
            Action::SendNow(next) => {
                if let Some(app) = APP.get() {
                    let remaining = {
                        let mut s = rt();
                        std::mem::take(&mut s.core.queue)
                    };
                    if let Some(runtime) = app.try_state::<crate::mochi::MochiRuntime>() {
                        let _ = runtime.cancel_execution(Some(app));
                    }
                    {
                        let mut s = rt();
                        s.core.queue = remaining;
                        s.core.begin_turn();
                    }
                }
                spawn_turn(next, false);
            }
            Action::DropQuestion => crate::mochi::chat_bridge::drop_suspended(),
            Action::RefuseMission => {
                let pendencias = crate::proativo::broker::pendencias_do_chat_proprio();
                let text = refuse_mission_message(
                    &pendencias,
                    crate::proativo::broker::recusar_pelo_chat_proprio,
                );
                send(&text).await;
            }
        }
    }
}

fn refuse_mission_message(
    pendencias: &[crate::proativo::broker::PendenciaCanal],
    recusar: impl FnOnce(&str, u64) -> crate::proativo::broker::RespostaPublica,
) -> String {
    match pendencias {
        [] => "Não há decisão esperando.".into(),
        [p] => {
            let resp = recusar(&p.ocorrencia_id, p.versao_pedido);
            if resp.resultado == "efeito" {
                crate::log::line("chat-proprio: missão recusada");
                "Recusado. Nada foi executado.".into()
            } else if !resp.mensagem.is_empty() {
                resp.mensagem
            } else {
                "Não há decisão esperando.".into()
            }
        }
        _ => "Há mais de uma decisão esperando. Responda no PC.".into(),
    }
}

/// Executa o turno retomado (ou enfileirado) em segundo plano para que `after_cycle` continue
/// lendo aprovações, PINs e novas mensagens para a fila.
fn spawn_turn(initial: String, is_resume: bool) {
    let Some(app) = APP.get().cloned() else {
        rt().core.clear_queue();
        return;
    };
    tauri::async_runtime::spawn(async move {
        let mut current = Some((initial, is_resume));
        while let Some((text, resume_mode)) = current {
            if is_paused() {
                rt().core.clear_queue();
                return;
            }
            if resume_mode {
                resume(&app, text).await;
            } else {
                run_queued_turn(&app, text).await;
            }
            current = rt().core.finish_turn().map(|next| (next, false));
        }
    });
}

/// Retoma a tarefa que parou na pergunta, com a resposta do dono, e manda o resultado ao chat.
async fn resume(app: &AppHandle, answer: String) {
    if !crate::mochi::chat_bridge::has_suspended(now_ms()) {
        send("Essa pergunta já foi respondida ou expirou. Peça de novo se ainda precisar.").await;
        return;
    }
    crate::log::line("chat-proprio: retomando tarefa");
    match crate::chat_answer_turn(app, answer).await {
        Ok(reply) if !reply.text.trim().is_empty() => {
            send(&reply.text).await;
        }
        Ok(_) => {}
        Err(_) => {
            send("Não consegui continuar a tarefa. Abra o chat do Lumen no computador.").await;
        }
    }
}

/// Executa uma mensagem que estava na fila do chat próprio após o turno anterior encerrar.
async fn run_queued_turn(app: &AppHandle, text: String) {
    crate::log::line("chat-proprio: executando mensagem da fila");
    match crate::chat_answer_turn(app, text).await {
        Ok(reply) if !reply.text.trim().is_empty() => {
            send(&reply.text).await;
        }
        Ok(_) => {}
        Err(_) => {
            send("Não consegui continuar a tarefa. Abra o chat do Lumen no computador.").await;
        }
    }
}

// ── Consultas (J7.3) ──────────────────────────────────────────────────────────

fn chat_name(store: &Store, chat: &str) -> String {
    match store.chat(chat).map(|c| c.name.trim().to_string()) {
        Some(n) if !n.is_empty() => n,
        _ => model::display_number(chat),
    }
}

/// "o que espera por mim?": as conversas que precisam de resposta, do quadro. Sem texto de mensagem.
pub fn waiting_text(store: &Store, now: i64) -> String {
    let mut rows: Vec<(i64, String)> = store
        .chat_ids()
        .into_iter()
        .filter(|c| {
            kanban::column_of(store, c) == Some(Column::NeedsYou)
                && resposta::effective(store, c) == Effective::Needs
        })
        .filter_map(|c| Some((store.chat(&c)?.messages.last()?.ts, chat_name(store, &c))))
        .collect();
    if rows.is_empty() {
        return "Nada esperando resposta sua agora.".into();
    }
    rows.sort_by_key(|(ts, _)| *ts);
    let total = rows.len();
    let mut out = format!("Esperando resposta sua: {total}.");
    for (ts, name) in rows.iter().take(8) {
        let hours = (now.saturating_sub(*ts) / HOUR_MS).max(0);
        out.push_str(&format!("\n- {} (há {hours} h)", one_line(name, 40)));
    }
    if total > 8 {
        out.push_str(&format!("\ne mais {}.", total - 8));
    }
    out
}

/// "resume a conversa com X": o resumo que o quadro já tem, sem chamar o modelo.
pub fn summary_text(store: &Store, query: &str) -> String {
    let query = fold(query);
    let hits: Vec<String> = store
        .chat_ids()
        .into_iter()
        .filter(|c| fold(&chat_name(store, c)).contains(&query))
        .collect();
    match hits.as_slice() {
        [] => "Não achei conversa com esse nome.".into(),
        [chat] => match resposta::get(store, KIND_SUMMARY, chat) {
            Some(item) => {
                let text: String = citacao::parts(&item.text)
                    .into_iter()
                    .filter_map(|p| {
                        if let citacao::Part::Text(t) = p {
                            Some(t)
                        } else {
                            None
                        }
                    })
                    .collect();
                format!(
                    "{}: {}",
                    one_line(&chat_name(store, chat), 40),
                    one_line(&text, 900)
                )
            }
            None => "Essa conversa ainda não tem resumo pronto.".into(),
        },
        many => {
            let names: Vec<String> = many
                .iter()
                .take(5)
                .map(|c| one_line(&chat_name(store, c), 40))
                .collect();
            format!(
                "Achei mais de uma: {}. Diga o nome completo.",
                names.join(", ")
            )
        }
    }
}

// ── Ajustes (Hub) ─────────────────────────────────────────────────────────────

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatProprioView {
    pub enabled: bool,
    pub has_pin: bool,
    pub locked: bool,
    /// O WhatsApp pessoal está ligado e conectado (sem isso o chat próprio não tem por onde falar).
    pub link_ready: bool,
    /// A ponte recusou a rota de envio para si: precisa da ponte com o PR da J7.1.
    pub route_missing: bool,
}

fn view() -> ChatProprioView {
    let vault = pin::CredVault;
    let s = rt();
    ChatProprioView {
        enabled: s.prefs.enabled,
        has_pin: pin::has_pin(&vault),
        locked: pin::is_locked(&vault),
        link_ready: pessoal::own_channel().is_some(),
        route_missing: s.route_missing,
    }
}

#[tauri::command]
pub fn chat_proprio_settings(window: WebviewWindow) -> Result<ChatProprioView, String> {
    crate::window_guard::only_hub(&window)?;
    Ok(view())
}

#[tauri::command]
pub fn chat_proprio_set_enabled(
    window: WebviewWindow,
    enabled: bool,
) -> Result<ChatProprioView, String> {
    crate::window_guard::only_hub(&window)?;
    {
        let mut s = rt();
        s.prefs.enabled = enabled;
        s.since_ms = now_ms();
        if !enabled {
            s.core = Core::default();
        }
        save_prefs(&s.prefs);
    }
    // A ponte sobe com ou sem `WHATSAPP_SELF_SEND` conforme esta escolha: reinicia na hora certa.
    pessoal::bridge_settings_changed();
    Ok(view())
}

/// Cria ou troca o PIN. Só daqui (Ajustes do PC); o WhatsApp nunca cria nem troca PIN.
#[tauri::command]
pub fn chat_proprio_set_pin(
    window: WebviewWindow,
    pin_text: String,
) -> Result<ChatProprioView, String> {
    crate::window_guard::only_hub(&window)?;
    let mut vault = pin::CredVault;
    pin::set(&mut vault, &pin_text, pin::ITERATIONS)?;
    crate::log::line("chat-proprio: PIN definido");
    Ok(view())
}

#[tauri::command]
pub fn chat_proprio_clear_pin(window: WebviewWindow) -> Result<ChatProprioView, String> {
    crate::window_guard::only_hub(&window)?;
    let mut vault = pin::CredVault;
    pin::remove(&mut vault)?;
    crate::log::line("chat-proprio: PIN removido");
    Ok(view())
}

#[tauri::command]
pub fn chat_proprio_unlock(window: WebviewWindow) -> Result<ChatProprioView, String> {
    crate::window_guard::only_hub(&window)?;
    let mut vault = pin::CredVault;
    pin::unlock(&mut vault)?;
    crate::log::line("chat-proprio: risco alto desbloqueado");
    Ok(view())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::whatsapp::store::StoredMessage;

    #[test]
    fn notify_text_returns_false_when_disabled_or_offline() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let ok = rt.block_on(notify_text("teste offline"));
        assert!(!ok, "sem chat próprio habilitado/conectado, retorna false");
    }

    #[test]
    fn every_message_carries_the_fixed_marker() {
        assert!(framed("oi").starts_with("◆ Lumen: "));
        assert!(
            framed(&"x".repeat(5000)).chars().count() <= MAX_BODY_CHARS + MARK.chars().count() + 2
        );
    }

    #[test]
    fn at_most_twenty_messages_an_hour() {
        let mut q = VecDeque::new();
        for i in 0..MAX_PER_HOUR {
            assert!(allow_send(&mut q, i as i64), "{i}");
        }
        assert!(!allow_send(&mut q, 1_000));
        assert!(allow_send(&mut q, HOUR_MS + 1), "a hora virou");
    }

    #[test]
    fn missing_route_is_recognised_from_the_bridge_answer() {
        assert!(route_missing_error(&WaError::Refused("HTTP 404".into())));
        assert!(route_missing_error(&WaError::Refused(
            "self-send is not enabled on this instance".into()
        )));
        assert!(!route_missing_error(&WaError::Unreachable));
    }

    fn fresh_store() -> Store {
        use std::sync::atomic::{AtomicUsize, Ordering};
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let path = std::env::temp_dir().join(format!(
            "lumen-chat-proprio-{}-{}.lumen",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::SeqCst)
        ));
        let _ = std::fs::remove_file(&path);
        Store::open(&path, [5u8; 32]).unwrap()
    }

    fn store_with(chat: &str, name: &str, texts: &[(&str, bool)]) -> Store {
        let mut store = fresh_store();
        let msgs: Vec<StoredMessage> = texts
            .iter()
            .enumerate()
            .map(|(i, (t, from_me))| StoredMessage {
                id: format!("m{i}"),
                sender: chat.into(),
                sender_name: name.into(),
                text: (*t).into(),
                ts: 1_000 + i as i64,
                from_me: *from_me,
                media: String::new(),
            })
            .collect();
        store.upsert(chat, name, msgs);
        store
    }

    #[test]
    fn summary_lookup_never_calls_a_model_and_handles_misses() {
        let chat = "5500000000001@s.whatsapp.net";
        let mut store = store_with(
            chat,
            "Maria Silva",
            &[("Pode me mandar o contrato?", false)],
        );
        assert_eq!(
            summary_text(&store, "joao"),
            "Não achei conversa com esse nome."
        );
        assert_eq!(
            summary_text(&store, "maria"),
            "Essa conversa ainda não tem resumo pronto."
        );
        resposta::put(
            &mut store,
            KIND_SUMMARY,
            chat,
            "Quer o contrato até sexta.".into(),
            5,
        );
        assert_eq!(
            summary_text(&store, "MARIA"),
            "Maria Silva: Quer o contrato até sexta."
        );
    }

    #[test]
    fn two_people_with_the_same_name_ask_for_the_full_name() {
        let mut store = store_with(
            "5500000000001@s.whatsapp.net",
            "Ana Costa",
            &[("oi", false)],
        );
        store.upsert(
            "5500000000002@s.whatsapp.net",
            "Ana Lima",
            vec![StoredMessage {
                id: "x".into(),
                sender: "5500000000002@s.whatsapp.net".into(),
                sender_name: "Ana Lima".into(),
                text: "oi".into(),
                ts: 5,
                from_me: false,
                media: String::new(),
            }],
        );
        let out = summary_text(&store, "ana");
        assert!(
            out.starts_with("Achei mais de uma:")
                && out.contains("Ana Costa")
                && out.contains("Ana Lima"),
            "{out}"
        );
    }

    #[test]
    fn waiting_list_has_names_and_hours_but_no_message_text() {
        let chat = "5500000000001@s.whatsapp.net";
        let store = store_with(
            chat,
            "Maria Silva",
            &[("Texto secreto da mensagem?", false)],
        );
        let out = waiting_text(&store, 1_000 + 3 * HOUR_MS);
        assert!(out.contains("Maria Silva") && out.contains("3 h"), "{out}");
        assert!(!out.contains("secreto"));
        let empty = fresh_store();
        assert_eq!(
            waiting_text(&empty, 0),
            "Nada esperando resposta sua agora."
        );
    }

    #[test]
    fn the_delegation_card_carries_project_and_whole_request_before_the_one() {
        // J11.5: um pedido de 500 caracteres cabe inteiro no cartão; as outras ferramentas seguem em 160.
        assert_eq!(summary_cap("tarefas_concluir"), 160);
        let pedido = "x".repeat(crate::delegar::MAX_PEDIDO);
        let resumo = format!("Abrir Claude Code no projeto \"api\" com o pedido: \"{pedido}\"");
        assert!(
            one_line(&resumo, summary_cap(crate::delegar::ID)).ends_with(&format!("{pedido}\""))
        );
        assert!(
            !one_line(&resumo, summary_cap("tarefas_concluir")).ends_with(&format!("{pedido}\""))
        );
    }

    #[test]
    fn the_log_gets_fixed_words_only_never_text_or_a_pin() {
        // Toda chamada ao log deste módulo é um literal sem `{}`: nenhum texto de conversa, pedido ou PIN entra.
        let marker = concat!("log", "::line(");
        for (name, source) in [
            ("mod.rs", include_str!("mod.rs")),
            ("nucleo.rs", include_str!("nucleo.rs")),
            ("comando.rs", include_str!("comando.rs")),
            ("pedido.rs", include_str!("pedido.rs")),
        ] {
            let code = source.split("#[cfg(test)]").next().unwrap_or("");
            for (i, _) in code.match_indices(marker) {
                let call = &code[i + marker.len()..];
                let call = &call[..call.find(");").unwrap_or(call.len())];
                // Só literais fixos (pode haver um `match` entre eles), nunca `format!` nem `{}` num literal.
                assert!(
                    !call.contains("format!"),
                    "{name}: log com texto variável: {call}"
                );
                for (k, literal) in call.split('"').enumerate() {
                    assert!(
                        k % 2 == 0 || !literal.contains('{'),
                        "{name}: log com texto variável: {call}"
                    );
                }
            }
        }
        // O PIN não tem log nenhum: nem de contagem.
        let pin_code = include_str!("pin.rs")
            .split("#[cfg(test)]")
            .next()
            .unwrap_or("");
        assert!(
            !pin_code.contains(concat!("log", "::")),
            "pin.rs não escreve em log"
        );
    }

    #[test]
    fn deferred_outcome_reply_includes_ticket_code_and_redacts_secrets_and_paths() {
        let synthetic_secret = format!("{}{}", "sk-", "a".repeat(28));
        let payload = crate::mochi::DeferredToolOutcomePayload {
            request_id: "mochi-req-1".into(),
            tool_id: "orbit_criar_pendencia".into(),
            status: crate::mochi::DeferredOutcomeStatus::ExecutionFailed,
            summary: format!(
                r"Falha ao executar (orbit_criar_pendencia): token={synthetic_secret} em C:\Users\alice\segredo.txt"
            ),
        };
        let reply = format_deferred_outcome_reply('b', &payload);
        assert!(reply.starts_with("Pedido b: "));
        assert!(!reply.contains(&synthetic_secret));
        assert!(!reply.contains(r"C:\Users\alice"));
        assert!(reply.contains("[redigido]"));
        assert!(reply.contains("[caminho]"));
    }

    #[test]
    fn refuse_mission_message_handles_zero_one_and_many_pending() {
        use crate::proativo::broker::{PendenciaCanal, RespostaPublica};
        use std::cell::Cell;

        let called = Cell::new(false);
        assert_eq!(
            refuse_mission_message(&[], |_, _| {
                called.set(true);
                RespostaPublica {
                    resultado: "efeito",
                    mensagem: String::new(),
                }
            }),
            "Não há decisão esperando."
        );
        assert!(!called.get());

        let one = [PendenciaCanal {
            ocorrencia_id: "cnl-000000000001".into(),
            versao_pedido: 3,
        }];
        let mut seen = None;
        let ok = refuse_mission_message(&one, |id, ver| {
            seen = Some((id.to_string(), ver));
            RespostaPublica {
                resultado: "efeito",
                mensagem: String::new(),
            }
        });
        assert_eq!(ok, "Recusado. Nada foi executado.");
        assert_eq!(seen, Some(("cnl-000000000001".into(), 3)));

        let rejected = refuse_mission_message(&one, |_, _| RespostaPublica {
            resultado: "ignorada",
            mensagem: "Resposta já registrada.".into(),
        });
        assert_eq!(rejected, "Resposta já registrada.");

        let many = [
            PendenciaCanal {
                ocorrencia_id: "cnl-000000000001".into(),
                versao_pedido: 1,
            },
            PendenciaCanal {
                ocorrencia_id: "cnl-000000000002".into(),
                versao_pedido: 2,
            },
        ];
        let called_many = Cell::new(false);
        assert_eq!(
            refuse_mission_message(&many, |_, _| {
                called_many.set(true);
                RespostaPublica {
                    resultado: "efeito",
                    mensagem: String::new(),
                }
            }),
            "Há mais de uma decisão esperando. Responda no PC."
        );
        assert!(!called_many.get());
    }
}
