// Os textos do resumo do dia (J9.1) e do aviso antes do compromisso (J9.4): funções puras, sem
// modelo e sem E/S. Vão para o chat "Mensagem para você mesmo" (só o próprio número do dono, pelo
// envio da J7), então ficam em português como as respostas de `chat_proprio`. O resumo leva só
// contagens; o contexto do compromisso leva trechos curtos das últimas mensagens.

use serde::{Deserialize, Serialize};

use crate::chat_proprio::comando::fold;

/// Quanto de uma frase de conversa vai ao aviso antes do compromisso.
const SNIPPET_CHARS: usize = 80;
const MAX_CHATS: usize = 2;
const MAX_MESSAGES: usize = 3;
const MAX_TASKS: usize = 3;
const MAX_MAILS: usize = 3;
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

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Context {
    pub title: String,
    pub minutes: i64,
    pub chats: Vec<ChatCtx>,
    pub tasks: Vec<String>,
    pub mails: Vec<MailCtx>,
    pub promises: usize,
}

const STOP: &[&str] = &[
    "com", "para", "reuniao", "call", "meet", "meeting", "entre", "sobre", "the", "and", "with",
    "chamada", "cafe", "almoco", "visita",
];

pub fn words(text: &str) -> Vec<String> {
    fold(text)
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
    if c.promises > 0 {
        any = true;
        out.push_str(&format!(
            "\nPromessas em aberto com essa pessoa: {}",
            c.promises
        ));
    }
    if !any {
        out.push_str("\nNão achei conversa, tarefa ou promessa ligada.");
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
            promises: 1,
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
}
