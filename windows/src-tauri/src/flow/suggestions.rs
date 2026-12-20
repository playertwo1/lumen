//! Contratos e helpers backend de AV5 (assistente retomável de primeiro uso,
//! conflitos de atalho entre ditado/PC/web e predefinições de som) e AV6
//! (sugestões de dicionário fora do histórico com lista persistente de ignorados,
//! prévia multilinha de frases-atalho e fronteira de privacidade do histórico).
//!
//! Este módulo é puro/local: não faz telemetria, não altera o dicionário nem o
//! histórico silenciosamente e nunca expande comandos de PC a partir do dicionário.
#![allow(dead_code)]

use std::collections::{BTreeMap, HashSet};
use std::path::Path;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use unicode_normalization::UnicodeNormalization;

use super::store::Store;
use super::text::{self, Snippet, SnippetMode};

// ── AV5: Duração de tecla longa (500..=3000 ms) ──────────────────────────────

/// Limite mínimo da tecla longa em milissegundos (AV5.2).
pub const HOLD_DURATION_MIN_MS: u32 = 500;
/// Limite máximo da tecla longa em milissegundos (AV5.2).
pub const HOLD_DURATION_MAX_MS: u32 = 3000;
/// Duração padrão da tecla longa em milissegundos.
pub const HOLD_DURATION_DEFAULT_MS: u32 = 500;

/// Tempo de tecla longa validado no intervalo `500..=3000` ms conforme AV5.2.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(transparent)]
pub struct HoldDurationMs(u32);

impl Default for HoldDurationMs {
    fn default() -> Self {
        Self(HOLD_DURATION_DEFAULT_MS)
    }
}

impl HoldDurationMs {
    /// Valida estritamente o valor dentro de `500..=3000` ms.
    pub fn try_new(ms: u32) -> Result<Self, String> {
        if Self::is_valid(ms) {
            Ok(Self(ms))
        } else {
            Err(format!(
                "Duração da tecla longa ({ms} ms) fora da faixa permitida ({HOLD_DURATION_MIN_MS}..={HOLD_DURATION_MAX_MS} ms)."
            ))
        }
    }

    /// Ajusta qualquer valor para a faixa segura `500..=3000` ms.
    pub fn clamped(ms: u32) -> Self {
        Self(ms.clamp(HOLD_DURATION_MIN_MS, HOLD_DURATION_MAX_MS))
    }

    /// Indica se `ms` está dentro de `500..=3000` ms.
    pub fn is_valid(ms: u32) -> bool {
        (HOLD_DURATION_MIN_MS..=HOLD_DURATION_MAX_MS).contains(&ms)
    }

    /// Valor validado em milissegundos.
    pub fn get(self) -> u32 {
        self.0
    }

    /// Converte para `std::time::Duration`.
    pub fn as_duration(self) -> Duration {
        Duration::from_millis(u64::from(self.0))
    }
}

// ── AV5: Predefinições de som (Arara, Pixel, Suave, None) ────────────────────

/// Duração mínima segura (ms) para sinais sonoros de feedback.
pub const SOUND_DURATION_MIN_MS: u32 = 40;
/// Duração máxima segura (ms) para sinais sonoros de feedback.
pub const SOUND_DURATION_MAX_MS: u32 = 1500;
/// Volume mínimo seguro.
pub const SOUND_VOLUME_MIN: f32 = 0.0;
/// Volume máximo seguro.
pub const SOUND_VOLUME_MAX: f32 = 1.0;

/// Predefinição de som de feedback do ditado (AV5.2).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SoundPack {
    #[default]
    Arara,
    Pixel,
    Suave,
    #[serde(other)]
    None,
}

impl SoundPack {
    /// Duração recomendada (ms) para a predefinição escolhida.
    pub fn default_duration_ms(self) -> u32 {
        match self {
            Self::Arara => 180,
            Self::Pixel => 120,
            Self::Suave => 220,
            Self::None => 0,
        }
    }

    /// Volume recomendado (`0.0..=1.0`) para a predefinição escolhida.
    pub fn default_volume(self) -> f32 {
        match self {
            Self::Arara => 0.55,
            Self::Pixel => 0.45,
            Self::Suave => 0.35,
            Self::None => 0.0,
        }
    }

    /// Limita a duração de som à faixa segura `40..=1500` ms.
    pub fn clamp_duration_ms(ms: u32) -> u32 {
        ms.clamp(SOUND_DURATION_MIN_MS, SOUND_DURATION_MAX_MS)
    }

    /// Limita o volume à faixa segura `0.0..=1.0`, tratando `NaN` como `0.0`.
    pub fn clamp_volume(volume: f32) -> f32 {
        if volume.is_nan() {
            SOUND_VOLUME_MIN
        } else {
            volume.clamp(SOUND_VOLUME_MIN, SOUND_VOLUME_MAX)
        }
    }
}

/// Configuração de som com duração e volume já validados em faixa segura.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SoundPackConfig {
    pub pack: SoundPack,
    pub duration_ms: u32,
    pub volume: f32,
}

impl Default for SoundPackConfig {
    fn default() -> Self {
        Self::from_preset(SoundPack::Arara)
    }
}

impl SoundPackConfig {
    /// Cria a configuração com os valores padrão da predefinição.
    pub fn from_preset(pack: SoundPack) -> Self {
        Self {
            pack,
            duration_ms: pack.default_duration_ms(),
            volume: pack.default_volume(),
        }
    }

    /// Cria a configuração aplicando `clamp` de duração e volume na faixa segura.
    pub fn new(pack: SoundPack, duration_ms: u32, volume: f32) -> Self {
        if pack == SoundPack::None {
            return Self {
                pack,
                duration_ms: 0,
                volume: 0.0,
            };
        }
        Self {
            pack,
            duration_ms: SoundPack::clamp_duration_ms(duration_ms),
            volume: SoundPack::clamp_volume(volume),
        }
    }

    /// Retorna uma cópia normalizada dentro dos limites seguros.
    pub fn sanitized(self) -> Self {
        Self::new(self.pack, self.duration_ms, self.volume)
    }
}

// ── AV5: Assistente retomável de primeiro uso ─────────────────────────────────

/// Etapas do assistente de primeiro uso do ditado (AV5.1).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OnboardingStep {
    #[default]
    Model,
    Microphone,
    Shortcut,
    Rehearsal,
    Done,
}

impl OnboardingStep {
    /// Ordem fixa das etapas do assistente.
    pub const ORDER: [Self; 5] = [
        Self::Model,
        Self::Microphone,
        Self::Shortcut,
        Self::Rehearsal,
        Self::Done,
    ];

    /// Próxima etapa na sequência, ou `None` quando já estiver em `Done`.
    pub fn next(self) -> Option<Self> {
        match self {
            Self::Model => Some(Self::Microphone),
            Self::Microphone => Some(Self::Shortcut),
            Self::Shortcut => Some(Self::Rehearsal),
            Self::Rehearsal => Some(Self::Done),
            Self::Done => None,
        }
    }

    /// Etapa anterior na sequência, ou `None` em `Model`.
    pub fn prev(self) -> Option<Self> {
        match self {
            Self::Model => None,
            Self::Microphone => Some(Self::Model),
            Self::Shortcut => Some(Self::Microphone),
            Self::Rehearsal => Some(Self::Shortcut),
            Self::Done => Some(Self::Rehearsal),
        }
    }

    /// Índice baseado em zero na sequência do assistente.
    pub fn index(self) -> usize {
        match self {
            Self::Model => 0,
            Self::Microphone => 1,
            Self::Shortcut => 2,
            Self::Rehearsal => 3,
            Self::Done => 4,
        }
    }

    /// Indica se o assistente chegou ao fim.
    pub fn is_completed(self) -> bool {
        self == Self::Done
    }
}

/// Estado persistível e retomável do assistente de primeiro uso sem perda de ajustes.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct OnboardingProgress {
    pub current_step: OnboardingStep,
    pub completed_steps: Vec<OnboardingStep>,
    pub chosen_model: Option<String>,
    pub chosen_mic: Option<String>,
    pub boost_quiet: bool,
    pub chosen_shortcut: Option<Vec<String>>,
    pub hold_duration_ms: HoldDurationMs,
    pub sound_pack: SoundPackConfig,
    pub rehearsal_passed: bool,
    pub skipped: bool,
}

impl Default for OnboardingProgress {
    fn default() -> Self {
        Self {
            current_step: OnboardingStep::Model,
            completed_steps: Vec::new(),
            chosen_model: None,
            chosen_mic: None,
            boost_quiet: false,
            chosen_shortcut: None,
            hold_duration_ms: HoldDurationMs::default(),
            sound_pack: SoundPackConfig::default(),
            rehearsal_passed: false,
            skipped: false,
        }
    }
}

impl OnboardingProgress {
    /// Cria um novo progresso limpo na primeira etapa.
    pub fn new() -> Self {
        Self::default()
    }

    /// Marca a etapa atual como concluída (sem duplicar) e avança para `step`,
    /// preservando todas as configurações já escolhidas.
    pub fn advance_to(&mut self, step: OnboardingStep) {
        if self.current_step != OnboardingStep::Done
            && !self.completed_steps.contains(&self.current_step)
        {
            self.completed_steps.push(self.current_step);
        }
        self.current_step = step;
        if step == OnboardingStep::Done && !self.completed_steps.contains(&OnboardingStep::Done) {
            self.completed_steps.push(OnboardingStep::Done);
        }
    }

    /// Conclui a etapa atual e segue para a próxima etapa.
    pub fn complete_current_step(&mut self) -> OnboardingStep {
        let next = self.current_step.next().unwrap_or(OnboardingStep::Done);
        self.advance_to(next);
        next
    }

    /// Permite refazer o assistente a partir do início sem perder modelo,
    /// microfone, normalização, atalho, duração ou predefinição de som.
    pub fn restart_keeping_settings(&mut self) {
        self.current_step = OnboardingStep::Model;
        self.rehearsal_passed = false;
        self.skipped = false;
    }

    /// Etapa na qual o assistente deve retomar após interrupção ou reinício.
    pub fn resume_step(&self) -> OnboardingStep {
        self.current_step
    }

    /// Indica se existe um assistente em andamento pronto para ser retomado.
    pub fn is_resumable(&self) -> bool {
        !self.skipped && self.current_step != OnboardingStep::Done
    }

    /// Sanitiza campos numéricos e remove duplicidades de etapas concluídas.
    pub fn sanitized(mut self) -> Self {
        self.hold_duration_ms = HoldDurationMs::clamped(self.hold_duration_ms.get());
        self.sound_pack = self.sound_pack.sanitized();
        let mut deduped = Vec::with_capacity(self.completed_steps.len());
        for step in self.completed_steps {
            if !deduped.contains(&step) {
                deduped.push(step);
            }
        }
        self.completed_steps = deduped;
        self
    }

    /// Serializa o progresso em JSON formatado.
    pub fn to_json(&self) -> Result<String, serde_json::Error> {
        serde_json::to_string_pretty(&self.clone().sanitized())
    }

    /// Desserializa o progresso a partir de JSON e aplica sanitização de limites.
    pub fn from_json(raw: &str) -> Result<Self, serde_json::Error> {
        serde_json::from_str::<Self>(raw).map(Self::sanitized)
    }

    /// Desserializa com fallback seguro para `Default` em JSON inválido ou corrompido.
    pub fn from_json_or_default(raw: &str) -> Self {
        Self::from_json(raw).unwrap_or_default()
    }

    /// Grava atomicamente em disco (`*.tmp` seguido de rename).
    pub fn save_to(&self, path: &Path) -> Result<(), String> {
        if let Some(dir) = path.parent() {
            crate::platform::ensure_private_dir(dir).map_err(|e| e.to_string())?;
        }
        let json = self.to_json().map_err(|e| e.to_string())?;
        let tmp = path.with_extension("json.tmp");
        std::fs::write(&tmp, json.as_bytes()).map_err(|e| e.to_string())?;
        std::fs::rename(&tmp, path).map_err(|e| e.to_string())
    }

    /// Carrega do disco com fallback seguro caso o arquivo não exista ou esteja inválido.
    pub fn load_from(path: &Path) -> Self {
        std::fs::read_to_string(path)
            .ok()
            .map(|raw| Self::from_json_or_default(&raw))
            .unwrap_or_default()
    }
}

// ── AV5: Detecção de conflitos de atalho ─────────────────────────────────────

/// Papel do atalho global dentro do Lumen Voz & Automação.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ShortcutRole {
    Dictation,
    PcAgent,
    WebAgent,
    Cancel,
}

impl ShortcutRole {
    fn label_pt(self) -> &'static str {
        match self {
            Self::Dictation => "Ditado",
            Self::PcAgent => "Controle do PC",
            Self::WebAgent => "Navegação web",
            Self::Cancel => "Cancelar ditado",
        }
    }
}

/// Associação entre um papel de atalho e a lista de códigos de tecla/mouse.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShortcutBinding {
    pub role: ShortcutRole,
    pub keys: Vec<String>,
}

impl ShortcutBinding {
    /// Cria um vínculo normalizando espaços vazios nas pontas.
    pub fn new(role: ShortcutRole, keys: Vec<String>) -> Self {
        Self { role, keys }
    }
}

/// Descrição de uma colisão detectada entre dois atalhos ativos.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShortcutConflict {
    pub first: ShortcutRole,
    pub second: ShortcutRole,
    pub overlapping_keys: Vec<String>,
    pub message: String,
}

fn canonical_keys(keys: &[String]) -> Vec<(String, String)> {
    let mut out: Vec<(String, String)> = Vec::new();
    for raw in keys {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let lower = trimmed.to_ascii_lowercase();
        if !out.iter().any(|(k, _)| *k == lower) {
            out.push((lower, trimmed.to_string()));
        }
    }
    out
}

/// Detecta colisões entre os papéis `Dictation`, `PcAgent`, `WebAgent` e `Cancel`.
///
/// Dois atalhos ativos (com ao menos uma tecla) colidem quando possuem o mesmo
/// conjunto de teclas (independente de ordem ou maiúsculas) ou quando um deles é
/// subconjunto do outro (por exemplo, `ShiftRight` vs `ShiftRight`, `Escape` vs
/// `ControlLeft+Escape`, ou `Ctrl+Shift+Space` igual entre ditado e agente).
/// Combinações distintas que apenas compartilham um modificador (por exemplo,
/// `Ctrl+Shift+Space` vs `Ctrl+Alt+P`) não geram falso conflito.
pub fn detect_shortcut_conflicts(bindings: &[ShortcutBinding]) -> Vec<ShortcutConflict> {
    let normalized: Vec<(ShortcutRole, Vec<(String, String)>)> = bindings
        .iter()
        .map(|b| (b.role, canonical_keys(&b.keys)))
        .collect();

    let mut conflicts = Vec::new();
    for i in 0..normalized.len() {
        let (role_a, keys_a) = &normalized[i];
        if keys_a.is_empty() {
            continue;
        }
        for (role_b, keys_b) in normalized.iter().skip(i + 1) {
            if role_a == role_b || keys_b.is_empty() {
                continue;
            }
            let a_in_b = keys_a
                .iter()
                .all(|(ka, _)| keys_b.iter().any(|(kb, _)| ka == kb));
            let b_in_a = keys_b
                .iter()
                .all(|(kb, _)| keys_a.iter().any(|(ka, _)| ka == kb));
            if a_in_b || b_in_a {
                let overlapping_keys: Vec<String> = keys_a
                    .iter()
                    .filter(|(ka, _)| keys_b.iter().any(|(kb, _)| ka == kb))
                    .map(|(_, display)| display.clone())
                    .collect();
                let message = format!(
                    "Conflito entre {} e {} ({}).",
                    role_a.label_pt(),
                    role_b.label_pt(),
                    overlapping_keys.join(" + ")
                );
                conflicts.push(ShortcutConflict {
                    first: *role_a,
                    second: *role_b,
                    overlapping_keys,
                    message,
                });
            }
        }
    }
    conflicts
}

// ── AV6: Dobradura Unicode (caixa + acentos) e sugestões de dicionário ──────

fn is_combining_mark(c: char) -> bool {
    matches!(
        c as u32,
        0x0300..=0x036F
            | 0x1AB0..=0x1AFF
            | 0x1DC0..=0x1DFF
            | 0x20D0..=0x20FF
            | 0xFE20..=0xFE2F
    )
}

/// Normaliza um termo ignorando maiúsculas/minúsculas e acentuação (NFC/NFD).
pub fn fold_token(s: &str) -> String {
    s.trim()
        .nfd()
        .filter(|c| !is_combining_mark(*c))
        .flat_map(char::to_lowercase)
        .collect()
}

/// Motivo pelo qual um termo fora do dicionário foi sugerido ao usuário.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SuggestionReason {
    Acronym,
    CapitalizedName,
    FrequentUnknown,
}

/// Sugestão de adição ao dicionário. Nunca é aplicada automaticamente.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TermSuggestion {
    pub token: String,
    pub count: usize,
    pub reason: SuggestionReason,
}

#[derive(Default)]
struct TokenAggregate {
    total_count: usize,
    acronym_count: usize,
    mid_sentence_cap_count: usize,
    sentence_start_cap_count: usize,
    lowercase_count: usize,
    forms: BTreeMap<String, usize>,
}

fn is_sentence_terminator(c: char) -> bool {
    matches!(c, '.' | '!' | '?' | '\n' | '\r')
}

fn is_trailing_symbol_kept(c: char) -> bool {
    matches!(c, '+' | '#')
}

fn clean_chunk_token(chunk: &str) -> Option<String> {
    let nfc: String = chunk.nfc().collect();
    let chars: Vec<char> = nfc.chars().collect();
    if chars.is_empty() {
        return None;
    }
    let mut start = 0;
    while start < chars.len() {
        let c = chars[start];
        if c.is_alphanumeric()
            || (c == '@' && start + 1 < chars.len() && chars[start + 1].is_alphanumeric())
        {
            break;
        }
        start += 1;
    }
    let mut end = chars.len();
    while end > start {
        let c = chars[end - 1];
        if c.is_alphanumeric() || (is_trailing_symbol_kept(c) && end >= 2 && start + 1 < end) {
            break;
        }
        end -= 1;
    }
    if start >= end {
        return None;
    }
    let token: String = chars[start..end].iter().collect();
    let has_alpha = token.chars().any(char::is_alphabetic);
    if !has_alpha {
        return None;
    }
    Some(token)
}

fn is_acronym_form(token: &str) -> bool {
    let alpha: Vec<char> = token.chars().filter(|c| c.is_alphabetic()).collect();
    let total_chars = token.chars().count();
    if alpha.is_empty() || total_chars < 2 || total_chars > 16 {
        return false;
    }
    let all_alpha_upper = alpha.iter().all(|c| c.is_uppercase());
    if !all_alpha_upper {
        return false;
    }
    alpha.len() >= 2
        || token
            .chars()
            .any(|c| c.is_ascii_digit() || matches!(c, '+' | '#'))
}

fn is_capitalized_name_form(token: &str) -> bool {
    let mut alpha = token.chars().filter(|c| c.is_alphabetic());
    let Some(first) = alpha.next() else {
        return false;
    };
    let rest: Vec<char> = alpha.collect();
    !rest.is_empty() && first.is_uppercase() && rest.iter().any(|c| c.is_lowercase())
}

fn is_common_stopword(folded: &str) -> bool {
    matches!(
        folded,
        "a" | "ao"
            | "aos"
            | "as"
            | "ate"
            | "com"
            | "como"
            | "da"
            | "das"
            | "de"
            | "dela"
            | "dele"
            | "do"
            | "dos"
            | "e"
            | "ela"
            | "ele"
            | "eles"
            | "elas"
            | "em"
            | "entre"
            | "era"
            | "essa"
            | "esse"
            | "esta"
            | "este"
            | "eu"
            | "foi"
            | "fui"
            | "hoje"
            | "isso"
            | "isto"
            | "ja"
            | "mas"
            | "me"
            | "meu"
            | "minha"
            | "muito"
            | "na"
            | "nao"
            | "nas"
            | "nem"
            | "no"
            | "nos"
            | "nossa"
            | "nosso"
            | "num"
            | "numa"
            | "o"
            | "os"
            | "ou"
            | "para"
            | "pela"
            | "pelo"
            | "por"
            | "pra"
            | "pro"
            | "qual"
            | "quando"
            | "que"
            | "quem"
            | "se"
            | "sem"
            | "ser"
            | "seu"
            | "sua"
            | "sao"
            | "so"
            | "tambem"
            | "tem"
            | "ter"
            | "teu"
            | "tua"
            | "um"
            | "uma"
            | "umas"
            | "uns"
            | "vai"
            | "voce"
            | "voces"
            | "and"
            | "are"
            | "for"
            | "from"
            | "have"
            | "not"
            | "that"
            | "the"
            | "this"
            | "with"
            | "you"
    )
}

fn best_display_form(forms: &BTreeMap<String, usize>, reason: SuggestionReason) -> String {
    forms
        .iter()
        .max_by(|(form_a, count_a), (form_b, count_b)| {
            let bonus = |form: &str| match reason {
                SuggestionReason::Acronym => usize::from(is_acronym_form(form)),
                SuggestionReason::CapitalizedName => usize::from(is_capitalized_name_form(form)),
                SuggestionReason::FrequentUnknown => 0,
            };
            count_a
                .cmp(count_b)
                .then_with(|| bonus(form_a).cmp(&bonus(form_b)))
                .then_with(|| form_b.cmp(form_a))
        })
        .map(|(form, _)| form.clone())
        .unwrap_or_default()
}

/// Sugere siglas, nomes próprios e termos frequentes ausentes do dicionário e da lista de ignorados.
///
/// - Compara termos com `existing_words` e `ignored_tokens` de modo insensível a caixa e acentos.
/// - Nunca realiza autoaprendizado silencioso: retorna apenas sugestões explícitas para revisão.
pub fn suggest_terms(
    history_texts: &[&str],
    existing_words: &[String],
    ignored_tokens: &[String],
    min_count: usize,
) -> Vec<TermSuggestion> {
    let threshold = min_count.max(1);
    let known: HashSet<String> = existing_words
        .iter()
        .map(|w| fold_token(w))
        .filter(|w| !w.is_empty())
        .collect();
    let ignored: HashSet<String> = ignored_tokens
        .iter()
        .map(|w| fold_token(w))
        .filter(|w| !w.is_empty())
        .collect();

    let mut stats: BTreeMap<String, TokenAggregate> = BTreeMap::new();

    for text in history_texts {
        let mut at_sentence_start = true;
        for raw_chunk in text.split_whitespace() {
            if let Some(token) = clean_chunk_token(raw_chunk) {
                let folded = fold_token(&token);
                if !folded.is_empty() && !known.contains(&folded) && !ignored.contains(&folded) {
                    let entry = stats.entry(folded).or_default();
                    entry.total_count += 1;
                    *entry.forms.entry(token.clone()).or_insert(0) += 1;

                    if is_acronym_form(&token) {
                        entry.acronym_count += 1;
                    } else if is_capitalized_name_form(&token) {
                        if at_sentence_start {
                            entry.sentence_start_cap_count += 1;
                        } else {
                            entry.mid_sentence_cap_count += 1;
                        }
                    } else if token.chars().all(|c| !c.is_uppercase()) {
                        entry.lowercase_count += 1;
                    }
                }
            }
            at_sentence_start = raw_chunk
                .chars()
                .rev()
                .find(|c| !matches!(c, '"' | '\'' | '”' | '’' | ')' | ']' | '}'))
                .is_some_and(is_sentence_terminator);
        }
    }

    let mut out = Vec::new();
    for (folded, agg) in stats {
        if agg.total_count < threshold {
            continue;
        }
        let reason = if agg.acronym_count > 0 && agg.acronym_count * 2 >= agg.total_count {
            Some(SuggestionReason::Acronym)
        } else if (agg.mid_sentence_cap_count > 0
            && agg.mid_sentence_cap_count >= agg.lowercase_count)
            || (agg.sentence_start_cap_count >= 2
                && agg.lowercase_count == 0
                && !is_common_stopword(&folded))
        {
            Some(SuggestionReason::CapitalizedName)
        } else if folded.chars().count() >= 3 && !is_common_stopword(&folded) {
            Some(SuggestionReason::FrequentUnknown)
        } else {
            None
        };

        if let Some(reason) = reason {
            let token = best_display_form(&agg.forms, reason);
            if !token.is_empty() {
                out.push(TermSuggestion {
                    token,
                    count: agg.total_count,
                    reason,
                });
            }
        }
    }

    out.sort_by(|a, b| {
        b.count
            .cmp(&a.count)
            .then_with(|| a.reason.cmp(&b.reason))
            .then_with(|| fold_token(&a.token).cmp(&fold_token(&b.token)))
    });
    out
}

// ── AV6: Lista persistente de termos ignorados ───────────────────────────────

/// Lista persistente de termos explicitamente ignorados pelo usuário (AV6.2).
/// Comparação case- e accent-insensitive para evitar sugerir variações ignoradas.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct IgnoreList {
    pub tokens: Vec<String>,
}

impl IgnoreList {
    /// Cria uma lista vazia.
    pub fn new() -> Self {
        Self::default()
    }

    /// Ignora um termo; retorna `true` se ele foi adicionado agora.
    pub fn ignore(&mut self, token: &str) -> bool {
        let trimmed: String = token.trim().nfc().collect();
        let key = fold_token(&trimmed);
        if key.is_empty() || self.is_ignored(&trimmed) {
            return false;
        }
        self.tokens.push(trimmed);
        true
    }

    /// Remove um termo da lista de ignorados; retorna `true` se existia.
    pub fn unignore(&mut self, token: &str) -> bool {
        let key = fold_token(token);
        if key.is_empty() {
            return false;
        }
        let before = self.tokens.len();
        self.tokens.retain(|item| fold_token(item) != key);
        self.tokens.len() != before
    }

    /// Verifica se o termo já está ignorado (ignorando caixa e acentos).
    pub fn is_ignored(&self, token: &str) -> bool {
        let key = fold_token(token);
        if key.is_empty() {
            return false;
        }
        self.tokens.iter().any(|item| fold_token(item) == key)
    }

    /// Retorna os termos armazenados.
    pub fn tokens(&self) -> &[String] {
        &self.tokens
    }

    /// Quantidade de termos ignorados.
    pub fn len(&self) -> usize {
        self.tokens.len()
    }

    /// Indica se a lista está vazia.
    pub fn is_empty(&self) -> bool {
        self.tokens.is_empty()
    }

    /// Serializa a lista para JSON persistente.
    pub fn to_json(&self) -> Result<String, serde_json::Error> {
        serde_json::to_string_pretty(self)
    }

    /// Desserializa a lista a partir de JSON removendo vazios e duplicados.
    pub fn from_json(raw: &str) -> Result<Self, serde_json::Error> {
        let parsed: Self = serde_json::from_str(raw)?;
        let mut clean = Self::new();
        for token in parsed.tokens {
            clean.ignore(&token);
        }
        Ok(clean)
    }

    /// Desserializa com fallback seguro para lista vazia se o JSON estiver inválido.
    pub fn from_json_or_default(raw: &str) -> Self {
        Self::from_json(raw).unwrap_or_default()
    }

    /// Grava atomicamente a lista em disco para sobreviver ao reinício do aplicativo.
    pub fn save_to(&self, path: &Path) -> Result<(), String> {
        if let Some(dir) = path.parent() {
            crate::platform::ensure_private_dir(dir).map_err(|e| e.to_string())?;
        }
        let json = self.to_json().map_err(|e| e.to_string())?;
        let tmp = path.with_extension("json.tmp");
        std::fs::write(&tmp, json.as_bytes()).map_err(|e| e.to_string())?;
        std::fs::rename(&tmp, path).map_err(|e| e.to_string())
    }

    /// Carrega a lista do disco após reinício (retorna vazia se não existir).
    pub fn load_from(path: &Path) -> Self {
        std::fs::read_to_string(path)
            .ok()
            .map(|raw| Self::from_json_or_default(&raw))
            .unwrap_or_default()
    }
}

// ── AV6: Prévia de frases-atalho multilinhas e proteção de comandos de PC ────

/// Resultado da simulação de expansão de uma frase-atalho (AV6.2 / AV6.3).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnippetPreview {
    pub expanded: bool,
    pub exact_match: bool,
    pub multiline: bool,
    pub line_count: usize,
    pub output: String,
    pub trigger_valid: bool,
}

/// Indica se o papel de voz permite aplicar dicionário e frases-atalho.
/// Comandos de PC e de navegação web nunca expandem a partir do dicionário (AV6.3).
pub const fn allows_dictionary_expansion(role: ShortcutRole) -> bool {
    matches!(role, ShortcutRole::Dictation)
}

/// Simula a expansão de uma frase-atalho reaproveitando exatamente `text::prepare`
/// e `text::finish`, preservando corpos multilinhas e limites de palavra.
pub fn preview_snippet_expansion(
    trigger: &str,
    body: &str,
    sample_sentence: &str,
    exact_only: bool,
) -> SnippetPreview {
    let trigger_valid = !text::exact_key(trigger).is_empty();
    let line_count = if body.is_empty() {
        0
    } else {
        body.split('\n').count()
    };
    let multiline = body.contains('\n');

    if !trigger_valid || body.is_empty() {
        return SnippetPreview {
            expanded: false,
            exact_match: false,
            multiline,
            line_count,
            output: sample_sentence.nfc().collect(),
            trigger_valid,
        };
    }

    let snippet = Snippet {
        id: "preview".into(),
        trigger: trigger.to_string(),
        text: body.to_string(),
        mode: if exact_only {
            SnippetMode::Exact
        } else {
            SnippetMode::Inside
        },
    };
    let prepared = text::prepare(sample_sentence, &[], &[], &[snippet]);
    let expanded = !prepared.snippets.is_empty();
    let output = text::finish(&prepared.text, &prepared.snippets);

    SnippetPreview {
        expanded,
        exact_match: prepared.exact,
        multiline,
        line_count,
        output,
        trigger_valid,
    }
}

/// Simula expansão respeitando o papel da captura: fora de `ShortcutRole::Dictation`
/// (por exemplo `PcAgent` ou `WebAgent`), nenhuma expansão é aplicada.
pub fn preview_snippet_for_role(
    trigger: &str,
    body: &str,
    sample_sentence: &str,
    exact_only: bool,
    role: ShortcutRole,
) -> SnippetPreview {
    if !allows_dictionary_expansion(role) {
        let line_count = if body.is_empty() {
            0
        } else {
            body.split('\n').count()
        };
        return SnippetPreview {
            expanded: false,
            exact_match: false,
            multiline: body.contains('\n'),
            line_count,
            output: sample_sentence.nfc().collect(),
            trigger_valid: !text::exact_key(trigger).is_empty(),
        };
    }
    preview_snippet_expansion(trigger, body, sample_sentence, exact_only)
}

// ── AV6: Privacidade do histórico e separação do registro de ferramentas ──────

/// Modo de retenção do histórico de ditados (`keep_days = 0` equivale a `MemoryOnly`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "mode", content = "days", rename_all = "snake_case")]
pub enum HistoryPrivacyMode {
    KeepDays(i64),
    MemoryOnly,
}

impl Default for HistoryPrivacyMode {
    fn default() -> Self {
        Self::KeepDays(30)
    }
}

impl HistoryPrivacyMode {
    /// Converte o inteiro `Prefs::keep_days` (`0` = memória apenas, `< 0` = para sempre).
    pub fn from_keep_days(keep_days: i64) -> Self {
        if keep_days == 0 {
            Self::MemoryOnly
        } else if keep_days < 0 {
            Self::KeepDays(-1)
        } else {
            Self::KeepDays(keep_days)
        }
    }

    /// Converte de volta para `Prefs::keep_days`.
    pub fn to_keep_days(self) -> i64 {
        match self {
            Self::MemoryOnly => 0,
            Self::KeepDays(days) => {
                if days == 0 {
                    0
                } else if days < 0 {
                    -1
                } else {
                    days
                }
            }
        }
    }

    /// Indica se os ditados são gravados em disco.
    pub fn persists_to_disk(self) -> bool {
        matches!(self, Self::KeepDays(days) if days != 0)
    }
}

/// Garante que o arquivo do histórico de ditados (`Flow/history.json`) é
/// fisicamente separado do registro de auditoria de ferramentas (`mochi-audit.json`)
/// e que falas ditadas nunca entram no registro de ferramentas.
pub fn is_action_log_separate() -> bool {
    let flow_history = Store::folder().join("history.json");
    let tool_audit = crate::mochi::audit::default_audit_path();
    flow_history != tool_audit
        && flow_history.parent() != Some(tool_audit.as_path())
        && Store::folder() != tool_audit
}

/// Indica se o fluxo associado ao papel escreve no registro de ferramentas do agente.
/// Falas de `Dictation` nunca entram no registro de ferramentas.
pub const fn dictation_writes_to_action_log(role: ShortcutRole) -> bool {
    matches!(role, ShortcutRole::PcAgent | ShortcutRole::WebAgent)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_path(name: &str) -> std::path::PathBuf {
        std::env::temp_dir().join(format!(
            "lumen-flow-suggestions-{name}-{}-{}",
            std::process::id(),
            super::super::text::new_id()
        ))
    }

    #[test]
    fn onboarding_resumes_and_restarts_without_losing_settings() {
        assert_eq!(OnboardingStep::ORDER.len(), 5);
        assert_eq!(OnboardingStep::Model.index(), 0);
        assert_eq!(OnboardingStep::Done.index(), 4);
        assert_eq!(OnboardingStep::Done.prev(), Some(OnboardingStep::Rehearsal));
        assert!(OnboardingStep::Done.is_completed());
        assert!(!OnboardingStep::Model.is_completed());

        let mut progress = OnboardingProgress::new();
        assert_eq!(progress.resume_step(), OnboardingStep::Model);
        assert!(progress.is_resumable());

        progress.chosen_model = Some("arara_pt_br".into());
        assert_eq!(progress.complete_current_step(), OnboardingStep::Microphone);

        progress.chosen_mic = Some("Microfone USB".into());
        progress.boost_quiet = true;
        assert_eq!(progress.complete_current_step(), OnboardingStep::Shortcut);

        progress.chosen_shortcut = Some(vec![
            "ControlLeft".into(),
            "ShiftLeft".into(),
            "Space".into(),
        ]);
        progress.hold_duration_ms = HoldDurationMs::try_new(900).unwrap();
        progress.sound_pack = SoundPackConfig::new(SoundPack::Pixel, 140, 0.6);

        let serialized = progress.to_json().unwrap();
        let resumed = OnboardingProgress::from_json(&serialized).unwrap();
        assert_eq!(resumed.resume_step(), OnboardingStep::Shortcut);
        assert!(resumed.is_resumable());
        assert_eq!(
            resumed.completed_steps,
            vec![OnboardingStep::Model, OnboardingStep::Microphone]
        );
        assert_eq!(resumed.chosen_model.as_deref(), Some("arara_pt_br"));
        assert_eq!(resumed.chosen_mic.as_deref(), Some("Microfone USB"));
        assert!(resumed.boost_quiet);
        assert_eq!(
            resumed.chosen_shortcut,
            Some(vec![
                "ControlLeft".into(),
                "ShiftLeft".into(),
                "Space".into(),
            ])
        );
        assert_eq!(resumed.hold_duration_ms.get(), 900);
        assert_eq!(resumed.sound_pack.pack, SoundPack::Pixel);
        assert_eq!(resumed.sound_pack.duration_ms, 140);
        assert!((resumed.sound_pack.volume - 0.6).abs() < 1e-6);

        let mut restarted = resumed.clone();
        restarted.complete_current_step();
        restarted.rehearsal_passed = true;
        restarted.complete_current_step();
        assert_eq!(restarted.current_step, OnboardingStep::Done);
        assert!(!restarted.is_resumable());

        restarted.restart_keeping_settings();
        assert_eq!(restarted.current_step, OnboardingStep::Model);
        assert!(!restarted.rehearsal_passed);
        assert_eq!(restarted.chosen_model.as_deref(), Some("arara_pt_br"));
        assert_eq!(restarted.chosen_mic.as_deref(), Some("Microfone USB"));
        assert!(restarted.boost_quiet);
        assert_eq!(restarted.hold_duration_ms.get(), 900);
        assert_eq!(restarted.sound_pack.pack, SoundPack::Pixel);

        let dir = temp_path("onboarding");
        let file = dir.join("onboarding.json");
        restarted.save_to(&file).unwrap();
        let loaded = OnboardingProgress::load_from(&file);
        assert_eq!(loaded, restarted);
        assert_eq!(
            OnboardingProgress::from_json_or_default("not-valid-json"),
            OnboardingProgress::default()
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn hold_duration_is_validated_between_500_and_3000_ms() {
        assert!(HoldDurationMs::try_new(499).is_err());
        assert!(HoldDurationMs::try_new(3001).is_err());
        assert!(HoldDurationMs::try_new(0).is_err());

        let min = HoldDurationMs::try_new(500).unwrap();
        let mid = HoldDurationMs::try_new(1250).unwrap();
        let max = HoldDurationMs::try_new(3000).unwrap();
        assert_eq!(min.get(), 500);
        assert_eq!(mid.as_duration(), Duration::from_millis(1250));
        assert_eq!(max.get(), 3000);

        assert_eq!(HoldDurationMs::clamped(100).get(), 500);
        assert_eq!(HoldDurationMs::clamped(9000).get(), 3000);
    }

    #[test]
    fn sound_pack_clamps_duration_and_volume_into_safe_range() {
        let arara = SoundPackConfig::new(SoundPack::Arara, 10, 2.5);
        assert_eq!(arara.duration_ms, SOUND_DURATION_MIN_MS);
        assert_eq!(arara.volume, SOUND_VOLUME_MAX);

        let suave = SoundPackConfig::new(SoundPack::Suave, 99_999, f32::NAN);
        assert_eq!(suave.duration_ms, SOUND_DURATION_MAX_MS);
        assert_eq!(suave.volume, SOUND_VOLUME_MIN);

        let none = SoundPackConfig::new(SoundPack::None, 300, 0.8);
        assert_eq!(none.duration_ms, 0);
        assert_eq!(none.volume, 0.0);
    }

    #[test]
    fn detect_shortcut_conflicts_catches_dictation_pc_web_and_cancel_collisions() {
        let bindings = vec![
            ShortcutBinding::new(
                ShortcutRole::Dictation,
                vec!["ControlLeft".into(), "ShiftLeft".into(), "Space".into()],
            ),
            ShortcutBinding::new(
                ShortcutRole::PcAgent,
                vec!["space".into(), "shiftleft".into(), "controlleft".into()],
            ),
            ShortcutBinding::new(ShortcutRole::WebAgent, vec!["ShiftLeft".into()]),
            ShortcutBinding::new(ShortcutRole::Cancel, vec!["Escape".into()]),
        ];

        let conflicts = detect_shortcut_conflicts(&bindings);
        assert_eq!(conflicts.len(), 3);
        assert!(conflicts
            .iter()
            .any(|c| { c.first == ShortcutRole::Dictation && c.second == ShortcutRole::PcAgent }));
        assert!(conflicts
            .iter()
            .any(|c| { c.first == ShortcutRole::Dictation && c.second == ShortcutRole::WebAgent }));
        assert!(conflicts
            .iter()
            .any(|c| { c.first == ShortcutRole::PcAgent && c.second == ShortcutRole::WebAgent }));

        let cancel_collision = vec![
            ShortcutBinding::new(
                ShortcutRole::Dictation,
                vec!["ControlLeft".into(), "F8".into()],
            ),
            ShortcutBinding::new(ShortcutRole::Cancel, vec!["F8".into()]),
        ];
        let cancel_conflicts = detect_shortcut_conflicts(&cancel_collision);
        assert_eq!(cancel_conflicts.len(), 1);
        assert_eq!(cancel_conflicts[0].first, ShortcutRole::Dictation);
        assert_eq!(cancel_conflicts[0].second, ShortcutRole::Cancel);

        let distinct = vec![
            ShortcutBinding::new(
                ShortcutRole::Dictation,
                vec!["ControlLeft".into(), "ShiftLeft".into(), "Space".into()],
            ),
            ShortcutBinding::new(
                ShortcutRole::PcAgent,
                vec!["ControlLeft".into(), "AltLeft".into(), "KeyP".into()],
            ),
            ShortcutBinding::new(ShortcutRole::WebAgent, vec![]),
            ShortcutBinding::new(ShortcutRole::Cancel, vec!["Escape".into()]),
        ];
        assert!(detect_shortcut_conflicts(&distinct).is_empty());
    }

    #[test]
    fn suggest_terms_detects_acronyms_and_names_respecting_dictionary_and_ignored() {
        let history = [
            "Precisamos revisar a LGPD com Mariana e Supabase.",
            "A LGPD mudou o fluxo de Mariana e Ação.",
            "Também usamos kubernetes e kubernetes no ambiente de API.",
            "Outra chamada da API com Aca\u{0303}o e lumen.",
            "Mais uma vez Lúmen e ac\u{0327}a\u{0303}o.",
        ];
        let existing_words = vec!["Supabase".to_string(), "Lumen".to_string()];
        let ignored_tokens = vec!["ação".to_string()];

        let suggestions = suggest_terms(&history, &existing_words, &ignored_tokens, 2);

        assert!(suggestions
            .iter()
            .any(|s| s.token == "LGPD" && s.count == 2 && s.reason == SuggestionReason::Acronym));
        assert!(suggestions
            .iter()
            .any(|s| s.token == "API" && s.count == 2 && s.reason == SuggestionReason::Acronym));
        assert!(suggestions.iter().any(|s| {
            s.token == "Mariana" && s.count == 2 && s.reason == SuggestionReason::CapitalizedName
        }));
        assert!(suggestions.iter().any(|s| {
            s.token == "kubernetes" && s.count == 2 && s.reason == SuggestionReason::FrequentUnknown
        }));

        // Dictionary and ignored terms are excluded case- and accent-insensitively.
        assert!(!suggestions
            .iter()
            .any(|s| fold_token(&s.token) == "supabase"));
        assert!(!suggestions.iter().any(|s| fold_token(&s.token) == "lumen"));
        assert!(!suggestions.iter().any(|s| fold_token(&s.token) == "acao"));

        // Never auto-learns into existing_words.
        assert_eq!(existing_words.len(), 2);
    }

    #[test]
    fn ignore_list_persists_across_json_and_disk_restarts() {
        let dir = temp_path("ignore");
        let file = dir.join("ignored.json");

        let mut list = IgnoreList::new();
        assert!(list.is_empty());
        assert!(list.ignore("LGPD"));
        assert!(!list.ignore("lgpd"));
        assert!(list.ignore("Ação"));
        assert_eq!(list.len(), 2);
        assert_eq!(list.tokens(), &["LGPD".to_string(), "Ação".to_string()]);
        assert!(list.is_ignored("acao"));
        assert!(list.is_ignored("LGPD"));

        list.save_to(&file).unwrap();
        let reloaded = IgnoreList::load_from(&file);
        assert!(reloaded.is_ignored("lgpd"));
        assert!(reloaded.is_ignored("Aca\u{0303}o"));

        let mut mutable = reloaded;
        assert!(mutable.unignore("AÇÃO"));
        assert!(!mutable.is_ignored("ação"));
        assert!(mutable.is_ignored("LGPD"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn preview_snippet_expansion_supports_multiline_word_boundaries_and_blocks_pc_commands() {
        let body = "Atenciosamente,\nEquipe Lumen\nContato direto";
        let preview = preview_snippet_expansion(
            "minha assinatura",
            body,
            "Segue relatório, minha assinatura.",
            false,
        );
        assert!(preview.expanded);
        assert!(!preview.exact_match);
        assert!(preview.multiline);
        assert_eq!(preview.line_count, 3);
        assert_eq!(
            preview.output,
            "Segue relatório, Atenciosamente,\nEquipe Lumen\nContato direto."
        );

        // Word boundary check: "art" must never expand inside "partir".
        let boundary = preview_snippet_expansion("art", "ARTIGO", "Vamos partir agora", false);
        assert!(!boundary.expanded);
        assert_eq!(boundary.output, "Vamos partir agora");

        // Exact mode only expands when the whole utterance is the trigger.
        let exact_miss =
            preview_snippet_expansion("minha assinatura", body, "Enviar minha assinatura", true);
        assert!(!exact_miss.expanded);
        assert!(!exact_miss.exact_match);

        let exact_hit =
            preview_snippet_expansion("minha assinatura", body, "Minha assinatura!", true);
        assert!(exact_hit.expanded);
        assert!(exact_hit.exact_match);
        assert_eq!(exact_hit.output, body);

        // PC commands must never expand from dictionary/snippets.
        assert!(!allows_dictionary_expansion(ShortcutRole::PcAgent));
        assert!(allows_dictionary_expansion(ShortcutRole::Dictation));
        let pc_preview = preview_snippet_for_role(
            "minha assinatura",
            body,
            "minha assinatura",
            false,
            ShortcutRole::PcAgent,
        );
        assert!(!pc_preview.expanded);
        assert_eq!(pc_preview.output, "minha assinatura");
    }

    #[test]
    fn history_privacy_mode_treats_keep_days_zero_as_memory_only_and_separates_action_log() {
        let memory = HistoryPrivacyMode::from_keep_days(0);
        assert_eq!(memory, HistoryPrivacyMode::MemoryOnly);
        assert_eq!(memory.to_keep_days(), 0);
        assert!(!memory.persists_to_disk());

        let thirty = HistoryPrivacyMode::from_keep_days(30);
        assert_eq!(thirty, HistoryPrivacyMode::KeepDays(30));
        assert_eq!(thirty.to_keep_days(), 30);
        assert!(thirty.persists_to_disk());

        let forever = HistoryPrivacyMode::from_keep_days(-1);
        assert_eq!(forever, HistoryPrivacyMode::KeepDays(-1));
        assert!(forever.persists_to_disk());

        assert!(is_action_log_separate());
        assert!(!dictation_writes_to_action_log(ShortcutRole::Dictation));
        assert!(dictation_writes_to_action_log(ShortcutRole::PcAgent));
        assert!(dictation_writes_to_action_log(ShortcutRole::WebAgent));
    }
}
