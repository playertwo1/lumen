//! J12: os ajudantes de repositório: a configuração por repositório (J12.1), o executor numa worktree
//! própria (J12.2), o revisor de PR e a triagem de issue (J12.3, J12.4), a lista fechada do que se pode
//! publicar (J12.7), o conserta CI (J12.5, com o PR em rascunho em `abrir_pr`) e a publicação de comentários (J12.6).
//!
//! Tudo desligado por padrão. Não há laço nem timer próprios: o revisor de PR e a triagem de issue
//! rodam por um gatilho que já existe, o ciclo do vigia da J9 (no máximo uma leitura do GitHub a cada 5
//! minutos e só com algum ajudante ligado), ou pelo botão "Rodar agora"; o conserta CI roda quando o
//! vigia de CI lê a main falhando. O resultado vira proposta na fila (`fila`). Comentário só sai com o
//! clique do dono em "Publicar" ou, nos repositórios com o Autônomo ligado, sozinho (`publicar`).

pub mod abrir_pr;
mod comum;
pub mod config {
    pub use crate::repos_config::config::*;
}
pub mod conserta;
pub mod descoberta;
pub mod executor;
pub mod fila;
pub mod pastas {
    pub use crate::repos_config::pastas::*;
}
pub mod pedido;
pub mod publicacao;
pub mod publicar;
pub mod trabalho;

use config::RepoConfig;
use serde::Serialize;
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, WebviewWindow};

use crate::proativo::dose::{Clock, SystemClock};

/// Um comando por vez grava o arquivo.
static GRAVANDO: Mutex<()> = Mutex::new(());

fn mudar(
    f: impl FnOnce(&mut Vec<RepoConfig>) -> Result<(), &'static str>,
) -> Result<Vec<RepoConfig>, String> {
    let _guarda = GRAVANDO
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let dir = config::dir();
    let mut lista = config::carregar_de(&dir);
    f(&mut lista).map_err(str::to_string)?;
    config::salvar_em(&dir, &lista)?;
    Ok(lista)
}

/// A lista de repositórios com algum ajudante ligado (a que não está na lista está tudo desligado).
#[tauri::command]
pub fn ajudantes_listar(window: WebviewWindow) -> Result<Vec<RepoConfig>, String> {
    crate::window_guard::only_hub(&window)?;
    Ok(config::carregar_de(&config::dir()))
}

/// Grava os interruptores de um repositório (um clique do dono na tela dos ajudantes). Ligar algo
/// acorda o agendador do vigia, que é quem dispara a descoberta.
#[tauri::command]
pub fn ajudantes_gravar(
    app: AppHandle,
    window: WebviewWindow,
    config: RepoConfig,
) -> Result<Vec<RepoConfig>, String> {
    crate::window_guard::only_hub(&window)?;
    let lista = mudar(|l| config::aplicar(l, config))?;
    crate::vigia::agendador::ensure(&app);
    Ok(lista)
}

#[tauri::command]
pub fn ajudantes_remover(window: WebviewWindow, repo: String) -> Result<Vec<RepoConfig>, String> {
    crate::window_guard::only_hub(&window)?;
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
    /// Repositórios com revisor, triagem ou conserta CI ligados e sem pasta utilizável: esses não rodam.
    pub sem_pasta: Vec<String>,
}

fn pastas_view() -> PastasView {
    let dir = config::dir();
    let associacoes = pastas::carregar_de(&dir);
    let sem_pasta = config::carregar_de(&dir)
        .into_iter()
        .filter(|c| {
            (c.revisor || c.triagem || c.conserta_ci)
                && pastas::pasta_de(&associacoes, &c.repo, &pastas::e_repositorio_git).is_none()
        })
        .map(|c| c.repo)
        .collect();
    PastasView {
        sessoes: crate::delegar::projetos(),
        associacoes,
        sem_pasta,
    }
}

#[tauri::command]
pub fn ajudantes_pastas(window: WebviewWindow) -> Result<PastasView, String> {
    crate::window_guard::only_hub(&window)?;
    Ok(pastas_view())
}

/// O dono confirma qual pasta é a cópia local do repositório (ou, sem pasta, desfaz).
#[tauri::command]
pub fn ajudantes_associar(
    window: WebviewWindow,
    repo: String,
    pasta: Option<String>,
) -> Result<PastasView, String> {
    crate::window_guard::only_hub(&window)?;
    let _guarda = GRAVANDO
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let dir = config::dir();
    let mut lista = pastas::carregar_de(&dir);
    pastas::associar(
        &mut lista,
        &repo,
        pasta.as_deref(),
        &crate::delegar::projetos(),
    )
    .map_err(str::to_string)?;
    pastas::salvar_em(&dir, &lista)?;
    Ok(pastas_view())
}

/// Abre o seletor nativo de pastas no Hub e devolve a escolha sem gravá-la.
#[tauri::command]
pub fn ajudantes_escolher_pasta(window: WebviewWindow) -> Result<Option<String>, String> {
    crate::window_guard::only_hub(&window)?;
    Ok(rfd::FileDialog::new()
        .set_title("Escolha a cópia local do repositório")
        .pick_folder()
        .map(|p| p.to_string_lossy().into_owned()))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Atividade {
    pub ajudante: String,
    pub resumo: String,
    pub estado: String,
    pub em_ms: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AtividadeView {
    pub rodando: bool,
    pub pendentes: usize,
    pub recentes: Vec<Atividade>,
}

static ATIVOS_REPOS: Mutex<Vec<String>> = Mutex::new(Vec::new());

struct MarcarRepos(Vec<String>);
impl MarcarRepos {
    fn novo(repos: impl IntoIterator<Item = String>) -> Self {
        let repos: Vec<String> = repos.into_iter().map(|r| r.to_ascii_lowercase()).collect();
        ATIVOS_REPOS
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .extend(repos.iter().cloned());
        Self(repos)
    }
}
impl Drop for MarcarRepos {
    fn drop(&mut self) {
        let mut ativos = ATIVOS_REPOS
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        for repo in &self.0 {
            if let Some(index) = ativos.iter().position(|r| r == repo) {
                ativos.remove(index);
            }
        }
    }
}

#[tauri::command]
pub fn ajudantes_atividade(window: WebviewWindow, repo: String) -> Result<AtividadeView, String> {
    crate::window_guard::only_hub(&window)?;
    let repo = config::limpar_repo(&repo).map_err(str::to_string)?;
    let mut cards = fila::com_fila(|f| f.lista(agora()));
    cards.retain(|c| c.repo.eq_ignore_ascii_case(&repo));
    cards.sort_by_key(|c| std::cmp::Reverse(c.recibo.as_ref().map_or(c.criado_ms, |r| r.em_ms)));
    let pendentes = cards
        .iter()
        .filter(|c| {
            matches!(
                c.estado,
                crate::action_cards::CardState::Awaiting
                    | crate::action_cards::CardState::Executing
            )
        })
        .count();
    let recentes = cards
        .into_iter()
        .take(8)
        .map(|c| {
            let (estado, em_ms, resumo) = if let Some(r) = c.recibo {
                let s = match r.desfecho {
                    crate::action_cards::CardState::Confirmed => "sucesso",
                    crate::action_cards::CardState::Failed => "erro",
                    _ => "concluído",
                };
                (s.to_string(), r.em_ms, r.mensagem)
            } else {
                let s = match c.estado {
                    crate::action_cards::CardState::Awaiting => "rascunho criado",
                    crate::action_cards::CardState::Executing => "em execução",
                    crate::action_cards::CardState::Failed => "erro",
                    _ => "registrado",
                };
                (s.to_string(), c.criado_ms, c.titulo)
            };
            Atividade {
                ajudante: c.ajudante.to_string(),
                resumo,
                estado,
                em_ms,
            }
        })
        .collect();
    let ativa = ATIVOS_REPOS
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .iter()
        .any(|r| r.eq_ignore_ascii_case(&repo));
    let habilitado = config::carregar_de(&config::dir())
        .iter()
        .any(|c| c.repo.eq_ignore_ascii_case(&repo));
    Ok(AtividadeView {
        rodando: ativa
            || (habilitado
                && (RODANDO.load(Ordering::Acquire) || CI_RODANDO.load(Ordering::Acquire))),
        pendentes,
        recentes,
    })
}

// ── As propostas (a fila) ────────────────────────────────────────────────────

/// O PR em rascunho pede um clique de risco alto na ilha: só a janela da ilha o pede.
fn so_ilha(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == crate::island::WINDOW_LABEL {
        Ok(())
    } else {
        Err(abrir_pr::E_ILHA.into())
    }
}

fn agora() -> u64 {
    u64::try_from(SystemClock.now_ms()).unwrap_or(0)
}

#[tauri::command]
pub fn ajudantes_propostas(window: WebviewWindow) -> Result<Vec<fila::Proposta>, String> {
    crate::window_guard::only_any(&window, &[crate::HUB_LABEL, crate::island::WINDOW_LABEL])?;
    Ok(fila::com_fila(|f| f.lista(agora())))
}

/// O dono descarta uma proposta. Não publica nada.
#[tauri::command]
pub fn ajudantes_descartar(
    window: WebviewWindow,
    id: String,
) -> Result<Vec<fila::Proposta>, String> {
    crate::window_guard::only_any(&window, &[crate::HUB_LABEL, crate::island::WINDOW_LABEL])?;
    fila::com_fila(|f| f.descartar(&id, agora()).map(|()| f.lista(agora()))).map_err(str::to_string)
}

/// O dono clicou em "Publicar" num cartão de comentário: um POST só, lido de volta, e o recibo com o
/// link. Devolve a lista já atualizada. PR em rascunho não passa por aqui.
#[tauri::command]
pub async fn ajudantes_publicar(
    window: WebviewWindow,
    id: String,
) -> Result<Vec<fila::Proposta>, String> {
    crate::window_guard::only_any(&window, &[crate::HUB_LABEL, crate::island::WINDOW_LABEL])?;
    let live = publicar::Live::novo().await?;
    publicar::por_clique(&live, &fila::FILA, &id, agora())
        .await
        .map_err(str::to_string)?;
    Ok(fila::com_fila(|f| f.lista(agora())))
}

static ABRINDO_PR: AtomicBool = AtomicBool::new(false);

struct SoltarPr;
impl Drop for SoltarPr {
    fn drop(&mut self) {
        ABRINDO_PR.store(false, Ordering::Release);
    }
}

/// O dono clicou em "Abrir PR em rascunho" num cartão do conserta CI (J12.5). Leituras, depois o clique de
/// risco alto toda vez, e só então a branch nova `lumen/conserta-ci-<execução>` e o PR, com o recibo lido de
/// volta. Um por vez; nunca pelo Autônomo. Devolve a lista já atualizada.
#[tauri::command]
pub async fn ajudantes_abrir_pr(
    app: AppHandle,
    window: WebviewWindow,
    id: String,
) -> Result<Vec<fila::Proposta>, String> {
    so_ilha(&window)?;
    ABRINDO_PR
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .map_err(|_| abrir_pr::E_EM_ANDAMENTO.to_string())?;
    let _soltar = SoltarPr;
    let live = abrir_pr::Live::novo(&app).await?;
    let r = abrir_pr::por_clique(&live, &fila::FILA, &id, agora()).await;
    let _ = app.emit("ajudantes-changed", ());
    r?;
    Ok(fila::com_fila(|f| f.lista(agora())))
}

/// "Rodar agora": lê o GitHub e roda o que houver de novo, em segundo plano. Devolve na hora.
#[tauri::command]
pub fn ajudantes_rodar_agora(app: AppHandle, window: WebviewWindow) -> Result<(), String> {
    crate::window_guard::only_hub(&window)?;
    if pausado() {
        return Err("Lumen está em pausa.".into());
    }
    if !algum_ligado() {
        return Err("Turn on a helper first.".into());
    }
    if iniciar(&app) {
        Ok(())
    } else {
        Err("The helpers are already running.".into())
    }
}

// ── O gatilho do vigia e a rodada ────────────────────────────────────────────

static RODANDO: AtomicBool = AtomicBool::new(false);
static ULTIMA_MS: AtomicI64 = AtomicI64::new(0);

fn pausado() -> bool {
    crate::integrations::PAUSED.load(Ordering::SeqCst)
}

/// Algum repositório com revisor ou triagem ligados? É o que mantém o agendador do vigia de pé.
pub fn algum_ligado() -> bool {
    descoberta::algum_ligado(&config::carregar_de(&config::dir()))
}

/// Chamado a cada ciclo do vigia. Barato: sem ajudante ligado só lê o arquivo de configuração. A
/// primeira chamada só marca a hora (nada roda ao abrir o app) e as seguintes esperam o intervalo.
pub fn tick(app: &AppHandle) {
    if pausado() {
        return;
    }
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

static CI_RODANDO: AtomicBool = AtomicBool::new(false);

struct SoltarCi;
impl Drop for SoltarCi {
    fn drop(&mut self) {
        CI_RODANDO.store(false, Ordering::Release);
    }
}

/// Chamado pelo ciclo do vigia com o que ele leu dos CIs (repositório e última execução). Barato: sem
/// leitura, ou sem nenhum conserta CI ligado, só lê o arquivo de configuração e volta. Só a execução
/// falha da main, num repositório ligado e ainda não tratada, vira um disparo.
pub fn ao_ler_ci(app: &AppHandle, lidos: Vec<(String, crate::vigia::ci::CiInfo)>) {
    if pausado()
        || lidos.is_empty()
        || !config::carregar_de(&config::dir())
            .iter()
            .any(|c| c.conserta_ci)
    {
        return;
    }
    if CI_RODANDO.swap(true, Ordering::AcqRel) {
        return;
    }
    let app = app.clone();
    let _ = app.emit("ajudantes-changed", ());
    tauri::async_runtime::spawn(async move {
        let _soltar = SoltarCi;
        if let Err(e) = rodar_conserta(&app, lidos).await {
            crate::log::line(format!("ajudantes: conserta CI não rodou ({e})"));
        }
    });
}

async fn rodar_conserta(
    app: &AppHandle,
    lidos: Vec<(String, crate::vigia::ci::CiInfo)>,
) -> Result<(), String> {
    if pausado() {
        return Ok(());
    }
    let dir = config::dir();
    let cfg = config::carregar_de(&dir);
    let assoc = pastas::carregar_de(&dir);
    let mut tratados = descoberta::Tratados::carregar_arquivo(&dir, conserta::ARQUIVO_TRATADOS);
    let disparos = conserta::planejar(&cfg, &lidos, &tratados, &|repo| {
        pastas::pasta_de(&assoc, repo, &pastas::e_repositorio_git)
    });
    for d in disparos {
        if pausado() {
            break;
        }
        let _atividade = MarcarRepos::novo([d.repo.clone()]);
        let _ = app.emit("ajudantes-changed", ());
        // O log da falha, pelo `gh` do dono (só leitura); sem ele o ajudante investiga só pelo código.
        let log = crate::vigia::ci::failed_log(&d.repo, d.run_id)
            .await
            .unwrap_or_default();
        let ms = u64::try_from(SystemClock.now_ms()).unwrap_or(0);
        let d2 = d.clone();
        let desfecho = tauri::async_runtime::spawn_blocking(move || {
            conserta::rodar_um(
                &executor::Real,
                &crate::settings::local_dir(),
                &d2,
                &log,
                ms,
            )
        })
        .await
        .map_err(|_| "a rodada foi interrompida".to_string())?;
        crate::log::line(conserta::linha_de_registro(&d, &desfecho));
        let segue = fila::com_fila(|f| conserta::aplicar(f, &mut tratados, &d, desfecho, ms));
        if let Err(e) = tratados.salvar_arquivo(&dir, conserta::ARQUIVO_TRATADOS) {
            crate::log::line(format!("ajudantes: não gravei as execuções tratadas ({e})"));
        }
        let _ = app.emit("ajudantes-changed", ());
        if !segue {
            break;
        }
    }
    Ok(())
}

/// Dispara uma rodada em segundo plano. `false` se já há uma.
fn iniciar(app: &AppHandle) -> bool {
    if RODANDO.swap(true, Ordering::AcqRel) {
        return false;
    }
    let app = app.clone();
    let _ = app.emit("ajudantes-changed", ());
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
    if pausado() {
        return Ok(());
    }
    let dir = config::dir();
    let cfg = config::carregar_de(&dir);
    if !descoberta::algum_ligado(&cfg) {
        return Ok(());
    }
    let live = descoberta::Live::novo().await?;
    let assoc = pastas::carregar_de(&dir);
    let mut tratados = descoberta::Tratados::carregar_de(&dir);
    let agora_ms = SystemClock.now_ms();
    let plano = descoberta::planejar(
        &live,
        &cfg,
        &tratados,
        &|repo| pastas::pasta_de(&assoc, repo, &pastas::e_repositorio_git),
        agora_ms,
    )
    .await;
    if !plano.sem_pasta.is_empty() {
        crate::log::line(format!(
            "ajudantes: {} repositório(s) sem pasta associada, não rodam",
            plano.sem_pasta.len()
        ));
    }
    if plano.trabalhos.is_empty() || pausado() {
        return Ok(());
    }
    let _ativos = MarcarRepos::novo(
        plano
            .trabalhos
            .iter()
            .map(|t| t.item.repo.clone())
            .collect::<Vec<_>>(),
    );
    let _ = app.emit("ajudantes-changed", ());
    let app2 = app.clone();
    let novos = tauri::async_runtime::spawn_blocking(move || {
        let base = crate::settings::local_dir();
        let mut contagem = trabalho::Contagem::default();
        let mut novos: Vec<String> = Vec::new();
        let ms = u64::try_from(agora_ms).unwrap_or(0);
        trabalho::rodar_todos(&executor::Real, &base, &plano.trabalhos, ms, &mut |t, d| {
            crate::log::line(trabalho::linha_de_registro(t, &d));
            let com_texto = matches!(d, trabalho::Desfecho::Texto { terminou: true, .. });
            let segue = fila::com_fila(|f| {
                let segue = trabalho::aplicar(f, &mut tratados, t, d, ms, &mut contagem);
                if com_texto {
                    novos.extend(f.id_de(&t.item.repo, t.item.numero, t.ajudante()));
                }
                segue
            });
            if let Err(e) = tratados.salvar_em(&dir) {
                crate::log::line(format!("ajudantes: não gravei os itens tratados ({e})"));
            }
            let _ = app2.emit("ajudantes-changed", ());
            segue && !pausado()
        });
        novos
    })
    .await
    .map_err(|_| "a rodada foi interrompida".to_string())?;
    if pausado() {
        return Ok(());
    }
    publicar_os_do_autonomo(app, novos).await;
    Ok(())
}

/// Nos repositórios com o Autônomo ligado, o comentário novo sai sozinho (até 10 por dia); nos outros, ou
/// passado o limite, o cartão fica esperando o clique do dono. Sem token do dono nada sai.
async fn publicar_os_do_autonomo(app: &AppHandle, ids: Vec<String>) {
    if pausado() || ids.is_empty() {
        return;
    }
    let cfg = config::carregar_de(&config::dir());
    if !cfg.iter().any(|c| c.autonomo) {
        return;
    }
    let Ok(live) = publicar::Live::novo().await else {
        return;
    };
    let dir = config::dir();
    for id in ids {
        if pausado() {
            break;
        }
        let ms = agora();
        let Some(repo) =
            fila::com_fila(|f| f.lista(ms).into_iter().find(|c| c.id == id).map(|c| c.repo))
        else {
            continue;
        };
        let autonomo = config::autonomo_ligado(&cfg, &repo);
        let dia = crate::proativo::motor::day_string(
            i64::try_from(ms).unwrap_or(0),
            crate::tasks::model::TODO_TIME_ZONE,
        );
        publicar::automatico(&live, &fila::FILA, &dir, autonomo, &dia, &id, ms).await;
        let _ = app.emit("ajudantes-changed", ());
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn os_comandos_so_atendem_o_hub_e_estao_registrados() {
        let lib = include_str!("../lib.rs");
        let todos = [
            "ajudantes_listar",
            "ajudantes_gravar",
            "ajudantes_remover",
            "ajudantes_pastas",
            "ajudantes_associar",
            "ajudantes_escolher_pasta",
            "ajudantes_atividade",
            "ajudantes_propostas",
            "ajudantes_descartar",
            "ajudantes_publicar",
            "ajudantes_abrir_pr",
            "ajudantes_rodar_agora",
        ];
        for comando in todos {
            assert!(
                lib.contains(&format!("ajudantes::{comando}")),
                "{comando} não está registrado"
            );
        }
        let codigo = include_str!("mod.rs").split("#[cfg(test)]").next().unwrap();
        // Configuração, pastas e "Rodar agora": só o Hub. As propostas também aparecem na ilha (aba Agentes).
        assert_eq!(
            codigo
                .matches("crate::window_guard::only_hub(&window)?;")
                .count(),
            8
        );
        assert_eq!(
            codigo
                .matches(
                    "crate::window_guard::only_any(&window, &[crate::HUB_LABEL, crate::island::WINDOW_LABEL])?;",
                )
                .count(),
            3
        );
        // O PR em rascunho só atende a ilha, onde está o clique de risco alto.
        assert_eq!(codigo.matches("so_ilha(&window)?;").count(), 1);
        assert_eq!(codigo.matches("#[tauri::command]").count(), todos.len());
    }

    #[test]
    fn os_ajudantes_nao_tem_timer_proprio_nem_publicam() {
        // Só o ciclo do vigia (e o botão) disparam; este módulo não dorme nem cria timer.
        for (nome, fonte) in [
            ("comum", include_str!("comum.rs")),
            ("mod", include_str!("mod.rs")),
            ("descoberta", include_str!("descoberta.rs")),
            ("fila", include_str!("fila.rs")),
            ("conserta", include_str!("conserta.rs")),
            ("pastas", include_str!("pastas.rs")),
            ("pedido", include_str!("pedido.rs")),
            ("trabalho", include_str!("trabalho.rs")),
        ] {
            let codigo = fonte.split("#[cfg(test)]").next().unwrap();
            for proibido in [
                "sleep(",
                "time::interval(",
                "thread::spawn",
                "Timer",
                "despachar(",
                "Portas",
            ] {
                assert!(!codigo.contains(proibido), "{nome}.rs usa {proibido}");
            }
            // O que vai ao registro nunca leva texto de PR ou issue.
            for linha in codigo.lines().filter(|l| l.contains("log::line")) {
                for proibido in ["titulo", "corpo", "texto", "instrucao", "diff"] {
                    assert!(
                        !linha.contains(proibido),
                        "{nome}.rs põe {proibido} no registro: {linha}"
                    );
                }
            }
        }
    }

    #[test]
    fn o_vigia_so_chama_o_gatilho_dos_ajudantes() {
        let vigia = include_str!("../vigia/mod.rs")
            .split("#[cfg(test)]")
            .next()
            .unwrap();
        assert!(vigia.contains("crate::ajudantes::tick(app)"));
        assert!(vigia.contains("crate::ajudantes::ao_ler_ci(app,"));
        assert!(vigia.contains("crate::ajudantes::algum_ligado()"));
    }

    #[test]
    fn nenhum_codigo_dos_ajudantes_envia_branch_nem_mexe_na_principal() {
        // O Lumen não envia branch (nem a nova, nem a main) nem faz commit: o conserta CI só propõe o diff.
        let proibidos = [
            ["\"pu", "sh\""].concat(),
            ["\"com", "mit\""].concat(),
            ["--for", "ce-with-lease"].concat(),
            ["\"check", "out\""].concat(),
        ];
        for (nome, fonte) in [
            ("comum", include_str!("comum.rs")),
            ("config", include_str!("config.rs")),
            ("conserta", include_str!("conserta.rs")),
            ("descoberta", include_str!("descoberta.rs")),
            ("executor", include_str!("executor.rs")),
            ("fila", include_str!("fila.rs")),
            ("mod", include_str!("mod.rs")),
            ("pastas", include_str!("pastas.rs")),
            ("pedido", include_str!("pedido.rs")),
            ("publicacao", include_str!("publicacao.rs")),
            ("publicar", include_str!("publicar.rs")),
            ("trabalho", include_str!("trabalho.rs")),
        ] {
            let codigo = fonte.split("#[cfg(test)]").next().unwrap();
            for p in &proibidos {
                assert!(!codigo.contains(p.as_str()), "{nome}.rs usa {p}");
            }
        }
        // Só o executor abre processo, e só os do `git` que ele mesmo monta.
        for (nome, fonte) in [
            ("comum", include_str!("comum.rs")),
            ("conserta", include_str!("conserta.rs")),
            ("publicar", include_str!("publicar.rs")),
            ("trabalho", include_str!("trabalho.rs")),
            ("fila", include_str!("fila.rs")),
        ] {
            let codigo = fonte.split("#[cfg(test)]").next().unwrap();
            assert!(!codigo.contains("Command::new"), "{nome}.rs abre processo");
        }
    }
}
