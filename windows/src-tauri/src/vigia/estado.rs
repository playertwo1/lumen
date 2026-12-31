// O que o resumo e os vigias guardam (J9.1 a J9.4). **Só a escolha do dono, ids em hash, datas e
// números**: nenhum texto de conversa, de e-mail ou de tarefa. O alvo de um vigia (o id do cartão de
// uma conversa, um trecho de endereço, `dono/repositório`) é escolha do dono. O arquivo é
// `vigia/vigia.json` na pasta de configuração.

use std::path::PathBuf;

use serde::{Deserialize, Serialize};

pub const MIN_INTERVAL_MIN: i64 = 1;
pub const MAX_INTERVAL_MIN: i64 = 1440;
pub const MAX_VIGIAS: usize = 12;
pub const MAX_KEYWORDS: usize = 10;
pub const MIN_KEYWORD_CHARS: usize = 2;
pub const MAX_KEYWORD_CHARS: usize = 40;
pub const MAX_RADAR_TRECHO_CHARS: usize = 120;
pub const DEFAULT_COOLDOWN_MIN: i64 = 15;
/// Falhas seguidas que desligam um vigia (D10).
pub const MAX_FAILURES: u32 = 10;
pub(crate) const MAX_SEEN: usize = 60;
const MAX_PR_SEEN: usize = 200;
const HISTORY_PER_ID: usize = 30;
const HISTORY_TOTAL: usize = 300;
const MAX_BEFORE_TOLD: usize = 100;
const MAX_AFTER_TOLD: usize = 100;
const MAX_PENDING: usize = 60;
pub const DEFAULT_SUMMARY_HOUR: i64 = 8;
pub const DEFAULT_SUMMARY_MIN: i64 = 0;
/// Cota abaixo disto (saldo em %) acorda o vigia de cota.
pub const QUOTA_LOW_PCT: f64 = 20.0;

pub const MIN_MS: i64 = 60_000;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    /// Mensagem nova de uma pessoa (uma conversa da cópia cifrada).
    Message,
    /// Palavra-chave em um grupo do WhatsApp (cópia cifrada da J1, sem modelo).
    GroupKeyword,
    /// E-mail novo de um remetente (leitura do MailCraft).
    Mail,
    /// CI falhou num repositório (pelo `gh` do dono).
    Ci,
    /// Tarefa que vence hoje.
    TaskToday,
    /// Cota abaixo de 20 %.
    Quota,
    /// Mudança em fonte web autorizada ligada a um interesse do radar (AP02).
    Radar,
    /// Estado de PRs num repositório do GitHub (MC10, somente leitura).
    PrStatus,
}

impl Kind {
    pub fn default_interval_min(self) -> i64 {
        match self {
            Kind::Message | Kind::GroupKeyword | Kind::Mail => 5,
            Kind::Ci | Kind::PrStatus => 10,
            Kind::TaskToday => 30,
            Kind::Quota => 15,
            Kind::Radar => 30,
        }
    }

    /// Mensagem, grupo com palavra-chave, e-mail e estado de PR só marcam o que já existe na primeira leitura.
    pub fn seeds_first(self) -> bool {
        matches!(
            self,
            Kind::Message | Kind::GroupKeyword | Kind::Mail | Kind::PrStatus
        )
    }
}

/// Confere e normaliza o alvo de um vigia. O alvo vai a argumento de processo (`gh`) e a comparação
/// de texto, então só entra o que cabe no formato de cada tipo.
pub fn clean_target(kind: Kind, raw: &str) -> Result<String, &'static str> {
    let raw = raw.trim();
    match kind {
        Kind::TaskToday | Kind::Quota => Ok(String::new()),
        Kind::Message | Kind::GroupKeyword => {
            if raw.len() == 16
                && raw
                    .bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
            {
                Ok(raw.to_string())
            } else {
                Err("conversa inválida")
            }
        }
        Kind::Mail => {
            let lower = raw.to_lowercase();
            let ok = (3..=80).contains(&lower.chars().count())
                && lower
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || "@._+-".contains(c));
            if ok {
                Ok(lower)
            } else {
                Err("remetente inválido")
            }
        }
        Kind::Ci | Kind::PrStatus => {
            let mut parts = raw.split('/');
            let (Some(owner), Some(repo), None) = (parts.next(), parts.next(), parts.next()) else {
                return Err("repositório inválido");
            };
            let part_ok = |p: &str| {
                (1..=100).contains(&p.len())
                    && !p.starts_with('-')
                    && p != "."
                    && p != ".."
                    && p.bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
            };
            if part_ok(owner) && part_ok(repo) {
                Ok(raw.to_string())
            } else {
                Err("repositório inválido")
            }
        }
        Kind::Radar => {
            let (interest_id, url) = parse_radar_target(raw)?;
            Ok(format!("{interest_id}|{url}"))
        }
    }
}

/// Valida e normaliza a URL de uma fonte do radar (`http`/`https`, fora da rede local).
pub fn clean_radar_url(raw: &str) -> Result<String, &'static str> {
    let alvo = crate::prepared_actions::analisar_url(raw.trim())
        .map_err(|_| "endereço da fonte inválido")?;
    if crate::prepared_actions::e_rede_local(&alvo.host) {
        return Err("endereço local não permitido");
    }
    Ok(alvo.url)
}

/// Higieniza o trecho opcional do radar: remove caracteres de controle, colapsa espaços e limita a
/// `MAX_RADAR_TRECHO_CHARS` caracteres. Vazio vira `None`.
pub fn clean_radar_trecho(raw: Option<&str>) -> Option<String> {
    let raw = raw?;
    let sem_controle: String = raw
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    let limpo = sem_controle
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if limpo.is_empty() {
        return None;
    }
    let truncado: String = limpo.chars().take(MAX_RADAR_TRECHO_CHARS).collect();
    let final_s = truncado.trim_end().to_string();
    (!final_s.is_empty()).then_some(final_s)
}

/// Separa e valida o alvo de um vigia de radar no formato `<interesse_id>|<url>`.
/// Só aceita id opaco (`int-...`), endereço `http`/`https` válido e fora da rede local.
pub fn parse_radar_target(raw: &str) -> Result<(String, String), &'static str> {
    let raw = raw.trim();
    let Some((id_raw, url_raw)) = raw.split_once('|') else {
        return Err("alvo do radar inválido");
    };
    let id = id_raw.trim();
    let id_ok = id.starts_with("int-")
        && (5..=64).contains(&id.len())
        && id[4..]
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
    if !id_ok {
        return Err("interesse inválido");
    }
    let url = clean_radar_url(url_raw)?;
    Ok((id.to_string(), url))
}

/// Última referência boa de uma fonte do radar: apenas hash SHA-256 e timestamp (sem URL nem texto).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RadarRef {
    pub hash: String,
    pub lido_em_ms: i64,
}

pub fn clamp_interval(min: i64) -> i64 {
    min.clamp(MIN_INTERVAL_MIN, MAX_INTERVAL_MIN)
}

fn is_zero_i64(n: &i64) -> bool {
    *n == 0
}

/// Normaliza e valida até `MAX_KEYWORDS` palavras-chave (sem acento, minúsculas, sem duplicatas).
pub fn clean_keywords(raw: &[String]) -> Result<Vec<String>, &'static str> {
    let mut out = Vec::new();
    for item in raw {
        let folded = crate::text_fold::fold_pt_trimmed(item)
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        if folded.is_empty() {
            continue;
        }
        let len = folded.chars().count();
        if !(MIN_KEYWORD_CHARS..=MAX_KEYWORD_CHARS).contains(&len) {
            return Err("cada palavra-chave deve ter entre 2 e 40 caracteres");
        }
        if !out.contains(&folded) {
            out.push(folded);
        }
    }
    if out.is_empty() {
        return Err("informe ao menos uma palavra-chave");
    }
    if out.len() > MAX_KEYWORDS {
        return Err("limite de 10 palavras-chave");
    }
    Ok(out)
}

/// Tokeniza em palavras alfanuméricas sem acento e minúsculas.
fn tokenize_folded(text: &str) -> Vec<String> {
    crate::text_fold::fold_pt(text)
        .split(|c: char| !c.is_alphanumeric())
        .filter(|t| !t.is_empty())
        .map(str::to_string)
        .collect()
}

/// Verifica se o texto casa com alguma palavra-chave (palavra inteira, sem acento e sem maiúsculas).
/// Nunca devolve a palavra casada nem trecho da mensagem.
pub fn message_matches_keywords(text: &str, keywords: &[String]) -> bool {
    if text.trim().is_empty() || keywords.is_empty() {
        return false;
    }
    let msg_tokens = tokenize_folded(text);
    if msg_tokens.is_empty() {
        return false;
    }
    for kw in keywords {
        let kw_tokens = tokenize_folded(kw);
        if kw_tokens.is_empty() {
            continue;
        }
        if kw_tokens.len() == 1 {
            if msg_tokens.iter().any(|t| t == &kw_tokens[0]) {
                return true;
            }
        } else if msg_tokens
            .windows(kw_tokens.len())
            .any(|w| w.iter().zip(kw_tokens.iter()).all(|(a, b)| a == b))
        {
            return true;
        }
    }
    false
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Vigia {
    pub id: String,
    pub kind: Kind,
    pub target: String,
    pub interval_min: i64,
    pub enabled: bool,
    /// Falhas de leitura seguidas.
    pub failures: u32,
    /// Foi desligado pelas falhas (e não pelo dono).
    pub off_by_failures: bool,
    /// A próxima execução (ms); 0 quando ainda não rodou.
    pub next_ms: i64,
    /// A primeira leitura já marcou o que existia.
    pub seeded: bool,
    /// Chaves (hash) do que já avisou.
    pub seen: Vec<String>,
    /// Última referência boa do radar (só hash e timestamp; sem URL nem texto de página).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub radar_ref: Option<RadarRef>,
    /// Trecho literal opcional monitorado na página do radar (até 120 caracteres, sem controle).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub radar_trecho: Option<String>,
    /// Palavras-chave escolhidas pelo dono para `Kind::GroupKeyword` (normalizadas, até 10).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub keywords: Vec<String>,
    /// Quando verdadeiro em `Kind::GroupKeyword`, o aviso sai imediato pela dose (respeitando silêncio).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub urgent: bool,
    /// Espera mínima entre avisos do mesmo grupo em minutos (0 = usa `DEFAULT_COOLDOWN_MIN`).
    #[serde(default, skip_serializing_if = "is_zero_i64")]
    pub cooldown_min: i64,
    /// Horário do último aviso emitido (ms) para aplicar a espera por grupo.
    #[serde(default, skip_serializing_if = "is_zero_i64")]
    pub last_alert_ms: i64,
    /// Recuo exponencial (ms) usado apenas em `Kind::PrStatus`.
    #[serde(default, skip_serializing_if = "is_zero_i64")]
    pub backoff_until_ms: i64,
}

impl Default for Vigia {
    fn default() -> Self {
        Vigia {
            id: String::new(),
            kind: Kind::Quota,
            target: String::new(),
            interval_min: 15,
            enabled: false,
            failures: 0,
            off_by_failures: false,
            next_ms: 0,
            seeded: false,
            seen: Vec::new(),
            radar_ref: None,
            radar_trecho: None,
            keywords: Vec::new(),
            urgent: false,
            cooldown_min: 0,
            last_alert_ms: 0,
            backoff_until_ms: 0,
        }
    }
}

impl Vigia {
    pub fn interval_ms(&self) -> i64 {
        clamp_interval(self.interval_min) * MIN_MS
    }

    pub fn effective_cooldown_ms(&self) -> i64 {
        let mins = if self.cooldown_min > 0 {
            clamp_interval(self.cooldown_min)
        } else {
            DEFAULT_COOLDOWN_MIN
        };
        mins * MIN_MS
    }

    pub fn remember(&mut self, key: String) {
        if !self.seen.contains(&key) {
            self.seen.push(key);
        }
        if self.seen.len() > MAX_SEEN {
            let drop = self.seen.len() - MAX_SEEN;
            self.seen.drain(..drop);
        }
    }

    /// Guarda as chaves da leitura atual no fim da janela sem descartar nenhuma chave ativa.
    /// Quando o teto `MAX_SEEN` é atingido, descarta apenas chaves antigas (que não estão em `current`).
    pub fn reconcile_seen(&mut self, current: Vec<String>) {
        let mut deduped = Vec::with_capacity(current.len());
        for key in current {
            if !deduped.contains(&key) {
                deduped.push(key);
            }
        }
        self.seen.retain(|k| !deduped.contains(k));
        let keep_stale = MAX_SEEN.saturating_sub(deduped.len());
        if self.seen.len() > keep_stale {
            let drop = self.seen.len() - keep_stale;
            self.seen.drain(..drop);
        }
        self.seen.extend(deduped);
    }

    /// Guarda as chaves da leitura atual e esquece as de PRs que saíram dela. No teto, só descarta
    /// chaves antigas (outro commit): descartar uma atual repetiria o aviso.
    pub fn reconcile_pr_seen(&mut self, active_prefixes: &[String], atuais: Vec<String>) {
        self.seen
            .retain(|k| !k.starts_with("mc:") || active_prefixes.iter().any(|p| k.starts_with(p)));
        let mut sobra = (self.seen.len() + atuais.len()).saturating_sub(MAX_PR_SEEN);
        self.seen.retain(|k| {
            if atuais.contains(k) {
                return false;
            }
            let descarta = sobra > 0;
            sobra = sobra.saturating_sub(1);
            !descarta
        });
        self.seen.extend(atuais);
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Res {
    Ok,
    Alert,
    Failed,
    Skipped,
    Unknown,
    /// O resumo ou o aviso antes do compromisso saiu.
    Sent,
    /// O vigia foi desligado pelas falhas.
    Disabled,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Hist {
    /// O id do vigia, ou "resumo" / "antes".
    pub id: String,
    pub at_ms: i64,
    pub result: Res,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum What {
    Alert,
    Disabled,
    Summary,
    Before,
    After,
}

/// Algo que já é devido e espera a dose. Sem texto: só o que é e a quem se refere.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Pend {
    pub key: String,
    pub what: What,
    /// O vigia (alertas e desligados), ou a chave do evento (antes/depois do compromisso).
    pub who: String,
    pub at_ms: i64,
    /// O começo do compromisso em `Before`, ou o fim do compromisso em `After`.
    pub start_ms: i64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct State {
    pub summary_on: bool,
    pub summary_hour: i64,
    pub summary_min: i64,
    /// O último dia (`aaaa-mm-dd`) cujo resumo já foi para a fila.
    pub summary_day: String,
    pub before_on: bool,
    pub before_told: Vec<String>,
    pub after_on: bool,
    pub after_told: Vec<String>,
    pub vigias: Vec<Vigia>,
    pub history: Vec<Hist>,
    pub pending: Vec<Pend>,
    pub counter: u64,
    /// Pausa apenas a parte GitHub / quadro técnico do resumo (MC10); o resumo diário continua.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub mc_resumo_pausado: bool,
}

impl Default for State {
    fn default() -> Self {
        State {
            summary_on: false,
            summary_hour: DEFAULT_SUMMARY_HOUR,
            summary_min: DEFAULT_SUMMARY_MIN,
            summary_day: String::new(),
            before_on: false,
            before_told: Vec::new(),
            after_on: false,
            after_told: Vec::new(),
            vigias: Vec::new(),
            history: Vec::new(),
            pending: Vec::new(),
            counter: 0,
            mc_resumo_pausado: false,
        }
    }
}

impl State {
    /// Há algo ligado? Sem isto não existe agendador (D10).
    pub fn active(&self) -> bool {
        self.summary_on || self.before_on || self.after_on || self.vigias.iter().any(|v| v.enabled)
    }

    pub fn vigia_mut(&mut self, id: &str) -> Option<&mut Vigia> {
        self.vigias.iter_mut().find(|v| v.id == id)
    }

    pub fn next_key(&mut self, prefix: &str) -> String {
        self.counter += 1;
        format!("{prefix}-{}", self.counter)
    }

    pub fn note(&mut self, id: &str, at_ms: i64, result: Res) {
        self.history.push(Hist {
            id: id.to_string(),
            at_ms,
            result,
        });
        let own = self.history.iter().filter(|h| h.id == id).count();
        if own > HISTORY_PER_ID {
            if let Some(pos) = self.history.iter().position(|h| h.id == id) {
                self.history.remove(pos);
            }
        }
        if self.history.len() > HISTORY_TOTAL {
            let drop = self.history.len() - HISTORY_TOTAL;
            self.history.drain(..drop);
        }
    }

    pub fn push_pending(&mut self, what: What, who: &str, at_ms: i64, start_ms: i64) {
        let key = self.next_key(match what {
            What::Alert => "a",
            What::Disabled => "d",
            What::Summary => "s",
            What::Before => "b",
            What::After => "p",
        });
        self.pending.push(Pend {
            key,
            what,
            who: who.to_string(),
            at_ms,
            start_ms,
        });
        if self.pending.len() > MAX_PENDING {
            let drop = self.pending.len() - MAX_PENDING;
            self.pending.drain(..drop);
        }
    }

    pub fn told_before(&mut self, key: &str) {
        if !self.before_told.iter().any(|k| k == key) {
            self.before_told.push(key.to_string());
        }
        if self.before_told.len() > MAX_BEFORE_TOLD {
            let drop = self.before_told.len() - MAX_BEFORE_TOLD;
            self.before_told.drain(..drop);
        }
    }

    pub fn told_after(&mut self, key: &str) {
        if !self.after_told.iter().any(|k| k == key) {
            self.after_told.push(key.to_string());
        }
        if self.after_told.len() > MAX_AFTER_TOLD {
            let drop = self.after_told.len() - MAX_AFTER_TOLD;
            self.after_told.drain(..drop);
        }
    }
}

/// Monta e valida o alvo de um vigia de radar (`<interesse_id>|<url>`).
#[cfg(test)]
pub fn format_radar_target(interest_id: &str, url: &str) -> Result<String, &'static str> {
    clean_target(Kind::Radar, &format!("{interest_id}|{url}"))
}

pub fn dir() -> PathBuf {
    crate::platform::config_dir().join("vigia")
}

pub fn load_from(dir: &std::path::Path) -> State {
    let mut state: State = std::fs::read(dir.join("vigia.json"))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    for v in &mut state.vigias {
        v.radar_trecho = clean_radar_trecho(v.radar_trecho.as_deref());
    }
    state
}

/// Grava por um temporário e uma troca.
pub fn save_to(dir: &std::path::Path, state: &State) -> bool {
    serde_json::to_vec(state)
        .map_err(|e| e.to_string())
        .and_then(|bytes| crate::tasks::store::write_atomic(&dir.join("vigia.json"), &bytes))
        .is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn targets_are_checked_by_kind() {
        assert_eq!(
            clean_target(Kind::Ci, " dono/repo.x "),
            Ok("dono/repo.x".to_string())
        );
        assert!(clean_target(Kind::Ci, "dono/repo/x").is_err());
        assert!(clean_target(Kind::Ci, "--version/x").is_err());
        assert!(clean_target(Kind::Ci, "dono/..").is_err());
        assert!(clean_target(Kind::Ci, "dono/re po").is_err());
        assert_eq!(
            clean_target(Kind::Mail, "Ana@Exemplo.com"),
            Ok("ana@exemplo.com".to_string())
        );
        assert!(clean_target(Kind::Mail, "a b").is_err());
        assert!(clean_target(Kind::Mail, "ab").is_err());
        assert!(clean_target(Kind::Message, "0123456789abcdef").is_ok());
        assert!(clean_target(Kind::Message, "5500000000001@s.whatsapp.net").is_err());
        assert_eq!(clean_target(Kind::Quota, "qualquer"), Ok(String::new()));
        assert_eq!(
            clean_target(
                Kind::Radar,
                " int-0123456789abcdef | HTTPS://Exemplo.Test/notas "
            ),
            Ok("int-0123456789abcdef|https://exemplo.test/notas".to_string())
        );
        assert!(clean_target(Kind::Radar, "https://exemplo.test/notas").is_err());
        assert!(clean_target(Kind::Radar, "outro-1|https://exemplo.test/notas").is_err());
        assert!(clean_target(Kind::Radar, "int-1|http://127.0.0.1/painel").is_err());
        assert!(clean_target(Kind::Radar, "int-1|http://localhost:8080/a").is_err());
        assert!(clean_target(Kind::Radar, "int-1|javascript:alert(1)").is_err());
        assert_eq!(Kind::Radar.default_interval_min(), 30);
    }

    #[test]
    fn the_interval_is_at_least_one_minute() {
        assert_eq!(clamp_interval(0), 1);
        assert_eq!(clamp_interval(-5), 1);
        assert_eq!(clamp_interval(99_999), 1440);
        assert_eq!(
            Vigia {
                interval_min: 0,
                ..Vigia::default()
            }
            .interval_ms(),
            60_000
        );
    }

    #[test]
    fn the_history_keeps_only_ids_hours_and_results_and_is_capped() {
        let mut s = State::default();
        for i in 0..50 {
            s.note("vg-1", i, Res::Ok);
        }
        assert_eq!(
            s.history.iter().filter(|h| h.id == "vg-1").count(),
            HISTORY_PER_ID
        );
        assert_eq!(s.history.first().unwrap().at_ms, 20);
        let json = serde_json::to_string(&s.history).unwrap();
        assert!(
            json.contains("\"id\"") && json.contains("\"atMs\"") && json.contains("\"result\"")
        );
    }

    #[test]
    fn nothing_on_means_not_active() {
        let mut s = State::default();
        assert!(!s.active());
        s.vigias.push(Vigia {
            id: "vg-1".into(),
            enabled: false,
            ..Vigia::default()
        });
        assert!(!s.active());
        s.vigias[0].enabled = true;
        assert!(s.active());
    }

    #[test]
    fn the_file_round_trips_without_any_text() {
        let dir = std::env::temp_dir().join(format!("lumen-vigia-estado-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let mut s = State {
            summary_on: true,
            ..State::default()
        };
        s.vigias.push(Vigia {
            id: "vg-1".into(),
            kind: Kind::Ci,
            target: "dono/repo".into(),
            enabled: true,
            next_ms: 5,
            ..Vigia::default()
        });
        s.note("vg-1", 9, Res::Alert);
        assert!(save_to(&dir, &s));
        assert_eq!(load_from(&dir), s);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn after_on_activates_state_and_after_told_is_bounded() {
        let mut s = State::default();
        assert!(!s.active());
        s.after_on = true;
        assert!(s.active());
        for i in 0..120 {
            s.told_after(&format!("ev-{i}"));
        }
        assert_eq!(s.after_told.len(), MAX_AFTER_TOLD);
        assert_eq!(s.after_told.first().map(String::as_str), Some("ev-20"));
        assert_eq!(s.after_told.last().map(String::as_str), Some("ev-119"));
        // Duplicata não cresce a lista.
        s.told_after("ev-119");
        assert_eq!(s.after_told.len(), MAX_AFTER_TOLD);
    }

    #[test]
    fn group_keyword_validation_and_whole_word_matching() {
        assert_eq!(Kind::GroupKeyword.default_interval_min(), 5);
        assert!(Kind::GroupKeyword.seeds_first());
        assert!(clean_target(Kind::GroupKeyword, "0123456789abcdef").is_ok());
        assert!(clean_target(Kind::GroupKeyword, "120363000000@g.us").is_err());

        // Normalização, dedupe e limite de 10 palavras.
        let cleaned = clean_keywords(&[
            "  Reunião  ".into(),
            "reuniao".into(),
            "URGENTE".into(),
            "".into(),
            "  nota   fiscal ".into(),
        ])
        .unwrap();
        assert_eq!(cleaned, vec!["reuniao", "urgente", "nota fiscal"]);

        assert!(clean_keywords(&[]).is_err());
        assert!(clean_keywords(&["a".into()]).is_err());
        let too_many: Vec<String> = (1..=11).map(|i| format!("palavra{i}")).collect();
        assert!(clean_keywords(&too_many).is_err());

        // Casamento sem acento, sem maiúsculas e só palavra inteira.
        let kws = clean_keywords(&["mar".into(), "reunião".into(), "nota fiscal".into()]).unwrap();
        assert!(message_matches_keywords("REUNIAO às 14h!", &kws));
        assert!(message_matches_keywords(
            "Favor enviar a nota fiscal hoje.",
            &kws
        ));
        assert!(!message_matches_keywords(
            "Fui ao mercado comprar café.",
            &kws
        ));
        assert!(!message_matches_keywords("   ", &kws));
    }

    #[test]
    fn reconcile_seen_preserves_active_keys_dedupes_and_drops_stale_first() {
        // Caso 1: lote menor que MAX_SEEN preserva chaves antigas até o teto, deduplica e move ativas ao fim.
        let mut v = Vigia {
            seen: (0..50).map(|i| format!("old-{i}")).collect(),
            ..Vigia::default()
        };
        v.seen.push("act-1".into());
        v.reconcile_seen(vec![
            "act-1".into(),
            "act-2".into(),
            "act-1".into(),
            "act-3".into(),
        ]);
        assert_eq!(v.seen.len(), 53);
        assert_eq!(v.seen.first().map(String::as_str), Some("old-0"));
        assert_eq!(
            &v.seen[v.seen.len() - 3..],
            &[
                "act-1".to_string(),
                "act-2".to_string(),
                "act-3".to_string()
            ]
        );

        // Caso 2: chaves antigas presas no fim da janela (estado migrado do loop anterior) são descartadas primeiro.
        let mut upgraded = Vigia {
            seen: (0..30)
                .map(|i| format!("act-{i}"))
                .chain((0..30).map(|i| format!("stale-{i}")))
                .collect(),
            ..Vigia::default()
        };
        let full_active: Vec<String> = (0..MAX_SEEN).map(|i| format!("act-{i}")).collect();
        upgraded.reconcile_seen(full_active.clone());
        assert_eq!(upgraded.seen, full_active);

        // Caso 3: lote maior que MAX_SEEN retém todas as chaves ativas sem descartar nenhuma.
        let mut large = Vigia {
            seen: vec!["stale-a".into(), "stale-b".into(), "k-0".into()],
            ..Vigia::default()
        };
        let over_limit: Vec<String> = (0..MAX_SEEN + 15).map(|i| format!("k-{i}")).collect();
        large.reconcile_seen(over_limit.clone());
        assert_eq!(large.seen, over_limit);
    }

    #[test]
    fn radar_trecho_cleans_controls_limits_120_and_serde_defaults() {
        assert_eq!(clean_radar_trecho(None), None);
        assert_eq!(clean_radar_trecho(Some("")), None);
        assert_eq!(clean_radar_trecho(Some("  \t\n\x00  ")), None);
        assert_eq!(
            clean_radar_trecho(Some("  Versão\x07\n  atual:\t2.0  ")),
            Some("Versão atual: 2.0".to_string())
        );

        let longo = "a".repeat(150);
        let limpo = clean_radar_trecho(Some(&longo)).unwrap();
        assert_eq!(limpo.chars().count(), MAX_RADAR_TRECHO_CHARS);

        // JSON antigo sem `radarTrecho` desserializa como `None`.
        let antigo = r#"{"id":"vg-r","kind":"radar","target":"int-1|https://exemplo.test/a","intervalMin":30,"enabled":true}"#;
        let v_antigo: Vigia = serde_json::from_str(antigo).unwrap();
        assert_eq!(v_antigo.radar_trecho, None);

        // Campo `radarTrecho` vai ao JSON e volta com controles limpos na carga.
        let mut s = State::default();
        s.vigias.push(Vigia {
            id: "vg-r".into(),
            kind: Kind::Radar,
            target: "int-1|https://exemplo.test/a".into(),
            radar_trecho: Some("Notas de\nversão\x00".into()),
            ..Vigia::default()
        });
        let json = serde_json::to_string(&s).unwrap();
        assert!(json.contains("\"radarTrecho\""));
        let dir = std::env::temp_dir().join(format!("lumen-vigia-trecho-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        assert!(save_to(&dir, &s));
        let carregado = load_from(&dir);
        assert_eq!(
            carregado.vigias[0].radar_trecho.as_deref(),
            Some("Notas de versão")
        );
        let _ = std::fs::remove_dir_all(&dir);
    }
}
