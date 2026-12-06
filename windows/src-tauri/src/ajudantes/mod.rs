//! J12: os ajudantes de repositório. Esta base traz a configuração por repositório (J12.1), o
//! executor numa worktree própria (J12.2) e a lista fechada do que se pode publicar (J12.7).
//!
//! Tudo desligado por padrão. Não há laço nem timer próprios: o revisor de PR (J12.3) e a triagem de
//! issue (J12.4) rodam por um gatilho que já existe, o ciclo do vigia da J9 (no máximo uma leitura do
//! GitHub a cada 5 minutos e só com algum ajudante ligado), ou pelo botão "Rodar agora". O resultado
//! vira proposta na fila (`fila`), sem publicar: a publicação é a J12.6. O conserta CI e a publicação
//! vêm nas próximas subfases.

pub mod config;
pub mod descoberta;
pub mod executor;
pub mod fila;
pub mod pastas;
pub mod pedido;
pub mod publicacao;
pub mod trabalho;

use config::RepoConfig;
use serde::Serialize;
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, WebviewWindow};

use crate::proativo::dose::{Clock, SystemClock};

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

/// Grava os interruptores de um repositório (um clique do dono na tela dos ajudantes). Ligar algo
/// acorda o agendador do vigia, que é quem dispara a descoberta.
#[tauri::command]
pub fn ajudantes_gravar(app: AppHandle, window: WebviewWindow, config: RepoConfig) -> Result<Vec<RepoConfig>, String> {
    so_hub(&window)?;
    let lista = mudar(|l| config::aplicar(l, config))?;
    crate::vigia::agendador::ensure(&app);
    Ok(lista)
}

#[tauri::command]
pub fn ajudantes_remover(window: WebviewWindow, repo: String) -> Result<Vec<RepoConfig>, String> {
    so_hub(&window)?;
    let lista = mudar(|l| config::remover(l, &repo))?;
    let dir = config::dir();
    let mut assoc = pastas::carregar_de(&dir);
    pastas::remover(&mut assoc, &repo);
    let _ = pastas::salvar_em(&dir, &assoc);
    Ok(lista)
}

// ── A pasta de cada repositório (J12.3 e J12.4) ──────────────────────────────

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PastasView {
    /// As pastas das sessões, entre as quais o dono escolhe.
    pub sessoes: Vec<String>,
    pub associacoes: Vec<pastas::Associacao>,
    /// Repositórios com revisor ou triagem ligados e sem pasta utilizável: esses não rodam.
    pub sem_pasta: Vec<String>,
}

fn pastas_view() -> PastasView {
    let dir = config::dir();
    let associacoes = pastas::carregar_de(&dir);
    let sem_pasta = config::carregar_de(&dir)
        .into_iter()
        .filter(|c| (c.revisor || c.triagem) && pastas::pasta_de(&associacoes, &c.repo, &pastas::e_repositorio_git).is_none())
        .map(|c| c.repo)
        .collect();
    PastasView { sessoes: crate::delegar::projetos(), associacoes, sem_pasta }
}

#[tauri::command]
pub fn ajudantes_pastas(window: WebviewWindow) -> Result<PastasView, String> {
    so_hub(&window)?;
    Ok(pastas_view())
}

/// O dono confirma qual pasta é a cópia local do repositório (ou, sem pasta, desfaz).
#[tauri::command]
pub fn ajudantes_associar(window: WebviewWindow, repo: String, pasta: Option<String>) -> Result<PastasView, String> {
    so_hub(&window)?;
    let _guarda = GRAVANDO.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    let dir = config::dir();
    let mut lista = pastas::carregar_de(&dir);
    pastas::associar(&mut lista, &repo, pasta.as_deref(), &crate::delegar::projetos()).map_err(str::to_string)?;
    pastas::salvar_em(&dir, &lista)?;
    Ok(pastas_view())
}

// ── As propostas (a fila) ────────────────────────────────────────────────────

fn hub_ou_ilha(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == crate::HUB_LABEL || window.label() == crate::island::WINDOW_LABEL { Ok(()) } else { Err("not from this window".into()) }
}

fn agora() -> u64 {
    u64::try_from(SystemClock.now_ms()).unwrap_or(0)
}

#[tauri::command]
pub fn ajudantes_propostas(window: WebviewWindow) -> Result<Vec<fila::Proposta>, String> {
    hub_ou_ilha(&window)?;
    Ok(fila::com_fila(|f| f.lista(agora())))
}

/// O dono descarta uma proposta. Não publica nada.
#[tauri::command]
pub fn ajudantes_descartar(window: WebviewWindow, id: String) -> Result<Vec<fila::Proposta>, String> {
    hub_ou_ilha(&window)?;
    fila::com_fila(|f| f.descartar(&id, agora()).map(|()| f.lista(agora()))).map_err(str::to_string)
}

/// "Rodar agora": lê o GitHub e roda o que houver de novo, em segundo plano. Devolve na hora.
#[tauri::command]
pub fn ajudantes_rodar_agora(app: AppHandle, window: WebviewWindow) -> Result<(), String> {
    so_hub(&window)?;
    if !algum_ligado() {
        return Err("Turn on a helper first.".into());
    }
    if iniciar(&app) { Ok(()) } else { Err("The helpers are already running.".into()) }
}

// ── O gatilho do vigia e a rodada ────────────────────────────────────────────

static RODANDO: AtomicBool = AtomicBool::new(false);
static ULTIMA_MS: AtomicI64 = AtomicI64::new(0);

/// Algum repositório com revisor ou triagem ligados? É o que mantém o agendador do vigia de pé.
pub fn algum_ligado() -> bool {
    descoberta::algum_ligado(&config::carregar_de(&config::dir()))
}

/// Chamado a cada ciclo do vigia. Barato: sem ajudante ligado só lê o arquivo de configuração. A
/// primeira chamada só marca a hora (nada roda ao abrir o app) e as seguintes esperam o intervalo.
pub fn tick(app: &AppHandle) {
    let agora = SystemClock.now_ms();
    let ultima = ULTIMA_MS.load(Ordering::Acquire);
    if ultima == 0 {
        ULTIMA_MS.store(agora, Ordering::Release);
        return;
    }
    if agora - ultima < descoberta::INTERVALO_MS || !algum_ligado() {
        return;
    }
    ULTIMA_MS.store(agora, Ordering::Release);
    iniciar(app);
}

struct Soltar;
impl Drop for Soltar {
    fn drop(&mut self) {
        RODANDO.store(false, Ordering::Release);
    }
}

/// Dispara uma rodada em segundo plano. `false` se já há uma.
fn iniciar(app: &AppHandle) -> bool {
    if RODANDO.swap(true, Ordering::AcqRel) {
        return false;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let _soltar = Soltar;
        if let Err(e) = rodar(&app).await {
            crate::log::line(format!("ajudantes: rodada não feita ({e})"));
        }
    });
    true
}

/// Uma rodada: descobre, roda cada trabalho no executor e põe as propostas na fila.
async fn rodar(app: &AppHandle) -> Result<(), String> {
    let dir = config::dir();
    let cfg = config::carregar_de(&dir);
    if !descoberta::algum_ligado(&cfg) {
        return Ok(());
    }
    let live = descoberta::Live::novo()?;
    let assoc = pastas::carregar_de(&dir);
    let mut tratados = descoberta::Tratados::carregar_de(&dir);
    let agora_ms = SystemClock.now_ms();
    let plano = descoberta::planejar(&live, &cfg, &tratados, &|repo| pastas::pasta_de(&assoc, repo, &pastas::e_repositorio_git), agora_ms).await;
    if !plano.sem_pasta.is_empty() {
        crate::log::line(format!("ajudantes: {} repositório(s) sem pasta associada, não rodam", plano.sem_pasta.len()));
    }
    if plano.trabalhos.is_empty() {
        return Ok(());
    }
    let app2 = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let base = crate::settings::local_dir();
        let mut contagem = trabalho::Contagem::default();
        let ms = u64::try_from(agora_ms).unwrap_or(0);
        trabalho::rodar_todos(&executor::Real, &base, &plano.trabalhos, ms, &mut |t, d| {
            crate::log::line(trabalho::linha_de_registro(t, &d));
            let segue = fila::com_fila(|f| trabalho::aplicar(f, &mut tratados, t, d, ms, &mut contagem));
            if let Err(e) = tratados.salvar_em(&dir) {
                crate::log::line(format!("ajudantes: não gravei os itens tratados ({e})"));
            }
            let _ = app2.emit("ajudantes-changed", ());
            segue
        });
    })
    .await
    .map_err(|_| "a rodada foi interrompida".to_string())
}

#[cfg(test)]
mod tests {
    #[test]
    fn os_comandos_so_atendem_o_hub_e_estao_registrados() {
        let lib = include_str!("../lib.rs");
        let todos = ["ajudantes_listar", "ajudantes_gravar", "ajudantes_remover", "ajudantes_pastas", "ajudantes_associar", "ajudantes_propostas", "ajudantes_descartar", "ajudantes_rodar_agora"];
        for comando in todos {
            assert!(lib.contains(&format!("ajudantes::{comando}")), "{comando} não está registrado");
        }
        let codigo = include_str!("mod.rs").split("#[cfg(test)]").next().unwrap();
        // Configuração, pastas e "Rodar agora": só o Hub. As propostas também aparecem na ilha (aba Agentes).
        assert_eq!(codigo.matches("so_hub(&window)?;").count(), 6);
        assert_eq!(codigo.matches("hub_ou_ilha(&window)?;").count(), 2);
        assert_eq!(codigo.matches("#[tauri::command]").count(), todos.len());
    }

    #[test]
    fn os_ajudantes_nao_tem_timer_proprio_nem_publicam() {
        // Só o ciclo do vigia (e o botão) disparam; este módulo não dorme nem cria timer.
        for (nome, fonte) in [
            ("mod", include_str!("mod.rs")),
            ("descoberta", include_str!("descoberta.rs")),
            ("fila", include_str!("fila.rs")),
            ("pastas", include_str!("pastas.rs")),
            ("pedido", include_str!("pedido.rs")),
            ("trabalho", include_str!("trabalho.rs")),
        ] {
            let codigo = fonte.split("#[cfg(test)]").next().unwrap();
            for proibido in ["sleep(", "time::interval(", "thread::spawn", "Timer", "despachar(", "Portas"] {
                assert!(!codigo.contains(proibido), "{nome}.rs usa {proibido}");
            }
            // O que vai ao registro nunca leva texto de PR ou issue.
            for linha in codigo.lines().filter(|l| l.contains("log::line")) {
                for proibido in ["titulo", "corpo", "texto", "instrucao", "diff"] {
                    assert!(!linha.contains(proibido), "{nome}.rs põe {proibido} no registro: {linha}");
                }
            }
        }
    }

    #[test]
    fn o_vigia_so_chama_o_gatilho_dos_ajudantes() {
        let vigia = include_str!("../vigia/mod.rs").split("#[cfg(test)]").next().unwrap();
        assert!(vigia.contains("crate::ajudantes::tick(app)"));
        assert!(vigia.contains("crate::ajudantes::algum_ligado()"));
    }
}
