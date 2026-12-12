//! O gasto de hoje dos agentes de código: tokens e custo estimado por modelo, lidos dos arquivos
//! locais do Claude Code (`~/.claude/projects/**/*.jsonl`) e do Codex (`~/.codex/sessions/AAAA/MM/DD`).
//! Nenhuma rede, nenhum processo: só leitura de arquivo, e só quando a visão de uso abre.
//!
//! Incremental: cada arquivo guarda até onde foi lido e a próxima leitura começa dali (só os bytes
//! acrescentados). Um arquivo que encolheu ou um dia novo recomeça do zero. Nenhum texto de conversa
//! sai daqui: só o nome do modelo e as contagens de tokens.
//!
//! Os preços são uma tabela estática (`PRECOS`, em US$ por milhão de tokens, preço de lista da API em
//! `PRECOS_DE`): é uma estimativa, não a cobrança. Modelo fora da tabela conta os tokens e fica sem
//! custo (`partial`). Assinatura (Claude Max, ChatGPT) não paga por token: o valor é o equivalente na API.

use std::collections::HashMap;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex, PoisonError};
use std::time::UNIX_EPOCH;

use serde::Serialize;
use serde_json::Value;

use crate::agenda::fontes::parse_rfc3339;
use crate::tasks::model::{local_parts_at, utc_ms_from_local, TODO_TIME_ZONE};

/// Quando a tabela de preços foi conferida (aaaa-mm-dd). Atualize junto com `PRECOS`.
pub const PRECOS_DE: &str = "2026-12-08";

/// Um trecho de arquivo lido de uma vez (um transcript pode ter dezenas de MB).
const CHUNK: usize = 4 * 1024 * 1024;
/// Quantos arquivos de hoje no máximo.
const MAX_FILES: usize = 4000;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Tokens {
    /// Entrada sem cache.
    pub input: u64,
    pub output: u64,
    pub cache_read: u64,
    pub cache_write: u64,
}

impl Tokens {
    pub fn total(&self) -> u64 {
        self.input + self.output + self.cache_read + self.cache_write
    }
    fn add(&mut self, other: &Tokens) {
        self.input += other.input;
        self.output += other.output;
        self.cache_read += other.cache_read;
        self.cache_write += other.cache_write;
    }
}

/// US$ por milhão de tokens.
#[derive(Clone, Copy, Debug)]
pub struct Preco {
    pub input: f64,
    pub output: f64,
    pub cache_read: f64,
    pub cache_write: f64,
}

const fn p(input: f64, output: f64, cache_read: f64, cache_write: f64) -> Preco {
    Preco {
        input,
        output,
        cache_read,
        cache_write,
    }
}

/// Preço de lista por família de modelo: o primeiro trecho que o nome do modelo contém. Do mais
/// específico ao mais geral.
const PRECOS: &[(&str, Preco)] = &[
    // Claude. Escrita de cache de 5 min = 1,25x a entrada; leitura = 0,1x.
    ("opus-4-5", p(5.0, 25.0, 0.5, 6.25)),
    ("opus-4-6", p(5.0, 25.0, 0.5, 6.25)),
    ("opus-4-7", p(5.0, 25.0, 0.5, 6.25)),
    ("opus-4", p(15.0, 75.0, 1.5, 18.75)),
    ("opus-3", p(15.0, 75.0, 1.5, 18.75)),
    ("sonnet-4", p(3.0, 15.0, 0.3, 3.75)),
    ("sonnet-3", p(3.0, 15.0, 0.3, 3.75)),
    ("haiku-4-5", p(1.0, 5.0, 0.1, 1.25)),
    ("haiku-3-5", p(0.8, 4.0, 0.08, 1.0)),
    ("haiku-3", p(0.25, 1.25, 0.03, 0.3)),
    // Codex (OpenAI). Entrada em cache = 0,1x; não há cobrança de escrita de cache.
    ("gpt-5-nano", p(0.05, 0.4, 0.005, 0.05)),
    ("gpt-5-mini", p(0.25, 2.0, 0.025, 0.25)),
    ("gpt-5", p(1.25, 10.0, 0.125, 1.25)),
];

/// O preço do modelo, se a tabela o conhece.
pub fn preco_de(model: &str) -> Option<Preco> {
    let name = model.to_ascii_lowercase();
    PRECOS
        .iter()
        .find(|(key, _)| name.contains(key))
        .map(|(_, price)| *price)
}

/// O custo estimado em US$, ou `None` para modelo fora da tabela.
pub fn custo(model: &str, tokens: &Tokens) -> Option<f64> {
    let price = preco_de(model)?;
    Some(
        (tokens.input as f64 * price.input
            + tokens.output as f64 * price.output
            + tokens.cache_read as f64 * price.cache_read
            + tokens.cache_write as f64 * price.cache_write)
            / 1_000_000.0,
    )
}

// ── Leitura das linhas ────────────────────────────────────────────────────────

fn num(value: &Value) -> u64 {
    value.as_u64().unwrap_or(0)
}

/// Uma linha de transcript do Claude Code: (id da mensagem, modelo, tokens) se for uma resposta do
/// assistente de hoje; `[day_start, day_end)` em ms.
pub fn claude_line(line: &str, day_start: i64, day_end: i64) -> Option<(String, String, Tokens)> {
    if !line.contains("\"usage\"") {
        return None;
    }
    let value: Value = serde_json::from_str(line).ok()?;
    if value["type"].as_str() != Some("assistant") {
        return None;
    }
    let (at, _) = parse_rfc3339(value["timestamp"].as_str()?)?;
    if at < day_start || at >= day_end {
        return None;
    }
    let message = &value["message"];
    let model = message["model"]
        .as_str()
        .filter(|m| !m.is_empty() && !m.starts_with('<'))?;
    let usage = &message["usage"];
    let tokens = Tokens {
        input: num(&usage["input_tokens"]),
        output: num(&usage["output_tokens"]),
        cache_read: num(&usage["cache_read_input_tokens"]),
        cache_write: num(&usage["cache_creation_input_tokens"]),
    };
    // Sem id, a própria linha vira a chave (não deduplica, mas também não perde).
    let id = message["id"]
        .as_str()
        .map(str::to_string)
        .unwrap_or_else(|| format!("l:{at}:{}", tokens.total()));
    Some((id, model.to_string(), tokens))
}

/// O que um arquivo do Codex já contou.
#[derive(Default)]
struct CodexFile {
    model: String,
    last_total: Option<u64>,
    by_model: HashMap<String, Tokens>,
}

/// Uma linha de rollout do Codex: acompanha o modelo da vez e soma o último uso de cada evento
/// `token_count` de hoje (o mesmo total repetido não conta duas vezes).
fn codex_line(file: &mut CodexFile, line: &str, day_start: i64, day_end: i64) {
    let is_context = line.contains("\"turn_context\"");
    if !is_context && !line.contains("token_count") {
        return;
    }
    let Ok(value) = serde_json::from_str::<Value>(line) else {
        return;
    };
    if is_context {
        if let Some(model) = value["payload"]["model"].as_str().filter(|m| !m.is_empty()) {
            file.model = model.to_string();
        }
        return;
    }
    if value["payload"]["type"].as_str() != Some("token_count") {
        return;
    }
    let info = &value["payload"]["info"];
    if info.is_null() {
        return;
    }
    let total = num(&info["total_token_usage"]["total_tokens"]);
    if total != 0 && file.last_total == Some(total) {
        return;
    }
    file.last_total = Some(total);
    let Some((at, _)) = value["timestamp"].as_str().and_then(parse_rfc3339) else {
        return;
    };
    if at < day_start || at >= day_end {
        return;
    }
    let last = &info["last_token_usage"];
    let input = num(&last["input_tokens"]);
    let cached = num(&last["cached_input_tokens"]).min(input);
    let tokens = Tokens {
        input: input - cached,
        output: num(&last["output_tokens"]),
        cache_read: cached,
        cache_write: 0,
    };
    let model = if file.model.is_empty() {
        "codex".to_string()
    } else {
        file.model.clone()
    };
    file.by_model.entry(model).or_default().add(&tokens);
}

// ── O estado incremental ──────────────────────────────────────────────────────

#[derive(Default)]
struct Reader {
    day_start: i64,
    /// Arquivo → bytes já consumidos (até a última quebra de linha).
    offsets: HashMap<PathBuf, u64>,
    /// Claude: id da mensagem → (modelo, tokens). A última linha de um id vale (a saída cresce).
    claude: HashMap<String, (String, Tokens)>,
    codex: HashMap<PathBuf, CodexFile>,
}

static READER: LazyLock<Mutex<Reader>> = LazyLock::new(|| Mutex::new(Reader::default()));

/// Lê os bytes novos de `path` (a partir de `from`), em pedaços, e entrega cada linha completa.
/// Devolve o novo deslocamento. Uma linha parcial no fim (o agente ainda escrevendo) fica para depois.
fn read_new_lines(path: &Path, from: u64, mut each: impl FnMut(&str)) -> std::io::Result<u64> {
    let mut file = std::fs::File::open(path)?;
    let len = file.metadata()?.len();
    let mut at = if len < from { 0 } else { from };
    file.seek(SeekFrom::Start(at))?;
    let mut pending: Vec<u8> = Vec::new();
    let mut buf = vec![0u8; CHUNK / 4];
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        pending.extend_from_slice(&buf[..n]);
        let Some(last_nl) = pending.iter().rposition(|b| *b == b'\n') else {
            continue;
        };
        let complete: Vec<u8> = pending.drain(..=last_nl).collect();
        at += complete.len() as u64;
        for line in String::from_utf8_lossy(&complete).lines() {
            let line = line.trim();
            if !line.is_empty() {
                each(line);
            }
        }
    }
    Ok(at)
}

fn modified_ms(path: &Path) -> Option<i64> {
    let modified = std::fs::metadata(path).ok()?.modified().ok()?;
    Some(modified.duration_since(UNIX_EPOCH).ok()?.as_millis() as i64)
}

/// Os `.jsonl` de uma pasta, de forma recursiva (até `depth` níveis), mexidos desde `since_ms`.
fn jsonl_files(dir: &Path, depth: u32, since_ms: i64, out: &mut Vec<PathBuf>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        if out.len() >= MAX_FILES {
            return;
        }
        let path = entry.path();
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        if kind.is_dir() {
            if depth > 0 {
                jsonl_files(&path, depth - 1, since_ms, out);
            }
        } else if path.extension().is_some_and(|e| e == "jsonl")
            && modified_ms(&path).is_some_and(|m| m >= since_ms)
        {
            out.push(path);
        }
    }
}

fn claude_root() -> PathBuf {
    let home = std::env::var_os("CLAUDE_CONFIG_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| crate::platform::home_dir().join(".claude"));
    home.join("projects")
}

fn codex_root() -> PathBuf {
    let home = std::env::var_os("CODEX_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| crate::platform::home_dir().join(".codex"));
    home.join("sessions")
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelRow {
    /// "claude" ou "codex".
    pub agent: &'static str,
    pub model: String,
    pub tokens: Tokens,
    pub total_tokens: u64,
    /// `None` quando o modelo não está na tabela de preços.
    pub cost_usd: Option<f64>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Today {
    pub day: String,
    pub total_tokens: u64,
    pub cost_usd: f64,
    /// Algum modelo ficou sem preço: o custo é um mínimo.
    pub partial: bool,
    pub models: Vec<ModelRow>,
    pub prices_from: &'static str,
}

/// Monta as linhas por modelo a partir do que foi contado.
fn summarize(
    day: String,
    claude: &HashMap<String, (String, Tokens)>,
    codex: &HashMap<PathBuf, CodexFile>,
) -> Today {
    let mut by: HashMap<(&'static str, String), Tokens> = HashMap::new();
    for (model, tokens) in claude.values() {
        by.entry(("claude", model.clone())).or_default().add(tokens);
    }
    for file in codex.values() {
        for (model, tokens) in &file.by_model {
            by.entry(("codex", model.clone())).or_default().add(tokens);
        }
    }
    let mut models: Vec<ModelRow> = by
        .into_iter()
        .filter(|(_, t)| t.total() > 0)
        .map(|((agent, model), tokens)| ModelRow {
            agent,
            cost_usd: custo(&model, &tokens),
            total_tokens: tokens.total(),
            model,
            tokens,
        })
        .collect();
    models.sort_by(|a, b| {
        b.cost_usd
            .unwrap_or(0.0)
            .total_cmp(&a.cost_usd.unwrap_or(0.0))
            .then(b.total_tokens.cmp(&a.total_tokens))
            .then(a.model.cmp(&b.model))
    });
    Today {
        day,
        total_tokens: models.iter().map(|m| m.total_tokens).sum(),
        cost_usd: models.iter().filter_map(|m| m.cost_usd).sum(),
        partial: models.iter().any(|m| m.cost_usd.is_none()),
        models,
        prices_from: PRECOS_DE,
    }
}

/// Lê o que foi acrescentado desde a última vez e devolve o total de hoje.
pub fn today(now_ms: i64) -> Today {
    today_in(&claude_root(), &codex_root(), now_ms)
}

fn today_in(claude_dir: &Path, codex_dir: &Path, now_ms: i64) -> Today {
    let (y, m, d, _, _) = local_parts_at(now_ms, TODO_TIME_ZONE);
    let day_start = utc_ms_from_local(y, m, d, 0, 0, TODO_TIME_ZONE);
    let day_end = day_start + 24 * 3_600_000;
    let mut reader = READER.lock().unwrap_or_else(PoisonError::into_inner);
    if reader.day_start != day_start {
        *reader = Reader {
            day_start,
            ..Reader::default()
        };
    }
    let mut files = Vec::new();
    jsonl_files(claude_dir, 4, day_start, &mut files);
    for path in files {
        let from = reader.offsets.get(&path).copied().unwrap_or(0);
        let Reader {
            claude, offsets, ..
        } = &mut *reader;
        if let Ok(next) = read_new_lines(&path, from, |line| {
            if let Some((id, model, tokens)) = claude_line(line, day_start, day_end) {
                claude.insert(id, (model, tokens));
            }
        }) {
            offsets.insert(path, next);
        }
    }
    // Codex: a pasta de hoje e a de ontem (uma sessão que passou da meia-noite).
    let mut codex_files = Vec::new();
    for at in [day_start, day_start - 1] {
        let (cy, cm, cd, _, _) = local_parts_at(at, TODO_TIME_ZONE);
        jsonl_files(
            &codex_dir
                .join(format!("{cy:04}"))
                .join(format!("{cm:02}"))
                .join(format!("{cd:02}")),
            0,
            day_start - 24 * 3_600_000,
            &mut codex_files,
        );
    }
    for path in codex_files {
        let from = reader.offsets.get(&path).copied().unwrap_or(0);
        let Reader { codex, offsets, .. } = &mut *reader;
        let state = codex.entry(path.clone()).or_default();
        if from == 0 {
            *state = CodexFile::default();
        }
        if let Ok(next) = read_new_lines(&path, from, |line| {
            codex_line(state, line, day_start, day_end)
        }) {
            offsets.insert(path, next);
        }
    }
    summarize(
        format!("{y:04}-{m:02}-{d:02}"),
        &reader.claude,
        &reader.codex,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn day() -> (i64, i64) {
        let start = utc_ms_from_local(2026, 12, 8, 0, 0, TODO_TIME_ZONE);
        (start, start + 24 * 3_600_000)
    }

    #[test]
    fn claude_assistant_lines_become_tokens_and_other_lines_are_ignored() {
        let (s, e) = day();
        let line = r#"{"type":"assistant","timestamp":"2026-12-08T15:00:00.000Z","message":{"id":"msg_1","model":"claude-sonnet-4-5","usage":{"input_tokens":10,"output_tokens":200,"cache_read_input_tokens":3000,"cache_creation_input_tokens":500}}}"#;
        let (id, model, t) = claude_line(line, s, e).unwrap();
        assert_eq!(
            (id.as_str(), model.as_str()),
            ("msg_1", "claude-sonnet-4-5")
        );
        assert_eq!(
            t,
            Tokens {
                input: 10,
                output: 200,
                cache_read: 3000,
                cache_write: 500
            }
        );
        assert!(claude_line(&line.replace("2026-12-08T15", "2026-12-07T15"), s, e).is_none());
        assert!(claude_line(&line.replace("assistant", "user"), s, e).is_none());
        assert!(claude_line(&line.replace("claude-sonnet-4-5", "<synthetic>"), s, e).is_none());
        assert!(claude_line("{ não é json \"usage\"", s, e).is_none());
    }

    #[test]
    fn cost_uses_the_table_and_an_unknown_model_has_none() {
        let t = Tokens {
            input: 1_000_000,
            output: 1_000_000,
            cache_read: 1_000_000,
            cache_write: 1_000_000,
        };
        let sonnet = custo("claude-sonnet-4-5-20250929", &t).unwrap();
        assert!((sonnet - (3.0 + 15.0 + 0.3 + 3.75)).abs() < 1e-9);
        // Opus 4.5 em diante custa menos que o Opus 4 original.
        assert!(custo("claude-opus-4-5", &t).unwrap() < custo("claude-opus-4-1", &t).unwrap());
        assert!((custo("gpt-5-codex", &t).unwrap() - (1.25 + 10.0 + 0.125 + 1.25)).abs() < 1e-9);
        assert!(preco_de("gpt-5-mini").unwrap().input < preco_de("gpt-5").unwrap().input);
        assert!(custo("modelo-novo-sem-preco", &t).is_none());
    }

    #[test]
    fn codex_counts_each_token_event_once_and_splits_the_cache() {
        let (s, e) = day();
        let mut file = CodexFile::default();
        let ctx = r#"{"timestamp":"2026-12-08T15:00:00.000Z","type":"turn_context","payload":{"model":"gpt-5-codex"}}"#;
        let ev = |total: u64, ts: &str| {
            format!(
                r#"{{"timestamp":"{ts}","type":"event_msg","payload":{{"type":"token_count","info":{{"total_token_usage":{{"total_tokens":{total}}},"last_token_usage":{{"input_tokens":1000,"cached_input_tokens":400,"output_tokens":50}}}}}}}}"#
            )
        };
        codex_line(&mut file, ctx, s, e);
        codex_line(&mut file, &ev(1050, "2026-12-08T15:01:00.000Z"), s, e);
        codex_line(&mut file, &ev(1050, "2026-12-08T15:01:01.000Z"), s, e); // o mesmo total repetido
        codex_line(&mut file, &ev(2100, "2026-12-08T15:02:00.000Z"), s, e);
        codex_line(
            &mut file,
            r#"{"timestamp":"2026-12-08T15:03:00.000Z","type":"event_msg","payload":{"type":"token_count","info":null}}"#,
            s,
            e,
        );
        codex_line(&mut file, &ev(3150, "2026-12-07T10:00:00.000Z"), s, e); // ontem
        let t = file.by_model["gpt-5-codex"];
        assert_eq!(
            t,
            Tokens {
                input: 1200,
                output: 100,
                cache_read: 800,
                cache_write: 0
            }
        );
    }

    #[test]
    fn files_are_read_incrementally_and_a_half_written_line_waits() {
        let dir = std::env::temp_dir().join(format!("lumen-custo-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("a.jsonl");
        let mut file = std::fs::File::create(&path).unwrap();
        writeln!(file, "linha 1").unwrap();
        write!(file, "linha 2 incompleta").unwrap();
        file.flush().unwrap();
        let mut seen = Vec::new();
        let at = read_new_lines(&path, 0, |l| seen.push(l.to_string())).unwrap();
        assert_eq!(
            (seen.as_slice(), at),
            (["linha 1".to_string()].as_slice(), 8)
        );
        writeln!(file, " agora completa").unwrap();
        writeln!(file, "linha 3").unwrap();
        file.flush().unwrap();
        let mut more = Vec::new();
        let end = read_new_lines(&path, at, |l| more.push(l.to_string())).unwrap();
        assert_eq!(more, ["linha 2 incompleta agora completa", "linha 3"]);
        assert_eq!(end, std::fs::metadata(&path).unwrap().len());
        // Um arquivo que encolheu recomeça do zero.
        std::fs::write(&path, "nova\n").unwrap();
        let mut again = Vec::new();
        read_new_lines(&path, end, |l| again.push(l.to_string())).unwrap();
        assert_eq!(again, ["nova"]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn today_sums_models_dedupes_streamed_messages_and_flags_unpriced_ones() {
        let now = utc_ms_from_local(2026, 12, 8, 15, 0, TODO_TIME_ZONE);
        let dir = std::env::temp_dir().join(format!("lumen-custo-hoje-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let claude = dir.join("claude").join("proj");
        std::fs::create_dir_all(&claude).unwrap();
        let line = |id: &str, model: &str, out: u64| {
            format!(
                r#"{{"type":"assistant","timestamp":"2026-12-08T15:00:00.000Z","message":{{"id":"{id}","model":"{model}","usage":{{"input_tokens":100,"output_tokens":{out}}}}}}}"#
            )
        };
        let text = [
            line("m1", "claude-sonnet-4-5", 10),
            line("m1", "claude-sonnet-4-5", 90),
            line("m2", "modelo-novo", 5),
        ]
        .join("\n")
            + "\n";
        std::fs::write(claude.join("s.jsonl"), text).unwrap();
        // O estado é global: este teste é o único que passa por `today_in`.
        let result = today_in(&dir.join("claude"), &dir.join("codex"), now);
        assert_eq!(result.day, "2026-12-08");
        assert_eq!(result.models.len(), 2);
        let sonnet = result
            .models
            .iter()
            .find(|m| m.model == "claude-sonnet-4-5")
            .unwrap();
        assert_eq!(
            sonnet.tokens,
            Tokens {
                input: 100,
                output: 90,
                cache_read: 0,
                cache_write: 0
            }
        );
        assert!(result.partial && result.total_tokens == 295);
        assert!(result.cost_usd > 0.0);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
