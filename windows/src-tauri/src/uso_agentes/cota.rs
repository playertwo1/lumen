//! As cotas dos agentes (Claude e Codex) que o app já lê sem chamar ninguém: a do Claude vem da
//! linha de status do Claude Code e do plano lido pelo link do celular; a do Codex, dos rollouts
//! locais dele. Usada pela delegação, pelos vigias e pelo resumo do WhatsApp.

use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Default)]
pub struct ClaudeQuotaCache {
    pub session_pct: Option<f64>,
    pub session_resets_at: Option<u64>,
    pub week_pct: Option<f64>,
    pub week_resets_at: Option<u64>,
    pub updated_at: u64,
}

impl ClaudeQuotaCache {
    pub fn update_from_statusline(&mut self, rate_limits: &serde_json::Value, now_sec: u64) {
        if let Some(five_hour) = rate_limits.get("five_hour") {
            if let Some(used) = five_hour.get("used_percentage").and_then(|v| v.as_f64()) {
                self.session_pct = Some(used);
            }
            if let Some(resets) = five_hour.get("resets_at") {
                if let Some(sec) = parse_resets_at(resets) {
                    self.session_resets_at = Some(sec);
                }
            }
        }
        if let Some(seven_day) = rate_limits.get("seven_day") {
            if let Some(used) = seven_day.get("used_percentage").and_then(|v| v.as_f64()) {
                self.week_pct = Some(used);
            }
            if let Some(resets) = seven_day.get("resets_at") {
                if let Some(sec) = parse_resets_at(resets) {
                    self.week_resets_at = Some(sec);
                }
            }
        }
        self.updated_at = now_sec;
    }

    /// O plano lido pelo link do celular: percentual usado e reset (segundos ou milissegundos).
    pub fn update_from_plan(
        &mut self,
        five_hour: Option<(f64, u64)>,
        seven_day: Option<(f64, u64)>,
        now_sec: u64,
    ) {
        let to_sec = |r: u64| if r > 10_000_000_000 { r / 1000 } else { r };
        if let Some((used_pct, resets_at)) = five_hour {
            if used_pct.is_finite() {
                self.session_pct = Some(used_pct.clamp(0.0, 100.0));
            }
            if resets_at > 0 {
                self.session_resets_at = Some(to_sec(resets_at));
            }
        }
        if let Some((used_pct, resets_at)) = seven_day {
            if used_pct.is_finite() {
                self.week_pct = Some(used_pct.clamp(0.0, 100.0));
            }
            if resets_at > 0 {
                self.week_resets_at = Some(to_sec(resets_at));
            }
        }
        self.updated_at = now_sec;
    }

    pub fn to_fields(
        &self,
        now_sec: u64,
    ) -> (Option<f64>, Option<i64>, Option<f64>, Option<i64>, bool) {
        let stale = self.updated_at == 0 || (now_sec.saturating_sub(self.updated_at) > 3600);
        // Janela que já zerou depois da última leitura: uso 0% e próximo reset desconhecido.
        let window = |pct: Option<f64>, reset: Option<u64>| match reset {
            Some(r) if r <= now_sec => (pct.map(|_| 0.0), None),
            Some(r) => (pct, Some(((r - now_sec) as i64 + 59) / 60)),
            None => (pct, None),
        };
        let (sess_pct, sess_min) = window(self.session_pct, self.session_resets_at);
        let (week_pct, week_min) = window(self.week_pct, self.week_resets_at);
        (sess_pct, sess_min, week_pct, week_min, stale)
    }
}

pub struct CodexQuotaPart {
    pub session_pct: Option<f64>,
    pub session_reset_min: Option<i64>,
    pub week_pct: Option<f64>,
    pub week_reset_min: Option<i64>,
    pub stale: bool,
}

pub fn parse_resets_at(val: &serde_json::Value) -> Option<u64> {
    if let Some(n) = val.as_u64() {
        if n > 1_000_000_000_000 {
            Some(n / 1000)
        } else if n > 0 {
            Some(n)
        } else {
            None
        }
    } else if let Some(i) = val.as_i64() {
        if i > 0 {
            let u = i as u64;
            if u > 1_000_000_000_000 {
                Some(u / 1000)
            } else {
                Some(u)
            }
        } else {
            None
        }
    } else if let Some(s) = val.as_str() {
        if let Some(ms) = crate::whatsapp::gateway::rfc3339_ms(Some(s)) {
            if ms > 0 {
                return Some((ms / 1000) as u64);
            }
        }
        // Fallback parse as u64 string
        if let Ok(n) = s.parse::<u64>() {
            if n > 1_000_000_000_000 {
                return Some(n / 1000);
            } else if n > 0 {
                return Some(n);
            }
        }
        None
    } else {
        None
    }
}

fn collect_jsonl_files(dir: &Path, files: &mut Vec<(std::time::SystemTime, PathBuf)>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect_jsonl_files(&path, files);
        } else if path.extension().and_then(|s| s.to_str()) == Some("jsonl") {
            if let Ok(mtime) = entry.metadata().and_then(|m| m.modified()) {
                files.push((mtime, path));
            }
        }
    }
}

/// Uma janela de cota do Codex (`primary` = 5 h, `secondary` = semana) do último registro.
/// Se o `resets_at` já passou, a janela zerou depois desse registro: o uso real é 0% e o próximo
/// reset só existe quando o Codex for usado de novo (por isso `None`).
fn codex_window(w: &serde_json::Value, now_sec: u64) -> Option<(Option<f64>, Option<i64>)> {
    let pct = w.get("used_percent").and_then(|x| x.as_f64());
    let reset = w.get("resets_at").and_then(parse_resets_at);
    match reset {
        Some(res) if res <= now_sec => Some((Some(0.0), None)),
        Some(res) => Some((pct, Some(((res - now_sec) as i64 + 59) / 60))),
        None if pct.is_some() => Some((pct, None)),
        None => None,
    }
}

pub fn read_codex_rollout_quota(sessions_dir: &Path, now_sec: u64) -> CodexQuotaPart {
    let mut files = Vec::new();
    collect_jsonl_files(sessions_dir, &mut files);
    // Sort descending by mtime
    files.sort_by_key(|a| std::cmp::Reverse(a.0));
    if files.len() > 256 {
        files.truncate(256);
    }

    let mut session_pct = None;
    let mut session_reset_min = None;
    let mut week_pct = None;
    let mut week_reset_min = None;
    let mut found_primary = false;
    let mut found_secondary = false;

    for (_, path) in files {
        if let Ok(content) = std::fs::read_to_string(&path) {
            let lines: Vec<&str> = content.lines().collect();
            for line in lines.iter().rev() {
                if line.contains("rate_limits") {
                    if let Ok(v) = serde_json::from_str::<serde_json::Value>(line) {
                        // Look for rate_limits object in payload, message, or root
                        let rl = if let Some(r) = v.pointer("/payload/rate_limits") {
                            r
                        } else if let Some(r) = v.get("rate_limits") {
                            r
                        } else if let Some(r) = v.pointer("/message/rate_limits") {
                            r
                        } else {
                            &v
                        };

                        if !found_primary {
                            if let Some(w) = rl.get("primary").or_else(|| rl.get("5h")) {
                                if let Some((p, r)) = codex_window(w, now_sec) {
                                    session_pct = p;
                                    session_reset_min = r;
                                    found_primary = true;
                                }
                            }
                        }

                        if !found_secondary {
                            if let Some(w) = rl.get("secondary").or_else(|| rl.get("7d")) {
                                if let Some((p, r)) = codex_window(w, now_sec) {
                                    week_pct = p;
                                    week_reset_min = r;
                                    found_secondary = true;
                                }
                            }
                        }

                        if found_primary && found_secondary {
                            break;
                        }
                    }
                }
            }
        }
        if found_primary && found_secondary {
            break;
        }
    }

    let stale = !found_primary && !found_secondary;
    CodexQuotaPart {
        session_pct,
        session_reset_min,
        week_pct,
        week_reset_min,
        stale,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    struct ScratchDir(PathBuf);
    impl ScratchDir {
        fn new(name: &str) -> Self {
            let p = std::env::temp_dir().join(format!("lumen-uso-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&p);
            std::fs::create_dir_all(&p).unwrap();
            Self(p)
        }
    }
    impl Drop for ScratchDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn a_linha_de_status_do_claude_preenche_o_cache() {
        let mut c = ClaudeQuotaCache::default();
        c.update_from_statusline(
            &json!({
                "five_hour": { "used_percentage": 12.5, "resets_at": 1_795_790_000_u64 },
                "seven_day": { "used_percentage": 40.0, "resets_at": 1_796_000_000_u64 }
            }),
            1_795_788_000,
        );
        let (s, s_min, w, w_min, stale) = c.to_fields(1_795_788_000);
        assert_eq!(s, Some(12.5));
        assert_eq!(s_min, Some((1_795_790_000 - 1_795_788_000 + 59) / 60));
        assert_eq!(w, Some(40.0));
        assert_eq!(w_min, Some((1_796_000_000 - 1_795_788_000 + 59) / 60));
        assert!(!stale);
        // Sem leitura nenhuma, ou com leitura de mais de 1 h, a cota é velha.
        assert!(ClaudeQuotaCache::default().to_fields(1_795_788_000).4);
        assert!(c.to_fields(1_795_788_000 + 3601).4);
    }

    #[test]
    fn janela_que_ja_zerou_vira_zero_e_sem_proximo_reset() {
        let mut c = ClaudeQuotaCache::default();
        c.update_from_statusline(
            &json!({ "five_hour": { "used_percentage": 90.0, "resets_at": 1_000_u64 } }),
            2_000,
        );
        let (s, s_min, _, _, _) = c.to_fields(5_000);
        assert_eq!(s, Some(0.0));
        assert_eq!(s_min, None);
    }

    #[test]
    fn test_codex_rollout_quota() {
        let dir = ScratchDir::new("codex-quota");
        let sub = dir.0.join("2026").join("11");
        std::fs::create_dir_all(&sub).unwrap();
        let file_path = sub.join("session1.jsonl");
        let line = json!({
            "type": "event_msg",
            "payload": {
                "type": "token_count",
                "rate_limits": {
                    "primary": { "used_percent": 12.3, "resets_at": 9999999999_u64 },
                    "secondary": { "used_percent": 45.6, "resets_at": 9999999999_u64 }
                }
            }
        });
        std::fs::write(&file_path, line.to_string() + "\n").unwrap();

        let quota = read_codex_rollout_quota(&dir.0, 1000);
        assert_eq!(quota.session_pct, Some(12.3));
        assert_eq!(quota.week_pct, Some(45.6));
        assert!(!quota.stale);
    }

    #[test]
    fn test_codex_rollout_quota_janela_ja_zerada() {
        // Registro antigo: a janela de 5 h já zerou, a semanal ainda não.
        let dir = ScratchDir::new("codex-quota-expired");
        std::fs::create_dir_all(&dir.0).unwrap();
        let line = json!({
            "payload": {
                "rate_limits": {
                    "primary": { "used_percent": 52.0, "resets_at": 1_000_u64 },
                    "secondary": { "used_percent": 28.0, "resets_at": 1_000_000_u64 }
                }
            }
        });
        std::fs::write(dir.0.join("s.jsonl"), line.to_string() + "\n").unwrap();

        let quota = read_codex_rollout_quota(&dir.0, 5_000);
        assert_eq!(quota.session_pct, Some(0.0));
        assert_eq!(quota.session_reset_min, None);
        assert_eq!(quota.week_pct, Some(28.0));
        assert_eq!(quota.week_reset_min, Some((1_000_000 - 5_000 + 59) / 60));
        assert!(!quota.stale);
    }
}
