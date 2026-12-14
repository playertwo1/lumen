//! J12.7 e a lógica pura da J12.6: o que um ajudante pode publicar e quando precisa de clique.
//!
//! Só existem três ações, num enum fechado: comentar numa PR, comentar numa issue e abrir uma PR em
//! rascunho. Não há variante, função nem rota para mesclar, empurrar para a branch principal,
//! aprovar PR, fechar issue, apagar branch ou mandar correio eletrônico, nem no Autônomo. Um teste lista as
//! variantes e outro varre o código deste arquivo atrás dessas ações.
//!
//! A decisão (`decidir`) e o contador do dia são puros (o contador só toca o arquivo quando
//! pedem). A publicação de verdade, com o token do dono, está em `publicar.rs` (J12.6); `Portas` e
//! `despachar` ficam como a forma testada da regra.

use std::collections::HashMap;
use std::path::Path;

use serde::{Deserialize, Serialize};

/// Comentários que o Autônomo publica sozinho por repositório e por dia; o seguinte vira rascunho.
pub const LIMITE_DIARIO: u32 = 10;

/// Toda branch que o Lumen cria (J12.5, PR em rascunho do conserta CI) começa assim e termina no número
/// da execução que falhou. Nenhuma outra branch é criada, e nenhuma existente é tocada.
pub const PREFIXO_BRANCH_CI: &str = "lumen/conserta-ci-";

/// O nome da branch nova de uma execução.
pub fn nome_da_branch_ci(run_id: i64) -> Option<String> {
    (run_id > 0).then(|| format!("{PREFIXO_BRANCH_CI}{run_id}"))
}

/// Este nome pode ser criado? Só o prefixo do Lumen seguido de dígitos, e nunca a branch padrão do
/// repositório (nem `main` ou `master`, que o prefixo já exclui).
pub fn branch_nova_permitida(nome: &str, padrao: &str) -> bool {
    let Some(numero) = nome.strip_prefix(PREFIXO_BRANCH_CI) else {
        return false;
    };
    !numero.is_empty()
        && numero.len() <= 19
        && numero.bytes().all(|b| b.is_ascii_digit())
        && !nome.eq_ignore_ascii_case(padrao)
        && !matches!(nome, "main" | "master")
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Acao {
    ComentarPr,
    ComentarIssue,
    PrRascunho,
}

impl Acao {
    pub fn id(self) -> &'static str {
        match self {
            Acao::ComentarPr => "comentar_pr",
            Acao::ComentarIssue => "comentar_issue",
            Acao::PrRascunho => "pr_rascunho",
        }
    }

    pub fn e_comentario(self) -> bool {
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
/// no horário local), então o contador não lê relógio. Desde a J12.6 ele vive num arquivo
/// (`contador.json`): quem publica grava a reserva ANTES de falar com o GitHub, e reiniciar o app não
/// devolve o limite do dia.
#[derive(Default, Debug, Serialize, Deserialize)]
#[serde(default)]
pub struct Contador {
    por_repo: HashMap<String, (String, u32)>,
}

const ARQUIVO_CONTADOR: &str = "contador.json";
/// Repositórios guardados no arquivo; só o dia corrente fica, então o teto nunca é atingido de verdade.
const MAX_CONTADOR: usize = 100;

impl Contador {
    pub fn hoje(&self, repo: &str, dia: &str) -> u32 {
        match self.por_repo.get(&repo.to_ascii_lowercase()) {
            Some((d, n)) if d == dia => *n,
            _ => 0,
        }
    }

    /// Soma um ao dia do repositório. Quem ficou de dias anteriores sai.
    pub fn contar(&mut self, repo: &str, dia: &str) {
        self.por_repo.retain(|_, (d, _)| d == dia);
        let e = self
            .por_repo
            .entry(repo.to_ascii_lowercase())
            .or_insert_with(|| (dia.to_string(), 0));
        e.1 += 1;
    }

    /// Devolve uma reserva que não chegou a virar comentário (o GitHub recusou de forma clara).
    pub fn liberar(&mut self, repo: &str, dia: &str) {
        if let Some((d, n)) = self.por_repo.get_mut(&repo.to_ascii_lowercase()) {
            if d == dia {
                *n = n.saturating_sub(1);
            }
        }
    }

    /// Arquivo ausente ou ilegível é contador zerado. Linha adulterada (dia que não é data, repositório
    /// inválido) não entra.
    pub fn carregar_de(dir: &Path) -> Contador {
        let mut c: Contador = std::fs::read(dir.join(ARQUIVO_CONTADOR))
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();
        c.por_repo.retain(|repo, (dia, _)| {
            super::config::limpar_repo(repo).is_ok()
                && dia.len() == 10
                && dia.bytes().all(|b| b.is_ascii_digit() || b == b'-')
        });
        while c.por_repo.len() > MAX_CONTADOR {
            let Some(k) = c.por_repo.keys().next().cloned() else {
                break;
            };
            c.por_repo.remove(&k);
        }
        c
    }

    /// Grava por um temporário e uma troca.
    pub fn salvar_em(&self, dir: &Path) -> Result<(), String> {
        let bytes = serde_json::to_vec(self).map_err(|e| e.to_string())?;
        crate::tasks::store::write_atomic(&dir.join(ARQUIVO_CONTADOR), &bytes)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const TODAS_ACOES: [Acao; 3] = [Acao::ComentarPr, Acao::ComentarIssue, Acao::PrRascunho];

    #[test]
    fn so_existem_as_tres_acoes_permitidas() {
        let ids: Vec<&str> = TODAS_ACOES.iter().map(|a| a.id()).collect();
        assert_eq!(ids, ["comentar_pr", "comentar_issue", "pr_rascunho"]);
        // O match exaustivo abaixo deixa de compilar se surgir uma variante nova sem entrar na lista.
        for a in TODAS_ACOES {
            match a {
                Acao::ComentarPr | Acao::ComentarIssue | Acao::PrRascunho => {}
            }
        }
    }

    #[test]
    fn o_codigo_de_publicacao_nao_tem_caminho_para_as_acoes_proibidas() {
        let codigo = include_str!("publicacao.rs")
            .split("#[cfg(test)]")
            .next()
            .unwrap()
            .to_ascii_lowercase();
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
            assert!(
                !codigo.contains(termo.as_str()),
                "o código de publicação cita {termo:?}"
            );
        }
    }

    #[test]
    fn so_o_prefixo_do_lumen_com_numero_e_nunca_a_branch_padrao_pode_ser_criado() {
        assert_eq!(
            nome_da_branch_ci(42).as_deref(),
            Some("lumen/conserta-ci-42")
        );
        assert_eq!(nome_da_branch_ci(0), None);
        assert_eq!(nome_da_branch_ci(-3), None);
        assert!(branch_nova_permitida("lumen/conserta-ci-42", "main"));
        for ruim in [
            "main",
            "master",
            "develop",
            "",
            "lumen/conserta-ci-",
            "lumen/conserta-ci-4x",
            "lumen/conserta-ci-4/../x",
            "lumen/conserta-ci--1",
            "Lumen/conserta-ci-1",
            "x/lumen/conserta-ci-1",
            "lumen/conserta-ci-1 ",
            "refs/heads/lumen/conserta-ci-1",
            "lumen/conserta-ci-99999999999999999999",
        ] {
            assert!(!branch_nova_permitida(ruim, "main"), "{ruim:?}");
        }
        // Mesmo com o nome certo, não vale se for a branch padrão do repositório.
        assert!(!branch_nova_permitida(
            "lumen/conserta-ci-42",
            "lumen/conserta-ci-42"
        ));
        assert!(!branch_nova_permitida(
            "lumen/conserta-ci-42",
            "LUMEN/conserta-ci-42"
        ));
    }

    #[test]
    fn repositorio_sem_autonomo_nunca_publica_sem_clique() {
        let c = Contador::default();
        for a in TODAS_ACOES {
            assert_eq!(
                decidir(false, a, c.hoje("dono/repo", "2026-12-06")),
                Decisao::Rascunho(Motivo::SemAutonomo)
            );
        }
        assert_eq!(c.hoje("dono/repo", "2026-12-06"), 0);
    }

    #[test]
    fn pr_em_rascunho_exige_clique_ate_no_autonomo() {
        let c = Contador::default();
        assert_eq!(
            decidir(true, Acao::PrRascunho, c.hoje("dono/repo", "2026-12-06")),
            Decisao::Rascunho(Motivo::ExigeClique)
        );
    }

    #[test]
    fn o_decimo_primeiro_comentario_do_dia_vira_rascunho() {
        let mut c = Contador::default();
        for i in 0..LIMITE_DIARIO {
            let a = if i % 2 == 0 {
                Acao::ComentarPr
            } else {
                Acao::ComentarIssue
            };
            assert_eq!(
                decidir(true, a, c.hoje("dono/repo", "2026-12-06")),
                Decisao::PublicarSozinho,
                "{i}"
            );
            c.contar("dono/repo", "2026-12-06");
        }
        assert_eq!(
            decidir(true, Acao::ComentarPr, c.hoje("dono/repo", "2026-12-06")),
            Decisao::Rascunho(Motivo::LimiteDiario)
        );
        // Outro repositório tem o seu próprio limite; no dia seguinte o contador recomeça.
        assert_eq!(
            decidir(true, Acao::ComentarPr, c.hoje("dono/outro", "2026-12-06")),
            Decisao::PublicarSozinho
        );
        assert_eq!(
            decidir(true, Acao::ComentarPr, c.hoje("dono/repo", "2026-12-07")),
            Decisao::PublicarSozinho
        );
    }

    #[test]
    fn o_limite_e_por_repositorio_sem_distinguir_maiusculas() {
        let mut c = Contador::default();
        for _ in 0..LIMITE_DIARIO {
            c.contar("dono/repo", "d");
        }
        assert_eq!(
            decidir(true, Acao::ComentarPr, c.hoje("DONO/Repo", "d")),
            Decisao::Rascunho(Motivo::LimiteDiario)
        );
    }

    fn pasta_de_teste(nome: &str) -> std::path::PathBuf {
        let p = std::env::temp_dir().join(format!("lumen-j12-{nome}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&p);
        p
    }

    #[test]
    fn o_contador_sobrevive_a_reiniciar_e_o_decimo_primeiro_continua_rascunho() {
        let dir = pasta_de_teste("contador");
        let mut c = Contador::default();
        for _ in 0..LIMITE_DIARIO {
            c.contar("dono/repo", "2026-12-06");
        }
        c.salvar_em(&dir).unwrap();
        // "Reiniciar": outro contador lido do arquivo.
        let depois = Contador::carregar_de(&dir);
        assert_eq!(depois.hoje("DONO/repo", "2026-12-06"), LIMITE_DIARIO);
        assert_eq!(
            decidir(
                true,
                Acao::ComentarPr,
                depois.hoje("dono/repo", "2026-12-06")
            ),
            Decisao::Rascunho(Motivo::LimiteDiario)
        );
        // No dia seguinte recomeça, e o dia antigo sai do arquivo.
        let mut c2 = depois;
        c2.contar("dono/repo", "2026-12-07");
        assert_eq!(c2.hoje("dono/repo", "2026-12-07"), 1);
        assert_eq!(c2.hoje("dono/repo", "2026-12-06"), 0);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn contador_ausente_ou_adulterado_nao_liga_nada_nem_quebra() {
        let dir = pasta_de_teste("adulterado");
        assert_eq!(
            Contador::carregar_de(&dir).hoje("dono/repo", "2026-12-06"),
            0
        );
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("contador.json"), "isto não é json").unwrap();
        assert_eq!(
            Contador::carregar_de(&dir).hoje("dono/repo", "2026-12-06"),
            0
        );
        std::fs::write(dir.join("contador.json"), r#"{"por_repo":{"dono/repo;x":["2026-12-06",3],"dono/ok":["abc-def-gh",3],"dono/bom":["2026-12-06",4]}}"#).unwrap();
        let c = Contador::carregar_de(&dir);
        assert_eq!(c.hoje("dono/bom", "2026-12-06"), 4);
        assert_eq!(c.hoje("dono/ok", "abc-def-gh"), 0);
        assert_eq!(c.hoje("dono/repo;x", "2026-12-06"), 0);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn liberar_devolve_uma_reserva_so_do_mesmo_dia() {
        let mut c = Contador::default();
        c.contar("dono/repo", "d1");
        c.liberar("dono/repo", "d2");
        assert_eq!(c.hoje("dono/repo", "d1"), 1);
        c.liberar("dono/repo", "d1");
        c.liberar("dono/repo", "d1");
        assert_eq!(c.hoje("dono/repo", "d1"), 0);
    }
}
