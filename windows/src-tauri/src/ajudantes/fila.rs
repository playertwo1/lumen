//! J12.3 e J12.4: as propostas dos ajudantes como cartões, no formato dos cartões de ação (estados e
//! recibo de `action_cards`). Uma proposta nasce com o texto congelado, espera o dono e só vive na
//! memória: reiniciar o Lumen nunca retoma nada.
//!
//! Este arquivo NÃO fala com o GitHub. O cartão guarda o texto, o alvo e a ação (`Acao`), e só muda de
//! estado: quem publica é `publicar.rs` (J12.6), que pede `iniciar_publicacao` (aguardando → permitido →
//! executando, uma vez só) e devolve o desfecho em `concluir`. O dono pode ler, descartar ou publicar.

use std::sync::{Mutex, PoisonError};

use serde::Serialize;

use super::config::Ajudante;
use super::executor::Mudanca;
use super::publicacao::Acao;
use crate::action_cards::{can_transition, CardState};

pub const MAX_CARTOES: usize = 50;
/// Quanto a proposta espera antes de expirar.
pub const PRAZO_MS: u64 = 24 * 3_600_000;
const MAX_TEXTO: usize = 20_000;
const MAX_TITULO: usize = 120;
/// O diff de uma correção do conserta CI (o executor já corta em 64 KiB).
const MAX_DIFF: usize = 70_000;

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Recibo {
    pub desfecho: CardState,
    pub mensagem: String,
    pub em_ms: u64,
    /// Só vira `true` depois de ler o comentário de volta do GitHub e conferir (J12.6).
    pub publicado: bool,
    /// O link do que foi publicado, só junto de `publicado`.
    pub link: Option<String>,
}

/// O que o PR em rascunho do conserta CI precisa (J12.5): a execução que falhou, o commit e a branch onde
/// ela falhou, e o conteúdo novo de cada arquivo que o ajudante alterou. Só em memória, nunca vai à tela.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DadosPr {
    pub run_id: i64,
    /// A branch que falhou (a base do PR).
    pub base: String,
    /// Os 7 primeiros caracteres do commit da execução.
    pub sha: String,
    pub workflow: String,
    pub mudancas: Vec<Mudanca>,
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
    /// A correção proposta pelo conserta CI, em diff; vazio nos outros ajudantes.
    pub diff: String,
    /// O cartão pode abrir o PR em rascunho (J12.5): só o do conserta CI cujas mudanças o Lumen consegue enviar.
    pub pode_abrir_pr: bool,
    #[serde(skip)]
    pub pr: Option<DadosPr>,
    /// Uma nota do Lumen sobre o cartão (por exemplo, o limite do dia do Autônomo); vazio se não há.
    pub aviso: String,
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
    s.chars()
        .filter(|c| !c.is_control() || matches!(c, '\n' | '\t'))
        .take(max)
        .collect()
}

/// O que a publicação precisa de um cartão que acabou de entrar em execução.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Alvo {
    pub repo: String,
    pub numero: u64,
    pub acao: Acao,
    pub corpo: String,
    pub terminou: bool,
}

/// O que a abertura do PR em rascunho lê do cartão.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AlvoPr {
    pub repo: String,
    /// O texto do ajudante (a causa e a mudança), que vira a descrição do PR.
    pub corpo: String,
    pub dados: DadosPr,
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
            let i = self
                .cartoes
                .iter()
                .position(|c| c.estado.is_terminal())
                .unwrap_or(0);
            self.cartoes.remove(i);
        }
    }

    /// Uma proposta com texto: proposto → aguardando o dono.
    #[allow(clippy::too_many_arguments)]
    pub fn propor(
        &mut self,
        ajudante: Ajudante,
        repo: &str,
        numero: u64,
        titulo: &str,
        texto: &str,
        terminou: bool,
        agente: &str,
        agora_ms: u64,
    ) -> String {
        self.inserir(
            ajudante, repo, numero, titulo, texto, "", terminou, agente, agora_ms,
        )
    }

    /// A correção do conserta CI: o texto do ajudante e o diff que ele deixou. Não tem número de PR.
    #[allow(clippy::too_many_arguments)]
    pub fn propor_correcao(
        &mut self,
        repo: &str,
        titulo: &str,
        texto: &str,
        diff: &str,
        terminou: bool,
        agente: &str,
        agora_ms: u64,
    ) -> String {
        self.inserir(
            Ajudante::ConsertaCi,
            repo,
            0,
            titulo,
            texto,
            diff,
            terminou,
            agente,
            agora_ms,
        )
    }

    /// Junta ao cartão da correção o que o PR em rascunho precisa. `Err`: o diff existe mas não pode virar PR
    /// (arquivo grande, caminho proibido...); o motivo vira o aviso do cartão.
    pub fn anexar_pr(&mut self, id: &str, dados: Result<DadosPr, &'static str>) {
        let Some(p) = self.cartoes.iter_mut().find(|c| c.id == id) else {
            return;
        };
        match dados {
            Ok(d) if !d.mudancas.is_empty() && p.acao == Acao::PrRascunho => {
                p.pode_abrir_pr = true;
                p.pr = Some(d);
            }
            Ok(_) => p.aviso = cortar("Não há alteração para abrir como PR.", 200),
            Err(m) => p.aviso = cortar(m, 200),
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn inserir(
        &mut self,
        ajudante: Ajudante,
        repo: &str,
        numero: u64,
        titulo: &str,
        texto: &str,
        diff: &str,
        terminou: bool,
        agente: &str,
        agora_ms: u64,
    ) -> String {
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
            diff: cortar(diff, MAX_DIFF),
            pode_abrir_pr: false,
            pr: None,
            aviso: String::new(),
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
    pub fn falhou(
        &mut self,
        ajudante: Ajudante,
        repo: &str,
        numero: u64,
        titulo: &str,
        mensagem: &str,
        agora_ms: u64,
    ) -> String {
        let id = self.propor(ajudante, repo, numero, titulo, "", false, "", agora_ms);
        if let Some(p) = self.cartoes.iter_mut().find(|c| c.id == id) {
            // Nada chegou a ser proposto ao dono: o cartão só registra a falha, fora da tabela de cliques.
            p.estado = CardState::Failed;
            p.recibo = Some(Recibo {
                desfecho: CardState::Failed,
                mensagem: cortar(mensagem, 200),
                em_ms: agora_ms,
                publicado: false,
                link: None,
            });
        }
        id
    }

    /// Aguardando que passou do prazo vira expirado.
    pub fn expirar(&mut self, agora_ms: u64) {
        for p in self
            .cartoes
            .iter_mut()
            .filter(|p| p.estado == CardState::Awaiting && agora_ms >= p.prazo_ms)
        {
            if mudar(p, CardState::Expired) {
                p.recibo = Some(Recibo {
                    desfecho: CardState::Expired,
                    mensagem: "O prazo acabou sem o seu clique; nada foi publicado.".into(),
                    em_ms: agora_ms,
                    publicado: false,
                    link: None,
                });
            }
        }
    }

    /// O dono descarta a proposta: aguardando → negado, sem publicar.
    pub fn descartar(&mut self, id: &str, agora_ms: u64) -> Result<(), &'static str> {
        let p = self
            .cartoes
            .iter_mut()
            .find(|c| c.id == id)
            .ok_or("Proposal not found.")?;
        if !mudar(p, CardState::Denied) {
            return Err("This proposal was already decided.");
        }
        p.recibo = Some(Recibo {
            desfecho: CardState::Denied,
            mensagem: "Descartada por você; nada foi publicado.".into(),
            em_ms: agora_ms,
            publicado: false,
            link: None,
        });
        Ok(())
    }

    /// O dono (ou o Autônomo) vai publicar este cartão: aguardando → permitido → executando, uma vez só.
    /// Devolve o que precisa para publicar. Cartão já decidido, expirado, sem texto ou de uma ação que
    /// não é comentário (o PR em rascunho da J12.5 tem o caminho próprio de `abrir_pr`) é recusado sem mudar de estado.
    pub fn iniciar_publicacao(&mut self, id: &str, agora_ms: u64) -> Result<Alvo, &'static str> {
        self.expirar(agora_ms);
        let p = self
            .cartoes
            .iter_mut()
            .find(|c| c.id == id)
            .ok_or("Proposal not found.")?;
        if !p.acao.e_comentario() {
            return Err("This kind of proposal cannot be published from here yet.");
        }
        if p.estado != CardState::Awaiting {
            return Err("This proposal was already decided.");
        }
        if p.corpo.trim().is_empty() {
            return Err("This proposal has no text to publish.");
        }
        if !mudar(p, CardState::Allowed) || !mudar(p, CardState::Executing) {
            return Err("This proposal was already decided.");
        }
        Ok(Alvo {
            repo: p.repo.clone(),
            numero: p.numero,
            acao: p.acao,
            corpo: p.corpo.clone(),
            terminou: p.terminou,
        })
    }

    /// O PR em rascunho do cartão, antes do clique de risco alto: só confere e devolve o que a abertura precisa.
    /// Não muda o estado: sem clique, ou com o clique negado, o cartão continua esperando.
    pub fn preparar_pr(&mut self, id: &str, agora_ms: u64) -> Result<AlvoPr, &'static str> {
        self.expirar(agora_ms);
        let p = self
            .cartoes
            .iter()
            .find(|c| c.id == id)
            .ok_or("Proposal not found.")?;
        if p.acao != Acao::PrRascunho || !p.pode_abrir_pr {
            return Err("This proposal cannot open a draft PR.");
        }
        if p.estado != CardState::Awaiting {
            return Err("This proposal was already decided.");
        }
        let dados =
            p.pr.clone()
                .ok_or("This proposal cannot open a draft PR.")?;
        Ok(AlvoPr {
            repo: p.repo.clone(),
            corpo: p.corpo.clone(),
            dados,
        })
    }

    /// Depois do clique: aguardando → permitido → executando, uma vez só. A partir daqui o cartão só termina
    /// em confirmado, falhou ou indeterminado (`concluir`), nunca volta a esperar.
    pub fn iniciar_pr(&mut self, id: &str, agora_ms: u64) -> Result<(), &'static str> {
        self.expirar(agora_ms);
        let p = self
            .cartoes
            .iter_mut()
            .find(|c| c.id == id)
            .ok_or("Proposal not found.")?;
        if p.acao != Acao::PrRascunho || p.pr.is_none() || p.estado != CardState::Awaiting {
            return Err("This proposal was already decided.");
        }
        if !mudar(p, CardState::Allowed) || !mudar(p, CardState::Executing) {
            return Err("This proposal was already decided.");
        }
        Ok(())
    }

    /// O desfecho da publicação: executando → confirmado, falhou ou indeterminado, sempre com recibo.
    /// O link só entra no recibo de um cartão confirmado.
    pub fn concluir(
        &mut self,
        id: &str,
        para: CardState,
        mensagem: &str,
        link: Option<String>,
        agora_ms: u64,
    ) -> Result<(), &'static str> {
        let p = self
            .cartoes
            .iter_mut()
            .find(|c| c.id == id)
            .ok_or("Proposal not found.")?;
        if !matches!(
            para,
            CardState::Confirmed | CardState::Failed | CardState::Indeterminate
        ) || !mudar(p, para)
        {
            return Err("This proposal was already decided.");
        }
        let confirmado = para == CardState::Confirmed;
        p.recibo = Some(Recibo {
            desfecho: para,
            mensagem: cortar(mensagem, 300),
            em_ms: agora_ms,
            publicado: confirmado,
            link: if confirmado { link } else { None },
        });
        Ok(())
    }

    /// Uma nota sobre o cartão que continua esperando o dono (o limite do dia, por exemplo).
    pub fn avisar(&mut self, id: &str, aviso: &str) {
        if let Some(p) = self.cartoes.iter_mut().find(|c| c.id == id) {
            p.aviso = cortar(aviso, 200);
        }
    }

    /// O cartão mais novo deste ajudante neste alvo.
    pub fn id_de(&self, repo: &str, numero: u64, ajudante: Ajudante) -> Option<String> {
        self.cartoes
            .iter()
            .rev()
            .find(|c| {
                c.repo.eq_ignore_ascii_case(repo)
                    && c.numero == numero
                    && c.ajudante == rotulo(ajudante)
            })
            .map(|c| c.id.clone())
    }

    /// Mais nova primeiro.
    pub fn lista(&mut self, agora_ms: u64) -> Vec<Proposta> {
        self.expirar(agora_ms);
        self.cartoes.iter().rev().cloned().collect()
    }

    #[allow(dead_code)]
    pub fn tem(&self, repo: &str, numero: u64, ajudante: Ajudante) -> bool {
        self.id_de(repo, numero, ajudante).is_some()
    }

    #[allow(dead_code)]
    pub fn esperando(&self) -> usize {
        self.cartoes
            .iter()
            .filter(|c| c.estado == CardState::Awaiting)
            .count()
    }
}

pub static FILA: Mutex<Fila> = Mutex::new(Fila {
    cartoes: Vec::new(),
    contador: 0,
});

pub fn com_fila<R>(f: impl FnOnce(&mut Fila) -> R) -> R {
    f(&mut FILA.lock().unwrap_or_else(PoisonError::into_inner))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_proposta_nasce_aguardando_com_o_texto_congelado_e_sem_publicar() {
        let mut f = Fila::default();
        let id = f.propor(
            Ajudante::Revisor,
            "dono/repo",
            7,
            "título",
            "  texto da revisão  ",
            true,
            "claude",
            1000,
        );
        let l = f.lista(1000);
        assert_eq!(l.len(), 1);
        assert_eq!(
            (l[0].id.as_str(), l[0].estado, l[0].acao),
            (id.as_str(), CardState::Awaiting, Acao::ComentarPr)
        );
        assert_eq!(
            (l[0].corpo.as_str(), l[0].acao_id, l[0].prazo_ms),
            ("texto da revisão", "comentar_pr", 1000 + PRAZO_MS)
        );
        assert!(l[0].recibo.is_none());
        let t = f.propor(
            Ajudante::Triagem,
            "dono/repo",
            8,
            "i",
            "resposta",
            true,
            "codex",
            1001,
        );
        assert_eq!(f.lista(1001)[0].acao, Acao::ComentarIssue);
        assert_ne!(id, t);
        assert!(
            f.tem("DONO/repo", 7, Ajudante::Revisor) && !f.tem("dono/repo", 7, Ajudante::Triagem)
        );
    }

    #[test]
    fn o_dono_descarta_uma_vez_e_o_recibo_diz_que_nada_saiu() {
        let mut f = Fila::default();
        let id = f.propor(
            Ajudante::Revisor,
            "dono/repo",
            7,
            "t",
            "x",
            true,
            "claude",
            0,
        );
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
        f.propor(
            Ajudante::Revisor,
            "dono/repo",
            7,
            "t",
            "x",
            true,
            "claude",
            0,
        );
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
        f.propor(
            Ajudante::Revisor,
            "dono/repo",
            7,
            "t",
            "parcial",
            false,
            "claude",
            0,
        );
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
        f.propor(
            Ajudante::Revisor,
            "dono/repo",
            7,
            "linha1\nlinha2\u{7}",
            "a\u{0}b\nc",
            true,
            "claude",
            0,
        );
        let c = f.lista(0).remove(0);
        assert_eq!(
            (c.titulo.as_str(), c.corpo.as_str()),
            ("linha1 linha2", "ab\nc")
        );
        let json = serde_json::to_value(&c).unwrap();
        assert!(
            json.get("acao").is_none()
                && json["acaoId"] == "comentar_pr"
                && json["estado"] == "awaiting"
        );
    }

    #[test]
    fn este_arquivo_nao_tem_caminho_para_publicar() {
        let codigo = include_str!("fila.rs")
            .split("#[cfg(test)]")
            .next()
            .unwrap();
        for proibido in [
            "reqwest",
            "Command::new",
            "despachar",
            "Portas",
            "publicar(",
        ] {
            assert!(!codigo.contains(proibido), "{proibido}");
        }
    }

    #[test]
    fn publicar_passa_por_aguardando_permitido_executando_uma_vez_so() {
        let mut f = Fila::default();
        let id = f.propor(
            Ajudante::Revisor,
            "dono/repo",
            7,
            "t",
            "texto",
            true,
            "claude",
            0,
        );
        let alvo = f.iniciar_publicacao(&id, 5).unwrap();
        assert_eq!(
            (
                alvo.repo.as_str(),
                alvo.numero,
                alvo.acao,
                alvo.corpo.as_str()
            ),
            ("dono/repo", 7, Acao::ComentarPr, "texto")
        );
        assert_eq!(f.lista(5)[0].estado, CardState::Executing);
        // Clique duplo, ou o Autônomo e o dono ao mesmo tempo: o segundo não publica de novo.
        assert!(f.iniciar_publicacao(&id, 6).is_err());
        assert!(f.descartar(&id, 6).is_err());
        f.concluir(
            &id,
            CardState::Confirmed,
            "Publicado.",
            Some("https://github.com/dono/repo/pull/7#issuecomment-1".into()),
            7,
        )
        .unwrap();
        let r = f.lista(7).remove(0).recibo.unwrap();
        assert!(
            r.publicado
                && r.link.as_deref() == Some("https://github.com/dono/repo/pull/7#issuecomment-1")
        );
        assert!(
            f.concluir(&id, CardState::Failed, "x", None, 8).is_err(),
            "decidido não muda de novo"
        );
    }

    #[test]
    fn so_o_confirmado_leva_link_e_publicado() {
        let mut f = Fila::default();
        for (para, esperado) in [
            (CardState::Indeterminate, false),
            (CardState::Failed, false),
        ] {
            let id = f.propor(Ajudante::Triagem, "dono/repo", 1, "t", "x", true, "c", 0);
            f.iniciar_publicacao(&id, 1).unwrap();
            f.concluir(&id, para, "não deu", Some("https://github.com/x".into()), 2)
                .unwrap();
            let r = f
                .lista(2)
                .into_iter()
                .find(|c| c.id == id)
                .unwrap()
                .recibo
                .unwrap();
            assert_eq!((r.publicado, r.link), (esperado, None));
        }
        let id = f.propor(Ajudante::Triagem, "dono/repo", 2, "t", "x", true, "c", 0);
        assert!(f
            .concluir(&id, CardState::Confirmed, "sem ter executado", None, 1)
            .is_err());
        assert!(f
            .concluir(&id, CardState::Denied, "estado que não é desfecho", None, 1)
            .is_err());
    }

    #[test]
    fn cartao_vencido_vazio_ou_de_pr_em_rascunho_nao_publica() {
        let mut f = Fila::default();
        let vencido = f.propor(Ajudante::Revisor, "dono/repo", 1, "t", "x", true, "c", 0);
        assert!(f.iniciar_publicacao(&vencido, PRAZO_MS).is_err());
        assert_eq!(
            f.lista(PRAZO_MS)
                .iter()
                .find(|c| c.id == vencido)
                .unwrap()
                .estado,
            CardState::Expired
        );
        let vazio = f.propor(Ajudante::Revisor, "dono/repo", 2, "t", "   ", true, "c", 0);
        assert!(f.iniciar_publicacao(&vazio, 1).is_err());
        assert_eq!(
            f.lista(1).iter().find(|c| c.id == vazio).unwrap().estado,
            CardState::Awaiting
        );
        let correcao = f.propor_correcao(
            "dono/repo",
            "CI falhou",
            "explicação",
            "diff --git a/x b/x",
            true,
            "claude",
            0,
        );
        assert!(
            f.iniciar_publicacao(&correcao, 1).is_err(),
            "PR em rascunho não abre daqui"
        );
        let c = f.lista(1).into_iter().find(|c| c.id == correcao).unwrap();
        assert_eq!(
            (c.estado, c.acao, c.numero, c.diff.as_str()),
            (
                CardState::Awaiting,
                Acao::PrRascunho,
                0,
                "diff --git a/x b/x"
            )
        );
        assert!(f.iniciar_publicacao("nao-existe", 1).is_err());
    }

    #[test]
    fn o_aviso_fica_no_cartao_que_continua_esperando() {
        let mut f = Fila::default();
        let id = f.propor(Ajudante::Revisor, "dono/repo", 1, "t", "x", true, "c", 0);
        f.avisar(&id, "Limite do dia atingido.");
        let c = f.lista(0).remove(0);
        assert_eq!(
            (c.estado, c.aviso.as_str()),
            (CardState::Awaiting, "Limite do dia atingido.")
        );
        assert_eq!(f.id_de("DONO/repo", 1, Ajudante::Revisor), Some(id));
    }
}
