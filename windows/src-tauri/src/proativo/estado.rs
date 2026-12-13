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

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Promise {
    pub id: String,
    /// O id opaco do cartão da conversa (`kanban::card_id`).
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

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct State {
    pub quiet_start: Option<i64>,
    pub quiet_end: Option<i64>,
    /// Limite de "conversa esperando" por conversa (id do cartão → horas).
    pub limits: BTreeMap<String, i64>,
    pub promises: Vec<Promise>,
    pub avisos: Vec<Aviso>,
    /// Mensagens do dono mais velhas que isto já foram lidas em busca de promessa.
    pub scan_ms: i64,
    /// A última varredura de sugestões (no máximo a cada 30 min).
    pub suggest_ms: i64,
    /// O aviso de cota baixa já saiu neste período sem cota.
    pub quota_told: bool,
    /// Último clique do dono em qualquer ação dos avisos (ms UTC); nunca texto.
    pub last_interaction_ms: Option<i64>,
    /// Avisos pausados automaticamente depois de dias sem clique (O4).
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

impl State {
    pub fn limit_hours(&self, chat_id: &str) -> i64 {
        self.limits
            .get(chat_id)
            .copied()
            .map_or(DEFAULT_WAIT_H, clamp_hours)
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
    fn legacy_state_without_pause_fields_loads_with_defaults() {
        let raw = r#"{"quietStart":22,"quietEnd":7,"limits":{},"promises":[],"avisos":[],"scanMs":10,"suggestMs":20,"quotaTold":false}"#;
        let s: State = serde_json::from_str(raw).unwrap();
        assert_eq!(s.last_interaction_ms, None);
        assert!(!s.auto_paused);
    }
}
