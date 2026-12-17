//! Auxiliares internos compartilhados entre os ajudantes (`conserta` e `trabalho`):
//! execução no executor com recuo para `HEAD`, mapeamento de agente e erro, e linha de registro
//! redigida.

use std::path::Path;

use super::config::Ajudante;
use super::executor::{executar, executar_com_diff, Erro, Pedido, Processos, Resultado};
use crate::delegar::Preferencia;
use crate::launch::LaunchAgent;
use crate::proativo::estado::hash_id;

/// Dados de entrada para rodar um ajudante no executor com recuo único para `HEAD`.
pub(super) struct Execucao<'a> {
    pub ajudante: Ajudante,
    pub repo: &'a str,
    pub repo_local: &'a Path,
    pub referencia: &'a str,
    pub instrucao: &'a str,
    pub chave: &'a str,
    pub agora_ms: u64,
    pub com_diff: bool,
}

pub(super) fn agente(a: LaunchAgent) -> &'static str {
    if a == LaunchAgent::Codex {
        "Codex"
    } else {
        "Claude Code"
    }
}

pub(super) fn mensagem(e: &Erro) -> String {
    match e {
        Erro::Entrada(m) => format!("Pedido recusado: {m}."),
        Erro::SemAgente(_) => "Nenhum CLI disponível.".into(),
        Erro::Git(_) => "Não consegui preparar a cópia do repositório.".into(),
        Erro::Cli(_) => "O ajudante não terminou (tempo ou erro do CLI).".into(),
    }
}

/// Executa o pedido no executor (com ou sem leitura do diff). Se o `git` falhar ao preparar uma
/// referência que não seja `HEAD`, tenta uma única vez em `HEAD`.
pub(super) fn executar_com_fallback(
    proc_: &dyn Processos,
    base: &Path,
    entrada: &Execucao<'_>,
) -> Result<Resultado, Erro> {
    let id = hash_id("aj", &format!("{}:{}", entrada.chave, entrada.agora_ms));
    let pedido = |referencia: &str| Pedido {
        ajudante: entrada.ajudante,
        repo: entrada.repo.to_string(),
        repo_local: entrada.repo_local.to_path_buf(),
        referencia: referencia.to_string(),
        instrucao: entrada.instrucao.to_string(),
        preferencia: Preferencia::Auto,
        id: id.clone(),
    };
    let rodar = |referencia: &str| {
        let p = pedido(referencia);
        if entrada.com_diff {
            executar_com_diff(proc_, base, &p)
        } else {
            executar(proc_, base, &p)
        }
    };
    let mut r = rodar(entrada.referencia);
    if matches!(r, Err(Erro::Git(_))) && entrada.referencia != "HEAD" {
        r = rodar("HEAD");
    }
    r
}

/// A linha do registro local: só ajudante, hash do repositório e resultado.
pub(super) fn linha_de_registro(ajudante: Ajudante, repo: &str, resultado: &str) -> String {
    let quem = match ajudante {
        Ajudante::Revisor => "revisor",
        Ajudante::Triagem => "triagem",
        Ajudante::ConsertaCi => "conserta-ci",
    };
    format!(
        "ajudantes: {quem} {} {resultado}",
        hash_id("repo", &repo.to_ascii_lowercase())
    )
}

#[cfg(test)]
pub(super) mod testes {
    use std::cell::RefCell;
    use std::path::{Path, PathBuf};

    use super::super::executor::{Comando, Processos, Saida};
    use crate::delegar::Cota;
    use crate::launch::LaunchAgent;

    #[derive(Default)]
    pub(in crate::ajudantes) struct FakeProcessos {
        pub chamadas: RefCell<Vec<Comando>>,
        pub sem_cli: bool,
        pub cli_estoura: bool,
        /// Se definido, `git worktree add` falha com código 128 quando os argumentos contêm esta referência.
        pub git_falha_ref: Option<String>,
        pub texto_cli: String,
        pub diff_git: String,
        pub raw_git: String,
        pub arquivo: Option<Vec<u8>>,
    }

    impl Processos for FakeProcessos {
        fn agentes_instalados(&self) -> Vec<LaunchAgent> {
            if self.sem_cli {
                vec![]
            } else {
                vec![LaunchAgent::Claude]
            }
        }

        fn cotas(&self) -> (Cota, Cota) {
            let boa = Cota {
                sessao: Some(20.0),
                semana: Some(20.0),
                velha: false,
            };
            (boa, boa)
        }

        fn programa(&self, _: LaunchAgent) -> Option<(PathBuf, Vec<String>)> {
            Some((PathBuf::from("claude"), vec![]))
        }

        fn programa_git(&self) -> Option<PathBuf> {
            Some(PathBuf::from("git"))
        }

        fn nomes_do_ambiente(&self) -> Vec<String> {
            vec!["GH_TOKEN".into(), "PATH".into()]
        }

        fn rodar(&self, c: &Comando) -> Result<Saida, String> {
            self.chamadas.borrow_mut().push(c.clone());
            let e_git = c.programa == Path::new("git");
            let args = c.args.join(" ");
            if e_git
                && args.contains("worktree add")
                && self
                    .git_falha_ref
                    .as_deref()
                    .is_some_and(|r| c.args.iter().any(|a| a == r))
            {
                return Ok(Saida {
                    codigo: Some(128),
                    texto: String::new(),
                });
            }
            if !e_git && self.cli_estoura {
                return Err("o prazo acabou".into());
            }
            if e_git && args.contains("--raw") {
                return Ok(Saida {
                    codigo: Some(0),
                    texto: self.raw_git.clone(),
                });
            }
            let texto = if !e_git {
                self.texto_cli.clone()
            } else if args.contains("diff --cached") {
                self.diff_git.clone()
            } else {
                String::new()
            };
            Ok(Saida {
                codigo: Some(0),
                texto,
            })
        }

        fn ler_arquivo(&self, _: &Path, _: usize) -> Result<Vec<u8>, String> {
            self.arquivo
                .clone()
                .ok_or_else(|| "sem leitura de arquivos".into())
        }
    }

    pub(in crate::ajudantes) fn base() -> PathBuf {
        PathBuf::from(if cfg!(windows) {
            "C:/dados/lumen"
        } else {
            "/dados/lumen"
        })
    }
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use super::testes::{base, FakeProcessos};
    use super::*;

    fn repo_local() -> PathBuf {
        PathBuf::from(if cfg!(windows) {
            "C:/sintetico/repo"
        } else {
            "/sintetico/repo"
        })
    }

    #[test]
    fn agente_e_mensagem_preservam_rotulos() {
        assert_eq!(agente(LaunchAgent::Codex), "Codex");
        assert_eq!(agente(LaunchAgent::Claude), "Claude Code");

        assert_eq!(
            mensagem(&Erro::Entrada("referência inválida")),
            "Pedido recusado: referência inválida."
        );
        assert_eq!(
            mensagem(&Erro::SemAgente("x".into())),
            "Nenhum CLI disponível."
        );
        assert_eq!(
            mensagem(&Erro::Git("x".into())),
            "Não consegui preparar a cópia do repositório."
        );
        assert_eq!(
            mensagem(&Erro::Cli("x".into())),
            "O ajudante não terminou (tempo ou erro do CLI)."
        );
    }

    #[test]
    fn linha_de_registro_mapeia_todos_os_ajudantes_sem_vazar_repo() {
        for (ajudante, esperado) in [
            (Ajudante::Revisor, "revisor"),
            (Ajudante::Triagem, "triagem"),
            (Ajudante::ConsertaCi, "conserta-ci"),
        ] {
            let a = linha_de_registro(ajudante, "Dono/Repo", "proposta");
            let b = linha_de_registro(ajudante, "dono/repo", "proposta");
            assert_eq!(a, b);
            assert!(
                a.starts_with(&format!("ajudantes: {esperado} repo-")),
                "{a}"
            );
            assert!(a.ends_with(" proposta"), "{a}");
            assert!(!a.contains("dono") && !a.contains("Dono"));
        }
    }

    #[test]
    fn nao_repete_quando_referencia_ja_e_head_ou_erro_nao_e_git() {
        // Referência já é HEAD e git falha: não tenta uma segunda vez.
        let f = FakeProcessos {
            git_falha_ref: Some("HEAD".into()),
            ..FakeProcessos::default()
        };
        let repo = repo_local();
        let entrada = Execucao {
            ajudante: Ajudante::Triagem,
            repo: "dono/repo",
            repo_local: &repo,
            referencia: "HEAD",
            instrucao: "Triagem sintética.",
            chave: "aj-1",
            agora_ms: 1,
            com_diff: false,
        };
        assert!(matches!(
            executar_com_fallback(&f, &base(), &entrada),
            Err(Erro::Git(_))
        ));
        assert_eq!(f.chamadas.borrow().len(), 1);

        // Erro::Entrada em referência não-HEAD: falha antes de chamar o git.
        let f = FakeProcessos::default();
        let entrada_invalida = Execucao {
            referencia: "abc1234",
            instrucao: "-flag",
            ..entrada
        };
        assert!(matches!(
            executar_com_fallback(&f, &base(), &entrada_invalida),
            Err(Erro::Entrada(_))
        ));
        assert!(f.chamadas.borrow().is_empty());

        // Erro::SemAgente em referência não-HEAD: não tenta HEAD.
        let f = FakeProcessos {
            sem_cli: true,
            ..FakeProcessos::default()
        };
        let entrada_ref = Execucao {
            referencia: "abc1234",
            ..entrada
        };
        assert!(matches!(
            executar_com_fallback(&f, &base(), &entrada_ref),
            Err(Erro::SemAgente(_))
        ));
        assert!(f.chamadas.borrow().is_empty());

        // Erro::Cli em referência não-HEAD: não tenta HEAD.
        let f = FakeProcessos {
            cli_estoura: true,
            ..FakeProcessos::default()
        };
        assert!(matches!(
            executar_com_fallback(&f, &base(), &entrada_ref),
            Err(Erro::Cli(_))
        ));
        let adds = f
            .chamadas
            .borrow()
            .iter()
            .filter(|c| c.args.join(" ").contains("worktree add"))
            .count();
        assert_eq!(adds, 1);
    }
}
