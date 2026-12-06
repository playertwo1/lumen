//! J12: os ajudantes de repositório. Esta base traz a configuração por repositório (J12.1), o
//! executor numa worktree própria (J12.2) e a lista fechada do que se pode publicar (J12.7).
//!
//! Tudo desligado por padrão e nada roda sozinho: não há laço, timer nem rede aqui. Os ajudantes
//! concretos (revisor, triagem, conserta CI) e a publicação vêm nas próximas subfases.

pub mod config;
pub mod executor;
pub mod publicacao;

use config::RepoConfig;
use std::sync::Mutex;
use tauri::WebviewWindow;

/// Um comando por vez grava o arquivo.
static GRAVANDO: Mutex<()> = Mutex::new(());

fn so_hub(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == crate::HUB_LABEL { Ok(()) } else { Err("not from this window".into()) }
}

fn mudar(f: impl FnOnce(&mut Vec<RepoConfig>) -> Result<(), &'static str>) -> Result<Vec<RepoConfig>, String> {
    let _guarda = GRAVANDO.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    let dir = config::dir();
    let mut lista = config::carregar_de(&dir);
    f(&mut lista).map_err(str::to_string)?;
    config::salvar_em(&dir, &lista)?;
    Ok(lista)
}

/// A lista de repositórios com algum ajudante ligado (a que não está na lista está tudo desligado).
#[tauri::command]
pub fn ajudantes_listar(window: WebviewWindow) -> Result<Vec<RepoConfig>, String> {
    so_hub(&window)?;
    Ok(config::carregar_de(&config::dir()))
}

/// Grava os interruptores de um repositório (um clique do dono na tela dos ajudantes).
#[tauri::command]
pub fn ajudantes_gravar(window: WebviewWindow, config: RepoConfig) -> Result<Vec<RepoConfig>, String> {
    so_hub(&window)?;
    mudar(|l| config::aplicar(l, config))
}

#[tauri::command]
pub fn ajudantes_remover(window: WebviewWindow, repo: String) -> Result<Vec<RepoConfig>, String> {
    so_hub(&window)?;
    mudar(|l| config::remover(l, &repo))
}

#[cfg(test)]
mod tests {
    #[test]
    fn os_comandos_so_atendem_o_hub_e_estao_registrados() {
        let lib = include_str!("../lib.rs");
        for comando in ["ajudantes_listar", "ajudantes_gravar", "ajudantes_remover"] {
            assert!(lib.contains(&format!("ajudantes::{comando}")), "{comando} não está registrado");
        }
        let codigo = include_str!("mod.rs").split("#[cfg(test)]").next().unwrap();
        assert_eq!(codigo.matches("so_hub(&window)?;").count(), 3);
        assert_eq!(codigo.matches("#[tauri::command]").count(), 3);
    }
}
