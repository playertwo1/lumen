//! J16: o Lumen lê páginas da web pelo Agent Browser, num navegador isolado e só em sites permitidos.
//!
//! M6.1 a M6.3 só leem (`leitura`); clicar, preencher e baixar (M6.4 a M6.7) ainda não existem.
//! - `autorizacao`: a chave geral "Pode navegar na web" (desligada), a lista de domínios (vazia) e a
//!   normalização de endereços (só http e https; sem usuário e senha, sem rede local a não ser que o dono liste).
//! - `adaptador`: o Agent Browser em processo separado, com perfil na pasta do app, prazo e diagnóstico.
//! - `leitura`: a ferramenta `ler_pagina` do chat (risco baixo).
//!
//! Sem vigia, sem laço, sem timer: o diagnóstico roda quando a página de Ajustes abre e o navegador só
//! existe durante uma leitura pedida pelo chat, fechado no fim. Com tudo desligado nada roda.

pub mod adaptador;
pub mod autorizacao;
pub mod leitura;

use serde::Serialize;
use tauri::WebviewWindow;

use autorizacao::Config;

fn so_hub(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == crate::HUB_LABEL { Ok(()) } else { Err("not from this window".into()) }
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NavegadorView {
    /// `pronto`, `ausente`, `incompativel` ou `falhou`.
    pub estado: &'static str,
    pub versao: Option<String>,
}

pub fn navegador_view(e: adaptador::Estado) -> NavegadorView {
    match e {
        adaptador::Estado::Pronto(v) => NavegadorView { estado: "pronto", versao: Some(v) },
        adaptador::Estado::Ausente => NavegadorView { estado: "ausente", versao: None },
        adaptador::Estado::Incompativel(v) => NavegadorView { estado: "incompativel", versao: Some(v) },
        adaptador::Estado::Falhou(_) => NavegadorView { estado: "falhou", versao: None },
    }
}

#[tauri::command]
pub fn web_config(window: WebviewWindow) -> Result<Config, String> {
    so_hub(&window)?;
    Ok(autorizacao::carregar_de(&autorizacao::arquivo()))
}

fn mudar(f: impl FnOnce(&mut Config)) -> Result<Config, String> {
    static GRAVANDO: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _g = GRAVANDO.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    let path = autorizacao::arquivo();
    let mut c = autorizacao::carregar_de(&path);
    f(&mut c);
    c.dominios = autorizacao::filtrar_dominios(&c.dominios);
    autorizacao::salvar_em(&path, &c)?;
    Ok(c)
}

/// O clique do dono na chave geral.
#[tauri::command]
pub fn web_ligar(window: WebviewWindow, ligado: bool) -> Result<Config, String> {
    so_hub(&window)?;
    mudar(|c| c.ligado = ligado)
}

/// A lista inteira de domínios permitidos (o Rust revalida e normaliza cada um).
#[tauri::command]
pub fn web_dominios(window: WebviewWindow, dominios: Vec<String>) -> Result<Config, String> {
    so_hub(&window)?;
    mudar(|c| c.dominios = dominios)
}

/// Instalado ou ausente. Roda `--version` uma vez, quando a página abre; nenhum navegador é aberto.
#[tauri::command]
pub async fn web_diagnostico(window: WebviewWindow) -> Result<NavegadorView, String> {
    so_hub(&window)?;
    tokio::task::spawn_blocking(|| {
        navegador_view(adaptador::diagnostico(&adaptador::LocalizadorReal, &crate::computer_use::adaptador::ProcessoReal))
    })
    .await
    .map_err(|_| "o diagnóstico foi interrompido".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn o_diagnostico_vira_a_vista_dos_ajustes() {
        assert_eq!(navegador_view(adaptador::Estado::Ausente), NavegadorView { estado: "ausente", versao: None });
        assert_eq!(navegador_view(adaptador::Estado::Pronto("0.42.0".into())).estado, "pronto");
        assert_eq!(navegador_view(adaptador::Estado::Incompativel("1.0.0".into())).estado, "incompativel");
        assert_eq!(navegador_view(adaptador::Estado::Falhou("x".into())).versao, None);
    }

    /// A M6.1 a M6.3 só leem: nenhum comando que clique, preencha, baixe, execute script, mexa em cookie,
    /// em login salvo ou em um navegador já aberto do dono.
    #[test]
    fn a_leitura_nunca_tem_comando_de_acao_nem_de_perfil_do_dono() {
        let fora_dos_testes = |src: &'static str| src.split("#[cfg(test)]").next().unwrap();
        for src in [include_str!("adaptador.rs"), include_str!("leitura.rs"), include_str!("autorizacao.rs"), include_str!("mod.rs")] {
            let src = fora_dos_testes(src);
            for cmd in [
                "\"click\"", "\"dblclick\"", "\"fill\"", "\"press\"", "\"upload\"", "\"download\"", "\"eval\"", "\"check\"",
                "\"select\"", "\"drag\"", "\"keyboard\"", "\"cookies\"", "\"storage\"", "\"auth\"", "\"state\"", "\"clipboard\"",
                "\"--headed\"", "\"--auto-connect\"", "\"--cdp\"", "\"--state\"", "\"--restore\"", "\"--session-name\"",
                "\"--allow-file-access\"", "\"--extension\"", "\"--executable-path\"", "\"--args\"", "\"--ignore-https-errors\"",
                "\"--headers\"", "\"--proxy\"",
            ] {
                assert!(!src.contains(cmd), "{cmd}");
            }
        }
    }

    #[test]
    fn so_o_adaptador_chama_processo_e_o_unico_texto_que_ele_monta_sao_constantes() {
        let adapt = include_str!("adaptador.rs").split("#[cfg(test)]").next().unwrap();
        // A espera por conteúdo é uma constante: nada do pedido nem da página entra na expressão.
        assert!(adapt.contains("const CONDICAO_CONTEUDO: &str"));
        for src in [include_str!("leitura.rs"), include_str!("autorizacao.rs")] {
            assert!(!src.split("#[cfg(test)]").next().unwrap().contains("Command::new"));
        }
    }
}
