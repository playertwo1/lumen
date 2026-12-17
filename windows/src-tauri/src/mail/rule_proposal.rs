//! Compilador de regras de triagem de e-mail em português com proposta one-shot por IA
//! e fallback determinístico local em pt-BR (L-DU12).
//!
//! Módulo puro: não grava em disco, não dispara rede e não aplica ações em mensagens.
//! A regra proposta só é salva pelo fluxo da interface após clique explícito em `Confirmar regra`.

use std::future::Future;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use super::triage::{normalize, Action, Condition, Field, Rule};

static ID_COUNTER: AtomicU64 = AtomicU64::new(1);

fn new_rule_id() -> String {
    let ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let seq = ID_COUNTER.fetch_add(1, Ordering::Relaxed);
    format!("rule-{ms:x}-{seq:x}")
}

/// Origem da proposta apresentada no inspetor de revisão.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
pub enum ProposalSource {
    Llm,
    Fallback,
}

/// Proposta estruturada devolvida ao Hub para revisão manual antes de salvar.
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
pub struct RuleProposal {
    pub rule: Rule,
    pub original_sentence: String,
    pub ambiguities: Vec<String>,
    pub source: ProposalSource,
}

#[derive(Debug, Deserialize)]
struct RawConditionJson {
    #[serde(default)]
    field: String,
    #[serde(default)]
    value: String,
}

#[derive(Debug, Deserialize)]
struct RawActionJson {
    #[serde(default)]
    kind: String,
    #[serde(default)]
    mailbox: Option<String>,
}

#[derive(Debug, Deserialize)]
struct RawRuleProposalJson {
    #[serde(default)]
    name: String,
    #[serde(default)]
    conditions: Vec<RawConditionJson>,
    action: RawActionJson,
    #[serde(default)]
    ambiguities: Vec<String>,
}

/// Monta o prompt de sistema e de usuário para compilação one-shot em JSON estrito.
pub fn build_proposal_prompt(sentence: &str) -> (String, String) {
    let system = "Você compila UMA regra de triagem de e-mail em JSON estrito (sem texto fora do JSON) a partir de uma frase em português do usuário.\n\
Regras obrigatórias:\n\
1. Responda apenas com um objeto JSON válido, sem comentários nem texto fora do JSON.\n\
2. Campos permitidos em `conditions[].field`: \"sender\" (remetente/nome/endereço), \"domain\" (domínio do remetente como \"@banco.com\" ou \"energia.com\"), \"subject\" (assunto), \"text\" (texto do corpo), \"account\" (nome da conta).\n\
3. Ações permitidas em `action.kind`: \"junk\" (mover para o lixo), \"important\" (marcar como importante), \"markRead\" (marcar como lida), \"move\" (mover para pasta, exigindo `action.mailbox` não vazio). Nunca invente exclusão permanente.\n\
4. Todas as condições são combinadas com E (todas devem bater). Nunca deixe `value` vazio.\n\
5. Se a frase pedir para mover para uma pasta sem informar o nome dela, não invente um nome de pasta; explique a ambiguidade em `ambiguities`.\n\
6. Escreva `name` e eventuais notas em `ambiguities` em pt-BR curto e claro.\n\
Formato exato:\n\
{\"name\":\"...\",\"conditions\":[{\"field\":\"sender|domain|subject|text|account\",\"value\":\"...\"}],\"action\":{\"kind\":\"junk|important|markRead|move\",\"mailbox\":\"NomeDaPasta ou null\"},\"ambiguities\":[]}".to_string();
    let user = format!("Frase do usuário: {}", sentence.trim());
    (system, user)
}

fn parse_field(raw: &str) -> Result<Field, String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "sender" => Ok(Field::Sender),
        "domain" => Ok(Field::Domain),
        "subject" => Ok(Field::Subject),
        "text" => Ok(Field::Text),
        "account" => Ok(Field::Account),
        other => Err(format!("Campo desconhecido na proposta: {other}")),
    }
}

fn parse_action(raw: &RawActionJson) -> Result<Action, String> {
    let kind = raw.kind.trim();
    match kind {
        "junk" => Ok(Action::Junk),
        "important" => Ok(Action::Important),
        "markRead" | "mark_read" => Ok(Action::MarkRead),
        "move" => {
            let mailbox = raw
                .mailbox
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "Ação de mover exige o nome da pasta de destino.".to_string())?;
            Ok(Action::Move(mailbox.to_string()))
        }
        other => Err(format!("Ação desconhecida na proposta: {other}")),
    }
}

/// Validação estrita de uma regra antes de aceitá-la da IA ou salvá-la.
pub fn validate_rule(rule: &Rule) -> Result<(), String> {
    if rule.conditions.is_empty() {
        return Err("A regra precisa de pelo menos uma condição.".into());
    }
    for cond in &rule.conditions {
        if cond.value.trim().is_empty() {
            return Err("Nenhuma condição pode ter valor vazio.".into());
        }
    }
    if let Action::Move(mailbox) = &rule.action {
        if mailbox.trim().is_empty() {
            return Err("Informe o nome da pasta de destino para a ação de mover.".into());
        }
    }
    Ok(())
}

/// Interpreta e valida estritamente o JSON devolvido pelo modelo.
pub fn parse_llm_proposal(raw: &str, original_sentence: &str) -> Result<RuleProposal, String> {
    let original = original_sentence.trim();
    if original.is_empty() {
        return Err("Descreva a regra em português antes de propor.".into());
    }
    let json_slice =
        extract_json_object(raw).ok_or_else(|| "Resposta sem JSON de proposta.".to_string())?;
    let parsed: RawRuleProposalJson =
        serde_json::from_str(json_slice).map_err(|e| format!("JSON inválido na proposta: {e}"))?;

    if parsed.conditions.is_empty() {
        return Err("A proposta não trouxe nenhuma condição.".into());
    }
    let mut conditions = Vec::with_capacity(parsed.conditions.len());
    for raw_cond in &parsed.conditions {
        let field = parse_field(&raw_cond.field)?;
        let value = raw_cond.value.trim().to_string();
        if value.is_empty() {
            return Err("Condição com valor vazio rejeitada.".into());
        }
        conditions.push(Condition { field, value });
    }
    dedup_conditions(&mut conditions);

    let action = parse_action(&parsed.action)?;
    let name = {
        let trimmed = parsed.name.trim();
        if trimmed.is_empty() {
            default_rule_name(&conditions, &action)
        } else {
            trimmed.to_string()
        }
    };

    let rule = Rule {
        id: new_rule_id(),
        name,
        enabled: true,
        conditions,
        action,
    };
    validate_rule(&rule)?;

    let ambiguities = parsed
        .ambiguities
        .into_iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();

    Ok(RuleProposal {
        rule,
        original_sentence: original.to_string(),
        ambiguities,
        source: ProposalSource::Llm,
    })
}

/// Fallback determinístico local em pt-BR quando a IA não está configurada, está offline
/// ou retorna JSON inválido.
pub fn fallback_proposal(sentence: &str) -> Result<RuleProposal, String> {
    let original = sentence.trim();
    if original.is_empty() {
        return Err("Descreva a regra em português antes de propor.".into());
    }

    let mut ambiguities = Vec::new();
    let (action, condition_part, action_ambiguity) = extract_action_pt(original);
    if let Some(note) = action_ambiguity {
        ambiguities.push(note);
    }

    let (mut conditions, cond_ambiguity) = extract_conditions_pt(&condition_part, original);
    if let Some(note) = cond_ambiguity {
        ambiguities.push(note);
    }
    dedup_conditions(&mut conditions);

    let name = default_rule_name(&conditions, &action);
    let rule = Rule {
        id: new_rule_id(),
        name,
        enabled: true,
        conditions,
        action,
    };

    Ok(RuleProposal {
        rule,
        original_sentence: original.to_string(),
        ambiguities,
        source: ProposalSource::Fallback,
    })
}

/// Executa uma única chamada ao modelo via `call_llm` e cai no fallback local em pt-BR
/// se o modelo falhar ou retornar saída inválida.
pub async fn propose_with<F, Fut>(sentence: &str, call_llm: F) -> Result<RuleProposal, String>
where
    F: FnOnce(String, String) -> Fut,
    Fut: Future<Output = Result<String, String>>,
{
    let trimmed = sentence.trim();
    if trimmed.is_empty() {
        return Err("Descreva a regra em português antes de propor.".into());
    }
    let (sys, usr) = build_proposal_prompt(trimmed);
    if let Ok(raw) = call_llm(sys, usr).await {
        if let Ok(prop) = parse_llm_proposal(&raw, trimmed) {
            return Ok(prop);
        }
    }
    fallback_proposal(trimmed)
}

fn extract_json_object(raw: &str) -> Option<&str> {
    let start = raw.find('{')?;
    let end = raw.rfind('}')?;
    (end >= start).then(|| &raw[start..=end])
}

fn dedup_conditions(conditions: &mut Vec<Condition>) {
    let mut seen: Vec<(Field, String)> = Vec::with_capacity(conditions.len());
    conditions.retain(|c| {
        let key = (c.field, normalize(&c.value));
        if seen.contains(&key) {
            false
        } else {
            seen.push(key);
            true
        }
    });
}

fn default_rule_name(conditions: &[Condition], action: &Action) -> String {
    let left = conditions
        .iter()
        .map(|c| c.value.trim())
        .filter(|v| !v.is_empty())
        .collect::<Vec<_>>()
        .join(" + ");
    let right = match action {
        Action::Junk => "Lixo".to_string(),
        Action::Important => "Importante".to_string(),
        Action::MarkRead => "Marcar como lida".to_string(),
        Action::Move(m) if !m.trim().is_empty() => m.trim().to_string(),
        Action::Move(_) => "Pasta (definir)".to_string(),
    };
    if left.is_empty() {
        right
    } else {
        format!("{left} → {right}")
    }
}

/// Localiza a frase de ação em pt-BR, devolvendo `(Action, trecho_de_condicoes, ambiguidade)`.
fn extract_action_pt(original: &str) -> (Action, String, Option<String>) {
    let words: Vec<&str> = original.split_whitespace().collect();
    let folded: Vec<String> = words.iter().map(|w| clean_word(w)).collect();

    // 1. Ações de lixo / spam
    if let Some((start, end)) = find_phrase_any(
        &folded,
        &[
            &["mover", "para", "o", "lixo", "eletronico"],
            &["mover", "para", "lixo", "eletronico"],
            &["mover", "para", "o", "lixo"],
            &["mover", "para", "lixo"],
            &["mover", "para", "a", "lixeira"],
            &["mover", "para", "lixeira"],
            &["mandar", "para", "o", "lixo"],
            &["mandar", "para", "lixo"],
            &["mandar", "para", "spam"],
            &["vai", "para", "o", "lixo"],
            &["vao", "para", "o", "lixo"],
            &["vai", "para", "lixo"],
            &["vao", "para", "lixo"],
            &["vai", "para", "spam"],
            &["vao", "para", "spam"],
            &["jogar", "no", "lixo"],
            &["marcar", "como", "spam"],
            &["marcar", "como", "lixo"],
            &["lixo", "eletronico"],
            &["lixeira"],
            &["lixo"],
            &["spam"],
        ],
    ) {
        let rest = remove_span(&words, start, end);
        return (Action::Junk, rest, None);
    }

    // 2. Ações de marcar como lida
    if let Some((start, end)) = find_phrase_any(
        &folded,
        &[
            &["marcar", "como", "lida"],
            &["marcar", "como", "lido"],
            &["marque", "como", "lida"],
            &["marque", "como", "lido"],
            &["como", "lida"],
            &["como", "lido"],
            &["ja", "lida"],
            &["ja", "lido"],
        ],
    ) {
        let rest = remove_span(&words, start, end);
        return (Action::MarkRead, rest, None);
    }

    // 3. Ações de marcar como importante
    if let Some((start, end)) = find_phrase_any(
        &folded,
        &[
            &["marcar", "como", "importante"],
            &["marcar", "como", "importantes"],
            &["marque", "como", "importante"],
            &["como", "importante"],
            &["como", "importantes"],
            &["destacar"],
            &["prioritario"],
            &["importante"],
            &["importantes"],
        ],
    ) {
        let rest = remove_span(&words, start, end);
        return (Action::Important, rest, None);
    }

    // 4. Ações de mover para pasta: captura o nome da pasta logo após o gatilho.
    let move_triggers: &[&[&str]] = &[
        &["mover", "para", "a", "pasta"],
        &["mover", "para", "pasta"],
        &["mova", "para", "a", "pasta"],
        &["mova", "para", "pasta"],
        &["mandar", "para", "a", "pasta"],
        &["mandar", "para", "pasta"],
        &["vai", "para", "a", "pasta"],
        &["vao", "para", "a", "pasta"],
        &["vai", "para", "pasta"],
        &["vao", "para", "pasta"],
        &["ir", "para", "a", "pasta"],
        &["ir", "para", "pasta"],
        &["arquivar", "na", "pasta"],
        &["arquivar", "em"],
        &["guardar", "na", "pasta"],
        &["guardar", "em"],
        &["colocar", "na", "pasta"],
        &["colocar", "em"],
        &["para", "a", "pasta"],
        &["para", "uma", "pasta"],
        &["para", "pasta"],
        &["mover", "para"],
        &["mova", "para"],
        &["mandar", "para"],
        &["vai", "para"],
        &["vao", "para"],
        &["ir", "para"],
        &["pasta"],
    ];

    if let Some((start, end)) = find_phrase_any(&folded, move_triggers) {
        let mailbox_words = &words[end..];
        let mailbox = clean_mailbox_name(mailbox_words);
        let mut cond_words = words[..start].to_vec();
        // Caso como "mover faturas para pasta": o verbo "mover" ficou no início antes de "faturas".
        if !cond_words.is_empty()
            && matches!(
                clean_word(cond_words[0]).as_str(),
                "mover" | "mova" | "mandar" | "arquivar" | "guardar" | "colocar"
            )
        {
            cond_words.remove(0);
        }
        let rest = cond_words.join(" ");
        if mailbox.is_empty() {
            return (
                Action::Move(String::new()),
                rest,
                Some(
                    "Nome da pasta de destino não informado na frase. Preencha o campo da pasta antes de confirmar."
                        .into(),
                ),
            );
        }
        return (Action::Move(mailbox), rest, None);
    }

    // 5. Verbo isolado "arquivar"
    if let Some((start, end)) = find_phrase_any(&folded, &[&["arquivar"], &["arquive"]]) {
        let rest = remove_span(&words, start, end);
        return (Action::Move("Arquivo".into()), rest, None);
    }

    (
        Action::Important,
        original.to_string(),
        Some(
            "Ação não identificada com clareza na frase. Revise a ação escolhida antes de confirmar."
                .into(),
        ),
    )
}

fn clean_mailbox_name(words: &[&str]) -> String {
    let mut slice = words;
    while let Some(&first) = slice.first() {
        if matches!(
            clean_word(first).as_str(),
            "a" | "o" | "as" | "os" | "uma" | "um" | "pasta" | "caixa"
        ) {
            slice = &slice[1..];
        } else {
            break;
        }
    }
    let joined = slice.join(" ");
    joined
        .trim_matches(|c: char| {
            c.is_whitespace() || matches!(c, '"' | '\'' | '“' | '”' | '.' | ',' | ';' | ':' | '!')
        })
        .trim()
        .to_string()
}

fn extract_conditions_pt(condition_part: &str, original: &str) -> (Vec<Condition>, Option<String>) {
    let cleaned_part = strip_leading_fillers(condition_part);
    if cleaned_part.is_empty() {
        return (
            vec![Condition {
                field: Field::Subject,
                value: original.trim().to_string(),
            }],
            Some(
                "Não foi possível isolar os termos de condição; revise os campos antes de confirmar."
                    .into(),
            ),
        );
    }

    let mut out = Vec::new();
    for segment in split_conjunctions(&cleaned_part) {
        let seg = strip_leading_fillers(&segment);
        if seg.is_empty() {
            continue;
        }
        parse_condition_segment(&seg, &mut out);
    }

    if out.is_empty() {
        out.push(Condition {
            field: Field::Subject,
            value: cleaned_part,
        });
    }

    (out, None)
}

fn parse_condition_segment(segment: &str, out: &mut Vec<Condition>) {
    let folded = normalize(segment);

    // Formas explícitas com nome de campo ("assunto contém fatura", "domínio @energia.com", etc.)
    let explicit_prefixes: &[(&str, Field)] = &[
        ("assunto contem ", Field::Subject),
        ("assunto com ", Field::Subject),
        ("assunto ", Field::Subject),
        ("com assunto ", Field::Subject),
        ("dominio do remetente contem ", Field::Domain),
        ("dominio contem ", Field::Domain),
        ("dominio ", Field::Domain),
        ("do dominio ", Field::Domain),
        ("remetente contem ", Field::Sender),
        ("remetente ", Field::Sender),
        ("enviado por ", Field::Sender),
        ("enviados por ", Field::Sender),
        ("texto contem ", Field::Text),
        ("corpo contem ", Field::Text),
        ("texto ", Field::Text),
        ("corpo ", Field::Text),
        ("conta contem ", Field::Account),
        ("conta ", Field::Account),
    ];

    for &(prefix, field) in explicit_prefixes {
        if folded.starts_with(prefix) {
            let val = strip_prefix_words(segment, prefix.split_whitespace().count());
            let val = clean_value(&val);
            if !val.is_empty() {
                let effective_field = if field == Field::Sender && looks_like_domain(&val) {
                    Field::Domain
                } else {
                    field
                };
                out.push(Condition {
                    field: effective_field,
                    value: val,
                });
                return;
            }
        }
    }

    // Padrão "<assunto> de/do/da <remetente ou domínio>" (ex.: "newsletter de banco", "faturas da @energia.com")
    let words: Vec<&str> = segment.split_whitespace().collect();
    if let Some(prep_idx) = words
        .iter()
        .enumerate()
        .skip(1)
        .take(words.len().saturating_sub(2))
        .find(|(_, w)| matches!(clean_word(w).as_str(), "de" | "do" | "da" | "dos" | "das"))
        .map(|(i, _)| i)
    {
        let left = clean_value(&strip_leading_fillers(&words[..prep_idx].join(" ")));
        let right = clean_value(&words[prep_idx + 1..].join(" "));
        if !left.is_empty() && !right.is_empty() {
            out.push(Condition {
                field: infer_field_for_value(&left, Field::Subject),
                value: left,
            });
            out.push(Condition {
                field: infer_field_for_value(&right, Field::Sender),
                value: right,
            });
            return;
        }
    }

    let val = clean_value(segment);
    if !val.is_empty() {
        out.push(Condition {
            field: infer_field_for_value(&val, Field::Subject),
            value: val,
        });
    }
}

fn infer_field_for_value(value: &str, default_field: Field) -> Field {
    if looks_like_domain(value) {
        Field::Domain
    } else if value.contains('@') {
        Field::Sender
    } else {
        default_field
    }
}

fn looks_like_domain(value: &str) -> bool {
    let v = value.trim();
    if v.starts_with('@') && v.len() > 1 && !v[1..].contains('@') {
        return true;
    }
    if !v.contains('@') && !v.contains(' ') && v.contains('.') {
        let parts: Vec<&str> = v.split('.').collect();
        return parts.len() >= 2
            && parts.iter().all(|p| !p.is_empty())
            && parts.last().is_some_and(|tld| tld.len() >= 2);
    }
    false
}

fn split_conjunctions(text: &str) -> Vec<String> {
    let mut parts = Vec::new();
    let mut current = Vec::new();
    for raw_word in text.split_whitespace() {
        if clean_word(raw_word) == "e" && !current.is_empty() {
            parts.push(current.join(" "));
            current.clear();
        } else {
            let trimmed = raw_word.trim_end_matches([',', ';']);
            if !trimmed.is_empty() {
                current.push(trimmed);
            }
            if (raw_word.ends_with(',') || raw_word.ends_with(';')) && !current.is_empty() {
                parts.push(current.join(" "));
                current.clear();
            }
        }
    }
    if !current.is_empty() {
        parts.push(current.join(" "));
    }
    parts
}

fn strip_leading_fillers(text: &str) -> String {
    let words: Vec<&str> = text.split_whitespace().collect();
    let mut idx = 0;
    while idx < words.len() {
        let w = clean_word(words[idx]);
        if matches!(
            w.as_str(),
            "todos"
                | "todas"
                | "todo"
                | "toda"
                | "os"
                | "as"
                | "o"
                | "a"
                | "emails"
                | "e-mails"
                | "email"
                | "e-mail"
                | "mensagens"
                | "mensagem"
                | "se"
                | "quando"
                | "que"
                | "tiver"
                | "tiverem"
                | "contenha"
                | "contenham"
                | "contem"
                | "sobre"
                | "com"
                | "de"
                | "do"
                | "da"
                | "dos"
                | "das"
                | "mover"
                | "mova"
                | "marcar"
                | "marque"
        ) {
            idx += 1;
        } else {
            break;
        }
    }
    words[idx..].join(" ")
}

fn strip_prefix_words(text: &str, count: usize) -> String {
    text.split_whitespace()
        .skip(count)
        .collect::<Vec<_>>()
        .join(" ")
}

fn clean_value(s: &str) -> String {
    s.trim_matches(|c: char| {
        c.is_whitespace() || matches!(c, '"' | '\'' | '“' | '”' | ',' | ';' | '.' | ':')
    })
    .trim()
    .to_string()
}

fn clean_word(w: &str) -> String {
    normalize(w)
        .trim_matches(|c: char| !c.is_alphanumeric() && c != '-' && c != '@' && c != '.')
        .to_string()
}

fn find_phrase_any(tokens: &[String], phrases: &[&[&str]]) -> Option<(usize, usize)> {
    for &phrase in phrases {
        if phrase.is_empty() || tokens.len() < phrase.len() {
            continue;
        }
        for start in 0..=tokens.len() - phrase.len() {
            if phrase
                .iter()
                .enumerate()
                .all(|(offset, &p)| tokens[start + offset] == p)
            {
                return Some((start, start + phrase.len()));
            }
        }
    }
    None
}

fn remove_span(words: &[&str], start: usize, end: usize) -> String {
    words[..start]
        .iter()
        .chain(words[end..].iter())
        .copied()
        .collect::<Vec<_>>()
        .join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mail::triage::{decide, Facts, Reason, Settings};

    #[tokio::test]
    async fn propose_with_uses_valid_llm_json() {
        let fake_llm = |_sys: String, _usr: String| async {
            Ok(r#"```json
{
  "name": "Newsletters de banco -> Arquivo",
  "conditions": [
    {"field": "subject", "value": "newsletter"},
    {"field": "sender", "value": "banco"}
  ],
  "action": {"kind": "move", "mailbox": "Arquivo"},
  "ambiguities": []
}
```"#
                .to_string())
        };

        let proposal = propose_with("newsletter de banco vai para Arquivo", fake_llm)
            .await
            .unwrap();
        assert_eq!(proposal.source, ProposalSource::Llm);
        assert_eq!(
            proposal.original_sentence,
            "newsletter de banco vai para Arquivo"
        );
        assert_eq!(proposal.rule.name, "Newsletters de banco -> Arquivo");
        assert_eq!(proposal.rule.conditions.len(), 2);
        assert_eq!(proposal.rule.action, Action::Move("Arquivo".into()));
        assert!(proposal.ambiguities.is_empty());

        let settings = Settings {
            rules: vec![proposal.rule],
            ..Default::default()
        };
        let facts = Facts {
            sender_name: "Banco Digital".into(),
            address: "avisos@banco.example.com".into(),
            subject: "Newsletter semanal".into(),
            account: "Pessoal".into(),
            text: None,
        };
        let decision = decide(&facts, &settings).unwrap();
        assert_eq!(decision.action, Action::Move("Arquivo".into()));
        assert_eq!(
            decision.reason,
            Reason::Rule("Newsletters de banco -> Arquivo".into())
        );
    }

    #[tokio::test]
    async fn propose_with_falls_back_on_invalid_json_or_llm_error() {
        let invalid_llm = |_sys: String, _usr: String| async { Ok("não é json".to_string()) };
        let prop = propose_with("newsletter de banco vai para Arquivo", invalid_llm)
            .await
            .unwrap();
        assert_eq!(prop.source, ProposalSource::Fallback);
        assert_eq!(prop.rule.action, Action::Move("Arquivo".into()));
        assert_eq!(prop.rule.conditions.len(), 2);

        let offline_llm =
            |_sys: String, _usr: String| async { Err("Sem conexão com o provedor".to_string()) };
        let prop2 = propose_with("promoções vão para o lixo", offline_llm)
            .await
            .unwrap();
        assert_eq!(prop2.source, ProposalSource::Fallback);
        assert_eq!(prop2.rule.action, Action::Junk);
        assert_eq!(prop2.rule.conditions[0].value, "promoções");
    }

    #[test]
    fn parse_llm_proposal_rejects_unknown_field_action_empty_value_and_empty_mailbox() {
        let unknown_field =
            r#"{"name":"X","conditions":[{"field":"bcc","value":"a"}],"action":{"kind":"junk"}}"#;
        assert!(parse_llm_proposal(unknown_field, "teste").is_err());

        let unknown_action = r#"{"name":"X","conditions":[{"field":"subject","value":"a"}],"action":{"kind":"delete"}}"#;
        assert!(parse_llm_proposal(unknown_action, "teste").is_err());

        let empty_value = r#"{"name":"X","conditions":[{"field":"subject","value":"   "}],"action":{"kind":"junk"}}"#;
        assert!(parse_llm_proposal(empty_value, "teste").is_err());

        let empty_mailbox = r#"{"name":"X","conditions":[{"field":"subject","value":"fatura"}],"action":{"kind":"move","mailbox":"  "}}"#;
        assert!(parse_llm_proposal(empty_mailbox, "mover faturas para pasta").is_err());
    }

    #[test]
    fn fallback_reports_ambiguity_for_missing_mailbox_name() {
        let prop = fallback_proposal("mover faturas para pasta").unwrap();
        assert_eq!(prop.source, ProposalSource::Fallback);
        assert_eq!(prop.rule.action, Action::Move(String::new()));
        assert_eq!(prop.rule.conditions.len(), 1);
        assert_eq!(prop.rule.conditions[0].field, Field::Subject);
        assert_eq!(prop.rule.conditions[0].value, "faturas");
        assert!(
            !prop.ambiguities.is_empty(),
            "deve sinalizar ambiguidade quando falta o nome da pasta"
        );
        assert!(validate_rule(&prop.rule).is_err());
    }

    #[test]
    fn fallback_deterministic_pt_br_matches_triage_decide() {
        let prop = fallback_proposal("newsletter de banco vai para Arquivo").unwrap();
        assert_eq!(prop.source, ProposalSource::Fallback);
        assert_eq!(prop.rule.action, Action::Move("Arquivo".into()));
        assert_eq!(
            prop.rule.conditions,
            vec![
                Condition {
                    field: Field::Subject,
                    value: "newsletter".into(),
                },
                Condition {
                    field: Field::Sender,
                    value: "banco".into(),
                },
            ]
        );
        assert!(prop.ambiguities.is_empty());
        assert!(validate_rule(&prop.rule).is_ok());

        let settings = Settings {
            rules: vec![prop.rule],
            ..Default::default()
        };
        let matching = Facts {
            sender_name: "Banco Exemplo".into(),
            address: "news@banco.example.com".into(),
            subject: "Newsletter de abril".into(),
            account: "Pessoal".into(),
            text: None,
        };
        assert_eq!(
            decide(&matching, &settings).unwrap().action,
            Action::Move("Arquivo".into())
        );

        let non_matching = Facts {
            sender_name: "Loja Exemplo".into(),
            address: "news@loja.example.com".into(),
            subject: "Newsletter de abril".into(),
            account: "Pessoal".into(),
            text: None,
        };
        assert_eq!(decide(&non_matching, &settings), None);
    }

    #[test]
    fn fallback_parses_explicit_multi_condition_and_domain() {
        let prop = fallback_proposal(
            "Assunto contém fatura e Domínio contém @energia.com marcar como importante",
        )
        .unwrap();
        assert_eq!(prop.rule.action, Action::Important);
        assert_eq!(
            prop.rule.conditions,
            vec![
                Condition {
                    field: Field::Subject,
                    value: "fatura".into(),
                },
                Condition {
                    field: Field::Domain,
                    value: "@energia.com".into(),
                },
            ]
        );
        assert!(prop.ambiguities.is_empty());
    }

    #[test]
    fn empty_sentence_is_rejected() {
        assert!(fallback_proposal("   ").is_err());
    }
}
