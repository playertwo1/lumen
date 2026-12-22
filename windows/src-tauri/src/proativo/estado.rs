// O que o pró-ativo guarda (J6): só ids opacos (hashes), datas, estados e números. **Nunca texto de
// conversa, de e-mail ou de promessa**: a frase de uma promessa é lida da cópia cifrada na hora de
// mostrar, pelo id da mensagem. O arquivo é `proativo/proativo.json` na pasta de configuração.

use std::collections::BTreeMap;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};

use super::dose::Kind;

/// No máximo tantas promessas e tantos avisos ficam guardados (os mais velhos saem primeiro).
pub const MAX_PROMISES: usize = 300;
pub const MAX_AVISOS: usize = 400;
/// O limite de "conversa esperando", em horas.
pub const DEFAULT_WAIT_H: i64 = 4;
pub const MIN_WAIT_H: i64 = 1;
pub const MAX_WAIT_H: i64 = 72;
/// O limite de "esperando resposta do outro", em dias (L-DU10).
pub const DEFAULT_FOLLOWUP_DAYS: i64 = 3;
pub const MIN_FOLLOWUP_DAYS: i64 = 1;
pub const MAX_FOLLOWUP_DAYS: i64 = 30;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PState {
    /// Esperando o dia (ou o dono preencher a data).
    Open,
    /// O lembrete já saiu.
    Reminded,
    Done,
    Dismissed,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PromiseChannel {
    #[default]
    Whatsapp,
    Email,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Promise {
    pub id: String,
    /// Canal de origem da promessa (padrão `whatsapp` para leitura compatível de `proativo.json` legado).
    #[serde(default)]
    pub channel: PromiseChannel,
    /// O id opaco do cartão da conversa (`kanban::card_id` no WhatsApp ou `em-<hash>` no e-mail).
    pub chat_id: String,
    pub msg_id: String,
    /// `aaaa-mm-dd`; vazio enquanto o dono não preenche.
    pub date: Option<String>,
    /// Por que a data ficou em branco (código curto).
    pub why: Option<String>,
    pub state: PState,
    pub at_ms: i64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AState {
    New,
    Dismissed,
}

/// Um aviso que já saiu. A chave não muda e impede que o mesmo aviso saia duas vezes.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Aviso {
    pub key: String,
    pub kind: Kind,
    pub chat_id: String,
    /// A mensagem, a promessa ou a proposta a que o aviso se refere (id opaco).
    pub ref_id: String,
    pub at_ms: i64,
    pub state: AState,
}

#[allow(clippy::enum_variant_names)]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RuleKind {
    /// Não avisar mais sobre esta conversa (silencia espera e promessas para o `chat_id`).
    MuteChat,
    /// Não avisar mais sobre sugestões de compromisso da agenda.
    MuteSuggestionAgenda,
    /// Não avisar mais sobre sugestões de rotina repetida.
    MuteSuggestionRotina,
}

/// Regra local aprendida pelo feedback do dono: só ids opacos e tipo, nunca texto nem nome.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SuppressionRule {
    pub id: String,
    pub kind: RuleKind,
    /// Id opaco do cartão da conversa (`kanban::card_id`), só em `MuteChat`.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub chat_id: String,
    pub at_ms: i64,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct State {
    pub quiet_start: Option<i64>,
    pub quiet_end: Option<i64>,
    /// Limite de "conversa esperando" por conversa (id do cartão → horas).
    pub limits: BTreeMap<String, i64>,
    /// Limite de "esperando resposta do outro", em dias (padrão 3).
    pub followup_days: Option<i64>,
    pub promises: Vec<Promise>,
    pub avisos: Vec<Aviso>,
    /// Regras ativas de supressão (silenciar conversa ou tipo de sugestão).
    pub rules: Vec<SuppressionRule>,
    /// Contagens locais de feedback (D26: nunca viram painel de números no app).
    pub useful_count: u64,
    pub not_useful_count: u64,
    /// Mensagens do dono mais velhas que isto já foram lidas em busca de promessa.
    pub scan_ms: i64,
    /// A última varredura de sugestões (no máximo a cada 30 min).
    pub suggest_ms: i64,
    /// O aviso de cota baixa já saiu neste período sem cota.
    pub quota_told: bool,
    /// Último clique do dono em qualquer ação dos avisos (ms UTC); nunca texto.
    pub last_interaction_ms: Option<i64>,
    /// Campo legado de pausa automática: mantido só para leitura compatível de `proativo.json`
    /// antigo e limpo automaticamente na migração ou ao religar (autoridade única em `politica`).
    pub auto_paused: bool,
}

pub fn hash_id(prefix: &str, seed: &str) -> String {
    let digest = ring::digest::digest(&ring::digest::SHA256, seed.as_bytes());
    let hex: String = digest.as_ref()[..8]
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    format!("{prefix}-{hex}")
}

pub fn clamp_hours(hours: i64) -> i64 {
    hours.clamp(MIN_WAIT_H, MAX_WAIT_H)
}

pub fn clamp_followup_days(days: i64) -> i64 {
    days.clamp(MIN_FOLLOWUP_DAYS, MAX_FOLLOWUP_DAYS)
}

/// Sobe o limite de espera de uma conversa (dobra e limita em 1–72 h).
pub fn step_up_hours(current: i64) -> i64 {
    clamp_hours(clamp_hours(current).saturating_mul(2))
}

impl State {
    pub fn limit_hours(&self, chat_id: &str) -> i64 {
        self.limits
            .get(chat_id)
            .copied()
            .map_or(DEFAULT_WAIT_H, clamp_hours)
    }

    pub fn followup_days(&self) -> i64 {
        self.followup_days
            .map_or(DEFAULT_FOLLOWUP_DAYS, clamp_followup_days)
    }

    pub fn has_key(&self, key: &str) -> bool {
        self.avisos.iter().any(|a| a.key == key)
    }

    pub fn push_aviso(&mut self, aviso: Aviso) {
        self.avisos.push(aviso);
        if self.avisos.len() > MAX_AVISOS {
            let drop = self.avisos.len() - MAX_AVISOS;
            self.avisos.drain(..drop);
        }
    }

    pub fn push_promise(&mut self, promise: Promise) {
        if self.promises.iter().any(|p| p.id == promise.id) {
            return;
        }
        self.promises.push(promise);
        if self.promises.len() > MAX_PROMISES {
            let drop = self.promises.len() - MAX_PROMISES;
            self.promises.drain(..drop);
        }
    }

    pub fn promise_mut(&mut self, id: &str) -> Option<&mut Promise> {
        self.promises.iter_mut().find(|p| p.id == id)
    }

    pub fn push_rule(&mut self, rule: SuppressionRule) {
        if self.rules.iter().any(|r| r.id == rule.id) {
            return;
        }
        self.rules.push(rule);
    }

    pub fn remove_rule(&mut self, id: &str) -> bool {
        let before = self.rules.len();
        self.rules.retain(|r| r.id != id);
        self.rules.len() < before
    }

    pub fn is_chat_muted(&self, chat_id: &str) -> bool {
        !chat_id.is_empty()
            && self
                .rules
                .iter()
                .any(|r| r.kind == RuleKind::MuteChat && r.chat_id == chat_id)
    }

    pub fn is_suggestion_muted(&self, sub: &str) -> bool {
        let target = match sub {
            "agenda" => RuleKind::MuteSuggestionAgenda,
            "rotina" => RuleKind::MuteSuggestionRotina,
            _ => return false,
        };
        self.rules.iter().any(|r| r.kind == target)
    }
}

pub fn dir() -> PathBuf {
    crate::platform::config_dir().join("proativo")
}

pub fn load_from(dir: &std::path::Path) -> State {
    std::fs::read(dir.join("proativo.json"))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

/// Grava por um temporário e uma troca. Só ids, datas e números vão ao arquivo.
pub fn save_to(dir: &std::path::Path, state: &State) -> bool {
    serde_json::to_vec(state)
        .map_err(|e| e.to_string())
        .and_then(|bytes| crate::tasks::store::write_atomic(&dir.join("proativo.json"), &bytes))
        .is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_limit_is_4_hours_by_default_and_clamped() {
        let mut s = State::default();
        assert_eq!(s.limit_hours("c"), 4);
        s.limits.insert("c".into(), 0);
        assert_eq!(s.limit_hours("c"), 1);
        s.limits.insert("c".into(), 500);
        assert_eq!(s.limit_hours("c"), 72);
        s.limits.insert("c".into(), 12);
        assert_eq!(s.limit_hours("c"), 12);
    }

    #[test]
    fn the_file_holds_ids_and_dates_but_no_text() {
        let dir =
            std::env::temp_dir().join(format!("lumen-proativo-estado-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let mut s = State::default();
        s.push_promise(Promise {
            id: "pr-1".into(),
            channel: PromiseChannel::Whatsapp,
            chat_id: "c1".into(),
            msg_id: "m1".into(),
            date: Some("2026-12-04".into()),
            why: None,
            state: PState::Open,
            at_ms: 5,
        });
        s.push_aviso(Aviso {
            key: "espera:c1:m1".into(),
            kind: Kind::Waiting,
            chat_id: "c1".into(),
            ref_id: "m1".into(),
            at_ms: 9,
            state: AState::New,
        });
        assert!(save_to(&dir, &s));
        let back = load_from(&dir);
        assert_eq!(back.promises, s.promises);
        assert_eq!(back.avisos, s.avisos);
        let raw = std::fs::read_to_string(dir.join("proativo.json")).unwrap();
        assert!(raw.contains("2026-12-04") && !raw.to_lowercase().contains("te mando"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn duplicates_are_ignored_and_the_oldest_leave_first() {
        let mut s = State::default();
        let p = |id: &str| Promise {
            id: id.into(),
            channel: PromiseChannel::Whatsapp,
            chat_id: "c".into(),
            msg_id: id.into(),
            date: None,
            why: None,
            state: PState::Open,
            at_ms: 0,
        };
        s.push_promise(p("a"));
        s.push_promise(p("a"));
        assert_eq!(s.promises.len(), 1);
        for i in 0..(MAX_PROMISES + 5) {
            s.push_promise(p(&format!("x{i}")));
        }
        assert_eq!(s.promises.len(), MAX_PROMISES);
        assert!(s.promises.iter().all(|x| x.id != "a"));
    }

    #[test]
    fn the_followup_threshold_defaults_to_3_days_and_is_clamped() {
        let mut s = State::default();
        assert_eq!(s.followup_days(), DEFAULT_FOLLOWUP_DAYS);
        assert_eq!(s.followup_days(), 3);
        s.followup_days = Some(0);
        assert_eq!(s.followup_days(), MIN_FOLLOWUP_DAYS);
        s.followup_days = Some(99);
        assert_eq!(s.followup_days(), MAX_FOLLOWUP_DAYS);
        s.followup_days = Some(5);
        assert_eq!(s.followup_days(), 5);
    }

    #[test]
    fn followup_avisos_and_threshold_serialize_without_plaintext_or_names() {
        let dir = std::env::temp_dir().join(format!(
            "lumen-proativo-estado-followup-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        let mut s = State {
            followup_days: Some(5),
            ..State::default()
        };
        s.push_aviso(Aviso {
            key: format!("cobrar:c1:{}", hash_id("m", "m-out-1")),
            kind: Kind::FollowUp,
            chat_id: "c1".into(),
            ref_id: "m-out-1".into(),
            at_ms: 123,
            state: AState::New,
        });
        assert!(save_to(&dir, &s));
        let back = load_from(&dir);
        assert_eq!(back.followup_days(), 5);
        assert_eq!(back.avisos, s.avisos);
        let raw = std::fs::read_to_string(dir.join("proativo.json")).unwrap();
        assert!(raw.contains("\"followupDays\":5"));
        assert!(raw.contains("\"kind\":\"followUp\""));
        assert!(!raw.contains("Ana") && !raw.contains("contrato"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn legacy_state_without_pause_fields_loads_with_defaults() {
        let raw = r#"{"quietStart":22,"quietEnd":7,"limits":{},"promises":[],"avisos":[],"scanMs":10,"suggestMs":20,"quotaTold":false}"#;
        let s: State = serde_json::from_str(raw).unwrap();
        assert_eq!(s.last_interaction_ms, None);
        assert!(!s.auto_paused);
    }

    #[test]
    fn suppression_rules_persist_deduplicate_delete_and_keep_no_plaintext() {
        let dir = std::env::temp_dir().join(format!(
            "lumen-proativo-estado-rules-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        let mut s = State::default();
        let chat_rule = SuppressionRule {
            id: hash_id("rl", "mute-chat:c1"),
            kind: RuleKind::MuteChat,
            chat_id: "c1".into(),
            at_ms: 100,
        };
        s.push_rule(chat_rule.clone());
        s.push_rule(chat_rule.clone());
        assert_eq!(s.rules.len(), 1);
        assert!(s.is_chat_muted("c1"));
        assert!(!s.is_chat_muted("c2"));

        let agenda_rule = SuppressionRule {
            id: hash_id("rl", "mute-sug:agenda"),
            kind: RuleKind::MuteSuggestionAgenda,
            chat_id: String::new(),
            at_ms: 200,
        };
        s.push_rule(agenda_rule.clone());
        assert!(s.is_suggestion_muted("agenda"));
        assert!(!s.is_suggestion_muted("rotina"));

        assert!(save_to(&dir, &s));
        let raw = std::fs::read_to_string(dir.join("proativo.json")).unwrap();
        assert!(!raw.contains("Ana") && !raw.contains("contrato"));
        let mut back = load_from(&dir);
        assert_eq!(back.rules, s.rules);
        assert!(back.remove_rule(&chat_rule.id));
        assert!(!back.remove_rule(&chat_rule.id));
        assert!(!back.is_chat_muted("c1"));
        assert!(back.is_suggestion_muted("agenda"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn legacy_promise_without_channel_defaults_to_whatsapp_and_email_promise_keeps_only_hashes() {
        let legacy = r#"{"quietStart":22,"quietEnd":7,"limits":{},"promises":[{"id":"pr-legacy","chatId":"wa-1","msgId":"m1","date":"2026-12-10","why":null,"state":"open","atMs":42}],"avisos":[],"scanMs":10,"suggestMs":20,"quotaTold":false}"#;
        let loaded: State = serde_json::from_str(legacy).expect("legacy proativo.json");
        assert_eq!(loaded.promises.len(), 1);
        assert_eq!(loaded.promises[0].channel, PromiseChannel::Whatsapp);

        let dir = std::env::temp_dir().join(format!(
            "lumen-proativo-estado-email-promise-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        let mut s = State::default();
        s.push_promise(Promise {
            id: hash_id("pr", "email:em-1/em-2"),
            channel: PromiseChannel::Email,
            chat_id: hash_id("em", "conta/thread-1"),
            msg_id: hash_id("em", "conta/msg/m-1"),
            date: Some("2026-12-12".into()),
            why: None,
            state: PState::Open,
            at_ms: 99,
        });
        assert!(save_to(&dir, &s));
        let back = load_from(&dir);
        assert_eq!(back.promises, s.promises);
        assert_eq!(back.promises[0].channel, PromiseChannel::Email);
        assert!(back.promises[0].chat_id.starts_with("em-"));
        assert!(back.promises[0].msg_id.starts_with("em-"));
        let raw = std::fs::read_to_string(dir.join("proativo.json")).unwrap();
        assert!(raw.contains("\"channel\":\"email\""));
        assert!(!raw.contains("ana@") && !raw.contains("contrato"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn step_up_hours_doubles_and_clamps_between_1_and_72() {
        assert_eq!(step_up_hours(1), 2);
        assert_eq!(step_up_hours(4), 8);
        assert_eq!(step_up_hours(8), 16);
        assert_eq!(step_up_hours(40), 72);
        assert_eq!(step_up_hours(72), 72);
        assert_eq!(step_up_hours(0), 2);
    }
}
