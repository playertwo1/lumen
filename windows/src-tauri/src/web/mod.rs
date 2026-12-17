//! J16: o Lumen lê páginas da web e age nelas pelo Agent Browser, no navegador do próprio dono (Chrome ou Edge com a porta de depuração) e só em sites permitidos.
//!
//! M6.1 a M6.3 só leem (`leitura`). M6.4 clica e preenche (`acao`: `agir_na_pagina`, risco médio, e
//! `enviar_formulario`, risco alto) e M6.5 baixa arquivos (`download`: `baixar_arquivo`, risco alto).
//! - `autorizacao`: a chave geral "Pode navegar na web" (desligada), a lista de domínios (vazia), a opção
//!   "Todos os sites" (desligada, só pelo Hub) e a normalização de endereços (só http e https; sem usuário e
//!   senha, sem rede local a não ser que o dono liste).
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
pub mod depuracao;
pub mod download;
pub mod firefox;
pub mod leitura;
pub mod pagina;
pub mod radar;

use serde::Serialize;
use tauri::{Manager, WebviewWindow};

use crate::computer_use::autorizacao::ModoAgente;
use autorizacao::{Config, Navegador};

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
    depuracao::responde(adaptador::PORTA_DEPURACAO)
}

/// O navegador escolhido e o que o Lumen vê no PC: os instalados e se a depuração dele está ligada.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NavegadorEscolha {
    pub escolhido: Navegador,
    /// `chrome` e `edge`, os que estão instalados neste PC.
    pub instalados: Vec<&'static str>,
    /// O dono ligou a depuração do navegador escolhido e a porta responde agora (a janela própria: a janela aberta).
    pub depuracao: bool,
}

fn instalados() -> Vec<&'static str> {
    let var = |k: &str| std::env::var_os(k).map(std::path::PathBuf::from);
    let mut v: Vec<&'static str> = Vec::new();
    for (p, qual) in candidatos_do_navegador(
        var("ProgramFiles").as_deref(),
        var("ProgramFiles(x86)").as_deref(),
        var("LOCALAPPDATA").as_deref(),
    ) {
        if p.is_file() && !v.contains(&qual) {
            v.push(qual);
        }
    }
    v
}

fn escolha_de(nav: Navegador) -> NavegadorEscolha {
    let depuracao = match nav {
        Navegador::JanelaPropria => porta_do_dono_responde(),
        outro => depuracao::porta_do_dono(outro).is_ok(),
    };
    NavegadorEscolha {
        escolhido: nav,
        instalados: instalados(),
        depuracao,
    }
}

/// O navegador escolhido na Navegação web e a situação dele (só leitura, só do Hub).
#[tauri::command]
pub async fn web_navegador(window: WebviewWindow) -> Result<NavegadorEscolha, String> {
    crate::window_guard::only_hub(&window)?;
    let nav = autorizacao::carregar_de(&autorizacao::arquivo()).navegador;
    tokio::task::spawn_blocking(move || escolha_de(nav))
        .await
        .map_err(|_| "a leitura foi interrompida".to_string())
}

/// "Em qual navegador o Lumen age": `edge`, `chrome` ou `janela_propria`. Só pelo Hub.
#[tauri::command]
pub async fn web_navegador_definir(
    window: WebviewWindow,
    navegador: String,
) -> Result<NavegadorEscolha, String> {
    crate::window_guard::only_hub(&window)?;
    let nav = Navegador::de_texto(&navegador).ok_or("navegador desconhecido")?;
    tokio::task::spawn_blocking(move || -> Result<NavegadorEscolha, String> {
        mudar(|c| c.navegador = nav)?;
        Ok(escolha_de(nav))
    })
    .await
    .map_err(|_| "a gravação foi interrompida".to_string())?
}

/// O clique do dono em "Abrir a página de depuração": abre o Edge ou o Chrome escolhido com a página de
/// inspeção como argumento. Nunca leva a opção de porta de depuração, e só roda pelo clique.
#[tauri::command]
pub async fn web_abrir_inspecao(window: WebviewWindow, navegador: String) -> Result<(), String> {
    crate::window_guard::only_hub(&window)?;
    let nav = Navegador::de_texto(&navegador).ok_or("navegador desconhecido")?;
    let url = depuracao::url_de_inspecao(nav)
        .ok_or("escolha o Edge ou o Chrome para abrir a página de depuração")?;
    tokio::task::spawn_blocking(move || {
        let var = |k: &str| std::env::var_os(k).map(std::path::PathBuf::from);
        let nome = if nav == Navegador::Edge {
            "edge"
        } else {
            "chrome"
        };
        let exe = candidatos_do_navegador(
            var("ProgramFiles").as_deref(),
            var("ProgramFiles(x86)").as_deref(),
            var("LOCALAPPDATA").as_deref(),
        )
        .into_iter()
        .find(|(p, q)| *q == nome && p.is_file())
        .map(|(p, _)| p)
        .ok_or("não achei esse navegador neste computador")?;
        std::process::Command::new(&exe)
            .arg(url)
            .spawn()
            .map(|_| ())
            .map_err(|_| "o navegador não abriu".to_string())
    })
    .await
    .map_err(|_| "a abertura foi interrompida".to_string())?
}

#[tauri::command]
pub fn web_config(window: WebviewWindow) -> Result<Config, String> {
    crate::window_guard::only_hub(&window)?;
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

/// O clique do dono na chave geral. Liga ou desliga o atalho da web na hora (o gancho acompanha a chave).
#[tauri::command]
pub fn web_ligar(window: WebviewWindow, ligado: bool) -> Result<Config, String> {
    crate::window_guard::only_hub(&window)?;
    let c = mudar(|c| c.ligado = ligado)?;
    crate::flow::agente::sincronizar(window.app_handle());
    Ok(c)
}

/// O atalho da Navegação web gravado (vazio = desligado). Só do Hub.
#[tauri::command]
pub fn web_atalho(window: WebviewWindow) -> Result<Config, String> {
    crate::window_guard::only_hub(&window)?;
    Ok(autorizacao::carregar_de(&autorizacao::arquivo()))
}

/// "Mudar atalho" da Navegação web: o mesmo teste de conflito do atalho do Controle do PC (ditado, cancelar,
/// clicar através da ilha e o atalho do PC). Lista vazia desliga o atalho. Em conflito nada é gravado.
#[tauri::command]
pub fn web_atalho_definir(window: WebviewWindow, atalho: Vec<String>) -> Result<Config, String> {
    crate::window_guard::only_hub(&window)?;
    let app = window.app_handle();
    let codes = if atalho.is_empty() {
        Vec::new()
    } else {
        crate::flow::checar_atalho_web(app, &atalho)?
    };
    let c = mudar(|c| c.atalho_web = codes)?;
    crate::flow::agente::sincronizar(app);
    Ok(c)
}

/// "Modo do atalho da web": segurar para falar (padrão) ou tocar para começar e parar. Só do Hub.
#[tauri::command]
pub fn web_modo_atalho_definir(window: WebviewWindow, modo: ModoAgente) -> Result<Config, String> {
    crate::window_guard::only_hub(&window)?;
    let c = mudar(|c| c.modo_web = modo)?;
    crate::flow::agente::sincronizar(window.app_handle());
    Ok(c)
}

/// A lista inteira de domínios permitidos (o Rust revalida e normaliza cada um).
#[tauri::command]
pub fn web_dominios(window: WebviewWindow, dominios: Vec<String>) -> Result<Config, String> {
    crate::window_guard::only_hub(&window)?;
    mudar(|c| c.dominios = dominios)
}

/// "Quais sites": só os da lista (padrão) ou todos os sites http e https públicos. A rede local, os
/// esquemas que não são web e o que pede o clique do dono continuam como são.
#[tauri::command]
pub fn web_todos_sites(window: WebviewWindow, todos: bool) -> Result<Config, String> {
    crate::window_guard::only_hub(&window)?;
    mudar(|c| c.todos_sites = todos)
}

/// Instalado ou ausente, e se o navegador do dono está com a porta aberta. Roda `--version` uma vez, quando a página abre; nenhum navegador é aberto.
#[tauri::command]
pub async fn web_diagnostico(window: WebviewWindow) -> Result<NavegadorView, String> {
    crate::window_guard::only_hub(&window)?;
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

/// Onde procurar o Chrome e depois o Edge, nas pastas de instalação comuns (pura, para teste).
pub fn candidatos_do_navegador(
    program_files: Option<&std::path::Path>,
    program_files_x86: Option<&std::path::Path>,
    local_appdata: Option<&std::path::Path>,
) -> Vec<(std::path::PathBuf, &'static str)> {
    let chrome = ["Google", "Chrome", "Application", "chrome.exe"];
    let edge = ["Microsoft", "Edge", "Application", "msedge.exe"];
    let junta = |base: Option<&std::path::Path>, partes: &[&str]| {
        base.map(|b| partes.iter().fold(b.to_path_buf(), |p, x| p.join(x)))
    };
    let mut v = Vec::new();
    for base in [program_files, program_files_x86, local_appdata] {
        if let Some(p) = junta(base, &chrome) {
            v.push((p, "chrome"));
        }
    }
    for base in [program_files_x86, program_files, local_appdata] {
        if let Some(p) = junta(base, &edge) {
            v.push((p, "edge"));
        }
    }
    v
}

/// Os argumentos: só a porta local e uma pasta de perfil própria do Lumen (o Chrome 136 em diante exige).
pub fn argumentos_do_navegador(perfil: &std::path::Path) -> Vec<String> {
    vec![
        format!("--remote-debugging-port={}", adaptador::PORTA_DEPURACAO),
        format!("--user-data-dir={}", perfil.display()),
    ]
}

/// O clique do dono em "Abrir o navegador para o Lumen": abre o Chrome (ou o Edge) com a porta, numa
/// pasta de perfil própria. Só roda pelo clique, nunca sozinho. Espera até 10 s a porta responder e
/// devolve se ela já responde.
#[tauri::command]
pub async fn web_abrir_navegador(window: WebviewWindow) -> Result<bool, String> {
    crate::window_guard::only_hub(&window)?;
    tokio::task::spawn_blocking(|| {
        let var = |k: &str| std::env::var_os(k).map(std::path::PathBuf::from);
        let local = var("LOCALAPPDATA");
        let (exe, qual) = candidatos_do_navegador(
            var("ProgramFiles").as_deref(),
            var("ProgramFiles(x86)").as_deref(),
            local.as_deref(),
        )
        .into_iter()
        .find(|(p, _)| p.is_file())
        .ok_or_else(|| "não achei o Chrome nem o Edge neste computador".to_string())?;
        let local = local.ok_or_else(|| "não achei a pasta LOCALAPPDATA".to_string())?;
        let perfil = local.join("Lumen").join(qual);
        let _ = std::fs::create_dir_all(&perfil);
        std::process::Command::new(&exe)
            .args(argumentos_do_navegador(&perfil))
            .spawn()
            .map_err(|_| "o navegador não abriu".to_string())?;
        for _ in 0..20 {
            if porta_do_dono_responde() {
                return Ok(true);
            }
            std::thread::sleep(std::time::Duration::from_millis(500));
        }
        Ok(false)
    })
    .await
    .map_err(|_| "a abertura foi interrompida".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn procura_chrome_antes_do_edge_e_abre_so_a_porta_local() {
        let pf = std::path::Path::new("C:/PF");
        let x86 = std::path::Path::new("C:/PF86");
        let c = candidatos_do_navegador(Some(pf), Some(x86), None);
        assert_eq!(c.len(), 4);
        assert_eq!(c[0].1, "chrome");
        assert!(c[0].0.ends_with("Google/Chrome/Application/chrome.exe"));
        assert_eq!(c[2].1, "edge");
        assert!(c[2].0.starts_with(x86));
        let a = argumentos_do_navegador(std::path::Path::new("C:/L/Lumen/chrome"));
        assert_eq!(a[0], "--remote-debugging-port=9222");
        assert!(a[1].starts_with("--user-data-dir="));
        assert_eq!(a.len(), 2);
    }

    #[test]
    fn o_estado_devolve_so_ligado_lista_e_todos_sites() {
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
        assert_eq!(
            chaves,
            vec![
                "atalhoWeb".to_string(),
                "dominios".to_string(),
                "ligado".to_string(),
                "modoWeb".to_string(),
                "navegador".to_string(),
                "todosSites".to_string()
            ]
        );
        let _ = std::fs::remove_dir_all(&dir);
        let src = include_str!("mod.rs").split("#[cfg(test)]").next().unwrap();
        let corpo = src
            .split("pub fn web_estado")
            .nth(1)
            .unwrap()
            .split("fn mudar(")
            .next()
            .unwrap();
        assert!(!corpo.contains("only_hub") && !corpo.contains("mudar("));
    }

    /// O atalho da Navegação web: só o Hub lê e grava; a lista vazia desliga; o conflito é recusado antes de gravar.
    #[test]
    fn o_atalho_da_web_so_grava_pelo_hub() {
        let src = include_str!("mod.rs")
            .replace("\r\n", "\n")
            .split("#[cfg(test)]")
            .next()
            .unwrap()
            .to_string();
        for cmd in [
            "pub fn web_atalho(",
            "pub fn web_atalho_definir",
            "pub fn web_modo_atalho_definir",
        ] {
            let corpo = src
                .split(cmd)
                .nth(1)
                .unwrap()
                .split("\n}\n")
                .next()
                .unwrap();
            assert!(corpo.contains("only_hub(&window)?"), "{cmd}");
        }
        let definir = src
            .split("pub fn web_atalho_definir")
            .nth(1)
            .unwrap()
            .split("\n}\n")
            .next()
            .unwrap();
        assert!(definir.contains("checar_atalho_web(app, &atalho)?"));
        assert!(definir.contains("Vec::new()") && definir.contains("c.atalho_web = codes"));
        assert!(definir.contains("sincronizar(app)"));
        let modo = src
            .split("pub fn web_modo_atalho_definir")
            .nth(1)
            .unwrap()
            .split("\n}\n")
            .next()
            .unwrap();
        assert!(modo.contains("c.modo_web = modo") && modo.contains("sincronizar("));
        // A chave geral também acompanha o gancho.
        let ligar = src
            .split("pub fn web_ligar")
            .nth(1)
            .unwrap()
            .split("\n}\n")
            .next()
            .unwrap();
        assert!(ligar.contains("sincronizar(window.app_handle())"));
        // O padrão de uma instalação nova e de um arquivo antigo: desligado, segurar.
        let c = autorizacao::Config::default();
        assert!(c.atalho_web.is_empty() && c.modo_web == ModoAgente::Segurar);
    }

    /// "Em qual navegador": só o Hub grava, pelo mesmo `mudar` das outras opções da web.
    #[test]
    fn o_navegador_so_grava_pelo_hub() {
        let src = include_str!("mod.rs")
            .replace("\r\n", "\n")
            .split("#[cfg(test)]")
            .next()
            .unwrap()
            .to_string();
        for cmd in [
            "pub async fn web_navegador_definir",
            "pub async fn web_navegador(",
            "pub async fn web_abrir_inspecao",
        ] {
            let corpo = src.split(cmd).nth(1).unwrap();
            assert!(
                corpo
                    .split("\n}\n")
                    .next()
                    .unwrap()
                    .contains("only_hub(&window)?"),
                "{cmd}"
            );
        }
        let definir = src
            .split("pub async fn web_navegador_definir")
            .nth(1)
            .unwrap()
            .split("\n}\n")
            .next()
            .unwrap();
        assert!(definir.contains("mudar(|c| c.navegador = nav)?"));
        assert!(!src
            .split("pub async fn web_navegador(")
            .nth(1)
            .unwrap()
            .split("\n}\n")
            .next()
            .unwrap()
            .contains("mudar("));
        // O abridor da página de inspeção nunca leva a opção de porta de depuração.
        let abridor = src
            .split("pub async fn web_abrir_inspecao")
            .nth(1)
            .unwrap()
            .split("\n}\n")
            .next()
            .unwrap();
        assert!(!abridor.contains("remote-debugging-port"));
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

    /// "Todos os sites" só se grava pelo Hub: o comando passa pelo `only_hub` e pela mesma `mudar`.
    #[test]
    fn o_todos_sites_so_grava_pelo_hub() {
        let src = include_str!("mod.rs")
            .replace("\r\n", "\n")
            .split("#[cfg(test)]")
            .next()
            .unwrap()
            .to_string();
        let corpo = src
            .split("pub fn web_todos_sites")
            .nth(1)
            .unwrap()
            .split("\n}\n")
            .next()
            .unwrap();
        assert!(corpo.contains("only_hub(&window)?") && corpo.contains("c.todos_sites = todos"));
        let estado = src
            .split("pub fn web_estado")
            .nth(1)
            .unwrap()
            .split("\n}\n")
            .next()
            .unwrap();
        assert!(!estado.contains("only_hub") && !estado.contains("todos_sites"));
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
            include_str!("firefox/baixar.rs"),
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
            include_str!("firefox/canal.rs"),
            include_str!("firefox/token.rs"),
            include_str!("firefox/pedidos.rs"),
            include_str!("firefox/pagina.rs"),
            include_str!("firefox/ler.rs"),
            include_str!("firefox/baixar.rs"),
            include_str!("firefox/mod.rs"),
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
            include_str!("firefox/baixar.rs"),
        ] {
            assert!(!src
                .split("#[cfg(test)]")
                .next()
                .unwrap()
                .contains("Command::new"));
        }
    }
}
