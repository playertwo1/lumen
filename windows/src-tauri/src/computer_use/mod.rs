//! J15: o Lumen opera aplicativos pela acessibilidade (Agent Desktop), só em apps autorizados.
//!
//! Esta metade (J15.0a a J15.0c, M5.1 a M5.3) só LÊ: não existe clique nem digitação ainda.
//! - `autorizacao`: a chave geral "Pode controlar este PC" (desligada) e a lista de apps (vazia).
//! - `adaptador`: o Agent Desktop em processo separado, com argumentos, prazo e diagnóstico.
//! - `leitura`: a ferramenta `ler_tela` do chat (risco baixo).
//! - `resultado`: o contrato do resultado com a via usada, para a M5.4.
//!
//! Sem vigia, sem laço, sem timer: o diagnóstico roda quando a página de Ajustes abre e a leitura
//! quando o chat pede. Com tudo desligado nada roda.

pub mod adaptador;
pub mod autorizacao;
pub mod leitura;
pub mod resultado;

use serde::Serialize;
use tauri::WebviewWindow;

use autorizacao::Config;

fn so_hub(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == crate::HUB_LABEL { Ok(()) } else { Err("not from this window".into()) }
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgenteView {
    /// `pronto`, `ausente`, `incompativel` ou `falhou`.
    pub estado: &'static str,
    pub versao: Option<String>,
}

pub fn agente_view(e: adaptador::Estado) -> AgenteView {
    match e {
        adaptador::Estado::Pronto(v) => AgenteView { estado: "pronto", versao: Some(v) },
        adaptador::Estado::Ausente => AgenteView { estado: "ausente", versao: None },
        adaptador::Estado::Incompativel(v) => AgenteView { estado: "incompativel", versao: Some(v) },
        adaptador::Estado::Falhou(_) => AgenteView { estado: "falhou", versao: None },
    }
}

#[tauri::command]
pub fn computador_config(window: WebviewWindow) -> Result<Config, String> {
    so_hub(&window)?;
    Ok(autorizacao::carregar_de(&autorizacao::arquivo()))
}

fn mudar(f: impl FnOnce(&mut Config)) -> Result<Config, String> {
    static GRAVANDO: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _g = GRAVANDO.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    let path = autorizacao::arquivo();
    let mut c = autorizacao::carregar_de(&path);
    f(&mut c);
    c.apps = autorizacao::filtrar_apps(&c.apps);
    autorizacao::salvar_em(&path, &c)?;
    Ok(c)
}

/// O clique do dono na chave geral.
#[tauri::command]
pub fn computador_ligar(window: WebviewWindow, ligado: bool) -> Result<Config, String> {
    so_hub(&window)?;
    mudar(|c| c.ligado = ligado)
}

/// A lista inteira de aplicativos autorizados (o Rust revalida cada nome).
#[tauri::command]
pub fn computador_apps(window: WebviewWindow, apps: Vec<String>) -> Result<Config, String> {
    so_hub(&window)?;
    mudar(|c| c.apps = apps)
}

/// Instalado ou ausente. Roda `version` uma vez, quando a página abre; nada mais é tentado.
#[tauri::command]
pub async fn computador_diagnostico(window: WebviewWindow) -> Result<AgenteView, String> {
    so_hub(&window)?;
    tokio::task::spawn_blocking(|| agente_view(adaptador::diagnostico(&adaptador::LocalizadorReal, &adaptador::ProcessoReal)))
        .await
        .map_err(|_| "o diagnóstico foi interrompido".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn o_diagnostico_vira_a_vista_dos_ajustes() {
        assert_eq!(agente_view(adaptador::Estado::Ausente), AgenteView { estado: "ausente", versao: None });
        assert_eq!(agente_view(adaptador::Estado::Pronto("1.3.1".into())).estado, "pronto");
        assert_eq!(agente_view(adaptador::Estado::Incompativel("2.0.0".into())).estado, "incompativel");
        assert_eq!(agente_view(adaptador::Estado::Falhou("x".into())).versao, None);
    }

    #[test]
    fn nenhuma_acao_de_clique_ou_digitacao_existe_nesta_metade() {
        for src in [include_str!("adaptador.rs"), include_str!("leitura.rs")] {
            for cmd in ["\"click\"", "\"double-click\"", "\"set-value\"", "\"press\"", "\"mouse-click\"", "\"--headed\""] {
                // Só os testes falam desses nomes, para provar que a leitura não os usa.
                let fora_dos_testes = src.split("#[cfg(test)]").next().unwrap();
                assert!(!fora_dos_testes.contains(cmd), "{cmd}");
            }
        }
    }
}
