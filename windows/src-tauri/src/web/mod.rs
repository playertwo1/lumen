//! J16: o Lumen lê páginas da web e age nelas pelo Agent Browser, no navegador do próprio dono (Chrome ou Edge com a porta de depuração) e só em sites permitidos.
//!
//! M6.1 a M6.3 só leem (`leitura`). M6.4 clica e preenche (`acao`: `agir_na_pagina`, risco médio, e
//! `enviar_formulario`, risco alto) e M6.5 baixa arquivos (`download`: `baixar_arquivo`, risco alto).
//! - `autorizacao`: a chave geral "Pode navegar na web" (desligada), a lista de domínios (vazia) e a
//!   normalização de endereços (só http e https; sem usuário e senha, sem rede local a não ser que o dono liste).
//! - `adaptador`: o Agent Browser em processo separado, conectado à porta do navegador do dono, com prazo e diagnóstico.
//! - `leitura`: a ferramenta `ler_pagina` do chat (risco baixo).
//! - `pagina`: o snapshot em controles, e o que nunca se preenche (senha, cartão) nem se clica sem o clique do dono.
//! - `acao` e `download`: as ferramentas de ação, só no chat do Lumen (capacidade `web_acao`).
//!
//! Sem vigia, sem laço, sem timer: o diagnóstico roda quando a página de Ajustes abre e o navegador só
//! existe durante uma leitura pedida pelo chat, fechado no fim. Com tudo desligado nada roda.

pub mod acao;
pub mod adaptador;
pub mod autorizacao;
pub mod download;
pub mod leitura;
pub mod pagina;

use serde::Serialize;
use tauri::WebviewWindow;

use autorizacao::Config;

fn so_hub(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == crate::HUB_LABEL {
        Ok(())
    } else {
        Err("not from this window".into())
    }
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NavegadorView {
    /// `pronto`, `ausente`, `incompativel` ou `falhou`.
    pub estado: &'static str,
    pub versao: Option<String>,
    /// A porta de depuração do navegador do dono responde em 127.0.0.1 (só leitura; nada é aberto nem enviado).
    pub aberto: bool,
}

pub fn navegador_view(e: adaptador::Estado) -> NavegadorView {
    match e {
        adaptador::Estado::Pronto(v) => NavegadorView {
            estado: "pronto",
            versao: Some(v),
            aberto: false,
        },
        adaptador::Estado::Ausente => NavegadorView {
            estado: "ausente",
            versao: None,
            aberto: false,
        },
        adaptador::Estado::Incompativel(v) => NavegadorView {
            estado: "incompativel",
            versao: Some(v),
            aberto: false,
        },
        adaptador::Estado::Falhou(_) => NavegadorView {
            estado: "falhou",
            versao: None,
            aberto: false,
        },
    }
}

/// Só tenta uma conexão local curta à porta de depuração; não manda nenhum dado.
fn porta_do_dono_responde() -> bool {
    use std::net::{Ipv4Addr, SocketAddr, TcpStream};
    let addr = SocketAddr::from((Ipv4Addr::LOCALHOST, adaptador::PORTA_DEPURACAO));
    TcpStream::connect_timeout(&addr, std::time::Duration::from_millis(400)).is_ok()
}

#[tauri::command]
pub fn web_config(window: WebviewWindow) -> Result<Config, String> {
    so_hub(&window)?;
    Ok(autorizacao::carregar_de(&autorizacao::arquivo()))
}

/// Só leitura, aceita da ilha e do Hub: devolve apenas a chave e a lista, para o painel "Fazer por mim".
/// Quem grava (`web_ligar` e a lista) continua só do Hub.
#[tauri::command]
pub fn web_estado(_window: WebviewWindow) -> Result<Config, String> {
    Ok(autorizacao::carregar_de(&autorizacao::arquivo()))
}

fn mudar(f: impl FnOnce(&mut Config)) -> Result<Config, String> {
    static GRAVANDO: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _g = GRAVANDO
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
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

/// Instalado ou ausente, e se o navegador do dono está com a porta aberta. Roda `--version` uma vez, quando a página abre; nenhum navegador é aberto.
#[tauri::command]
pub async fn web_diagnostico(window: WebviewWindow) -> Result<NavegadorView, String> {
    so_hub(&window)?;
    tokio::task::spawn_blocking(|| {
        let mut v = navegador_view(adaptador::diagnostico(
            &adaptador::LocalizadorReal,
            &crate::computer_use::adaptador::ProcessoReal,
        ));
        v.aberto = porta_do_dono_responde();
        v
    })
    .await
    .map_err(|_| "o diagnóstico foi interrompido".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn o_estado_devolve_so_ligado_e_a_lista() {
        let dir = std::env::temp_dir().join(format!("lumen-estado-{}-web", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("estado.json");
        std::fs::write(
            &path,
            br#"{"ligado":true,"dominios":["a.test"],"segredo":"x"}"#,
        )
        .unwrap();
        let v = serde_json::to_value(autorizacao::carregar_de(&path)).unwrap();
        let mut chaves: Vec<_> = v.as_object().unwrap().keys().cloned().collect();
        chaves.sort();
        assert_eq!(chaves, vec!["dominios".to_string(), "ligado".to_string()]);
        let _ = std::fs::remove_dir_all(&dir);
        let src = include_str!("mod.rs").split("#[cfg(test)]").next().unwrap();
        let corpo = src
            .split("pub fn web_estado")
            .nth(1)
            .unwrap()
            .split("fn mudar(")
            .next()
            .unwrap();
        assert!(!corpo.contains("so_hub") && !corpo.contains("mudar("));
    }

    #[test]
    fn o_diagnostico_vira_a_vista_dos_ajustes() {
        assert_eq!(
            navegador_view(adaptador::Estado::Ausente),
            NavegadorView {
                estado: "ausente",
                versao: None,
                aberto: false
            }
        );
        assert_eq!(
            navegador_view(adaptador::Estado::Pronto("0.42.0".into())).estado,
            "pronto"
        );
        assert_eq!(
            navegador_view(adaptador::Estado::Incompativel("1.0.0".into())).estado,
            "incompativel"
        );
        assert_eq!(
            navegador_view(adaptador::Estado::Falhou("x".into())).versao,
            None
        );
    }

    /// A leitura, a lista e os Ajustes nunca têm comando de ação nem de perfil do dono; o adaptador só tem os
    /// três da M6.4 e M6.5 (clicar, preencher e baixar), e nenhum arquivo mexe em cookie, login salvo ou script.
    #[test]
    fn a_leitura_nunca_tem_comando_de_acao_nem_de_perfil_do_dono() {
        let fora_dos_testes = |src: &'static str| src.split("#[cfg(test)]").next().unwrap();
        let sempre = [
            "\"eval\"",
            "\"cookies\"",
            "\"storage\"",
            "\"auth\"",
            "\"state\"",
            "\"clipboard\"",
            "\"upload\"",
            "\"keyboard\"",
            "\"--headed\"",
            "\"--auto-connect\"",
            "\"--profile\"",
            "\"--state\"",
            "\"--restore\"",
            "\"--session-name\"",
            "\"--allow-file-access\"",
            "\"--extension\"",
            "\"--executable-path\"",
            "\"--args\"",
            "\"--ignore-https-errors\"",
            "\"--headers\"",
            "\"--proxy\"",
        ];
        let acoes = [
            "\"click\"",
            "\"dblclick\"",
            "\"fill\"",
            "\"press\"",
            "\"download\"",
            "\"check\"",
            "\"select\"",
            "\"drag\"",
            "\"batch\"",
        ];
        for src in [
            include_str!("adaptador.rs"),
            include_str!("leitura.rs"),
            include_str!("autorizacao.rs"),
            include_str!("mod.rs"),
            include_str!("acao.rs"),
            include_str!("download.rs"),
            include_str!("pagina.rs"),
        ] {
            let src = fora_dos_testes(src);
            for cmd in sempre {
                assert!(!src.contains(cmd), "{cmd}");
            }
        }
        for src in [
            include_str!("leitura.rs"),
            include_str!("autorizacao.rs"),
            include_str!("mod.rs"),
            include_str!("acao.rs"),
            include_str!("download.rs"),
            include_str!("pagina.rs"),
        ] {
            let src = fora_dos_testes(src);
            for cmd in acoes {
                assert!(!src.contains(cmd), "{cmd}");
            }
        }
        // O adaptador só tem as ações da M6.4 e M6.5: clicar, preencher (em lote, pela entrada padrão) e baixar.
        let adapt = fora_dos_testes(include_str!("adaptador.rs"));
        for cmd in [
            "\"dblclick\"",
            "\"press\"",
            "\"check\"",
            "\"select\"",
            "\"drag\"",
        ] {
            assert!(!adapt.contains(cmd), "{cmd}");
        }
        for cmd in ["\"click\"", "\"download\"", "\"batch\""] {
            assert!(adapt.contains(cmd), "{cmd}");
        }
    }

    /// Nenhum arquivo da J16 escreve no registro (`log`): o que a página mostra e o que o dono digita só
    /// seguem para quem pediu.
    #[test]
    fn nenhum_arquivo_da_web_escreve_no_log_e_so_o_adaptador_tem_a_palavra_cookie() {
        let log = ["log", "::", "line"].concat();
        for src in [
            include_str!("adaptador.rs"),
            include_str!("leitura.rs"),
            include_str!("autorizacao.rs"),
            include_str!("mod.rs"),
            include_str!("acao.rs"),
            include_str!("download.rs"),
            include_str!("pagina.rs"),
        ] {
            let fora = src.split("#[cfg(test)]").next().unwrap();
            assert!(!fora.contains(&log));
            assert!(
                !fora.contains("println!")
                    && !fora.contains("eprintln!")
                    && !fora.contains("dbg!")
                    && !fora.contains("tracing::")
            );
            assert!(
                !fora.contains("get_cookies")
                    && !fora.contains("document.cookie")
                    && !fora.contains("localStorage")
            );
        }
    }

    #[test]
    fn so_o_adaptador_chama_processo_e_o_unico_texto_que_ele_monta_sao_constantes() {
        let adapt = include_str!("adaptador.rs")
            .split("#[cfg(test)]")
            .next()
            .unwrap();
        // A espera por conteúdo é uma constante: nada do pedido nem da página entra na expressão.
        assert!(adapt.contains("const CONDICAO_CONTEUDO: &str"));
        for src in [
            include_str!("leitura.rs"),
            include_str!("autorizacao.rs"),
            include_str!("acao.rs"),
            include_str!("download.rs"),
            include_str!("pagina.rs"),
        ] {
            assert!(!src
                .split("#[cfg(test)]")
                .next()
                .unwrap()
                .contains("Command::new"));
        }
    }
}
