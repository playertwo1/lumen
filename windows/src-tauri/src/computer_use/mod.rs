//! J15: o Lumen opera aplicativos pela acessibilidade (Agent Desktop), só em apps autorizados.
//!
//! J15.0a a J15.0c e M5.1 a M5.3 só leem (`leitura`); M5.4 a M5.7 agem (`acao`), sempre com o clique do dono.
//! - `autorizacao`: a chave geral "Pode controlar este PC" (desligada) e a lista de apps (vazia).
//! - `adaptador`: o Agent Desktop em processo separado, com argumentos, prazo e diagnóstico.
//! - `leitura`: a ferramenta `ler_tela` do chat (risco baixo).
//! - `resultado`: o contrato do resultado com a via usada.
//! - `acao`: a ferramenta `agir_na_tela` (risco médio, cartão do chat): clicar e digitar, com robustez (M5.5),
//!   sequência de passos (M5.6) e os bloqueios de segurança de `bloqueio` (M5.7).
//!
//! Sem vigia, sem laço, sem timer: o diagnóstico roda quando a página de Ajustes abre e a leitura
//! quando o chat pede. Com tudo desligado nada roda.

pub mod acao;
pub mod adaptador;
pub mod autorizacao;
pub mod bloqueio;
pub(crate) mod comum;
pub mod esc;
pub mod guard;
pub mod leitura;
pub mod resultado;

use serde::Serialize;
use tauri::{Emitter, Manager, WebviewWindow};

use autorizacao::{Aprovacao, Config, ModoAgente};

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgenteView {
    /// `pronto`, `ausente`, `incompativel` ou `falhou`.
    pub estado: &'static str,
    pub versao: Option<String>,
}

pub fn agente_view(e: adaptador::Estado) -> AgenteView {
    match e {
        adaptador::Estado::Pronto(v) => AgenteView {
            estado: "pronto",
            versao: Some(v),
        },
        adaptador::Estado::Ausente => AgenteView {
            estado: "ausente",
            versao: None,
        },
        adaptador::Estado::Incompativel(v) => AgenteView {
            estado: "incompativel",
            versao: Some(v),
        },
        adaptador::Estado::Falhou(_) => AgenteView {
            estado: "falhou",
            versao: None,
        },
    }
}

#[tauri::command]
pub fn computador_config(window: WebviewWindow) -> Result<Config, String> {
    crate::window_guard::only_hub(&window)?;
    Ok(autorizacao::carregar_de(&autorizacao::arquivo()))
}

/// Só leitura, aceita da ilha e do Hub: devolve apenas a chave e a lista, para o painel "Fazer por mim".
/// Quem grava (`computador_ligar` e a lista) continua só do Hub.
#[tauri::command]
pub fn computador_estado(_window: WebviewWindow) -> Result<Config, String> {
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
    c.apps = autorizacao::filtrar_apps(&c.apps);
    autorizacao::salvar_em(&path, &c)?;
    Ok(c)
}

fn emitir_config(window: &WebviewWindow, config: &Config) {
    let _ = window
        .app_handle()
        .emit("computador-config-changed", config);
}

/// O clique do dono na chave geral.
#[tauri::command]
pub fn computador_ligar(window: WebviewWindow, ligado: bool) -> Result<Config, String> {
    crate::window_guard::only_hub(&window)?;
    let c = mudar(|c| c.ligado = ligado)?;
    emitir_config(&window, &c);
    Ok(c)
}

/// "Quais aplicativos": só os da lista (padrão) ou todos. Os bloqueios de senha, credenciais, elevação,
/// administrador e cofre continuam valendo nos dois.
#[tauri::command]
pub fn computador_todos_apps(window: WebviewWindow, todos: bool) -> Result<Config, String> {
    crate::window_guard::only_hub(&window)?;
    let c = mudar(|c| c.todos_apps = todos)?;
    emitir_config(&window, &c);
    Ok(c)
}

/// "Aprovação": cada passo (padrão), o plano uma vez ou nunca. Mudar a escolha esquece um plano já aprovado.
#[tauri::command]
pub fn computador_aprovacao(window: WebviewWindow, aprovacao: Aprovacao) -> Result<Config, String> {
    crate::window_guard::only_hub(&window)?;
    acao::esquecer_plano();
    let c = mudar(|c| c.aprovacao = aprovacao)?;
    emitir_config(&window, &c);
    Ok(c)
}

/// "Segure Shift direito para pedir ao Lumen": liga ou desliga o gancho de teclado na hora.
#[tauri::command]
pub fn computador_shift_direito(window: WebviewWindow, ligado: bool) -> Result<Config, String> {
    crate::window_guard::only_hub(&window)?;
    let c = mudar(|c| c.shift_direito = ligado)?;
    crate::flow::agente::sincronizar(window.app_handle());
    emitir_config(&window, &c);
    Ok(c)
}

/// O atalho do agente que o dono gravou no Hub. Antes de gravar, a tecla é checada contra o ditado, a tecla de
/// cancelar e os outros atalhos do Lumen: em conflito a mensagem volta e nada é gravado.
#[tauri::command]
pub fn computador_atalho_agente(
    window: WebviewWindow,
    atalho: Vec<String>,
) -> Result<Config, String> {
    crate::window_guard::only_hub(&window)?;
    let app = window.app_handle();
    let codes = crate::flow::checar_atalho_agente(app, &atalho)?;
    let c = mudar(|c| c.atalho_agente = codes)?;
    crate::flow::agente::sincronizar(app);
    emitir_config(&window, &c);
    Ok(c)
}

/// "Modo do agente": segurar para falar (padrão) ou tocar para começar e parar.
#[tauri::command]
pub fn computador_modo_agente(window: WebviewWindow, modo: ModoAgente) -> Result<Config, String> {
    crate::window_guard::only_hub(&window)?;
    let c = mudar(|c| c.modo_agente = modo)?;
    crate::flow::agente::sincronizar(window.app_handle());
    emitir_config(&window, &c);
    Ok(c)
}

/// A lista inteira de aplicativos autorizados (o Rust revalida cada nome).
#[tauri::command]
pub fn computador_apps(window: WebviewWindow, apps: Vec<String>) -> Result<Config, String> {
    crate::window_guard::only_hub(&window)?;
    let c = mudar(|c| c.apps = apps)?;
    emitir_config(&window, &c);
    Ok(c)
}

/// Instalado ou ausente. Roda `version` uma vez, quando a página abre; nada mais é tentado.
#[tauri::command]
pub async fn computador_diagnostico(window: WebviewWindow) -> Result<AgenteView, String> {
    crate::window_guard::only_hub(&window)?;
    tokio::task::spawn_blocking(|| {
        agente_view(adaptador::diagnostico(
            &adaptador::LocalizadorReal,
            &adaptador::ProcessoReal,
        ))
    })
    .await
    .map_err(|_| "o diagnóstico foi interrompido".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn o_estado_devolve_so_ligado_e_a_lista() {
        let dir =
            std::env::temp_dir().join(format!("lumen-estado-{}-computador", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("estado.json");
        std::fs::write(&path, br#"{"ligado":true,"apps":["a.test"],"segredo":"x"}"#).unwrap();
        let v = serde_json::to_value(autorizacao::carregar_de(&path)).unwrap();
        let mut chaves: Vec<_> = v.as_object().unwrap().keys().cloned().collect();
        chaves.sort();
        // Só as escolhas do dono (nunca um campo qualquer do arquivo).
        assert_eq!(
            chaves,
            [
                "apps",
                "aprovacao",
                "atalhoAgente",
                "ligado",
                "modoAgente",
                "shiftDireito",
                "todosApps"
            ]
            .map(String::from)
            .to_vec()
        );
        let _ = std::fs::remove_dir_all(&dir);
        let src = include_str!("mod.rs").split("#[cfg(test)]").next().unwrap();
        let corpo = src
            .split("pub fn computador_estado")
            .nth(1)
            .unwrap()
            .split("fn mudar(")
            .next()
            .unwrap();
        assert!(!corpo.contains("only_hub") && !corpo.contains("mudar("));
    }

    #[test]
    fn gravacoes_do_computador_emitem_evento_e_preservam_only_hub() {
        let src = include_str!("mod.rs")
            .replace("\r\n", "\n")
            .split("#[cfg(test)]")
            .next()
            .unwrap()
            .to_string();
        assert!(src.contains("emit(\"computador-config-changed\", config)"));
        for cmd in [
            "pub fn computador_ligar",
            "pub fn computador_todos_apps",
            "pub fn computador_aprovacao",
            "pub fn computador_shift_direito",
            "pub fn computador_atalho_agente",
            "pub fn computador_modo_agente",
            "pub fn computador_apps",
        ] {
            let corpo = src
                .split(cmd)
                .nth(1)
                .unwrap()
                .split("\n}\n")
                .next()
                .unwrap();
            assert!(corpo.contains("only_hub(&window)?"), "{cmd}");
            assert!(corpo.contains("emitir_config(&window, &c);"), "{cmd}");
        }
    }

    #[test]
    fn o_diagnostico_vira_a_vista_dos_ajustes() {
        assert_eq!(
            agente_view(adaptador::Estado::Ausente),
            AgenteView {
                estado: "ausente",
                versao: None
            }
        );
        assert_eq!(
            agente_view(adaptador::Estado::Pronto("1.3.1".into())).estado,
            "pronto"
        );
        assert_eq!(
            agente_view(adaptador::Estado::Incompativel("2.0.0".into())).estado,
            "incompativel"
        );
        assert_eq!(
            agente_view(adaptador::Estado::Falhou("x".into())).versao,
            None
        );
    }

    #[test]
    fn a_leitura_nunca_tem_comando_de_acao_e_so_a_acao_chama_agir() {
        let fora_dos_testes = |src: &'static str| src.split("#[cfg(test)]").next().unwrap();
        // A ferramenta de leitura (M5.2) segue só lendo.
        for cmd in [
            "\"click\"",
            "\"double-click\"",
            "\"set-value\"",
            "\"press\"",
            "\"mouse-click\"",
            "\"--headed\"",
            ".agir(",
        ] {
            assert!(
                !fora_dos_testes(include_str!("leitura.rs")).contains(cmd),
                "{cmd}"
            );
        }
        // Os comandos de ação só existem em `agir` (adaptador) e quem o chama é `acao.rs`.
        for src in [
            include_str!("autorizacao.rs"),
            include_str!("bloqueio.rs"),
            include_str!("resultado.rs"),
            include_str!("mod.rs"),
        ] {
            assert!(!fora_dos_testes(src).contains(".agir("));
        }
        // Nenhum caminho por coordenada: a ação só age em controle com referência.
        for src in [include_str!("adaptador.rs"), include_str!("acao.rs")] {
            let src = fora_dos_testes(src);
            for cmd in ["mouse-click", "mouse-move", "--xy", "\"drag\"", "\"hover\""] {
                assert!(!src.contains(cmd), "{cmd}");
            }
        }
    }
}
