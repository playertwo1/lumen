// CSV and JSON import/export for Flow assets (dictionary + replacements, snippets, per-app styles).
// Supports Lumen native JSON/CSV as well as Wispr Flow and Raycast snippet/dictionary field aliases.
// All parsing, size checks (2 MB limit), duplicate/collision detection, and snippet validation happen
// here in Rust before anything is written to disk.

use std::collections::{HashMap, HashSet};
use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::store::{AppStyle, DictationMode, Store, Style, Words};
use super::text::{self, new_id, Replacement, Snippet, SnippetMode};

/// Maximum allowed size for an imported CSV or JSON file (matches `backup::MAX_FILE`: 2 MB).
pub const MAX_IMPORT_BYTES: u64 = 2 * 1024 * 1024;
const MAX_REPORTED_ISSUES: usize = 8;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FlowAssetKind {
    Dictionary,
    Snippets,
    Styles,
}

impl FlowAssetKind {
    pub fn default_stem(self) -> &'static str {
        match self {
            FlowAssetKind::Dictionary => "lumen-dicionario",
            FlowAssetKind::Snippets => "lumen-trechos",
            FlowAssetKind::Styles => "lumen-estilos",
        }
    }

    pub fn export_title(self) -> &'static str {
        match self {
            FlowAssetKind::Dictionary => "Exportar dicionário e substituições",
            FlowAssetKind::Snippets => "Exportar frases-atalho",
            FlowAssetKind::Styles => "Exportar estilos por app",
        }
    }

    pub fn import_title(self) -> &'static str {
        match self {
            FlowAssetKind::Dictionary => "Importar dicionário ou substituições (CSV ou JSON)",
            FlowAssetKind::Snippets => "Importar frases-atalho (CSV ou JSON)",
            FlowAssetKind::Styles => "Importar estilos por app (CSV ou JSON)",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ConflictResolution {
    Skip,
    Overwrite,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FlowExportResult {
    pub file_name: String,
    pub format: String,
    pub count: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FlowImportPreview {
    pub preview_id: String,
    pub kind: FlowAssetKind,
    pub file_name: String,
    pub format: String,
    pub added: usize,
    pub duplicates: usize,
    pub collisions: usize,
    pub invalid: usize,
    pub issues: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub modes_added: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub styles_added: Option<usize>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FlowImportApplied {
    pub added: usize,
    pub overwritten: usize,
    pub skipped: usize,
    pub invalid: usize,
}

#[derive(Debug, Clone)]
pub enum ParsedAssets {
    Dictionary {
        words: Vec<String>,
        replacements: Vec<Replacement>,
    },
    Snippets(Vec<Snippet>),
    Styles {
        styles: Vec<AppStyle>,
        modes: Vec<DictationMode>,
    },
}

#[derive(Debug, Clone)]
pub struct PendingImport {
    pub preview_id: String,
    pub kind: FlowAssetKind,
    pub invalid: usize,
    pub parsed: ParsedAssets,
}

// ── File I/O helpers ──────────────────────────────────────────────────────────

pub fn read_import_file(path: &Path) -> Result<Vec<u8>, String> {
    let meta = std::fs::metadata(path)
        .map_err(|_| "Não consegui abrir o arquivo selecionado.".to_string())?;
    if meta.len() > MAX_IMPORT_BYTES {
        return Err("O arquivo passa do limite de 2 MB.".into());
    }
    let bytes =
        std::fs::read(path).map_err(|_| "Não consegui ler o arquivo selecionado.".to_string())?;
    if bytes.len() as u64 > MAX_IMPORT_BYTES {
        return Err("O arquivo passa do limite de 2 MB.".into());
    }
    Ok(bytes)
}

pub fn format_from_path(path: &Path, fallback: Option<&str>) -> &'static str {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase());
    match ext.as_deref() {
        Some("csv") => "csv",
        Some("json") => "json",
        _ => match fallback.map(|s| s.to_ascii_lowercase()).as_deref() {
            Some("csv") => "csv",
            _ => "json",
        },
    }
}

pub fn detect_import_format(file_name: &str, text: &str) -> &'static str {
    let lower = file_name.to_ascii_lowercase();
    if lower.ends_with(".json") {
        return "json";
    }
    if lower.ends_with(".csv") {
        return "csv";
    }
    let trimmed = text.trim_start();
    if trimmed.starts_with('{') || trimmed.starts_with('[') {
        "json"
    } else {
        "csv"
    }
}

// ── Export ────────────────────────────────────────────────────────────────────

pub fn serialize_export(
    kind: FlowAssetKind,
    format: &str,
    store: &Store,
) -> Result<(Vec<u8>, usize), String> {
    match (kind, format) {
        (FlowAssetKind::Dictionary, "csv") => {
            let mut out = String::from("type,from,to\n");
            for w in &store.words.words {
                out.push_str(&csv_row(&["word", w, ""]));
            }
            for r in &store.words.replacements {
                out.push_str(&csv_row(&["replacement", &r.from, &r.to]));
            }
            let count = store.words.words.len() + store.words.replacements.len();
            Ok((out.into_bytes(), count))
        }
        (FlowAssetKind::Dictionary, _) => {
            let bytes = serde_json::to_vec_pretty(&store.words).map_err(|e| e.to_string())?;
            let count = store.words.words.len() + store.words.replacements.len();
            Ok((bytes, count))
        }
        (FlowAssetKind::Snippets, "csv") => {
            let mut out = String::from("trigger,text,mode\n");
            for s in &store.snippets {
                let mode = match s.mode {
                    SnippetMode::Inside => "inside",
                    SnippetMode::Exact => "exact",
                };
                out.push_str(&csv_row(&[&s.trigger, &s.text, mode]));
            }
            Ok((out.into_bytes(), store.snippets.len()))
        }
        (FlowAssetKind::Snippets, _) => {
            let bytes = serde_json::to_vec_pretty(&store.snippets).map_err(|e| e.to_string())?;
            Ok((bytes, store.snippets.len()))
        }
        (FlowAssetKind::Styles, "csv") => {
            let mut out = String::from("id,name,style\n");
            for s in &store.app_styles {
                let style = style_str(&s.style);
                out.push_str(&csv_row(&[&s.id, &s.name, style.as_ref()]));
            }
            Ok((out.into_bytes(), store.app_styles.len()))
        }
        (FlowAssetKind::Styles, _) => {
            #[derive(Serialize)]
            struct StylesExport<'a> {
                styles: &'a [AppStyle],
                modes: &'a [DictationMode],
            }
            let payload = StylesExport {
                styles: &store.app_styles,
                modes: &store.modes,
            };
            let bytes = serde_json::to_vec_pretty(&payload).map_err(|e| e.to_string())?;
            let count = store.app_styles.len() + store.modes.len();
            Ok((bytes, count))
        }
    }
}

fn style_str(style: &Style) -> std::borrow::Cow<'_, str> {
    style.as_str()
}

fn parse_style(raw: &str) -> Option<Style> {
    let trimmed = raw.trim();
    match trimmed.to_ascii_lowercase().as_str() {
        "verbatim" | "as said" | "as_said" | "como dito" => Some(Style::Verbatim),
        "natural" => Some(Style::Natural),
        "polished" | "formal" | "polido" => Some(Style::Polished),
        _ => Style::parse_str(trimmed),
    }
}

fn parse_snippet_mode(raw: Option<&str>) -> Result<SnippetMode, String> {
    let Some(val) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(SnippetMode::Inside);
    };
    match val.to_ascii_lowercase().as_str() {
        "inside" | "inline" | "dentro" => Ok(SnippetMode::Inside),
        "exact" | "whole" | "exato" => Ok(SnippetMode::Exact),
        other => Err(format!("Modo de disparo inválido: «{other}».")),
    }
}

// ── RFC 4180 CSV parser & writer ──────────────────────────────────────────────

fn csv_escape(field: &str) -> String {
    if field.contains([',', '"', '\n', '\r']) {
        format!("\"{}\"", field.replace('"', "\"\""))
    } else {
        field.to_string()
    }
}

fn csv_row(fields: &[&str]) -> String {
    let mut line = fields
        .iter()
        .map(|f| csv_escape(f))
        .collect::<Vec<_>>()
        .join(",");
    line.push('\n');
    line
}

pub fn parse_csv(input: &str) -> Result<Vec<Vec<String>>, String> {
    let text = input.strip_prefix('\u{FEFF}').unwrap_or(input);
    let mut rows: Vec<Vec<String>> = Vec::new();
    let mut row: Vec<String> = Vec::new();
    let mut field = String::new();
    let mut chars = text.chars().peekable();
    let mut in_quotes = false;
    let mut field_started = false;

    while let Some(c) = chars.next() {
        if in_quotes {
            if c == '"' {
                if chars.peek() == Some(&'"') {
                    chars.next();
                    field.push('"');
                } else {
                    in_quotes = false;
                }
            } else {
                field.push(c);
            }
            continue;
        }
        match c {
            '"' if !field_started => {
                in_quotes = true;
                field_started = true;
            }
            ',' => {
                row.push(std::mem::take(&mut field));
                field_started = false;
            }
            '\r' => {
                if chars.peek() == Some(&'\n') {
                    chars.next();
                }
                row.push(std::mem::take(&mut field));
                rows.push(std::mem::take(&mut row));
                field_started = false;
            }
            '\n' => {
                row.push(std::mem::take(&mut field));
                rows.push(std::mem::take(&mut row));
                field_started = false;
            }
            other => {
                field.push(other);
                field_started = true;
            }
        }
    }
    if in_quotes {
        return Err("CSV inválido: aspas sem fechamento.".into());
    }
    if field_started || !row.is_empty() {
        row.push(field);
        rows.push(row);
    }
    // Drop completely blank trailing/separator lines.
    rows.retain(|r| r.iter().any(|cell| !cell.trim().is_empty()));
    Ok(rows)
}

// ── Field alias helpers ───────────────────────────────────────────────────────

fn obj_str<'a>(map: &'a serde_json::Map<String, Value>, keys: &[&str]) -> Option<&'a str> {
    for wanted in keys {
        if let Some(val) = map.get(*wanted).and_then(Value::as_str) {
            return Some(val);
        }
        for (k, v) in map {
            if k.eq_ignore_ascii_case(wanted) {
                if let Some(s) = v.as_str() {
                    return Some(s);
                }
            }
        }
    }
    None
}

fn push_issue(issues: &mut Vec<String>, msg: String) {
    if issues.len() < MAX_REPORTED_ISSUES {
        issues.push(msg);
    }
}

fn find_col(headers: &[String], aliases: &[&str]) -> Option<usize> {
    headers
        .iter()
        .position(|h| aliases.iter().any(|a| h.eq_ignore_ascii_case(a)))
}

fn cell(row: &[String], idx: Option<usize>) -> &str {
    idx.and_then(|i| row.get(i))
        .map(String::as_str)
        .unwrap_or("")
}

// ── Parsing per kind ──────────────────────────────────────────────────────────

type ParsedDictionary = (Vec<String>, Vec<Replacement>, usize, Vec<String>);

fn parse_dictionary_json(bytes: &[u8]) -> Result<ParsedDictionary, String> {
    let value: Value =
        serde_json::from_slice(bytes).map_err(|_| "JSON inválido no arquivo de dicionário.")?;
    let mut words = Vec::new();
    let mut replacements = Vec::new();
    let mut invalid = 0usize;
    let mut issues = Vec::new();

    match value {
        Value::Object(map) => {
            if let Some(arr) = map.get("words").and_then(Value::as_array) {
                for (i, item) in arr.iter().enumerate() {
                    if let Some(s) = item.as_str() {
                        let w = s.trim();
                        if w.is_empty() {
                            invalid += 1;
                            push_issue(&mut issues, format!("Palavra #{} está vazia.", i + 1));
                        } else {
                            words.push(w.to_string());
                        }
                    } else if let Some(obj) = item.as_object() {
                        parse_dict_object(
                            obj,
                            i + 1,
                            &mut words,
                            &mut replacements,
                            &mut invalid,
                            &mut issues,
                        );
                    } else {
                        invalid += 1;
                        push_issue(
                            &mut issues,
                            format!("Palavra #{} tem formato inválido.", i + 1),
                        );
                    }
                }
            }
            if let Some(arr) = map.get("replacements").and_then(Value::as_array) {
                for (i, item) in arr.iter().enumerate() {
                    let Some(obj) = item.as_object() else {
                        invalid += 1;
                        push_issue(
                            &mut issues,
                            format!("Substituição #{} tem formato inválido.", i + 1),
                        );
                        continue;
                    };
                    let from = obj_str(
                        obj,
                        &[
                            "from",
                            "heard",
                            "misspelling",
                            "spoken",
                            "incorrect",
                            "source",
                            "original",
                        ],
                    )
                    .unwrap_or("")
                    .trim();
                    let to = obj_str(
                        obj,
                        &["to", "written", "replacement", "correct", "target", "value"],
                    )
                    .unwrap_or("")
                    .trim();
                    if from.is_empty() || to.is_empty() {
                        invalid += 1;
                        push_issue(
                            &mut issues,
                            format!("Substituição #{} precisa de Ouvido e Escrito.", i + 1),
                        );
                    } else {
                        replacements.push(Replacement {
                            id: new_id(),
                            from: from.to_string(),
                            to: to.to_string(),
                        });
                    }
                }
            }
            if !map.contains_key("words") && !map.contains_key("replacements") {
                return Err(
                    "JSON de dicionário precisa conter «words», «replacements» ou uma lista."
                        .into(),
                );
            }
        }
        Value::Array(arr) => {
            for (i, item) in arr.iter().enumerate() {
                if let Some(s) = item.as_str() {
                    let w = s.trim();
                    if w.is_empty() {
                        invalid += 1;
                        push_issue(&mut issues, format!("Linha #{} está vazia.", i + 1));
                    } else {
                        words.push(w.to_string());
                    }
                } else if let Some(obj) = item.as_object() {
                    parse_dict_object(
                        obj,
                        i + 1,
                        &mut words,
                        &mut replacements,
                        &mut invalid,
                        &mut issues,
                    );
                } else {
                    invalid += 1;
                    push_issue(
                        &mut issues,
                        format!("Item #{} tem formato inválido.", i + 1),
                    );
                }
            }
        }
        _ => return Err("JSON de dicionário precisa ser um objeto ou uma lista.".into()),
    }

    Ok((words, replacements, invalid, issues))
}

fn parse_dict_object(
    obj: &serde_json::Map<String, Value>,
    row_num: usize,
    words: &mut Vec<String>,
    replacements: &mut Vec<Replacement>,
    invalid: &mut usize,
    issues: &mut Vec<String>,
) {
    let from = obj_str(
        obj,
        &[
            "from",
            "heard",
            "misspelling",
            "spoken",
            "incorrect",
            "source",
            "original",
        ],
    )
    .map(str::trim)
    .unwrap_or("");
    let to = obj_str(
        obj,
        &["to", "written", "replacement", "correct", "target", "value"],
    )
    .map(str::trim)
    .unwrap_or("");
    if !from.is_empty() || !to.is_empty() {
        if !from.is_empty() && !to.is_empty() {
            replacements.push(Replacement {
                id: new_id(),
                from: from.to_string(),
                to: to.to_string(),
            });
        } else if !from.is_empty()
            && obj_str(obj, &["type"]).is_some_and(|t| t.eq_ignore_ascii_case("word"))
        {
            words.push(from.to_string());
        } else {
            *invalid += 1;
            push_issue(
                issues,
                format!("Item #{row_num} precisa de Ouvido e Escrito."),
            );
        }
        return;
    }
    let word = obj_str(obj, &["word", "term", "phrase", "name", "text", "palavra"])
        .map(str::trim)
        .unwrap_or("");
    if word.is_empty() {
        *invalid += 1;
        push_issue(issues, format!("Item #{row_num} não tem palavra válida."));
    } else {
        words.push(word.to_string());
    }
}

fn parse_dictionary_csv(text: &str) -> Result<ParsedDictionary, String> {
    let rows = parse_csv(text)?;
    if rows.is_empty() {
        return Ok((Vec::new(), Vec::new(), 0, Vec::new()));
    }
    let mut words = Vec::new();
    let mut replacements = Vec::new();
    let mut invalid = 0usize;
    let mut issues = Vec::new();

    let first: Vec<String> = rows[0].iter().map(|s| s.trim().to_string()).collect();
    let type_col = find_col(&first, &["type", "kind", "tipo"]);
    let from_col = find_col(
        &first,
        &[
            "from",
            "heard",
            "ouvido",
            "misspelling",
            "spoken",
            "incorrect",
            "source",
            "original",
        ],
    );
    let to_col = find_col(
        &first,
        &[
            "to",
            "written",
            "escrito",
            "replacement",
            "correct",
            "target",
            "value",
        ],
    );
    let word_col = find_col(
        &first,
        &["word", "term", "palavra", "phrase", "name", "text"],
    );
    let has_header =
        type_col.is_some() || from_col.is_some() || to_col.is_some() || word_col.is_some();

    let start = usize::from(has_header);
    for (idx, row) in rows.iter().enumerate().skip(start) {
        let line_no = idx + 1;
        if has_header {
            let kind = cell(row, type_col).trim().to_ascii_lowercase();
            if kind == "word" || kind == "palavra" {
                let w = cell(row, word_col.or(from_col)).trim();
                if w.is_empty() {
                    invalid += 1;
                    push_issue(&mut issues, format!("Linha {line_no}: palavra vazia."));
                } else {
                    words.push(w.to_string());
                }
                continue;
            }
            if kind == "replacement" || kind == "substituicao" || kind == "substituição" {
                let f = cell(row, from_col).trim();
                let t = cell(row, to_col).trim();
                if f.is_empty() || t.is_empty() {
                    invalid += 1;
                    push_issue(
                        &mut issues,
                        format!("Linha {line_no}: substituição precisa de Ouvido e Escrito."),
                    );
                } else {
                    replacements.push(Replacement {
                        id: new_id(),
                        from: f.to_string(),
                        to: t.to_string(),
                    });
                }
                continue;
            }
            if from_col.is_some() && to_col.is_some() {
                let f = cell(row, from_col).trim();
                let t = cell(row, to_col).trim();
                if !f.is_empty() && !t.is_empty() {
                    replacements.push(Replacement {
                        id: new_id(),
                        from: f.to_string(),
                        to: t.to_string(),
                    });
                } else if !f.is_empty() && t.is_empty() && kind.is_empty() {
                    words.push(f.to_string());
                } else {
                    invalid += 1;
                    push_issue(&mut issues, format!("Linha {line_no}: campos incompletos."));
                }
            } else if let Some(wc) = word_col {
                let w = cell(row, Some(wc)).trim();
                if w.is_empty() {
                    invalid += 1;
                    push_issue(&mut issues, format!("Linha {line_no}: palavra vazia."));
                } else {
                    words.push(w.to_string());
                }
            } else {
                invalid += 1;
                push_issue(
                    &mut issues,
                    format!("Linha {line_no}: colunas não reconhecidas."),
                );
            }
        } else if row.len() >= 2 {
            let f = row[0].trim();
            let t = row[1].trim();
            if !f.is_empty() && !t.is_empty() {
                replacements.push(Replacement {
                    id: new_id(),
                    from: f.to_string(),
                    to: t.to_string(),
                });
            } else if !f.is_empty() && t.is_empty() {
                words.push(f.to_string());
            } else {
                invalid += 1;
                push_issue(&mut issues, format!("Linha {line_no}: campos incompletos."));
            }
        } else {
            let w = row.first().map(|s| s.trim()).unwrap_or("");
            if w.is_empty() {
                invalid += 1;
                push_issue(&mut issues, format!("Linha {line_no}: palavra vazia."));
            } else {
                words.push(w.to_string());
            }
        }
    }

    Ok((words, replacements, invalid, issues))
}

fn parse_snippets_json(bytes: &[u8]) -> Result<(Vec<Snippet>, usize, Vec<String>), String> {
    let value: Value =
        serde_json::from_slice(bytes).map_err(|_| "JSON inválido no arquivo de frases-atalho.")?;
    let list = match value {
        Value::Array(arr) => arr,
        Value::Object(mut map) => {
            if let Some(Value::Array(arr)) = map.remove("snippets") {
                arr
            } else if let Some(Value::Array(arr)) = map.remove("items") {
                arr
            } else {
                return Err(
                    "JSON de frases-atalho precisa ser uma lista ou conter «snippets».".into(),
                );
            }
        }
        _ => return Err("JSON de frases-atalho precisa ser uma lista.".into()),
    };

    let mut snippets = Vec::new();
    let mut invalid = 0usize;
    let mut issues = Vec::new();

    for (i, item) in list.iter().enumerate() {
        let Some(obj) = item.as_object() else {
            invalid += 1;
            push_issue(
                &mut issues,
                format!("Trecho #{} tem formato inválido.", i + 1),
            );
            continue;
        };
        // Prefer explicit trigger/keyword/cue over `name` (Raycast includes both `name` and `keyword`).
        let trigger = obj_str(
            obj,
            &[
                "trigger", "keyword", "cue", "shortcut", "spoken", "phrase", "gatilho",
            ],
        )
        .or_else(|| obj_str(obj, &["name"]))
        .map(str::trim)
        .unwrap_or("");
        let text = obj_str(
            obj,
            &[
                "text",
                "content",
                "expansion",
                "snippet",
                "body",
                "value",
                "replacement",
                "texto",
            ],
        )
        .unwrap_or("");
        let mode_raw = obj_str(obj, &["mode", "matchMode", "match_mode", "modo"]);
        let mode = match parse_snippet_mode(mode_raw) {
            Ok(m) => m,
            Err(e) => {
                invalid += 1;
                push_issue(&mut issues, format!("Trecho #{}: {e}", i + 1));
                continue;
            }
        };
        if text::exact_key(trigger).is_empty() || text.trim().is_empty() {
            invalid += 1;
            push_issue(
                &mut issues,
                format!(
                    "Trecho #{} precisa de gatilho com letras/números e texto.",
                    i + 1
                ),
            );
            continue;
        }
        snippets.push(Snippet {
            id: new_id(),
            trigger: trigger.to_string(),
            text: text.to_string(),
            mode,
            keyword: None,
            auto_expand: false,
        });
    }

    Ok((snippets, invalid, issues))
}

fn parse_snippets_csv(input: &str) -> Result<(Vec<Snippet>, usize, Vec<String>), String> {
    let rows = parse_csv(input)?;
    if rows.is_empty() {
        return Ok((Vec::new(), 0, Vec::new()));
    }
    let first: Vec<String> = rows[0].iter().map(|s| s.trim().to_string()).collect();
    let trigger_col = find_col(
        &first,
        &[
            "trigger", "keyword", "cue", "shortcut", "spoken", "phrase", "gatilho",
        ],
    )
    .or_else(|| find_col(&first, &["name"]));
    let text_col = find_col(
        &first,
        &[
            "text",
            "content",
            "expansion",
            "snippet",
            "body",
            "value",
            "replacement",
            "texto",
        ],
    );
    let mode_col = find_col(&first, &["mode", "matchMode", "match_mode", "modo"]);
    let has_header = trigger_col.is_some() && text_col.is_some();

    let mut snippets = Vec::new();
    let mut invalid = 0usize;
    let mut issues = Vec::new();
    let start = usize::from(has_header);

    for (idx, row) in rows.iter().enumerate().skip(start) {
        let line_no = idx + 1;
        let (trigger, body, mode_raw) = if has_header {
            (
                cell(row, trigger_col).trim(),
                cell(row, text_col),
                mode_col.map(|c| cell(row, Some(c))),
            )
        } else {
            (
                row.first().map(|s| s.trim()).unwrap_or(""),
                row.get(1).map(String::as_str).unwrap_or(""),
                row.get(2).map(String::as_str),
            )
        };
        let mode = match parse_snippet_mode(mode_raw) {
            Ok(m) => m,
            Err(e) => {
                invalid += 1;
                push_issue(&mut issues, format!("Linha {line_no}: {e}"));
                continue;
            }
        };
        if text::exact_key(trigger).is_empty() || body.trim().is_empty() {
            invalid += 1;
            push_issue(
                &mut issues,
                format!("Linha {line_no}: precisa de gatilho com letras/números e texto."),
            );
            continue;
        }
        snippets.push(Snippet {
            id: new_id(),
            trigger: trigger.to_string(),
            text: body.to_string(),
            mode,
            keyword: None,
            auto_expand: false,
        });
    }

    Ok((snippets, invalid, issues))
}

type ParsedStyles = (Vec<AppStyle>, Vec<DictationMode>, usize, Vec<String>);

fn sanitize_mode_shortcut(
    mode: &mut DictationMode,
    existing_modes: &[DictationMode],
    shortcuts_stored: &crate::shortcuts::Bindings,
    issues: &mut Vec<String>,
) {
    let Some(keys) = mode
        .shortcut
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
    else {
        mode.shortcut = None;
        return;
    };
    match crate::shortcuts::validate_mode_shortcut(
        &keys,
        &mode.id,
        shortcuts_stored,
        existing_modes,
    ) {
        Ok(()) => mode.shortcut = Some(keys),
        Err(err) => {
            push_issue(
                issues,
                format!(
                    "Modo «{}»: {err} O modo será importado sem atalho.",
                    mode.name
                ),
            );
            mode.shortcut = None;
        }
    }
}

fn parse_styles_json(
    bytes: &[u8],
    existing_modes: &[DictationMode],
    shortcuts_stored: &crate::shortcuts::Bindings,
) -> Result<ParsedStyles, String> {
    let value: Value =
        serde_json::from_slice(bytes).map_err(|_| "JSON inválido no arquivo de estilos.")?;
    let (style_list, mode_list) = match value {
        Value::Array(arr) => (arr, Vec::new()),
        Value::Object(mut map) => {
            let has_styles = map.contains_key("styles");
            let has_modes = map.contains_key("modes");
            if !has_styles && !has_modes {
                return Err(
                    "JSON de estilos precisa ser uma lista ou conter «styles» ou «modes».".into(),
                );
            }
            let styles = match map.remove("styles") {
                Some(Value::Array(arr)) => arr,
                Some(Value::Null) | None => Vec::new(),
                Some(_) => return Err("Campo «styles» precisa ser uma lista.".into()),
            };
            let modes = match map.remove("modes") {
                Some(Value::Array(arr)) => arr,
                Some(Value::Null) | None => Vec::new(),
                Some(_) => return Err("Campo «modes» precisa ser uma lista.".into()),
            };
            (styles, modes)
        }
        _ => return Err("JSON de estilos precisa ser uma lista ou objeto.".into()),
    };

    let mut modes = Vec::new();
    let mut seen_modes: Vec<DictationMode> = existing_modes.to_vec();
    let mut styles = Vec::new();
    let mut invalid = 0usize;
    let mut issues = Vec::new();

    for (i, item) in mode_list.iter().enumerate() {
        let Some(obj) = item.as_object() else {
            invalid += 1;
            push_issue(
                &mut issues,
                format!("Modo #{} tem formato inválido.", i + 1),
            );
            continue;
        };
        let id = obj_str(obj, &["id"])
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(new_id);
        let name = obj_str(obj, &["name", "nome"]).map(str::trim).unwrap_or("");
        let prompt = obj_str(obj, &["prompt", "instructions", "instrucoes"])
            .map(str::trim)
            .unwrap_or("");
        let translate_to = obj_str(obj, &["translateTo", "translate_to"])
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let shortcut = obj_str(obj, &["shortcut", "atalho"])
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);

        if name.is_empty() {
            invalid += 1;
            push_issue(
                &mut issues,
                format!("Modo #{}: informe um nome para o modo.", i + 1),
            );
            continue;
        }
        if prompt.is_empty() && translate_to.is_none() {
            invalid += 1;
            push_issue(
                &mut issues,
                format!("Modo #{}: informe instruções ou idioma de tradução.", i + 1),
            );
            continue;
        }
        let mut mode = DictationMode {
            id,
            name: name.to_string(),
            prompt: prompt.to_string(),
            translate_to,
            shortcut,
        };
        sanitize_mode_shortcut(&mut mode, &seen_modes, shortcuts_stored, &mut issues);
        if !seen_modes.iter().any(|m| m.id == mode.id) {
            seen_modes.push(mode.clone());
        }
        modes.push(mode);
    }

    let known_mode_ids: HashSet<&str> = existing_modes
        .iter()
        .map(|m| m.id.as_str())
        .chain(modes.iter().map(|m| m.id.as_str()))
        .collect();

    for (i, item) in style_list.iter().enumerate() {
        let Some(obj) = item.as_object() else {
            invalid += 1;
            push_issue(
                &mut issues,
                format!("Estilo #{} tem formato inválido.", i + 1),
            );
            continue;
        };
        let id = obj_str(obj, &["id", "appId", "app_id", "process", "app"])
            .map(str::trim)
            .unwrap_or("");
        let name = obj_str(obj, &["name", "appName", "app_name", "label"])
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(id);
        let style_raw = obj_str(obj, &["style", "tone", "mode", "estilo"]).unwrap_or("");
        let Some(style) = parse_style(style_raw) else {
            invalid += 1;
            push_issue(
                &mut issues,
                format!(
                    "Estilo #{}: estilo inválido («{}»).",
                    i + 1,
                    style_raw.trim()
                ),
            );
            continue;
        };
        if id.is_empty() {
            invalid += 1;
            push_issue(
                &mut issues,
                format!("Estilo #{}: identificador do app vazio.", i + 1),
            );
            continue;
        }
        if let Some(mode_id) = style.custom_id() {
            if !known_mode_ids.contains(mode_id) {
                invalid += 1;
                push_issue(
                    &mut issues,
                    format!(
                        "Estilo #{}: modo personalizado «{mode_id}» não encontrado.",
                        i + 1
                    ),
                );
                continue;
            }
        }
        styles.push(AppStyle {
            id: id.to_string(),
            name: name.to_string(),
            style,
        });
    }

    Ok((styles, modes, invalid, issues))
}

fn parse_styles_csv(
    input: &str,
    existing_modes: &[DictationMode],
) -> Result<(Vec<AppStyle>, usize, Vec<String>), String> {
    let rows = parse_csv(input)?;
    if rows.is_empty() {
        return Ok((Vec::new(), 0, Vec::new()));
    }
    let first: Vec<String> = rows[0].iter().map(|s| s.trim().to_string()).collect();
    let id_col = find_col(&first, &["id", "appId", "app_id", "process", "app"]);
    let name_col = find_col(&first, &["name", "appName", "app_name", "label", "nome"]);
    let style_col = find_col(&first, &["style", "tone", "mode", "estilo"]);
    let has_header = id_col.is_some() && style_col.is_some();

    let known_mode_ids: HashSet<&str> = existing_modes.iter().map(|m| m.id.as_str()).collect();
    let mut styles = Vec::new();
    let mut invalid = 0usize;
    let mut issues = Vec::new();
    let start = usize::from(has_header);

    for (idx, row) in rows.iter().enumerate().skip(start) {
        let line_no = idx + 1;
        let (id, name_raw, style_raw) = if has_header {
            (
                cell(row, id_col).trim(),
                cell(row, name_col).trim(),
                cell(row, style_col).trim(),
            )
        } else if row.len() >= 3 {
            (row[0].trim(), row[1].trim(), row[2].trim())
        } else if row.len() == 2 {
            (row[0].trim(), row[0].trim(), row[1].trim())
        } else {
            ("", "", "")
        };
        let Some(style) = parse_style(style_raw) else {
            invalid += 1;
            push_issue(
                &mut issues,
                format!("Linha {line_no}: estilo inválido («{style_raw}»)."),
            );
            continue;
        };
        if id.is_empty() {
            invalid += 1;
            push_issue(
                &mut issues,
                format!("Linha {line_no}: identificador do app vazio."),
            );
            continue;
        }
        if let Some(mode_id) = style.custom_id() {
            if !known_mode_ids.contains(mode_id) {
                invalid += 1;
                push_issue(
                    &mut issues,
                    format!("Linha {line_no}: modo personalizado «{mode_id}» não encontrado."),
                );
                continue;
            }
        }
        let name = if name_raw.is_empty() { id } else { name_raw };
        styles.push(AppStyle {
            id: id.to_string(),
            name: name.to_string(),
            style,
        });
    }

    Ok((styles, invalid, issues))
}

// ── Preview & Apply ───────────────────────────────────────────────────────────

fn snippet_match_key(s: &Snippet) -> (SnippetMode, Vec<String>) {
    match s.mode {
        SnippetMode::Exact => (SnippetMode::Exact, text::exact_key(&s.trigger)),
        SnippetMode::Inside => (SnippetMode::Inside, vec![s.trigger.trim().to_lowercase()]),
    }
}

#[cfg(test)]
pub fn preview_import_bytes(
    kind: FlowAssetKind,
    file_name: &str,
    bytes: &[u8],
    store: &Store,
) -> Result<(FlowImportPreview, PendingImport), String> {
    preview_import_bytes_with_shortcuts(
        kind,
        file_name,
        bytes,
        store,
        &crate::shortcuts::Bindings::new(),
    )
}

pub fn preview_import_bytes_with_shortcuts(
    kind: FlowAssetKind,
    file_name: &str,
    bytes: &[u8],
    store: &Store,
    shortcuts_stored: &crate::shortcuts::Bindings,
) -> Result<(FlowImportPreview, PendingImport), String> {
    if bytes.len() as u64 > MAX_IMPORT_BYTES {
        return Err("O arquivo passa do limite de 2 MB.".into());
    }
    let text =
        std::str::from_utf8(bytes).map_err(|_| "O arquivo precisa estar em UTF-8.".to_string())?;
    let format = detect_import_format(file_name, text);

    let (parsed, invalid, issues) = match (kind, format) {
        (FlowAssetKind::Dictionary, "json") => {
            let (words, replacements, invalid, issues) = parse_dictionary_json(bytes)?;
            (
                ParsedAssets::Dictionary {
                    words,
                    replacements,
                },
                invalid,
                issues,
            )
        }
        (FlowAssetKind::Dictionary, _) => {
            let (words, replacements, invalid, issues) = parse_dictionary_csv(text)?;
            (
                ParsedAssets::Dictionary {
                    words,
                    replacements,
                },
                invalid,
                issues,
            )
        }
        (FlowAssetKind::Snippets, "json") => {
            let (snippets, invalid, issues) = parse_snippets_json(bytes)?;
            (ParsedAssets::Snippets(snippets), invalid, issues)
        }
        (FlowAssetKind::Snippets, _) => {
            let (snippets, invalid, issues) = parse_snippets_csv(text)?;
            (ParsedAssets::Snippets(snippets), invalid, issues)
        }
        (FlowAssetKind::Styles, "json") => {
            let (styles, modes, invalid, issues) =
                parse_styles_json(bytes, &store.modes, shortcuts_stored)?;
            (ParsedAssets::Styles { styles, modes }, invalid, issues)
        }
        (FlowAssetKind::Styles, _) => {
            let (styles, invalid, issues) = parse_styles_csv(text, &store.modes)?;
            (
                ParsedAssets::Styles {
                    styles,
                    modes: Vec::new(),
                },
                invalid,
                issues,
            )
        }
    };

    let (added, duplicates, collisions, modes_added, styles_added) = count_diff(&parsed, store);
    let preview_id = new_id();
    let preview = FlowImportPreview {
        preview_id: preview_id.clone(),
        kind,
        file_name: file_name.to_string(),
        format: format.to_string(),
        added,
        duplicates,
        collisions,
        invalid,
        issues,
        modes_added,
        styles_added,
    };
    let pending = PendingImport {
        preview_id,
        kind,
        invalid,
        parsed,
    };
    Ok((preview, pending))
}

fn count_diff(
    parsed: &ParsedAssets,
    store: &Store,
) -> (usize, usize, usize, Option<usize>, Option<usize>) {
    let mut added = 0usize;
    let mut duplicates = 0usize;
    let mut collisions = 0usize;
    let mut modes_added: Option<usize> = None;
    let mut styles_added: Option<usize> = None;

    match parsed {
        ParsedAssets::Dictionary {
            words,
            replacements,
        } => {
            let mut seen_words: HashSet<String> =
                store.words.words.iter().map(|w| w.to_lowercase()).collect();
            for w in words {
                let key = w.to_lowercase();
                if seen_words.insert(key) {
                    added += 1;
                } else {
                    duplicates += 1;
                }
            }

            let mut seen_repl: HashMap<String, String> = store
                .words
                .replacements
                .iter()
                .map(|r| (r.from.to_lowercase(), r.to.clone()))
                .collect();
            for r in replacements {
                let key = r.from.to_lowercase();
                match seen_repl.get(&key) {
                    None => {
                        seen_repl.insert(key, r.to.clone());
                        added += 1;
                    }
                    Some(existing_to) if existing_to == &r.to => {
                        duplicates += 1;
                    }
                    Some(_) => {
                        collisions += 1;
                    }
                }
            }
        }
        ParsedAssets::Snippets(incoming) => {
            let mut seen: HashMap<(SnippetMode, Vec<String>), String> = store
                .snippets
                .iter()
                .map(|s| (snippet_match_key(s), s.text.clone()))
                .collect();
            for s in incoming {
                let key = snippet_match_key(s);
                match seen.get(&key) {
                    None => {
                        seen.insert(key, s.text.clone());
                        added += 1;
                    }
                    Some(existing_text) if existing_text == &s.text => {
                        duplicates += 1;
                    }
                    Some(_) => {
                        collisions += 1;
                    }
                }
            }
        }
        ParsedAssets::Styles { styles, modes } => {
            let mut m_added = 0usize;
            let mut seen_modes: HashMap<String, DictationMode> = store
                .modes
                .iter()
                .map(|m| (m.id.clone(), m.clone()))
                .collect();
            for m in modes {
                match seen_modes.get(&m.id) {
                    None => {
                        seen_modes.insert(m.id.clone(), m.clone());
                        added += 1;
                        m_added += 1;
                    }
                    Some(existing) if existing == m => {
                        duplicates += 1;
                    }
                    Some(_) => {
                        collisions += 1;
                    }
                }
            }

            let mut s_added = 0usize;
            let mut seen: HashMap<String, (String, Style)> = store
                .app_styles
                .iter()
                .map(|s| (s.id.to_lowercase(), (s.name.clone(), s.style.clone())))
                .collect();
            for s in styles {
                let key = s.id.to_lowercase();
                match seen.get(&key) {
                    None => {
                        seen.insert(key, (s.name.clone(), s.style.clone()));
                        added += 1;
                        s_added += 1;
                    }
                    Some((name, style)) if name == &s.name && *style == s.style => {
                        duplicates += 1;
                    }
                    Some(_) => {
                        collisions += 1;
                    }
                }
            }
            if !modes.is_empty() {
                modes_added = Some(m_added);
                styles_added = Some(s_added);
            }
        }
    }

    (added, duplicates, collisions, modes_added, styles_added)
}

#[cfg(test)]
pub fn apply_import(
    pending: &PendingImport,
    resolution: ConflictResolution,
    store: &mut Store,
) -> Result<FlowImportApplied, String> {
    apply_import_with_shortcuts(
        pending,
        resolution,
        store,
        &crate::shortcuts::Bindings::new(),
    )
}

pub fn apply_import_with_shortcuts(
    pending: &PendingImport,
    resolution: ConflictResolution,
    store: &mut Store,
    shortcuts_stored: &crate::shortcuts::Bindings,
) -> Result<FlowImportApplied, String> {
    let mut added = 0usize;
    let mut overwritten = 0usize;
    let mut skipped = 0usize;
    let mut extra_invalid = 0usize;

    match &pending.parsed {
        ParsedAssets::Dictionary {
            words,
            replacements,
        } => {
            let mut next_words = store.words.words.clone();
            let mut seen_words: HashSet<String> =
                next_words.iter().map(|w| w.to_lowercase()).collect();
            for w in words {
                if seen_words.insert(w.to_lowercase()) {
                    next_words.push(w.clone());
                    added += 1;
                } else {
                    skipped += 1;
                }
            }

            let mut next_repl = store.words.replacements.clone();
            for r in replacements {
                let key = r.from.to_lowercase();
                if let Some(pos) = next_repl.iter().position(|x| x.from.to_lowercase() == key) {
                    if next_repl[pos].to == r.to {
                        skipped += 1;
                    } else if resolution == ConflictResolution::Overwrite {
                        next_repl[pos].from = r.from.clone();
                        next_repl[pos].to = r.to.clone();
                        overwritten += 1;
                    } else {
                        skipped += 1;
                    }
                } else {
                    next_repl.push(Replacement {
                        id: new_id(),
                        from: r.from.clone(),
                        to: r.to.clone(),
                    });
                    added += 1;
                }
            }

            store.set_words(Words {
                words: next_words,
                replacements: next_repl,
            })?;
        }
        ParsedAssets::Snippets(incoming) => {
            let mut next = store.snippets.clone();
            for s in incoming {
                let key = snippet_match_key(s);
                if let Some(pos) = next.iter().position(|x| snippet_match_key(x) == key) {
                    if next[pos].text == s.text {
                        skipped += 1;
                    } else if resolution == ConflictResolution::Overwrite {
                        next[pos].trigger = s.trigger.clone();
                        next[pos].text = s.text.clone();
                        next[pos].mode = s.mode;
                        overwritten += 1;
                    } else {
                        skipped += 1;
                    }
                } else {
                    next.push(Snippet {
                        id: new_id(),
                        trigger: s.trigger.clone(),
                        text: s.text.clone(),
                        mode: s.mode,
                        keyword: s.keyword.clone(),
                        auto_expand: s.auto_expand,
                    });
                    added += 1;
                }
            }
            // Guarantee snippets.json is always valid before writing.
            text::validate_snippets(&next)?;
            store.set_snippets(next)?;
        }
        ParsedAssets::Styles { styles, modes } => {
            let prev_modes = store.modes.clone();
            let mut modes_changed = false;
            if !modes.is_empty() {
                let mut next_modes = store.modes.clone();
                let mut ignored_issues = Vec::new();
                for m in modes {
                    if let Some(pos) = next_modes.iter().position(|x| x.id == m.id) {
                        if next_modes[pos] == *m {
                            skipped += 1;
                        } else if resolution == ConflictResolution::Overwrite {
                            let mut clean = m.clone();
                            sanitize_mode_shortcut(
                                &mut clean,
                                &next_modes,
                                shortcuts_stored,
                                &mut ignored_issues,
                            );
                            if next_modes[pos] == clean {
                                skipped += 1;
                            } else {
                                next_modes[pos] = clean;
                                overwritten += 1;
                            }
                        } else {
                            skipped += 1;
                        }
                    } else {
                        let mut clean = m.clone();
                        sanitize_mode_shortcut(
                            &mut clean,
                            &next_modes,
                            shortcuts_stored,
                            &mut ignored_issues,
                        );
                        next_modes.push(clean);
                        added += 1;
                    }
                }
                if next_modes != prev_modes {
                    store.set_modes(next_modes)?;
                    modes_changed = true;
                }
            }

            let mut next = store.app_styles.clone();
            for s in styles {
                if let Some(mode_id) = s.style.custom_id() {
                    if store.mode_by_id(mode_id).is_none() {
                        extra_invalid += 1;
                        continue;
                    }
                }
                let key = s.id.to_lowercase();
                if let Some(pos) = next.iter().position(|x| x.id.to_lowercase() == key) {
                    if next[pos].name == s.name && next[pos].style == s.style {
                        skipped += 1;
                    } else if resolution == ConflictResolution::Overwrite {
                        next[pos].name = s.name.clone();
                        next[pos].style = s.style.clone();
                        overwritten += 1;
                    } else {
                        skipped += 1;
                    }
                } else {
                    next.push(s.clone());
                    added += 1;
                }
            }
            if let Err(err) = store.set_styles(next) {
                if modes_changed {
                    let _ = store.set_modes(prev_modes);
                }
                return Err(err);
            }
        }
    }

    Ok(FlowImportApplied {
        added,
        overwritten,
        skipped,
        invalid: pending.invalid + extra_invalid,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn temp_store(tag: &str) -> (Store, PathBuf) {
        let dir =
            std::env::temp_dir().join(format!("lumen-flow-transfer-{}-{tag}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let store = Store::load_from(dir.clone());
        (store, dir)
    }

    #[test]
    fn dictionary_csv_and_json_detect_duplicates_collisions_and_invalid_rows() {
        let (mut store, dir) = temp_store("dict");
        store
            .set_words(Words {
                words: vec!["Supabase".into()],
                replacements: vec![Replacement {
                    id: "r1".into(),
                    from: "cloud code".into(),
                    to: "Claude Code".into(),
                }],
            })
            .unwrap();

        let csv = "\
type,from,to
word,supabase,
word,Tauri,
replacement,cloud code,Claude Code
replacement,Cloud Code,Claude Code CLI
replacement,super base,Supabase
replacement,only-left,
";
        let (preview, pending) = preview_import_bytes(
            FlowAssetKind::Dictionary,
            "wispr.csv",
            csv.as_bytes(),
            &store,
        )
        .unwrap();
        assert_eq!(preview.format, "csv");
        assert_eq!(preview.added, 2); // Tauri + super base
        assert_eq!(preview.duplicates, 2); // supabase + identical cloud code
        assert_eq!(preview.collisions, 1); // Cloud Code -> Claude Code CLI
        assert_eq!(preview.invalid, 1); // only-left

        let applied = apply_import(&pending, ConflictResolution::Skip, &mut store).unwrap();
        assert_eq!(applied.added, 2);
        assert_eq!(applied.overwritten, 0);
        assert_eq!(applied.skipped, 3);
        assert_eq!(
            store
                .words
                .replacements
                .iter()
                .find(|r| r.from.eq_ignore_ascii_case("cloud code"))
                .unwrap()
                .to,
            "Claude Code"
        );

        let applied2 = apply_import(&pending, ConflictResolution::Overwrite, &mut store).unwrap();
        assert_eq!(applied2.overwritten, 1);
        assert_eq!(
            store
                .words
                .replacements
                .iter()
                .find(|r| r.from.eq_ignore_ascii_case("cloud code"))
                .unwrap()
                .to,
            "Claude Code CLI"
        );

        let (exported, count) = serialize_export(FlowAssetKind::Dictionary, "csv", &store).unwrap();
        assert_eq!(
            count,
            store.words.words.len() + store.words.replacements.len()
        );
        let (rt_preview, _) =
            preview_import_bytes(FlowAssetKind::Dictionary, "rt.csv", &exported, &store).unwrap();
        assert_eq!(rt_preview.added, 0);
        assert_eq!(rt_preview.collisions, 0);
        assert_eq!(rt_preview.invalid, 0);

        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn snippets_support_raycast_and_wispr_aliases_and_exact_collision_skip_or_overwrite() {
        let (mut store, dir) = temp_store("snippets");
        store
            .set_snippets(vec![Snippet {
                id: "s1".into(),
                trigger: "minha assinatura".into(),
                text: "Abraços, Alex".into(),
                mode: SnippetMode::Exact,
                keyword: None,
                auto_expand: false,
            }])
            .unwrap();

        let raycast_json = r#"[
            { "name": "Signature", "keyword": "Minha Assinatura!", "text": "Atenciosamente,\nAlex", "mode": "exact" },
            { "name": "Booking", "keyword": "meu link", "text": "https://cal.example/r" },
            { "cue": "endereço", "expansion": "Rua Exemplo, 100" },
            { "keyword": "!!!", "text": "invalido" }
        ]"#
        .as_bytes();

        let (preview, pending) = preview_import_bytes(
            FlowAssetKind::Snippets,
            "raycast.json",
            raycast_json,
            &store,
        )
        .unwrap();
        assert_eq!(preview.added, 2);
        assert_eq!(preview.collisions, 1);
        assert_eq!(preview.invalid, 1);

        let skip_res = apply_import(&pending, ConflictResolution::Skip, &mut store).unwrap();
        assert_eq!(skip_res.added, 2);
        assert_eq!(skip_res.overwritten, 0);
        assert_eq!(store.snippets[0].text, "Abraços, Alex");
        assert!(text::validate_snippets(&store.snippets).is_ok());

        let overwrite_res =
            apply_import(&pending, ConflictResolution::Overwrite, &mut store).unwrap();
        assert_eq!(overwrite_res.overwritten, 1);
        assert_eq!(store.snippets[0].text, "Atenciosamente,\nAlex");
        assert!(text::validate_snippets(&store.snippets).is_ok());

        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn import_rejects_files_over_two_megabytes() {
        let (store, dir) = temp_store("limit");
        let big = vec![b'a'; (MAX_IMPORT_BYTES + 1) as usize];
        let err =
            preview_import_bytes(FlowAssetKind::Dictionary, "huge.csv", &big, &store).unwrap_err();
        assert!(err.contains("2 MB"));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn styles_csv_round_trip_and_collision_handling() {
        let (mut store, dir) = temp_store("styles");
        store
            .set_styles(vec![AppStyle {
                id: "slack".into(),
                name: "Slack".into(),
                style: Style::Natural,
            }])
            .unwrap();

        let csv = "id,name,style\nslack,Slack,polished\nnotion,Notion,verbatim\nbad,Bad,unknown\n";
        let (preview, pending) =
            preview_import_bytes(FlowAssetKind::Styles, "styles.csv", csv.as_bytes(), &store)
                .unwrap();
        assert_eq!(preview.added, 1);
        assert_eq!(preview.collisions, 1);
        assert_eq!(preview.invalid, 1);

        apply_import(&pending, ConflictResolution::Overwrite, &mut store).unwrap();
        assert_eq!(store.app_styles.len(), 2);
        assert_eq!(store.app_styles[0].style, Style::Polished);
        assert_eq!(store.app_styles[1].id, "notion");

        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn styles_json_bundles_custom_modes_and_restores_into_clean_store() {
        let (mut src, src_dir) = temp_store("styles-json-src");
        src.set_modes(vec![
            DictationMode {
                id: "formal".into(),
                name: "Email formal".into(),
                prompt: "Reescreva como e-mail formal.".into(),
                translate_to: None,
                shortcut: Some("Ctrl+Shift+E".into()),
            },
            DictationMode {
                id: "en".into(),
                name: "Traduzir para inglês".into(),
                prompt: "Tom natural.".into(),
                translate_to: Some("Inglês".into()),
                shortcut: None,
            },
        ])
        .unwrap();
        src.set_styles(vec![
            AppStyle {
                id: "outlook".into(),
                name: "Outlook".into(),
                style: Style::Custom("formal".into()),
            },
            AppStyle {
                id: "slack".into(),
                name: "Slack".into(),
                style: Style::Natural,
            },
        ])
        .unwrap();

        let (exported, count) = serialize_export(FlowAssetKind::Styles, "json", &src).unwrap();
        assert_eq!(count, 4);
        let parsed_val: Value = serde_json::from_slice(&exported).unwrap();
        assert!(parsed_val.get("styles").and_then(Value::as_array).is_some());
        assert!(parsed_val.get("modes").and_then(Value::as_array).is_some());

        // Import into a clean store (empty styles and modes).
        let (mut dst, dst_dir) = temp_store("styles-json-dst");
        dst.set_styles(Vec::new()).unwrap();
        dst.set_modes(Vec::new()).unwrap();

        let (preview, pending) =
            preview_import_bytes(FlowAssetKind::Styles, "estilos.json", &exported, &dst).unwrap();
        assert_eq!(preview.added, 4);
        assert_eq!(preview.modes_added, Some(2));
        assert_eq!(preview.styles_added, Some(2));
        assert_eq!(preview.collisions, 0);
        assert_eq!(preview.invalid, 0);

        let applied = apply_import(&pending, ConflictResolution::Skip, &mut dst).unwrap();
        assert_eq!(applied.added, 4);
        assert_eq!(applied.invalid, 0);
        assert_eq!(dst.modes.len(), 2);
        assert_eq!(dst.app_styles.len(), 2);
        assert_eq!(dst.app_styles[0].style, Style::Custom("formal".into()));

        // Re-importing with a modified mode checks Skip vs Overwrite.
        let modified = r#"{
            "modes": [
                { "id": "formal", "name": "Email formal", "prompt": "Novo prompt formal" }
            ],
            "styles": [
                { "id": "outlook", "name": "Outlook", "style": "mode:formal" }
            ]
        }"#;
        let (p2, pending2) = preview_import_bytes(
            FlowAssetKind::Styles,
            "estilos.json",
            modified.as_bytes(),
            &dst,
        )
        .unwrap();
        assert_eq!(p2.collisions, 1);
        assert_eq!(p2.duplicates, 1);
        apply_import(&pending2, ConflictResolution::Skip, &mut dst).unwrap();
        assert_eq!(dst.modes[0].prompt, "Reescreva como e-mail formal.");

        apply_import(&pending2, ConflictResolution::Overwrite, &mut dst).unwrap();
        assert_eq!(dst.modes[0].prompt, "Novo prompt formal");

        let _ = std::fs::remove_dir_all(src_dir);
        let _ = std::fs::remove_dir_all(dst_dir);
    }

    #[test]
    fn styles_import_preserves_legacy_json_array_and_rejects_dangling_mode_refs() {
        let (mut store, dir) = temp_store("styles-dangling");
        store.set_styles(Vec::new()).unwrap();
        store.set_modes(Vec::new()).unwrap();

        // Legacy JSON array with valid built-in + dangling mode ref.
        let legacy_json = r#"[
            { "id": "notion", "name": "Notion", "style": "natural" },
            { "id": "outlook", "name": "Outlook", "style": "mode:missing-id" }
        ]"#;
        let (preview, pending) = preview_import_bytes(
            FlowAssetKind::Styles,
            "legacy.json",
            legacy_json.as_bytes(),
            &store,
        )
        .unwrap();
        assert_eq!(preview.added, 1);
        assert_eq!(preview.invalid, 1);
        assert!(preview.modes_added.is_none());
        assert!(preview.issues.iter().any(|msg| msg.contains("missing-id")));

        let applied = apply_import(&pending, ConflictResolution::Skip, &mut store).unwrap();
        assert_eq!(applied.added, 1);
        assert_eq!(applied.invalid, 1);
        assert_eq!(store.app_styles.len(), 1);
        assert_eq!(store.app_styles[0].id, "notion");

        // CSV with unknown mode:<id> is flagged and never saved.
        let csv = "id,name,style\ncode,VS Code,verbatim\nmail,Mail,mode:ghost\n";
        let (csv_preview, csv_pending) =
            preview_import_bytes(FlowAssetKind::Styles, "styles.csv", csv.as_bytes(), &store)
                .unwrap();
        assert_eq!(csv_preview.added, 1);
        assert_eq!(csv_preview.invalid, 1);
        assert!(csv_preview.issues.iter().any(|msg| msg.contains("ghost")));
        apply_import(&csv_pending, ConflictResolution::Skip, &mut store).unwrap();
        assert!(store.app_styles.iter().all(|s| s.id != "mail"));

        // Direct apply_import defense-in-depth: if mode disappeared between preview and apply.
        let stale_pending = PendingImport {
            preview_id: "stale".into(),
            kind: FlowAssetKind::Styles,
            invalid: 0,
            parsed: ParsedAssets::Styles {
                styles: vec![AppStyle {
                    id: "slack".into(),
                    name: "Slack".into(),
                    style: Style::Custom("deleted-after-preview".into()),
                }],
                modes: Vec::new(),
            },
        };
        let stale_applied =
            apply_import(&stale_pending, ConflictResolution::Overwrite, &mut store).unwrap();
        assert_eq!(stale_applied.added, 0);
        assert_eq!(stale_applied.invalid, 1);
        assert!(store.app_styles.iter().all(|s| s.id != "slack"));

        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn styles_json_sanitizes_invalid_and_conflicting_mode_shortcuts_on_preview_and_apply() {
        let (mut store, dir) = temp_store("styles-shortcuts");
        store.set_styles(Vec::new()).unwrap();
        store
            .set_modes(vec![DictationMode {
                id: "existing".into(),
                name: "Existente".into(),
                prompt: "Prompt existente.".into(),
                translate_to: None,
                shortcut: Some("Ctrl+Shift+Y".into()),
            }])
            .unwrap();

        let json = r#"{
            "modes": [
                { "id": "bad", "name": "Invalido", "prompt": "P", "shortcut": "A" },
                { "id": "global", "name": "Global", "prompt": "P", "shortcut": "Ctrl+Alt+A" },
                { "id": "clash-existing", "name": "Choque existente", "prompt": "P", "shortcut": "ctrl+shift+y" },
                { "id": "ok1", "name": "Primeiro ok", "prompt": "P", "shortcut": "Ctrl+Shift+M" },
                { "id": "clash-file", "name": "Choque arquivo", "prompt": "P", "shortcut": "ctrl+shift+m" }
            ],
            "styles": []
        }"#;
        let bindings = crate::shortcuts::Bindings::new();
        let (preview, pending) = preview_import_bytes_with_shortcuts(
            FlowAssetKind::Styles,
            "modes.json",
            json.as_bytes(),
            &store,
            &bindings,
        )
        .unwrap();
        assert_eq!(preview.added, 5);
        assert_eq!(preview.invalid, 0);
        assert_eq!(preview.issues.len(), 4);
        assert!(preview.issues.iter().any(|s| s.contains("Invalido")));
        assert!(preview.issues.iter().any(|s| s.contains("Global")));
        assert!(preview
            .issues
            .iter()
            .any(|s| s.contains("Choque existente")));
        assert!(preview.issues.iter().any(|s| s.contains("Choque arquivo")));

        if let ParsedAssets::Styles { modes, .. } = &pending.parsed {
            let by_id = |id: &str| modes.iter().find(|m| m.id == id).unwrap();
            assert_eq!(by_id("bad").shortcut, None);
            assert_eq!(by_id("global").shortcut, None);
            assert_eq!(by_id("clash-existing").shortcut, None);
            assert_eq!(by_id("ok1").shortcut.as_deref(), Some("Ctrl+Shift+M"));
            assert_eq!(by_id("clash-file").shortcut, None);
        } else {
            panic!("esperado ParsedAssets::Styles");
        }

        // Revalidação direta na aplicação (mesmo se PendingImport carregar atalhos inválidos/conflitantes).
        let direct_pending = PendingImport {
            preview_id: "direct".into(),
            kind: FlowAssetKind::Styles,
            invalid: 0,
            parsed: ParsedAssets::Styles {
                styles: Vec::new(),
                modes: vec![
                    DictationMode {
                        id: "direct-bad".into(),
                        name: "Direto invalido".into(),
                        prompt: "P".into(),
                        translate_to: None,
                        shortcut: Some("Shift+B".into()),
                    },
                    DictationMode {
                        id: "direct-ok".into(),
                        name: "Direto ok".into(),
                        prompt: "P".into(),
                        translate_to: None,
                        shortcut: Some("Ctrl+Shift+U".into()),
                    },
                    DictationMode {
                        id: "direct-clash".into(),
                        name: "Direto choque".into(),
                        prompt: "P".into(),
                        translate_to: None,
                        shortcut: Some("ctrl+shift+u".into()),
                    },
                    DictationMode {
                        id: "direct-global".into(),
                        name: "Direto global".into(),
                        prompt: "P".into(),
                        translate_to: None,
                        shortcut: Some("Ctrl+Alt+K".into()),
                    },
                ],
            },
        };
        apply_import_with_shortcuts(
            &direct_pending,
            ConflictResolution::Skip,
            &mut store,
            &bindings,
        )
        .unwrap();
        assert_eq!(store.mode_by_id("direct-bad").unwrap().shortcut, None);
        assert_eq!(
            store.mode_by_id("direct-ok").unwrap().shortcut.as_deref(),
            Some("Ctrl+Shift+U")
        );
        assert_eq!(store.mode_by_id("direct-clash").unwrap().shortcut, None);
        assert_eq!(store.mode_by_id("direct-global").unwrap().shortcut, None);

        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn styles_apply_import_rolls_back_modes_when_set_styles_fails() {
        let (mut store, dir) = temp_store("styles-rollback");
        let initial_modes = vec![DictationMode {
            id: "orig".into(),
            name: "Original".into(),
            prompt: "Prompt original.".into(),
            translate_to: None,
            shortcut: Some("Ctrl+Shift+O".into()),
        }];
        store.set_modes(initial_modes.clone()).unwrap();
        store.set_styles(Vec::new()).unwrap();
        let modes_before = std::fs::read(dir.join("modes.json")).unwrap();

        let pending = PendingImport {
            preview_id: "rollback".into(),
            kind: FlowAssetKind::Styles,
            invalid: 0,
            parsed: ParsedAssets::Styles {
                styles: vec![AppStyle {
                    id: "notion".into(),
                    name: "Notion".into(),
                    style: Style::Custom("novo".into()),
                }],
                modes: vec![DictationMode {
                    id: "novo".into(),
                    name: "Novo".into(),
                    prompt: "Prompt novo.".into(),
                    translate_to: None,
                    shortcut: None,
                }],
            },
        };

        std::fs::create_dir(dir.join("styles.json.tmp")).unwrap();
        let err = apply_import(&pending, ConflictResolution::Skip, &mut store);
        assert!(err.is_err());
        assert_eq!(store.modes, initial_modes);
        assert_eq!(std::fs::read(dir.join("modes.json")).unwrap(), modes_before);
        assert!(store.app_styles.is_empty());

        let _ = std::fs::remove_dir(dir.join("styles.json.tmp"));
        let _ = std::fs::remove_dir_all(dir);
    }
}
