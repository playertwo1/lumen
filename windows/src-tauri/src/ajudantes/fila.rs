//! J12.3 e J12.4: as propostas dos ajudantes como cartões, no formato dos cartões de ação (estados e
//! recibo de `action_cards`). Uma proposta nasce com o texto congelado, espera o dono e só vive na
//! memória: reiniciar o Lumen nunca retoma nada.
//!
//! Esta etapa NÃO publica. Não há caminho daqui para o GitHub: o cartão só guarda o texto, o alvo e a
//! ação (`Acao`) que a J12.6 vai publicar, com clique ou no Autônomo. O que o dono pode fazer agora é
//! ler e descartar.

use std::sync::{Mutex, PoisonError};

use serde::Serialize;

use super::config::Ajudante;
use super::publicacao::Acao;
use crate::action_cards::{can_transition, CardState};

pub const MAX_CARTOES: usize = 50;
/// Quanto a proposta espera antes de expirar.
pub const PRAZO_MS: u64 = 24 * 3_600_000;
const MAX_TEXTO: usize = 20_000;
const MAX_TITULO: usize = 120;

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Recibo {
    pub desfecho: CardState,
    pub mensagem: String,
    pub em_ms: u64,
    /// Nada é publicado nesta etapa; a J12.6 muda isto só depois de ler o comentário de volta.
    pub publicado: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Proposta {
    pub id: String,
    pub ajudante: &'static str,
    #[serde(skip)]
    pub acao: Acao,
    pub acao_id: &'static str,
    pub repo: String,
    pub numero: u64,
    /// Título do PR ou da issue, já limpo, só para o dono reconhecer o cartão.
    pub titulo: String,
    /// O texto proposto, congelado na criação.
    pub corpo: String,
    /// O ajudante chegou ao fim. `false`: acabou o tempo ou os turnos, e o texto é o que houve.
    pub terminou: bool,
    pub agente: String,
    pub estado: CardState,
    pub criado_ms: u64,
    pub prazo_ms: u64,
    pub recibo: Option<Recibo>,
}

fn rotulo(a: Ajudante) -> &'static str {
    match a {
        Ajudante::Revisor => "revisor",
        Ajudante::Triagem => "triagem",
        Ajudante::ConsertaCi => "consertaCi",
    }
}

fn acao_do(a: Ajudante) -> Acao {
    match a {
        Ajudante::Revisor => Acao::ComentarPr,
        Ajudante::Triagem => Acao::ComentarIssue,
        Ajudante::ConsertaCi => Acao::PrRascunho,
    }
}

fn cortar(s: &str, max: usize) -> String {
    s.chars().filter(|c| !c.is_control() || matches!(c, '\n' | '\t')).take(max).collect()
}

#[derive(Default)]
pub struct Fila {
    cartoes: Vec<Proposta>,
    contador: u64,
}

fn mudar(p: &mut Proposta, para: CardState) -> bool {
    if can_transition(p.estado, para) {
        p.estado = para;
        true
    } else {
        false
    }
}

impl Fila {
    fn novo_id(&mut self, agora_ms: u64) -> String {
        self.contador += 1;
        format!("aj-{agora_ms:x}-{}", self.contador)
    }

    fn fechar_vaga(&mut self) {
        while self.cartoes.len() >= MAX_CARTOES {
            // Sai primeiro o mais antigo que já acabou; se todos esperam, o mais antigo.
            let i = self.cartoes.iter().position(|c| c.estado.is_terminal()).unwrap_or(0);
            self.cartoes.remove(i);
        }
    }

    /// Uma proposta com texto: proposto → aguardando o dono.
    #[allow(clippy::too_many_arguments)]
    pub fn propor(&mut self, ajudante: Ajudante, repo: &str, numero: u64, titulo: &str, texto: &str, terminou: bool, agente: &str, agora_ms: u64) -> String {
        self.fechar_vaga();
        let id = self.novo_id(agora_ms);
        let acao = acao_do(ajudante);
        let mut p = Proposta {
            id: id.clone(),
            ajudante: rotulo(ajudante),
            acao,
            acao_id: acao.id(),
            repo: repo.to_string(),
            numero,
            titulo: cortar(titulo, MAX_TITULO).replace('\n', " "),
            corpo: cortar(texto.trim(), MAX_TEXTO),
            terminou,
            agente: agente.to_string(),
            estado: CardState::Proposed,
            criado_ms: agora_ms,
            prazo_ms: agora_ms + PRAZO_MS,
            recibo: None,
        };
        mudar(&mut p, CardState::Awaiting);
        self.cartoes.push(p);
        id
    }

    /// O ajudante falhou (CLI, git ou prazo) e não deixou texto: o cartão já nasce falho, com recibo.
    #[allow(clippy::too_many_arguments)]
    pub fn falhou(&mut self, ajudante: Ajudante, repo: &str, numero: u64, titulo: &str, mensagem: &str, agora_ms: u64) -> String {
        let id = self.propor(ajudante, repo, numero, titulo, "", false, "", agora_ms);
        if let Some(p) = self.cartoes.iter_mut().find(|c| c.id == id) {
            // Nada chegou a ser proposto ao dono: o cartão só registra a falha, fora da tabela de cliques.
            p.estado = CardState::Failed;
            p.recibo = Some(Recibo { desfecho: CardState::Failed, mensagem: cortar(mensagem, 200), em_ms: agora_ms, publicado: false });
        }
        id
    }

    /// Aguardando que passou do prazo vira expirado.
    pub fn expirar(&mut self, agora_ms: u64) {
        for p in self.cartoes.iter_mut().filter(|p| p.estado == CardState::Awaiting && agora_ms >= p.prazo_ms) {
            if mudar(p, CardState::Expired) {
                p.recibo = Some(Recibo { desfecho: CardState::Expired, mensagem: "O prazo acabou sem o seu clique; nada foi publicado.".into(), em_ms: agora_ms, publicado: false });
            }
        }
    }

    /// O dono descarta a proposta: aguardando → negado, sem publicar.
    pub fn descartar(&mut self, id: &str, agora_ms: u64) -> Result<(), &'static str> {
        let p = self.cartoes.iter_mut().find(|c| c.id == id).ok_or("Proposal not found.")?;
        if !mudar(p, CardState::Denied) {
            return Err("This proposal was already decided.");
        }
        p.recibo = Some(Recibo { desfecho: CardState::Denied, mensagem: "Descartada por você; nada foi publicado.".into(), em_ms: agora_ms, publicado: false });
        Ok(())
    }

    /// Mais nova primeiro.
    pub fn lista(&mut self, agora_ms: u64) -> Vec<Proposta> {
        self.expirar(agora_ms);
        self.cartoes.iter().rev().cloned().collect()
    }

    pub fn tem(&self, repo: &str, numero: u64, ajudante: Ajudante) -> bool {
        self.cartoes.iter().any(|c| c.repo.eq_ignore_ascii_case(repo) && c.numero == numero && c.ajudante == rotulo(ajudante))
    }

    pub fn esperando(&self) -> usize {
        self.cartoes.iter().filter(|c| c.estado == CardState::Awaiting).count()
    }
}

static FILA: Mutex<Fila> = Mutex::new(Fila { cartoes: Vec::new(), contador: 0 });

pub fn com_fila<R>(f: impl FnOnce(&mut Fila) -> R) -> R {
    f(&mut FILA.lock().unwrap_or_else(PoisonError::into_inner))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_proposta_nasce_aguardando_com_o_texto_congelado_e_sem_publicar() {
        let mut f = Fila::default();
        let id = f.propor(Ajudante::Revisor, "dono/repo", 7, "título", "  texto da revisão  ", true, "claude", 1000);
        let l = f.lista(1000);
        assert_eq!(l.len(), 1);
        assert_eq!((l[0].id.as_str(), l[0].estado, l[0].acao), (id.as_str(), CardState::Awaiting, Acao::ComentarPr));
        assert_eq!((l[0].corpo.as_str(), l[0].acao_id, l[0].prazo_ms), ("texto da revisão", "comentar_pr", 1000 + PRAZO_MS));
        assert!(l[0].recibo.is_none());
        let t = f.propor(Ajudante::Triagem, "dono/repo", 8, "i", "resposta", true, "codex", 1001);
        assert_eq!(f.lista(1001)[0].acao, Acao::ComentarIssue);
        assert_ne!(id, t);
        assert!(f.tem("DONO/repo", 7, Ajudante::Revisor) && !f.tem("dono/repo", 7, Ajudante::Triagem));
    }

    #[test]
    fn o_dono_descarta_uma_vez_e_o_recibo_diz_que_nada_saiu() {
        let mut f = Fila::default();
        let id = f.propor(Ajudante::Revisor, "dono/repo", 7, "t", "x", true, "claude", 0);
        assert_eq!(f.esperando(), 1);
        f.descartar(&id, 5).unwrap();
        assert_eq!(f.esperando(), 0);
        let c = f.lista(5).remove(0);
        assert_eq!(c.estado, CardState::Denied);
        let r = c.recibo.unwrap();
        assert!(!r.publicado && r.desfecho == CardState::Denied);
        assert!(f.descartar(&id, 6).is_err(), "decidida não decide de novo");
        assert!(f.descartar("nao-existe", 6).is_err());
    }

    #[test]
    fn passado_o_prazo_expira_sem_publicar() {
        let mut f = Fila::default();
        f.propor(Ajudante::Revisor, "dono/repo", 7, "t", "x", true, "claude", 0);
        assert_eq!(f.lista(PRAZO_MS - 1)[0].estado, CardState::Awaiting);
        let c = f.lista(PRAZO_MS).remove(0);
        assert_eq!(c.estado, CardState::Expired);
        assert!(!c.recibo.unwrap().publicado);
    }

    #[test]
    fn falha_vira_cartao_falho_com_recibo_e_sem_texto() {
        let mut f = Fila::default();
        f.falhou(Ajudante::Triagem, "dono/repo", 3, "t", "o prazo acabou", 9);
        let c = f.lista(9).remove(0);
        assert_eq!(c.estado, CardState::Failed);
        assert!(c.corpo.is_empty() && !c.terminou);
        assert_eq!(c.recibo.unwrap().mensagem, "o prazo acabou");
        assert_eq!(f.esperando(), 0);
    }

    #[test]
    fn nao_terminou_continua_proposta_com_o_aviso() {
        let mut f = Fila::default();
        f.propor(Ajudante::Revisor, "dono/repo", 7, "t", "parcial", false, "claude", 0);
        let c = f.lista(0).remove(0);
        assert!(!c.terminou && c.estado == CardState::Awaiting && c.corpo == "parcial");
    }

    #[test]
    fn o_teto_de_cartoes_tira_primeiro_os_ja_decididos() {
        let mut f = Fila::default();
        let primeiro = f.propor(Ajudante::Revisor, "dono/repo", 0, "t", "x", true, "c", 0);
        for n in 1..MAX_CARTOES as u64 {
            f.propor(Ajudante::Revisor, "dono/repo", n, "t", "x", true, "c", 0);
        }
        let segundo = f.lista(0).iter().rev().nth(1).unwrap().id.clone();
        f.descartar(&segundo, 1).unwrap();
        f.propor(Ajudante::Revisor, "dono/repo", 999, "t", "x", true, "c", 2);
        let ids: Vec<String> = f.lista(2).into_iter().map(|c| c.id).collect();
        assert_eq!(ids.len(), MAX_CARTOES);
        assert!(ids.contains(&primeiro), "o que ainda espera fica");
        assert!(!ids.contains(&segundo), "o já decidido saiu");
    }

    #[test]
    fn a_visao_nao_leva_o_enum_da_acao_e_o_texto_e_limpo() {
        let mut f = Fila::default();
        f.propor(Ajudante::Revisor, "dono/repo", 7, "linha1\nlinha2\u{7}", "a\u{0}b\nc", true, "claude", 0);
        let c = f.lista(0).remove(0);
        assert_eq!((c.titulo.as_str(), c.corpo.as_str()), ("linha1 linha2", "ab\nc"));
        let json = serde_json::to_value(&c).unwrap();
        assert!(json.get("acao").is_none() && json["acaoId"] == "comentar_pr" && json["estado"] == "awaiting");
    }

    #[test]
    fn este_arquivo_nao_tem_caminho_para_publicar() {
        let codigo = include_str!("fila.rs").split("#[cfg(test)]").next().unwrap();
        for proibido in ["reqwest", "Command::new", "despachar", "Portas", "publicar("] {
            assert!(!codigo.contains(proibido), "{proibido}");
        }
    }
}
