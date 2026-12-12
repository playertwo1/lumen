//! J12.3 e J12.4: de onde vem a cópia local de cada `dono/nome`. O Lumen não adivinha: o dono associa,
//! na tela de Ajudantes, o repositório a uma pasta da lista de pastas das sessões (a mesma que a J11
//! usa para delegar). Sem associação o ajudante não roda e a tela avisa.
//!
//! O arquivo guarda só `repositório → pasta` (caminhos do computador do dono, na pasta de
//! configuração do app, nunca no git).

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::config::{limpar_repo, MAX_REPOS};

const ARQUIVO: &str = "pastas.json";

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Associacao {
    pub repo: String,
    pub pasta: String,
}

fn normal(p: &str) -> String {
    p.trim()
        .replace('\\', "/")
        .trim_end_matches('/')
        .to_ascii_lowercase()
}

fn mesmo_repo(a: &str, b: &str) -> bool {
    a.eq_ignore_ascii_case(b)
}

/// Associa (ou, com `pasta` vazia, desfaz). A pasta tem de ser uma das que as sessões já usam.
pub fn associar(
    lista: &mut Vec<Associacao>,
    repo: &str,
    pasta: Option<&str>,
    sessoes: &[String],
) -> Result<(), &'static str> {
    let repo = limpar_repo(repo)?;
    lista.retain(|a| !mesmo_repo(&a.repo, &repo));
    let Some(pasta) = pasta.map(str::trim).filter(|p| !p.is_empty()) else {
        return Ok(());
    };
    let Some(da_lista) = sessoes.iter().find(|s| normal(s) == normal(pasta)) else {
        return Err("Pick a folder from the list.");
    };
    if lista.len() >= MAX_REPOS {
        return Err("Repository limit reached.");
    }
    lista.push(Associacao {
        repo,
        pasta: da_lista.clone(),
    });
    Ok(())
}

pub fn remover(lista: &mut Vec<Associacao>, repo: &str) {
    lista.retain(|a| !mesmo_repo(&a.repo, repo));
}

/// A pasta associada ao repositório, se ainda for utilizável (`valida` confere no disco).
pub fn pasta_de(
    lista: &[Associacao],
    repo: &str,
    valida: &dyn Fn(&Path) -> bool,
) -> Option<PathBuf> {
    let a = lista.iter().find(|a| mesmo_repo(&a.repo, repo))?;
    let p = PathBuf::from(&a.pasta);
    valida(&p).then_some(p)
}

/// Na máquina: a pasta existe e é um repositório git (pasta `.git`, ou arquivo, numa worktree).
pub fn e_repositorio_git(p: &Path) -> bool {
    crate::launch::valid_folder(&p.to_string_lossy()) && p.join(".git").exists()
}

pub fn carregar_de(dir: &Path) -> Vec<Associacao> {
    let lista: Vec<Associacao> = std::fs::read(dir.join(ARQUIVO))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    // Revalida o que veio do disco: nome de repositório e limite.
    let mut ok: Vec<Associacao> = Vec::new();
    for a in lista {
        let Ok(repo) = limpar_repo(&a.repo) else {
            continue;
        };
        if !a.pasta.is_empty()
            && Path::new(&a.pasta).is_absolute()
            && !ok.iter().any(|o| mesmo_repo(&o.repo, &repo))
            && ok.len() < MAX_REPOS
        {
            ok.push(Associacao {
                repo,
                pasta: a.pasta,
            });
        }
    }
    ok
}

pub fn salvar_em(dir: &Path, lista: &[Associacao]) -> Result<(), String> {
    let bytes = serde_json::to_vec(lista).map_err(|e| e.to_string())?;
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let tmp = dir.join(format!("{ARQUIVO}.tmp"));
    std::fs::write(&tmp, bytes).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, dir.join(ARQUIVO)).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn raiz() -> &'static str {
        if cfg!(windows) {
            "C:/sintetico"
        } else {
            "/sintetico"
        }
    }

    fn sessoes() -> Vec<String> {
        vec![
            format!("{}/projeto-a", raiz()),
            format!("{}/projeto-b", raiz()),
        ]
    }

    #[test]
    fn so_associa_pasta_da_lista_das_sessoes() {
        let mut l = Vec::new();
        associar(
            &mut l,
            "dono/repo",
            Some(&format!("{}/projeto-a", raiz())),
            &sessoes(),
        )
        .unwrap();
        assert_eq!(l.len(), 1);
        // Barra invertida e maiúsculas contam como a mesma pasta; guarda a forma da lista.
        associar(
            &mut l,
            "DONO/repo",
            Some(&format!("{}\\Projeto-B\\", raiz().replace('/', "\\"))),
            &sessoes(),
        )
        .unwrap();
        assert_eq!(
            l,
            [Associacao {
                repo: "DONO/repo".into(),
                pasta: format!("{}/projeto-b", raiz())
            }]
        );
        // Pasta fora da lista, nome de repositório inválido e pasta relativa são recusados e nada muda.
        assert!(associar(
            &mut l,
            "dono/repo",
            Some(&format!("{}/outra", raiz())),
            &sessoes()
        )
        .is_err());
        assert!(associar(
            &mut Vec::new(),
            "dono/repo;ls",
            Some(&sessoes()[0]),
            &sessoes()
        )
        .is_err());
        assert!(associar(&mut Vec::new(), "dono/repo", Some("projeto-a"), &sessoes()).is_err());
    }

    #[test]
    fn pasta_vazia_desfaz_e_remover_tira() {
        let mut l = Vec::new();
        associar(&mut l, "dono/repo", Some(&sessoes()[0]), &sessoes()).unwrap();
        associar(&mut l, "dono/repo", None, &sessoes()).unwrap();
        assert!(l.is_empty());
        associar(&mut l, "dono/repo", Some(&sessoes()[0]), &sessoes()).unwrap();
        remover(&mut l, "Dono/Repo");
        assert!(l.is_empty());
    }

    #[test]
    fn sem_associacao_ou_com_pasta_que_sumiu_nao_ha_pasta() {
        let mut l = Vec::new();
        let sempre: &dyn Fn(&Path) -> bool = &|_| true;
        assert!(pasta_de(&l, "dono/repo", sempre).is_none());
        associar(&mut l, "dono/repo", Some(&sessoes()[0]), &sessoes()).unwrap();
        assert_eq!(
            pasta_de(&l, "DONO/repo", sempre),
            Some(PathBuf::from(&sessoes()[0]))
        );
        let nunca: &dyn Fn(&Path) -> bool = &|_| false;
        assert!(pasta_de(&l, "dono/repo", nunca).is_none());
        assert!(pasta_de(&l, "dono/outro", sempre).is_none());
    }

    #[test]
    fn grava_e_le_revalidando_o_arquivo() {
        let dir =
            std::env::temp_dir().join(format!("lumen-ajudantes-pastas-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let mut l = Vec::new();
        associar(&mut l, "dono/repo", Some(&sessoes()[0]), &sessoes()).unwrap();
        salvar_em(&dir, &l).unwrap();
        assert_eq!(carregar_de(&dir), l);
        let abs = sessoes()[0].clone();
        std::fs::write(dir.join(ARQUIVO), format!(r#"[{{"repo":"dono/repo;rm","pasta":"{abs}"}},{{"repo":"ok/ok","pasta":"relativa"}},{{"repo":"ok/ok","pasta":"{abs}"}},{{"repo":"OK/ok","pasta":"{abs}"}}]"#)).unwrap();
        assert_eq!(carregar_de(&dir).len(), 1);
        std::fs::write(dir.join(ARQUIVO), "lixo").unwrap();
        assert!(carregar_de(&dir).is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn uma_pasta_sem_git_nao_serve() {
        let dir = std::env::temp_dir().join(format!("lumen-ajudantes-git-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        assert!(!e_repositorio_git(&dir));
        std::fs::create_dir_all(dir.join(".git")).unwrap();
        assert!(e_repositorio_git(&dir));
        assert!(!e_repositorio_git(&dir.join("nao-existe")));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
