//! As cotas dos agentes (Claude e Codex) que o app já lê sem chamar ninguém: a do Claude vem da
//! linha de status do Claude Code e do plano lido pelo link do celular; a do Codex, dos rollouts
//! locais dele. Usada pela delegação, pelos vigias e pelo resumo do WhatsApp.

use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::SystemTime;

const MAX_QUOTA_FILES: usize = 256;
const TAIL_CHUNK_BYTES: usize = 64 * 1024;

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

/// Leitura bruta de cota do Codex com idade (`mtime_sec`) para a fila autorizada (MC09).
/// Não aplica o zeramento automático de `resets_at <= now_sec` para que leitura velha nunca vire "livre".
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct CodexQuotaReading {
    pub session_used_pct: Option<f64>,
    pub session_resets_at: Option<u64>,
    pub week_used_pct: Option<f64>,
    pub week_resets_at: Option<u64>,
    pub mtime_sec: Option<u64>,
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

#[derive(Debug, Clone, Copy, PartialEq)]
struct RawCodexWindow {
    used_percent: Option<f64>,
    resets_at: Option<u64>,
}

impl RawCodexWindow {
    fn parse(w: &serde_json::Value) -> Option<Self> {
        let used_percent = w.get("used_percent").and_then(|x| x.as_f64());
        let resets_at = w.get("resets_at").and_then(parse_resets_at);
        if resets_at.is_some() || used_percent.is_some() {
            Some(Self {
                used_percent,
                resets_at,
            })
        } else {
            None
        }
    }

    /// Uma janela de cota do Codex (`primary` = 5 h, `secondary` = semana) do último registro.
    /// Se o `resets_at` já passou, a janela zerou depois desse registro: o uso real é 0% e o
    /// próximo reset só existe quando o Codex for usado de novo (por isso `None`).
    fn evaluate(self, now_sec: u64) -> (Option<f64>, Option<i64>) {
        match self.resets_at {
            Some(res) if res <= now_sec => (Some(0.0), None),
            Some(res) => (self.used_percent, Some(((res - now_sec) as i64 + 59) / 60)),
            None => (self.used_percent, None),
        }
    }
}

#[derive(Debug, Clone, Default)]
struct CachedQuotaFile {
    len: u64,
    modified: Option<SystemTime>,
    offset: u64,
    primary: Option<RawCodexWindow>,
    secondary: Option<RawCodexWindow>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) struct QuotaReadStats {
    pub(crate) bytes_read: u64,
    pub(crate) files_opened: usize,
}

#[derive(Debug, Clone, Default)]
pub struct CodexQuotaCache {
    files: HashMap<PathBuf, CachedQuotaFile>,
}

struct RolloutFileMeta {
    modified: SystemTime,
    len: u64,
    path: PathBuf,
}

fn collect_jsonl_files(dir: &Path, files: &mut Vec<RolloutFileMeta>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect_jsonl_files(&path, files);
        } else if path.extension().and_then(|s| s.to_str()) == Some("jsonl") {
            if let Ok(meta) = entry.metadata() {
                if let Ok(modified) = meta.modified() {
                    files.push(RolloutFileMeta {
                        modified,
                        len: meta.len(),
                        path,
                    });
                }
            }
        }
    }
}

fn parse_quota_str(line: &str) -> (Option<RawCodexWindow>, Option<RawCodexWindow>) {
    let line = line.trim();
    if line.is_empty() || !line.contains("rate_limits") {
        return (None, None);
    }
    let Ok(v) = serde_json::from_str::<serde_json::Value>(line) else {
        return (None, None);
    };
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

    let primary = rl
        .get("primary")
        .or_else(|| rl.get("5h"))
        .and_then(RawCodexWindow::parse);
    let secondary = rl
        .get("secondary")
        .or_else(|| rl.get("7d"))
        .and_then(RawCodexWindow::parse);
    (primary, secondary)
}

fn parse_quota_line(raw_line: &[u8]) -> (Option<RawCodexWindow>, Option<RawCodexWindow>) {
    let cow = String::from_utf8_lossy(raw_line);
    parse_quota_str(&cow)
}

fn scan_lines_rev(
    lines_slice: &[u8],
    primary: &mut Option<RawCodexWindow>,
    secondary: &mut Option<RawCodexWindow>,
) {
    if let Ok(text) = std::str::from_utf8(lines_slice) {
        if !text.contains("rate_limits") {
            return;
        }
        for line in text.lines().rev() {
            let (p, s) = parse_quota_str(line);
            if primary.is_none() && p.is_some() {
                *primary = p;
            }
            if secondary.is_none() && s.is_some() {
                *secondary = s;
            }
            if primary.is_some() && secondary.is_some() {
                break;
            }
        }
        return;
    }

    for raw_line in lines_slice.rsplit(|&b| b == b'\n') {
        if raw_line.is_empty() {
            continue;
        }
        let (p, s) = parse_quota_line(raw_line);
        if primary.is_none() && p.is_some() {
            *primary = p;
        }
        if secondary.is_none() && s.is_some() {
            *secondary = s;
        }
        if primary.is_some() && secondary.is_some() {
            break;
        }
    }
}

fn scan_lines_fwd(
    lines_slice: &[u8],
    primary: &mut Option<RawCodexWindow>,
    secondary: &mut Option<RawCodexWindow>,
) {
    if let Ok(text) = std::str::from_utf8(lines_slice) {
        if !text.contains("rate_limits") {
            return;
        }
        for line in text.lines() {
            let (p, s) = parse_quota_str(line);
            if let Some(p) = p {
                *primary = Some(p);
            }
            if let Some(s) = s {
                *secondary = Some(s);
            }
        }
        return;
    }

    for raw_line in lines_slice.split(|&b| b == b'\n') {
        if raw_line.is_empty() {
            continue;
        }
        let (p, s) = parse_quota_line(raw_line);
        if let Some(p) = p {
            *primary = Some(p);
        }
        if let Some(s) = s {
            *secondary = Some(s);
        }
    }
}

fn read_chunk_exact_or_eof(file: &mut File, buf: &mut [u8]) -> std::io::Result<usize> {
    let mut total = 0;
    while total < buf.len() {
        let n = file.read(&mut buf[total..])?;
        if n == 0 {
            break;
        }
        total += n;
    }
    Ok(total)
}

/// Lê do fim para o começo em pedaços de 64 KiB até achar `primary` e `secondary` ou chegar ao
/// início do arquivo. Preserva linhas que cruzam fronteiras de bloco e linhas sem `\n` final.
fn read_tail_chunks(
    file: &mut File,
    modified: SystemTime,
) -> std::io::Result<(CachedQuotaFile, u64)> {
    let len = file.metadata()?.len();
    if len == 0 {
        return Ok((
            CachedQuotaFile {
                len: 0,
                modified: Some(modified),
                offset: 0,
                primary: None,
                secondary: None,
            },
            0,
        ));
    }

    let mut pos = len;
    let mut chunk: Vec<u8> = Vec::with_capacity(TAIL_CHUNK_BYTES);
    let mut carry: Vec<u8> = Vec::new();
    let mut last_newline_offset: Option<u64> = None;
    let mut primary: Option<RawCodexWindow> = None;
    let mut secondary: Option<RawCodexWindow> = None;
    let mut bytes_read: u64 = 0;

    while pos > 0 {
        let chunk_len = (pos as usize).min(TAIL_CHUNK_BYTES);
        let start = pos - chunk_len as u64;
        file.seek(SeekFrom::Start(start))?;
        chunk.resize(chunk_len, 0);
        let actual = read_chunk_exact_or_eof(file, &mut chunk)?;
        chunk.truncate(actual);
        bytes_read += actual as u64;

        if last_newline_offset.is_none() {
            if let Some(nl_idx) = chunk.iter().rposition(|&b| b == b'\n') {
                last_newline_offset = Some(start + nl_idx as u64 + 1);
            }
        }

        if !carry.is_empty() {
            chunk.extend_from_slice(&carry);
            carry.clear();
        }

        let lines_slice: &[u8] = if start > 0 {
            match chunk.iter().position(|&b| b == b'\n') {
                Some(first_nl) => {
                    carry.extend_from_slice(&chunk[..first_nl]);
                    &chunk[first_nl + 1..]
                }
                None => {
                    std::mem::swap(&mut carry, &mut chunk);
                    chunk.clear();
                    pos = start;
                    continue;
                }
            }
        } else {
            &chunk[..]
        };

        scan_lines_rev(lines_slice, &mut primary, &mut secondary);

        if primary.is_some() && secondary.is_some() {
            break;
        }
        pos = start;
    }

    let entry = CachedQuotaFile {
        len,
        modified: Some(modified),
        offset: last_newline_offset.unwrap_or(0),
        primary,
        secondary,
    };
    Ok((entry, bytes_read))
}

/// Lê apenas os bytes anexados a partir de `entry.offset` em blocos de 64 KiB.
/// Mantém `entry.offset` na última quebra de linha completa para reler linhas parciais na próxima
/// chamada, sem descartar linhas válidas sem `\n` final.
fn read_appended_chunks(
    file: &mut File,
    entry: &mut CachedQuotaFile,
    modified: SystemTime,
) -> std::io::Result<u64> {
    let actual_len = file.metadata()?.len();
    if actual_len < entry.offset {
        let (fresh, bytes_read) = read_tail_chunks(file, modified)?;
        *entry = fresh;
        return Ok(bytes_read);
    }

    let from = entry.offset;
    file.seek(SeekFrom::Start(from))?;
    let mut buf = [0u8; TAIL_CHUNK_BYTES];
    let mut pending: Vec<u8> = Vec::new();
    let mut bytes_read: u64 = 0;
    let mut offset = from;

    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        bytes_read += n as u64;
        pending.extend_from_slice(&buf[..n]);
        if let Some(last_nl) = pending.iter().rposition(|&b| b == b'\n') {
            scan_lines_fwd(
                &pending[..=last_nl],
                &mut entry.primary,
                &mut entry.secondary,
            );
            offset += (last_nl + 1) as u64;
            pending.drain(..=last_nl);
        }
    }

    entry.offset = offset;
    if !pending.is_empty() {
        let (p, s) = parse_quota_line(&pending);
        if let Some(p) = p {
            entry.primary = Some(p);
        }
        if let Some(s) = s {
            entry.secondary = Some(s);
        }
    }
    entry.len = from + bytes_read;
    entry.modified = Some(modified);
    Ok(bytes_read)
}

impl CodexQuotaCache {
    pub fn read(&mut self, sessions_dir: &Path, now_sec: u64) -> CodexQuotaPart {
        self.read_with_stats(sessions_dir, now_sec).0
    }

    pub fn read_with_age(&mut self, sessions_dir: &Path) -> CodexQuotaReading {
        let (primary, secondary, _) = self.latest_windows(sessions_dir);
        CodexQuotaReading {
            session_used_pct: primary.and_then(|(w, _)| w.used_percent),
            session_resets_at: primary.and_then(|(w, _)| w.resets_at),
            week_used_pct: secondary.and_then(|(w, _)| w.used_percent),
            week_resets_at: secondary.and_then(|(w, _)| w.resets_at),
            // A mais velha das duas janelas decide a idade.
            mtime_sec: [primary, secondary]
                .into_iter()
                .flatten()
                .map(|(_, modified)| {
                    modified
                        .duration_since(std::time::UNIX_EPOCH)
                        .map_or(0, |d| d.as_secs())
                })
                .min(),
        }
    }

    /// Janelas mais recentes (5h, semanal), cada uma com o horário do arquivo de onde veio.
    #[allow(clippy::type_complexity)]
    fn latest_windows(
        &mut self,
        sessions_dir: &Path,
    ) -> (
        Option<(RawCodexWindow, SystemTime)>,
        Option<(RawCodexWindow, SystemTime)>,
        QuotaReadStats,
    ) {
        let mut files = Vec::new();
        collect_jsonl_files(sessions_dir, &mut files);
        // Sort descending by mtime (tie-break deterministically by path descending)
        files.sort_by(|a, b| {
            b.modified
                .cmp(&a.modified)
                .then_with(|| b.path.cmp(&a.path))
        });
        if files.len() > MAX_QUOTA_FILES {
            files.truncate(MAX_QUOTA_FILES);
        }

        let active_paths: HashSet<&Path> = files.iter().map(|f| f.path.as_path()).collect();
        self.files
            .retain(|path, _| active_paths.contains(path.as_path()));

        let mut primary: Option<(RawCodexWindow, SystemTime)> = None;
        let mut secondary: Option<(RawCodexWindow, SystemTime)> = None;
        let mut stats = QuotaReadStats::default();

        for file_meta in &files {
            let unchanged = self.files.get(&file_meta.path).is_some_and(|cached| {
                cached.len == file_meta.len && cached.modified == Some(file_meta.modified)
            });

            if !unchanged {
                let can_append = self.files.get(&file_meta.path).is_some_and(|cached| {
                    file_meta.len > cached.len && cached.offset <= file_meta.len
                });

                let Ok(mut file) = File::open(&file_meta.path) else {
                    self.files.remove(&file_meta.path);
                    continue;
                };
                stats.files_opened += 1;

                if can_append {
                    if let Some(entry) = self.files.get_mut(&file_meta.path) {
                        match read_appended_chunks(&mut file, entry, file_meta.modified) {
                            Ok(n) => stats.bytes_read += n,
                            Err(_) => {
                                self.files.remove(&file_meta.path);
                                continue;
                            }
                        }
                    }
                } else {
                    match read_tail_chunks(&mut file, file_meta.modified) {
                        Ok((entry, n)) => {
                            stats.bytes_read += n;
                            self.files.insert(file_meta.path.clone(), entry);
                        }
                        Err(_) => {
                            self.files.remove(&file_meta.path);
                            continue;
                        }
                    }
                }
            }

            if let Some(entry) = self.files.get(&file_meta.path) {
                if primary.is_none() {
                    primary = entry.primary.map(|w| (w, file_meta.modified));
                }
                if secondary.is_none() {
                    secondary = entry.secondary.map(|w| (w, file_meta.modified));
                }
            }

            if primary.is_some() && secondary.is_some() {
                break;
            }
        }

        (primary, secondary, stats)
    }

    pub(crate) fn read_with_stats(
        &mut self,
        sessions_dir: &Path,
        now_sec: u64,
    ) -> (CodexQuotaPart, QuotaReadStats) {
        let (primary, secondary, stats) = self.latest_windows(sessions_dir);
        let (session_pct, session_reset_min) = primary
            .map(|(w, _)| w.evaluate(now_sec))
            .unwrap_or((None, None));
        let (week_pct, week_reset_min) = secondary
            .map(|(w, _)| w.evaluate(now_sec))
            .unwrap_or((None, None));
        let stale = primary.is_none() && secondary.is_none();

        (
            CodexQuotaPart {
                session_pct,
                session_reset_min,
                week_pct,
                week_reset_min,
                stale,
            },
            stats,
        )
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

        let quota = CodexQuotaCache::default().read(&dir.0, 1000);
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

        let quota = CodexQuotaCache::default().read(&dir.0, 5_000);
        assert_eq!(quota.session_pct, Some(0.0));
        assert_eq!(quota.session_reset_min, None);
        assert_eq!(quota.week_pct, Some(28.0));
        assert_eq!(quota.week_reset_min, Some((1_000_000 - 5_000 + 59) / 60));
        assert!(!quota.stale);
    }

    fn quota_line(primary: Option<(f64, u64)>, secondary: Option<(f64, u64)>) -> String {
        let mut rl = serde_json::Map::new();
        if let Some((pct, resets_at)) = primary {
            rl.insert(
                "primary".to_string(),
                json!({ "used_percent": pct, "resets_at": resets_at }),
            );
        }
        if let Some((pct, resets_at)) = secondary {
            rl.insert(
                "secondary".to_string(),
                json!({ "used_percent": pct, "resets_at": resets_at }),
            );
        }
        json!({
            "type": "event_msg",
            "payload": {
                "type": "token_count",
                "rate_limits": rl
            }
        })
        .to_string()
    }

    fn write_with_mtime(path: &Path, content: &[u8], secs_since_epoch: u64) {
        std::fs::write(path, content).unwrap();
        let file = File::options().write(true).open(path).unwrap();
        let mtime = std::time::UNIX_EPOCH + std::time::Duration::from_secs(secs_since_epoch);
        file.set_modified(mtime).unwrap();
    }

    fn append_with_mtime(path: &Path, content: &[u8], secs_since_epoch: u64) {
        use std::io::Write;
        let mut file = File::options().append(true).open(path).unwrap();
        file.write_all(content).unwrap();
        let mtime = std::time::UNIX_EPOCH + std::time::Duration::from_secs(secs_since_epoch);
        file.set_modified(mtime).unwrap();
    }

    #[test]
    fn codex_cache_skips_unchanged_and_reads_only_appended_bytes() {
        let dir = ScratchDir::new("codex-cache-append");
        let path = dir.0.join("session.jsonl");
        let initial = format!(
            "{}\n",
            quota_line(Some((12.5, 100_000)), Some((30.0, 200_000)))
        );
        write_with_mtime(&path, initial.as_bytes(), 1_700_000_001);

        let mut cache = CodexQuotaCache::default();
        let (q1, s1) = cache.read_with_stats(&dir.0, 50_000);
        assert_eq!(q1.session_pct, Some(12.5));
        assert_eq!(q1.week_pct, Some(30.0));
        assert_eq!(s1.files_opened, 1);
        assert_eq!(s1.bytes_read, initial.len() as u64);

        // Unchanged rescan: zero disk reads.
        let (q2, s2) = cache.read_with_stats(&dir.0, 50_000);
        assert_eq!(q2.session_pct, Some(12.5));
        assert_eq!(q2.week_pct, Some(30.0));
        assert_eq!(s2.files_opened, 0);
        assert_eq!(s2.bytes_read, 0);

        // Append a new quota line: read only appended bytes.
        let appended = format!("{}\n", quota_line(Some((18.0, 100_000)), None));
        append_with_mtime(&path, appended.as_bytes(), 1_700_000_002);

        let (q3, s3) = cache.read_with_stats(&dir.0, 50_000);
        assert_eq!(q3.session_pct, Some(18.0));
        assert_eq!(q3.week_pct, Some(30.0));
        assert_eq!(s3.files_opened, 1);
        assert_eq!(s3.bytes_read, appended.len() as u64);

        // Unchanged rescan after append: zero disk reads again.
        let (_, s4) = cache.read_with_stats(&dir.0, 50_000);
        assert_eq!(s4.files_opened, 0);
        assert_eq!(s4.bytes_read, 0);
    }

    #[test]
    fn codex_cache_bounds_initial_read_on_large_file() {
        let dir = ScratchDir::new("codex-cache-large-tail");
        let path = dir.0.join("large.jsonl");
        let filler = format!(
            "{{\"type\":\"event_msg\",\"msg\":\"{}\"}}\n",
            "x".repeat(200)
        );
        let mut content = Vec::with_capacity(512 * 1024);
        while content.len() < 512 * 1024 {
            content.extend_from_slice(filler.as_bytes());
        }
        let tail_line = format!(
            "{}\n",
            quota_line(Some((44.0, 100_000)), Some((66.0, 200_000)))
        );
        content.extend_from_slice(tail_line.as_bytes());
        write_with_mtime(&path, &content, 1_700_000_010);

        let mut cache = CodexQuotaCache::default();
        let (q1, s1) = cache.read_with_stats(&dir.0, 50_000);
        assert_eq!(q1.session_pct, Some(44.0));
        assert_eq!(q1.week_pct, Some(66.0));
        assert_eq!(s1.files_opened, 1);
        assert_eq!(s1.bytes_read, TAIL_CHUNK_BYTES as u64);

        let (_, s2) = cache.read_with_stats(&dir.0, 50_000);
        assert_eq!(s2.files_opened, 0);
        assert_eq!(s2.bytes_read, 0);
    }

    #[test]
    fn codex_cache_preserves_line_spanning_tail_chunk_boundary() {
        let dir = ScratchDir::new("codex-cache-boundary");
        let path = dir.0.join("boundary.jsonl");

        let mut content = Vec::new();
        // Prefix before the target line.
        content.extend_from_slice(b"{\"type\":\"init\"}\n");
        let target = format!(
            "{}\n",
            quota_line(Some((33.5, 100_000)), Some((77.5, 200_000)))
        );
        // Place trailing filler so the 64 KiB boundary from EOF lands right in the middle of `target`.
        let half_target = target.len() / 2;
        let filler_line = format!("{{\"type\":\"noop\",\"pad\":\"{}\"}}\n", "a".repeat(200));
        let mut suffix = Vec::new();
        while suffix.len() + half_target < TAIL_CHUNK_BYTES {
            suffix.extend_from_slice(filler_line.as_bytes());
        }
        // Adjust so `suffix.len() < TAIL_CHUNK_BYTES < suffix.len() + target.len()`.
        if suffix.len() >= TAIL_CHUNK_BYTES {
            let excess = suffix.len() - (TAIL_CHUNK_BYTES - half_target);
            suffix.truncate(suffix.len() - excess);
            suffix.push(b'\n');
        }
        assert!(suffix.len() < TAIL_CHUNK_BYTES);
        assert!(suffix.len() + target.len() > TAIL_CHUNK_BYTES);

        content.extend_from_slice(target.as_bytes());
        content.extend_from_slice(&suffix);
        write_with_mtime(&path, &content, 1_700_000_020);

        let mut cache = CodexQuotaCache::default();
        let (q, stats) = cache.read_with_stats(&dir.0, 50_000);
        assert_eq!(q.session_pct, Some(33.5));
        assert_eq!(q.week_pct, Some(77.5));
        assert!(!q.stale);
        assert_eq!(stats.files_opened, 1);
    }

    #[test]
    fn codex_cache_handles_partial_trailing_line_and_missing_newline() {
        let dir = ScratchDir::new("codex-cache-partial");
        let path = dir.0.join("partial.jsonl");

        // Complete valid JSON line without a trailing newline must not be dropped.
        let no_nl = quota_line(Some((15.0, 100_000)), Some((25.0, 200_000)));
        write_with_mtime(&path, no_nl.as_bytes(), 1_700_000_030);

        let mut cache = CodexQuotaCache::default();
        let (q0, s0) = cache.read_with_stats(&dir.0, 50_000);
        assert_eq!(q0.session_pct, Some(15.0));
        assert_eq!(q0.week_pct, Some(25.0));
        assert_eq!(s0.files_opened, 1);
        assert_eq!(cache.files[&path].offset, 0);

        // Unchanged rescan skips disk read.
        let (_, s0_warm) = cache.read_with_stats(&dir.0, 50_000);
        assert_eq!(s0_warm.bytes_read, 0);
        assert_eq!(s0_warm.files_opened, 0);

        // Complete the first line with '\n' and add a half-written second line.
        let second_full = format!(
            "{}\n",
            quota_line(Some((42.0, 100_000)), Some((55.0, 200_000)))
        );
        let split_at = second_full.len() / 2;
        let part1 = format!("\n{}", &second_full[..split_at]);
        append_with_mtime(&path, part1.as_bytes(), 1_700_000_031);

        let (q1, _) = cache.read_with_stats(&dir.0, 50_000);
        // Second line is incomplete JSON, so first line's values remain active.
        assert_eq!(q1.session_pct, Some(15.0));
        assert_eq!(q1.week_pct, Some(25.0));
        // Offset stopped at the newline after line 1.
        assert_eq!(cache.files[&path].offset, (no_nl.len() + 1) as u64);

        // Finish writing the second line.
        append_with_mtime(&path, &second_full.as_bytes()[split_at..], 1_700_000_032);
        let (q2, s2) = cache.read_with_stats(&dir.0, 50_000);
        assert_eq!(q2.session_pct, Some(42.0));
        assert_eq!(q2.week_pct, Some(55.0));
        assert_eq!(s2.bytes_read, second_full.len() as u64);
        assert_eq!(
            cache.files[&path].offset,
            (no_nl.len() + 1 + second_full.len()) as u64
        );
    }

    #[test]
    fn codex_cache_rescans_on_truncation_and_rewrite() {
        let dir = ScratchDir::new("codex-cache-truncate");
        let path = dir.0.join("session.jsonl");
        let initial = format!(
            "{}\n{}\n",
            quota_line(Some((50.0, 100_000)), Some((60.0, 200_000))),
            quota_line(Some((55.0, 100_000)), Some((65.0, 200_000)))
        );
        write_with_mtime(&path, initial.as_bytes(), 1_700_000_040);

        let mut cache = CodexQuotaCache::default();
        let (q1, _) = cache.read_with_stats(&dir.0, 50_000);
        assert_eq!(q1.session_pct, Some(55.0));
        assert_eq!(q1.week_pct, Some(65.0));

        // Truncate to a shorter file with new quota values.
        let truncated = format!(
            "{}\n",
            quota_line(Some((5.0, 100_000)), Some((15.0, 200_000)))
        );
        assert!(truncated.len() < initial.len());
        write_with_mtime(&path, truncated.as_bytes(), 1_700_000_041);

        let (q2, s2) = cache.read_with_stats(&dir.0, 50_000);
        assert_eq!(q2.session_pct, Some(5.0));
        assert_eq!(q2.week_pct, Some(15.0));
        assert_eq!(s2.files_opened, 1);
        assert_eq!(s2.bytes_read, truncated.len() as u64);

        // Rewrite in place with identical byte length but newer mtime.
        let rewritten = format!(
            "{}\n",
            quota_line(Some((8.0, 100_000)), Some((18.0, 200_000)))
        );
        assert_eq!(rewritten.len(), truncated.len());
        write_with_mtime(&path, rewritten.as_bytes(), 1_700_000_042);

        let (q3, s3) = cache.read_with_stats(&dir.0, 50_000);
        assert_eq!(q3.session_pct, Some(8.0));
        assert_eq!(q3.week_pct, Some(18.0));
        assert_eq!(s3.files_opened, 1);
    }

    #[test]
    fn codex_cache_prunes_deleted_files() {
        let dir = ScratchDir::new("codex-cache-prune");
        let newer = dir.0.join("newer.jsonl");
        let older = dir.0.join("older.jsonl");
        write_with_mtime(
            &newer,
            format!("{}\n", quota_line(Some((10.0, 100_000)), None)).as_bytes(),
            1_700_000_051,
        );
        write_with_mtime(
            &older,
            format!("{}\n", quota_line(None, Some((40.0, 200_000)))).as_bytes(),
            1_700_000_050,
        );

        let mut cache = CodexQuotaCache::default();
        let (q1, _) = cache.read_with_stats(&dir.0, 50_000);
        assert_eq!(q1.session_pct, Some(10.0));
        assert_eq!(q1.week_pct, Some(40.0));
        assert_eq!(cache.files.len(), 2);

        std::fs::remove_file(&newer).unwrap();
        let (q2, s2) = cache.read_with_stats(&dir.0, 50_000);
        assert_eq!(q2.session_pct, None);
        assert_eq!(q2.week_pct, Some(40.0));
        assert_eq!(cache.files.len(), 1);
        assert!(!cache.files.contains_key(&newer));
        assert_eq!(s2.bytes_read, 0);
        assert_eq!(s2.files_opened, 0);
    }

    #[test]
    fn codex_cache_cross_file_fallback_and_no_rate_limits_and_invalid_utf8() {
        let dir = ScratchDir::new("codex-cache-fallback");
        let empty_rl = dir.0.join("a_newest_no_rl.jsonl");
        let primary_only = dir.0.join("b_mid_primary.jsonl");
        let secondary_file = dir.0.join("c_old_secondary.jsonl");

        // Newest file contains invalid UTF-8, malformed JSON, and no rate_limits.
        let mut bad_bytes = b"not json at all\n".to_vec();
        bad_bytes.extend_from_slice(&[0xff, 0xfe, b' ', b'{', b'"', b'r', b'\n']);
        bad_bytes.extend_from_slice(b"{\"rate_limits\": broken}\n");
        write_with_mtime(&empty_rl, &bad_bytes, 1_700_000_062);

        write_with_mtime(
            &primary_only,
            format!("{}\n", quota_line(Some((22.0, 100_000)), None)).as_bytes(),
            1_700_000_061,
        );
        write_with_mtime(
            &secondary_file,
            format!(
                "{}\n",
                quota_line(Some((5.0, 100_000)), Some((48.0, 200_000)))
            )
            .as_bytes(),
            1_700_000_060,
        );

        let mut cache = CodexQuotaCache::default();
        let (q1, s1) = cache.read_with_stats(&dir.0, 50_000);
        assert_eq!(q1.session_pct, Some(22.0));
        assert_eq!(q1.week_pct, Some(48.0));
        assert!(!q1.stale);
        assert_eq!(s1.files_opened, 3);
        assert_eq!(cache.files[&empty_rl].primary, None);
        assert_eq!(cache.files[&empty_rl].secondary, None);

        // Rescan skips all 3 files including the one without rate_limits.
        let (q2, s2) = cache.read_with_stats(&dir.0, 50_000);
        assert_eq!(q2.session_pct, Some(22.0));
        assert_eq!(q2.week_pct, Some(48.0));
        assert_eq!(s2.files_opened, 0);
        assert_eq!(s2.bytes_read, 0);
    }

    #[test]
    fn codex_cache_zeros_expired_window_on_cache_hit() {
        let dir = ScratchDir::new("codex-cache-expire");
        let path = dir.0.join("session.jsonl");
        let line = format!(
            "{}\n",
            quota_line(Some((52.0, 10_000)), Some((28.0, 50_000)))
        );
        write_with_mtime(&path, line.as_bytes(), 1_700_000_070);

        let mut cache = CodexQuotaCache::default();
        let (q1, s1) = cache.read_with_stats(&dir.0, 5_000);
        assert_eq!(q1.session_pct, Some(52.0));
        assert_eq!(q1.session_reset_min, Some((10_000 - 5_000 + 59) / 60));
        assert_eq!(q1.week_pct, Some(28.0));
        assert_eq!(q1.week_reset_min, Some((50_000 - 5_000 + 59) / 60));
        assert_eq!(s1.files_opened, 1);

        // Advance now_sec past primary resets_at without touching disk.
        let (q2, s2) = cache.read_with_stats(&dir.0, 10_000);
        assert_eq!(s2.files_opened, 0);
        assert_eq!(s2.bytes_read, 0);
        assert_eq!(q2.session_pct, Some(0.0));
        assert_eq!(q2.session_reset_min, None);
        assert_eq!(q2.week_pct, Some(28.0));
        assert_eq!(q2.week_reset_min, Some((50_000 - 10_000 + 59) / 60));
        assert!(!q2.stale);
    }

    #[test]
    fn codex_cache_vazio_nao_vaza_para_outro_diretorio() {
        let vazio = ScratchDir::new("codex-cache-vazio");
        let outro = ScratchDir::new("codex-cache-outro");
        let mut cache_vazio = CodexQuotaCache::default();
        let (q, s) = cache_vazio.read_with_stats(&vazio.0, 50_000);
        assert!(q.stale);
        assert_eq!(q.session_pct, None);
        assert_eq!(q.week_pct, None);
        assert_eq!(s.files_opened, 0);
        assert_eq!(s.bytes_read, 0);

        let ausente = vazio.0.join("nao-existe");
        let (q_ausente, s_ausente) = cache_vazio.read_with_stats(&ausente, 50_000);
        assert!(q_ausente.stale);
        assert_eq!(s_ausente.files_opened, 0);
        assert_eq!(s_ausente.bytes_read, 0);
        assert!(cache_vazio.files.is_empty());

        write_with_mtime(
            &outro.0.join("s.jsonl"),
            format!(
                "{}\n",
                quota_line(Some((9.0, 100_000)), Some((19.0, 200_000)))
            )
            .as_bytes(),
            1_700_000_080,
        );
        let mut cache_outro = CodexQuotaCache::default();
        let (q_outro, _) = cache_outro.read_with_stats(&outro.0, 50_000);
        assert_eq!(q_outro.session_pct, Some(9.0));
        assert_eq!(q_outro.week_pct, Some(19.0));

        let (q_ainda, s_ainda) = cache_vazio.read_with_stats(&vazio.0, 50_000);
        assert!(q_ainda.stale);
        assert_eq!(q_ainda.session_pct, None);
        assert_eq!(s_ainda.bytes_read, 0);
        assert!(cache_vazio.files.is_empty());
        assert_eq!(cache_outro.files.len(), 1);
    }

    #[test]
    fn codex_quota_benchmark_256_files_512kib() {
        let dir = ScratchDir::new("codex-bench-256");
        let filler_line = format!(
            "{{\"type\":\"event_msg\",\"msg\":\"{}\"}}\n",
            "z".repeat(220)
        );
        let mut base_512k = Vec::with_capacity(512 * 1024);
        while base_512k.len() < 512 * 1024 {
            base_512k.extend_from_slice(filler_line.as_bytes());
        }

        let mut newest_path = PathBuf::new();
        for i in 0..MAX_QUOTA_FILES {
            let p = dir.0.join(format!("rollout-{i:03}.jsonl"));
            let mut content = base_512k.clone();
            // Put initial rate_limits in the oldest file so warm/append rescans exercise all 256 files.
            if i == 0 {
                let rl = format!(
                    "{}\n",
                    quota_line(Some((31.0, 100_000)), Some((62.0, 200_000)))
                );
                content.extend_from_slice(rl.as_bytes());
            }
            if i == MAX_QUOTA_FILES - 1 {
                newest_path = p.clone();
            }
            write_with_mtime(&p, &content, 1_700_001_000 + i as u64);
        }

        // Baseline full-file read_to_string helper for comparison.
        let baseline_scan = |sessions_dir: &Path| -> (u64, std::time::Duration) {
            let t0 = std::time::Instant::now();
            let mut files = Vec::new();
            collect_jsonl_files(sessions_dir, &mut files);
            files.sort_by(|a, b| {
                b.modified
                    .cmp(&a.modified)
                    .then_with(|| b.path.cmp(&a.path))
            });
            if files.len() > MAX_QUOTA_FILES {
                files.truncate(MAX_QUOTA_FILES);
            }
            let mut bytes = 0u64;
            let mut found_p = false;
            let mut found_s = false;
            for f in files {
                if let Ok(content) = std::fs::read_to_string(&f.path) {
                    bytes += content.len() as u64;
                    for line in content.lines().rev() {
                        let (p, s) = parse_quota_line(line.as_bytes());
                        found_p |= p.is_some();
                        found_s |= s.is_some();
                        if found_p && found_s {
                            break;
                        }
                    }
                }
                if found_p && found_s {
                    break;
                }
            }
            (bytes, t0.elapsed())
        };

        let (base_warm_bytes, base_warm_dt) = baseline_scan(&dir.0);

        let mut cache = CodexQuotaCache::default();
        let t_cold_all = std::time::Instant::now();
        let (q_cold_all, s_cold_all) = cache.read_with_stats(&dir.0, 50_000);
        let cold_all_dt = t_cold_all.elapsed();
        assert_eq!(q_cold_all.session_pct, Some(31.0));
        assert_eq!(q_cold_all.week_pct, Some(62.0));
        assert_eq!(s_cold_all.files_opened, MAX_QUOTA_FILES);

        let t_warm = std::time::Instant::now();
        let (q_warm, s_warm) = cache.read_with_stats(&dir.0, 50_000);
        let warm_dt = t_warm.elapsed();
        assert_eq!(q_warm.session_pct, Some(31.0));
        assert_eq!(s_warm.files_opened, 0);
        assert_eq!(s_warm.bytes_read, 0);

        let appended = format!(
            "{}\n",
            quota_line(Some((35.0, 100_000)), Some((64.0, 200_000)))
        );
        append_with_mtime(&newest_path, appended.as_bytes(), 1_700_002_000);

        let (base_append_bytes, base_append_dt) = baseline_scan(&dir.0);

        let t_append = std::time::Instant::now();
        let (q_append, s_append) = cache.read_with_stats(&dir.0, 50_000);
        let append_dt = t_append.elapsed();
        assert_eq!(q_append.session_pct, Some(35.0));
        assert_eq!(q_append.week_pct, Some(64.0));
        assert_eq!(s_append.files_opened, 1);
        assert_eq!(s_append.bytes_read, appended.len() as u64);

        // Cold tail read when newest file has quota at the end (bounded to 64 KiB).
        let mut fresh_cache = CodexQuotaCache::default();
        let t_cold_tail = std::time::Instant::now();
        let (q_cold_tail, s_cold_tail) = fresh_cache.read_with_stats(&dir.0, 50_000);
        let cold_tail_dt = t_cold_tail.elapsed();
        assert_eq!(q_cold_tail.session_pct, Some(35.0));
        assert_eq!(s_cold_tail.files_opened, 1);
        assert_eq!(s_cold_tail.bytes_read, TAIL_CHUNK_BYTES as u64);

        eprintln!(
            "256x512KiB benchmark:\n\
             baseline: full_256={}B ({:?}), newest_file={}B ({:?})\n\
             cached:   cold_256={}B ({:?}), cold_tail={}B ({:?}), warm={}B ({:?}), append={}B ({:?})",
            base_warm_bytes,
            base_warm_dt,
            base_append_bytes,
            base_append_dt,
            s_cold_all.bytes_read,
            cold_all_dt,
            s_cold_tail.bytes_read,
            cold_tail_dt,
            s_warm.bytes_read,
            warm_dt,
            s_append.bytes_read,
            append_dt
        );
    }
}
