//! Proposta de tarefa por IA ou fallback conservador (L4.3 / F11-05).
//! Regra central: data ou hora ambígua nunca é inferida sem confirmação explícita do dono.

use std::future::Future;

use serde::Deserialize;

use super::model::{
    civil_from_days, days_from_civil, extract_inline_tags, fold_pt, is_valid_date, is_valid_time,
    local_parts_at, normalize_tags, TodoPriority, TodoProposal, TodoProposalDateState,
    TodoProposalTimeState, TODO_TIME_ZONE,
};

#[derive(Debug, Deserialize)]
struct RawProposalJson {
    #[serde(default)]
    title: String,
    #[serde(default)]
    date_state: Option<String>,
    #[serde(default)]
    due_date: Option<String>,
    #[serde(default)]
    date_phrase: Option<String>,
    #[serde(default)]
    time_state: Option<String>,
    #[serde(default)]
    due_time: Option<String>,
    #[serde(default)]
    time_phrase: Option<String>,
    #[serde(default)]
    priority: Option<String>,
    #[serde(default)]
    tags: Vec<String>,
}

pub fn build_proposal_prompt(input: &str, now_ms: i64, time_zone: &str) -> (String, String) {
    let (y, m, d, hh, mm) = local_parts_at(now_ms, time_zone);
    let system = format!(
        "Você extrai UMA proposta de tarefa em JSON estrito (sem texto fora do JSON) a partir da fala ou frase do dono.\n\
Data/hora local atual ({time_zone}): {y:04}-{m:02}-{d:02} {hh:02}:{mm:02}.\n\
Regras obrigatórias:\n\
1. Nunca grave nem suponha tarefa confirmada; você só prepara o cartão de confirmação.\n\
2. Nunca infira data ou hora ambígua: dia da semana sem data (ex.: \"sexta\"), \"semana que vem\", \"depois\" -> date_state=\"ambiguous\", preserve date_phrase e OMITA due_date.\n\
3. Só use date_state=\"explicit\" quando a data exata YYYY-MM-DD estiver clara no texto (ex.: \"hoje\", \"amanhã\", \"18/11\"). Sem menção de dia -> date_state=\"unspecified\".\n\
4. Só use time_state=\"explicit\" (HH:mm) quando houver hora exata e data explícita. Frases vagas (\"de manhã\", \"à tarde\", \"à noite\", \"mais tarde\") -> time_state=\"ambiguous\" preservando time_phrase e OMITINDO due_time. Sem menção -> \"unspecified\".\n\
5. Mantenha o título fiel em pt-BR, curto e limpo (sem as palavras soltas do comando tipo \"me lembra de\").\n\
Formato exato:\n\
{{\"title\":\"...\",\"date_state\":\"unspecified|explicit|ambiguous\",\"due_date\":\"YYYY-MM-DD ou null\",\"date_phrase\":\"... ou null\",\"time_state\":\"unspecified|explicit|ambiguous\",\"due_time\":\"HH:mm ou null\",\"time_phrase\":\"... ou null\",\"priority\":\"low|normal|high|urgent\"}}"
    );
    let user = format!("Frase do dono: {}", input.trim());
    (system, user)
}

pub fn parse_llm_proposal(raw: &str, original_input: &str) -> Result<TodoProposal, String> {
    let json_slice =
        extract_json_object(raw).ok_or_else(|| "Resposta sem JSON de proposta.".to_string())?;
    let parsed: RawProposalJson =
        serde_json::from_str(json_slice).map_err(|e| format!("JSON inválido na proposta: {e}"))?;
    let (cleaned_input, input_tags) = extract_inline_tags(original_input);
    let raw_title = {
        let t = parsed.title.trim();
        if t.is_empty() {
            cleaned_input
        } else {
            t.to_string()
        }
    };
    let (title, title_tags) = extract_inline_tags(&raw_title);
    if title.is_empty() {
        return Err("Descreva a tarefa antes de continuar.".into());
    }
    let tags = normalize_tags(parsed.tags.into_iter().chain(title_tags).chain(input_tags));

    let mut date_state = match parsed.date_state.as_deref() {
        Some("explicit") => TodoProposalDateState::Explicit,
        Some("ambiguous") => TodoProposalDateState::Ambiguous,
        _ => TodoProposalDateState::Unspecified,
    };
    let mut due_date = parsed
        .due_date
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    if date_state != TodoProposalDateState::Explicit
        || !due_date.as_deref().is_some_and(is_valid_date)
    {
        if due_date.is_some() && date_state == TodoProposalDateState::Explicit {
            date_state = TodoProposalDateState::Ambiguous;
        }
        due_date = None;
    }

    let mut time_state = match parsed.time_state.as_deref() {
        Some("explicit") => TodoProposalTimeState::Explicit,
        Some("ambiguous") => TodoProposalTimeState::Ambiguous,
        _ => TodoProposalTimeState::Unspecified,
    };
    let mut due_time = parsed
        .due_time
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    if time_state != TodoProposalTimeState::Explicit
        || date_state == TodoProposalDateState::Unspecified
        || !due_time.as_deref().is_some_and(is_valid_time)
    {
        if time_state == TodoProposalTimeState::Explicit
            && due_time.as_deref().is_some_and(is_valid_time)
        {
            time_state = TodoProposalTimeState::Ambiguous;
        } else if time_state == TodoProposalTimeState::Explicit {
            time_state = TodoProposalTimeState::Unspecified;
        }
        due_time = None;
    }

    let priority = match parsed.priority.as_deref() {
        Some("low") => TodoPriority::Low,
        Some("high") => TodoPriority::High,
        Some("urgent") => TodoPriority::Urgent,
        _ => TodoPriority::Normal,
    };

    let proposal = TodoProposal {
        id: crate::flow::text::new_id(),
        title,
        date_state,
        due_date,
        date_phrase: clean_phrase(parsed.date_phrase),
        time_state,
        due_time,
        time_phrase: clean_phrase(parsed.time_phrase),
        priority,
        tags,
    };
    proposal.validate()?;
    Ok(proposal)
}

/// Fallback determinístico em pt-BR: só fixa `explicit` quando "hoje", "amanhã",
/// "DD/MM", "DD/MM/YYYY" ou "HH:mm"/"HHh" são inequívocos; palavras vagas ("sexta",
/// "de manhã") ficam em `ambiguous`.
pub fn fallback_proposal(
    input: &str,
    now_ms: i64,
    time_zone: &str,
) -> Result<TodoProposal, String> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return Err("Descreva a tarefa antes de continuar.".into());
    }
    let (without_tags, tags) = extract_inline_tags(trimmed);
    let folded = fold_pt(&without_tags);
    let (y, m, d, _, _) = local_parts_at(now_ms, time_zone);
    let today_days = days_from_civil(y, m, d);

    let (date_state, due_date, date_phrase, explicit_date_token) = if contains_word(&folded, "hoje")
    {
        let (ny, nm, nd) = civil_from_days(today_days);
        (
            TodoProposalDateState::Explicit,
            Some(format!("{ny:04}-{nm:02}-{nd:02}")),
            Some("hoje".into()),
            Some("hoje".to_string()),
        )
    } else if contains_word(&folded, "amanha") {
        let (ny, nm, nd) = civil_from_days(today_days + 1);
        (
            TodoProposalDateState::Explicit,
            Some(format!("{ny:04}-{nm:02}-{nd:02}")),
            Some("amanhã".into()),
            Some("amanha".to_string()),
        )
    } else if let Some((iso, raw_tok)) = find_explicit_date(&folded, y, today_days) {
        (
            TodoProposalDateState::Explicit,
            Some(iso),
            Some(raw_tok.clone()),
            Some(raw_tok),
        )
    } else if let Some(amb) = find_ambiguous_date(&folded) {
        (
            TodoProposalDateState::Ambiguous,
            None,
            Some(amb.to_string()),
            None,
        )
    } else {
        (TodoProposalDateState::Unspecified, None, None, None)
    };

    let explicit_time = find_explicit_time(&folded);
    let (time_state, due_time, time_phrase) = match (explicit_time, date_state) {
        (Some(hhmm), TodoProposalDateState::Explicit | TodoProposalDateState::Ambiguous) => (
            TodoProposalTimeState::Explicit,
            Some(hhmm.clone()),
            Some(hhmm),
        ),
        (Some(hhmm), TodoProposalDateState::Unspecified) => {
            (TodoProposalTimeState::Ambiguous, None, Some(hhmm))
        }
        (None, _) => {
            if let Some(amb) = find_ambiguous_time(&folded) {
                (
                    TodoProposalTimeState::Ambiguous,
                    None,
                    Some(amb.to_string()),
                )
            } else {
                (TodoProposalTimeState::Unspecified, None, None)
            }
        }
    };

    let priority = if contains_word(&folded, "urgente") {
        TodoPriority::Urgent
    } else {
        TodoPriority::Normal
    };

    let title = strip_explicit_tokens(
        &without_tags,
        explicit_date_token.as_deref(),
        time_state == TodoProposalTimeState::Explicit,
        priority == TodoPriority::Urgent,
    );

    let proposal = TodoProposal {
        id: crate::flow::text::new_id(),
        title,
        date_state,
        due_date,
        date_phrase,
        time_state,
        due_time,
        time_phrase,
        priority,
        tags,
    };
    proposal.validate()?;
    Ok(proposal)
}

pub async fn propose_with<F, Fut>(
    input: &str,
    now_ms: i64,
    time_zone: &str,
    call_llm: F,
) -> Result<TodoProposal, String>
where
    F: FnOnce(String, String) -> Fut,
    Fut: Future<Output = Result<String, String>>,
{
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return Err("Descreva a tarefa antes de continuar.".into());
    }
    let zone = if time_zone.trim().is_empty() {
        TODO_TIME_ZONE
    } else {
        time_zone
    };
    let (sys, usr) = build_proposal_prompt(trimmed, now_ms, zone);
    if let Ok(raw) = call_llm(sys, usr).await {
        if let Ok(prop) = parse_llm_proposal(&raw, trimmed) {
            return Ok(prop);
        }
    }
    fallback_proposal(trimmed, now_ms, zone)
}

fn clean_phrase(value: Option<String>) -> Option<String> {
    value
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn extract_json_object(raw: &str) -> Option<&str> {
    let start = raw.find('{')?;
    let end = raw.rfind('}')?;
    (end >= start).then(|| &raw[start..=end])
}

fn contains_word(haystack: &str, word: &str) -> bool {
    haystack
        .split(|c: char| !c.is_alphanumeric())
        .any(|token| token == word)
}

fn find_ambiguous_date(folded: &str) -> Option<&'static str> {
    for phrase in [
        "semana que vem",
        "proxima semana",
        "mes que vem",
        "fim de semana",
        "depois de amanha",
    ] {
        if folded.contains(phrase) {
            return Some(phrase);
        }
    }
    [
        "segunda", "terca", "quarta", "quinta", "sexta", "sabado", "domingo",
    ]
    .into_iter()
    .find(|&day| contains_word(folded, day))
    .map(|v| v as _)
}

fn find_ambiguous_time(folded: &str) -> Option<&'static str> {
    [
        "de manha",
        "pela manha",
        "a tarde",
        "de tarde",
        "a noite",
        "de noite",
        "mais tarde",
        "logo",
    ]
    .into_iter()
    .find(|&phrase| folded.contains(phrase))
    .map(|v| v as _)
}

fn find_explicit_date(
    folded: &str,
    current_year: i64,
    today_days: i64,
) -> Option<(String, String)> {
    for token in folded.split(|c: char| c.is_whitespace() || c == ',' || c == ';') {
        let tok = token.trim_matches(|c: char| !c.is_alphanumeric() && c != '/');
        if let Some(iso) = parse_explicit_date_token(tok, current_year, today_days) {
            return Some((iso, tok.to_string()));
        }
    }
    None
}

fn parse_explicit_date_token(tok: &str, current_year: i64, today_days: i64) -> Option<String> {
    let parts: Vec<&str> = tok.split('/').collect();
    if parts.len() != 2 && parts.len() != 3 {
        return None;
    }
    let day_str = parts[0];
    let month_str = parts[1];
    if day_str.is_empty() || day_str.len() > 2 || month_str.len() != 2 {
        return None;
    }
    let dd: i64 = day_str.parse().ok()?;
    let mm: i64 = month_str.parse().ok()?;
    if !(1..=12).contains(&mm) || !(1..=31).contains(&dd) {
        return None;
    }

    let year = if parts.len() == 3 {
        let year_str = parts[2];
        if year_str.len() != 4 {
            return None;
        }
        let yy: i64 = year_str.parse().ok()?;
        if !(1970..=2100).contains(&yy) {
            return None;
        }
        yy
    } else {
        let candidate_days = days_from_civil(current_year, mm, dd);
        let (cy, cm, cd) = civil_from_days(candidate_days);
        if cy != current_year || cm != mm || cd != dd {
            return None;
        }
        if candidate_days < today_days {
            let next_year = current_year + 1;
            let next_days = days_from_civil(next_year, mm, dd);
            let (ny, nm, nd) = civil_from_days(next_days);
            if ny == next_year && nm == mm && nd == dd {
                next_year
            } else {
                current_year
            }
        } else {
            current_year
        }
    };

    let iso = format!("{year:04}-{mm:02}-{dd:02}");
    is_valid_date(&iso).then_some(iso)
}

fn parse_explicit_time_token(tok: &str) -> Option<String> {
    if let Some((h, m)) = tok.split_once(':') {
        if let (Ok(hh), Ok(mm)) = (h.parse::<u8>(), m.parse::<u8>()) {
            if hh < 24 && mm < 60 {
                return Some(format!("{hh:02}:{mm:02}"));
            }
        }
    }
    if let Some(rest) = tok.strip_suffix('h') {
        if let Ok(hh) = rest.parse::<u8>() {
            if hh < 24 {
                return Some(format!("{hh:02}:00"));
            }
        }
    }
    None
}

fn find_explicit_time(folded: &str) -> Option<String> {
    for token in folded.split(|c: char| c.is_whitespace() || c == ',' || c == ';') {
        let tok = token.trim_matches(|c: char| !c.is_alphanumeric() && c != ':');
        if let Some(hhmm) = parse_explicit_time_token(tok) {
            return Some(hhmm);
        }
    }
    None
}

fn clean_token(word: &str) -> String {
    fold_pt(word)
        .trim_matches(|c: char| !c.is_alphanumeric() && c != ':' && c != '/')
        .to_string()
}

fn strip_explicit_tokens(
    trimmed: &str,
    explicit_date_token: Option<&str>,
    strip_explicit_time: bool,
    strip_urgent: bool,
) -> String {
    if explicit_date_token.is_none() && !strip_explicit_time && !strip_urgent {
        return trimmed.to_string();
    }

    let words: Vec<&str> = trimmed.split_whitespace().collect();
    let cleaned: Vec<String> = words.iter().map(|w| clean_token(w)).collect();
    let mut removed = vec![false; words.len()];

    if let Some(target_date) = explicit_date_token {
        if let Some(idx) = cleaned.iter().position(|c| c == target_date) {
            removed[idx] = true;
            if idx >= 1 && matches!(cleaned[idx - 1].as_str(), "dia" | "para" | "em" | "ate") {
                removed[idx - 1] = true;
                if idx >= 2
                    && cleaned[idx - 1] == "dia"
                    && matches!(cleaned[idx - 2].as_str(), "no" | "para" | "ate")
                {
                    removed[idx - 2] = true;
                }
            }
        }
    }

    if strip_explicit_time {
        if let Some(idx) = cleaned
            .iter()
            .position(|c| parse_explicit_time_token(c).is_some())
        {
            removed[idx] = true;
            if idx >= 1 && matches!(cleaned[idx - 1].as_str(), "as" | "a") {
                removed[idx - 1] = true;
            }
        }
    }

    if strip_urgent {
        if let Some(idx) = cleaned.iter().position(|c| c == "urgente") {
            removed[idx] = true;
        }
    }

    let kept: Vec<&str> = words
        .into_iter()
        .enumerate()
        .filter_map(|(i, w)| (!removed[i]).then_some(w))
        .collect();
    let joined = kept.join(" ");
    let normalized = joined
        .trim_matches(|c: char| c.is_whitespace() || matches!(c, ',' | ';' | '-' | ':' | '·'))
        .trim();

    if normalized.is_empty() {
        trimmed.to_string()
    } else {
        normalized.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tasks::model::utc_ms_from_local;

    #[test]
    fn fallback_never_guesses_ambiguous_weekday_or_morning() {
        let now = utc_ms_from_local(2026, 11, 14, 10, 0, TODO_TIME_ZONE);
        let prop =
            fallback_proposal("Ligar para o dentista sexta de manhã", now, TODO_TIME_ZONE).unwrap();
        assert_eq!(prop.date_state, TodoProposalDateState::Ambiguous);
        assert_eq!(prop.due_date, None);
        assert_eq!(prop.date_phrase.as_deref(), Some("sexta"));
        assert_eq!(prop.time_state, TodoProposalTimeState::Ambiguous);
        assert_eq!(prop.due_time, None);
        assert_eq!(prop.time_phrase.as_deref(), Some("de manha"));
        assert_eq!(prop.title, "Ligar para o dentista sexta de manhã");
    }

    #[test]
    fn fallback_extracts_explicit_today_and_hour() {
        let now = utc_ms_from_local(2026, 11, 14, 10, 0, TODO_TIME_ZONE);
        let prop = fallback_proposal("Pagar conta hoje às 14h", now, TODO_TIME_ZONE).unwrap();
        assert_eq!(prop.title, "Pagar conta");
        assert_eq!(prop.date_state, TodoProposalDateState::Explicit);
        assert_eq!(prop.due_date.as_deref(), Some("2026-11-14"));
        assert_eq!(prop.time_state, TodoProposalTimeState::Explicit);
        assert_eq!(prop.due_time.as_deref(), Some("14:00"));
    }

    #[test]
    fn fallback_extracts_dd_mm_and_dd_mm_yyyy_and_strips_tokens() {
        let now = utc_ms_from_local(2026, 11, 14, 10, 0, TODO_TIME_ZONE);
        let prop = fallback_proposal("Enviar relatório 18/11", now, TODO_TIME_ZONE).unwrap();
        assert_eq!(prop.title, "Enviar relatório");
        assert_eq!(prop.date_state, TodoProposalDateState::Explicit);
        assert_eq!(prop.due_date.as_deref(), Some("2026-11-18"));
        assert_eq!(prop.time_state, TodoProposalTimeState::Unspecified);

        let full = fallback_proposal(
            "Revisar contrato dia 05/03/2027 às 09:30 urgente",
            now,
            TODO_TIME_ZONE,
        )
        .unwrap();
        assert_eq!(full.title, "Revisar contrato");
        assert_eq!(full.date_state, TodoProposalDateState::Explicit);
        assert_eq!(full.due_date.as_deref(), Some("2027-03-05"));
        assert_eq!(full.time_state, TodoProposalTimeState::Explicit);
        assert_eq!(full.due_time.as_deref(), Some("09:30"));
        assert_eq!(full.priority, TodoPriority::Urgent);
    }

    #[test]
    fn fallback_keeps_trimmed_input_when_stripping_empties_title() {
        let now = utc_ms_from_local(2026, 11, 14, 10, 0, TODO_TIME_ZONE);
        let prop = fallback_proposal("Hoje às 14h", now, TODO_TIME_ZONE).unwrap();
        assert_eq!(prop.title, "Hoje às 14h");
        assert_eq!(prop.date_state, TodoProposalDateState::Explicit);
        assert_eq!(prop.due_date.as_deref(), Some("2026-11-14"));
        assert_eq!(prop.due_time.as_deref(), Some("14:00"));
    }

    #[test]
    fn fallback_ignores_invalid_calendar_dates() {
        let now = utc_ms_from_local(2026, 11, 14, 10, 0, TODO_TIME_ZONE);
        let prop = fallback_proposal("Conferir documento 31/02", now, TODO_TIME_ZONE).unwrap();
        assert_eq!(prop.date_state, TodoProposalDateState::Unspecified);
        assert_eq!(prop.due_date, None);
        assert_eq!(prop.title, "Conferir documento 31/02");
    }

    #[test]
    fn llm_parser_strips_inferred_date_if_state_is_not_explicit() {
        let raw = r#"```json
{"title":"Revisar contrato","date_state":"ambiguous","due_date":"2026-11-20","date_phrase":"sexta","time_state":"explicit","due_time":"09:00","priority":"high"}
```"#;
        let prop = parse_llm_proposal(raw, "Revisar contrato sexta às 9h").unwrap();
        assert_eq!(prop.date_state, TodoProposalDateState::Ambiguous);
        assert_eq!(prop.due_date, None);
        assert_eq!(prop.time_state, TodoProposalTimeState::Explicit);
        assert_eq!(prop.due_time.as_deref(), Some("09:00"));
        assert_eq!(prop.priority, TodoPriority::High);
    }
}
