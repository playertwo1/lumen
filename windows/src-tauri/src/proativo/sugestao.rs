// As regras de sugestão (J6.3, D22, D28): WhatsApp, e-mail pessoal, tarefas e rotinas manuais;
// 100% determinísticas e em memória, sem chamada de modelo e sem timer.
// Sugestão nunca grava nada: vira um cartão que o dono dispensa ou envia para revisão no Hub.
//
// - WhatsApp (`rot-wa:<hash>`): respostas semelhantes em 3 semanas diferentes (mascarando datas,
//   horas, números, links e saudações curtas).
// - E-mail (`rot-mail:<hash>`): assuntos enviados semelhantes para o mesmo destinatário (hash opaco)
//   em 3 semanas diferentes -> propõe rotina somente rascunho.
// - Tarefas (`rot-task:<hash>`): títulos semelhantes criados em 3 semanas diferentes -> propõe
//   rotina com `tarefas_propor`.
// - Rotina manual (`rot-manual:<hash>`): rotina aprovada sem horário executada manualmente em
//   3 semanas diferentes no mesmo dia da semana e janela de ±1 hora -> propõe adicionar `Horario`.

use std::collections::{BTreeMap, BTreeSet};

use crate::text_fold::fold_pt_trimmed;

/// Respostas curtas ("ok", "obrigado") não contam: ninguém "responde isso toda semana".
pub const MIN_CHARS: usize = 20;
/// Assuntos/títulos muito curtos ("oi", "teste") não viram sugestão de rotina.
pub const MIN_SHORT_CHARS: usize = 6;
/// Em quantas semanas diferentes o padrão precisa aparecer.
pub const MIN_WEEKS: usize = 3;
/// Só as últimas semanas contam.
pub const WINDOW_WEEKS: i64 = 8;
const DAY_MS: i64 = 86_400_000;
/// Limiar de similaridade de Jaccard em fração exata (2/3 ≈ 0,667).
const JACCARD_NUM: usize = 2;
const JACCARD_DEN: usize = 3;

/// Uma mensagem do dono no WhatsApp: conversa (id opaco), id da mensagem, instante e texto.
pub struct Mine<'a> {
    pub chat_id: &'a str,
    pub msg_id: &'a str,
    pub ts: i64,
    pub text: &'a str,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Repeat {
    /// Chave estável da sugestão (`rot-wa:<16 hex>`).
    pub key: String,
    /// A ocorrência mais nova, para mostrar a frase na tela do Hub.
    pub chat_id: String,
    pub msg_id: String,
    pub weeks: usize,
}

/// Resumo leve em memória de um e-mail pessoal enviado (sem corpo nem endereço cru).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SentEmail<'a> {
    pub thread_id: &'a str,
    pub msg_id: &'a str,
    pub recipient_hash: &'a str,
    pub subject: &'a str,
    pub ts: i64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct EmailRepeat {
    /// Chave estável da sugestão (`rot-mail:<16 hex>`).
    pub key: String,
    pub thread_id: String,
    pub msg_id: String,
    pub recipient_hash: String,
    pub ts: i64,
    pub weeks: usize,
}

/// Resumo leve em memória de uma tarefa criada pelo dono.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TaskSample {
    pub task_id: String,
    pub title: String,
    pub ts: i64,
    pub has_recurrence: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TaskRepeat {
    /// Chave estável da sugestão (`rot-task:<16 hex>`).
    pub key: String,
    pub task_id: String,
    pub ts: i64,
    pub weeks: usize,
}

/// Resumo leve em memória de uma execução manual de rotina aprovada sem horário.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ManualRun {
    pub routine_id: String,
    pub week: i64,
    pub weekday: u8,
    pub hour: u8,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ManualRepeat {
    /// Chave estável da sugestão (`rot-manual:<16 hex>`).
    pub key: String,
    pub routine_id: String,
    pub weekday: u8,
    pub hour: u8,
    pub weeks: usize,
}

/// A semana (de segunda a domingo) de um instante, contada desde 1970.
pub fn week_of(ts: i64) -> i64 {
    (ts.div_euclid(DAY_MS) + 3).div_euclid(7)
}

fn hash_with_prefix(prefix: &str, seed: &str) -> String {
    let digest = ring::digest::digest(&ring::digest::SHA256, seed.as_bytes());
    let hex: String = digest.as_ref()[..8]
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    format!("{prefix}:{hex}")
}

fn trim_edge_punct(token: &str) -> &str {
    token.trim_matches(|c: char| {
        matches!(
            c,
            '.' | ','
                | '!'
                | '?'
                | ';'
                | ':'
                | '('
                | ')'
                | '['
                | ']'
                | '{'
                | '}'
                | '"'
                | '\''
                | '“'
                | '”'
                | '‘'
                | '’'
                | '—'
                | '–'
                | '-'
        )
    })
}

fn ends_with_vocative_punct(token: &str) -> bool {
    token.ends_with(',')
        || token.ends_with('!')
        || token.ends_with('.')
        || token.ends_with(':')
        || token.ends_with('-')
        || token.ends_with('?')
}

fn is_url_token(token: &str) -> bool {
    let t = trim_edge_punct(token);
    t.starts_with("http://")
        || t.starts_with("https://")
        || t.starts_with("www.")
        || t.contains("://")
        || (t.contains('/')
            && (t.contains(".com")
                || t.contains(".br")
                || t.contains(".org")
                || t.contains(".net")
                || t.contains(".io")
                || t.contains(".us")))
}

fn is_date_token(t: &str) -> bool {
    let bytes = t.as_bytes();
    // dd/mm ou dd/mm/aa ou dd/mm/aaaa ou dd-mm-aaaa ou dd.mm.aaaa
    for sep in ['/', '-', '.'] {
        let parts: Vec<&str> = t.split(sep).collect();
        if parts.len() == 2
            && (1..=2).contains(&parts[0].len())
            && (1..=2).contains(&parts[1].len())
            && parts.iter().all(|p| p.bytes().all(|b| b.is_ascii_digit()))
        {
            if let (Ok(a), Ok(b)) = (parts[0].parse::<u32>(), parts[1].parse::<u32>()) {
                if (1..=31).contains(&a) && (1..=12).contains(&b) {
                    return true;
                }
            }
        }
        if parts.len() == 3 && parts.iter().all(|p| p.bytes().all(|b| b.is_ascii_digit())) {
            let dmy = (1..=2).contains(&parts[0].len())
                && (1..=2).contains(&parts[1].len())
                && (parts[2].len() == 2 || parts[2].len() == 4);
            let ymd = parts[0].len() == 4
                && (1..=2).contains(&parts[1].len())
                && (1..=2).contains(&parts[2].len());
            if dmy || ymd {
                return true;
            }
        }
    }
    let _ = bytes;
    false
}

fn is_time_token(t: &str) -> bool {
    if let Some((h, rest)) = t.split_once(':') {
        let m = rest.split(':').next().unwrap_or("");
        if (1..=2).contains(&h.len())
            && m.len() == 2
            && h.bytes().all(|b| b.is_ascii_digit())
            && m.bytes().all(|b| b.is_ascii_digit())
        {
            if let (Ok(hh), Ok(mm)) = (h.parse::<u32>(), m.parse::<u32>()) {
                return hh <= 23 && mm <= 59;
            }
        }
    }
    if let Some((h, m)) = t.split_once('h') {
        if !h.is_empty()
            && h.len() <= 2
            && h.bytes().all(|b| b.is_ascii_digit())
            && (m.is_empty() || (m.len() <= 2 && m.bytes().all(|b| b.is_ascii_digit())))
        {
            if let Ok(hh) = h.parse::<u32>() {
                let mm = if m.is_empty() {
                    0
                } else {
                    m.parse::<u32>().unwrap_or(99)
                };
                return hh <= 23 && mm <= 59;
            }
        }
    }
    false
}

fn is_number_token(t: &str) -> bool {
    let s = t
        .strip_prefix("r$")
        .or_else(|| t.strip_prefix('#'))
        .or_else(|| t.strip_prefix('+'))
        .or_else(|| t.strip_prefix('-'))
        .unwrap_or(t);
    let s = s.strip_suffix('%').unwrap_or(s);
    if s.is_empty() {
        return false;
    }
    let mut has_digit = false;
    for b in s.bytes() {
        if b.is_ascii_digit() {
            has_digit = true;
        } else if !matches!(b, b'.' | b',') {
            return false;
        }
    }
    has_digit
}

fn strip_leading_greetings<'a>(tokens: &'a [&'a str]) -> &'a [&'a str] {
    let mut i = 0usize;
    for _ in 0..2 {
        if i >= tokens.len() {
            break;
        }
        let w0 = trim_edge_punct(tokens[i]);
        let w1 = tokens.get(i + 1).map(|t| trim_edge_punct(t)).unwrap_or("");
        let two_word = matches!(
            (w0, w1),
            ("bom", "dia")
                | ("boa", "tarde")
                | ("boa", "noite")
                | ("tudo", "bem")
                | ("tudo", "certo")
                | ("tudo", "bom")
        );
        let one_word = matches!(
            w0,
            "oi" | "ola" | "oie" | "opa" | "fala" | "salve" | "eae" | "eai"
        );
        if two_word {
            let ended = ends_with_vocative_punct(tokens[i + 1]);
            i += 2;
            if !ended
                && i < tokens.len()
                && ends_with_vocative_punct(tokens[i])
                && i + 1 < tokens.len()
            {
                i += 1;
            }
        } else if one_word {
            let ended = ends_with_vocative_punct(tokens[i]);
            i += 1;
            if !ended
                && i < tokens.len()
                && ends_with_vocative_punct(tokens[i])
                && i + 1 < tokens.len()
            {
                i += 1;
            }
        } else {
            break;
        }
    }
    &tokens[i..]
}

fn strip_subject_prefixes(folded: &str) -> &str {
    let mut s = folded.trim_start();
    loop {
        let next = s
            .strip_prefix("re:")
            .or_else(|| s.strip_prefix("fwd:"))
            .or_else(|| s.strip_prefix("fw:"))
            .or_else(|| s.strip_prefix("enc:"))
            .or_else(|| s.strip_prefix("res:"));
        match next {
            Some(rest) => s = rest.trim_start(),
            None => return s,
        }
    }
}

/// Canonicaliza texto livre em um conjunto ordenado de tokens, mascarando URLs, datas, horas,
/// números e (opcionalmente) saudações curtas iniciais.
pub(crate) fn canonical_tokens(
    raw: &str,
    strip_greetings: bool,
    strip_mail_prefix: bool,
) -> BTreeSet<String> {
    let folded = fold_pt_trimmed(raw);
    let body = if strip_mail_prefix {
        strip_subject_prefixes(&folded)
    } else {
        folded.as_str()
    };
    let raw_tokens: Vec<&str> = body.split_whitespace().collect();
    let slice = if strip_greetings {
        strip_leading_greetings(&raw_tokens)
    } else {
        raw_tokens.as_slice()
    };
    let mut out = BTreeSet::new();
    for &tok in slice {
        if is_url_token(tok) {
            out.insert("<url>".to_string());
            continue;
        }
        let clean = trim_edge_punct(tok);
        if clean.is_empty() {
            continue;
        }
        if is_date_token(clean) {
            out.insert("<data>".to_string());
        } else if is_time_token(clean) {
            out.insert("<hora>".to_string());
        } else if is_number_token(clean) {
            out.insert("<num>".to_string());
        } else {
            out.insert(clean.to_string());
        }
    }
    out
}

fn content_token_count(tokens: &BTreeSet<String>) -> usize {
    tokens.iter().filter(|t| !t.starts_with('<')).count()
}

fn jaccard_meets_threshold(a: &BTreeSet<String>, b: &BTreeSet<String>) -> bool {
    if a.is_empty() || b.is_empty() {
        return false;
    }
    let inter = a.intersection(b).count();
    let union = a.len() + b.len() - inter;
    union > 0 && inter * JACCARD_DEN >= union * JACCARD_NUM
}

struct ExactBucket<M> {
    tokens: BTreeSet<String>,
    weeks: BTreeSet<i64>,
    latest_ts: i64,
    latest_meta: M,
}

struct Cluster<M> {
    anchor: BTreeSet<String>,
    token_weeks: BTreeMap<String, BTreeSet<i64>>,
    weeks: BTreeSet<i64>,
    latest_ts: i64,
    latest_meta: M,
}

fn cluster_buckets<M: Clone>(
    buckets: BTreeMap<String, ExactBucket<M>>,
) -> Vec<(String, usize, i64, M)> {
    let mut clusters: Vec<Cluster<M>> = Vec::new();
    for (_, bucket) in buckets {
        if let Some(cluster) = clusters
            .iter_mut()
            .find(|c| jaccard_meets_threshold(&c.anchor, &bucket.tokens))
        {
            for t in &bucket.tokens {
                cluster
                    .token_weeks
                    .entry(t.clone())
                    .or_default()
                    .extend(bucket.weeks.iter().copied());
            }
            cluster.weeks.extend(bucket.weeks.iter().copied());
            if bucket.latest_ts > cluster.latest_ts {
                cluster.latest_ts = bucket.latest_ts;
                cluster.latest_meta = bucket.latest_meta;
            }
        } else {
            let mut token_weeks = BTreeMap::new();
            for t in &bucket.tokens {
                token_weeks.insert(t.clone(), bucket.weeks.clone());
            }
            clusters.push(Cluster {
                anchor: bucket.tokens,
                token_weeks,
                weeks: bucket.weeks,
                latest_ts: bucket.latest_ts,
                latest_meta: bucket.latest_meta,
            });
        }
    }
    clusters
        .into_iter()
        .filter(|c| c.weeks.len() >= MIN_WEEKS)
        .map(|c| {
            let min_presence = c.weeks.len().div_ceil(2);
            let mut core: Vec<&str> = c
                .token_weeks
                .iter()
                .filter(|(_, ws)| ws.len() >= min_presence)
                .map(|(t, _)| t.as_str())
                .collect();
            if core.is_empty() {
                core = c.anchor.iter().map(String::as_str).collect();
            }
            core.sort_unstable();
            (core.join(" "), c.weeks.len(), c.latest_ts, c.latest_meta)
        })
        .collect()
}

/// As respostas do dono no WhatsApp que se repetem (mesmo modelo canônico / Jaccard) em
/// `MIN_WEEKS` semanas diferentes das últimas `WINDOW_WEEKS`.
pub fn repeated(messages: &[Mine], now_ms: i64) -> Vec<Repeat> {
    let this_week = week_of(now_ms);
    let mut buckets: BTreeMap<String, ExactBucket<(String, String)>> = BTreeMap::new();
    for m in messages {
        let week = week_of(m.ts);
        if m.ts > now_ms || this_week - week >= WINDOW_WEEKS {
            continue;
        }
        let folded = fold_pt_trimmed(m.text);
        if folded.chars().count() < MIN_CHARS || folded.starts_with('[') {
            continue;
        }
        let tokens = canonical_tokens(m.text, true, false);
        if content_token_count(&tokens) < 3 {
            continue;
        }
        let sig = tokens.iter().cloned().collect::<Vec<_>>().join(" ");
        let entry = buckets.entry(sig).or_insert_with(|| ExactBucket {
            tokens,
            weeks: BTreeSet::new(),
            latest_ts: i64::MIN,
            latest_meta: (String::new(), String::new()),
        });
        entry.weeks.insert(week);
        if m.ts > entry.latest_ts {
            entry.latest_ts = m.ts;
            entry.latest_meta = (m.chat_id.to_string(), m.msg_id.to_string());
        }
    }
    cluster_buckets(buckets)
        .into_iter()
        .map(|(sig, weeks, _, (chat_id, msg_id))| Repeat {
            key: hash_with_prefix("rot-wa", &sig),
            chat_id,
            msg_id,
            weeks,
        })
        .collect()
}

/// E-mails enviados pelo dono com assunto semelhante para o mesmo destinatário (hash opaco) em
/// `MIN_WEEKS` semanas diferentes das últimas `WINDOW_WEEKS`.
pub fn repeated_emails(emails: &[SentEmail], now_ms: i64) -> Vec<EmailRepeat> {
    let this_week = week_of(now_ms);
    let mut by_recipient: BTreeMap<String, BTreeMap<String, ExactBucket<(String, String)>>> =
        BTreeMap::new();
    for e in emails {
        let week = week_of(e.ts);
        if e.ts <= 0 || e.ts > now_ms || this_week - week >= WINDOW_WEEKS {
            continue;
        }
        if e.recipient_hash.trim().is_empty() || e.thread_id.trim().is_empty() {
            continue;
        }
        let folded = fold_pt_trimmed(e.subject);
        let stripped = strip_subject_prefixes(&folded);
        if stripped.chars().count() < MIN_SHORT_CHARS {
            continue;
        }
        let tokens = canonical_tokens(e.subject, false, true);
        if content_token_count(&tokens) < 2 {
            continue;
        }
        let sig = tokens.iter().cloned().collect::<Vec<_>>().join(" ");
        let entry = by_recipient
            .entry(e.recipient_hash.to_string())
            .or_default()
            .entry(sig)
            .or_insert_with(|| ExactBucket {
                tokens,
                weeks: BTreeSet::new(),
                latest_ts: i64::MIN,
                latest_meta: (String::new(), String::new()),
            });
        entry.weeks.insert(week);
        if e.ts > entry.latest_ts {
            entry.latest_ts = e.ts;
            entry.latest_meta = (e.thread_id.to_string(), e.msg_id.to_string());
        }
    }
    let mut out = Vec::new();
    for (recipient_hash, buckets) in by_recipient {
        for (sig, weeks, ts, (thread_id, msg_id)) in cluster_buckets(buckets) {
            out.push(EmailRepeat {
                key: hash_with_prefix("rot-mail", &format!("{recipient_hash}\0{sig}")),
                thread_id,
                msg_id,
                recipient_hash: recipient_hash.clone(),
                ts,
                weeks,
            });
        }
    }
    out
}

/// Tarefas sem recorrência cujo título normalizado se repete em `MIN_WEEKS` semanas diferentes
/// das últimas `WINDOW_WEEKS`.
pub fn repeated_tasks(tasks: &[TaskSample], now_ms: i64) -> Vec<TaskRepeat> {
    let this_week = week_of(now_ms);
    let mut buckets: BTreeMap<String, ExactBucket<String>> = BTreeMap::new();
    for t in tasks {
        if t.has_recurrence || t.task_id.trim().is_empty() {
            continue;
        }
        let week = week_of(t.ts);
        if t.ts <= 0 || t.ts > now_ms || this_week - week >= WINDOW_WEEKS {
            continue;
        }
        let folded = fold_pt_trimmed(&t.title);
        if folded.chars().count() < MIN_SHORT_CHARS {
            continue;
        }
        let tokens = canonical_tokens(&t.title, false, false);
        if content_token_count(&tokens) < 2 {
            continue;
        }
        let sig = tokens.iter().cloned().collect::<Vec<_>>().join(" ");
        let entry = buckets.entry(sig).or_insert_with(|| ExactBucket {
            tokens,
            weeks: BTreeSet::new(),
            latest_ts: i64::MIN,
            latest_meta: String::new(),
        });
        entry.weeks.insert(week);
        if t.ts > entry.latest_ts {
            entry.latest_ts = t.ts;
            entry.latest_meta = t.task_id.clone();
        }
    }
    cluster_buckets(buckets)
        .into_iter()
        .map(|(sig, weeks, ts, task_id)| TaskRepeat {
            key: hash_with_prefix("rot-task", &sig),
            task_id,
            ts,
            weeks,
        })
        .collect()
}

/// Rotinas aprovadas sem horário executadas manualmente em `MIN_WEEKS` semanas diferentes
/// no mesmo dia da semana e janela de ±1 hora dentro de `WINDOW_WEEKS`.
pub fn repeated_manual_runs(runs: &[ManualRun], now_ms: i64) -> Vec<ManualRepeat> {
    let this_week = week_of(now_ms);
    let mut by_routine: BTreeMap<&str, Vec<&ManualRun>> = BTreeMap::new();
    for r in runs {
        if r.routine_id.trim().is_empty()
            || r.weekday > 6
            || r.hour > 23
            || r.week > this_week
            || this_week - r.week >= WINDOW_WEEKS
        {
            continue;
        }
        by_routine.entry(r.routine_id.as_str()).or_default().push(r);
    }
    let mut out = Vec::new();
    for (routine_id, list) in by_routine {
        let mut best: Option<(usize, i64, u8, u8)> = None;
        let anchors: BTreeSet<(u8, u8)> = list.iter().map(|r| (r.weekday, r.hour)).collect();
        for (weekday, hour) in anchors {
            let mut weeks: BTreeSet<i64> = BTreeSet::new();
            let mut latest_week = i64::MIN;
            for r in &list {
                if r.weekday == weekday && r.hour.abs_diff(hour) <= 1 {
                    weeks.insert(r.week);
                    if r.week > latest_week {
                        latest_week = r.week;
                    }
                }
            }
            if weeks.len() >= MIN_WEEKS {
                let candidate = (weeks.len(), latest_week, weekday, hour);
                let replace = match best {
                    None => true,
                    Some(prev) => {
                        candidate.0 > prev.0
                            || (candidate.0 == prev.0 && candidate.1 > prev.1)
                            || (candidate.0 == prev.0
                                && candidate.1 == prev.1
                                && (candidate.2, candidate.3) < (prev.2, prev.3))
                    }
                };
                if replace {
                    best = Some(candidate);
                }
            }
        }
        if let Some((weeks, _, weekday, hour)) = best {
            out.push(ManualRepeat {
                key: hash_with_prefix("rot-manual", routine_id),
                routine_id: routine_id.to_string(),
                weekday,
                hour,
                weeks,
            });
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: i64 = 1_800_000_000_000; // uma data qualquer de 2027
    const WEEK: i64 = 7 * DAY_MS;
    const SAME: &str = "Bom dia! Segue o link da reunião semanal.";

    fn m<'a>(id: &'a str, ts: i64, text: &'a str) -> Mine<'a> {
        Mine {
            chat_id: "c1",
            msg_id: id,
            ts,
            text,
        }
    }

    #[test]
    fn the_same_answer_in_three_different_weeks_is_a_repetition() {
        let msgs = [
            m("a", NOW - 3 * WEEK, SAME),
            m(
                "b",
                NOW - 2 * WEEK,
                "bom dia!  segue o LINK da reuniao semanal.",
            ),
            m("c", NOW - WEEK, SAME),
        ];
        let found = repeated(&msgs, NOW);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].weeks, 3);
        assert_eq!(found[0].msg_id, "c", "a ocorrência mais nova");
        assert!(found[0].key.starts_with("rot-wa:"));
    }

    #[test]
    fn near_duplicate_whatsapp_replies_varying_in_dates_times_numbers_urls_and_greetings_share_one_key(
    ) {
        let msgs = [
            m(
                "w1",
                NOW - 3 * WEEK,
                "Bom dia Ana, segue o link da reunião de 01/12 às 14:30 (sprint 12): https://meet.google.com/aaa-111",
            ),
            m(
                "w2",
                NOW - 2 * WEEK,
                "Olá Carlos! Segue o link da reunião de 08/12 às 15:00 (sprint 13): https://meet.google.com/bbb-222",
            ),
            m(
                "w3",
                NOW - WEEK,
                "Boa tarde! Segue o link da reunião de 15/12 às 16h (sprint 14): https://meet.google.com/ccc-333",
            ),
        ];
        let found = repeated(&msgs, NOW);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].weeks, 3);
        assert_eq!(found[0].msg_id, "w3");
        assert!(found[0].key.starts_with("rot-wa:"));

        // Chave permanece estável com ordem invertida das mensagens.
        let reversed = [
            m(
                "w3",
                NOW - WEEK,
                "Boa tarde! Segue o link da reunião de 15/12 às 16h (sprint 14): https://meet.google.com/ccc-333",
            ),
            m(
                "w1",
                NOW - 3 * WEEK,
                "Bom dia Ana, segue o link da reunião de 01/12 às 14:30 (sprint 12): https://meet.google.com/aaa-111",
            ),
            m(
                "w2",
                NOW - 2 * WEEK,
                "Olá Carlos! Segue o link da reunião de 08/12 às 15:00 (sprint 13): https://meet.google.com/bbb-222",
            ),
        ];
        let found_rev = repeated(&reversed, NOW);
        assert_eq!(found_rev.len(), 1);
        assert_eq!(found_rev[0].key, found[0].key);
    }

    #[test]
    fn two_weeks_one_week_with_many_copies_short_and_old_ones_do_not_count() {
        let two = [m("a", NOW - 2 * WEEK, SAME), m("b", NOW - WEEK, SAME)];
        assert!(repeated(&two, NOW).is_empty());
        let same_week = [
            m("a", NOW - 3 * DAY_MS, SAME),
            m("b", NOW - 2 * DAY_MS, SAME),
            m("c", NOW - DAY_MS, SAME),
        ];
        assert!(
            repeated(&same_week, NOW).is_empty(),
            "três vezes na mesma semana não é toda semana"
        );
        let short = [
            m("a", NOW - 3 * WEEK, "ok, valeu"),
            m("b", NOW - 2 * WEEK, "ok, valeu"),
            m("c", NOW - WEEK, "ok, valeu"),
        ];
        assert!(repeated(&short, NOW).is_empty());
        let old = [
            m("a", NOW - 20 * WEEK, SAME),
            m("b", NOW - 19 * WEEK, SAME),
            m("c", NOW - 18 * WEEK, SAME),
        ];
        assert!(repeated(&old, NOW).is_empty());
        let media = [
            m("a", NOW - 3 * WEEK, "[imagem] enviada agora"),
            m("b", NOW - 2 * WEEK, "[imagem] enviada agora"),
            m("c", NOW - WEEK, "[imagem] enviada agora"),
        ];
        assert!(
            repeated(&media, NOW).is_empty(),
            "rótulo de mídia não é resposta"
        );
    }

    #[test]
    fn repeated_emails_detects_weekly_subject_for_same_recipient_and_ignores_single_week() {
        let emails = [
            SentEmail {
                thread_id: "em-t1",
                msg_id: "em-m1",
                recipient_hash: "ct-1111",
                subject: "Relatório semanal 01/12",
                ts: NOW - 3 * WEEK,
            },
            SentEmail {
                thread_id: "em-t2",
                msg_id: "em-m2",
                recipient_hash: "ct-1111",
                subject: "Re: Relatório semanal 08/12",
                ts: NOW - 2 * WEEK,
            },
            SentEmail {
                thread_id: "em-t3",
                msg_id: "em-m3",
                recipient_hash: "ct-1111",
                subject: "Relatório semanal 15/12",
                ts: NOW - WEEK,
            },
            // Ruído na mesma semana para outro destinatário: não conta.
            SentEmail {
                thread_id: "em-n1",
                msg_id: "em-nm1",
                recipient_hash: "ct-2222",
                subject: "Alinhamento rápido projeto",
                ts: NOW - 3 * DAY_MS,
            },
            SentEmail {
                thread_id: "em-n2",
                msg_id: "em-nm2",
                recipient_hash: "ct-2222",
                subject: "Alinhamento rápido projeto",
                ts: NOW - 2 * DAY_MS,
            },
            SentEmail {
                thread_id: "em-n3",
                msg_id: "em-nm3",
                recipient_hash: "ct-2222",
                subject: "Alinhamento rápido projeto",
                ts: NOW - DAY_MS,
            },
        ];
        let found = repeated_emails(&emails, NOW);
        assert_eq!(found.len(), 1);
        assert!(found[0].key.starts_with("rot-mail:"));
        assert_eq!(found[0].thread_id, "em-t3");
        assert_eq!(found[0].msg_id, "em-m3");
        assert_eq!(found[0].weeks, 3);
    }

    #[test]
    fn repeated_tasks_detects_weekly_titles_and_skips_already_recurring_or_single_week() {
        let tasks = vec![
            TaskSample {
                task_id: "t1".into(),
                title: "Fechar planilha semanal 01/12".into(),
                ts: NOW - 3 * WEEK,
                has_recurrence: false,
            },
            TaskSample {
                task_id: "t2".into(),
                title: "Fechar planilha semanal 08/12".into(),
                ts: NOW - 2 * WEEK,
                has_recurrence: false,
            },
            TaskSample {
                task_id: "t3".into(),
                title: "Fechar planilha semanal 15/12".into(),
                ts: NOW - WEEK,
                has_recurrence: false,
            },
            // Já recorrente: ignorada.
            TaskSample {
                task_id: "r1".into(),
                title: "Revisar backups da semana".into(),
                ts: NOW - 3 * WEEK,
                has_recurrence: true,
            },
            TaskSample {
                task_id: "r2".into(),
                title: "Revisar backups da semana".into(),
                ts: NOW - 2 * WEEK,
                has_recurrence: true,
            },
            TaskSample {
                task_id: "r3".into(),
                title: "Revisar backups da semana".into(),
                ts: NOW - WEEK,
                has_recurrence: true,
            },
            // Mesma semana: ignorada.
            TaskSample {
                task_id: "s1".into(),
                title: "Comprar café no mercado".into(),
                ts: NOW - 3 * DAY_MS,
                has_recurrence: false,
            },
            TaskSample {
                task_id: "s2".into(),
                title: "Comprar café no mercado".into(),
                ts: NOW - 2 * DAY_MS,
                has_recurrence: false,
            },
            TaskSample {
                task_id: "s3".into(),
                title: "Comprar café no mercado".into(),
                ts: NOW - DAY_MS,
                has_recurrence: false,
            },
        ];
        let found = repeated_tasks(&tasks, NOW);
        assert_eq!(found.len(), 1);
        assert!(found[0].key.starts_with("rot-task:"));
        assert_eq!(found[0].task_id, "t3");
        assert_eq!(found[0].weeks, 3);
    }

    #[test]
    fn repeated_manual_runs_detects_weekly_weekday_hour_window_and_ignores_single_week() {
        let this_week = week_of(NOW);
        let runs = vec![
            ManualRun {
                routine_id: "rot-1".into(),
                week: this_week - 3,
                weekday: 0,
                hour: 9,
            },
            ManualRun {
                routine_id: "rot-1".into(),
                week: this_week - 2,
                weekday: 0,
                hour: 10,
            },
            ManualRun {
                routine_id: "rot-1".into(),
                week: this_week - 1,
                weekday: 0,
                hour: 9,
            },
            // Mesma semana apenas: não conta.
            ManualRun {
                routine_id: "rot-noise".into(),
                week: this_week - 1,
                weekday: 2,
                hour: 14,
            },
            ManualRun {
                routine_id: "rot-noise".into(),
                week: this_week - 1,
                weekday: 2,
                hour: 14,
            },
            ManualRun {
                routine_id: "rot-noise".into(),
                week: this_week - 1,
                weekday: 2,
                hour: 15,
            },
        ];
        let found = repeated_manual_runs(&runs, NOW);
        assert_eq!(found.len(), 1);
        assert!(found[0].key.starts_with("rot-manual:"));
        assert_eq!(found[0].routine_id, "rot-1");
        assert_eq!(found[0].weekday, 0);
        assert!(found[0].hour == 9 || found[0].hour == 10);
        assert_eq!(found[0].weeks, 3);
    }

    #[test]
    fn weeks_run_from_monday_to_sunday() {
        // 2026-12-06 é domingo e 2026-12-07 é segunda (dias desde 1970: 20_793 e 20_794).
        assert_eq!(
            week_of(20_793 * DAY_MS),
            week_of(20_787 * DAY_MS),
            "domingo e a segunda anterior"
        );
        assert_eq!(
            week_of(20_794 * DAY_MS),
            week_of(20_793 * DAY_MS) + 1,
            "segunda abre a semana seguinte"
        );
    }
}
