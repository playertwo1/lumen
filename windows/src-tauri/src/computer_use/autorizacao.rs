//! J15.0b e M5.3: a chave geral "Pode controlar este PC" (desligada por padrão) e a lista de aplicativos
//! autorizados (vazia por padrão). Sem a chave ligada, ou com o app fora da lista, nada é lido nem tocado.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

pub const MAX_APPS: usize = 20;
pub const MAX_NOME: usize = 64;
const ARQUIVO: &str = "computador.json";

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Config {
    pub ligado: bool,
    pub apps: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Recusa {
    Desligado,
    ForaDaLista(String),
}

impl Recusa {
    pub fn explicacao(&self) -> String {
        match self {
            Recusa::Desligado => "o dono não ligou \"Pode controlar este PC\" nos Ajustes".into(),
            Recusa::ForaDaLista(app) => format!(
                "o aplicativo \"{app}\" não está na lista de aplicativos autorizados nos Ajustes; só o dono pode acrescentá-lo"
            ),
        }
    }
}

/// O nome de um aplicativo como a lista guarda: sem espaços nas pontas e sem controles, até 64 caracteres.
pub fn normalizar_app(bruto: &str) -> Option<String> {
    let t = bruto.trim();
    if t.is_empty() || t.chars().count() > MAX_NOME || t.chars().any(char::is_control) || t.starts_with('-') {
        return None;
    }
    Some(t.to_string())
}

/// A lista aceita: nomes válidos, sem repetição (sem diferenciar maiúsculas), no máximo `MAX_APPS`.
pub fn filtrar_apps(lista: &[String]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for bruto in lista {
        let Some(n) = normalizar_app(bruto) else { continue };
        if out.iter().any(|x| x.eq_ignore_ascii_case(&n)) {
            continue;
        }
        out.push(n);
        if out.len() >= MAX_APPS {
            break;
        }
    }
    out
}

impl Config {
    pub fn autoriza(&self, app: &str) -> Result<(), Recusa> {
        if !self.ligado {
            return Err(Recusa::Desligado);
        }
        let alvo = app.trim();
        if alvo.is_empty() || !self.apps.iter().any(|a| a.eq_ignore_ascii_case(alvo)) {
            return Err(Recusa::ForaDaLista(alvo.chars().take(MAX_NOME).filter(|c| !c.is_control()).collect()));
        }
        Ok(())
    }
}

pub fn arquivo() -> PathBuf {
    crate::platform::config_dir().join(ARQUIVO)
}

/// Arquivo ausente ou ilegível é tudo desligado e lista vazia.
pub fn carregar_de(path: &Path) -> Config {
    let c: Config = std::fs::read(path).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
    Config { ligado: c.ligado, apps: filtrar_apps(&c.apps) }
}

pub fn salvar_em(path: &Path, c: &Config) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        crate::platform::ensure_private_dir(dir).map_err(|e| e.to_string())?;
    }
    let bytes = serde_json::to_vec(c).map_err(|e| e.to_string())?;
    crate::tasks::store::write_atomic(path, &bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn por_padrao_tudo_desligado_e_lista_vazia() {
        let c = Config::default();
        assert!(!c.ligado && c.apps.is_empty());
        assert_eq!(c.autoriza("Notepad"), Err(Recusa::Desligado));
        assert_eq!(carregar_de(Path::new("C:\\nao\\existe\\x.json")), Config::default());
    }

    #[test]
    fn ligado_mas_fora_da_lista_recusa_com_explicacao() {
        let c = Config { ligado: true, apps: vec![] };
        let r = c.autoriza("Notepad").unwrap_err();
        assert_eq!(r, Recusa::ForaDaLista("Notepad".into()));
        assert!(r.explicacao().contains("não está na lista"));
    }

    #[test]
    fn app_da_lista_vale_sem_diferenciar_maiusculas() {
        let c = Config { ligado: true, apps: vec!["Notepad".into()] };
        assert_eq!(c.autoriza("notepad"), Ok(()));
        assert!(c.autoriza("Notepad2").is_err());
        assert!(c.autoriza("  ").is_err());
    }

    #[test]
    fn a_lista_descarta_nomes_invalidos_repetidos_e_o_excesso() {
        let mut l: Vec<String> = vec!["Calc".into(), "calc".into(), "".into(), "-x".into(), "a\nb".into(), "x".repeat(65)];
        l.extend((0..40).map(|i| format!("App{i}")));
        let f = filtrar_apps(&l);
        assert_eq!(f.len(), MAX_APPS);
        assert_eq!(f[0], "Calc");
        assert!(!f.iter().any(|a| a.eq_ignore_ascii_case("-x")));
    }

    #[test]
    fn grava_e_le_de_volta_revalidando() {
        let dir = std::env::temp_dir().join(format!("lumen-cu-{}", std::process::id()));
        let p = dir.join("computador.json");
        salvar_em(&p, &Config { ligado: true, apps: vec!["Notepad".into()] }).unwrap();
        assert_eq!(carregar_de(&p), Config { ligado: true, apps: vec!["Notepad".into()] });
        std::fs::write(&p, br#"{"ligado":true,"apps":["-ruim","Calc"]}"#).unwrap();
        assert_eq!(carregar_de(&p).apps, vec!["Calc".to_string()]);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
