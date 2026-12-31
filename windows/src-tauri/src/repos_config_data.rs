//! Configuração por repositório (`dono/nome`). Tudo desligado por padrão:
//! um repositório sem linha no arquivo não tem ajudante nem Autônomo. O arquivo guarda só a escolha
//! do dono (nomes de repositório e interruptores), nunca token, texto de PR ou de issue.
//!
//! Mantém o formato e as regras de serialização existentes em `ajudantes.json`.

#![allow(dead_code)] // F3a: preservado para repos_config/github_prs/mc_*
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};

pub const MAX_REPOS: usize = 30;
const ARQUIVO: &str = "ajudantes.json";

/// Os três ajudantes de repositório.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Ajudante {
    Revisor,
    Triagem,
    ConsertaCi,
}

/// O teto de uma execução: o CLI para quando passa de um dos dois (turnos ou tempo).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Limites {
    pub turnos: u32,
    pub prazo: Duration,
}

impl Ajudante {
    pub const TODOS: [Ajudante; 3] = [Ajudante::Revisor, Ajudante::Triagem, Ajudante::ConsertaCi];

    /// Os limites da spec da J12 (revisão: 15 turnos e 10 minutos; triagem é leitura curta; o conserta
    /// CI precisa de mais volta porque edita e confere).
    pub fn limites(self) -> Limites {
        match self {
            Ajudante::Revisor => Limites {
                turnos: 15,
                prazo: Duration::from_secs(10 * 60),
            },
            Ajudante::Triagem => Limites {
                turnos: 8,
                prazo: Duration::from_secs(5 * 60),
            },
            Ajudante::ConsertaCi => Limites {
                turnos: 25,
                prazo: Duration::from_secs(20 * 60),
            },
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct RepoConfig {
    pub repo: String,
    pub revisor: bool,
    pub triagem: bool,
    pub conserta_ci: bool,
    pub autonomo: bool,
}

impl RepoConfig {
    pub fn liga(&self, a: Ajudante) -> bool {
        match a {
            Ajudante::Revisor => self.revisor,
            Ajudante::Triagem => self.triagem,
            Ajudante::ConsertaCi => self.conserta_ci,
        }
    }

    fn algum_ajudante(&self) -> bool {
        Ajudante::TODOS.iter().any(|a| self.liga(*a))
    }

    /// Tudo desligado é o mesmo que não ter linha.
    fn vazio(&self) -> bool {
        !self.algum_ajudante() && !self.autonomo
    }
}

/// O nome `dono/repositório` aceito (mesmo formato que vai a argumento de processo).
pub fn limpar_repo(bruto: &str) -> Result<String, &'static str> {
    let raw = bruto.trim();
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

fn mesmo_repo(a: &str, b: &str) -> bool {
    a.eq_ignore_ascii_case(b)
}

/// Valida e normaliza uma linha: o Autônomo só vale com algum ajudante ligado (sem ajudante não há
/// o que publicar).
pub fn normalizar(mut c: RepoConfig) -> Result<RepoConfig, &'static str> {
    c.repo = limpar_repo(&c.repo)?;
    if !c.algum_ajudante() {
        c.autonomo = false;
    }
    Ok(c)
}

/// Grava a linha na lista: troca a do mesmo repositório, ou a tira quando tudo ficou desligado.
pub fn aplicar(lista: &mut Vec<RepoConfig>, nova: RepoConfig) -> Result<(), &'static str> {
    let nova = normalizar(nova)?;
    let pos = lista.iter().position(|c| mesmo_repo(&c.repo, &nova.repo));
    match (pos, nova.vazio()) {
        (Some(i), true) => {
            lista.remove(i);
        }
        (Some(i), false) => lista[i] = nova,
        (None, true) => {}
        (None, false) => {
            if lista.len() >= MAX_REPOS {
                return Err("Repository limit reached.");
            }
            lista.push(nova);
        }
    }
    Ok(())
}

pub fn remover(lista: &mut Vec<RepoConfig>, repo: &str) -> Result<(), &'static str> {
    let repo = limpar_repo(repo)?;
    lista.retain(|c| !mesmo_repo(&c.repo, &repo));
    Ok(())
}

/// O repositório está com o Autônomo ligado? Repositório fora da lista: não.
pub fn autonomo_ligado(lista: &[RepoConfig], repo: &str) -> bool {
    lista
        .iter()
        .any(|c| mesmo_repo(&c.repo, repo) && c.autonomo && c.algum_ajudante())
}

/// O ajudante está ligado neste repositório? Fora da lista: não.
pub fn ajudante_ligado(lista: &[RepoConfig], repo: &str, a: Ajudante) -> bool {
    lista.iter().any(|c| mesmo_repo(&c.repo, repo) && c.liga(a))
}

#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct Arquivo {
    repos: Vec<RepoConfig>,
}

pub fn dir() -> PathBuf {
    crate::platform::config_dir().join("ajudantes")
}

/// Lê a lista; arquivo ausente ou ilegível é lista vazia (tudo desligado). Cada linha passa de novo
/// pela validação, então um arquivo editado à mão não liga nada inválido.
pub fn carregar_de(dir: &Path) -> Vec<RepoConfig> {
    let arquivo: Arquivo = std::fs::read(dir.join(ARQUIVO))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    let mut lista = Vec::new();
    for c in arquivo.repos {
        let _ = aplicar(&mut lista, c);
    }
    lista
}

/// Grava por um temporário e uma troca.
pub fn salvar_em(dir: &Path, lista: &[RepoConfig]) -> Result<(), String> {
    let bytes = serde_json::to_vec(&Arquivo {
        repos: lista.to_vec(),
    })
    .map_err(|e| e.to_string())?;
    crate::tasks::store::write_atomic(&dir.join(ARQUIVO), &bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cfg(repo: &str) -> RepoConfig {
        RepoConfig {
            repo: repo.into(),
            ..RepoConfig::default()
        }
    }

    #[test]
    fn tudo_vem_desligado_por_padrao() {
        let c = RepoConfig::default();
        assert!(!c.revisor && !c.triagem && !c.conserta_ci && !c.autonomo);
        assert!(!autonomo_ligado(&[], "dono/repo"));
        for a in Ajudante::TODOS {
            assert!(!ajudante_ligado(&[], "dono/repo", a));
        }
        // Arquivo ausente: lista vazia.
        assert!(carregar_de(&std::env::temp_dir().join("lumen-ajudantes-nao-existe")).is_empty());
    }

    #[test]
    fn o_nome_do_repositorio_e_validado() {
        assert_eq!(limpar_repo(" dono/repo.x "), Ok("dono/repo.x".to_string()));
        for ruim in [
            "",
            "dono",
            "dono/",
            "/repo",
            "a/b/c",
            "-x/repo",
            "dono/..",
            "dono/re po",
            "dono/repo;ls",
            "dono/re\npo",
            "do no/repo",
        ] {
            assert!(limpar_repo(ruim).is_err(), "{ruim:?}");
            assert!(
                aplicar(
                    &mut Vec::new(),
                    RepoConfig {
                        revisor: true,
                        ..cfg(ruim)
                    }
                )
                .is_err(),
                "{ruim:?}"
            );
        }
    }

    #[test]
    fn ligar_um_ajudante_nao_liga_os_outros_nem_o_autonomo() {
        let mut l = Vec::new();
        aplicar(
            &mut l,
            RepoConfig {
                revisor: true,
                ..cfg("dono/repo")
            },
        )
        .unwrap();
        assert!(ajudante_ligado(&l, "dono/repo", Ajudante::Revisor));
        assert!(!ajudante_ligado(&l, "dono/repo", Ajudante::Triagem));
        assert!(!ajudante_ligado(&l, "dono/repo", Ajudante::ConsertaCi));
        assert!(!autonomo_ligado(&l, "dono/repo"));
        assert!(!ajudante_ligado(&l, "dono/outro", Ajudante::Revisor));
    }

    #[test]
    fn o_autonomo_so_vale_com_algum_ajudante_ligado() {
        let mut l = Vec::new();
        aplicar(
            &mut l,
            RepoConfig {
                autonomo: true,
                ..cfg("dono/repo")
            },
        )
        .unwrap();
        assert!(l.is_empty(), "Autônomo sozinho não cria linha");
        aplicar(
            &mut l,
            RepoConfig {
                triagem: true,
                autonomo: true,
                ..cfg("dono/repo")
            },
        )
        .unwrap();
        assert!(
            autonomo_ligado(&l, "DONO/Repo"),
            "GitHub não distingue maiúsculas"
        );
        // Desliga o único ajudante: o Autônomo cai junto e a linha some.
        aplicar(
            &mut l,
            RepoConfig {
                autonomo: true,
                ..cfg("dono/repo")
            },
        )
        .unwrap();
        assert!(l.is_empty());
        assert!(!autonomo_ligado(&l, "dono/repo"));
    }

    #[test]
    fn regravar_troca_a_linha_e_tudo_desligado_a_remove() {
        let mut l = Vec::new();
        aplicar(
            &mut l,
            RepoConfig {
                revisor: true,
                ..cfg("dono/repo")
            },
        )
        .unwrap();
        aplicar(
            &mut l,
            RepoConfig {
                revisor: true,
                conserta_ci: true,
                ..cfg("dono/Repo")
            },
        )
        .unwrap();
        assert_eq!(l.len(), 1);
        assert!(l[0].conserta_ci);
        aplicar(&mut l, cfg("dono/repo")).unwrap();
        assert!(l.is_empty());
        aplicar(
            &mut l,
            RepoConfig {
                revisor: true,
                ..cfg("dono/repo")
            },
        )
        .unwrap();
        remover(&mut l, "dono/repo").unwrap();
        assert!(l.is_empty());
    }

    #[test]
    fn o_limite_de_repositorios_vale() {
        let mut l = Vec::new();
        for i in 0..MAX_REPOS {
            aplicar(
                &mut l,
                RepoConfig {
                    revisor: true,
                    ..cfg(&format!("dono/r{i}"))
                },
            )
            .unwrap();
        }
        assert!(aplicar(
            &mut l,
            RepoConfig {
                revisor: true,
                ..cfg("dono/extra")
            }
        )
        .is_err());
        // Trocar uma linha existente continua valendo.
        assert!(aplicar(
            &mut l,
            RepoConfig {
                triagem: true,
                ..cfg("dono/r0")
            }
        )
        .is_ok());
    }

    #[test]
    fn grava_e_le_de_volta_revalidando() {
        let dir = std::env::temp_dir().join(format!("lumen-ajudantes-cfg-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let mut l = Vec::new();
        aplicar(
            &mut l,
            RepoConfig {
                revisor: true,
                autonomo: true,
                ..cfg("dono/repo")
            },
        )
        .unwrap();
        salvar_em(&dir, &l).unwrap();
        assert_eq!(carregar_de(&dir), l);
        // Um arquivo editado à mão com nome inválido não liga nada.
        std::fs::write(dir.join(ARQUIVO), r#"{"repos":[{"repo":"dono/repo;rm","revisor":true},{"repo":"ok/ok","autonomo":true}]}"#).unwrap();
        assert!(carregar_de(&dir).is_empty());
        std::fs::write(dir.join(ARQUIVO), "isto não é json").unwrap();
        assert!(carregar_de(&dir).is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn o_arquivo_guarda_so_as_escolhas() {
        let l = vec![RepoConfig {
            revisor: true,
            ..cfg("dono/repo")
        }];
        let json = serde_json::to_string(&Arquivo { repos: l }).unwrap();
        assert_eq!(
            json,
            r#"{"repos":[{"repo":"dono/repo","revisor":true,"triagem":false,"consertaCi":false,"autonomo":false}]}"#
        );
    }

    #[test]
    fn os_limites_sao_finitos_e_a_revisao_segue_a_spec() {
        let r = Ajudante::Revisor.limites();
        assert_eq!((r.turnos, r.prazo), (15, Duration::from_secs(600)));
        for a in Ajudante::TODOS {
            let l = a.limites();
            assert!(l.turnos > 0 && l.turnos <= 30 && l.prazo <= Duration::from_secs(30 * 60));
        }
    }
}
