//! J12.7 e a lógica pura da J12.6: o que um ajudante pode publicar e quando precisa de clique.
//!
//! Só existem três ações, num enum fechado: comentar numa PR, comentar numa issue e abrir uma PR em
//! rascunho. Não há variante, função nem rota para mesclar, empurrar para a branch principal,
//! aprovar PR, fechar issue, apagar branch ou mandar correio eletrônico, nem no Autônomo. Um teste lista as
//! variantes e outro varre o código deste arquivo atrás dessas ações.
//!
//! A decisão (`decidir`) e o contador do dia são puros. A publicação de verdade (o `gh` do dono) vem
//! na J12.6, por trás de `Portas`; aqui só há o fake dos testes.

use std::collections::HashMap;

/// Comentários que o Autônomo publica sozinho por repositório e por dia; o seguinte vira rascunho.
pub const LIMITE_DIARIO: u32 = 10;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Acao {
    ComentarPr,
    ComentarIssue,
    PrRascunho,
}

impl Acao {
    /// Todas as ações que existem. Acrescentar uma variante sem passar por aqui quebra o teste.
    pub const TODAS: [Acao; 3] = [Acao::ComentarPr, Acao::ComentarIssue, Acao::PrRascunho];

    pub fn id(self) -> &'static str {
        match self {
            Acao::ComentarPr => "comentar_pr",
            Acao::ComentarIssue => "comentar_issue",
            Acao::PrRascunho => "pr_rascunho",
        }
    }

    fn e_comentario(self) -> bool {
        matches!(self, Acao::ComentarPr | Acao::ComentarIssue)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Motivo {
    /// O repositório não ligou o Autônomo: tudo espera o clique do dono.
    SemAutonomo,
    /// O Autônomo já publicou o limite do dia neste repositório.
    LimiteDiario,
    /// PR em rascunho é risco alto (J12.0): sempre com clique, até no Autônomo.
    ExigeClique,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Decisao {
    PublicarSozinho,
    Rascunho(Motivo),
}

/// Decide sem tocar em nada. `hoje` é quantos comentários o Autônomo já publicou hoje no repositório.
pub fn decidir(autonomo: bool, acao: Acao, hoje: u32) -> Decisao {
    if !autonomo {
        return Decisao::Rascunho(Motivo::SemAutonomo);
    }
    if !acao.e_comentario() {
        return Decisao::Rascunho(Motivo::ExigeClique);
    }
    if hoje >= LIMITE_DIARIO {
        return Decisao::Rascunho(Motivo::LimiteDiario);
    }
    Decisao::PublicarSozinho
}

/// Quantos comentários o Autônomo publicou por repositório no dia. O dia vem de fora (`AAAA-MM-DD`
/// no horário local), então o contador não lê relógio. Só vale em memória até a J12.6 decidir o
/// arquivo; reiniciar o app zera, e por isso a J12.6 grava antes de publicar.
#[derive(Default, Debug)]
pub struct Contador {
    por_repo: HashMap<String, (String, u32)>,
}

impl Contador {
    pub fn hoje(&self, repo: &str, dia: &str) -> u32 {
        match self.por_repo.get(&repo.to_ascii_lowercase()) {
            Some((d, n)) if d == dia => *n,
            _ => 0,
        }
    }

    fn contar(&mut self, repo: &str, dia: &str) {
        let e = self.por_repo.entry(repo.to_ascii_lowercase()).or_insert_with(|| (dia.to_string(), 0));
        if e.0 != dia {
            *e = (dia.to_string(), 0);
        }
        e.1 += 1;
    }
}

#[derive(Clone, Debug)]
pub struct Pedido {
    pub repo: String,
    pub acao: Acao,
    pub texto: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Resultado {
    Publicado,
    Rascunho(Motivo),
}

/// O que toca o GitHub e a ilha. Em produção (J12.6) é o `gh` do dono e o cartão de clique.
pub trait Portas {
    fn publicar(&self, pedido: &Pedido) -> Result<(), String>;
    fn guardar_rascunho(&self, pedido: &Pedido, motivo: Motivo) -> Result<(), String>;
}

/// O único caminho de saída de um ajudante: decide e entrega a uma das duas portas. Só conta no dia
/// o que foi mesmo publicado (falha ao publicar não gasta o limite e nada fica pela metade).
pub fn despachar(portas: &dyn Portas, contador: &mut Contador, autonomo: bool, dia: &str, pedido: &Pedido) -> Result<Resultado, String> {
    match decidir(autonomo, pedido.acao, contador.hoje(&pedido.repo, dia)) {
        Decisao::PublicarSozinho => {
            portas.publicar(pedido)?;
            contador.contar(&pedido.repo, dia);
            Ok(Resultado::Publicado)
        }
        Decisao::Rascunho(motivo) => {
            portas.guardar_rascunho(pedido, motivo)?;
            Ok(Resultado::Rascunho(motivo))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    #[derive(Default)]
    struct Fake {
        publicados: RefCell<Vec<&'static str>>,
        rascunhos: RefCell<Vec<Motivo>>,
        falha: bool,
    }

    impl Portas for Fake {
        fn publicar(&self, p: &Pedido) -> Result<(), String> {
            if self.falha {
                return Err("sem rede".into());
            }
            self.publicados.borrow_mut().push(p.acao.id());
            Ok(())
        }
        fn guardar_rascunho(&self, _: &Pedido, m: Motivo) -> Result<(), String> {
            self.rascunhos.borrow_mut().push(m);
            Ok(())
        }
    }

    fn pedido(acao: Acao) -> Pedido {
        Pedido { repo: "dono/repo".into(), acao, texto: "texto sintético".into() }
    }

    #[test]
    fn so_existem_as_tres_acoes_permitidas() {
        let ids: Vec<&str> = Acao::TODAS.iter().map(|a| a.id()).collect();
        assert_eq!(ids, ["comentar_pr", "comentar_issue", "pr_rascunho"]);
        // O match exaustivo abaixo deixa de compilar se surgir uma variante nova sem entrar na lista.
        for a in Acao::TODAS {
            match a {
                Acao::ComentarPr | Acao::ComentarIssue | Acao::PrRascunho => {}
            }
        }
    }

    #[test]
    fn o_codigo_de_publicacao_nao_tem_caminho_para_as_acoes_proibidas() {
        let codigo = include_str!("publicacao.rs").split("#[cfg(test)]").next().unwrap().to_ascii_lowercase();
        // Cada termo é montado em pedaços para o próprio teste não se achar.
        let proibidos = [
            ["mer", "ge"].concat(),
            ["ap", "prove"].concat(),
            ["pu", "sh"].concat(),
            ["de", "lete"].concat(),
            ["clo", "se"].concat(),
            ["--for", "ce"].concat(),
            ["sm", "tp"].concat(),
            ["send", "_mail"].concat(),
            ["e-", "mail"].concat(),
            ["re", "view_state"].concat(),
        ];
        for termo in &proibidos {
            assert!(!codigo.contains(termo.as_str()), "o código de publicação cita {termo:?}");
        }
    }

    #[test]
    fn repositorio_sem_autonomo_nunca_publica_sem_clique() {
        let fake = Fake::default();
        let mut c = Contador::default();
        for a in Acao::TODAS {
            let r = despachar(&fake, &mut c, false, "2026-12-06", &pedido(a)).unwrap();
            assert_eq!(r, Resultado::Rascunho(Motivo::SemAutonomo));
        }
        assert!(fake.publicados.borrow().is_empty());
        assert_eq!(fake.rascunhos.borrow().len(), 3);
        assert_eq!(c.hoje("dono/repo", "2026-12-06"), 0);
    }

    #[test]
    fn pr_em_rascunho_exige_clique_ate_no_autonomo() {
        let fake = Fake::default();
        let mut c = Contador::default();
        let r = despachar(&fake, &mut c, true, "2026-12-06", &pedido(Acao::PrRascunho)).unwrap();
        assert_eq!(r, Resultado::Rascunho(Motivo::ExigeClique));
        assert!(fake.publicados.borrow().is_empty());
    }

    #[test]
    fn o_decimo_primeiro_comentario_do_dia_vira_rascunho() {
        let fake = Fake::default();
        let mut c = Contador::default();
        for i in 0..LIMITE_DIARIO {
            let a = if i % 2 == 0 { Acao::ComentarPr } else { Acao::ComentarIssue };
            assert_eq!(despachar(&fake, &mut c, true, "2026-12-06", &pedido(a)).unwrap(), Resultado::Publicado, "{i}");
        }
        let r = despachar(&fake, &mut c, true, "2026-12-06", &pedido(Acao::ComentarPr)).unwrap();
        assert_eq!(r, Resultado::Rascunho(Motivo::LimiteDiario));
        assert_eq!(fake.publicados.borrow().len(), 10);
        assert_eq!(fake.rascunhos.borrow().as_slice(), [Motivo::LimiteDiario]);
        // Outro repositório tem o seu próprio limite; no dia seguinte o contador recomeça.
        let outro = Pedido { repo: "dono/outro".into(), ..pedido(Acao::ComentarPr) };
        assert_eq!(despachar(&fake, &mut c, true, "2026-12-06", &outro).unwrap(), Resultado::Publicado);
        assert_eq!(despachar(&fake, &mut c, true, "2026-12-07", &pedido(Acao::ComentarPr)).unwrap(), Resultado::Publicado);
    }

    #[test]
    fn o_limite_e_por_repositorio_sem_distinguir_maiusculas() {
        let fake = Fake::default();
        let mut c = Contador::default();
        for _ in 0..LIMITE_DIARIO {
            despachar(&fake, &mut c, true, "d", &pedido(Acao::ComentarPr)).unwrap();
        }
        let p = Pedido { repo: "DONO/Repo".into(), ..pedido(Acao::ComentarPr) };
        assert_eq!(despachar(&fake, &mut c, true, "d", &p).unwrap(), Resultado::Rascunho(Motivo::LimiteDiario));
    }

    #[test]
    fn falha_ao_publicar_nao_gasta_o_limite() {
        let fake = Fake { falha: true, ..Fake::default() };
        let mut c = Contador::default();
        assert!(despachar(&fake, &mut c, true, "d", &pedido(Acao::ComentarPr)).is_err());
        assert_eq!(c.hoje("dono/repo", "d"), 0);
    }
}
