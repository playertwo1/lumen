// O único lugar da J4 que cria evento (J4.2, J4.3, J4.4, J4.5, D22, D32): a porta entre "o Lumen
// propôs" e "o Google Agenda recebeu". Nenhum outro arquivo de `agenda/` chama o criador (um teste
// varre as fontes e confere), e este só chama depois de **um clique do dono**:
//
// - Cada proposta e cada plano têm um **token de uso único** (o mesmo desenho do quadro, J2.3): a
//   página o devolve ao clicar em "Criar" ou "Aceitar plano"; é consumido na primeira tentativa que o
//   confere, e uma visão nova entrega outro. Sem token ou com token alheio nada acontece.
// - O pedido leva `confirmed: true` (o clique) e, se há convidados, também `guests_confirmed: true`
//   (J4.3): evento com convidados avisa outras pessoas, então o clique extra vem **toda vez**. Não
//   existe "sempre permitir" nem lembrança: nada aqui grava essa escolha.
// - Data, hora e fuso vêm do que o dono deixou na tela e são conferidos de novo aqui: data ou hora
//   que faltam, fuso desconhecido, horário que já passou ou convidado que não parece e-mail: erro,
//   e nada é criado. Uma data ambígua da extração nunca chega aqui preenchida (J4.2).
// - Bloqueios criados sozinhos ficam de fora (J4.5): nada é criado sem clique, nem pelo plano do dia.
//
// O que persiste: só o hash de cada proposta já criada ou dispensada (`agenda.json`), para ela não
// voltar. Nenhum título, texto ou nome vai a disco ou ao log (D2, D24).

use std::future::Future;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};

use super::fontes::AgendaEvent;
use super::plano::{self, Quiet};
use crate::action_cards::{random_hex, tokens_match};
use crate::google::ProposalEvent;
use crate::tasks::model::{
    is_valid_date, is_valid_time, local_parts_at, parse_date, parse_time, tz_offset_minutes,
    utc_ms_from_local, TODO_TIME_ZONE,
};

pub const MAX_GUESTS: usize = 20;
const MAX_TOKENS: usize = 200;
const MAX_DONE: usize = 2000;

/// Quem de fato cria o evento. O real fala com o Google Agenda; os testes usam um falso que só conta.
pub trait EventCreator {
    fn create(&self, event: &ProposalEvent) -> impl Future<Output = Result<CreatedEvent, String>>;
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatedEvent {
    pub id: String,
    pub link: Option<String>,
}

/// O Google Agenda de verdade (o fluxo da L7, agora com o evento proposto).
pub struct GoogleCreator;

impl EventCreator for GoogleCreator {
    async fn create(&self, event: &ProposalEvent) -> Result<CreatedEvent, String> {
        let created = crate::google::create_proposed_event(event).await?;
        Ok(CreatedEvent {
            id: created.id,
            link: created.html_link,
        })
    }
}

// ── Tokens e propostas já tratadas ────────────────────────────────────────────

#[derive(Default, Serialize, Deserialize)]
struct Saved {
    done: Vec<String>,
}

#[derive(Default)]
pub struct Gate {
    tokens: Vec<(String, String)>,
    done: Vec<String>,
    dir: Option<PathBuf>,
}

impl Gate {
    /// Sem pasta, nada vai a disco (os testes).
    pub fn new(dir: Option<PathBuf>) -> Gate {
        let done = dir
            .as_ref()
            .and_then(|d| std::fs::read(d.join("agenda.json")).ok())
            .and_then(|bytes| serde_json::from_slice::<Saved>(&bytes).ok())
            .map(|s| s.done)
            .unwrap_or_default();
        Gate {
            tokens: Vec::new(),
            done,
            dir,
        }
    }

    /// Os ids já criados ou dispensados (hashes).
    pub fn done_ids(&self) -> Vec<String> {
        self.done.clone()
    }

    pub fn is_done(&self, id: &str) -> bool {
        self.done.iter().any(|d| d == id)
    }

    pub fn mark_done(&mut self, id: &str) {
        self.tokens.retain(|(k, _)| k != id);
        if self.is_done(id) {
            return;
        }
        self.done.push(id.to_string());
        if self.done.len() > MAX_DONE {
            let drop = self.done.len() - MAX_DONE;
            self.done.drain(..drop);
        }
        let Some(dir) = &self.dir else { return };
        let result = std::fs::create_dir_all(dir)
            .and_then(|_| {
                serde_json::to_vec(&Saved {
                    done: self.done.clone(),
                })
                .map_err(std::io::Error::other)
            })
            .and_then(|bytes| {
                let tmp = dir.join("agenda.json.tmp");
                std::fs::write(&tmp, bytes)?;
                std::fs::rename(&tmp, dir.join("agenda.json"))
            });
        if result.is_err() {
            crate::log::line("agenda: não foi possível gravar a lista de propostas tratadas");
        }
    }

    /// O token de uso único da chave (proposta ou plano): o que já existe é mantido até ser usado.
    pub fn token_for(&mut self, key: &str) -> String {
        if let Some((_, t)) = self.tokens.iter().find(|(k, _)| k == key) {
            return t.clone();
        }
        let token = random_hex(16).unwrap_or_default();
        if token.is_empty() {
            return token;
        }
        self.tokens.push((key.to_string(), token.clone()));
        if self.tokens.len() > MAX_TOKENS {
            self.tokens.remove(0);
        }
        token
    }

    /// Consome o token: só a primeira tentativa que o confere vale.
    pub fn take(&mut self, key: &str, token: &str) -> bool {
        let Some(at) = self
            .tokens
            .iter()
            .position(|(k, t)| k == key && !token.is_empty() && tokens_match(t, token))
        else {
            return false;
        };
        self.tokens.remove(at);
        true
    }

    /// Esquece os tokens de propostas que saíram da lista.
    pub fn keep_only(&mut self, keys: &[String]) {
        self.tokens
            .retain(|(k, _)| keys.contains(k) || k.starts_with("plano:"));
    }
}

// ── Uma proposta de evento (J4.2, J4.3, J4.6) ─────────────────────────────────

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateInput {
    pub id: String,
    pub token: String,
    pub title: String,
    /// `aaaa-mm-dd`, no fuso `zone`.
    pub date: String,
    pub time: String,
    pub duration_min: i64,
    /// O fuso dito na mensagem (nome conhecido ou "+hh:mm"); sem ele, o do dono.
    #[serde(default)]
    pub zone: Option<String>,
    #[serde(default)]
    pub guests: Vec<String>,
    /// O clique em "Criar".
    pub confirmed: bool,
    /// O clique em "Enviar convites", toda vez que há convidados.
    #[serde(default)]
    pub guests_confirmed: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateOutcome {
    pub created: Option<CreatedEvent>,
    pub error: Option<String>,
    /// O token novo, quando a proposta continua de pé (falha ou conferência); a página o usa no próximo clique.
    pub token: Option<String>,
}

fn looks_like_email(text: &str) -> bool {
    let Some((local, domain)) = text.split_once('@') else {
        return false;
    };
    text.len() <= 254
        && !local.is_empty()
        && local.len() <= 64
        && !domain.contains('@')
        && domain.contains('.')
        && !domain.starts_with('.')
        && !domain.ends_with('.')
        && text.chars().all(|c| {
            c.is_ascii_graphic() && !matches!(c, ',' | ';' | '<' | '>' | '(' | ')' | '"' | '\\')
        })
}

/// Os convidados limpos (minúsculas, sem repetição) ou o erro.
pub fn clean_guests(raw: &[String]) -> Result<Vec<String>, &'static str> {
    let mut out: Vec<String> = Vec::new();
    for g in raw.iter().map(|g| g.trim()).filter(|g| !g.is_empty()) {
        if !looks_like_email(g) {
            return Err("Um convidado não parece um e-mail.");
        }
        let lower = g.to_lowercase();
        if !out.contains(&lower) {
            out.push(lower);
        }
    }
    if out.len() > MAX_GUESTS {
        return Err("Convidados demais (no máximo 20).");
    }
    Ok(out)
}

/// O pedido conferido e transformado no evento que o Google recebe. Nada é criado aqui.
pub fn validate(input: &CreateInput, now_ms: i64) -> Result<ProposalEvent, &'static str> {
    if !input.confirmed {
        return Err("Falta o clique de confirmação.");
    }
    let title = input.title.trim();
    if title.is_empty() || title.chars().count() > 200 {
        return Err("Dê um título ao evento (até 200 caracteres).");
    }
    if !is_valid_date(input.date.trim()) {
        return Err("Preencha uma data válida.");
    }
    if !is_valid_time(input.time.trim()) {
        return Err("Preencha uma hora válida.");
    }
    let zone = match input
        .zone
        .as_deref()
        .map(str::trim)
        .filter(|z| !z.is_empty())
    {
        Some(z) if tz_offset_minutes(z).is_some() => z.to_string(),
        Some(_) => return Err("Fuso desconhecido."),
        None => TODO_TIME_ZONE.to_string(),
    };
    if !(5..=480).contains(&input.duration_min) {
        return Err("A duração vai de 5 minutos a 8 horas.");
    }
    let (y, m, d) = parse_date(input.date.trim()).ok_or("Preencha uma data válida.")?;
    let (hh, mm) = parse_time(input.time.trim()).ok_or("Preencha uma hora válida.")?;
    if utc_ms_from_local(y, m, d, hh, mm, &zone) <= now_ms {
        return Err("Esse horário já passou.");
    }
    let guests = clean_guests(&input.guests)?;
    if !guests.is_empty() && !input.guests_confirmed {
        return Err(
            "Evento com convidados avisa essas pessoas: confirme os convidados (toda vez).",
        );
    }
    Ok(ProposalEvent {
        summary: title.to_string(),
        description: Some("Criado pelo Lumen a partir de uma proposta que você confirmou.".into()),
        date: input.date.trim().to_string(),
        time: Some(input.time.trim().to_string()),
        duration_minutes: input.duration_min as i32,
        time_zone: zone,
        guests,
    })
}

/// O clique em "Criar": confere o pedido, consome o token e só então chama o criador.
pub async fn create<C: EventCreator>(
    creator: &C,
    gate: &std::sync::Mutex<Gate>,
    input: CreateInput,
    now_ms: i64,
) -> CreateOutcome {
    let lock = || {
        gate.lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    };
    let event = match validate(&input, now_ms) {
        Ok(event) => event,
        // Pedido incompleto: o token não é gasto, a página corrige e clica de novo.
        Err(why) => {
            return CreateOutcome {
                created: None,
                error: Some(why.to_string()),
                token: None,
            }
        }
    };
    {
        let mut g = lock();
        if g.is_done(&input.id) {
            return CreateOutcome {
                created: None,
                error: Some("Esta proposta já foi tratada.".into()),
                token: None,
            };
        }
        if !g.take(&input.id, &input.token) {
            return CreateOutcome {
                created: None,
                error: Some(
                    "O pedido não pertence a esta proposta (ou já foi usado). Nada foi criado."
                        .into(),
                ),
                token: None,
            };
        }
    }
    match creator.create(&event).await {
        Ok(created) => {
            lock().mark_done(&input.id);
            crate::log::line(if event.guests.is_empty() {
                "agenda: evento criado (proposta)"
            } else {
                "agenda: evento criado (proposta, com convidados)"
            });
            CreateOutcome {
                created: Some(created),
                error: None,
                token: None,
            }
        }
        Err(error) => {
            let token = lock().token_for(&input.id);
            CreateOutcome {
                created: None,
                error: Some(error),
                token: Some(token),
            }
        }
    }
}

// ── O plano do dia aceito (J4.4) ──────────────────────────────────────────────

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanBlockInput {
    pub title: String,
    pub start_ms: i64,
    pub end_ms: i64,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanAcceptInput {
    /// `aaaa-mm-dd` do plano.
    pub date: String,
    pub token: String,
    pub blocks: Vec<PlanBlockInput>,
    /// O clique em "Aceitar plano".
    pub confirmed: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanOutcome {
    pub created: usize,
    pub error: Option<String>,
}

pub fn plan_key(date: &str) -> String {
    format!("plano:{date}")
}

/// O clique em "Aceitar plano": confere os blocos de novo (silêncio, eventos, passado), consome o
/// token e cria um evento por bloco, sem convidados, parando no primeiro erro. `events` é a agenda
/// do dia lida agora; `complete` diz se todas as fontes conectadas responderam (sem isso não dá para
/// garantir que o bloco não se sobrepõe).
pub async fn accept_plan<C: EventCreator>(
    creator: &C,
    gate: &std::sync::Mutex<Gate>,
    input: PlanAcceptInput,
    events: &[AgendaEvent],
    complete: bool,
    now_ms: i64,
    quiet: Quiet,
) -> PlanOutcome {
    let fail = |msg: &str| PlanOutcome {
        created: 0,
        error: Some(msg.to_string()),
    };
    if !input.confirmed {
        return fail("Falta o clique de confirmação.");
    }
    let Some(day) = parse_date(input.date.trim()) else {
        return fail("Data inválida.");
    };
    if !complete {
        return fail(
            "Não consegui ler toda a agenda agora; o plano não é gravado com a agenda incompleta.",
        );
    }
    let ranges: Vec<(i64, i64)> = input
        .blocks
        .iter()
        .map(|b| (b.start_ms, b.end_ms))
        .collect();
    if let Err(why) = plano::check_blocks(day, TODO_TIME_ZONE, now_ms, events, &ranges, quiet) {
        return fail(why);
    }
    if input
        .blocks
        .iter()
        .any(|b| b.title.trim().is_empty() || b.title.chars().count() > 200)
    {
        return fail("Todo bloco precisa de um título (até 200 caracteres).");
    }
    let key = plan_key(input.date.trim());
    if !gate
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .take(&key, &input.token)
    {
        return fail("O plano não pertence a esta tela (ou já foi aceito). Nada foi criado.");
    }
    let mut created = 0;
    for block in &input.blocks {
        let (y, m, d, hh, mm) = local_parts_at(block.start_ms, TODO_TIME_ZONE);
        let event = ProposalEvent {
            summary: block.title.trim().to_string(),
            description: Some("Bloco do plano do dia, aceito por você no Lumen.".into()),
            date: format!("{y:04}-{m:02}-{d:02}"),
            time: Some(format!("{hh:02}:{mm:02}")),
            duration_minutes: ((block.end_ms - block.start_ms) / 60_000) as i32,
            time_zone: TODO_TIME_ZONE.to_string(),
            guests: Vec::new(),
        };
        match creator.create(&event).await {
            Ok(_) => created += 1,
            Err(error) => {
                crate::log::line(format!(
                    "agenda: plano aceito, parou no bloco {} de {}",
                    created + 1,
                    input.blocks.len()
                ));
                return PlanOutcome {
                    created,
                    error: Some(error),
                };
            }
        }
    }
    crate::log::line(format!("agenda: plano aceito, {created} blocos criados"));
    PlanOutcome {
        created,
        error: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Mutex;

    /// Conta as chamadas e guarda o que recebeu; falha se mandarem.
    #[derive(Default)]
    struct Fake {
        calls: AtomicUsize,
        fail: bool,
        seen: Mutex<Vec<ProposalEvent>>,
    }

    impl EventCreator for Fake {
        async fn create(&self, event: &ProposalEvent) -> Result<CreatedEvent, String> {
            self.calls.fetch_add(1, Ordering::SeqCst);
            self.seen.lock().unwrap().push(event.clone());
            if self.fail {
                Err("falha sintética".into())
            } else {
                Ok(CreatedEvent {
                    id: format!("e{}", self.calls.load(Ordering::SeqCst)),
                    link: None,
                })
            }
        }
    }

    fn block_on<F: Future>(f: F) -> F::Output {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(f)
    }

    const NOW: i64 = 1_790_000_000_000; // 2026-09-21

    fn input(gate: &Mutex<Gate>) -> CreateInput {
        let token = gate.lock().unwrap().token_for("ev-1");
        CreateInput {
            id: "ev-1".into(),
            token,
            title: "Reunião".into(),
            date: "2027-03-02".into(),
            time: "15:00".into(),
            duration_min: 60,
            zone: None,
            guests: vec![],
            confirmed: true,
            guests_confirmed: false,
        }
    }

    #[test]
    fn nothing_is_created_without_a_click_a_valid_token_and_complete_fields() {
        let gate = Mutex::new(Gate::new(None));
        let fake = Fake::default();
        // Só ver e preparar a proposta não cria nada.
        let ok = input(&gate);
        assert_eq!(fake.calls.load(Ordering::SeqCst), 0);
        // Sem o clique de confirmação.
        let mut no_click = ok.clone();
        no_click.confirmed = false;
        assert!(block_on(create(&fake, &gate, no_click, NOW))
            .error
            .is_some());
        // Token errado, vazio ou de outra proposta.
        for bad in ["", "tok-alheio"] {
            let mut wrong = ok.clone();
            wrong.token = bad.into();
            assert!(block_on(create(&fake, &gate, wrong, NOW)).created.is_none());
        }
        // Data ou hora em branco (o que a extração deixou ambíguo): nunca é gravado.
        for (date, time) in [
            ("", "15:00"),
            ("2027-03-02", ""),
            ("sexta", "15:00"),
            ("2027-03-02", "tarde"),
        ] {
            let mut blank = ok.clone();
            blank.date = date.into();
            blank.time = time.into();
            let out = block_on(create(&fake, &gate, blank, NOW));
            assert!(out.created.is_none() && out.error.is_some());
        }
        // Passado.
        let mut past = ok.clone();
        past.date = "2020-01-01".into();
        assert!(block_on(create(&fake, &gate, past, NOW)).error.is_some());
        assert_eq!(
            fake.calls.load(Ordering::SeqCst),
            0,
            "nada foi criado até aqui"
        );
        // Com tudo certo, um clique cria um evento; o mesmo token não vale de novo.
        let out = block_on(create(&fake, &gate, ok.clone(), NOW));
        assert!(out.created.is_some() && out.error.is_none());
        assert_eq!(fake.calls.load(Ordering::SeqCst), 1);
        assert!(block_on(create(&fake, &gate, ok, NOW)).created.is_none());
        assert_eq!(fake.calls.load(Ordering::SeqCst), 1);
        let seen = fake.seen.lock().unwrap();
        assert_eq!(
            (
                seen[0].date.as_str(),
                seen[0].time.as_deref(),
                seen[0].duration_minutes
            ),
            ("2027-03-02", Some("15:00"), 60)
        );
        assert!(seen[0].guests.is_empty());
    }

    #[test]
    fn guests_ask_for_a_click_every_time_and_nothing_remembers_it() {
        let gate = Mutex::new(Gate::new(None));
        let fake = Fake::default();
        let mut with_guests = input(&gate);
        with_guests.guests = vec![
            "Convidado@Example.com".into(),
            "convidado@example.com".into(),
        ];
        // Clicou em Criar, mas não confirmou os convidados: não cria e o token não é gasto.
        let out = block_on(create(&fake, &gate, with_guests.clone(), NOW));
        assert!(
            out.created.is_none()
                && out
                    .error
                    .as_deref()
                    .is_some_and(|e| e.contains("convidados"))
        );
        assert_eq!(fake.calls.load(Ordering::SeqCst), 0);
        with_guests.guests_confirmed = true;
        let out = block_on(create(&fake, &gate, with_guests, NOW));
        assert!(out.created.is_some());
        assert_eq!(
            fake.seen.lock().unwrap()[0].guests,
            ["convidado@example.com"]
        );
        // A próxima proposta com convidados pede de novo: a confirmação anterior não vale.
        let mut next = input(&gate);
        next.id = "ev-2".into();
        next.token = gate.lock().unwrap().token_for("ev-2");
        next.guests = vec!["outro@example.com".into()];
        assert!(block_on(create(&fake, &gate, next, NOW)).created.is_none());
        assert_eq!(fake.calls.load(Ordering::SeqCst), 1);
        // E-mail que não é e-mail.
        assert!(
            clean_guests(&["não é email".into()]).is_err()
                && clean_guests(&["a@b".into()]).is_err()
        );
        assert!(clean_guests(
            &(0..21)
                .map(|i| format!("p{i}@example.com"))
                .collect::<Vec<_>>()
        )
        .is_err());
        // O código não guarda a escolha: não há campo nem arquivo de "sempre permitir".
        let source = include_str!("criar.rs");
        assert!(
            !source
                .to_lowercase()
                .contains(&["sempre", "_permitir"].concat())
                && !source.contains(&["always", "_allow"].concat())
        );
    }

    #[test]
    fn a_failed_creation_returns_a_new_token_and_marks_nothing_done() {
        let gate = Mutex::new(Gate::new(None));
        let fake = Fake {
            fail: true,
            ..Fake::default()
        };
        let first = input(&gate);
        let out = block_on(create(&fake, &gate, first.clone(), NOW));
        assert!(out.created.is_none() && out.error.is_some());
        let new_token = out.token.expect("token novo");
        assert_ne!(new_token, first.token);
        assert!(!gate.lock().unwrap().is_done("ev-1"));
        let mut retry = first;
        retry.token = new_token;
        assert_eq!(block_on(create(&fake, &gate, retry, NOW)).created, None);
        assert_eq!(fake.calls.load(Ordering::SeqCst), 2);
    }

    #[test]
    fn a_different_zone_is_sent_as_the_event_zone() {
        let gate = Mutex::new(Gate::new(None));
        let fake = Fake::default();
        let mut utc = input(&gate);
        utc.zone = Some("UTC".into());
        assert!(block_on(create(&fake, &gate, utc, NOW)).created.is_some());
        assert_eq!(fake.seen.lock().unwrap()[0].time_zone, "UTC");
        let mut odd = input(&gate);
        odd.zone = Some("Marte/Olympus".into());
        assert!(validate(&odd, NOW).is_err());
    }

    fn at(h: i64, m: i64) -> i64 {
        utc_ms_from_local(2027, 3, 2, h, m, TODO_TIME_ZONE)
    }

    fn plan_input(gate: &Mutex<Gate>, blocks: &[(i64, i64)]) -> PlanAcceptInput {
        PlanAcceptInput {
            date: "2027-03-02".into(),
            token: gate.lock().unwrap().token_for(&plan_key("2027-03-02")),
            blocks: blocks
                .iter()
                .map(|&(s, e)| PlanBlockInput {
                    title: "Responder: Ana".into(),
                    start_ms: s,
                    end_ms: e,
                })
                .collect(),
            confirmed: true,
        }
    }

    #[test]
    fn the_plan_creates_only_after_the_accept_click_and_never_with_guests() {
        let gate = Mutex::new(Gate::new(None));
        let fake = Fake::default();
        let now = at(0, 0) - 3_600_000;
        let blocks = [(at(10, 0), at(10, 30)), (at(11, 0), at(11, 45))];
        let input = plan_input(&gate, &blocks);
        // Montar e conferir o plano não cria nada.
        assert_eq!(fake.calls.load(Ordering::SeqCst), 0);
        let mut no_click = input.clone();
        no_click.confirmed = false;
        assert_eq!(
            block_on(accept_plan(
                &fake,
                &gate,
                no_click,
                &[],
                true,
                now,
                plano::QUIET
            ))
            .created,
            0
        );
        assert_eq!(fake.calls.load(Ordering::SeqCst), 0);
        let out = block_on(accept_plan(
            &fake,
            &gate,
            input.clone(),
            &[],
            true,
            now,
            plano::QUIET,
        ));
        assert_eq!((out.created, out.error), (2, None));
        assert_eq!(fake.calls.load(Ordering::SeqCst), 2);
        assert!(fake
            .seen
            .lock()
            .unwrap()
            .iter()
            .all(|e| e.guests.is_empty()));
        assert_eq!(fake.seen.lock().unwrap()[1].duration_minutes, 45);
        // O mesmo token não vale duas vezes.
        assert_eq!(
            block_on(accept_plan(
                &fake,
                &gate,
                input,
                &[],
                true,
                now,
                plano::QUIET
            ))
            .created,
            0
        );
        assert_eq!(fake.calls.load(Ordering::SeqCst), 2);
    }

    #[test]
    fn the_plan_is_checked_again_before_anything_is_created() {
        let gate = Mutex::new(Gate::new(None));
        let fake = Fake::default();
        let now = at(0, 0) - 3_600_000;
        let meeting = AgendaEvent {
            id: "g".into(),
            source: "google",
            title: "Sintético".into(),
            start_ms: at(10, 0),
            end_ms: at(11, 0),
            all_day: false,
            tz: None,
            link: None,
            attendees: Vec::new(),
            organizer: None,
            description: None,
        };
        // Em cima de um evento, no silêncio e com a agenda incompleta: nada é criado.
        for (blocks, complete) in [
            (vec![(at(10, 15), at(10, 45))], true),
            (vec![(at(22, 30), at(23, 0))], true),
            (vec![(at(6, 0), at(6, 30))], true),
            (vec![(at(12, 0), at(12, 30))], false),
        ] {
            let input = plan_input(&gate, &blocks);
            let out = block_on(accept_plan(
                &fake,
                &gate,
                input,
                std::slice::from_ref(&meeting),
                complete,
                now,
                plano::QUIET,
            ));
            assert!(out.created == 0 && out.error.is_some());
        }
        assert_eq!(fake.calls.load(Ordering::SeqCst), 0);
        // O bloco livre passa.
        let ok = plan_input(&gate, &[(at(12, 0), at(12, 30))]);
        assert_eq!(
            block_on(accept_plan(
                &fake,
                &gate,
                ok,
                std::slice::from_ref(&meeting),
                true,
                now,
                plano::QUIET
            ))
            .created,
            1
        );
    }

    #[test]
    fn handled_proposals_are_remembered_only_as_hashes() {
        let dir = std::env::temp_dir().join(format!("lumen-agenda-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let mut gate = Gate::new(Some(dir.clone()));
        gate.mark_done("ev-abc123");
        let reopened = Gate::new(Some(dir.clone()));
        assert!(reopened.is_done("ev-abc123") && !reopened.is_done("ev-outro"));
        let text = std::fs::read_to_string(dir.join("agenda.json")).unwrap();
        assert_eq!(text, r#"{"done":["ev-abc123"]}"#);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
