// A extração de data e hora de um texto (J4.2, J4.6): por regra, sem modelo, sem rede. Recebe o texto
// de uma mensagem, de um assunto de e-mail ou de uma frase do Anotador e devolve o que ele diz de
// data, hora e fuso, cada um como `Clear` (claro, pode vir preenchido), `Ambiguous` (o texto fala
// de algo, mas não dá para ter certeza: o dono preenche) ou `Absent` (não fala).
//
// O que conta como claro (a regra que a D32 pede: "data ambígua nunca é gravada"):
// - Data: `dd/mm`, `dd/mm/aaaa`, `aaaa-mm-dd`, "3 de dezembro", "dia 3 [de mês]", "hoje", "amanhã",
//   "depois de amanhã". "dia 3" sem mês vale para a próxima vez que o dia 3 chega (hoje, com "dia N"
//   do próprio dia, é ambíguo). Data que já passou é ambígua (nunca se adivinha o ano seguinte).
// - Dia da semana ("terça"): claro só **com uma hora no mesmo texto** ("reunião terça 15h" → a
//   próxima terça) ou com a semana dita ("semana que vem", "próxima semana"); "sexta" sozinha, sem
//   hora e sem semana, é ambígua. "Terça que vem" é claro só quando a terça já passou nesta semana
//   (então só pode ser a da semana seguinte); antes disso pode ser esta ou a outra: ambígua. O mesmo
//   dia da semana de hoje ("terça" numa terça) também é ambíguo.
// - Hora: `15h`, `15h30`, `15:30`, `às 15`, "3 da tarde", "3pm", "meio-dia", "meia-noite". Hora de 1 a
//   7 sem "da manhã/tarde/noite" ou am/pm é ambígua (3h ou 15h?); 8 a 12 e 13 a 23 valem como estão.
//   Só o período ("de tarde") sem número é ambíguo. Duas datas ou duas horas diferentes no mesmo texto
//   ("terça ou quarta", "14h ou 16h") são ambíguas; "das 14h às 15h" é uma faixa (início e fim).
//   Hora que já passou hoje é ambígua (não se grava no passado).
// - Fuso: `UTC`, `GMT±N`, `BRT`/"de Brasília", `EST/EDT`, `PST/PDT`, `CET/CEST`. Sem fuso dito, vale o do dono.
//
// Privacidade (D2, D24): o texto só passa por aqui na memória; nada dele é registrado. O título
// sugerido sai das palavras do próprio texto e vai só para o cartão do Hub.

use crate::tasks::model::{
    civil_from_days, days_from_civil, days_in_month, local_parts_at, utc_ms_from_local,
    weekday_from_days,
};

pub type Ymd = (i64, i64, i64);
pub type Hm = (i64, i64);

/// No máximo tantos caracteres de um texto são lidos.
pub const MAX_TEXT: usize = 2000;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Field<T> {
    Clear(T),
    /// O texto fala disso, mas não dá para ter certeza; o motivo é um código curto, nunca texto do dono.
    Ambiguous(&'static str),
    Absent,
}

impl<T> Field<T> {
    pub fn clear(&self) -> Option<&T> {
        match self {
            Field::Clear(v) => Some(v),
            _ => None,
        }
    }
    pub fn is_absent(&self) -> bool {
        matches!(self, Field::Absent)
    }
}

/// O fuso dito no texto: `name` serve a `effective_offset_minutes` ("UTC", "America/Sao_Paulo" ou
/// "+01:00"); `label` é o que se mostra ao dono.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Zone {
    pub name: String,
    pub label: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Extraction {
    pub date: Field<Ymd>,
    pub time: Field<Hm>,
    /// O fim, quando o texto dá uma faixa ("das 14h às 15h").
    pub end_time: Option<Hm>,
    pub zone: Option<Zone>,
    /// O texto fala de um compromisso (reunião, consulta, almoço…).
    pub intent: bool,
    /// Um título sugerido, das palavras do próprio texto; o dono edita.
    pub title: String,
}

impl Extraction {
    /// Data e hora claras: o cartão vem preenchido.
    pub fn complete(&self) -> bool {
        self.date.clear().is_some() && self.time.clear().is_some()
    }
}

#[derive(Clone, Copy)]
pub struct Ctx<'a> {
    pub now_ms: i64,
    /// O fuso do dono: "hoje", "amanhã" e os dias da semana contam nele.
    pub zone: &'a str,
}

// ── Texto → pedaços ───────────────────────────────────────────────────────────

#[derive(Clone, Debug, PartialEq)]
enum Tok {
    Num(u32, usize),
    Word(String),
    Sym(char),
}

fn fold_char(c: char) -> Option<char> {
    let lower = c.to_lowercase().next().unwrap_or(c);
    Some(match lower {
        'á' | 'à' | 'â' | 'ã' | 'ä' => 'a',
        'é' | 'è' | 'ê' | 'ë' => 'e',
        'í' | 'ì' | 'î' | 'ï' => 'i',
        'ó' | 'ò' | 'ô' | 'õ' | 'ö' => 'o',
        'ú' | 'ù' | 'û' | 'ü' => 'u',
        'ç' => 'c',
        c if c.is_ascii() => c,
        _ => return None,
    })
}

/// Minúsculas e sem acento.
fn fold(word: &str) -> String {
    word.chars().filter_map(fold_char).collect()
}

fn tokenize(text: &str) -> Vec<Tok> {
    let mut out: Vec<Tok> = Vec::new();
    let chars: Vec<char> = text.chars().take(MAX_TEXT).collect();
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if c.is_ascii_digit() {
            let start = i;
            while i < chars.len() && chars[i].is_ascii_digit() {
                i += 1;
            }
            let digits: String = chars[start..i].iter().collect();
            if digits.len() <= 6 {
                if let Ok(n) = digits.parse::<u32>() {
                    out.push(Tok::Num(n, digits.len()));
                }
            }
        } else if c.is_alphabetic() {
            let start = i;
            while i < chars.len() && chars[i].is_alphabetic() {
                i += 1;
            }
            let word: String = chars[start..i].iter().collect();
            let folded = fold(&word);
            if !folded.is_empty() {
                out.push(Tok::Word(folded));
            }
        } else {
            if !c.is_whitespace() {
                out.push(Tok::Sym(c));
            }
            i += 1;
        }
    }
    out
}

fn word(toks: &[Tok], i: usize) -> Option<&str> {
    match toks.get(i) {
        Some(Tok::Word(w)) => Some(w.as_str()),
        _ => None,
    }
}

fn is_word(toks: &[Tok], i: usize, want: &str) -> bool {
    word(toks, i) == Some(want)
}

fn num(toks: &[Tok], i: usize) -> Option<(u32, usize)> {
    match toks.get(i) {
        Some(Tok::Num(n, d)) => Some((*n, *d)),
        _ => None,
    }
}

fn is_sym(toks: &[Tok], i: usize, c: char) -> bool {
    matches!(toks.get(i), Some(Tok::Sym(s)) if *s == c)
}

// ── Datas ─────────────────────────────────────────────────────────────────────

const MONTHS: [(&str, i64); 12] = [
    ("janeiro", 1),
    ("fevereiro", 2),
    ("marco", 3),
    ("abril", 4),
    ("maio", 5),
    ("junho", 6),
    ("julho", 7),
    ("agosto", 8),
    ("setembro", 9),
    ("outubro", 10),
    ("novembro", 11),
    ("dezembro", 12),
];

fn month_of(w: &str) -> Option<i64> {
    MONTHS.iter().find(|(name, _)| *name == w).map(|(_, m)| *m)
}

fn weekday_of(w: &str) -> Option<u8> {
    Some(match w {
        "segunda" => 1,
        "terca" => 2,
        "quarta" => 3,
        "quinta" => 4,
        "sexta" => 5,
        "sabado" => 6,
        "domingo" => 7,
        _ => return None,
    })
}

#[derive(Clone, Debug, PartialEq)]
enum DateCand {
    /// Dia, mês e ano (se dito).
    Ymd {
        y: Option<i64>,
        m: i64,
        d: i64,
    },
    DayOfMonth(i64),
    /// Hoje (0), amanhã (1), depois de amanhã (2).
    Rel(i64),
    Weekday {
        wd: u8,
        qualified: bool,
    },
}

fn year_from(n: u32, digits: usize) -> Option<i64> {
    match digits {
        4 if (2000..=2200).contains(&n) => Some(n as i64),
        2 => Some(2000 + n as i64),
        _ => None,
    }
}

/// Uma data que começa em `i`, e quantos pedaços ela usa.
fn date_at(toks: &[Tok], i: usize) -> Option<(DateCand, usize)> {
    // aaaa-mm-dd
    if let (Some((y, 4)), true, Some((m, _)), true, Some((d, _))) = (
        num(toks, i),
        is_sym(toks, i + 1, '-'),
        num(toks, i + 2),
        is_sym(toks, i + 3, '-'),
        num(toks, i + 4),
    ) {
        return Some((
            DateCand::Ymd {
                y: Some(y as i64),
                m: m as i64,
                d: d as i64,
            },
            5,
        ));
    }
    // "dia 3", "dia 3 de dezembro"; "dia 10/12" fica para a regra de dd/mm.
    if is_word(toks, i, "dia") {
        if let Some((d, digits)) = num(toks, i + 1) {
            if digits <= 2 && !is_sym(toks, i + 2, '/') {
                if is_word(toks, i + 2, "de") {
                    if let Some(m) = word(toks, i + 3).and_then(month_of) {
                        return Some((
                            DateCand::Ymd {
                                y: None,
                                m,
                                d: d as i64,
                            },
                            4,
                        ));
                    }
                }
                return Some((DateCand::DayOfMonth(d as i64), 2));
            }
        }
    }
    // dd/mm[/aaaa]
    if let (Some((d, dd)), true, Some((m, md))) =
        (num(toks, i), is_sym(toks, i + 1, '/'), num(toks, i + 2))
    {
        if dd <= 2 && md <= 2 {
            if is_sym(toks, i + 3, '/') {
                if let Some(y) = num(toks, i + 4).and_then(|(y, yd)| year_from(y, yd)) {
                    return Some((
                        DateCand::Ymd {
                            y: Some(y),
                            m: m as i64,
                            d: d as i64,
                        },
                        5,
                    ));
                }
            }
            return Some((
                DateCand::Ymd {
                    y: None,
                    m: m as i64,
                    d: d as i64,
                },
                3,
            ));
        }
    }
    // "3 de dezembro [de 2026]"
    if let Some((d, digits)) = num(toks, i) {
        if digits <= 2 && is_word(toks, i + 1, "de") {
            if let Some(m) = word(toks, i + 2).and_then(month_of) {
                if is_word(toks, i + 3, "de") {
                    if let Some(y) = num(toks, i + 4).and_then(|(y, yd)| year_from(y, yd)) {
                        return Some((
                            DateCand::Ymd {
                                y: Some(y),
                                m,
                                d: d as i64,
                            },
                            5,
                        ));
                    }
                }
                return Some((
                    DateCand::Ymd {
                        y: None,
                        m,
                        d: d as i64,
                    },
                    3,
                ));
            }
        }
    }
    match word(toks, i) {
        Some("hoje") => Some((DateCand::Rel(0), 1)),
        Some("amanha") => Some((DateCand::Rel(1), 1)),
        Some("depois") if is_word(toks, i + 1, "de") && is_word(toks, i + 2, "amanha") => {
            Some((DateCand::Rel(2), 3))
        }
        Some(w) => {
            let wd = weekday_of(w)?;
            let mut used = 1;
            if is_sym(toks, i + 1, '-') && is_word(toks, i + 2, "feira") {
                used = 3;
            } else if is_word(toks, i + 1, "feira") {
                used = 2;
            }
            let after = i + used;
            let que_vem = is_word(toks, after, "que") && is_word(toks, after + 1, "vem");
            let qualified = que_vem
                || is_word(toks, after, "seguinte")
                || (i > 0 && matches!(word(toks, i - 1), Some("proxima") | Some("proximo")));
            Some((
                DateCand::Weekday { wd, qualified },
                if que_vem { used + 2 } else { used },
            ))
        }
        None => None,
    }
}

/// "semana que vem", "próxima semana", "semana seguinte": o dia da semana é o da semana seguinte.
fn next_week_said(toks: &[Tok]) -> bool {
    (0..toks.len()).any(|i| {
        (is_word(toks, i, "semana")
            && ((is_word(toks, i + 1, "que") && is_word(toks, i + 2, "vem"))
                || is_word(toks, i + 1, "seguinte")
                || is_word(toks, i + 1, "proxima")))
            || (matches!(word(toks, i), Some("proxima") | Some("proximo"))
                && is_word(toks, i + 1, "semana"))
    })
}

enum Resolved {
    Clear(Ymd),
    Ambiguous(&'static str),
}

fn resolve_date(cand: &DateCand, today: i64, has_hour: bool, next_week: bool) -> Resolved {
    let (ty, tm, td) = civil_from_days(today);
    let valid =
        |y: i64, m: i64, d: i64| (1..=12).contains(&m) && (1..=days_in_month(y, m)).contains(&d);
    let day = |days: i64| Resolved::Clear(civil_from_days(days));
    match cand {
        DateCand::Ymd { y, m, d } => {
            let year = y.unwrap_or(ty);
            if !valid(year, *m, *d) {
                return Resolved::Ambiguous("data_invalida");
            }
            if days_from_civil(year, *m, *d) < today {
                return Resolved::Ambiguous("data_passada");
            }
            Resolved::Clear((year, *m, *d))
        }
        DateCand::DayOfMonth(d) => {
            if !(1..=31).contains(d) || *d == td {
                return Resolved::Ambiguous("dia_do_mes");
            }
            let (mut y, mut m) = (ty, tm);
            if *d < td {
                m += 1;
                if m > 12 {
                    m = 1;
                    y += 1;
                }
            }
            if !valid(y, m, *d) {
                return Resolved::Ambiguous("dia_do_mes");
            }
            Resolved::Clear((y, m, *d))
        }
        DateCand::Rel(n) => day(today + n),
        DateCand::Weekday { wd, qualified } => {
            let today_wd = weekday_from_days(today) as i64;
            let wd = *wd as i64;
            if next_week {
                let monday_next = today - (today_wd - 1) + 7;
                return day(monday_next + (wd - 1));
            }
            if *qualified {
                // "terça que vem": só é certo quando a desta semana já passou (ou é hoje).
                return if wd <= today_wd {
                    day(today + (wd - today_wd + 7))
                } else {
                    Resolved::Ambiguous("semana")
                };
            }
            if !has_hour {
                return Resolved::Ambiguous("semana");
            }
            if wd == today_wd {
                return Resolved::Ambiguous("mesmo_dia_da_semana");
            }
            day(today + (wd - today_wd + 7) % 7)
        }
    }
}

// ── Horas ─────────────────────────────────────────────────────────────────────

#[derive(Clone, Copy, Debug, PartialEq)]
enum Marker {
    Colon,
    H,
    AmPm(bool),
    /// "às 15": sem marcador.
    Bare,
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum TimeCand {
    Clear(Hm),
    Ambiguous(&'static str),
}

fn period_of(w: &str) -> Option<&'static str> {
    Some(match w {
        "tarde" => "tarde",
        "manha" => "manha",
        "noite" => "noite",
        "madrugada" => "madrugada",
        _ => return None,
    })
}

fn apply_period(h: i64, period: &str) -> Option<i64> {
    match period {
        _ if h >= 13 => Some(h),
        "tarde" if (1..=12).contains(&h) => Some(if h == 12 { 12 } else { h + 12 }),
        "noite" if (1..=11).contains(&h) => Some(h + 12),
        "manha" if (1..=11).contains(&h) => Some(h),
        "madrugada" if (1..=6).contains(&h) => Some(h),
        _ => None,
    }
}

/// O período ("da tarde") logo depois de uma hora, e quantos pedaços usa.
fn period_after(toks: &[Tok], i: usize) -> (Option<&'static str>, usize) {
    if matches!(
        word(toks, i),
        Some("da") | Some("de") | Some("do") | Some("na") | Some("pela")
    ) {
        if let Some(p) = word(toks, i + 1).and_then(period_of) {
            return (Some(p), 2);
        }
    }
    (None, 0)
}

fn decide(h: i64, m: i64, marker: Marker, period: Option<&str>) -> TimeCand {
    if !(0..=23).contains(&h) || !(0..=59).contains(&m) {
        return TimeCand::Ambiguous("hora_invalida");
    }
    if let Marker::AmPm(pm) = marker {
        if !(1..=12).contains(&h) {
            return TimeCand::Ambiguous("hora_invalida");
        }
        let hour = match (pm, h) {
            (true, 12) => 12,
            (true, h) => h + 12,
            (false, 12) => 0,
            (false, h) => h,
        };
        return TimeCand::Clear((hour, m));
    }
    if let Some(period) = period {
        return match apply_period(h, period) {
            Some(hour) => TimeCand::Clear((hour, m)),
            None => TimeCand::Ambiguous("hora_periodo"),
        };
    }
    // Sem período: 8 a 23 valem como estão; "00h" é meia-noite; de 1 a 7 (e "às 0") pode ser manhã ou tarde.
    if h >= 8 || (h == 0 && marker != Marker::Bare) {
        TimeCand::Clear((h, m))
    } else {
        TimeCand::Ambiguous("manha_ou_tarde")
    }
}

/// Uma hora que começa em `i`, e quantos pedaços ela usa. `prefixed`: veio depois de "às"/"das".
fn time_at(toks: &[Tok], i: usize, prefixed: bool) -> Option<(TimeCand, usize)> {
    if is_word(toks, i, "meio") && is_word(toks, i + 1, "dia") {
        return Some((TimeCand::Clear((12, 0)), 2));
    }
    if is_word(toks, i, "meio") && is_sym(toks, i + 1, '-') && is_word(toks, i + 2, "dia") {
        return Some((TimeCand::Clear((12, 0)), 3));
    }
    if is_word(toks, i, "meiodia") {
        return Some((TimeCand::Clear((12, 0)), 1));
    }
    if is_word(toks, i, "meia") && is_word(toks, i + 1, "noite") {
        return Some((TimeCand::Clear((0, 0)), 2));
    }
    let (h, hd) = num(toks, i)?;
    if hd > 2 {
        return None;
    }
    let h = h as i64;
    // 15:30
    if is_sym(toks, i + 1, ':') {
        let (m, md) = num(toks, i + 2)?;
        if md != 2 {
            return None;
        }
        let (period, used) = period_after(toks, i + 3);
        return Some((decide(h, m as i64, Marker::Colon, period), 3 + used));
    }
    if let Some(w) = word(toks, i + 1) {
        // 3pm
        if w == "pm" || w == "am" {
            return Some((decide(h, 0, Marker::AmPm(w == "pm"), None), 2));
        }
        // 15h, 15h30, "às 15 horas" ("1 hora" sem "às" é duração, não hora)
        if matches!(w, "h" | "hs" | "hr" | "hrs") || (matches!(w, "hora" | "horas") && prefixed) {
            let mut used = 2;
            let mut m = 0;
            if let Some((mm, 2)) = num(toks, i + 2) {
                if mm <= 59 {
                    m = mm as i64;
                    used = 3;
                }
            }
            let (period, extra) = period_after(toks, i + used);
            return Some((decide(h, m, Marker::H, period), used + extra));
        }
    }
    // "3 da tarde" e "às 15"
    let (period, used) = period_after(toks, i + 1);
    if period.is_some() {
        return Some((decide(h, 0, Marker::Bare, period), 1 + used));
    }
    if prefixed && !is_sym(toks, i + 1, '/') {
        return Some((decide(h, 0, Marker::Bare, None), 1));
    }
    None
}

fn zone_at(toks: &[Tok], i: usize) -> Option<(Zone, usize)> {
    let w = word(toks, i)?;
    let fixed = |name: &str, label: &str| {
        Some((
            Zone {
                name: name.into(),
                label: label.into(),
            },
            1,
        ))
    };
    match w {
        "utc" | "gmt" => {
            let sign = if is_sym(toks, i + 1, '+') {
                1
            } else if is_sym(toks, i + 1, '-') {
                -1
            } else {
                0
            };
            if sign != 0 {
                if let Some((n, _)) = num(toks, i + 2) {
                    if n <= 14 {
                        let total = sign * n as i64 * 60;
                        let name = format!(
                            "{}{:02}:00",
                            if total < 0 { '-' } else { '+' },
                            total.abs() / 60
                        );
                        return Some((
                            Zone {
                                label: format!("{} {}", w.to_uppercase(), name),
                                name,
                            },
                            3,
                        ));
                    }
                }
            }
            fixed("UTC", "UTC")
        }
        "brt" => fixed("America/Sao_Paulo", "Brasília"),
        "brasilia" if i > 0 && is_word(toks, i - 1, "de") => fixed("America/Sao_Paulo", "Brasília"),
        "est" => fixed("-05:00", "EST (UTC-05:00)"),
        "edt" => fixed("-04:00", "EDT (UTC-04:00)"),
        "pst" => fixed("-08:00", "PST (UTC-08:00)"),
        "pdt" => fixed("-07:00", "PDT (UTC-07:00)"),
        "cet" => fixed("+01:00", "CET (UTC+01:00)"),
        "cest" => fixed("+02:00", "CEST (UTC+02:00)"),
        _ => None,
    }
}

// ── Intenção e título ─────────────────────────────────────────────────────────

/// (palavra sem acento, rótulo do título)
const INTENTS: &[(&str, &str)] = &[
    ("reuniao", "Reunião"),
    ("call", "Call"),
    ("consulta", "Consulta"),
    ("almoco", "Almoço"),
    ("jantar", "Jantar"),
    ("cafe", "Café"),
    ("encontro", "Encontro"),
    ("visita", "Visita"),
    ("entrevista", "Entrevista"),
    ("apresentacao", "Apresentação"),
    ("videochamada", "Videochamada"),
    ("chamada", "Chamada"),
    ("compromisso", "Compromisso"),
    ("dentista", "Dentista"),
    ("medico", "Médico"),
    ("evento", "Evento"),
    ("workshop", "Workshop"),
    ("agendar", "Compromisso"),
    ("agendado", "Compromisso"),
    ("agendamos", "Compromisso"),
    ("marcar", "Compromisso"),
    ("marcado", "Compromisso"),
    ("marcamos", "Compromisso"),
];

const TITLE_STOP: &[&str] = &[
    "dia", "as", "das", "hoje", "amanha", "depois", "na", "no", "para", "pra", "em", "de", "que",
    "e", "ou", "segunda", "terca", "quarta", "quinta", "sexta", "sabado", "domingo", "semana",
];

fn folded_words(text: &str, max: usize) -> Vec<String> {
    text.split_whitespace()
        .take(max)
        .map(|w| fold(w.trim_matches(|c: char| !c.is_alphanumeric())))
        .collect()
}

fn intent_label(folded: &[String]) -> Option<(usize, &'static str)> {
    let found = |generic: bool| {
        folded.iter().enumerate().find_map(|(i, w)| {
            INTENTS
                .iter()
                .find(|(k, l)| k == w && (*l == "Compromisso") == generic)
                .map(|(_, label)| (i, *label))
        })
    };
    // Um substantivo ("reunião") vale mais que o verbo ("marcar").
    found(false).or_else(|| found(true))
}

fn suggest_title(text: &str) -> String {
    let words: Vec<&str> = text.split_whitespace().take(120).collect();
    let folded = folded_words(text, 120);
    let Some((at, label)) = intent_label(&folded) else {
        return "Evento".to_string();
    };
    let mut title = label.to_string();
    // "com o contador", "com a Ana Souza": até 3 palavras depois do "com", sem passar de uma data.
    if let Some(offset) = folded.iter().skip(at + 1).take(8).position(|w| w == "com") {
        let start = at + 1 + offset;
        let mut taken = vec!["com".to_string()];
        for (j, w) in folded.iter().enumerate().skip(start + 1) {
            let original = words[j].trim_matches(|c: char| !c.is_alphanumeric());
            if taken.len() > 3
                || original.is_empty()
                || TITLE_STOP.contains(&w.as_str())
                || original.chars().next().is_some_and(|c| c.is_ascii_digit())
            {
                break;
            }
            taken.push(original.to_string());
        }
        if taken.len() > 1 {
            title = format!("{title} {}", taken.join(" "));
        }
    }
    title.chars().take(60).collect()
}

/// O texto fala de um compromisso? Só decide se uma mensagem solta vira proposta; o botão do
/// Anotador não precisa disso (o dono já pediu).
pub fn has_intent(text: &str) -> bool {
    intent_label(&folded_words(text, 200)).is_some()
}

// ── A extração ────────────────────────────────────────────────────────────────

fn merge<T: Copy + PartialEq>(found: &[Result<T, &'static str>], many: &'static str) -> Field<T> {
    let mut clear: Vec<T> = Vec::new();
    let mut reason: Option<&'static str> = None;
    for item in found {
        match item {
            Ok(v) => {
                if !clear.contains(v) {
                    clear.push(*v);
                }
            }
            Err(why) => reason = reason.or(Some(why)),
        }
    }
    match (clear.len(), reason) {
        (_, _) if found.is_empty() => Field::Absent,
        (1, None) => Field::Clear(clear[0]),
        (0, Some(why)) => Field::Ambiguous(why),
        _ => Field::Ambiguous(many),
    }
}

pub fn extract(text: &str, ctx: Ctx) -> Extraction {
    let toks = tokenize(text);
    let (oy, om, od, _, _) = local_parts_at(ctx.now_ms, ctx.zone);
    let today = days_from_civil(oy, om, od);

    let mut dates: Vec<DateCand> = Vec::new();
    let mut times: Vec<TimeCand> = Vec::new();
    let mut end_time: Option<Hm> = None;
    let mut zone: Option<Zone> = None;
    let mut period_only = false;

    let mut i = 0;
    while i < toks.len() {
        if let Some((cand, used)) = date_at(&toks, i) {
            dates.push(cand);
            i += used;
            continue;
        }
        let prefixed =
            matches!(word(&toks, i), Some("as") | Some("das")) && num(&toks, i + 1).is_some();
        let start = if prefixed { i + 1 } else { i };
        if let Some((cand, used)) = time_at(&toks, start, prefixed) {
            let mut next = start + used;
            times.push(cand);
            // Uma faixa: "das 14h às 15h", "14h-15h", "14h até 15h".
            let after = if matches!(word(&toks, next), Some("as") | Some("ate") | Some("a"))
                || is_sym(&toks, next, '-')
            {
                Some(next + 1)
            } else {
                None
            };
            if let (Some(j), TimeCand::Clear(_)) = (after, cand) {
                if let Some((TimeCand::Clear(end), used2)) = time_at(&toks, j, true) {
                    end_time = Some(end);
                    next = j + used2;
                }
            }
            i = next;
            continue;
        }
        if zone.is_none() {
            if let Some((z, used)) = zone_at(&toks, i) {
                zone = Some(z);
                i += used;
                continue;
            }
        }
        if word(&toks, i).and_then(period_of).is_some() {
            // "de tarde", "à tarde"; "boa tarde" é cumprimento.
            let marked = i > 0
                && matches!(
                    word(&toks, i - 1),
                    Some("de") | Some("da") | Some("na") | Some("pela") | Some("a")
                );
            if marked {
                period_only = true;
            }
        }
        i += 1;
    }

    let has_hour = !times.is_empty();
    let next_week = next_week_said(&toks);
    let date = merge(
        &dates
            .iter()
            .map(|c| match resolve_date(c, today, has_hour, next_week) {
                Resolved::Clear(ymd) => Ok(ymd),
                Resolved::Ambiguous(why) => Err(why),
            })
            .collect::<Vec<_>>(),
        "varias_datas",
    );
    let mut time = if times.is_empty() {
        if period_only {
            Field::Ambiguous("periodo")
        } else {
            Field::Absent
        }
    } else {
        merge(
            &times
                .iter()
                .map(|t| match t {
                    TimeCand::Clear(hm) => Ok(*hm),
                    TimeCand::Ambiguous(why) => Err(*why),
                })
                .collect::<Vec<_>>(),
            "varias_horas",
        )
    };
    if time.clear().is_none() {
        end_time = None;
    }

    // Hora que já passou: não se grava no passado.
    if let (Field::Clear((y, m, d)), Field::Clear((h, mi))) = (&date, &time) {
        let name = zone.as_ref().map_or(ctx.zone, |z| z.name.as_str());
        if utc_ms_from_local(*y, *m, *d, *h, *mi, name) <= ctx.now_ms {
            time = Field::Ambiguous("horario_passou");
        }
    }

    Extraction {
        date,
        time,
        end_time,
        zone,
        intent: has_intent(text),
        title: suggest_title(text),
    }
}

/// Data como `aaaa-mm-dd` e hora como `hh:mm`: o formato do fluxo da L7.
pub fn date_string((y, m, d): Ymd) -> String {
    format!("{y:04}-{m:02}-{d:02}")
}

pub fn time_string((h, m): Hm) -> String {
    format!("{h:02}:{m:02}")
}

#[cfg(test)]
mod tests {
    use super::*;

    const ZONE: &str = "America/Sao_Paulo";

    /// Sábado, 5/12/2026, 10:00 no fuso do dono.
    fn sat() -> Ctx<'static> {
        Ctx {
            now_ms: utc_ms_from_local(2026, 12, 5, 10, 0, ZONE),
            zone: ZONE,
        }
    }

    /// Segunda, 7/12/2026, 10:00.
    fn mon() -> Ctx<'static> {
        Ctx {
            now_ms: utc_ms_from_local(2026, 12, 7, 10, 0, ZONE),
            zone: ZONE,
        }
    }

    #[test]
    fn explicit_date_and_time_are_clear() {
        let e = extract(
            "Vamos marcar a reunião dia 15/12 às 14h30, pode ser?",
            sat(),
        );
        assert_eq!(e.date, Field::Clear((2026, 12, 15)));
        assert_eq!(e.time, Field::Clear((14, 30)));
        assert!(e.complete() && e.intent);
        assert_eq!(e.title, "Reunião");
        let iso = extract("consulta 2027-01-09 15:00", sat());
        assert_eq!(
            (iso.date, iso.time),
            (Field::Clear((2027, 1, 9)), Field::Clear((15, 0)))
        );
        let named = extract("almoço 3 de janeiro de 2027 às 12h", sat());
        assert_eq!(named.date, Field::Clear((2027, 1, 3)));
        // "3 de janeiro" dito em dezembro já passou neste ano: nunca se adivinha o ano seguinte.
        assert_eq!(
            extract("almoço 3 de janeiro às 12h", sat()).date,
            Field::Ambiguous("data_passada")
        );
    }

    #[test]
    fn weekday_with_an_hour_is_the_next_one() {
        let e = extract("reunião terça 15h", sat());
        assert_eq!(e.date, Field::Clear((2026, 12, 8)));
        assert_eq!(e.time, Field::Clear((15, 0)));
        let f = extract("call na sexta-feira às 10h com a Ana Souza", sat());
        assert_eq!(f.date, Field::Clear((2026, 12, 11)));
        assert_eq!(f.title, "Call com a Ana Souza");
    }

    #[test]
    fn weekday_without_a_clear_week_is_ambiguous() {
        // "sexta" sozinha: sem hora e sem semana.
        let e = extract("vamos marcar a reunião sexta", sat());
        assert_eq!(e.date, Field::Ambiguous("semana"));
        assert_eq!(e.time, Field::Absent);
        assert!(!e.complete());
        // "sexta que vem" numa segunda: pode ser a desta semana ou a outra.
        assert_eq!(
            extract("reunião sexta que vem às 10h", mon()).date,
            Field::Ambiguous("semana")
        );
        // Num sábado, a sexta desta semana já passou: só pode ser a seguinte.
        assert_eq!(
            extract("reunião sexta que vem às 10h", sat()).date,
            Field::Clear((2026, 12, 11))
        );
        // Com a semana dita, é claro.
        assert_eq!(
            extract("reunião semana que vem sexta", mon()).date,
            Field::Clear((2026, 12, 18))
        );
        // O mesmo dia da semana de hoje.
        assert_eq!(
            extract("reunião segunda 9h", mon()).date,
            Field::Ambiguous("mesmo_dia_da_semana")
        );
        // Duas datas.
        assert_eq!(
            extract("reunião terça ou quarta às 15h", sat()).date,
            Field::Ambiguous("varias_datas")
        );
    }

    #[test]
    fn period_alone_or_a_small_hour_is_ambiguous() {
        let e = extract("reunião amanhã de tarde", sat());
        assert_eq!(e.date, Field::Clear((2026, 12, 6)));
        assert_eq!(e.time, Field::Ambiguous("periodo"));
        assert_eq!(
            extract("reunião amanhã às 3", sat()).time,
            Field::Ambiguous("manha_ou_tarde")
        );
        assert_eq!(
            extract("reunião amanhã às 3 da tarde", sat()).time,
            Field::Clear((15, 0))
        );
        assert_eq!(
            extract("reunião amanhã 3pm", sat()).time,
            Field::Clear((15, 0))
        );
        assert_eq!(
            extract("reunião amanhã 14h ou 16h", sat()).time,
            Field::Ambiguous("varias_horas")
        );
        assert_eq!(
            extract("almoço amanhã meio-dia", sat()).time,
            Field::Clear((12, 0))
        );
        // Boa tarde é cumprimento, não período.
        assert_eq!(
            extract("boa tarde, reunião amanhã", sat()).time,
            Field::Absent
        );
    }

    #[test]
    fn range_gives_start_and_end() {
        let e = extract("workshop amanhã das 14h às 16h", sat());
        assert_eq!(e.time, Field::Clear((14, 0)));
        assert_eq!(e.end_time, Some((16, 0)));
    }

    #[test]
    fn absent_date_and_time() {
        let e = extract("Oi, tudo bem? Preciso falar sobre o contrato.", sat());
        assert_eq!(
            (e.date.clone(), e.time.clone(), e.zone.clone()),
            (Field::Absent, Field::Absent, None)
        );
        assert!(!e.intent && !e.complete());
        // Duração não é hora.
        assert_eq!(extract("a reunião dura 1 hora", sat()).time, Field::Absent);
        // Um aniversário sem compromisso: tem data, não tem intenção.
        let b = extract("meu aniversário é dia 20", sat());
        assert!(!b.intent && b.date.clear().is_some());
    }

    #[test]
    fn day_of_month_goes_to_the_next_one() {
        let t = extract("reunião com o contador dia 3 às 14h", sat());
        assert_eq!(t.date, Field::Clear((2027, 1, 3)));
        assert_eq!(t.title, "Reunião com o contador");
        assert_eq!(
            extract("reunião dia 20 às 14h", sat()).date,
            Field::Clear((2026, 12, 20))
        );
        assert_eq!(
            extract("reunião dia 5 às 14h", sat()).date,
            Field::Ambiguous("dia_do_mes")
        );
        assert_eq!(
            extract("reunião dia 31/02 às 14h", sat()).date,
            Field::Ambiguous("data_invalida")
        );
        // Passou: não se grava.
        assert_eq!(
            extract("reunião 01/12 às 14h", sat()).date,
            Field::Ambiguous("data_passada")
        );
        // Hoje, numa hora que já passou.
        assert_eq!(
            extract("reunião hoje às 9h", sat()).time,
            Field::Ambiguous("horario_passou")
        );
        assert_eq!(
            extract("reunião hoje às 18h", sat()).time,
            Field::Clear((18, 0))
        );
    }

    #[test]
    fn a_different_zone_is_read_and_kept() {
        let e = extract("call terça 15h UTC", sat());
        assert_eq!(
            e.zone,
            Some(Zone {
                name: "UTC".into(),
                label: "UTC".into()
            })
        );
        assert_eq!(
            (e.date, e.time),
            (Field::Clear((2026, 12, 8)), Field::Clear((15, 0)))
        );
        assert_eq!(
            extract("call amanhã 10h GMT-5", sat()).zone.map(|z| z.name),
            Some("-05:00".to_string())
        );
        assert_eq!(
            extract("call amanhã 10h CET", sat()).zone.map(|z| z.name),
            Some("+01:00".to_string())
        );
        // 12h UTC de hoje são 9h no fuso do dono: já passou às 10h dele? Não: 12h UTC = 9h BRT, passou.
        assert_eq!(
            extract("call hoje 12h UTC", sat()).time,
            Field::Ambiguous("horario_passou")
        );
        // 15h UTC de hoje são 12h BRT: ainda não chegou.
        assert_eq!(
            extract("call hoje 15h UTC", sat()).time,
            Field::Clear((15, 0))
        );
        assert_eq!(extract("call amanhã 10h", sat()).zone, None);
    }

    #[test]
    fn helpers_format_for_the_l7_flow() {
        assert_eq!(date_string((2026, 12, 8)), "2026-12-08");
        assert_eq!(time_string((9, 5)), "09:05");
        assert!(has_intent("Vamos almoçar? almoço sexta") && !has_intent("bom dia"));
    }
}
