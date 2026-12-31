// A agenda unificada e o plano do dia (J4, D32): os comandos que a página "Agenda" do Hub (e o botão
// "Virar evento" do Anotador) chamam. Cola as partes puras:
//
// - `fontes.rs`: a visão de dia e de semana, juntando o Google Agenda e o Cal.com (J4.1), com o
//   ponto de extensão `AgendaSource` para o Orbit (J5).
// - `extrai.rs` e `proposta.rs`: de uma mensagem, um e-mail ou uma frase do Anotador a uma proposta
//   de evento (J4.2, J4.6), por regra.
// - `plano.rs`: o plano do dia (J4.4).
// - `criar.rs`: o único lugar que cria evento, só depois do clique (J4.2 a J4.5).
//
// Todo comando só atende a janela do Hub. Só leitura, exceto `agenda_create` e `agenda_plan_accept`,
// que passam por `criar.rs`. Nada daqui vai a log além de contagens (D2, D24).

pub mod criar;
pub mod extrai;
pub mod fontes;
pub mod plano;
pub mod proposta;
pub mod reuniao;

use std::sync::{LazyLock, Mutex, PoisonError};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

use self::criar::{CreateInput, CreateOutcome, Gate, GoogleCreator, PlanAcceptInput, PlanOutcome};
use self::extrai::Ctx;
use self::fontes::{
    AgendaEvent, AgendaSource, AgendaView, CalcomSource, GoogleSource, SourceStatus,
};
use self::plano::{PlanTask, QUIET};
use self::proposta::{Candidate, Proposal};
use crate::tasks::model::{now_utc_ms, parse_date, TODO_TIME_ZONE};

/// O fuso do dono: o mesmo das tarefas e da L7.
const ZONE: &str = TODO_TIME_ZONE;
/// Texto e quantidades que um pedido da página pode trazer.
const MAX_TEXT_CHARS: usize = 600;
const MAX_TEXTS: usize = 300;
/// Mensagens de conversa mais velhas que isso não viram proposta.
const MESSAGE_AGE_MS: i64 = 7 * 24 * 3_600_000;

static GATE: LazyLock<Mutex<Gate>> = LazyLock::new(|| {
    Mutex::new(Gate::new(Some(
        crate::platform::config_dir().join("agenda"),
    )))
});

fn gate() -> std::sync::MutexGuard<'static, Gate> {
    GATE.lock().unwrap_or_else(PoisonError::into_inner)
}

/// As fontes de compromissos. A agenda do Orbit (J5.2) é a terceira linha; a visão, o plano e as
/// propostas não mudam. Sem o Orbit configurado ou fora do ar ela responde "não conectada".
fn sources(app: &AppHandle) -> Vec<Box<dyn AgendaSource>> {
    vec![
        Box::new(GoogleSource),
        Box::new(CalcomSource { app: app.clone() }),
        Box::new(crate::orbit::OrbitSource {
            app: Some(app.clone()),
        }),
    ]
}

/// J9: os compromissos entre dois instantes, de todas as fontes conectadas. Só leitura.
#[allow(dead_code)]
pub(crate) async fn upcoming_events(app: &AppHandle, from_ms: i64, to_ms: i64) -> Vec<AgendaEvent> {
    let reports = fontes::read_all(sources(app), from_ms, to_ms).await;
    fontes::merge(reports, from_ms, to_ms).events
}

/// Como `upcoming_events`, e também se todas as fontes conectadas responderam (AP01: a pauta não
/// trata uma fonte fora do ar como agenda vazia).
#[allow(dead_code)]
pub(crate) async fn upcoming_events_com_estado(
    app: &AppHandle,
    from_ms: i64,
    to_ms: i64,
) -> (Vec<AgendaEvent>, bool) {
    let reports = fontes::read_all(sources(app), from_ms, to_ms).await;
    let view = fontes::merge(reports, from_ms, to_ms);
    let completo = complete(&view.sources);
    (view.events, completo)
}

/// Todas as fontes conectadas responderam (as não conectadas não contam)?
fn complete(sources: &[SourceStatus]) -> bool {
    sources
        .iter()
        .all(|s| matches!(s.state, "ok" | "not_connected"))
}

// ── J4.1: dia e semana ────────────────────────────────────────────────────────

/// "day" ou "week", a partir de `date` (`aaaa-mm-dd`; sem ela, hoje).
#[tauri::command]
pub async fn agenda_view(
    window: WebviewWindow,
    app: AppHandle,
    view: String,
    date: Option<String>,
) -> Result<AgendaView, String> {
    crate::window_guard::only_hub(&window)?;
    let (from, to) = fontes::range_for(&view, date.as_deref(), now_utc_ms(), ZONE)?;
    let reports = fontes::read_all(sources(&app), from, to).await;
    Ok(fontes::merge(reports, from, to))
}

// ── Ilha: o próximo compromisso e a agenda da ilha ────────────────────────────

/// A janela máxima de uma leitura da ilha (a grade do mês cabe com folga).
const ISLAND_MAX_SPAN_MS: i64 = 62 * 24 * 3_600_000;

fn only_island(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == crate::island::WINDOW_LABEL {
        Ok(())
    } else {
        Err("not from this window".into())
    }
}

/// Os compromissos de todas as fontes conectadas entre dois instantes, para a ilha. Só leitura; o
/// título e o link só vão para a janela da ilha.
#[tauri::command]
pub async fn agenda_island(
    window: WebviewWindow,
    app: AppHandle,
    from_ms: i64,
    to_ms: i64,
) -> Result<AgendaView, String> {
    only_island(&window)?;
    if to_ms <= from_ms || to_ms - from_ms > ISLAND_MAX_SPAN_MS {
        return Err("Janela de datas inválida.".into());
    }
    let reports = fontes::read_all(sources(&app), from_ms, to_ms).await;
    Ok(fontes::merge(reports, from_ms, to_ms))
}

/// As janelas que podem abrir links de reunião via `agenda_join`.
const JOIN_WINDOWS: &[&str] = &[crate::HUB_LABEL, crate::island::WINDOW_LABEL];

/// O clique em "Entrar": abre o link de reunião, só se for de um host de videochamada conhecido.
#[tauri::command]
pub fn agenda_join(window: WebviewWindow, url: String) -> Result<(), String> {
    crate::window_guard::only_any(&window, JOIN_WINDOWS)?;
    if !reuniao::is_meeting_url(&url) {
        return Err("Esse link não é de uma videochamada conhecida.".into());
    }
    crate::platform::open_url(url.trim());
    Ok(())
}

// ── J4.2: propostas das mensagens e dos e-mails ───────────────────────────────

fn ctx_now() -> Ctx<'static> {
    Ctx {
        now_ms: now_utc_ms(),
        zone: ZONE,
    }
}

/// As mensagens do WhatsApp pessoal (cópia cifrada, só a janela recente) e os assuntos da conta
/// pessoal do e-mail, como candidatos a proposta.
fn candidates(now: i64) -> Vec<Candidate> {
    let mut out: Vec<Candidate> = Vec::new();
    crate::whatsapp::pessoal::with_store(|store| {
        for chat in store.chat_ids() {
            let Some(copy) = store.chat(&chat) else {
                continue;
            };
            let from = if copy.name.trim().is_empty() {
                crate::whatsapp::model::display_number(&chat)
            } else {
                copy.name.clone()
            };
            let group = crate::whatsapp::kanban::card_id(&chat);
            for m in copy
                .messages
                .iter()
                .rev()
                .take(20)
                .filter(|m| now - m.ts <= MESSAGE_AGE_MS && !m.text.trim().is_empty())
            {
                out.push(Candidate {
                    seed: format!("wa/{chat}/{}", m.id),
                    group: group.clone(),
                    origin: proposta::ORIGIN_WHATSAPP,
                    from: from.clone(),
                    text: m.text.clone(),
                    ts: m.ts,
                });
            }
        }
    });
    for (id, sender, subject, ts) in crate::mail::quadro::personal_subjects() {
        if now - ts <= MESSAGE_AGE_MS && !subject.trim().is_empty() {
            out.push(Candidate {
                seed: format!("mail/{id}"),
                group: id,
                origin: proposta::ORIGIN_EMAIL,
                from: sender,
                text: subject,
                ts,
            });
        }
    }
    out
}

/// Os ids das propostas de evento ainda não tratadas, sem token (J6.3: o pró-ativo só avisa que
/// "isso virou compromisso"; criar continua sendo o clique do cartão da Agenda). Só leitura.
pub(crate) fn pending_proposal_ids() -> Vec<String> {
    let ctx = ctx_now();
    let list = candidates(ctx.now_ms);
    let snapshot: Vec<String> = gate().done_ids();
    proposta::scan(&list, ctx, &|id| snapshot.iter().any(|d| d == id), |_| {
        String::new()
    })
    .into_iter()
    .map(|p| p.id)
    .collect()
}

/// Propostas de evento pendentes cujos ids aparecem em `ids`, cada uma com seu token de uso único
/// (sem descartar tokens de outras propostas abertas na página Agenda). Só leitura.
pub(crate) fn pending_proposals_for_ids(ids: &std::collections::HashSet<String>) -> Vec<Proposal> {
    if ids.is_empty() {
        return Vec::new();
    }
    let ctx = ctx_now();
    let list = candidates(ctx.now_ms);
    let mut g = gate();
    let snapshot: Vec<String> = g.done_ids();
    proposta::scan(&list, ctx, &|id| snapshot.iter().any(|d| d == id), |id| {
        if ids.contains(id) {
            g.token_for(id)
        } else {
            String::new()
        }
    })
    .into_iter()
    .filter(|p| ids.contains(&p.id) && !p.token.is_empty())
    .collect()
}

/// Confirma uma proposta vinda da fila "Esperando você" exclusivamente via `criar::create` e seu
/// token de uso único. Nunca cria evento sem confirmação explícita.
pub(crate) async fn confirm_proposal_from_queue(
    app: &AppHandle,
    input: CreateInput,
) -> CreateOutcome {
    if input.id.len() > 64 || input.token.len() > 128 || input.guests.len() > 40 {
        return CreateOutcome {
            created: None,
            error: Some("pedido inválido".into()),
            token: None,
        };
    }
    let outcome = criar::create(&GoogleCreator, &GATE, input, now_utc_ms()).await;
    if outcome.created.is_some() {
        crate::google::notify_agenda_changed(app);
    }
    outcome
}

/// Dispensa uma proposta de evento a partir da fila "Esperando você" consumindo o token de uso único.
pub(crate) fn dismiss_proposal_from_queue(id: &str, token: &str) -> bool {
    if id.len() > 64 || token.len() > 128 {
        return false;
    }
    let mut g = gate();
    if g.take(id, token) {
        g.mark_done(id);
        true
    } else {
        false
    }
}

/// As propostas de evento de agora, cada uma com o token de uso único. Só leitura: nada é criado.
#[tauri::command]
pub fn agenda_proposals(window: WebviewWindow) -> Result<Vec<Proposal>, String> {
    crate::window_guard::only_hub(&window)?;
    let ctx = ctx_now();
    let list = candidates(ctx.now_ms);
    let mut g = gate();
    let snapshot: Vec<String> = g.done_ids();
    let found = proposta::scan(&list, ctx, &|id| snapshot.iter().any(|d| d == id), |id| {
        g.token_for(id)
    });
    let keys: Vec<String> = found.iter().map(|p| p.id.clone()).collect();
    g.keep_only(&keys);
    Ok(found)
}

/// Uma frase vira uma proposta (J4.6, o "Virar evento" do Anotador): o mesmo cartão, já preenchido
/// com o que for claro; o que for ambíguo fica para o dono. Nada é criado.
#[tauri::command]
pub fn agenda_propose_text(window: WebviewWindow, text: String) -> Result<Proposal, String> {
    crate::window_guard::only_hub(&window)?;
    if text.trim().is_empty() || text.chars().count() > MAX_TEXT_CHARS {
        return Err("pedido inválido".into());
    }
    let ctx = ctx_now();
    let nonce =
        crate::action_cards::random_hex(8).map_err(|_| "Sem sorteio disponível.".to_string())?;
    let id = proposta::proposal_id(&format!("nota/{nonce}"));
    let token = gate().token_for(&id);
    Ok(proposta::build(
        id,
        token,
        proposta::ORIGIN_NOTE,
        "",
        &text,
        ctx.now_ms,
        ctx,
    ))
}

/// Quais frases têm data ou hora (claras ou não): é o que decide onde o Anotador mostra "Virar evento".
#[tauri::command]
pub fn agenda_detect(window: WebviewWindow, texts: Vec<String>) -> Result<Vec<bool>, String> {
    crate::window_guard::only_hub(&window)?;
    if texts.len() > MAX_TEXTS {
        return Err("pedido inválido".into());
    }
    let ctx = ctx_now();
    Ok(texts
        .iter()
        .map(|t| t.chars().count() <= MAX_TEXT_CHARS && proposta::has_date_or_time(t, ctx))
        .collect())
}

/// Descarta silenciosamente o aviso proativo `sug:agenda:{id}` correspondente à proposta tratada
/// e avisa o Hub quando o estado proativo muda.
fn dismiss_proposal_notice(app: &AppHandle, id: &str) {
    if crate::proativo::dismiss_notice_silently(&format!("sug:agenda:{id}")) {
        let _ = app.emit_to(crate::HUB_LABEL, "proativo-changed", ());
    }
}

/// "Dispensar": a proposta não volta. Precisa do token, como qualquer clique.
#[tauri::command]
pub fn agenda_dismiss(window: WebviewWindow, id: String, token: String) -> Result<(), String> {
    crate::window_guard::only_hub(&window)?;
    if id.len() > 64 || token.len() > 128 {
        return Err("pedido inválido".into());
    }
    let mut g = gate();
    if g.take(&id, &token) {
        g.mark_done(&id);
        drop(g);
        dismiss_proposal_notice(window.app_handle(), &id);
        crate::prepared_actions::emit_changed(window.app_handle());
        Ok(())
    } else {
        Err("O pedido não pertence a esta proposta. Nada foi mudado.".into())
    }
}

/// O clique em "Criar no Google Agenda". Confere tudo de novo e só então fala com o Google.
#[tauri::command]
pub async fn agenda_create(
    window: WebviewWindow,
    input: CreateInput,
) -> Result<CreateOutcome, String> {
    crate::window_guard::only_hub(&window)?;
    if input.id.len() > 64 || input.token.len() > 128 || input.guests.len() > 40 {
        return Err("pedido inválido".into());
    }
    let proposal_id = input.id.clone();
    let outcome = criar::create(&GoogleCreator, &GATE, input, now_utc_ms()).await;
    if outcome.created.is_some() {
        dismiss_proposal_notice(window.app_handle(), &proposal_id);
        crate::google::notify_agenda_changed(window.app_handle());
        crate::prepared_actions::emit_changed(window.app_handle());
    }
    Ok(outcome)
}

// ── J4.4: o plano do dia ──────────────────────────────────────────────────────

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BlockView {
    pub task_id: String,
    pub title: String,
    pub start_ms: i64,
    pub end_ms: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LeftOut {
    pub id: String,
    pub title: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuietView {
    pub start_hour: i64,
    pub end_hour: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanView {
    /// `aaaa-mm-dd` do plano.
    pub date: String,
    pub token: String,
    pub window_start_ms: i64,
    pub window_end_ms: i64,
    pub blocks: Vec<BlockView>,
    pub left_out: Vec<LeftOut>,
    /// Quantos cartões "A fazer" existem (zero: nada a planejar).
    pub todo_count: usize,
    pub sources: Vec<SourceStatus>,
    /// Todas as fontes conectadas responderam: sem isso o plano não é gravado.
    pub complete: bool,
    pub quiet: QuietView,
}

fn date_text((y, m, d): (i64, i64, i64)) -> String {
    format!("{y:04}-{m:02}-{d:02}")
}

/// Propõe o plano do dia: hoje, ou amanhã quando o dia útil de hoje já acabou, ou a data pedida.
/// Só leitura: nada vai para a agenda. O dono ajusta e aceita em `agenda_plan_accept`.
#[tauri::command]
pub async fn agenda_plan(
    window: WebviewWindow,
    app: AppHandle,
    date: Option<String>,
) -> Result<PlanView, String> {
    crate::window_guard::only_hub(&window)?;
    let now = now_utc_ms();
    let day = match date.as_deref() {
        Some(text) => parse_date(text).ok_or("Data inválida.")?,
        None => {
            let today = plano::day_after(now, ZONE, 0);
            match plano::day_window(today, ZONE, QUIET) {
                // Menos de meia hora de dia útil: o plano é do dia seguinte.
                Some((_, close)) if close - now < 30 * 60_000 => plano::day_after(now, ZONE, 1),
                _ => today,
            }
        }
    };
    let date = date_text(day);
    let (from, to) = fontes::range_for("day", Some(&date), now, ZONE)?;
    let view = fontes::merge(fontes::read_all(sources(&app), from, to).await, from, to);
    let todo = crate::whatsapp::kanban::todo_cards();
    let tasks: Vec<PlanTask> = todo
        .iter()
        .take(12)
        .map(|(id, label)| PlanTask {
            id: id.clone(),
            title: format!("Responder: {label}"),
            minutes: plano::DEFAULT_MINUTES,
        })
        .collect();
    let plan = plano::plan_day(day, ZONE, now, &view.events, &tasks, QUIET);
    let token = gate().token_for(&criar::plan_key(&date));
    let titles = |id: &str| {
        tasks
            .iter()
            .find(|t| t.id == id)
            .map(|t| t.title.clone())
            .unwrap_or_default()
    };
    Ok(PlanView {
        date,
        token,
        window_start_ms: plan.window.0,
        window_end_ms: plan.window.1,
        blocks: plan
            .blocks
            .iter()
            .map(|b| BlockView {
                task_id: b.task_id.clone(),
                title: b.title.clone(),
                start_ms: b.start_ms,
                end_ms: b.end_ms,
            })
            .collect(),
        left_out: plan
            .left_out
            .iter()
            .map(|id| LeftOut {
                id: id.clone(),
                title: titles(id),
            })
            .collect(),
        todo_count: todo.len(),
        complete: complete(&view.sources),
        sources: view.sources,
        quiet: QuietView {
            start_hour: QUIET.start_hour,
            end_hour: QUIET.end_hour,
        },
    })
}

/// O clique em "Aceitar plano": cria um evento por bloco ajustado, depois de conferir de novo.
#[tauri::command]
pub async fn agenda_plan_accept(
    window: WebviewWindow,
    app: AppHandle,
    input: PlanAcceptInput,
) -> Result<PlanOutcome, String> {
    crate::window_guard::only_hub(&window)?;
    if input.token.len() > 128 || input.blocks.len() > plano::MAX_BLOCKS || input.date.len() > 10 {
        return Err("pedido inválido".into());
    }
    let day = parse_date(input.date.trim()).ok_or("Data inválida.")?;
    let now = now_utc_ms();
    let (from, to) = fontes::range_for("day", Some(&date_text(day)), now, ZONE)?;
    let view = fontes::merge(fontes::read_all(sources(&app), from, to).await, from, to);
    let events: Vec<AgendaEvent> = view.events;
    let outcome = criar::accept_plan(
        &GoogleCreator,
        &GATE,
        input,
        &events,
        complete(&view.sources),
        now,
        QUIET,
    )
    .await;
    if outcome.created > 0 {
        crate::google::notify_agenda_changed(&app);
    }
    Ok(outcome)
}

#[cfg(test)]
mod tests {
    /// Só `criar.rs` chama o criador, e nenhum arquivo da agenda manda convite, e-mail ou mensagem.
    #[test]
    fn only_criar_calls_the_creator_and_nothing_logs_content() {
        let files = [
            ("extrai.rs", include_str!("extrai.rs")),
            ("fontes.rs", include_str!("fontes.rs")),
            ("plano.rs", include_str!("plano.rs")),
            ("proposta.rs", include_str!("proposta.rs")),
            ("mod.rs", include_str!("mod.rs")),
        ];
        // As chamadas que criam evento: montadas em pedaços para este teste não se achar.
        let create_calls = [
            [".cre", "ate("].concat(),
            ["create_proposed", "_event"].concat(),
            ["create_event_from", "_task"].concat(),
        ];
        for (name, text) in files {
            // Corta a seção de testes: o teste em si cita esses nomes.
            let code = text.split("#[cfg(test)]").next().unwrap();
            for call in &create_calls {
                let found = code
                    .lines()
                    .filter(|l| !l.trim_start().starts_with("//"))
                    .any(|l| l.contains(call.as_str()));
                // `mod.rs` só entrega o pedido a `criar::create`/`accept_plan`, sem chamar o criador direto.
                assert!(!found, "{name} chama {call}");
            }
            for line in code.lines().filter(|l| l.contains("log::line")) {
                assert!(
                    !line.contains("text") && !line.contains("title") && !line.contains("subject"),
                    "{name} registra conteúdo: {line}"
                );
            }
        }
        let criar = include_str!("criar.rs");
        for line in criar
            .split("#[cfg(test)]")
            .next()
            .unwrap()
            .lines()
            .filter(|l| l.contains("log::line"))
        {
            assert!(
                !line.contains("title") && !line.contains("summary") && !line.contains("text"),
                "criar.rs registra conteúdo: {line}"
            );
        }
    }

    #[test]
    fn agenda_join_allows_hub_and_island_windows_only() {
        assert_eq!(
            crate::window_guard::check_any_label(crate::HUB_LABEL, super::JOIN_WINDOWS),
            Ok(())
        );
        assert_eq!(
            crate::window_guard::check_any_label(crate::island::WINDOW_LABEL, super::JOIN_WINDOWS),
            Ok(())
        );
        for other in ["main", "chat", "popup", ""] {
            assert_eq!(
                crate::window_guard::check_any_label(other, super::JOIN_WINDOWS),
                Err("not from this window".to_string()),
                "{other}"
            );
        }
    }
}
