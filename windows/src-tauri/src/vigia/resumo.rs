// Os textos do resumo do dia (J9.1) e do aviso antes do compromisso (J9.4): funções puras, sem
// modelo e sem E/S. Vão para o chat "Mensagem para você mesmo" (só o próprio número do dono, pelo
// envio da J7), então ficam em português como as respostas de `chat_proprio`. O resumo leva só
// contagens; o contexto do compromisso leva trechos curtos das últimas mensagens.

use serde::{Deserialize, Serialize};

use crate::text_fold::fold_pt;

/// Quanto de uma frase de conversa vai ao aviso antes do compromisso.
const SNIPPET_CHARS: usize = 80;
const MAX_CHATS: usize = 2;
const MAX_MESSAGES: usize = 3;
const MAX_TASKS: usize = 3;
const MAX_MAILS: usize = 3;
const MAX_NOTES: usize = 3;
pub const MAX_WAITING_OTHER_ITEMS: usize = 5;

/// Um item aguardando resposta do outro no resumo do dia (WhatsApp ou e-mail pessoal).
/// Nunca vai para disco (fica só em memória ao montar o texto) e nunca leva corpo nem endereço cru.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WaitingOtherItem {
    /// Rótulo opaco da origem: `"WhatsApp"` ou `"E-mail"`.
    pub source: &'static str,
    /// Nome do contato ou destinatário.
    pub contact: String,
    /// Trecho curto do assunto (só em e-mail; vazio em WhatsApp).
    pub subject: String,
    /// Dias corridos desde a última mensagem enviada pelo dono.
    pub elapsed_days: i64,
}

/// As contagens do resumo. `None` é "essa fonte não respondeu" (nunca vira zero).
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Counts {
    pub waiting: Option<usize>,
    pub waiting_other: Option<usize>,
    pub email_waiting_other: Option<usize>,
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

/// Uma linha do aviso dos vigias. O CI leva o repositório, o commit curto e o workflow (nada de
/// código ou log); os outros são frases fixas.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum AlertLine {
    Message,
    Mail,
    Ci {
        repo: String,
        sha: String,
        workflow: String,
    },
    Task,
    Quota,
    Disabled,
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

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Context {
    pub title: String,
    pub minutes: i64,
    pub chats: Vec<ChatCtx>,
    pub tasks: Vec<String>,
    pub mails: Vec<MailCtx>,
    pub notes: Vec<NoteCtx>,
    pub promises: usize,
    pub memoria_bloco: Option<String>,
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
    if c.promises > 0 {
        any = true;
        out.push_str(&format!(
            "\nPromessas em aberto com essa pessoa: {}",
            c.promises
        ));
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

/// Constrói ações preparadas 100 % determinísticas (zero chamadas ao modelo) para alertas dos vigias.
pub fn prepared_actions_for_alerts(
    lines: &[AlertLine],
    at_ms: i64,
) -> Vec<crate::prepared_actions::PreparedActionSpec> {
    use crate::prepared_actions::{
        ActionSource, DraftQuotaState, PreparedActionKind, PreparedActionSpec, PreparedPayload,
        TaskDraftPayload,
    };
    let mut out = Vec::new();
    for (idx, line) in lines.iter().enumerate() {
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
                        },
                    },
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
                });
            }
        }
    }
    out
}

/// Constrói ações preparadas 100 % determinísticas (L-DU10 e L-DU11, zero LLM) para o resumo
/// antes de uma reunião: responder/cobrar conversa ligada, abrir rascunho de e-mail ligado ou
/// criar tarefa de acompanhamento para promessas/pauta.
pub fn prepared_actions_for_before(
    c: &Context,
    chat_ids: &[String],
    mail_card_ids: &[String],
) -> Vec<crate::prepared_actions::PreparedActionSpec> {
    use crate::prepared_actions::{
        ActionSource, DraftQuotaState, PreparedActionKind, PreparedActionSpec, PreparedPayload,
        TaskDraftPayload, DRAFT_TTL_MS,
    };
    let mut out = Vec::new();
    let title_short = short(&c.title, SNIPPET_CHARS);
    let mins = c.minutes.max(1);

    for (idx, chat) in c.chats.iter().take(MAX_CHATS).enumerate() {
        let Some(chat_id) = chat_ids.get(idx).filter(|id| !id.is_empty()) else {
            continue;
        };
        let name = short(&chat.name, 40);
        if chat.waiting {
            out.push(PreparedActionSpec {
                idempotency_key: format!("before:wa-reply:{title_short}:{chat_id}"),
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
            });
        } else {
            // L-DU10: quando o dono falou por último, prepara rascunho de cobrança ("Cobrar").
            out.push(PreparedActionSpec {
                idempotency_key: format!("before:wa-cobrar:{title_short}:{chat_id}"),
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
            idempotency_key: format!("before:mail:{title_short}:{mail_id}"),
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
        });
    }

    if c.promises > 0 {
        out.push(PreparedActionSpec {
            idempotency_key: format!("before:promise-task:{title_short}"),
            source: ActionSource::PreMeeting,
            kind: PreparedActionKind::CreateTaskProposal,
            title: format!("Promessas em aberto ({}) — {title_short}", c.promises),
            context: format!("Reunião em {mins} min. Crie uma tarefa para acompanhar o retorno."),
            action_label: "Criar tarefa".to_string(),
            quota_state: DraftQuotaState::Deterministic,
            ttl_ms: None,
            payload: PreparedPayload::CreateTaskProposal {
                task: TaskDraftPayload {
                    title: format!("Resolver pendências de {title_short}"),
                    due_date: None,
                    date_note: Some("sem_data".to_string()),
                },
            },
        });
    } else if out.is_empty() {
        out.push(PreparedActionSpec {
            idempotency_key: format!("before:prep-task:{title_short}"),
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
                },
            },
        });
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
            waiting_other_items: vec![
                WaitingOtherItem {
                    source: "WhatsApp",
                    contact: "Ana Sintética".into(),
                    subject: String::new(),
                    elapsed_days: 4,
                },
                WaitingOtherItem {
                    source: "E-mail",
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
    }

    #[test]
    fn ci_and_builds_lines_only_appear_when_there_is_something_to_say() {
        let text = summary_text(&Counts::default());
        assert!(!text.contains("CI:") && !text.contains("Builds"));
        assert!(text.contains("Conversas esperando resposta: sem leitura"));
        assert!(text.contains("Conversas esperando resposta do outro: sem leitura"));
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
            promises: 1,
            memoria_bloco: None,
        };
        let text = before_text(&ctx);
        assert!(text.starts_with("Em 30 min: Reunião com Ana."));
        assert!(text.contains("Últimas mensagens com Ana Sintética (espera resposta sua):"));
        assert!(!text.contains("- Ana Sintética: m1"), "só as 3 últimas");
        assert!(text.contains("- Você: m2") && text.contains("- Você: m4"));
        assert!(text.contains("Tarefas ligadas:\n- Enviar o contrato à Ana"));
        assert!(text.contains("E-mails relacionados:\n- Ana Sintética · Contrato atualizado"));
        assert!(text.contains("Promessas em aberto com essa pessoa: 1"));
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

        let ctx = Context {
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
            promises: 1,
            memoria_bloco: None,
        };
        let before_actions = prepared_actions_for_before(
            &ctx,
            &["chat-ana".into(), "chat-bruno".into()],
            &["mail-1234567890abcdef".into()],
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
}
