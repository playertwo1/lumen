//! Importação direta de arquivos Markdown (`.md`, `.markdown`) e texto (`.txt`)
//! para o Anotador. Toda leitura de disco, validação de tamanho/UTF-8 e parsing
//! de frontmatter YAML acontece aqui em Rust, nunca no WebView.

use std::collections::HashSet;
use std::path::{Path, PathBuf};

use serde::Serialize;

/// Limite máximo de tamanho por arquivo importado (2 MB), igual a `flow::transfer::MAX_IMPORT_BYTES`.
pub const MAX_IMPORT_BYTES: u64 = 2 * 1024 * 1024;

/// Lotes maiores que este limite não disparam resumo nem comentários automáticos de IA.
pub const AUTO_AI_MAX_BATCH: usize = 3;

const SUPPORTED_EXTENSIONS: &[&str] = &["md", "markdown", "txt"];

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedNoteInfo {
    pub id: String,
    pub title: String,
    pub file_name: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub tags: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkippedImportFile {
    pub file_name: String,
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NotesImportSummary {
    pub imported: Vec<ImportedNoteInfo>,
    pub skipped: Vec<SkippedImportFile>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedImportFile {
    pub file_name: String,
    pub file_stem: Option<String>,
    pub title: String,
    pub title_edited: bool,
    pub tags: Vec<String>,
    pub body: String,
    pub wikilinks: Vec<String>,
    pub start_ms: u64,
    pub start_local: String,
}

#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct FrontmatterData {
    pub title: Option<String>,
    pub tags: Vec<String>,
    pub date: Option<(u64, String)>,
}

/// Só dispara resumo e comentários automáticos em lotes pequenos (até 3 notas).
pub fn should_trigger_import_auto_ai(imported_count: usize) -> bool {
    imported_count > 0 && imported_count <= AUTO_AI_MAX_BATCH
}

pub fn display_file_name(path: &Path) -> String {
    path.file_name()
        .and_then(|s| s.to_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
        .unwrap_or_else(|| "arquivo".to_string())
}

pub fn is_supported_extension(path: &Path) -> bool {
    let Some(ext) = path.extension().and_then(|s| s.to_str()) else {
        return false;
    };
    let lower = ext.to_ascii_lowercase();
    SUPPORTED_EXTENSIONS.contains(&lower.as_str())
}

/// Lê, valida e analisa um arquivo local em disco.
pub fn read_and_parse_file(
    path: &Path,
    default_now_ms: u64,
    default_local_stamp: &str,
) -> Result<ParsedImportFile, SkippedImportFile> {
    let file_name = display_file_name(path);

    let meta = match std::fs::metadata(path) {
        Ok(m) => m,
        Err(_) => {
            return Err(SkippedImportFile {
                file_name,
                reason: "não foi possível ler o arquivo".to_string(),
            });
        }
    };

    if meta.is_dir() {
        return Err(SkippedImportFile {
            file_name,
            reason: "pastas não são suportadas".to_string(),
        });
    }

    if !is_supported_extension(path) {
        return Err(SkippedImportFile {
            file_name,
            reason: "formato não suportado".to_string(),
        });
    }

    if meta.len() == 0 {
        return Err(SkippedImportFile {
            file_name,
            reason: "arquivo vazio".to_string(),
        });
    }

    if meta.len() > MAX_IMPORT_BYTES {
        return Err(SkippedImportFile {
            file_name,
            reason: "arquivo maior que 2 MB".to_string(),
        });
    }

    let bytes = std::fs::read(path).map_err(|_| SkippedImportFile {
        file_name: file_name.clone(),
        reason: "não foi possível ler o arquivo".to_string(),
    })?;

    if bytes.is_empty() {
        return Err(SkippedImportFile {
            file_name,
            reason: "arquivo vazio".to_string(),
        });
    }

    if bytes.len() as u64 > MAX_IMPORT_BYTES {
        return Err(SkippedImportFile {
            file_name,
            reason: "arquivo maior que 2 MB".to_string(),
        });
    }

    if bytes.contains(&0) {
        return Err(SkippedImportFile {
            file_name,
            reason: "arquivo binário ou UTF-8 inválido".to_string(),
        });
    }

    let text = std::str::from_utf8(&bytes).map_err(|_| SkippedImportFile {
        file_name: file_name.clone(),
        reason: "arquivo binário ou UTF-8 inválido".to_string(),
    })?;

    parse_markdown_content(path, text, default_now_ms, default_local_stamp)
}

/// Analisa um lote de caminhos sem abortar arquivos válidos quando algum falha.
pub fn read_and_parse_batch(
    paths: &[PathBuf],
    default_now_ms: u64,
    default_local_stamp: &str,
) -> (Vec<ParsedImportFile>, Vec<SkippedImportFile>) {
    let mut parsed = Vec::new();
    let mut skipped = Vec::new();
    let mut seen: HashSet<PathBuf> = HashSet::new();

    for path in paths {
        if !seen.insert(path.clone()) {
            continue;
        }
        match read_and_parse_file(path, default_now_ms, default_local_stamp) {
            Ok(item) => parsed.push(item),
            Err(skip) => skipped.push(skip),
        }
    }

    (parsed, skipped)
}

/// Faz o parsing de conteúdo Markdown/texto já validado como UTF-8.
pub fn parse_markdown_content(
    path: &Path,
    raw: &str,
    default_now_ms: u64,
    default_local_stamp: &str,
) -> Result<ParsedImportFile, SkippedImportFile> {
    let file_name = display_file_name(path);
    let normalized = raw
        .strip_prefix('\u{feff}')
        .unwrap_or(raw)
        .replace("\r\n", "\n")
        .replace('\r', "\n");

    let (frontmatter, body_raw) = split_frontmatter(&normalized);
    let body = body_raw.trim().to_string();
    if body.is_empty() {
        return Err(SkippedImportFile {
            file_name,
            reason: "arquivo vazio".to_string(),
        });
    }

    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let (title, title_edited) = if let Some(fm_title) = frontmatter
        .title
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        (fm_title.to_string(), true)
    } else if let Some(h1) = extract_first_h1(&body) {
        (h1, false)
    } else if let Some(stem_title) = stem {
        (stem_title.to_string(), false)
    } else {
        ("Nota importada".to_string(), false)
    };

    let (start_ms, start_local) = frontmatter
        .date
        .unwrap_or_else(|| (default_now_ms, default_local_stamp.to_string()));

    let mut seen_links: HashSet<String> = HashSet::new();
    let mut wikilinks: Vec<String> = Vec::new();
    for token in super::wikilinks::extract_wikilinks(&body) {
        let key = super::wikilinks::normalize_wikilink_key(&token.target);
        if !key.is_empty() && seen_links.insert(key) {
            wikilinks.push(token.target);
        }
    }

    Ok(ParsedImportFile {
        file_name,
        file_stem: stem.map(ToString::to_string),
        title,
        title_edited,
        tags: frontmatter.tags,
        body,
        wikilinks,
        start_ms,
        start_local,
    })
}

fn split_frontmatter(text: &str) -> (FrontmatterData, &str) {
    let mut lines = text.split_inclusive('\n');
    let Some(first_line) = lines.next() else {
        return (FrontmatterData::default(), text);
    };
    if first_line.trim_end_matches('\n').trim() != "---" {
        return (FrontmatterData::default(), text);
    }

    let fm_start = first_line.len();
    let mut offset = fm_start;
    let mut fm_end: Option<usize> = None;
    let mut body_start: usize = text.len();

    for line in lines {
        let trimmed = line.trim_end_matches('\n').trim();
        if trimmed == "---" || trimmed == "..." {
            fm_end = Some(offset);
            body_start = offset + line.len();
            break;
        }
        offset += line.len();
    }

    let Some(end_idx) = fm_end else {
        return (FrontmatterData::default(), text);
    };

    let fm_block = &text[fm_start..end_idx];
    let body = &text[body_start..];
    (parse_frontmatter_block(fm_block), body)
}

fn parse_frontmatter_block(block: &str) -> FrontmatterData {
    let mut data = FrontmatterData::default();
    let mut in_tags_list = false;
    let mut date_candidate: Option<String> = None;
    let mut created_candidate: Option<String> = None;

    for raw_line in block.lines() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }

        if in_tags_list {
            if let Some(item) = trimmed.strip_prefix("- ") {
                push_clean_tag(&mut data.tags, item);
                continue;
            }
            if trimmed == "-" {
                continue;
            }
            if raw_line.starts_with(' ') || raw_line.starts_with('\t') {
                // Continuação indentada sem marcador de item: ignora sem fechar o bloco.
                continue;
            }
            in_tags_list = false;
        }

        let Some((raw_key, raw_val)) = raw_line.split_once(':') else {
            continue;
        };
        let key = raw_key.trim().to_ascii_lowercase();
        let val = raw_val.trim();

        match key.as_str() {
            "title" => {
                let cleaned = unquote_yaml_scalar(val);
                if !cleaned.is_empty() {
                    data.title = Some(cleaned);
                }
            }
            "tags" | "tag" => {
                if val.is_empty() {
                    in_tags_list = true;
                } else {
                    parse_inline_tags(val, &mut data.tags);
                }
            }
            "date" => {
                let cleaned = unquote_yaml_scalar(val);
                if !cleaned.is_empty() {
                    date_candidate = Some(cleaned);
                }
            }
            "created" => {
                let cleaned = unquote_yaml_scalar(val);
                if !cleaned.is_empty() {
                    created_candidate = Some(cleaned);
                }
            }
            _ => {}
        }
    }

    data.date = date_candidate
        .as_deref()
        .and_then(parse_frontmatter_date)
        .or_else(|| {
            created_candidate
                .as_deref()
                .and_then(parse_frontmatter_date)
        });

    data
}

fn unquote_yaml_scalar(value: &str) -> String {
    let trimmed = value.trim();
    if trimmed.len() >= 2 && trimmed.starts_with('"') && trimmed.ends_with('"') {
        let inner = &trimmed[1..trimmed.len() - 1];
        return inner
            .replace("\\\"", "\"")
            .replace("\\\\", "\\")
            .trim()
            .to_string();
    }
    if trimmed.len() >= 2 && trimmed.starts_with('\'') && trimmed.ends_with('\'') {
        let inner = &trimmed[1..trimmed.len() - 1];
        return inner.replace("''", "'").trim().to_string();
    }
    trimmed.to_string()
}

fn parse_inline_tags(raw: &str, out: &mut Vec<String>) {
    let trimmed = raw.trim();
    let inner = trimmed
        .strip_prefix('[')
        .and_then(|s| s.strip_suffix(']'))
        .unwrap_or(trimmed);
    for part in inner.split(',') {
        push_clean_tag(out, part);
    }
}

fn push_clean_tag(out: &mut Vec<String>, raw: &str) {
    let cleaned = unquote_yaml_scalar(raw);
    let tag = cleaned.trim().trim_start_matches('#').trim();
    if tag.is_empty() {
        return;
    }
    let key = tag.to_lowercase();
    if !out.iter().any(|existing| existing.to_lowercase() == key) {
        out.push(tag.to_string());
    }
}

fn extract_first_h1(body: &str) -> Option<String> {
    let mut in_code_fence = false;
    for line in body.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            in_code_fence = !in_code_fence;
            continue;
        }
        if in_code_fence {
            continue;
        }
        if let Some(rest) = trimmed.strip_prefix("# ") {
            let heading = rest.trim().trim_end_matches('#').trim();
            if !heading.is_empty() {
                return Some(heading.to_string());
            }
        }
    }
    None
}

/// Faz o parsing de datas ISO-8601 comuns em frontmatter YAML:
/// `YYYY-MM-DD`, `YYYY-MM-DD HH:MM`, `YYYY-MM-DDTHH:MM:SSZ`, `YYYY-MM-DDTHH:MM:SS-03:00`.
pub fn parse_frontmatter_date(raw: &str) -> Option<(u64, String)> {
    let s = raw.trim();
    if s.len() < 10 {
        return None;
    }
    let bytes = s.as_bytes();
    if bytes[4] != b'-' || bytes[7] != b'-' {
        return None;
    }
    let year: i64 = s[0..4].parse().ok()?;
    let month: u32 = s[5..7].parse().ok()?;
    let day: u32 = s[8..10].parse().ok()?;
    if !(1970..=9999).contains(&year) || !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    if day > days_in_month(year, month) {
        return None;
    }

    let mut hour: u32 = 0;
    let mut minute: u32 = 0;
    let mut second: u32 = 0;
    let mut tz_offset_secs: i64 = 0;

    let rest = s[10..].trim();
    if !rest.is_empty() {
        let time_part = rest
            .strip_prefix('T')
            .or_else(|| rest.strip_prefix('t'))
            .unwrap_or(rest)
            .trim();
        if time_part.len() < 5 || time_part.as_bytes()[2] != b':' {
            return None;
        }
        hour = time_part[0..2].parse().ok()?;
        minute = time_part[3..5].parse().ok()?;
        if hour > 23 || minute > 59 {
            return None;
        }
        let mut cursor = &time_part[5..];
        if let Some(after_colon) = cursor.strip_prefix(':') {
            if after_colon.len() < 2 {
                return None;
            }
            second = after_colon[0..2].parse().ok()?;
            if second > 59 {
                return None;
            }
            cursor = &after_colon[2..];
            if let Some(after_dot) = cursor.strip_prefix('.') {
                let frac_len = after_dot.bytes().take_while(|b| b.is_ascii_digit()).count();
                cursor = &after_dot[frac_len..];
            }
        }
        cursor = cursor.trim();
        if !cursor.is_empty() && cursor != "Z" && cursor != "z" {
            let sign: i64 = if let Some(after_sign) = cursor.strip_prefix('+') {
                cursor = after_sign;
                1
            } else {
                cursor = cursor.strip_prefix('-')?;
                -1
            };
            let (tz_h, tz_m): (i64, i64) = if cursor.len() == 5 && cursor.as_bytes()[2] == b':' {
                (cursor[0..2].parse().ok()?, cursor[3..5].parse().ok()?)
            } else if cursor.len() == 4 {
                (cursor[0..2].parse().ok()?, cursor[2..4].parse().ok()?)
            } else {
                return None;
            };
            if !(0..=23).contains(&tz_h) || !(0..=59).contains(&tz_m) {
                return None;
            }
            tz_offset_secs = sign * (tz_h * 3600 + tz_m * 60);
        }
    }

    let days = days_from_civil(year, month, day);
    let local_secs = days * 86_400 + hour as i64 * 3_600 + minute as i64 * 60 + second as i64;
    let utc_secs = local_secs - tz_offset_secs;
    if utc_secs < 0 {
        return None;
    }
    let ms = (utc_secs as u64).checked_mul(1_000)?;
    let local_stamp = format!("{year:04}-{month:02}-{day:02} {hour:02}:{minute:02}");
    Some((ms, local_stamp))
}

fn is_leap_year(year: i64) -> bool {
    (year % 4 == 0 && year % 100 != 0) || (year % 400 == 0)
}

fn days_in_month(year: i64, month: u32) -> u32 {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            if is_leap_year(year) {
                29
            } else {
                28
            }
        }
        _ => 0,
    }
}

/// Algoritmo de Howard Hinnant para converter data civil (YYYY-MM-DD) em dias desde 1970-01-01.
fn days_from_civil(year: i64, month: u32, day: u32) -> i64 {
    let y = year - if month <= 2 { 1 } else { 0 };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let m = month as i64;
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + day as i64 - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "lumen-notes-import-{name}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn parses_yaml_frontmatter_title_tags_and_date_without_delimiters() {
        let md = "\u{feff}---\r\ntitle: \"Arquitetura Q3\"\r\ntags: [arquitetura, #produto, Arquitetura]\r\ndate: 2026-07-15T14:32:00Z\r\n---\r\n\r\n# Visão Geral\r\n\r\nTexto limpo da nota.\r\n";
        let parsed =
            parse_markdown_content(Path::new("arquitetura-q3.md"), md, 1000, "2026-01-01 00:00")
                .unwrap();

        assert_eq!(parsed.title, "Arquitetura Q3");
        assert!(parsed.title_edited);
        assert_eq!(parsed.tags, vec!["arquitetura", "produto"]);
        assert_eq!(parsed.start_local, "2026-07-15 14:32");
        assert!(parsed.start_ms > 1_700_000_000_000);
        assert_eq!(parsed.body, "# Visão Geral\n\nTexto limpo da nota.");
        assert!(!parsed.body.contains("---"));
    }

    #[test]
    fn parses_yaml_block_tags_and_created_date_and_h1_fallback() {
        let md = "---\ncreated: 2026-08-02\ntags:\n  - pesquisa\n  - \"obsidian\"\n---\n\n# Notas de Pesquisa — Obsidian\n\nComparativo de vaults.\n";
        let parsed =
            parse_markdown_content(Path::new("vault.md"), md, 1000, "2026-01-01 00:00").unwrap();

        assert_eq!(parsed.title, "Notas de Pesquisa — Obsidian");
        assert!(!parsed.title_edited);
        assert_eq!(parsed.tags, vec!["pesquisa", "obsidian"]);
        assert_eq!(parsed.start_local, "2026-08-02 00:00");
        assert!(parsed.body.starts_with("# Notas de Pesquisa"));
    }

    #[test]
    fn falls_back_to_filename_stem_when_no_frontmatter_or_h1() {
        let txt = "Lista rápida de itens para revisar amanhã.\n- Item 1\n";
        let parsed = parse_markdown_content(
            Path::new("checklist-lancamento.txt"),
            txt,
            42_000,
            "2026-09-10 09:40",
        )
        .unwrap();

        assert_eq!(parsed.title, "checklist-lancamento");
        assert!(!parsed.title_edited);
        assert!(parsed.tags.is_empty());
        assert_eq!(parsed.start_ms, 42_000);
        assert_eq!(parsed.start_local, "2026-09-10 09:40");
    }

    #[test]
    fn skips_invalid_empty_binary_and_oversized_files_without_aborting_valid_ones() {
        let dir = temp_dir("mixed");
        let valid_md = dir.join("nota-valida.md");
        let valid_txt = dir.join("rascunho.txt");
        let png_file = dir.join("diagrama.png");
        let empty_file = dir.join("vazio.md");
        let binary_md = dir.join("corrompido.md");
        let huge_md = dir.join("gigante.md");
        let sub_dir = dir.join("pasta");

        std::fs::write(&valid_md, "# Nota válida\n\nConteúdo útil.").unwrap();
        std::fs::write(&valid_txt, "Texto simples em UTF-8.").unwrap();
        std::fs::write(&png_file, [0x89, b'P', b'N', b'G']).unwrap();
        std::fs::write(&empty_file, "   \n  ").unwrap();
        std::fs::write(&binary_md, [0xff, 0xfe, 0x00, 0x01]).unwrap();
        std::fs::write(&huge_md, vec![b'a'; (MAX_IMPORT_BYTES as usize) + 1]).unwrap();
        std::fs::create_dir_all(&sub_dir).unwrap();

        let (parsed, skipped) = read_and_parse_batch(
            &[
                valid_md.clone(),
                png_file.clone(),
                empty_file.clone(),
                binary_md.clone(),
                huge_md.clone(),
                sub_dir.clone(),
                valid_txt.clone(),
            ],
            123_456,
            "2026-10-01 10:00",
        );

        assert_eq!(parsed.len(), 2);
        assert_eq!(parsed[0].title, "Nota válida");
        assert_eq!(parsed[1].title, "rascunho");

        assert_eq!(skipped.len(), 5);
        assert_eq!(skipped[0].file_name, "diagrama.png");
        assert_eq!(skipped[0].reason, "formato não suportado");
        assert_eq!(skipped[1].file_name, "vazio.md");
        assert_eq!(skipped[1].reason, "arquivo vazio");
        assert_eq!(skipped[2].file_name, "corrompido.md");
        assert_eq!(skipped[2].reason, "arquivo binário ou UTF-8 inválido");
        assert_eq!(skipped[3].file_name, "gigante.md");
        assert_eq!(skipped[3].reason, "arquivo maior que 2 MB");
        assert_eq!(skipped[4].file_name, "pasta");
        assert_eq!(skipped[4].reason, "pastas não são suportadas");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn auto_ai_guard_disables_batch_flood_above_three_files() {
        assert!(!should_trigger_import_auto_ai(0));
        assert!(should_trigger_import_auto_ai(1));
        assert!(should_trigger_import_auto_ai(3));
        assert!(!should_trigger_import_auto_ai(4));
        assert!(!should_trigger_import_auto_ai(10));
    }

    #[test]
    fn parses_wikilinks_and_file_stem_while_skipping_code_blocks() {
        let raw = "\
---
title: Planejamento Q4
---
Conecta com [[Arquitetura Sync]] e [[Roadmap Mobile|Mobile]] e ignora `[[Inline]]`.

```md
[[Bloco de Codigo]]
```
Repete [[arquitetura sync]] sem duplicar.";
        let parsed = parse_markdown_content(
            Path::new("planejamento-q4.md"),
            raw,
            1000,
            "2026-12-28 14:30",
        )
        .expect("should parse markdown");
        assert_eq!(parsed.file_stem.as_deref(), Some("planejamento-q4"));
        assert_eq!(
            parsed.wikilinks,
            vec!["Arquitetura Sync".to_string(), "Roadmap Mobile".to_string()]
        );
    }
}
