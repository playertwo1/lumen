// Avisos do Windows: as escolhas do dono (Ajustes → Integrações → Avisos do Windows), em
// avisos-windows.json ao lado de settings.json. Só há aqui o que liga e desliga: nenhum texto de aviso,
// nome de pessoa ou conversa é gravado. Os apps que já mandaram aviso (id e nome do programa) ficam
// guardados para a lista dos Ajustes aparecer antes do próximo aviso.

use std::path::PathBuf;

use serde::{Deserialize, Serialize};

const MAX_APPS: usize = 200;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct KnownApp {
    pub id: String,
    pub name: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Prefs {
    /// Lê os avisos do Windows e mostra na ilha (depois do "Permitir").
    pub enabled: bool,
    /// Pula os apps que o Lumen já cobre (WhatsApp, Outlook), para não repetir.
    pub skip_covered: bool,
    /// Os apps desligados pelo dono (id do app). Os demais ficam ligados.
    pub off_apps: Vec<String>,
    /// Os apps que já mandaram aviso.
    pub known_apps: Vec<KnownApp>,
}

impl Default for Prefs {
    fn default() -> Self {
        Prefs {
            enabled: false,
            skip_covered: true,
            off_apps: vec![],
            known_apps: vec![],
        }
    }
}

impl Prefs {
    /// O que um arquivo (ou a página) pode trazer, de volta para dentro das regras.
    pub fn cleaned(mut self) -> Prefs {
        self.off_apps.retain(|id| !id.is_empty() && id.len() <= 256);
        self.off_apps.sort();
        self.off_apps.dedup();
        self.off_apps.truncate(MAX_APPS);
        self.known_apps
            .retain(|a| !a.id.is_empty() && a.id.len() <= 256);
        for app in &mut self.known_apps {
            app.name = app.name.chars().take(80).collect();
        }
        self.known_apps.sort_by(|a, b| a.id.cmp(&b.id));
        self.known_apps.dedup_by(|a, b| a.id == b.id);
        self.known_apps.truncate(MAX_APPS);
        self
    }

    pub fn app_on(&self, id: &str) -> bool {
        !self.off_apps.iter().any(|x| x == id)
    }

    /// Anota um app novo; devolve `true` se mudou algo que vale gravar.
    pub fn learn(&mut self, id: &str, name: &str) -> bool {
        if id.is_empty() || id.len() > 256 {
            return false;
        }
        if let Some(app) = self.known_apps.iter_mut().find(|a| a.id == id) {
            if app.name != name && !name.is_empty() {
                app.name = name.chars().take(80).collect();
                return true;
            }
            return false;
        }
        if self.known_apps.len() >= MAX_APPS {
            return false;
        }
        self.known_apps.push(KnownApp {
            id: id.to_string(),
            name: name.chars().take(80).collect(),
        });
        true
    }

    pub fn set_app(&mut self, id: &str, on: bool) {
        self.off_apps.retain(|x| x != id);
        if !on && !id.is_empty() {
            self.off_apps.push(id.to_string());
        }
    }
}

fn path() -> PathBuf {
    crate::platform::config_dir().join("avisos-windows.json")
}

pub fn load() -> Prefs {
    std::fs::read(path())
        .ok()
        .and_then(|b| serde_json::from_slice::<Prefs>(&b).ok())
        .unwrap_or_default()
        .cleaned()
}

pub fn save(prefs: &Prefs) {
    let path = path();
    let Some(dir) = path.parent() else { return };
    let temp = path.with_extension(format!("json.lumen-{}", std::process::id()));
    let written = crate::platform::ensure_private_dir(dir)
        .and_then(|()| serde_json::to_vec_pretty(prefs).map_err(std::io::Error::other))
        .and_then(|json| std::fs::write(&temp, json))
        .and_then(|()| std::fs::rename(&temp, &path));
    if let Err(err) = written {
        let _ = std::fs::remove_file(&temp);
        crate::log::line(format!(
            "avisos-windows: não deu para gravar avisos-windows.json: {err}"
        ));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn padrao_pula_os_apps_cobertos_e_comeca_desligado() {
        let p: Prefs = serde_json::from_str("{}").unwrap();
        assert_eq!(p, Prefs::default());
        assert!(!p.enabled && p.skip_covered);
    }

    #[test]
    fn app_novo_nasce_ligado_e_o_desligado_e_lembrado() {
        let mut p = Prefs::default();
        assert!(p.learn("App.Um", "App Um"));
        assert!(!p.learn("App.Um", "App Um"));
        assert!(p.app_on("App.Um"));
        p.set_app("App.Um", false);
        assert!(!p.app_on("App.Um"));
        p.set_app("App.Um", true);
        assert!(p.app_on("App.Um"));
    }

    #[test]
    fn limpeza_tira_lixo_e_repetidos() {
        let p = Prefs {
            enabled: true,
            skip_covered: false,
            off_apps: vec!["b".into(), "".into(), "a".into(), "b".into()],
            known_apps: vec![
                KnownApp {
                    id: "x".into(),
                    name: "n".repeat(500),
                },
                KnownApp {
                    id: "x".into(),
                    name: "y".into(),
                },
            ],
        }
        .cleaned();
        assert_eq!(p.off_apps, ["a", "b"]);
        assert_eq!(p.known_apps.len(), 1);
        assert_eq!(p.known_apps[0].name.chars().count(), 80);
    }

    #[test]
    fn nenhum_texto_de_aviso_vai_para_o_arquivo() {
        let json = serde_json::to_string(&Prefs::default()).unwrap();
        assert!(!json.contains("body") && !json.contains("title"));
    }
}
