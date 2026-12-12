//! J12.5: o conserta CI. Quando o vigia de CI da J9.9 lê a main falhando num repositório que o dono
//! ligou, o ajudante roda uma vez por execução, no executor isolado da J12.2 (worktree própria, sem
//! rede além do modelo, 25 turnos e 20 minutos), e a saída é uma PROPOSTA de correção: o texto do
//! ajudante e o diff que ele deixou na worktree, num cartão da aba Agentes.
//!
//! Nada sai daqui para o GitHub e nada é enviado: a worktree some ao fim, o diff e o conteúdo novo dos
//! arquivos ficam só no cartão (em memória) e este arquivo não faz commit, nem cria branch, nem abre PR.
//! Abrir o PR em rascunho a partir do cartão é o `abrir_pr` (J12.5): pela API do GitHub, só dentro do
//! clique de risco alto, com uma branch nova `lumen/conserta-ci-<execução>`, e nunca na main.
//!
//! A parte pura (`planejar`, o pedido, os desfechos) é testada com fakes; quem chama é o ciclo do
//! vigia (`ajudantes::ao_ler_ci`), sem laço nem timer próprios.

use std::path::{Path, PathBuf};

use super::config::{self, Ajudante, RepoConfig};
use super::descoberta::Tratados;
use super::executor::{executar_com_diff, Erro, Mudanca, Pedido, Processos};
use super::fila::{DadosPr, Fila};
use super::pedido;
use crate::delegar::Preferencia;
use crate::launch::LaunchAgent;
use crate::proativo::estado::hash_id;
use crate::vigia::ci::{CiInfo, CiState};

/// As execuções já tratadas (só hash), à parte dos itens da rodada de PRs e issues.
pub const ARQUIVO_TRATADOS: &str = "tratados-ci.json";
/// No máximo um conserta CI por ciclo do vigia; o resto espera a próxima leitura.
pub const POR_CICLO: usize = 1;

/// Uma execução que falhou e que o ajudante vai investigar.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Disparo {
    pub repo: String,
    /// Os 7 primeiros caracteres do commit da execução.
    pub sha: String,
    pub workflow: String,
    pub run_id: i64,
    /// A branch da execução (a base do PR em rascunho): `main` ou `master`.
    pub branch: String,
    /// Identifica "esta execução já foi tratada", sem guardar nada do conteúdo.
    pub chave: String,
    pub repo_local: PathBuf,
}

/// A branch principal. O ajudante não olha branch de PR.
fn e_principal(branch: &str) -> bool {
    matches!(branch, "main" | "master")
}

pub fn chave(repo: &str, run_key: &str) -> String {
    hash_id("aj", &format!("ci:{}:{run_key}", repo.to_ascii_lowercase()))
}

/// O que o vigia leu vira, no máximo, `POR_CICLO` disparo: só a main falhando, só repositório com o
/// conserta CI ligado e com a cópia local associada, e só execução que ainda não foi tratada.
pub fn planejar(
    cfg: &[RepoConfig],
    lidos: &[(String, CiInfo)],
    tratados: &Tratados,
    pasta_de: &dyn Fn(&str) -> Option<PathBuf>,
) -> Vec<Disparo> {
    let mut saida: Vec<Disparo> = Vec::new();
    for (repo, ci) in lidos {
        if saida.len() >= POR_CICLO {
            break;
        }
        if ci.state != CiState::Failed
            || !e_principal(&ci.branch)
            || ci.run_key.is_empty()
            || ci.run_id <= 0
        {
            continue;
        }
        let Ok(repo) = config::limpar_repo(repo) else {
            continue;
        };
        if !config::ajudante_ligado(cfg, &repo, Ajudante::ConsertaCi) {
            continue;
        }
        let k = chave(&repo, &ci.run_key);
        if tratados.contem(&k) || saida.iter().any(|d| d.chave == k) {
            continue;
        }
        let Some(repo_local) = pasta_de(&repo) else {
            continue;
        };
        saida.push(Disparo {
            repo,
            sha: ci.sha.clone(),
            workflow: ci.workflow.clone(),
            run_id: ci.run_id,
            branch: ci.branch.clone(),
            chave: k,
            repo_local,
        });
    }
    saida
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Desfecho {
    /// O ajudante deixou uma alteração: texto e diff.
    Correcao {
        texto: String,
        diff: String,
        mudancas: Result<Vec<Mudanca>, &'static str>,
        terminou: bool,
        agente: &'static str,
    },
    /// Terminou sem alterar nada ou falhou; o cartão registra por quê.
    Falha(String),
    /// Nenhum CLI utilizável agora: não marca a execução e tenta na próxima leitura.
    SemAgente,
}

fn agente(a: LaunchAgent) -> &'static str {
    if a == LaunchAgent::Codex {
        "Codex"
    } else {
        "Claude Code"
    }
}

fn mensagem(e: &Erro) -> String {
    match e {
        Erro::Entrada(m) => format!("Pedido recusado: {m}."),
        Erro::SemAgente(_) => "Nenhum CLI disponível.".into(),
        Erro::Git(_) => "Não consegui preparar a cópia do repositório.".into(),
        Erro::Cli(_) => "O ajudante não terminou (tempo ou erro do CLI).".into(),
    }
}

/// Roda um disparo no executor. `log` é o fim do log da falha (pode estar vazio). Se o commit da
/// execução não existe na cópia local, tenta de novo no `HEAD`.
pub fn rodar_um(
    proc_: &dyn Processos,
    base: &Path,
    d: &Disparo,
    log: &str,
    agora_ms: u64,
) -> Desfecho {
    let id = hash_id("aj", &format!("{}:{agora_ms}", d.chave));
    let instrucao = pedido::conserta_ci(&d.repo, &d.sha, &d.workflow, log);
    let pedido = |referencia: &str| Pedido {
        ajudante: Ajudante::ConsertaCi,
        repo: d.repo.clone(),
        repo_local: d.repo_local.clone(),
        referencia: referencia.to_string(),
        instrucao: instrucao.clone(),
        preferencia: Preferencia::Auto,
        id: id.clone(),
    };
    let mut r = executar_com_diff(proc_, base, &pedido(&d.sha));
    if matches!(r, Err(Erro::Git(_))) && d.sha != "HEAD" {
        r = executar_com_diff(proc_, base, &pedido("HEAD"));
    }
    match r {
        Ok(res) if res.diff.trim().is_empty() => {
            Desfecho::Falha("O ajudante terminou sem propor nenhuma alteração.".into())
        }
        Ok(res) => Desfecho::Correcao {
            texto: res.texto,
            diff: res.diff,
            mudancas: res.mudancas,
            terminou: res.terminou,
            agente: agente(res.agente),
        },
        Err(Erro::SemAgente(_)) => Desfecho::SemAgente,
        Err(e) => Desfecho::Falha(mensagem(&e)),
    }
}

fn titulo(d: &Disparo) -> String {
    format!("CI falhou em {}: {}", d.sha, d.workflow)
}

/// Registra o desfecho: cartão (proposta ou falho) e execução tratada. Devolve se a rodada segue.
pub fn aplicar(
    fila: &mut Fila,
    tratados: &mut Tratados,
    d: &Disparo,
    desfecho: Desfecho,
    agora_ms: u64,
) -> bool {
    match desfecho {
        Desfecho::Correcao {
            texto,
            diff,
            mudancas,
            terminou,
            agente,
        } => {
            let id = fila.propor_correcao(
                &d.repo,
                &titulo(d),
                &texto,
                &diff,
                terminou,
                agente,
                agora_ms,
            );
            // O PR em rascunho só abre de uma correção que terminou: texto parcial não vira PR.
            let dados = match mudancas {
                Ok(m) if terminou => Ok(DadosPr { run_id: d.run_id, base: d.branch.clone(), sha: d.sha.clone(), workflow: d.workflow.clone(), mudancas: m }),
                Ok(_) => Err("O ajudante não terminou; o PR em rascunho não abre de uma correção pela metade."),
                Err(m) => Err(m),
            };
            fila.anexar_pr(&id, dados);
            tratados.marcar(d.chave.clone());
            true
        }
        Desfecho::Falha(m) => {
            fila.falhou(Ajudante::ConsertaCi, &d.repo, 0, &titulo(d), &m, agora_ms);
            tratados.marcar(d.chave.clone());
            true
        }
        Desfecho::SemAgente => false,
    }
}

/// A linha do registro local: só ajudante, hash do repositório e resultado.
pub fn linha_de_registro(d: &Disparo, desfecho: &Desfecho) -> String {
    let resultado = match desfecho {
        Desfecho::Correcao { terminou: true, .. } => "proposta",
        Desfecho::Correcao {
            terminou: false, ..
        } => "proposta-parcial",
        Desfecho::Falha(_) => "falhou",
        Desfecho::SemAgente => "sem-cli",
    };
    format!(
        "ajudantes: conserta-ci {} {resultado}",
        hash_id("repo", &d.repo.to_ascii_lowercase())
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::action_cards::CardState;
    use crate::ajudantes::executor::{Comando, Saida};
    use crate::ajudantes::publicacao::Acao;
    use crate::delegar::Cota;
    use std::cell::RefCell;

    fn cfg(conserta: bool) -> Vec<RepoConfig> {
        vec![RepoConfig {
            repo: "dono/repo".into(),
            conserta_ci: conserta,
            ..RepoConfig::default()
        }]
    }

    fn falha(run_key: &str, branch: &str) -> CiInfo {
        CiInfo {
            state: CiState::Failed,
            run_key: run_key.into(),
            sha: "abc1234".into(),
            workflow: "CI sintético".into(),
            branch: branch.into(),
            run_id: 42,
        }
    }

    fn pasta(_: &str) -> Option<PathBuf> {
        Some(PathBuf::from(if cfg!(windows) {
            "C:/sintetico/repo"
        } else {
            "/sintetico/repo"
        }))
    }

    fn lidos(ci: CiInfo) -> Vec<(String, CiInfo)> {
        vec![("dono/repo".into(), ci)]
    }

    #[test]
    fn so_a_main_falhando_num_repositorio_ligado_e_com_pasta_dispara() {
        let t = Tratados::default();
        let d = planejar(&cfg(true), &lidos(falha("ci-1", "main")), &t, &pasta);
        assert_eq!(d.len(), 1);
        assert_eq!(
            (d[0].repo.as_str(), d[0].sha.as_str(), d[0].run_id),
            ("dono/repo", "abc1234", 42)
        );

        for estado in [
            CiState::Passed,
            CiState::Running,
            CiState::Neutral,
            CiState::Unknown,
        ] {
            let ci = CiInfo {
                state: estado,
                ..falha("ci-1", "main")
            };
            assert!(
                planejar(&cfg(true), &lidos(ci), &t, &pasta).is_empty(),
                "{estado:?}"
            );
        }
        // Branch de PR, vazia ou com cara de ataque: não é a main.
        for branch in ["feat/x", "", "main2", "refs/heads/main"] {
            assert!(
                planejar(&cfg(true), &lidos(falha("ci-1", branch)), &t, &pasta).is_empty(),
                "{branch}"
            );
        }
        // Sem execução identificável.
        assert!(planejar(
            &cfg(true),
            &lidos(CiInfo {
                run_id: 0,
                ..falha("ci-1", "main")
            }),
            &t,
            &pasta
        )
        .is_empty());
        assert!(planejar(&cfg(true), &lidos(falha("", "main")), &t, &pasta).is_empty());
        // Sem a cópia local associada, não roda.
        assert!(planejar(&cfg(true), &lidos(falha("ci-1", "main")), &t, &|_| None).is_empty());
    }

    #[test]
    fn com_o_ajudante_desligado_ou_fora_da_lista_nao_dispara_nunca() {
        let t = Tratados::default();
        assert!(planejar(&cfg(false), &lidos(falha("ci-1", "main")), &t, &pasta).is_empty());
        assert!(planejar(&[], &lidos(falha("ci-1", "main")), &t, &pasta).is_empty());
        // Outro ajudante ligado no repositório não liga este.
        let so_revisor = vec![RepoConfig {
            repo: "dono/repo".into(),
            revisor: true,
            ..RepoConfig::default()
        }];
        assert!(planejar(&so_revisor, &lidos(falha("ci-1", "main")), &t, &pasta).is_empty());
        // Outro repositório ligado não vale para este.
        let outro = vec![RepoConfig {
            repo: "dono/outro".into(),
            conserta_ci: true,
            ..RepoConfig::default()
        }];
        assert!(planejar(&outro, &lidos(falha("ci-1", "main")), &t, &pasta).is_empty());
    }

    #[test]
    fn dispara_uma_vez_por_execucao_e_uma_execucao_nova_dispara_de_novo() {
        let mut t = Tratados::default();
        let mut fila = Fila::default();
        let d = planejar(&cfg(true), &lidos(falha("ci-1", "main")), &t, &pasta).remove(0);
        assert!(aplicar(
            &mut fila,
            &mut t,
            &d,
            Desfecho::Falha("x".into()),
            1
        ));
        // A mesma execução, lida de novo no ciclo seguinte (mesmo que o repositório venha em duplicata).
        let repetido = vec![
            ("dono/repo".to_string(), falha("ci-1", "main")),
            ("DONO/repo".to_string(), falha("ci-1", "main")),
        ];
        assert!(planejar(&cfg(true), &repetido, &t, &pasta).is_empty());
        // Outra execução falhando na main é outro disparo.
        assert_eq!(
            planejar(&cfg(true), &lidos(falha("ci-2", "main")), &t, &pasta).len(),
            1
        );
    }

    #[test]
    fn no_maximo_um_por_ciclo_e_sem_duplicata_no_mesmo_ciclo() {
        let cfg2 = vec![
            RepoConfig {
                repo: "dono/a".into(),
                conserta_ci: true,
                ..RepoConfig::default()
            },
            RepoConfig {
                repo: "dono/b".into(),
                conserta_ci: true,
                ..RepoConfig::default()
            },
        ];
        let l = vec![
            ("dono/a".to_string(), falha("ci-1", "main")),
            ("dono/b".to_string(), falha("ci-2", "main")),
        ];
        assert_eq!(
            planejar(&cfg2, &l, &Tratados::default(), &pasta).len(),
            POR_CICLO
        );
    }

    #[test]
    fn sem_cli_nao_marca_a_execucao_e_nao_deixa_cartao() {
        let mut t = Tratados::default();
        let mut fila = Fila::default();
        let d = planejar(&cfg(true), &lidos(falha("ci-1", "main")), &t, &pasta).remove(0);
        assert!(!aplicar(&mut fila, &mut t, &d, Desfecho::SemAgente, 1));
        assert_eq!(t.len(), 0);
        assert!(fila.lista(1).is_empty());
        assert_eq!(
            planejar(&cfg(true), &lidos(falha("ci-1", "main")), &t, &pasta).len(),
            1,
            "tenta de novo na próxima leitura"
        );
    }

    // ── O executor, com um fake sem processo nem rede ────────────────────────

    #[derive(Default)]
    struct Fake {
        chamadas: RefCell<Vec<Comando>>,
        sem_cli: bool,
        sem_mudanca: bool,
        git_falha_no_commit: bool,
    }

    impl Processos for Fake {
        fn agentes_instalados(&self) -> Vec<LaunchAgent> {
            if self.sem_cli {
                vec![]
            } else {
                vec![LaunchAgent::Claude]
            }
        }
        fn cotas(&self) -> (Cota, Cota) {
            (Cota::default(), Cota::default())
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
                && self.git_falha_no_commit
                && args.contains("worktree add")
                && args.contains("abc1234")
            {
                return Ok(Saida {
                    codigo: Some(128),
                    texto: String::new(),
                });
            }
            if e_git && args.contains("--raw") {
                let bruto = if self.sem_mudanca {
                    String::new()
                } else {
                    ":100644 100644 a b M\0src/a.rs\0".to_string()
                };
                return Ok(Saida {
                    codigo: Some(0),
                    texto: bruto,
                });
            }
            let texto = if !e_git {
                "Causa: teste sintético quebrado. Mudei uma linha.".to_string()
            } else if args.contains("diff --cached") && !self.sem_mudanca {
                "diff --git a/src/a.rs b/src/a.rs\n-velho\n+novo\n".to_string()
            } else {
                String::new()
            };
            Ok(Saida {
                codigo: Some(0),
                texto,
            })
        }
        fn ler_arquivo(&self, _: &Path, _: usize) -> Result<Vec<u8>, String> {
            Ok(b"novo".to_vec())
        }
    }

    fn base() -> PathBuf {
        PathBuf::from(if cfg!(windows) {
            "C:/dados/lumen"
        } else {
            "/dados/lumen"
        })
    }

    fn disparo() -> Disparo {
        planejar(
            &cfg(true),
            &lidos(falha("ci-1", "main")),
            &Tratados::default(),
            &pasta,
        )
        .remove(0)
    }

    fn git_de(f: &Fake) -> Vec<String> {
        f.chamadas
            .borrow()
            .iter()
            .filter(|c| c.programa == Path::new("git"))
            .map(|c| c.args.join(" "))
            .collect()
    }

    #[test]
    fn roda_no_executor_com_os_limites_da_spec_e_deixa_so_o_diff() {
        let f = Fake::default();
        let d = rodar_um(&f, &base(), &disparo(), "erro sintético no passo test", 1);
        let Desfecho::Correcao {
            texto,
            diff,
            terminou,
            agente,
            ..
        } = d
        else {
            panic!("{d:?}")
        };
        assert!(
            texto.contains("Causa")
                && diff.starts_with("diff --git")
                && terminou
                && agente == "Claude Code"
        );
        let cli = f
            .chamadas
            .borrow()
            .iter()
            .find(|c| c.programa != Path::new("git"))
            .cloned()
            .unwrap();
        let args = cli.args.join(" ");
        assert!(args.contains("--max-turns 25"), "{args}");
        assert_eq!(cli.prazo, std::time::Duration::from_secs(20 * 60));
        assert!(
            args.contains("--disallowedTools Bash,WebFetch,WebSearch,Task")
                && args.contains("Read,Grep,Glob,Edit,Write")
        );
        assert!(
            cli.remover.iter().any(|r| r == "GH_TOKEN"),
            "o CLI roda sem credencial"
        );
        // O log entra como dado marcado, dentro do pedido.
        let pedido = cli.args.last().unwrap();
        assert!(
            pedido.contains("<<<DADO_EXTERNO log")
                && pedido.contains("erro sintético no passo test")
        );
        // A worktree nasce no commit da execução e some no fim.
        let git = git_de(&f);
        assert!(
            git[0].contains("worktree add --detach") && git[0].ends_with("abc1234"),
            "{git:?}"
        );
        assert!(git.last().unwrap().contains("worktree remove --force"));
    }

    #[test]
    fn nenhum_comando_envia_nada_nem_toca_a_main() {
        let f = Fake::default();
        rodar_um(&f, &base(), &disparo(), "", 1);
        for c in f.chamadas.borrow().iter() {
            let nome = c
                .programa
                .file_name()
                .unwrap()
                .to_string_lossy()
                .to_ascii_lowercase();
            assert!(["git", "claude"].contains(&nome.as_str()), "{nome}");
            for proibido in [
                "push", "commit", "fetch", "pull", "remote", "checkout", "switch", "branch",
                "reset", "tag", "gh", "curl",
            ] {
                assert!(
                    !c.args.iter().any(|a| a == proibido),
                    "{proibido} em {:?}",
                    c.args
                );
            }
        }
        let git = git_de(&f);
        let subcomandos: Vec<&str> = git
            .iter()
            .map(|g| g.split_once("credential.helper= ").map_or("", |(_, r)| r))
            .collect();
        assert_eq!(
            subcomandos
                .iter()
                .filter(|s| s.starts_with("worktree add"))
                .count(),
            1
        );
        assert!(
            subcomandos.iter().all(|s| s.starts_with("worktree")
                || s.starts_with("add -A")
                || s.starts_with("diff --cached")),
            "{subcomandos:?}"
        );
    }

    #[test]
    fn sem_mudanca_vira_cartao_falho_e_sem_cli_nao_marca_nada() {
        let f = Fake {
            sem_mudanca: true,
            ..Fake::default()
        };
        let mut t = Tratados::default();
        let mut fila = Fila::default();
        let d = disparo();
        let r = rodar_um(&f, &base(), &d, "", 1);
        assert!(matches!(r, Desfecho::Falha(_)));
        aplicar(&mut fila, &mut t, &d, r, 5);
        let c = fila.lista(5).remove(0);
        assert_eq!((c.estado, c.acao), (CardState::Failed, Acao::PrRascunho));
        assert!(c.diff.is_empty() && !c.recibo.unwrap().publicado);
        assert_eq!(t.len(), 1);

        let f = Fake {
            sem_cli: true,
            ..Fake::default()
        };
        assert_eq!(rodar_um(&f, &base(), &d, "", 1), Desfecho::SemAgente);
        assert!(f.chamadas.borrow().is_empty());
    }

    #[test]
    fn commit_que_nao_existe_na_copia_local_cai_para_o_head() {
        let f = Fake {
            git_falha_no_commit: true,
            ..Fake::default()
        };
        let r = rodar_um(&f, &base(), &disparo(), "", 1);
        assert!(matches!(r, Desfecho::Correcao { .. }), "{r:?}");
        assert!(git_de(&f)
            .iter()
            .any(|g| g.contains("worktree add") && g.ends_with("HEAD")));
    }

    #[test]
    fn a_correcao_vira_cartao_de_pr_em_rascunho_com_o_diff_e_sem_poder_publicar_daqui() {
        let mut t = Tratados::default();
        let mut fila = Fila::default();
        let d = disparo();
        let r = Desfecho::Correcao {
            texto: "Causa e mudança.".into(),
            diff: "diff --git a/x b/x\n".into(),
            mudancas: Ok(vec![]),
            terminou: true,
            agente: "Claude Code",
        };
        assert!(aplicar(&mut fila, &mut t, &d, r, 9));
        let c = fila.lista(9).remove(0);
        assert_eq!(
            (c.estado, c.acao, c.numero),
            (CardState::Awaiting, Acao::PrRascunho, 0)
        );
        assert_eq!(
            (c.titulo.as_str(), c.diff.as_str()),
            ("CI falhou em abc1234: CI sintético", "diff --git a/x b/x\n")
        );
        assert!(c.recibo.is_none());
        assert!(
            fila.iniciar_publicacao(&c.id, 10).is_err(),
            "o PR em rascunho ainda não abre a partir do cartão"
        );
        assert_eq!(fila.lista(10)[0].estado, CardState::Awaiting);
        assert_eq!(t.len(), 1);
    }

    #[test]
    fn a_correcao_que_terminou_e_tem_mudancas_enviaveis_pode_abrir_o_pr() {
        let f = Fake::default();
        let d = disparo();
        let r = rodar_um(&f, &base(), &d, "", 1);
        let mut t = Tratados::default();
        let mut fila = Fila::default();
        assert!(aplicar(&mut fila, &mut t, &d, r, 9));
        let c = fila.lista(9).remove(0);
        assert!(c.pode_abrir_pr && c.aviso.is_empty());
        let alvo = fila.preparar_pr(&c.id, 9).unwrap();
        assert_eq!(
            (
                alvo.dados.run_id,
                alvo.dados.base.as_str(),
                alvo.dados.sha.as_str()
            ),
            (42, "main", "abc1234")
        );
        assert_eq!(alvo.dados.mudancas.len(), 1);
        assert_eq!(
            alvo.dados.mudancas[0].conteudo.as_deref(),
            Some(&b"novo"[..])
        );
    }

    #[test]
    fn correcao_pela_metade_ou_com_mudanca_nao_enviavel_mostra_o_diff_mas_nao_abre_pr() {
        let d = disparo();
        let boa = || {
            vec![Mudanca {
                caminho: "a.rs".into(),
                modo: "100644",
                conteudo: Some(vec![1]),
            }]
        };
        for (terminou, mudancas) in [(false, Ok(boa())), (true, Err("grande demais"))] {
            let mut fila = Fila::default();
            let r = Desfecho::Correcao {
                texto: "t".into(),
                diff: "diff".into(),
                mudancas,
                terminou,
                agente: "Claude Code",
            };
            aplicar(&mut fila, &mut Tratados::default(), &d, r, 9);
            let c = fila.lista(9).remove(0);
            assert!(
                !c.pode_abrir_pr && !c.aviso.is_empty() && c.diff == "diff",
                "{terminou}"
            );
            assert!(fila.preparar_pr(&c.id, 9).is_err());
        }
    }

    #[test]
    fn o_registro_leva_so_ajudante_hash_e_resultado() {
        let d = disparo();
        let l = linha_de_registro(
            &d,
            &Desfecho::Correcao {
                texto: "segredo".into(),
                diff: "diff secreto".into(),
                mudancas: Ok(vec![]),
                terminou: true,
                agente: "Claude Code",
            },
        );
        assert!(
            l.starts_with("ajudantes: conserta-ci repo-") && l.ends_with("proposta"),
            "{l}"
        );
        assert!(
            !l.contains("dono")
                && !l.contains("segredo")
                && !l.contains("abc1234")
                && !l.contains("sintético")
        );
    }

    #[test]
    fn este_arquivo_nao_tem_caminho_para_enviar_nem_publicar() {
        let codigo = include_str!("conserta.rs")
            .split("#[cfg(test)]")
            .next()
            .unwrap();
        let proibidos = [
            ["reqw", "est"].concat(),
            ["Command", "::new"].concat(),
            ["desp", "achar"].concat(),
            ["Por", "tas"].concat(),
            ["\"pu", "sh\""].concat(),
            ["\"com", "mit\""].concat(),
            ["Live", "::novo"].concat(),
            ["publicar", "::"].concat(),
        ];
        for p in &proibidos {
            assert!(!codigo.contains(p.as_str()), "{p}");
        }
    }
}
