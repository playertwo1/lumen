// Os textos do resumo do dia (J9.1) e do aviso antes do compromisso (J9.4): funções puras, sem
// modelo e sem E/S. Vão para o chat "Mensagem para você mesmo" (só o próprio número do dono, pelo
// envio da J7), então ficam em português como as respostas de `chat_proprio`. O resumo leva só
// contagens; o contexto do compromisso leva trechos curtos das últimas mensagens.

use serde::{Deserialize, Serialize};

use super::pauta::{formatar_duracao_min, BlocoColado, ConflitoHorario};
use crate::proativo::estado::hash_id;
use crate::tasks::model::{local_parts_at, TODO_TIME_ZONE};
use crate::text_fold::fold_pt;

/// Quanto de uma frase de conversa vai ao aviso antes do compromisso.
const SNIPPET_CHARS: usize = 80;
const MAX_CHATS: usize = 2;
const MAX_MESSAGES: usize = 3;
const MAX_TASKS: usize = 3;
const MAX_MAILS: usize = 3;
const MAX_NOTES: usize = 3;
pub const MAX_AFTER_TODOS: usize = 6;
pub const MAX_WAITING_OTHER_ITEMS: usize = 5;
/// Limite diário de ações preparadas do resumo do dia para não poluir a fila "Esperando você".
pub const MAX_DAILY_BRIEFING_ACTIONS: usize = 4;

/// Um item aguardando resposta do outro no resumo do dia (WhatsApp ou e-mail pessoal).
/// Nunca vai para disco (fica só em memória ao montar o texto) e nunca leva corpo nem endereço cru.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WaitingOtherItem {
    /// Rótulo opaco da origem: `"WhatsApp"` ou `"E-mail"`.
    pub source: &'static str,
    /// Id opaco do destino (cartão da conversa ou `id_opaco` do e-mail), só em memória.
    pub target_id: String,
    /// Nome do contato ou destinatário.
    pub contact: String,
    /// Trecho curto do assunto (só em e-mail; vazio em WhatsApp).
    pub subject: String,
    /// Dias corridos desde a última mensagem enviada pelo dono.
    pub elapsed_days: i64,
}

/// Conversa do WhatsApp esperando sua resposta (só em memória para ações do resumo do dia).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WaitingReplyItem {
    /// Id opaco do cartão da conversa (`kanban::card_id`).
    pub chat_id: String,
    /// Nome do contato.
    pub contact: String,
}

/// Promessa em aberto (só em memória para contagem, pauta e ações do resumo do dia).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OpenPromiseItem {
    /// Id opaco da promessa.
    pub id: String,
    /// Id opaco do cartão da conversa (`kanban::card_id`).
    pub chat_id: String,
    /// Nome do contato (vazio se indisponível).
    pub contact: String,
    /// Data clara (`aaaa-mm-dd`), ou `None` quando ambígua/ausente.
    pub date: Option<String>,
    /// Motivo curto quando a data ficou em branco.
    pub why: Option<String>,
}

/// Candidatos em memória coletados no ciclo do resumo do dia para gerar ações determinísticas.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct DailyBriefingCandidates {
    pub waiting_replies: Vec<WaitingReplyItem>,
    pub open_promises: Vec<OpenPromiseItem>,
    pub waiting_other_items: Vec<WaitingOtherItem>,
    pub schedule_conflicts: Vec<ConflitoHorario>,
    pub schedule_back_to_back: Vec<BlocoColado>,
    pub meeting_minutes_today: u32,
    pub tasks_active_today: usize,
    pub day_overloaded: bool,
}

/// Parte GitHub / quadro técnico do resumo (MC10): somente leitura, sem IA. Só aparece na tela; não
/// entra no texto do resumo que pode ir ao WhatsApp.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct McResumoCounts {
    pub pausado: bool,
    pub lido_em_ms: Option<i64>,
    pub repos_lidos: usize,
    pub prs_abertas: Option<usize>,
    /// A leitura veio cheia: `prs_abertas` é o mínimo, não o total.
    pub abertas_parcial: bool,
    pub prs_fechadas: Option<usize>,
    pub prs_integradas: Option<usize>,
    pub ci_falho: Option<usize>,
    pub conflitos: Option<usize>,
    pub revisao_pendente: Option<usize>,
    pub mudancas_pedidas: Option<usize>,
    pub tarefas_total: Option<usize>,
    pub tarefas_concluidas: Option<usize>,
    pub tarefas_bloqueadas: Option<usize>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub sugestoes: Vec<String>,
}

/// As contagens do resumo. `None` é "essa fonte não respondeu" (nunca vira zero).
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Counts {
    pub waiting: Option<usize>,
    pub waiting_other: Option<usize>,
    pub email_waiting_other: Option<usize>,
    /// Promessas em aberto (Open ou Reminded), excluindo conversas silenciadas.
    pub open_promises: Option<usize>,
    /// Itens aguardando resposta (WhatsApp e e-mail pessoal) só em memória para o texto do resumo.
    #[serde(skip)]
    pub waiting_other_items: Vec<WaitingOtherItem>,
    pub tasks_today: Option<usize>,
    pub events_today: Option<usize>,
    pub mail_unread: Option<usize>,
    pub orbit_open: Option<usize>,
    pub claude_pct: Option<f64>,
    pub codex_pct: Option<f64>,
    pub ci_total: usize,
    pub ci_failed: usize,
    pub ci_unknown: usize,
    pub builds_ok: u32,
    pub builds_failed: u32,
    pub schedule_conflicts: usize,
    pub schedule_back_to_back: usize,
    pub meeting_minutes_today: u32,
    pub day_overloaded: bool,
}

fn count(label: &str, n: Option<usize>) -> String {
    match n {
        Some(n) => format!("- {label}: {n}"),
        None => format!("- {label}: sem leitura"),
    }
}

fn pct(p: Option<f64>) -> String {
    p.map_or_else(
        || "sem leitura".to_string(),
        |p| format!("{}%", p.round() as i64),
    )
}

fn elapsed_days_label(days: i64) -> String {
    let d = days.max(1);
    if d == 1 {
        "há 1 dia".to_string()
    } else {
        format!("há {d} dias")
    }
}

/// O resumo do dia, com contagens, frases fixas e linhas curtas de quem ainda não respondeu.
pub fn summary_text(c: &Counts) -> String {
    let mut lines = vec![
        "Resumo do dia".to_string(),
        count("Conversas esperando resposta", c.waiting),
        count("Conversas esperando resposta do outro", c.waiting_other),
        count("E-mails pessoais esperando resposta", c.email_waiting_other),
        count("Tarefas que vencem hoje", c.tasks_today),
        count("Compromissos hoje", c.events_today),
        count("E-mails não lidos", c.mail_unread),
        count("Pendências do Orbit", c.orbit_open),
        format!(
            "- Cota restante: Claude {}, ChatGPT {}",
            pct(c.claude_pct),
            pct(c.codex_pct)
        ),
    ];
    if let Some(n) = c.open_promises.filter(|&n| n > 0) {
        lines.push(format!("- Promessas em aberto: {n}"));
    }
    if c.events_today.is_some() && c.tasks_today.is_some() {
        if c.schedule_conflicts == 1 {
            lines.push("- Conflito de agenda: 1 sobreposição de horários hoje.".to_string());
        } else if c.schedule_conflicts > 1 {
            lines.push(format!(
                "- Conflito de agenda: {} sobreposições de horários hoje.",
                c.schedule_conflicts
            ));
        }
        if c.schedule_back_to_back == 1 {
            lines.push("- Agenda colada: 1 bloco seguido sem pausa (menos de 5 min).".to_string());
        } else if c.schedule_back_to_back > 1 {
            lines.push(format!(
                "- Agenda colada: {} blocos seguidos sem pausa (menos de 5 min).",
                c.schedule_back_to_back
            ));
        }
        if c.day_overloaded {
            let duracao = super::pauta::formatar_duracao_min(c.meeting_minutes_today);
            let tarefas = c.tasks_today.unwrap_or(0);
            let rotulo_tarefas = if tarefas == 1 { "tarefa" } else { "tarefas" };
            if c.meeting_minutes_today > 0 && tarefas > 0 {
                lines.push(format!(
                    "- Dia pesado: {duracao} em reuniões e {tarefas} {rotulo_tarefas} hoje."
                ));
            } else if c.meeting_minutes_today > 0 {
                lines.push(format!("- Dia pesado: {duracao} em reuniões hoje."));
            } else {
                lines.push(format!(
                    "- Dia pesado: {tarefas} {rotulo_tarefas} acumuladas para hoje."
                ));
            }
        }
    }
    if !c.waiting_other_items.is_empty() {
        lines.push("Aguardando resposta:".to_string());
        for item in c.waiting_other_items.iter().take(MAX_WAITING_OTHER_ITEMS) {
            let contact = short(&item.contact, 40);
            let subject = short(&item.subject, SNIPPET_CHARS);
            let elapsed = elapsed_days_label(item.elapsed_days);
            let detail = match (contact.is_empty(), subject.is_empty()) {
                (false, false) => format!("{contact} · {subject}"),
                (false, true) => contact,
                (true, false) => subject,
                (true, true) => "Sem identificação".to_string(),
            };
            lines.push(format!("- [{}] {} ({})", item.source, detail, elapsed));
        }
    }
    if c.ci_total > 0 {
        lines.push(format!(
            "- CI: {} com falha e {} sem leitura, de {} repositórios vigiados",
            c.ci_failed, c.ci_unknown, c.ci_total
        ));
    }
    if c.builds_ok + c.builds_failed > 0 {
        lines.push(format!(
            "- Builds e testes locais (vistos pelos hooks): {} passaram, {} falharam",
            c.builds_ok, c.builds_failed
        ));
    }
    lines.join("\n")
}

/// Rótulo humano (sem snake_case) para um evento de PR.
pub(crate) fn pr_event_label(estado: &str) -> &'static str {
    match estado {
        "ci_falhou" => "verificação falhou",
        "conflito" => "conflito de código",
        "mudancas_pedidas" => "mudanças pedidas",
        "revisao_pendente" => "revisão pendente",
        "integrada" => "integrada",
        "fechada_sem_merge" => "fechada sem merge",
        _ => "mudança de estado",
    }
}

/// Uma linha do aviso dos vigias. O CI leva o repositório, o commit curto e o workflow (nada de
/// código ou log); os outros são frases fixas.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum AlertLine {
    Message,
    GroupKeyword,
    Mail,
    Ci {
        repo: String,
        sha: String,
        workflow: String,
    },
    Task,
    Quota,
    Radar {
        tema: String,
        source_url: Option<String>,
        excerpt: Option<String>,
    },
    RadarAgrupado {
        tema: String,
        original: String,
        links: Vec<String>,
        data_ms: i64,
        divergencias: Vec<String>,
    },
    PrEvent {
        repo: String,
        pr_number: i64,
        sha: String,
        estado: String,
        prioridade: &'static str,
        origem: &'static str,
        idade_ms: i64,
        acao_sugerida: &'static str,
        url: String,
    },
    Disabled,
}

fn radar_source_label(url: &str) -> Option<String> {
    let trimmed = url.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(alvo) = crate::web::autorizacao::analisar_url(trimmed) {
        let host = short(&alvo.host, 80);
        if !host.is_empty() {
            return Some(host);
        }
    }
    let clean = crate::mochi::sanitize::sanitize_external_text(trimmed, 80);
    (!clean.is_empty()).then_some(clean)
}

pub(crate) fn format_radar_data(data_ms: i64) -> String {
    let (y, m, d, h, min) = local_parts_at(data_ms, TODO_TIME_ZONE);
    format!("{d:02}/{m:02}/{y:04} {h:02}:{min:02}")
}

pub(crate) fn radar_agrupado_resumo(
    tema: &str,
    original: &str,
    links: &[String],
    data_ms: i64,
    divergencias: &[String],
) -> String {
    let tema_s = short(tema, 80);
    let orig_s = crate::mochi::sanitize::sanitize_external_text(original, 160);
    let data_s = format_radar_data(data_ms);
    let links_s: Vec<String> = links
        .iter()
        .map(|l| crate::mochi::sanitize::sanitize_external_text(l, 160))
        .filter(|l| !l.is_empty())
        .collect();
    let divs_s: Vec<String> = divergencias
        .iter()
        .map(|d| crate::mochi::sanitize::sanitize_external_text(d, 140))
        .filter(|d| !d.is_empty())
        .collect();
    let mut partes = Vec::new();
    if !orig_s.is_empty() {
        partes.push(format!("Fonte original: {orig_s} ({data_s})"));
    } else {
        partes.push(format!("Data: {data_s}"));
    }
    if !links_s.is_empty() {
        partes.push(format!("Links: {}", links_s.join(", ")));
    }
    if !divs_s.is_empty() {
        partes.push(format!("Divergência: {}", divs_s.join("; ")));
    }
    if !tema_s.is_empty() {
        partes.push(format!("Por que interessa: {tema_s}"));
    }
    partes.join("\n  ")
}

pub fn alerts_text(lines: &[AlertLine]) -> String {
    let mut out = String::from("Vigias");
    for line in lines {
        out.push_str(
            "
- ",
        );
        match line {
            AlertLine::Message => out.push_str("Mensagem nova de uma pessoa vigiada."),
            AlertLine::GroupKeyword => out.push_str("Palavra-chave detectada em um grupo vigiado."),
            AlertLine::Mail => out.push_str("E-mail novo de um remetente vigiado."),
            AlertLine::Ci {
                repo,
                sha,
                workflow,
            } => {
                out.push_str(&format!("O CI falhou em {}", short(repo, 100)));
                if !sha.is_empty() {
                    out.push_str(&format!(" (commit {sha}"));
                    if !workflow.is_empty() {
                        out.push_str(&format!(", workflow {}", short(workflow, 80)));
                    }
                    out.push(')');
                }
                out.push('.');
            }
            AlertLine::Task => out.push_str("Há tarefa que vence hoje."),
            AlertLine::Quota => out.push_str("A cota está abaixo de 20%."),
            AlertLine::Radar {
                tema,
                source_url,
                excerpt,
            } => {
                let tema_s = short(tema, 80);
                let src_s = source_url.as_deref().and_then(radar_source_label);
                let excerpt_s = excerpt
                    .as_deref()
                    .map(|e| crate::mochi::sanitize::sanitize_external_text(e, 160))
                    .filter(|s| !s.is_empty());

                if tema_s.is_empty() {
                    out.push_str("O radar detectou mudança em uma fonte permitida");
                } else {
                    out.push_str(&format!("O radar detectou mudança em {tema_s}"));
                }
                if let Some(src) = src_s {
                    out.push_str(&format!(" ({src})"));
                }
                if let Some(ex) = excerpt_s {
                    out.push_str(&format!(": {ex}"));
                }
                if !out.ends_with(['.', '!', '?']) {
                    out.push('.');
                }
                if !tema_s.is_empty() {
                    out.push_str(&format!("\n  Por que interessa: {tema_s}"));
                }
            }
            AlertLine::RadarAgrupado {
                tema,
                original,
                links,
                data_ms,
                divergencias,
            } => {
                let tema_s = short(tema, 80);
                let n = links.len().max(1);
                if tema_s.is_empty() {
                    out.push_str(&format!("O radar detectou mudança em {n} fontes:"));
                } else {
                    out.push_str(&format!(
                        "O radar detectou mudança em {tema_s} ({n} fontes):"
                    ));
                }
                let detalhes = radar_agrupado_resumo(tema, original, links, *data_ms, divergencias);
                if !detalhes.is_empty() {
                    out.push_str("\n  ");
                    out.push_str(&detalhes);
                }
            }
            AlertLine::PrEvent {
                repo,
                pr_number,
                estado,
                acao_sugerida,
                ..
            } => {
                out.push_str(&format!(
                    "PR #{pr_number} em {}: {}. {acao_sugerida}",
                    short(repo, 100),
                    pr_event_label(estado)
                ));
            }
            AlertLine::Disabled => {
                out.push_str("Um vigia foi desligado depois de 10 falhas seguidas.")
            }
        }
    }
    out
}

/// Uma conversa ligada ao compromisso, com as últimas mensagens (mais antiga primeiro).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ChatCtx {
    pub name: String,
    pub last: Vec<(bool, String)>,
    pub waiting: bool,
}

/// Um e-mail pessoal ligado ao compromisso (só remetente e assunto; nunca o corpo).
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MailCtx {
    pub sender: String,
    pub subject: String,
}

/// Uma nota do Anotador ligada ao compromisso (só título, resumo curto e contagem de pendências).
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteCtx {
    pub title: String,
    pub summary: Option<String>,
    pub open_todos: usize,
}

/// Uma promessa em aberto ligada ao compromisso (só metadados estruturais; nunca texto cru).
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PromiseCtx {
    pub channel: String,
    pub date: Option<String>,
    pub status: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Context {
    pub event_key: String,
    pub title: String,
    pub minutes: i64,
    pub chats: Vec<ChatCtx>,
    pub tasks: Vec<String>,
    pub mails: Vec<MailCtx>,
    pub notes: Vec<NoteCtx>,
    pub promises: Vec<PromiseCtx>,
    pub memoria_bloco: Option<String>,
}

/// Pendência aberta de uma nota pronta correlacionada a uma reunião encerrada.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AfterTodo {
    pub note_id: String,
    pub todo_id: String,
    pub note_title: String,
    pub text: String,
    pub owner: Option<String>,
    pub due: Option<String>,
}

/// Contexto determinístico em memória para acompanhamento pós-reunião (nunca vai a disco/log).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct AfterContext {
    pub event_key: String,
    pub title: String,
    pub chats: Vec<ChatCtx>,
    pub mails: Vec<MailCtx>,
    pub todos: Vec<AfterTodo>,
    pub promises: Vec<PromiseCtx>,
}

const STOP: &[&str] = &[
    "com", "para", "reuniao", "call", "meet", "meeting", "entre", "sobre", "the", "and", "with",
    "chamada", "cafe", "almoco", "visita",
];

pub fn words(text: &str) -> Vec<String> {
    fold_pt(text)
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| w.chars().count() >= 3 && !STOP.contains(w))
        .map(str::to_string)
        .collect()
}

/// As palavras do nome que aparecem no título (a pessoa do compromisso). Vazio: não é dela.
pub fn shared_words(title: &str, name: &str) -> Vec<String> {
    let title = words(title);
    words(name)
        .into_iter()
        .filter(|w| title.contains(w))
        .collect()
}

fn snippet(text: &str) -> String {
    text.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(SNIPPET_CHARS)
        .collect()
}

fn short(text: &str, max: usize) -> String {
    text.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(max)
        .collect()
}

/// "Em 30 min: título", com as últimas conversas com a pessoa, as tarefas e as promessas ligadas.
pub fn before_text(c: &Context) -> String {
    let mut out = format!(
        "Em {} min: {}.",
        c.minutes.max(1),
        short(&c.title, SNIPPET_CHARS)
    );
    let mut any = false;
    for chat in c.chats.iter().take(MAX_CHATS) {
        any = true;
        let name = short(&chat.name, 40);
        out.push_str(&format!(
            "\nÚltimas mensagens com {name}{}:",
            if chat.waiting {
                " (espera resposta sua)"
            } else {
                ""
            }
        ));
        let skip = chat.last.len().saturating_sub(MAX_MESSAGES);
        for (from_me, text) in chat.last.iter().skip(skip) {
            out.push_str(&format!(
                "\n- {}: {}",
                if *from_me { "Você" } else { name.as_str() },
                snippet(text)
            ));
        }
    }
    if !c.tasks.is_empty() {
        any = true;
        out.push_str("\nTarefas ligadas:");
        for t in c.tasks.iter().take(MAX_TASKS) {
            out.push_str(&format!("\n- {}", short(t, SNIPPET_CHARS)));
        }
    }
    if !c.mails.is_empty() {
        any = true;
        out.push_str("\nE-mails relacionados:");
        for m in c.mails.iter().take(MAX_MAILS) {
            out.push_str(&format!(
                "\n- {} · {}",
                short(&m.sender, 40),
                short(&m.subject, SNIPPET_CHARS)
            ));
        }
    }
    if !c.notes.is_empty() {
        any = true;
        out.push_str("\nNotas relacionadas:");
        for n in c.notes.iter().take(MAX_NOTES) {
            let title = short(&n.title, 60);
            let title = if title.is_empty() {
                "Nota sem título".to_string()
            } else {
                title
            };
            out.push_str(&format!("\n- {title}"));
            if let Some(summary) = n
                .summary
                .as_deref()
                .map(|s| short(s, SNIPPET_CHARS))
                .filter(|s| !s.is_empty())
            {
                out.push_str(&format!(" — {summary}"));
            }
            if n.open_todos == 1 {
                out.push_str(" (1 pendência aberta)");
            } else if n.open_todos > 1 {
                out.push_str(&format!(" ({} pendências abertas)", n.open_todos));
            }
        }
    }
    if !c.promises.is_empty() {
        any = true;
        out.push_str(&format!(
            "\nPromessas em aberto com essa pessoa ({}):",
            c.promises.len()
        ));
        for p in c.promises.iter().take(MAX_TASKS) {
            let channel = if p.channel == "email" {
                "E-mail"
            } else {
                "WhatsApp"
            };
            let date_part = match p.date.as_deref() {
                Some(d) if !d.is_empty() => format!(" · prazo {d}"),
                _ => String::new(),
            };
            let status_part = if p.status == "reminded" {
                " (já cobrada)"
            } else {
                ""
            };
            out.push_str(&format!("\n- {channel}{date_part}{status_part}"));
        }
    }
    if let Some(bloco) = c
        .memoria_bloco
        .as_deref()
        .map(str::trim)
        .filter(|b| !b.is_empty())
    {
        any = true;
        out.push('\n');
        out.push_str(bloco);
    }
    if !any {
        out.push_str("\nNão achei conversa, tarefa ou promessa ligada.");
    }
    out
}

#[allow(clippy::too_many_arguments)]
fn push_radar_prepared_actions(
    out: &mut Vec<crate::prepared_actions::PreparedActionSpec>,
    at_ms: i64,
    idx: usize,
    tema: &str,
    primary_url: Option<&str>,
    base_context: String,
    termos_privados: &[String],
    policy_target: Option<String>,
) {
    use crate::prepared_actions::{
        ActionSource, DraftQuotaState, PreparedActionKind, PreparedActionSpec, PreparedPayload,
        TaskDraftPayload,
    };

    let tema_s = short(tema, 80);
    let src_label = primary_url.and_then(radar_source_label);
    let consulta = (!tema_s.is_empty())
        .then(|| crate::web::radar::montar_consulta(&tema_s, termos_privados).ok())
        .flatten();
    let card_title = if tema_s.is_empty() {
        "Revisar mudança detectada pelo radar".to_string()
    } else {
        format!("Revisar mudança no radar: {tema_s}")
    };
    let task_title = match &consulta {
        Some(c) => format!("Pesquisar: {c}"),
        None => card_title.clone(),
    };
    let task_context = match &consulta {
        Some(c) => format!("{base_context} · Pesquisar: {c}"),
        None => base_context.clone(),
    };
    out.push(PreparedActionSpec {
        idempotency_key: format!("vigia:radar:task:{at_ms}:{idx}"),
        source: ActionSource::Watcher,
        kind: PreparedActionKind::CreateTaskProposal,
        title: card_title,
        context: task_context,
        action_label: "Criar tarefa de revisão".to_string(),
        quota_state: DraftQuotaState::Deterministic,
        ttl_ms: None,
        payload: PreparedPayload::CreateTaskProposal {
            task: TaskDraftPayload {
                title: task_title,
                due_date: None,
                date_note: Some("Sem prazo definido — escolha a data ao confirmar.".to_string()),
                note_id: None,
                todo_id: None,
            },
        },
        policy_target: policy_target.clone(),
    });
    if let Some(url) = primary_url
        .and_then(|u| crate::web::autorizacao::analisar_url(u).ok())
        .map(|a| a.url)
    {
        let inspect_title = if !tema_s.is_empty() {
            format!("Abrir fonte do radar: {tema_s}")
        } else if let Some(src) = &src_label {
            format!("Abrir fonte do radar: {src}")
        } else {
            "Abrir fonte permitida do radar".to_string()
        };
        out.push(PreparedActionSpec {
            idempotency_key: format!("vigia:radar:source:{at_ms}:{idx}"),
            source: ActionSource::Watcher,
            kind: PreparedActionKind::InspectTarget,
            title: inspect_title,
            context: base_context,
            action_label: "Abrir fonte permitida".to_string(),
            quota_state: DraftQuotaState::Deterministic,
            ttl_ms: None,
            payload: PreparedPayload::InspectTarget {
                target: url,
                route: "external_url".to_string(),
            },
            policy_target,
        });
    }
}

/// Constrói ações preparadas 100 % determinísticas (zero chamadas ao modelo) para alertas dos vigias.
#[allow(dead_code)]
pub fn prepared_actions_for_alerts(
    lines: &[AlertLine],
    at_ms: i64,
) -> Vec<crate::prepared_actions::PreparedActionSpec> {
    let untargeted: Vec<(Option<&str>, &AlertLine)> =
        lines.iter().map(|line| (None, line)).collect();
    prepared_actions_for_alert_targets(&untargeted, at_ms, &[])
}

/// Constrói ações preparadas para alertas dos vigias preservando o id do vigia como `policy_target`
/// canônico (`tg-<16hex>`), mantendo `idempotency_key` exclusivo para deduplicação de cartões.
pub fn prepared_actions_for_alerts_with_targets(
    lines: &[(Option<String>, AlertLine)],
    at_ms: i64,
) -> Vec<crate::prepared_actions::PreparedActionSpec> {
    let borrowed: Vec<(Option<&str>, &AlertLine)> = lines
        .iter()
        .map(|(watcher_id, line)| (watcher_id.as_deref(), line))
        .collect();
    prepared_actions_for_alert_targets(&borrowed, at_ms, &[])
}

/// `termos_privados` ficam fora da consulta de pesquisa sugerida (`web::radar::montar_consulta`).
fn prepared_actions_for_alert_targets(
    lines: &[(Option<&str>, &AlertLine)],
    at_ms: i64,
    termos_privados: &[String],
) -> Vec<crate::prepared_actions::PreparedActionSpec> {
    use crate::prepared_actions::{
        ActionSource, DraftQuotaState, PreparedActionKind, PreparedActionSpec, PreparedPayload,
        TaskDraftPayload,
    };
    let mut out = Vec::new();
    for (idx, (watcher_id, line)) in lines.iter().enumerate() {
        let policy_target =
            (*watcher_id).and_then(|id| crate::proativo::politica::opaque_target(Some(id)));
        match line {
            AlertLine::Ci {
                repo,
                sha,
                workflow,
            } => {
                let repo_s = short(repo, 100);
                let wf_s = short(workflow, 80);
                let detail = if sha.is_empty() {
                    format!("O CI falhou em {repo_s}.")
                } else if wf_s.is_empty() {
                    format!("O CI falhou em {repo_s} (commit {sha}).")
                } else {
                    format!("O CI falhou em {repo_s} (commit {sha}, workflow {wf_s}).")
                };
                out.push(PreparedActionSpec {
                    idempotency_key: format!("vigia:ci:{repo_s}:{sha}:{wf_s}"),
                    source: ActionSource::Watcher,
                    kind: PreparedActionKind::InspectTarget,
                    title: format!("Falha de CI em {repo_s}"),
                    context: detail.clone(),
                    action_label: "Ver falha no vigia".to_string(),
                    quota_state: DraftQuotaState::Deterministic,
                    ttl_ms: None,
                    payload: PreparedPayload::InspectTarget {
                        target: repo_s.clone(),
                        route: "vigia".to_string(),
                    },
                    policy_target: policy_target.clone(),
                });
                out.push(PreparedActionSpec {
                    idempotency_key: format!("vigia:ci-task:{repo_s}:{sha}"),
                    source: ActionSource::Watcher,
                    kind: PreparedActionKind::CreateTaskProposal,
                    title: format!("Corrigir CI em {repo_s}"),
                    context: detail,
                    action_label: "Criar tarefa".to_string(),
                    quota_state: DraftQuotaState::Deterministic,
                    ttl_ms: None,
                    payload: PreparedPayload::CreateTaskProposal {
                        task: TaskDraftPayload {
                            title: format!("Corrigir falha de CI em {repo_s}"),
                            due_date: None,
                            date_note: Some("sem_data".to_string()),
                            note_id: None,
                            todo_id: None,
                        },
                    },
                    policy_target: policy_target.clone(),
                });
            }
            AlertLine::Message => {
                out.push(PreparedActionSpec {
                    idempotency_key: format!("vigia:msg:{at_ms}:{idx}"),
                    source: ActionSource::Watcher,
                    kind: PreparedActionKind::InspectTarget,
                    title: "Mensagem nova de pessoa vigiada".to_string(),
                    context: "Abra o quadro para revisar o rascunho antes de aprovar.".to_string(),
                    action_label: "Abrir conversas".to_string(),
                    quota_state: DraftQuotaState::Deterministic,
                    ttl_ms: None,
                    payload: PreparedPayload::InspectTarget {
                        target: "whatsapp".to_string(),
                        route: "kanban".to_string(),
                    },
                    policy_target: policy_target.clone(),
                });
            }
            AlertLine::GroupKeyword => {
                out.push(PreparedActionSpec {
                    idempotency_key: format!("vigia:groupkw:{at_ms}:{idx}"),
                    source: ActionSource::Watcher,
                    kind: PreparedActionKind::InspectTarget,
                    title: "Palavra-chave em grupo vigiado".to_string(),
                    context: "Abra o quadro para verificar o grupo vigiado.".to_string(),
                    action_label: "Abrir conversas".to_string(),
                    quota_state: DraftQuotaState::Deterministic,
                    ttl_ms: None,
                    payload: PreparedPayload::InspectTarget {
                        target: "whatsapp".to_string(),
                        route: "kanban".to_string(),
                    },
                    policy_target: policy_target.clone(),
                });
            }
            AlertLine::Mail => {
                out.push(PreparedActionSpec {
                    idempotency_key: format!("vigia:mail:{at_ms}:{idx}"),
                    source: ActionSource::Watcher,
                    kind: PreparedActionKind::InspectTarget,
                    title: "E-mail novo de remetente vigiado".to_string(),
                    context: "Confira o cartão de e-mail pessoal no quadro.".to_string(),
                    action_label: "Abrir e-mails".to_string(),
                    quota_state: DraftQuotaState::Deterministic,
                    ttl_ms: None,
                    payload: PreparedPayload::InspectTarget {
                        target: "email".to_string(),
                        route: "kanban".to_string(),
                    },
                    policy_target: policy_target.clone(),
                });
            }
            AlertLine::Task => {
                out.push(PreparedActionSpec {
                    idempotency_key: format!("vigia:task:{at_ms}:{idx}"),
                    source: ActionSource::Watcher,
                    kind: PreparedActionKind::InspectTarget,
                    title: "Há tarefa que vence hoje".to_string(),
                    context: "Revise os prazos de hoje em Tarefas.".to_string(),
                    action_label: "Ver tarefas".to_string(),
                    quota_state: DraftQuotaState::Deterministic,
                    ttl_ms: None,
                    payload: PreparedPayload::InspectTarget {
                        target: "tasks".to_string(),
                        route: "tasks".to_string(),
                    },
                    policy_target: policy_target.clone(),
                });
            }
            AlertLine::Quota => {
                out.push(PreparedActionSpec {
                    idempotency_key: format!("vigia:quota:{at_ms}"),
                    source: ActionSource::Watcher,
                    kind: PreparedActionKind::InspectTarget,
                    title: "Cota de IA abaixo de 20%".to_string(),
                    context: "Abaixo de 10%, o Lumen pausa rascunhos por IA automaticamente."
                        .to_string(),
                    action_label: "Ver cotas".to_string(),
                    quota_state: DraftQuotaState::Deterministic,
                    ttl_ms: None,
                    payload: PreparedPayload::InspectTarget {
                        target: "quota".to_string(),
                        route: "vigia".to_string(),
                    },
                    policy_target: policy_target.clone(),
                });
            }
            AlertLine::Radar {
                tema,
                source_url,
                excerpt,
            } => {
                let tema_s = short(tema, 80);
                let src_label = source_url.as_deref().and_then(radar_source_label);
                let max_ex = if !tema_s.is_empty()
                    && crate::web::radar::montar_consulta(&tema_s, termos_privados).is_ok()
                {
                    110
                } else {
                    180
                };
                let excerpt_s = excerpt
                    .as_deref()
                    .map(|e| crate::mochi::sanitize::sanitize_external_text(e, max_ex))
                    .filter(|s| !s.is_empty());
                let base_context = match (&src_label, &excerpt_s) {
                    (Some(src), Some(ex)) => format!("Fonte: {src} — {ex}"),
                    (None, Some(ex)) => format!("Mudança detectada: {ex}"),
                    (Some(src), None) => format!("Mudança detectada na fonte permitida {src}."),
                    (None, None) => "Mudança detectada na fonte permitida do radar.".to_string(),
                };
                push_radar_prepared_actions(
                    &mut out,
                    at_ms,
                    idx,
                    tema,
                    source_url.as_deref(),
                    base_context,
                    termos_privados,
                    policy_target.clone(),
                );
            }
            AlertLine::RadarAgrupado {
                tema,
                original,
                links,
                data_ms,
                divergencias,
            } => {
                let orig_label = radar_source_label(original).unwrap_or_else(|| {
                    crate::mochi::sanitize::sanitize_external_text(original, 80)
                });
                let data_s = format_radar_data(*data_ms);
                let n = links.len().max(1);
                let div_s = divergencias
                    .first()
                    .map(|d| crate::mochi::sanitize::sanitize_external_text(d, 80))
                    .filter(|d| !d.is_empty());
                let base_context = match (orig_label.is_empty(), div_s) {
                    (false, Some(div)) => {
                        format!(
                            "{n} fontes · Original: {orig_label} ({data_s}) · Divergência: {div}"
                        )
                    }
                    (false, None) => format!("{n} fontes · Original: {orig_label} ({data_s})"),
                    (true, Some(div)) => format!("{n} fontes ({data_s}) · Divergência: {div}"),
                    (true, None) => format!("{n} fontes ({data_s})"),
                };
                push_radar_prepared_actions(
                    &mut out,
                    at_ms,
                    idx,
                    tema,
                    (!original.trim().is_empty()).then_some(original.as_str()),
                    base_context,
                    termos_privados,
                    policy_target.clone(),
                );
            }
            AlertLine::PrEvent {
                repo,
                pr_number,
                sha,
                estado,
                acao_sugerida,
                url,
                ..
            } => {
                let repo_s = short(repo, 100);
                let dedup_key = super::chave_evento_pr(
                    &repo_s,
                    *pr_number,
                    if sha.is_empty() {
                        None
                    } else {
                        Some(sha.as_str())
                    },
                    estado,
                );
                let label = pr_event_label(estado);
                let context = format!("Origem: GitHub · {repo_s}. {acao_sugerida}");
                let target = if !url.trim().is_empty() {
                    url.clone()
                } else {
                    repo_s.clone()
                };
                out.push(PreparedActionSpec {
                    idempotency_key: dedup_key,
                    source: ActionSource::Watcher,
                    kind: PreparedActionKind::InspectTarget,
                    title: if *pr_number > 0 {
                        format!("PR #{pr_number} em {repo_s}: {label}")
                    } else {
                        format!("PRs em {repo_s}: {label}")
                    },
                    context,
                    action_label: "Abrir PR".to_string(),
                    quota_state: DraftQuotaState::Deterministic,
                    ttl_ms: None,
                    payload: PreparedPayload::InspectTarget {
                        target,
                        route: if !url.trim().is_empty() {
                            "external_url".to_string()
                        } else {
                            "vigia".to_string()
                        },
                    },
                    policy_target: policy_target.clone(),
                });
            }
            AlertLine::Disabled => {
                out.push(PreparedActionSpec {
                    idempotency_key: format!("vigia:disabled:{at_ms}:{idx}"),
                    source: ActionSource::Watcher,
                    kind: PreparedActionKind::InspectTarget,
                    title: "Um vigia foi desligado após 10 falhas".to_string(),
                    context: "Confira a conexão da fonte em Resumo e vigias.".to_string(),
                    action_label: "Revisar vigias".to_string(),
                    quota_state: DraftQuotaState::Deterministic,
                    ttl_ms: None,
                    payload: PreparedPayload::InspectTarget {
                        target: "vigia".to_string(),
                        route: "vigia".to_string(),
                    },
                    policy_target: policy_target.clone(),
                });
            }
        }
    }
    out
}

/// Constrói ações preparadas 100 % determinísticas (L-DU10 e L-DU11, zero LLM) para o resumo
/// antes de uma reunião: responder/cobrar conversa ligada, abrir rascunho de e-mail ligado ou
/// criar tarefa de acompanhamento para promessas/pauta. Suprime o fallback genérico
/// `Follow-up: {title_short}` quando o acompanhamento pós-reunião (`after_on`) está ligado,
/// evitando duplicar uma tarefa genérica antes e depois da mesma reunião.
pub fn prepared_actions_for_before_with_after(
    c: &Context,
    chat_ids: &[String],
    mail_card_ids: &[String],
    after_on: bool,
) -> Vec<crate::prepared_actions::PreparedActionSpec> {
    use crate::prepared_actions::{
        ActionSource, DraftQuotaState, PreparedActionKind, PreparedActionSpec, PreparedPayload,
        TaskDraftPayload, DRAFT_TTL_MS,
    };
    let mut out = Vec::new();
    let title_short = short(&c.title, SNIPPET_CHARS);
    let event_key = if c.event_key.trim().is_empty() {
        title_short.clone()
    } else {
        c.event_key.trim().to_string()
    };
    let mins = c.minutes.max(1);

    for (idx, chat) in c.chats.iter().take(MAX_CHATS).enumerate() {
        let Some(chat_id) = chat_ids.get(idx).filter(|id| !id.is_empty()) else {
            continue;
        };
        let name = short(&chat.name, 40);
        if chat.waiting {
            out.push(PreparedActionSpec {
                idempotency_key: format!("before:{event_key}:wa-reply:{title_short}:{chat_id}"),
                source: ActionSource::PreMeeting,
                kind: PreparedActionKind::WhatsAppApprovalDraft,
                title: format!("Antes de {title_short} ({mins} min)"),
                context: format!("{name} espera sua resposta antes da reunião."),
                action_label: "Preparar resposta".to_string(),
                quota_state: DraftQuotaState::Deterministic,
                ttl_ms: Some(DRAFT_TTL_MS),
                payload: PreparedPayload::WhatsAppApprovalDraft {
                    chat_id: chat_id.clone(),
                    contact: name.clone(),
                    draft: format!(
                        "Olá, {name}! Vi sua mensagem — podemos alinhar isso agora em \"{title_short}\"."
                    ),
                    promise_id: None,
                },
                policy_target: None,
            });
        } else {
            // L-DU10: quando o dono falou por último, prepara rascunho de cobrança ("Cobrar").
            out.push(PreparedActionSpec {
                idempotency_key: format!("before:{event_key}:wa-cobrar:{title_short}:{chat_id}"),
                source: ActionSource::PreMeeting,
                kind: PreparedActionKind::FollowUpDraft,
                title: format!("Cobrar {name} antes de {title_short}"),
                context: format!("Reunião em {mins} min — conversa sem retorno recente."),
                action_label: "Cobrar".to_string(),
                quota_state: DraftQuotaState::Deterministic,
                ttl_ms: Some(DRAFT_TTL_MS),
                payload: PreparedPayload::FollowUpDraft {
                    chat_id: Some(chat_id.clone()),
                    mail_card_id: None,
                    contact: name.clone(),
                    draft: format!(
                        "Olá, {name}! Tudo certo para \"{title_short}\" daqui a pouco? Queria confirmar se conseguiu ver minha última mensagem."
                    ),
                },
                policy_target: None,
            });
        }
    }

    for (idx, mail) in c.mails.iter().take(MAX_MAILS).enumerate() {
        let Some(mail_id) = mail_card_ids.get(idx).filter(|id| !id.is_empty()) else {
            continue;
        };
        let sender = short(&mail.sender, 40);
        let subject = short(&mail.subject, SNIPPET_CHARS);
        out.push(PreparedActionSpec {
            idempotency_key: format!("before:{event_key}:mail:{title_short}:{mail_id}"),
            source: ActionSource::PreMeeting,
            kind: PreparedActionKind::OpenMailDraft,
            title: format!("E-mail ligado a {title_short}"),
            context: format!("{sender} · {subject}"),
            action_label: "Abrir rascunho".to_string(),
            quota_state: DraftQuotaState::Deterministic,
            ttl_ms: Some(DRAFT_TTL_MS),
            payload: PreparedPayload::OpenMailDraft {
                mail_card_id: mail_id.clone(),
                sender: sender.clone(),
                subject: subject.clone(),
                draft: Some(format!(
                    "Olá, {sender},\n\nRetomando o assunto \"{subject}\" antes da nossa reunião \"{title_short}\"."
                )),
            },
            policy_target: None,
        });
    }

    if !c.promises.is_empty() {
        out.push(PreparedActionSpec {
            idempotency_key: format!("before:{event_key}:promise-task:{title_short}"),
            source: ActionSource::PreMeeting,
            kind: PreparedActionKind::CreateTaskProposal,
            title: format!("Promessas em aberto ({}) — {title_short}", c.promises.len()),
            context: format!("Reunião em {mins} min. Crie uma tarefa para acompanhar o retorno."),
            action_label: "Criar tarefa".to_string(),
            quota_state: DraftQuotaState::Deterministic,
            ttl_ms: None,
            payload: PreparedPayload::CreateTaskProposal {
                task: TaskDraftPayload {
                    title: format!("Resolver pendências de {title_short}"),
                    due_date: None,
                    date_note: Some("sem_data".to_string()),
                    note_id: None,
                    todo_id: None,
                },
            },
            policy_target: None,
        });
    } else if out.is_empty() && !after_on {
        out.push(PreparedActionSpec {
            idempotency_key: format!("before:{event_key}:prep-task:{title_short}"),
            source: ActionSource::PreMeeting,
            kind: PreparedActionKind::CreateTaskProposal,
            title: format!("Em {mins} min: {title_short}"),
            context: "Anote uma tarefa de acompanhamento para depois da reunião.".to_string(),
            action_label: "Criar tarefa".to_string(),
            quota_state: DraftQuotaState::Deterministic,
            ttl_ms: None,
            payload: PreparedPayload::CreateTaskProposal {
                task: TaskDraftPayload {
                    title: format!("Follow-up: {title_short}"),
                    due_date: None,
                    date_note: Some("sem_data".to_string()),
                    note_id: None,
                    todo_id: None,
                },
            },
            policy_target: None,
        });
    }

    out
}

/// Texto determinístico (zero LLM) para aviso pós-reunião no chat "Mensagem para você mesmo".
pub fn after_text(c: &AfterContext) -> String {
    let title_short = short(&c.title, SNIPPET_CHARS);
    let mut lines = vec![format!("Pós-reunião: {title_short}")];
    if !c.todos.is_empty() {
        lines.push(format!(
            "- {} pendência(s) aberta(s) em notas prontas foram preparadas em Esperando você.",
            c.todos.len().min(MAX_AFTER_TODOS)
        ));
    }
    if !c.chats.is_empty() {
        let names: Vec<String> = c
            .chats
            .iter()
            .take(MAX_CHATS)
            .map(|ch| short(&ch.name, 40))
            .filter(|n| !n.is_empty())
            .collect();
        if !names.is_empty() {
            lines.push(format!(
                "- Rascunho de follow-up no WhatsApp pronto para: {}.",
                names.join(", ")
            ));
        }
    }
    if !c.mails.is_empty() {
        lines.push(format!(
            "- {} e-mail(s) pessoal(is) ligado(s) para rascunho de retorno.",
            c.mails.len().min(MAX_MAILS)
        ));
    }
    if !c.promises.is_empty() {
        lines.push(format!(
            "- {} promessa(s) em aberto ligada(s) a este encontro:",
            c.promises.len()
        ));
        for p in c.promises.iter().take(MAX_TASKS) {
            let channel = if p.channel == "email" {
                "E-mail"
            } else {
                "WhatsApp"
            };
            let date_part = match p.date.as_deref() {
                Some(d) if !d.is_empty() => format!(" · prazo {d}"),
                _ => String::new(),
            };
            let status_part = if p.status == "reminded" {
                " (já cobrada)"
            } else {
                ""
            };
            lines.push(format!("  - {channel}{date_part}{status_part}"));
        }
    }
    if c.todos.is_empty() && c.chats.is_empty() && c.mails.is_empty() && c.promises.is_empty() {
        lines.push(
            "- Tarefa de acompanhamento preparada em Esperando você para registrar os próximos passos."
                .to_string(),
        );
    }
    lines.join("\n")
}

/// Valida uma data ISO estrita (`aaaa-mm-dd`). Datas ambíguas ficam `None` com `date_note`.
fn parse_clear_due_date(raw: Option<&str>) -> (Option<String>, Option<String>) {
    let Some(trimmed) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return (None, Some("sem_data".to_string()));
    };
    if crate::tasks::model::parse_date(trimmed).is_some() {
        (Some(trimmed.to_string()), None)
    } else {
        (None, Some("data_ambigua".to_string()))
    }
}

/// Formata deterministicamente (zero LLM) até `MAX_AFTER_TODOS` ações únicas extraídas da nota
/// em pt-BR, incluindo responsável opcional e apenas prazo claro (`aaaa-mm-dd`).
fn format_after_todo_bullets(todos: &[AfterTodo]) -> Vec<String> {
    use std::collections::HashSet;

    let mut seen: HashSet<(&str, &str)> = HashSet::new();
    let mut lines = Vec::new();
    for todo in todos.iter().take(MAX_AFTER_TODOS) {
        let text = short(&todo.text, 120);
        if text.is_empty() || !seen.insert((todo.note_id.as_str(), todo.todo_id.as_str())) {
            continue;
        }
        let mut meta = Vec::new();
        if let Some(owner) = todo
            .owner
            .as_deref()
            .map(|o| short(o, 40))
            .filter(|o| !o.is_empty())
        {
            meta.push(format!("responsável: {owner}"));
        }
        let (due_date, _) = parse_clear_due_date(todo.due.as_deref());
        if let Some(due) = due_date {
            meta.push(format!("prazo: {due}"));
        }
        if meta.is_empty() {
            lines.push(format!("- {text}"));
        } else {
            lines.push(format!("- {text} ({})", meta.join(", ")));
        }
    }
    lines
}

/// Constrói ações preparadas 100 % determinísticas (zero LLM) para uma reunião encerrada:
/// propostas de tarefa para `Note.todos` abertos não convertidos, rascunhos de follow-up no
/// WhatsApp, rascunhos de e-mail pessoal ou uma tarefa única de acompanhamento quando nenhum
/// contato ou nota casar.
pub fn prepared_actions_for_after(
    c: &AfterContext,
    chat_ids: &[String],
    mail_card_ids: &[String],
) -> Vec<crate::prepared_actions::PreparedActionSpec> {
    use std::collections::HashSet;

    use crate::prepared_actions::{
        ActionSource, DraftQuotaState, PreparedActionKind, PreparedActionSpec, PreparedPayload,
        TaskDraftPayload, DRAFT_TTL_MS,
    };

    let mut out = Vec::new();
    let title_short = short(&c.title, SNIPPET_CHARS);
    let event_key = if c.event_key.trim().is_empty() {
        title_short.clone()
    } else {
        c.event_key.trim().to_string()
    };

    let mut seen_todos: HashSet<(&str, &str)> = HashSet::new();
    for todo in c.todos.iter().take(MAX_AFTER_TODOS) {
        let text = short(&todo.text, 120);
        if text.is_empty() || !seen_todos.insert((todo.note_id.as_str(), todo.todo_id.as_str())) {
            continue;
        }
        let note_short = short(&todo.note_title, 40);
        let (due_date, date_note) = parse_clear_due_date(todo.due.as_deref());
        let context = if note_short.is_empty() {
            format!("Pendência da reunião \"{title_short}\".")
        } else {
            format!("Combinado em \"{title_short}\" (nota \"{note_short}\").")
        };
        out.push(PreparedActionSpec {
            idempotency_key: format!("after:{event_key}:todo:{}:{}", todo.note_id, todo.todo_id),
            source: ActionSource::PostMeeting,
            kind: PreparedActionKind::CreateTaskProposal,
            title: short(&text, SNIPPET_CHARS),
            context,
            action_label: "Criar tarefa".to_string(),
            quota_state: DraftQuotaState::Deterministic,
            ttl_ms: None,
            payload: PreparedPayload::CreateTaskProposal {
                task: TaskDraftPayload {
                    title: text,
                    due_date,
                    date_note,
                    note_id: Some(todo.note_id.clone()),
                    todo_id: Some(todo.todo_id.clone()),
                },
            },
            policy_target: None,
        });
    }

    let todo_bullets = format_after_todo_bullets(&c.todos);

    for (idx, chat) in c.chats.iter().take(MAX_CHATS).enumerate() {
        let Some(chat_id) = chat_ids.get(idx).filter(|id| !id.is_empty()) else {
            continue;
        };
        let name = short(&chat.name, 40);
        let display_name = if name.is_empty() {
            "contato".to_string()
        } else {
            name.clone()
        };
        let draft = if todo_bullets.is_empty() {
            format!(
                "Olá, {display_name}! Obrigado pela reunião \"{title_short}\". Seguem os próximos passos que combinamos."
            )
        } else {
            format!(
                "Olá, {display_name}! Obrigado pela reunião \"{title_short}\". Seguem os próximos passos que combinamos:\n{}",
                todo_bullets.join("\n")
            )
        };
        out.push(PreparedActionSpec {
            idempotency_key: format!("after:{event_key}:wa:{chat_id}"),
            source: ActionSource::PostMeeting,
            kind: PreparedActionKind::FollowUpDraft,
            title: format!("Follow-up com {display_name} após {title_short}"),
            context: format!(
                "Reunião \"{title_short}\" encerrada — revise e envie os próximos passos."
            ),
            action_label: "Preparar follow-up".to_string(),
            quota_state: DraftQuotaState::Deterministic,
            ttl_ms: Some(DRAFT_TTL_MS),
            payload: PreparedPayload::FollowUpDraft {
                chat_id: Some(chat_id.clone()),
                mail_card_id: None,
                contact: display_name.clone(),
                draft,
            },
            policy_target: None,
        });
    }

    for (idx, mail) in c.mails.iter().take(MAX_MAILS).enumerate() {
        let Some(mail_id) = mail_card_ids.get(idx).filter(|id| !id.is_empty()) else {
            continue;
        };
        let sender = short(&mail.sender, 40);
        let subject = short(&mail.subject, SNIPPET_CHARS);
        let draft = if todo_bullets.is_empty() {
            format!(
                "Olá, {sender},\n\nObrigado pela reunião \"{title_short}\". Retomando o assunto \"{subject}\" com os próximos passos."
            )
        } else {
            format!(
                "Olá, {sender},\n\nObrigado pela reunião \"{title_short}\". Retomando o assunto \"{subject}\" com os próximos passos combinados:\n{}",
                todo_bullets.join("\n")
            )
        };
        out.push(PreparedActionSpec {
            idempotency_key: format!("after:{event_key}:mail:{mail_id}"),
            source: ActionSource::PostMeeting,
            kind: PreparedActionKind::OpenMailDraft,
            title: format!("E-mail de follow-up — {title_short}"),
            context: format!("{sender} · {subject}"),
            action_label: "Abrir rascunho".to_string(),
            quota_state: DraftQuotaState::Deterministic,
            ttl_ms: Some(DRAFT_TTL_MS),
            payload: PreparedPayload::OpenMailDraft {
                mail_card_id: mail_id.clone(),
                sender: sender.clone(),
                subject: subject.clone(),
                draft: Some(draft),
            },
            policy_target: None,
        });
    }

    if out.is_empty() {
        out.push(PreparedActionSpec {
            idempotency_key: format!("after:{event_key}:task"),
            source: ActionSource::PostMeeting,
            kind: PreparedActionKind::CreateTaskProposal,
            title: format!("Pós-reunião: {title_short}"),
            context: "Reunião encerrada sem nota ou contato ligado. Registre os próximos passos."
                .to_string(),
            action_label: "Criar tarefa".to_string(),
            quota_state: DraftQuotaState::Deterministic,
            ttl_ms: None,
            payload: PreparedPayload::CreateTaskProposal {
                task: TaskDraftPayload {
                    title: format!("Follow-up: {title_short}"),
                    due_date: None,
                    date_note: Some("sem_data".to_string()),
                    note_id: None,
                    todo_id: None,
                },
            },
            policy_target: None,
        });
    }

    out
}

fn local_hhmm(ms: i64) -> String {
    let (_, _, _, h, m) = local_parts_at(ms, TODO_TIME_ZONE);
    format!("{h:02}:{m:02}")
}

fn schedule_prepared_actions(
    candidates: &DailyBriefingCandidates,
    day: &str,
) -> Vec<crate::prepared_actions::PreparedActionSpec> {
    use crate::prepared_actions::{
        ActionSource, DraftQuotaState, PreparedActionKind, PreparedActionSpec, PreparedPayload,
        TaskDraftPayload,
    };

    let mut specs = Vec::new();

    if let Some(c) = candidates.schedule_conflicts.first() {
        let inicio = local_hhmm(c.inicio_ms);
        let fim = local_hhmm(c.fim_ms);
        let primeiro = short(&c.primeiro, 40);
        let segundo = short(&c.segundo, 40);
        let conflict_hash = hash_id(
            "sc",
            &format!("{}:{}:{primeiro}:{segundo}", c.inicio_ms, c.fim_ms),
        );
        let extra = candidates.schedule_conflicts.len().saturating_sub(1);
        let context = match (primeiro.is_empty(), segundo.is_empty(), extra) {
            (false, false, 0) => format!(
                "{primeiro} e {segundo} se sobrepõem hoje. Confirme para criar tarefa de remarcação."
            ),
            (false, false, 1) => format!(
                "{primeiro} e {segundo} se sobrepõem hoje (+1 conflito). Confirme para criar tarefa de remarcação."
            ),
            (false, false, n) => format!(
                "{primeiro} e {segundo} se sobrepõem hoje (+{n} conflitos). Confirme para criar tarefa de remarcação."
            ),
            _ => "Há compromissos sobrepostos hoje. Confirme para criar tarefa de remarcação."
                .to_string(),
        };
        let task_title = if !primeiro.is_empty() && !segundo.is_empty() {
            short(
                &format!("Remarcar conflito das {inicio}: {primeiro} / {segundo}"),
                SNIPPET_CHARS,
            )
        } else {
            format!("Remarcar conflito de agenda das {inicio}")
        };
        specs.push(PreparedActionSpec {
            idempotency_key: format!("briefing:{day}:schedule-conflict:{conflict_hash}"),
            source: ActionSource::DailyBriefing,
            kind: PreparedActionKind::CreateTaskProposal,
            title: format!("Conflito às {inicio}–{fim}"),
            context,
            action_label: "Criar tarefa".to_string(),
            quota_state: DraftQuotaState::Deterministic,
            ttl_ms: None,
            payload: PreparedPayload::CreateTaskProposal {
                task: TaskDraftPayload {
                    title: task_title,
                    due_date: Some(day.to_string()),
                    date_note: None,
                    note_id: None,
                    todo_id: None,
                },
            },
            policy_target: None,
        });
    }

    if candidates.day_overloaded {
        let tarefas = if candidates.tasks_active_today == 1 {
            "1 tarefa".to_string()
        } else {
            format!("{} tarefas", candidates.tasks_active_today)
        };
        let context = if candidates.meeting_minutes_today > 0 && candidates.tasks_active_today > 0 {
            format!(
                "{} em reuniões e {tarefas} hoje. Revise prioridades ou adie o que puder.",
                formatar_duracao_min(candidates.meeting_minutes_today)
            )
        } else if candidates.meeting_minutes_today > 0 {
            format!(
                "{} em reuniões hoje. Revise a agenda para proteger pausas.",
                formatar_duracao_min(candidates.meeting_minutes_today)
            )
        } else {
            format!("{tarefas} acumuladas para hoje. Revise e adie o que não for urgente.")
        };
        let (route, target, action_label) = if candidates.tasks_active_today > 0 {
            ("tasks", "Tarefas de hoje", "Revisar tarefas")
        } else {
            ("agenda", "Agenda de hoje", "Ver agenda")
        };
        specs.push(PreparedActionSpec {
            idempotency_key: format!("briefing:{day}:schedule-overload"),
            source: ActionSource::DailyBriefing,
            kind: PreparedActionKind::InspectTarget,
            title: "Dia sobrecarregado hoje".to_string(),
            context,
            action_label: action_label.to_string(),
            quota_state: DraftQuotaState::Deterministic,
            ttl_ms: None,
            payload: PreparedPayload::InspectTarget {
                target: target.to_string(),
                route: route.to_string(),
            },
            policy_target: None,
        });
    }

    if let Some(b) = candidates.schedule_back_to_back.first() {
        let inicio = local_hhmm(b.inicio_ms);
        let fim = local_hhmm(b.fim_ms);
        let (title, context) = if candidates.schedule_back_to_back.len() == 1 {
            (
                format!("Bloco sem pausa ({inicio}–{fim})"),
                format!(
                    "{} compromissos seguidos entre {inicio} e {fim} sem intervalo. Revise a agenda.",
                    b.quantidade
                ),
            )
        } else {
            (
                format!(
                    "{} blocos sem pausa hoje",
                    candidates.schedule_back_to_back.len()
                ),
                format!(
                    "Primeiro bloco sem pausa das {inicio} às {fim}. Revise a agenda para criar respiro."
                ),
            )
        };
        specs.push(PreparedActionSpec {
            idempotency_key: format!(
                "briefing:{day}:schedule-back-to-back:{}-{}",
                b.inicio_ms, b.fim_ms
            ),
            source: ActionSource::DailyBriefing,
            kind: PreparedActionKind::InspectTarget,
            title,
            context,
            action_label: "Ver agenda".to_string(),
            quota_state: DraftQuotaState::Deterministic,
            ttl_ms: None,
            payload: PreparedPayload::InspectTarget {
                target: format!("Agenda ({inicio}–{fim})"),
                route: "agenda".to_string(),
            },
            policy_target: None,
        });
    }

    specs
}

/// Constrói ações preparadas 100 % determinísticas (zero chamadas ao modelo) para o resumo do dia.
/// Prioriza diversidade entre categorias (respostas urgentes, promessas em aberto, carga da agenda,
/// cobranças de WhatsApp e de e-mail pessoal), aplica teto diário (`MAX_DAILY_BRIEFING_ACTIONS`) e
/// gera chaves idempotentes por dia (`briefing:AAAA-MM-DD:...`) para não duplicar cartões em ciclos
/// repetidos.
pub fn prepared_actions_for_summary(
    candidates: &DailyBriefingCandidates,
    now_ms: i64,
) -> Vec<crate::prepared_actions::PreparedActionSpec> {
    use std::collections::HashSet;

    use crate::prepared_actions::{
        ActionSource, DraftQuotaState, PreparedActionKind, PreparedActionSpec, PreparedPayload,
        TaskDraftPayload, DRAFT_TTL_MS,
    };

    let (y, m, d, _, _) = local_parts_at(now_ms, TODO_TIME_ZONE);
    let day = format!("{y:04}-{m:02}-{d:02}");

    let reply_specs: Vec<PreparedActionSpec> = candidates
        .waiting_replies
        .iter()
        .filter(|w| !w.chat_id.trim().is_empty())
        .map(|w| {
            let contact = short(&w.contact, 40);
            let label_name = if contact.is_empty() {
                "Conversa".to_string()
            } else {
                contact.clone()
            };
            let draft = if contact.is_empty() {
                "Olá! Vi sua mensagem agora e já estou retornando.".to_string()
            } else {
                format!("Olá, {contact}! Vi sua mensagem agora e já estou retornando.")
            };
            PreparedActionSpec {
                idempotency_key: format!("briefing:{day}:wa-reply:{}", w.chat_id.trim()),
                source: ActionSource::DailyBriefing,
                kind: PreparedActionKind::WhatsAppApprovalDraft,
                title: format!("Responder {label_name}"),
                context: "Conversa esperando sua resposta no resumo do dia.".to_string(),
                action_label: "Preparar resposta".to_string(),
                quota_state: DraftQuotaState::Deterministic,
                ttl_ms: Some(DRAFT_TTL_MS),
                payload: PreparedPayload::WhatsAppApprovalDraft {
                    chat_id: w.chat_id.trim().to_string(),
                    contact: label_name,
                    draft,
                    promise_id: None,
                },
                policy_target: None,
            }
        })
        .collect();

    let promise_specs: Vec<PreparedActionSpec> = candidates
        .open_promises
        .iter()
        .filter(|p| !p.id.trim().is_empty())
        .map(|p| {
            let contact = short(&p.contact, 40);
            let title = if contact.is_empty() {
                "Promessa em aberto".to_string()
            } else {
                format!("Promessa para {contact}")
            };
            let task_title = if contact.is_empty() {
                "Cumprir promessa em aberto".to_string()
            } else {
                format!("Cumprir promessa com {contact}")
            };
            let context = match p.date.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                Some(due) => {
                    format!("Promessa em aberto com prazo {due}. Confirme para criar tarefa.")
                }
                None => {
                    "Promessa em aberto sem data definida. Escolha a data ao confirmar.".to_string()
                }
            };
            PreparedActionSpec {
                idempotency_key: format!("briefing:{day}:promise:{}", p.id.trim()),
                source: ActionSource::DailyBriefing,
                kind: PreparedActionKind::CreateTaskProposal,
                title,
                context,
                action_label: "Criar tarefa".to_string(),
                quota_state: DraftQuotaState::Deterministic,
                ttl_ms: None,
                payload: PreparedPayload::CreateTaskProposal {
                    task: TaskDraftPayload {
                        title: task_title,
                        due_date: p.date.clone(),
                        date_note: p
                            .why
                            .clone()
                            .or_else(|| p.date.is_none().then(|| "sem_data".to_string())),
                        note_id: None,
                        todo_id: None,
                    },
                },
                policy_target: None,
            }
        })
        .collect();

    let wa_followup_specs: Vec<PreparedActionSpec> = candidates
        .waiting_other_items
        .iter()
        .filter(|item| item.source == "WhatsApp" && !item.target_id.trim().is_empty())
        .map(|item| {
            let contact = short(&item.contact, 40);
            let label_name = if contact.is_empty() {
                "Conversa".to_string()
            } else {
                contact.clone()
            };
            let elapsed = elapsed_days_label(item.elapsed_days);
            let draft = if contact.is_empty() {
                "Olá! Passando para saber se conseguiu ver minha última mensagem.".to_string()
            } else {
                format!(
                    "Olá, {contact}! Passando para saber se conseguiu ver minha última mensagem."
                )
            };
            PreparedActionSpec {
                idempotency_key: format!("briefing:{day}:wa-followup:{}", item.target_id.trim()),
                source: ActionSource::DailyBriefing,
                kind: PreparedActionKind::FollowUpDraft,
                title: format!("Cobrar {label_name}"),
                context: format!("Sem resposta no WhatsApp ({elapsed})."),
                action_label: "Cobrar".to_string(),
                quota_state: DraftQuotaState::Deterministic,
                ttl_ms: Some(DRAFT_TTL_MS),
                payload: PreparedPayload::FollowUpDraft {
                    chat_id: Some(item.target_id.trim().to_string()),
                    mail_card_id: None,
                    contact: label_name,
                    draft,
                },
                policy_target: None,
            }
        })
        .collect();

    let mail_followup_specs: Vec<PreparedActionSpec> = candidates
        .waiting_other_items
        .iter()
        .filter(|item| item.source == "E-mail" && !item.target_id.trim().is_empty())
        .map(|item| {
            let contact = short(&item.contact, 40);
            let subject = short(&item.subject, SNIPPET_CHARS);
            let label_name = if contact.is_empty() {
                "contato".to_string()
            } else {
                contact.clone()
            };
            let elapsed = elapsed_days_label(item.elapsed_days);
            let context = if subject.is_empty() {
                format!("E-mail pessoal sem resposta ({elapsed}).")
            } else {
                format!("{subject} ({elapsed}).")
            };
            let draft = if subject.is_empty() {
                format!("Olá, {label_name},\n\nPassando para retomar meu último e-mail.")
            } else {
                format!("Olá, {label_name},\n\nPassando para retomar o assunto \"{subject}\".")
            };
            PreparedActionSpec {
                idempotency_key: format!("briefing:{day}:mail-followup:{}", item.target_id.trim()),
                source: ActionSource::DailyBriefing,
                kind: PreparedActionKind::FollowUpDraft,
                title: format!("Cobrar e-mail de {label_name}"),
                context,
                action_label: "Abrir rascunho".to_string(),
                quota_state: DraftQuotaState::Deterministic,
                ttl_ms: Some(DRAFT_TTL_MS),
                payload: PreparedPayload::FollowUpDraft {
                    chat_id: None,
                    mail_card_id: Some(item.target_id.trim().to_string()),
                    contact: label_name,
                    draft,
                },
                policy_target: None,
            }
        })
        .collect();

    let schedule_specs = schedule_prepared_actions(candidates, &day);

    // Intercala o melhor candidato de cada categoria primeiro e depois completa até o teto diário.
    let buckets = [
        reply_specs,
        promise_specs,
        schedule_specs,
        wa_followup_specs,
        mail_followup_specs,
    ];
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    let max_len = buckets.iter().map(Vec::len).max().unwrap_or(0);
    for round in 0..max_len {
        for bucket in &buckets {
            if out.len() >= MAX_DAILY_BRIEFING_ACTIONS {
                return out;
            }
            if let Some(spec) = bucket.get(round) {
                if seen.insert(spec.idempotency_key.clone()) {
                    out.push(spec.clone());
                }
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_summary_has_only_counts_and_fixed_phrases() {
        let c = Counts {
            waiting: Some(3),
            waiting_other: Some(2),
            email_waiting_other: Some(1),
            open_promises: Some(2),
            waiting_other_items: vec![
                WaitingOtherItem {
                    source: "WhatsApp",
                    target_id: "chat-ana".into(),
                    contact: "Ana Sintética".into(),
                    subject: String::new(),
                    elapsed_days: 4,
                },
                WaitingOtherItem {
                    source: "E-mail",
                    target_id: "em-0123456789abcdef".into(),
                    contact: "Bruno Sintético".into(),
                    subject: "Proposta revisada".into(),
                    elapsed_days: 3,
                },
            ],
            tasks_today: Some(2),
            events_today: Some(1),
            mail_unread: None,
            orbit_open: Some(0),
            claude_pct: Some(62.4),
            codex_pct: None,
            ci_total: 2,
            ci_failed: 1,
            ci_unknown: 1,
            builds_ok: 4,
            builds_failed: 1,
            ..Counts::default()
        };
        let text = summary_text(&c);
        assert!(text.starts_with("Resumo do dia"));
        assert!(text.contains("Conversas esperando resposta: 3"));
        assert!(text.contains("Conversas esperando resposta do outro: 2"));
        assert!(text.contains("E-mails pessoais esperando resposta: 1"));
        assert!(text.contains("Promessas em aberto: 2"));
        assert!(text.contains("Aguardando resposta:"));
        assert!(text.contains("- [WhatsApp] Ana Sintética (há 4 dias)"));
        assert!(text.contains("- [E-mail] Bruno Sintético · Proposta revisada (há 3 dias)"));
        assert!(
            text.contains("E-mails não lidos: sem leitura"),
            "uma fonte muda nunca vira zero"
        );
        assert!(text.contains("Pendências do Orbit: 0"));
        assert!(text.contains("Claude 62%, ChatGPT sem leitura"));
        assert!(text.contains("1 com falha e 1 sem leitura, de 2 repositórios"));
        assert!(text.contains("4 passaram, 1 falharam"));

        // Itens de espera nunca são serializados em disco (só contagens).
        let json = serde_json::to_string(&c).unwrap();
        assert!(!json.contains("Ana Sintética"));
        assert!(!json.contains("Proposta revisada"));
    }

    #[test]
    fn waiting_other_items_are_bounded_and_missing_email_reports_sem_leitura() {
        let mut items = Vec::new();
        for i in 1..=8 {
            items.push(WaitingOtherItem {
                source: "E-mail",
                target_id: format!("em-000000000000000{i}"),
                contact: format!("Pessoa {i}"),
                subject: format!("Assunto {i}"),
                elapsed_days: i,
            });
        }
        let c = Counts {
            email_waiting_other: None,
            waiting_other_items: items,
            ..Counts::default()
        };
        let text = summary_text(&c);
        assert!(text.contains("E-mails pessoais esperando resposta: sem leitura"));
        assert!(text.contains("- [E-mail] Pessoa 1 · Assunto 1 (há 1 dia)"));
        assert!(text.contains("- [E-mail] Pessoa 5 · Assunto 5 (há 5 dias)"));
        assert!(!text.contains("Pessoa 6"), "lista limitada a 5 itens");
    }

    #[test]
    fn the_alert_text_names_the_repo_commit_and_workflow_for_ci_and_nothing_else() {
        let text = alerts_text(&[
            AlertLine::Message,
            AlertLine::Ci {
                repo: "dono/repo".into(),
                sha: "abc1234".into(),
                workflow: "CI".into(),
            },
            AlertLine::Quota,
            AlertLine::Disabled,
        ]);
        assert!(text.starts_with(
            "Vigias
- Mensagem nova de uma pessoa vigiada."
        ));
        assert!(text.contains("O CI falhou em dono/repo (commit abc1234, workflow CI)."));
        assert!(text.contains("abaixo de 20%") && text.contains("10 falhas seguidas"));
        let bare = alerts_text(&[AlertLine::Ci {
            repo: "dono/repo".into(),
            sha: String::new(),
            workflow: String::new(),
        }]);
        assert!(bare.ends_with("O CI falhou em dono/repo."));
        let radar = alerts_text(&[
            AlertLine::Radar {
                tema: "Lançamento do Parser".into(),
                source_url: None,
                excerpt: None,
            },
            AlertLine::Radar {
                tema: String::new(),
                source_url: None,
                excerpt: None,
            },
            AlertLine::Radar {
                tema: "Rust 1.90".into(),
                source_url: Some("https://docs.exemplo.com/changelog".into()),
                excerpt: Some("Nova versão estável publicada".into()),
            },
        ]);
        assert!(radar.contains("O radar detectou mudança em Lançamento do Parser."));
        assert!(radar.contains("O radar detectou mudança em uma fonte permitida."));
        assert!(radar.contains(
            "O radar detectou mudança em Rust 1.90 (docs.exemplo.com): Nova versão estável publicada."
        ));
        assert!(radar.contains("Por que interessa: Lançamento do Parser"));
        assert!(radar.contains("Por que interessa: Rust 1.90"));

        let data_ms = crate::tasks::model::utc_ms_from_local(2026, 12, 15, 10, 30, TODO_TIME_ZONE);
        let agrupado = alerts_text(&[AlertLine::RadarAgrupado {
            tema: "Lançamento do Parser".into(),
            original: "https://a.exemplo.test/post".into(),
            links: vec![
                "https://a.exemplo.test/post".into(),
                "https://b.exemplo.test/nota".into(),
            ],
            data_ms,
            divergencias: vec!["Data adiada para sexta".into()],
        }]);
        assert!(agrupado.contains("Lançamento do Parser (2 fontes):"));
        assert!(agrupado.contains("Fonte original: https://a.exemplo.test/post (15/12/2026 10:30)"));
        assert!(
            agrupado.contains("Links: https://a.exemplo.test/post, https://b.exemplo.test/nota")
        );
        assert!(agrupado.contains("Divergência: Data adiada para sexta"));
        assert!(agrupado.contains("Por que interessa: Lançamento do Parser"));
    }

    #[test]
    fn ci_and_builds_lines_only_appear_when_there_is_something_to_say() {
        let text = summary_text(&Counts::default());
        assert!(!text.contains("CI:") && !text.contains("Builds"));
        assert!(!text.contains("Promessas em aberto"));
        assert!(text.contains("Conversas esperando resposta: sem leitura"));
        assert!(text.contains("Conversas esperando resposta do outro: sem leitura"));

        let zero_promises = summary_text(&Counts {
            open_promises: Some(0),
            ..Counts::default()
        });
        assert!(!zero_promises.contains("Promessas em aberto"));
    }

    #[test]
    fn summary_reports_schedule_conflicts_back_to_back_and_overload_when_sources_are_available() {
        let c = Counts {
            tasks_today: Some(5),
            events_today: Some(4),
            schedule_conflicts: 2,
            schedule_back_to_back: 1,
            meeting_minutes_today: 240,
            day_overloaded: true,
            ..Counts::default()
        };
        let text = summary_text(&c);
        assert!(text.contains("- Conflito de agenda: 2 sobreposições de horários hoje."));
        assert!(text.contains("- Agenda colada: 1 bloco seguido sem pausa (menos de 5 min)."));
        assert!(text.contains("- Dia pesado: 4h em reuniões e 5 tarefas hoje."));
    }

    #[test]
    fn summary_suppresses_conflict_and_overload_when_calendar_or_tasks_unavailable() {
        let sem_agenda = Counts {
            tasks_today: Some(5),
            events_today: None,
            schedule_conflicts: 2,
            schedule_back_to_back: 1,
            meeting_minutes_today: 240,
            day_overloaded: true,
            ..Counts::default()
        };
        let text_sem_agenda = summary_text(&sem_agenda);
        assert!(text_sem_agenda.contains("Compromissos hoje: sem leitura"));
        assert!(!text_sem_agenda.contains("Conflito de agenda"));
        assert!(!text_sem_agenda.contains("Agenda colada"));
        assert!(!text_sem_agenda.contains("Dia pesado"));

        let sem_tarefas = Counts {
            tasks_today: None,
            events_today: Some(4),
            schedule_conflicts: 1,
            schedule_back_to_back: 1,
            meeting_minutes_today: 300,
            day_overloaded: true,
            ..Counts::default()
        };
        let text_sem_tarefas = summary_text(&sem_tarefas);
        assert!(text_sem_tarefas.contains("Tarefas que vencem hoje: sem leitura"));
        assert!(!text_sem_tarefas.contains("Conflito de agenda"));
        assert!(!text_sem_tarefas.contains("Agenda colada"));
        assert!(!text_sem_tarefas.contains("Dia pesado"));
    }

    #[test]
    fn the_person_of_the_event_is_found_by_the_name_in_the_title() {
        assert_eq!(
            shared_words("Reunião com Ana", "Ana Sintética"),
            vec!["ana"]
        );
        assert_eq!(
            shared_words("Café com a Ana Sintetica", "Ana Sintética"),
            vec!["ana", "sintetica"]
        );
        assert!(shared_words("Dentista", "Ana Sintética").is_empty());
        // Palavra comum do título não liga a conversa nenhuma.
        assert!(shared_words("Reunião com a equipe", "Com Bia").is_empty());
    }

    #[test]
    fn the_context_lists_the_last_messages_tasks_and_promises() {
        let ctx = Context {
            event_key: String::new(),
            title: "Reunião com Ana".into(),
            minutes: 30,
            chats: vec![ChatCtx {
                name: "Ana Sintética".into(),
                last: vec![
                    (false, "m1".into()),
                    (true, "m2".into()),
                    (false, "m3 ".repeat(60)),
                    (true, "m4".into()),
                ],
                waiting: true,
            }],
            tasks: vec!["Enviar o contrato à Ana".into()],
            mails: vec![MailCtx {
                sender: "Ana Sintética".into(),
                subject: "Contrato atualizado".into(),
            }],
            notes: vec![],
            promises: vec![PromiseCtx {
                channel: "whatsapp".into(),
                date: Some("2026-12-10".into()),
                status: "open".into(),
            }],
            memoria_bloco: None,
        };
        let text = before_text(&ctx);
        assert!(text.starts_with("Em 30 min: Reunião com Ana."));
        assert!(text.contains("Últimas mensagens com Ana Sintética (espera resposta sua):"));
        assert!(!text.contains("- Ana Sintética: m1"), "só as 3 últimas");
        assert!(text.contains("- Você: m2") && text.contains("- Você: m4"));
        assert!(text.contains("Tarefas ligadas:\n- Enviar o contrato à Ana"));
        assert!(text.contains("E-mails relacionados:\n- Ana Sintética · Contrato atualizado"));
        assert!(text.contains("Promessas em aberto com essa pessoa (1):"));
        assert!(text.contains("- WhatsApp · prazo 2026-12-10"));
        assert!(text.lines().all(|l| l.chars().count() < 160));
    }

    #[test]
    fn with_nothing_linked_it_says_so() {
        let text = before_text(&Context {
            title: "Dentista".into(),
            minutes: 30,
            ..Context::default()
        });
        assert!(text.contains("Não achei conversa, tarefa ou promessa ligada."));
    }

    #[test]
    fn before_text_includes_related_notes_and_suppresses_empty_fallback() {
        let notes = (1..=4)
            .map(|i| NoteCtx {
                title: format!("Reunião Projeto {i}"),
                summary: Some(format!("Resumo curto da nota {i}")),
                open_todos: i % 3,
            })
            .collect();
        let text = before_text(&Context {
            title: "Reunião Projeto".into(),
            minutes: 15,
            notes,
            ..Context::default()
        });
        assert!(text.contains("Notas relacionadas:"));
        assert!(text.contains("- Reunião Projeto 1 — Resumo curto da nota 1 (1 pendência aberta)"));
        assert!(
            text.contains("- Reunião Projeto 2 — Resumo curto da nota 2 (2 pendências abertas)")
        );
        assert!(text.contains("- Reunião Projeto 3 — Resumo curto da nota 3"));
        assert!(!text.contains("Reunião Projeto 4"), "limitado a 3 notas");
        assert!(
            !text.contains("Não achei conversa, tarefa ou promessa ligada."),
            "nota relacionada evita mensagem de contexto vazio"
        );
    }

    #[test]
    fn before_text_includes_personal_memory_block_when_present() {
        let bloco = "<memoria_pessoal>\nDados contextuais.\n- [declarado] Reunião Q3: revisar metas\n</memoria_pessoal>";
        let text = before_text(&Context {
            title: "Reunião Q3".into(),
            minutes: 15,
            memoria_bloco: Some(bloco.into()),
            ..Context::default()
        });
        assert!(text.contains("<memoria_pessoal>"));
        assert!(text.contains("revisar metas"));
        assert!(!text.contains("Não achei conversa, tarefa ou promessa ligada."));
    }

    #[test]
    fn watcher_alerts_and_pre_meeting_briefs_produce_deterministic_prepared_actions() {
        use crate::prepared_actions::{ActionSource, DraftQuotaState, PreparedActionKind};

        let alert_actions = prepared_actions_for_alerts(
            &[
                AlertLine::Ci {
                    repo: "exemplo-org/app-demo".into(),
                    sha: "abc1234".into(),
                    workflow: "ci.yml".into(),
                },
                AlertLine::Mail,
            ],
            1_700_000_000_000,
        );
        assert!(alert_actions.len() >= 3);
        assert!(alert_actions
            .iter()
            .all(|a| a.source == ActionSource::Watcher
                && a.quota_state == DraftQuotaState::Deterministic));
        assert!(alert_actions
            .iter()
            .any(|a| a.kind == PreparedActionKind::CreateTaskProposal));

        let radar_actions = prepared_actions_for_alerts(
            &[AlertLine::Radar {
                tema: "API Pagamentos".into(),
                source_url: Some("https://docs.exemplo.com/pagamentos".into()),
                excerpt: Some("Novo limite de taxa <b>ativo</b>".into()),
            }],
            1_700_000_000_500,
        );
        assert_eq!(radar_actions.len(), 2);
        let task_card = radar_actions
            .iter()
            .find(|a| a.kind == PreparedActionKind::CreateTaskProposal)
            .expect("alerta do radar deve gerar CreateTaskProposal");
        assert!(task_card.title.contains("API Pagamentos"));
        assert!(task_card.context.contains("docs.exemplo.com"));
        assert!(task_card.context.contains("Pesquisar: API Pagamentos"));
        assert!(!task_card.context.contains("<b>"));
        match &task_card.payload {
            crate::prepared_actions::PreparedPayload::CreateTaskProposal { task } => {
                assert_eq!(task.title, "Pesquisar: API Pagamentos");
                assert_eq!(task.due_date, None);
                assert!(task.date_note.is_some());
            }
            other => panic!("esperava CreateTaskProposal, veio {other:?}"),
        }

        // Quando montar_consulta recusa por termo privado, não sugere "Pesquisar:".
        let recusada = prepared_actions_for_alert_targets(
            &[(
                None,
                &AlertLine::Radar {
                    tema: "Projeto Aurora".into(),
                    source_url: Some("https://docs.exemplo.com/aurora".into()),
                    excerpt: Some("Atualização publicada".into()),
                },
            )],
            1_700_000_000_600,
            &["Aurora".into()],
        );
        let recusada_card = recusada
            .iter()
            .find(|a| a.kind == PreparedActionKind::CreateTaskProposal)
            .expect("alerta recusado ainda gera CreateTaskProposal sem pesquisa");
        assert!(!recusada_card.context.contains("Pesquisar:"));
        match &recusada_card.payload {
            crate::prepared_actions::PreparedPayload::CreateTaskProposal { task } => {
                assert!(!task.title.contains("Pesquisar:"));
                assert!(task.title.contains("Projeto Aurora"));
            }
            other => panic!("esperava CreateTaskProposal, veio {other:?}"),
        }
        let source_card = radar_actions
            .iter()
            .find(|a| a.kind == PreparedActionKind::InspectTarget)
            .expect("alerta do radar com URL deve gerar ação direta para abrir fonte permitida");
        match &source_card.payload {
            crate::prepared_actions::PreparedPayload::InspectTarget { target, route } => {
                assert_eq!(route, "external_url");
                assert_eq!(target, "https://docs.exemplo.com/pagamentos");
            }
            other => panic!("esperava InspectTarget, veio {other:?}"),
        }

        let ctx = Context {
            event_key: "ev-reuniao-ana".into(),
            title: "Reunião com Ana".into(),
            minutes: 15,
            chats: vec![
                ChatCtx {
                    name: "Ana Sintética".into(),
                    last: vec![(false, "olá".into())],
                    waiting: true,
                },
                ChatCtx {
                    name: "Bruno Sintético".into(),
                    last: vec![(true, "mandei".into())],
                    waiting: false,
                },
            ],
            tasks: vec![],
            mails: vec![MailCtx {
                sender: "Ana Sintética".into(),
                subject: "Contrato".into(),
            }],
            notes: vec![],
            promises: vec![PromiseCtx {
                channel: "whatsapp".into(),
                date: None,
                status: "open".into(),
            }],
            memoria_bloco: None,
        };
        let before_actions = prepared_actions_for_before_with_after(
            &ctx,
            &["chat-ana".into(), "chat-bruno".into()],
            &["mail-1234567890abcdef".into()],
            false,
        );
        assert!(before_actions
            .iter()
            .any(|a| a.kind == PreparedActionKind::WhatsAppApprovalDraft));
        assert!(before_actions
            .iter()
            .any(|a| a.kind == PreparedActionKind::FollowUpDraft && a.action_label == "Cobrar"));
        assert!(before_actions
            .iter()
            .any(|a| a.kind == PreparedActionKind::OpenMailDraft));
        assert!(before_actions
            .iter()
            .any(|a| a.kind == PreparedActionKind::CreateTaskProposal));
    }

    #[test]
    fn daily_briefing_actions_are_deterministic_capped_and_idempotent() {
        use crate::prepared_actions::{
            ActionSource, DraftQuotaState, PreparedActionKind, PreparedActionStore,
        };
        use crate::tasks::model::utc_ms_from_local;

        let morning = utc_ms_from_local(2026, 12, 15, 8, 30, TODO_TIME_ZONE);
        let later_same_day = utc_ms_from_local(2026, 12, 15, 11, 0, TODO_TIME_ZONE);
        let next_day = utc_ms_from_local(2026, 12, 16, 8, 30, TODO_TIME_ZONE);

        let candidates = DailyBriefingCandidates {
            waiting_replies: vec![
                WaitingReplyItem {
                    chat_id: "chat-ana".into(),
                    contact: "Ana Sintética".into(),
                },
                WaitingReplyItem {
                    chat_id: "chat-carlos".into(),
                    contact: "Carlos Sintético".into(),
                },
            ],
            open_promises: vec![
                OpenPromiseItem {
                    id: "prom-1".into(),
                    chat_id: "chat-ana".into(),
                    contact: "Ana Sintética".into(),
                    date: Some("2026-12-15".into()),
                    why: None,
                },
                OpenPromiseItem {
                    id: "prom-2".into(),
                    chat_id: "chat-duda".into(),
                    contact: "Duda Sintética".into(),
                    date: None,
                    why: Some("sem_data".into()),
                },
            ],
            waiting_other_items: vec![
                WaitingOtherItem {
                    source: "WhatsApp",
                    target_id: "chat-bruno".into(),
                    contact: "Bruno Sintético".into(),
                    subject: String::new(),
                    elapsed_days: 4,
                },
                WaitingOtherItem {
                    source: "E-mail",
                    target_id: "em-0123456789abcdef".into(),
                    contact: "Eva Sintética".into(),
                    subject: "Proposta revisada".into(),
                    elapsed_days: 3,
                },
            ],
            ..DailyBriefingCandidates::default()
        };

        let actions = prepared_actions_for_summary(&candidates, morning);
        assert_eq!(actions.len(), MAX_DAILY_BRIEFING_ACTIONS);
        assert!(actions.iter().all(|a| {
            a.source == ActionSource::DailyBriefing
                && a.quota_state == DraftQuotaState::Deterministic
        }));
        assert!(actions
            .iter()
            .any(|a| a.kind == PreparedActionKind::WhatsAppApprovalDraft));
        assert!(actions
            .iter()
            .any(|a| a.kind == PreparedActionKind::CreateTaskProposal));
        assert!(actions
            .iter()
            .any(|a| a.kind == PreparedActionKind::FollowUpDraft));

        // Mesmo dia gera exatamente as mesmas chaves de idempotência; na loja não duplica.
        let again = prepared_actions_for_summary(&candidates, later_same_day);
        assert_eq!(
            actions
                .iter()
                .map(|a| &a.idempotency_key)
                .collect::<Vec<_>>(),
            again.iter().map(|a| &a.idempotency_key).collect::<Vec<_>>()
        );

        let store = PreparedActionStore::new();
        for spec in actions.clone() {
            store.propose(spec, morning).unwrap();
        }
        for spec in again {
            store.propose(spec, later_same_day).unwrap();
        }
        assert_eq!(store.list(later_same_day).len(), MAX_DAILY_BRIEFING_ACTIONS);

        // Dia seguinte gera novas chaves.
        let tomorrow = prepared_actions_for_summary(&candidates, next_day);
        assert_ne!(actions[0].idempotency_key, tomorrow[0].idempotency_key);
    }

    #[test]
    fn post_meeting_actions_stage_todos_drafts_fallback_and_deduplicate() {
        use crate::prepared_actions::{
            ActionSource, DraftQuotaState, PreparedActionKind, PreparedActionStore,
            PreparedPayload, DRAFT_TTL_MS,
        };

        let ctx = AfterContext {
            event_key: "ev-abc123".into(),
            title: "Revisão de Projeto".into(),
            chats: vec![ChatCtx {
                name: "Ana Sintética".into(),
                last: Vec::new(),
                waiting: false,
            }],
            mails: vec![MailCtx {
                sender: "ana@pessoal.test".into(),
                subject: "Resumo da revisão".into(),
            }],
            todos: vec![
                AfterTodo {
                    note_id: "n1".into(),
                    todo_id: "t1".into(),
                    note_title: "Ata Revisão".into(),
                    text: "Enviar proposta final".into(),
                    owner: Some("Ana".into()),
                    due: Some("2026-12-22".into()),
                },
                AfterTodo {
                    note_id: "n1".into(),
                    todo_id: "t2".into(),
                    note_title: "Ata Revisão".into(),
                    text: "Revisar escopo semana que vem".into(),
                    owner: None,
                    due: Some("semana que vem".into()),
                },
                // Duplicado: deve ser ignorado.
                AfterTodo {
                    note_id: "n1".into(),
                    todo_id: "t1".into(),
                    note_title: "Ata Revisão".into(),
                    text: "Enviar proposta final".into(),
                    owner: Some("Ana".into()),
                    due: Some("2026-12-22".into()),
                },
            ],
            promises: Vec::new(),
        };

        let specs = prepared_actions_for_after(&ctx, &["c-1".into()], &["m-1".into()]);
        assert_eq!(specs.len(), 4);
        assert!(specs.iter().all(|s| s.source == ActionSource::PostMeeting));
        assert!(specs
            .iter()
            .all(|s| s.quota_state == DraftQuotaState::Deterministic));

        // Todo com data clara preserva YYYY-MM-DD e carrega `note_id`/`todo_id` para back-link.
        match &specs[0].payload {
            PreparedPayload::CreateTaskProposal { task } => {
                assert_eq!(task.due_date.as_deref(), Some("2026-12-22"));
                assert_eq!(task.date_note, None);
                assert_eq!(task.note_id.as_deref(), Some("n1"));
                assert_eq!(task.todo_id.as_deref(), Some("t1"));
            }
            other => panic!("expected CreateTaskProposal, got {other:?}"),
        }
        match &specs[1].payload {
            PreparedPayload::CreateTaskProposal { task } => {
                assert_eq!(task.due_date, None);
                assert_eq!(task.date_note.as_deref(), Some("data_ambigua"));
                assert_eq!(task.note_id.as_deref(), Some("n1"));
                assert_eq!(task.todo_id.as_deref(), Some("t2"));
            }
            other => panic!("expected CreateTaskProposal, got {other:?}"),
        }

        // WhatsApp follow-up e e-mail pessoal têm TTL de 24h e listam os itens combinados
        // deterministicamente (com responsável e prazo claro, sem prazo ambíguo).
        assert_eq!(specs[2].kind, PreparedActionKind::FollowUpDraft);
        assert_eq!(specs[2].ttl_ms, Some(DRAFT_TTL_MS));
        match &specs[2].payload {
            PreparedPayload::FollowUpDraft { draft, .. } => {
                assert!(
                    draft.contains("- Enviar proposta final (responsável: Ana, prazo: 2026-12-22)")
                );
                assert!(draft.contains("- Revisar escopo semana que vem"));
                assert!(!draft.contains("prazo: semana que vem"));
            }
            other => panic!("expected FollowUpDraft, got {other:?}"),
        }
        assert_eq!(specs[3].kind, PreparedActionKind::OpenMailDraft);
        assert_eq!(specs[3].ttl_ms, Some(DRAFT_TTL_MS));
        match &specs[3].payload {
            PreparedPayload::OpenMailDraft { draft, .. } => {
                let body = draft.as_deref().expect("email draft");
                assert!(
                    body.contains("- Enviar proposta final (responsável: Ana, prazo: 2026-12-22)")
                );
                assert!(body.contains("- Revisar escopo semana que vem"));
                assert!(!body.contains("prazo: semana que vem"));
            }
            other => panic!("expected OpenMailDraft, got {other:?}"),
        }

        // Deduplicação idempotente no PreparedActionStore.
        let now = 1_765_000_000_000;
        let store = PreparedActionStore::new();
        for spec in specs.clone() {
            store.propose(spec, now).unwrap();
        }
        for spec in specs {
            store.propose(spec, now + 60_000).unwrap();
        }
        assert_eq!(store.list(now + 60_000).len(), 4);

        // Sem nota nem contato, cria uma única tarefa de follow-up pós-reunião.
        let empty_ctx = AfterContext {
            event_key: "ev-empty".into(),
            title: "Alinhamento rápido".into(),
            ..AfterContext::default()
        };
        let fallback = prepared_actions_for_after(&empty_ctx, &[], &[]);
        assert_eq!(fallback.len(), 1);
        assert_eq!(fallback[0].source, ActionSource::PostMeeting);
        assert_eq!(fallback[0].kind, PreparedActionKind::CreateTaskProposal);
    }

    #[test]
    fn pre_meeting_generic_followup_fallback_is_suppressed_when_after_on() {
        let ctx = Context {
            title: "Call sem contato".into(),
            minutes: 30,
            ..Context::default()
        };
        assert_eq!(
            prepared_actions_for_before_with_after(&ctx, &[], &[], false).len(),
            1
        );
        assert!(
            prepared_actions_for_before_with_after(&ctx, &[], &[], true).is_empty(),
            "quando pós-reunião está ligado, o placeholder genérico antes da reunião não duplica"
        );
    }

    #[test]
    fn schedule_conflicts_overload_and_back_to_back_emit_deterministic_actions() {
        use crate::prepared_actions::{
            ActionSource, DraftQuotaState, PreparedActionKind, PreparedActionStore, PreparedPayload,
        };
        use crate::tasks::model::utc_ms_from_local;

        let morning = utc_ms_from_local(2026, 12, 15, 8, 30, TODO_TIME_ZONE);
        let later_same_day = utc_ms_from_local(2026, 12, 15, 11, 0, TODO_TIME_ZONE);
        let next_day = utc_ms_from_local(2026, 12, 16, 8, 30, TODO_TIME_ZONE);
        let h10 = utc_ms_from_local(2026, 12, 15, 10, 0, TODO_TIME_ZONE);
        let h1030 = utc_ms_from_local(2026, 12, 15, 10, 30, TODO_TIME_ZONE);
        let h14 = utc_ms_from_local(2026, 12, 15, 14, 0, TODO_TIME_ZONE);
        let h16 = utc_ms_from_local(2026, 12, 15, 16, 0, TODO_TIME_ZONE);

        let candidates = DailyBriefingCandidates {
            schedule_conflicts: vec![ConflitoHorario {
                inicio_ms: h10,
                fim_ms: h1030,
                primeiro: "Alinhamento semanal".into(),
                segundo: "Revisão de entrega".into(),
            }],
            schedule_back_to_back: vec![BlocoColado {
                inicio_ms: h14,
                fim_ms: h16,
                quantidade: 3,
            }],
            meeting_minutes_today: 240,
            tasks_active_today: 5,
            day_overloaded: true,
            ..DailyBriefingCandidates::default()
        };

        let actions = prepared_actions_for_summary(&candidates, morning);
        assert_eq!(actions.len(), 3);
        assert!(actions.iter().all(|a| {
            a.source == ActionSource::DailyBriefing
                && a.quota_state == DraftQuotaState::Deterministic
        }));

        // 1. Conflito gera proposta de tarefa de remarcação com prazo de hoje.
        let conflict = &actions[0];
        assert!(conflict
            .idempotency_key
            .starts_with("briefing:2026-12-15:schedule-conflict:"));
        assert_eq!(conflict.kind, PreparedActionKind::CreateTaskProposal);
        assert!(conflict.title.contains("10:00–10:30"));
        assert!(conflict.context.contains("Alinhamento semanal"));
        assert!(conflict.context.contains("Revisão de entrega"));
        match &conflict.payload {
            PreparedPayload::CreateTaskProposal { task } => {
                assert_eq!(task.due_date.as_deref(), Some("2026-12-15"));
                assert!(task.title.contains("10:00"));
            }
            other => panic!("esperava CreateTaskProposal, veio {other:?}"),
        }

        // 2. Dia sobrecarregado gera ação de inspeção para revisar tarefas.
        let overload = &actions[1];
        assert_eq!(
            overload.idempotency_key,
            "briefing:2026-12-15:schedule-overload"
        );
        assert_eq!(overload.kind, PreparedActionKind::InspectTarget);
        assert!(overload.context.contains("4h"));
        assert!(overload.context.contains("5 tarefas"));
        match &overload.payload {
            PreparedPayload::InspectTarget { route, .. } => assert_eq!(route, "tasks"),
            other => panic!("esperava InspectTarget, veio {other:?}"),
        }

        // 3. Bloco colado gera ação de inspeção para a agenda.
        let b2b = &actions[2];
        assert!(b2b
            .idempotency_key
            .starts_with("briefing:2026-12-15:schedule-back-to-back:"));
        assert_eq!(b2b.kind, PreparedActionKind::InspectTarget);
        assert!(b2b.title.contains("14:00–16:00"));
        match &b2b.payload {
            PreparedPayload::InspectTarget { route, .. } => assert_eq!(route, "agenda"),
            other => panic!("esperava InspectTarget, veio {other:?}"),
        }

        // Mesmo dia gera chaves idênticas; dispensar impede reaparecer no mesmo dia.
        let again = prepared_actions_for_summary(&candidates, later_same_day);
        assert_eq!(
            actions
                .iter()
                .map(|a| &a.idempotency_key)
                .collect::<Vec<_>>(),
            again.iter().map(|a| &a.idempotency_key).collect::<Vec<_>>()
        );

        let store = PreparedActionStore::new();
        let mut first_views = Vec::new();
        for spec in actions.clone() {
            first_views.push(store.propose(spec, morning).unwrap());
        }
        let overload_card = &first_views[1];
        let token = overload_card.decision_token.clone().unwrap();
        let dismissed = store
            .dismiss(&overload_card.id, &token, later_same_day)
            .unwrap();
        assert_eq!(dismissed.state, crate::action_cards::CardState::Denied);
        assert!(dismissed.receipt.is_some());

        // Novo ciclo no mesmo dia não reabre o cartão dispensado nem duplica os demais.
        for spec in again {
            let _ = store.propose(spec, later_same_day);
        }
        let awaiting_count = store
            .list(later_same_day)
            .iter()
            .filter(|v| v.state == crate::action_cards::CardState::Awaiting)
            .count();
        assert_eq!(awaiting_count, 2);

        // Dia seguinte gera novas chaves de idempotência.
        let tomorrow = prepared_actions_for_summary(&candidates, next_day);
        assert_ne!(actions[0].idempotency_key, tomorrow[0].idempotency_key);
        assert_eq!(
            tomorrow[1].idempotency_key,
            "briefing:2026-12-16:schedule-overload"
        );
    }

    #[test]
    fn schedule_overload_without_tasks_targets_agenda_and_interleaves_under_cap() {
        use crate::prepared_actions::{PreparedActionKind, PreparedPayload};
        use crate::tasks::model::utc_ms_from_local;

        let morning = utc_ms_from_local(2026, 12, 15, 8, 30, TODO_TIME_ZONE);
        let candidates = DailyBriefingCandidates {
            waiting_replies: vec![WaitingReplyItem {
                chat_id: "chat-ana".into(),
                contact: "Ana Sintética".into(),
            }],
            open_promises: vec![OpenPromiseItem {
                id: "prom-1".into(),
                chat_id: "chat-ana".into(),
                contact: "Ana Sintética".into(),
                date: Some("2026-12-15".into()),
                why: None,
            }],
            waiting_other_items: vec![
                WaitingOtherItem {
                    source: "WhatsApp",
                    target_id: "chat-bruno".into(),
                    contact: "Bruno Sintético".into(),
                    subject: String::new(),
                    elapsed_days: 3,
                },
                WaitingOtherItem {
                    source: "E-mail",
                    target_id: "em-123".into(),
                    contact: "Eva Sintética".into(),
                    subject: "Revisão".into(),
                    elapsed_days: 2,
                },
            ],
            meeting_minutes_today: 330,
            tasks_active_today: 0,
            day_overloaded: true,
            ..DailyBriefingCandidates::default()
        };

        let actions = prepared_actions_for_summary(&candidates, morning);
        assert_eq!(actions.len(), MAX_DAILY_BRIEFING_ACTIONS);
        let overload = actions
            .iter()
            .find(|a| a.idempotency_key == "briefing:2026-12-15:schedule-overload")
            .expect("sobrecarga da agenda entra no teto diário intercalado");
        assert_eq!(overload.kind, PreparedActionKind::InspectTarget);
        assert_eq!(overload.action_label, "Ver agenda");
        match &overload.payload {
            PreparedPayload::InspectTarget { route, .. } => assert_eq!(route, "agenda"),
            other => panic!("esperava InspectTarget, veio {other:?}"),
        }
    }

    #[test]
    fn vigia_resumo_never_calls_any_llm_or_brain() {
        let code = include_str!("resumo.rs")
            .split("#[cfg(test)]")
            .next()
            .unwrap();
        for forbidden in [
            "SystemBrain",
            "complete_summary",
            "falas::",
            "claude::",
            "chatgpt::",
            "openai_compat::",
        ] {
            assert!(
                !code.contains(forbidden),
                "vigia must not call LLM: {forbidden}"
            );
        }
    }

    #[test]
    fn before_and_after_text_render_structured_promise_details() {
        let promise = PromiseCtx {
            channel: "email".to_string(),
            date: Some("2026-12-25".to_string()),
            status: "aberta".to_string(),
        };
        let ctx = Context {
            title: "Alinhamento Q1".to_string(),
            minutes: 10,
            promises: vec![promise.clone()],
            ..Context::default()
        };
        let before = before_text(&ctx);
        assert!(before.contains("E-mail"), "before={before}");
        assert!(before.contains("2026-12-25"), "before={before}");

        let after_ctx = AfterContext {
            event_key: "ev-1".to_string(),
            title: "Alinhamento Q1".to_string(),
            chats: Vec::new(),
            mails: Vec::new(),
            todos: Vec::new(),
            promises: vec![promise],
        };
        let after = after_text(&after_ctx);
        assert!(after.contains("E-mail"), "after={after}");
        assert!(after.contains("2026-12-25"), "after={after}");
    }

    #[test]
    fn pre_meeting_actions_scope_idempotency_keys_by_event_occurrence() {
        use crate::prepared_actions::{PreparedActionError, PreparedActionStore};

        let make_rich_ctx = |event_key: &str| Context {
            event_key: event_key.to_string(),
            title: "Alinhamento Semanal".to_string(),
            minutes: 15,
            chats: vec![
                ChatCtx {
                    name: "Ana Sintética".to_string(),
                    last: vec![(false, "olá".to_string())],
                    waiting: true,
                },
                ChatCtx {
                    name: "Bruno Sintético".to_string(),
                    last: vec![(true, "mandei".to_string())],
                    waiting: false,
                },
            ],
            mails: vec![MailCtx {
                sender: "Ana Sintética".to_string(),
                subject: "Pauta semanal".to_string(),
            }],
            promises: vec![PromiseCtx {
                channel: "whatsapp".to_string(),
                date: None,
                status: "open".to_string(),
            }],
            ..Context::default()
        };
        let chat_ids = vec!["chat-ana".to_string(), "chat-bruno".to_string()];
        let mail_ids = vec!["mail-1".to_string()];

        let occ1 = prepared_actions_for_before_with_after(
            &make_rich_ctx("ev-oc-1"),
            &chat_ids,
            &mail_ids,
            false,
        );
        let occ2 = prepared_actions_for_before_with_after(
            &make_rich_ctx("ev-oc-2"),
            &chat_ids,
            &mail_ids,
            false,
        );

        assert_eq!(occ1.len(), 4);
        assert_eq!(occ2.len(), 4);
        assert_eq!(
            occ1[0].idempotency_key,
            "before:ev-oc-1:wa-reply:Alinhamento Semanal:chat-ana"
        );
        assert_eq!(
            occ1[1].idempotency_key,
            "before:ev-oc-1:wa-cobrar:Alinhamento Semanal:chat-bruno"
        );
        assert_eq!(
            occ1[2].idempotency_key,
            "before:ev-oc-1:mail:Alinhamento Semanal:mail-1"
        );
        assert_eq!(
            occ1[3].idempotency_key,
            "before:ev-oc-1:promise-task:Alinhamento Semanal"
        );

        for (a, b) in occ1.iter().zip(occ2.iter()) {
            assert_ne!(a.idempotency_key, b.idempotency_key);
        }

        let store = PreparedActionStore::new();
        let now = 1_765_000_000_000;

        // Ocorrência 1: dispensa os 3 rascunhos e confirma/executa a tarefa de promessa.
        for spec in occ1.iter().take(3) {
            let view = store
                .propose(spec.clone(), now)
                .expect("propose occ1 draft");
            let tok = view.decision_token.expect("decision token");
            store
                .dismiss(&view.id, &tok, now + 10)
                .expect("dismiss occ1");
        }
        let promise_view = store
            .propose(occ1[3].clone(), now)
            .expect("propose occ1 promise task");
        let promise_tok = promise_view.decision_token.expect("promise token");
        store
            .confirm_task_with(
                &promise_view.id,
                &promise_tok,
                now + 10,
                || Ok::<String, String>("task-occ1".to_string()),
                |id| Some(id.clone()),
            )
            .expect("confirm occ1 promise task");

        // Repropor a mesma ocorrência 1 continua bloqueado com AlreadyExecuted.
        for spec in &occ1 {
            assert_eq!(
                store.propose(spec.clone(), now + 20),
                Err(PreparedActionError::AlreadyExecuted)
            );
        }

        // Ocorrência 2 da mesma reunião recorrente passa normalmente em PreparedActionStore::propose.
        for spec in &occ2 {
            store
                .propose(spec.clone(), now + 30)
                .expect("occ2 deve ser aceita mesmo após decisão na occ1");
        }

        // Fallback prep-task também é isolado por ocorrência.
        let prep1 = prepared_actions_for_before_with_after(
            &Context {
                event_key: "ev-prep-1".to_string(),
                title: "Alinhamento Semanal".to_string(),
                minutes: 10,
                ..Context::default()
            },
            &[],
            &[],
            false,
        );
        let prep2 = prepared_actions_for_before_with_after(
            &Context {
                event_key: "  ev-prep-2  ".to_string(),
                title: "Alinhamento Semanal".to_string(),
                minutes: 10,
                ..Context::default()
            },
            &[],
            &[],
            false,
        );
        assert_eq!(prep1.len(), 1);
        assert_eq!(prep2.len(), 1);
        assert_eq!(
            prep1[0].idempotency_key,
            "before:ev-prep-1:prep-task:Alinhamento Semanal"
        );
        assert_eq!(
            prep2[0].idempotency_key,
            "before:ev-prep-2:prep-task:Alinhamento Semanal"
        );

        let prep_view = store.propose(prep1[0].clone(), now).expect("propose prep1");
        let prep_tok = prep_view.decision_token.expect("prep1 token");
        store
            .dismiss(&prep_view.id, &prep_tok, now + 10)
            .expect("dismiss prep1");
        assert_eq!(
            store.propose(prep1[0].clone(), now + 20),
            Err(PreparedActionError::AlreadyExecuted)
        );
        store
            .propose(prep2[0].clone(), now + 30)
            .expect("prep2 deve ser aceita após dispensa de prep1");
    }

    #[test]
    fn pre_meeting_actions_fall_back_to_title_short_when_event_key_is_blank() {
        let ctx_empty = Context {
            event_key: String::new(),
            title: "Revisão Semanal".to_string(),
            minutes: 15,
            ..Context::default()
        };
        let ctx_spaces = Context {
            event_key: "   ".to_string(),
            title: "Revisão Semanal".to_string(),
            minutes: 15,
            ..Context::default()
        };
        let a = prepared_actions_for_before_with_after(&ctx_empty, &[], &[], false);
        let b = prepared_actions_for_before_with_after(&ctx_spaces, &[], &[], false);
        assert_eq!(a.len(), 1);
        assert_eq!(b.len(), 1);
        assert_eq!(
            a[0].idempotency_key,
            "before:Revisão Semanal:prep-task:Revisão Semanal"
        );
        assert_eq!(b[0].idempotency_key, a[0].idempotency_key);
    }
}
