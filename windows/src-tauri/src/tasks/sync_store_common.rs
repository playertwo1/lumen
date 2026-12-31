//! Helpers privados compartilhados pelas lojas de sync v1.1 (`crate::tasks`).
//!
//! Centraliza leitura/gravação atômica de estado JSON, retenção de 90 dias (lápides
//! e histórico de mutações aplicadas) e guarda de troca de sala pareada.

use std::collections::BTreeMap;
use std::fs;
use std::path::Path;

use serde::de::DeserializeOwned;
use serde::Serialize;

use super::store::write_atomic;
use super::sync::room_tag;
use crate::whatsapp::gateway::rfc3339_ms;

/// §9.3: retenção mínima de 90 dias para lápides e mutações aplicadas.
pub(super) const RETENTION_90_DAYS_MS: i64 = 90 * 86_400 * 1000;

/// Garante o diretório, lê e desserializa o JSON de estado (com fallback `Default`)
/// e normaliza `schema_version == 0` para `default_schema_version`.
pub(super) fn load_json_state<T>(
    dir: &Path,
    filename: &str,
    default_schema_version: u32,
    schema_version: impl FnOnce(&mut T) -> &mut u32,
) -> T
where
    T: DeserializeOwned + Default,
{
    let _ = fs::create_dir_all(dir);
    let path = dir.join(filename);
    let mut state = fs::read(&path)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<T>(&bytes).ok())
        .unwrap_or_default();
    let version = schema_version(&mut state);
    if *version == 0 {
        *version = default_schema_version;
    }
    state
}

/// Serializa o estado em JSON formatado e grava de forma atômica em `dir/filename`.
pub(super) fn persist_json_state<T: Serialize>(
    dir: &Path,
    filename: &str,
    state: &T,
) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(state).map_err(|e| e.to_string())?;
    let res = write_atomic(&dir.join(filename), &bytes);
    #[cfg(test)]
    if res.is_ok() {
        record_test_persist(filename, bytes.len());
    }
    res
}

#[cfg(test)]
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub(super) struct PersistStats {
    pub total_writes: usize,
    pub total_bytes: usize,
    pub by_filename: BTreeMap<String, usize>,
}

#[cfg(test)]
impl PersistStats {
    pub(super) fn writes_for(&self, filename: &str) -> usize {
        self.by_filename.get(filename).copied().unwrap_or(0)
    }
}

#[cfg(test)]
thread_local! {
    static TEST_PERSIST_RECORDER: std::cell::RefCell<Option<PersistStats>> =
        const { std::cell::RefCell::new(None) };
}

#[cfg(test)]
fn record_test_persist(filename: &str, bytes_len: usize) {
    TEST_PERSIST_RECORDER.with(|slot| {
        if let Some(stats) = slot.borrow_mut().as_mut() {
            stats.total_writes += 1;
            stats.total_bytes += bytes_len;
            *stats.by_filename.entry(filename.to_string()).or_insert(0) += 1;
        }
    });
}

#[cfg(test)]
pub(super) fn measure_persists<R>(f: impl FnOnce() -> R) -> (R, PersistStats) {
    let prev =
        TEST_PERSIST_RECORDER.with(|slot| slot.borrow_mut().replace(PersistStats::default()));
    let result = f();
    let stats = TEST_PERSIST_RECORDER.with(|slot| {
        let current = slot.borrow_mut().take().unwrap_or_default();
        if let Some(mut parent) = prev {
            parent.total_writes += current.total_writes;
            parent.total_bytes += current.total_bytes;
            for (k, v) in &current.by_filename {
                *parent.by_filename.entry(k.clone()).or_insert(0) += *v;
            }
            *slot.borrow_mut() = Some(parent);
        }
        current
    });
    (result, stats)
}

/// Retorna `true` se `timestamp` (RFC-3339) estiver dentro da janela `retention_ms`
/// em relação a `now_ms`. Timestamps não parseáveis são mantidos (`true`).
pub(super) fn is_within_retention(timestamp: &str, now_ms: i64, retention_ms: i64) -> bool {
    rfc3339_ms(Some(timestamp))
        .map(|ms| now_ms.saturating_sub(ms) <= retention_ms)
        .unwrap_or(true)
}

/// Remove entradas cuja data de exclusão ultrapassou `RETENTION_90_DAYS_MS` e retorna
/// quantas entradas foram removidas.
pub(super) fn prune_tombstone_map<T>(
    tombstones: &mut BTreeMap<String, T>,
    now_ms: i64,
    deleted_at: impl Fn(&T) -> &str,
) -> usize {
    let before = tombstones.len();
    tombstones
        .retain(|_, tomb| is_within_retention(deleted_at(tomb), now_ms, RETENTION_90_DAYS_MS));
    before - tombstones.len()
}

/// Detecta troca de sala pareada via `room_tag`.
/// Retorna `false` se `paired_room` já corresponde à sala; caso contrário atualiza
/// `paired_room`, limpa `last_error` e retorna `true`.
pub(super) fn begin_room_change(
    paired_room: &mut Option<String>,
    last_error: &mut Option<String>,
    room: &str,
) -> bool {
    let tag = room_tag(room);
    if paired_room.as_deref() == Some(tag.as_str()) {
        return false;
    }
    *paired_room = Some(tag);
    *last_error = None;
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tasks::sync::new_uuid_v4;
    use crate::whatsapp::gateway::iso_utc;
    use serde::Deserialize;
    use std::path::PathBuf;

    #[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
    struct SampleState {
        #[serde(default)]
        schema_version: u32,
        #[serde(default)]
        value: String,
    }

    impl Default for SampleState {
        fn default() -> Self {
            Self {
                schema_version: 3,
                value: "padrao".to_string(),
            }
        }
    }

    struct TempDir(PathBuf);

    impl TempDir {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!(
                "lumen-sync-store-common-{name}-{}-{}",
                std::process::id(),
                new_uuid_v4()
            ));
            let _ = fs::remove_dir_all(&dir);
            Self(dir)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn load_json_state_creates_dir_and_uses_default_when_missing() {
        let dir = TempDir::new("missing");
        assert!(!dir.0.exists());

        let state: SampleState = load_json_state(&dir.0, "state.json", 3, |s: &mut SampleState| {
            &mut s.schema_version
        });
        assert!(dir.0.exists());
        assert_eq!(state, SampleState::default());
    }

    #[test]
    fn load_json_state_falls_back_to_default_on_corrupt_json() {
        let dir = TempDir::new("corrupt");
        fs::create_dir_all(&dir.0).unwrap();
        fs::write(dir.0.join("state.json"), b"{json invalido").unwrap();

        let state: SampleState = load_json_state(&dir.0, "state.json", 3, |s: &mut SampleState| {
            &mut s.schema_version
        });
        assert_eq!(state, SampleState::default());
    }

    #[test]
    fn load_json_state_normalizes_zero_schema_version() {
        let dir = TempDir::new("schema-zero");
        fs::create_dir_all(&dir.0).unwrap();
        fs::write(
            dir.0.join("state.json"),
            br#"{"schema_version": 0, "value": "salvo"}"#,
        )
        .unwrap();

        let state: SampleState = load_json_state(&dir.0, "state.json", 7, |s: &mut SampleState| {
            &mut s.schema_version
        });
        assert_eq!(state.schema_version, 7);
        assert_eq!(state.value, "salvo");
    }

    #[test]
    fn persist_and_load_json_state_round_trip() {
        let dir = TempDir::new("roundtrip");
        fs::create_dir_all(&dir.0).unwrap();
        let original = SampleState {
            schema_version: 2,
            value: "ok".to_string(),
        };

        persist_json_state(&dir.0, "state.json", &original).unwrap();
        let loaded: SampleState =
            load_json_state(&dir.0, "state.json", 3, |s: &mut SampleState| {
                &mut s.schema_version
            });
        assert_eq!(loaded, original);
    }

    #[test]
    fn retention_90_days_boundaries_and_unparseable_timestamps() {
        let now_ms = 1_798_200_000_000i64;
        let exact_boundary = iso_utc(now_ms - RETENTION_90_DAYS_MS);
        let future_ts = iso_utc(now_ms + 60_000);

        assert!(is_within_retention(
            &exact_boundary,
            now_ms,
            RETENTION_90_DAYS_MS
        ));
        assert!(!is_within_retention(
            &exact_boundary,
            now_ms + 1,
            RETENTION_90_DAYS_MS
        ));
        assert!(is_within_retention(
            &future_ts,
            now_ms,
            RETENTION_90_DAYS_MS
        ));
        assert!(is_within_retention(
            "nao-e-data",
            now_ms,
            RETENTION_90_DAYS_MS
        ));
        assert!(is_within_retention("", now_ms, RETENTION_90_DAYS_MS));
    }

    #[test]
    fn prune_tombstone_map_removes_only_expired_parseable_entries() {
        let now_ms = 1_798_200_000_000i64;
        let mut map = BTreeMap::new();
        map.insert(
            "expired".to_string(),
            iso_utc(now_ms - RETENTION_90_DAYS_MS - 1),
        );
        map.insert(
            "boundary".to_string(),
            iso_utc(now_ms - RETENTION_90_DAYS_MS),
        );
        map.insert("recent".to_string(), iso_utc(now_ms - 1_000));
        map.insert("corrupt".to_string(), "invalido".to_string());

        let removed = prune_tombstone_map(&mut map, now_ms, |ts| ts.as_str());
        assert_eq!(removed, 1);
        assert!(!map.contains_key("expired"));
        assert!(map.contains_key("boundary"));
        assert!(map.contains_key("recent"));
        assert!(map.contains_key("corrupt"));
    }

    #[test]
    fn begin_room_change_detects_new_same_and_switched_rooms() {
        let mut paired_room = None;
        let mut last_error = Some("erro anterior".to_string());

        assert!(begin_room_change(
            &mut paired_room,
            &mut last_error,
            "sala-1"
        ));
        assert_eq!(paired_room.as_deref(), Some(room_tag("sala-1").as_str()));
        assert!(last_error.is_none());

        last_error = Some("erro atual".to_string());
        assert!(!begin_room_change(
            &mut paired_room,
            &mut last_error,
            "sala-1"
        ));
        assert_eq!(last_error.as_deref(), Some("erro atual"));

        assert!(begin_room_change(
            &mut paired_room,
            &mut last_error,
            "sala-2"
        ));
        assert_eq!(paired_room.as_deref(), Some(room_tag("sala-2").as_str()));
        assert!(last_error.is_none());
    }
}
