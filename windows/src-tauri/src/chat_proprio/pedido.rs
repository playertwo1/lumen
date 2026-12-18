// Os pedidos de permissão que esperam resposta pelo chat próprio (J7.4). Cada pedido de ferramenta
// do Mochi abre um ticket ligado ao `request_id`; "1"/"2" só valem para um ticket aberto. Puro:
// o relógio entra de fora. Nenhum log, nenhum texto de conversa.

/// Quanto o pedido vale: o prazo dele na ilha (ACK 0,8 s + decisão 108 s), com folga de 1 s.
pub const TTL_MS: i64 = 110_000;
pub const MAX_OPEN: usize = 5;
/// Quantos pedidos recentes do chat próprio lembramos para enviar o resultado após execução adiada.
pub const MAX_TRACKED_OUTCOMES: usize = 64;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Risk {
    Low,
    Medium,
    High,
}

impl Risk {
    pub fn of(word: &str) -> Risk {
        // O risco vem do registro. Palavra desconhecida: o mais alto.
        match word {
            "low" => Risk::Low,
            "medium" => Risk::Medium,
            _ => Risk::High,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Ticket {
    pub request_id: String,
    pub code: char,
    pub risk: Risk,
    pub deadline_ms: i64,
    /// Risco alto: o "1" já veio e falta o PIN.
    pub awaiting_pin: bool,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Pick {
    /// Nenhum ticket aberto (ou expirou).
    None,
    /// Vários abertos e a resposta não disse qual.
    Ambiguous,
    /// A letra não é de nenhum aberto.
    Unknown,
    One(usize),
}

#[derive(Debug, Default)]
pub struct Tickets {
    list: Vec<Ticket>,
    next: u8,
}

impl Tickets {
    pub fn open(&mut self, request_id: &str, risk: Risk, now: i64) -> Option<char> {
        self.expire(now);
        if self.list.iter().any(|t| t.request_id == request_id) {
            return None;
        }
        if self.list.len() >= MAX_OPEN {
            return None;
        }
        let code = (b'a' + self.next % 26) as char;
        self.next = self.next.wrapping_add(1);
        self.list.push(Ticket {
            request_id: request_id.to_string(),
            code,
            risk,
            deadline_ms: now + TTL_MS,
            awaiting_pin: false,
        });
        Some(code)
    }

    pub fn close(&mut self, request_id: &str) -> bool {
        let before = self.list.len();
        self.list.retain(|t| t.request_id != request_id);
        self.list.len() != before
    }

    pub fn expire(&mut self, now: i64) -> usize {
        let before = self.list.len();
        self.list.retain(|t| t.deadline_ms > now);
        before - self.list.len()
    }

    pub fn len(&self) -> usize {
        self.list.len()
    }

    pub fn get(&self, i: usize) -> Option<&Ticket> {
        self.list.get(i)
    }

    pub fn get_mut(&mut self, i: usize) -> Option<&mut Ticket> {
        self.list.get_mut(i)
    }

    /// Qual ticket a resposta quer. Sem letra, só vale com exatamente um aberto.
    pub fn pick(&mut self, code: Option<char>, now: i64) -> Pick {
        self.expire(now);
        match (code, self.list.len()) {
            (_, 0) => Pick::None,
            (None, 1) => Pick::One(0),
            (None, _) => Pick::Ambiguous,
            (Some(c), _) => self
                .list
                .iter()
                .position(|t| t.code == c)
                .map_or(Pick::Unknown, Pick::One),
        }
    }

    /// Um ticket esperando PIN, para os quatro dígitos soltos.
    pub fn awaiting_pin(&self, now: i64) -> Option<usize> {
        self.list
            .iter()
            .position(|t| t.awaiting_pin && t.deadline_ms > now)
    }
}

/// Rastreia os códigos de pedidos enviados ao chat próprio para relatar o resultado após a execução adiada.
#[derive(Debug, Default)]
pub struct TrackedOutcomes {
    entries: std::collections::VecDeque<(String, char)>,
}

impl TrackedOutcomes {
    pub fn remember(&mut self, request_id: &str, code: char) {
        self.entries.retain(|(id, _)| id != request_id);
        if self.entries.len() >= MAX_TRACKED_OUTCOMES {
            self.entries.pop_front();
        }
        self.entries.push_back((request_id.to_string(), code));
    }

    pub fn take(&mut self, request_id: &str) -> Option<char> {
        let pos = self.entries.iter().position(|(id, _)| id == request_id)?;
        self.entries.remove(pos).map(|(_, code)| code)
    }

    pub fn forget(&mut self, request_id: &str) {
        self.entries.retain(|(id, _)| id != request_id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tracked_outcomes_remembers_takes_once_and_caps() {
        let mut tracked = TrackedOutcomes::default();
        tracked.remember("req-1", 'a');
        assert_eq!(tracked.take("req-1"), Some('a'));
        assert_eq!(tracked.take("req-1"), None);

        tracked.remember("req-2", 'b');
        tracked.forget("req-2");
        assert_eq!(tracked.take("req-2"), None);

        for i in 0..(MAX_TRACKED_OUTCOMES + 5) {
            tracked.remember(&format!("r-{i}"), 'c');
        }
        assert_eq!(tracked.take("r-0"), None);
        assert_eq!(
            tracked.take(&format!("r-{}", MAX_TRACKED_OUTCOMES + 4)),
            Some('c')
        );
    }

    #[test]
    fn one_ticket_needs_no_letter_several_do() {
        let mut t = Tickets::default();
        let a = t.open("r1", Risk::Low, 0).unwrap();
        assert_eq!(t.pick(None, 1), Pick::One(0));
        let b = t.open("r2", Risk::High, 1).unwrap();
        assert_ne!(a, b);
        assert_eq!(t.pick(None, 2), Pick::Ambiguous);
        assert_eq!(t.pick(Some(b), 2), Pick::One(1));
        assert_eq!(t.pick(Some('z'), 2), Pick::Unknown);
    }

    #[test]
    fn expired_or_closed_tickets_answer_nothing() {
        let mut t = Tickets::default();
        t.open("r1", Risk::Low, 0);
        assert_eq!(t.pick(None, TTL_MS + 1), Pick::None);
        t.open("r2", Risk::Low, 10);
        assert!(t.close("r2"));
        assert_eq!(t.pick(None, 20), Pick::None);
        assert!(!t.close("r2"));
    }

    #[test]
    fn same_request_does_not_open_twice_and_the_list_is_capped() {
        let mut t = Tickets::default();
        assert!(t.open("r", Risk::Low, 0).is_some());
        assert!(t.open("r", Risk::Low, 0).is_none());
        for i in 0..10 {
            t.open(&format!("x{i}"), Risk::Low, 0);
        }
        assert_eq!(t.len(), MAX_OPEN);
    }

    #[test]
    fn unknown_risk_word_is_high() {
        assert_eq!(Risk::of("low"), Risk::Low);
        assert_eq!(Risk::of("medium"), Risk::Medium);
        assert_eq!(Risk::of("whatever"), Risk::High);
    }
}
