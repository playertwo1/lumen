// Avisos do Windows na ilha: lê as notificações que o Windows mostra (Telegram, Teams, Discord, bancos,
// qualquer app) e as entrega à página como mensagens. Só roda depois que o dono clica em "Permitir"
// (Ajustes → Integrações → Avisos do Windows) e liga a leitura; cada app tem a sua chave.
//
// - Sem laço de consulta: um vigia da pasta de notificações do Windows (sys.rs) acorda o Lumen quando o
//   Windows escreve um aviso novo; parado, ele não gasta CPU. Cada acordada lê a lista uma a três vezes
//   (o Windows devolve o aviso 0,2 a 0,5 s depois de escrevê-lo) e compara os ids com os já vistos.
// - O texto dos avisos fica só na memória (a lista da ilha, no máximo 40). No disco só vão as chaves
//   (ligado, pular apps cobertos, apps desligados e os nomes dos apps), nunca texto de aviso.
// - Nada é enviado nem aprovado: aqui só se lê, e o código de verificação só vai para a área de
//   transferência no clique do dono (avisos_windows_copy).
// - O silêncio (tela bloqueada, apresentação, tela cheia, "não perturbe") e a fila de atenção são da
//   página (core/atencao.ts): aqui só se diz em que estado o Windows está (avisos_quiet_state).

mod prefs;
mod sys;

use std::collections::HashSet;
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::{LazyLock, Mutex, MutexGuard, OnceLock, PoisonError};
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter, WebviewWindow};

use prefs::Prefs;
use sys::{Acesso, Cru};

const ISLAND_EVENT: &str = "avisos-windows";
const SETTINGS_EVENT: &str = "avisos-windows-settings";
const PILL_EVENT: &str = "avisos-windows-pill";
const LOCK_EVENT: &str = "quiet-lock";
const MAX_NOTICES: usize = 40;
const MAX_TITLE: usize = 200;
const MAX_BODY: usize = 600;
const OWN_APP_ID: &str = "fr.louisraille.coucou";
const PRIVACY_PAGE: &str = "ms-settings:privacy-notifications";

// ── O que a página recebe ─────────────────────────────────────────────────────

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Aviso {
    pub id: String,
    pub app_id: String,
    pub app_name: String,
    pub title: String,
    pub body: String,
    /// Unix ms.
    pub at: i64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IslandView {
    pub enabled: bool,
    pub access: &'static str,
    /// O mais novo primeiro.
    pub notices: Vec<Aviso>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppRow {
    pub id: String,
    pub name: String,
    pub on: bool,
    /// O Lumen já cobre este app (WhatsApp, Outlook).
    pub covered: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsView {
    pub enabled: bool,
    pub skip_covered: bool,
    pub access: &'static str,
    pub apps: Vec<AppRow>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuietView {
    pub locked: bool,
    /// "tela-cheia", "apresentacao" ou "nao-perturbe".
    pub busy: Option<&'static str>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct PillEvent {
    kind: &'static str,
    notice: Aviso,
}

// ── As regras puras ───────────────────────────────────────────────────────────

/// Os apps que o Lumen já mostra por conta própria: WhatsApp e Outlook (o novo e o clássico).
pub fn is_covered(app_id: &str, app_name: &str) -> bool {
    let junto = format!("{app_id} {app_name}").to_lowercase();
    junto.contains("whatsapp") || junto.contains("outlook")
}

/// A chave de um app nas escolhas: o id do Windows ou, sem ele, o nome.
pub fn app_key(c: &Cru) -> String {
    if !c.app_id.is_empty() {
        c.app_id.clone()
    } else if !c.app_nome.is_empty() {
        format!("sem-id:{}", c.app_nome)
    } else {
        "sem-id".to_string()
    }
}

fn app_name(c: &Cru) -> String {
    if !c.app_nome.is_empty() {
        c.app_nome.clone()
    } else if !c.app_id.is_empty() {
        c.app_id.split('!').next().unwrap_or(&c.app_id).to_string()
    } else {
        "Outro aplicativo".to_string()
    }
}

/// Se o aviso entra na ilha: nunca os do próprio Lumen, nem os apps desligados, nem os cobertos quando o dono pediu para pular.
pub fn accepts(prefs: &Prefs, c: &Cru) -> bool {
    if c.app_id.eq_ignore_ascii_case(OWN_APP_ID) {
        return false;
    }
    if prefs.skip_covered && is_covered(&c.app_id, &c.app_nome) {
        return false;
    }
    prefs.app_on(&app_key(c))
}

/// Os avisos que ainda não tinham sido vistos. `seen` passa a ser exatamente os de agora (um aviso que o
/// Windows tirou da central sai da lista, e o id reaproveitado depois não é confundido com o antigo).
/// Na primeira leitura (`baseline`) nada é novo: o que já estava na central não vira aviso da ilha.
pub fn novos(seen: &mut HashSet<String>, atuais: Vec<Cru>, baseline: bool) -> Vec<Cru> {
    let antes = std::mem::take(seen);
    let mut saida = Vec::new();
    for c in atuais {
        seen.insert(c.chave.clone());
        if !baseline && !antes.contains(&c.chave) {
            saida.push(c);
        }
    }
    saida.sort_by_key(|c| c.em_ms);
    saida
}

fn clip(text: &str, max: usize) -> String {
    text.chars().take(max).collect()
}

fn to_notice(c: &Cru) -> Aviso {
    let (title, body) = if c.titulo.is_empty() {
        (app_name(c), c.corpo.clone())
    } else {
        (c.titulo.clone(), c.corpo.clone())
    };
    Aviso {
        id: c.chave.clone(),
        app_id: app_key(c),
        app_name: app_name(c),
        title: clip(&title, MAX_TITLE),
        body: clip(&body, MAX_BODY),
        at: c.em_ms,
    }
}

// ── O controlador ─────────────────────────────────────────────────────────────

enum Msg {
    /// Primeira leitura: só marca o que já estava lá.
    Base,
    /// O Windows escreveu no banco de avisos.
    Mudou,
}

struct Runner {
    #[allow(dead_code)]
    tx: Sender<Msg>,
    _vigia: Option<sys::Vigia>,
}

struct Ctl {
    prefs: Prefs,
    access: Acesso,
    notices: Vec<Aviso>,
    seen: HashSet<String>,
    baseline: bool,
    runner: Option<Runner>,
}

static CTL: LazyLock<Mutex<Ctl>> = LazyLock::new(|| {
    Mutex::new(Ctl {
        prefs: Prefs::default(),
        access: Acesso::Indisponivel,
        notices: vec![],
        seen: HashSet::new(),
        baseline: true,
        runner: None,
    })
});
static APP: OnceLock<AppHandle> = OnceLock::new();

fn ctl() -> MutexGuard<'static, Ctl> {
    CTL.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Ctl {
    fn island_view(&self) -> IslandView {
        IslandView {
            enabled: self.prefs.enabled,
            access: self.access.codigo(),
            notices: self.notices.clone(),
        }
    }

    fn settings_view(&self) -> SettingsView {
        let mut apps: Vec<AppRow> = self
            .prefs
            .known_apps
            .iter()
            .map(|a| AppRow {
                id: a.id.clone(),
                name: if a.name.is_empty() {
                    a.id.clone()
                } else {
                    a.name.clone()
                },
                on: self.prefs.app_on(&a.id),
                covered: is_covered(&a.id, &a.name),
            })
            .collect();
        apps.sort_by_key(|a| a.name.to_lowercase());
        SettingsView {
            enabled: self.prefs.enabled,
            skip_covered: self.prefs.skip_covered,
            access: self.access.codigo(),
            apps,
        }
    }
}

fn changed() {
    let Some(app) = APP.get() else { return };
    let (island, settings) = {
        let c = ctl();
        (c.island_view(), c.settings_view())
    };
    let _ = app.emit_to(crate::island::WINDOW_LABEL, ISLAND_EVENT, island);
    let _ = app.emit_to(crate::HUB_LABEL, SETTINGS_EVENT, settings);
}

/// Decide se o leitor precisa ligar (`Some(true)`), desligar (`Some(false)`) ou continuar como está.
fn runner_transition(enabled: bool, access: Acesso, running: bool) -> Option<bool> {
    let want = enabled && access == Acesso::Permitido;
    if want != running {
        Some(want)
    } else {
        None
    }
}

/// Liga ou desliga a leitura conforme as escolhas e o acesso do Windows.
fn apply() {
    let want = {
        let mut c = ctl();
        c.access = sys::acesso();
        c.prefs.enabled && c.access == Acesso::Permitido
    };
    let mut c = ctl();
    match runner_transition(want, Acesso::Permitido, c.runner.is_some()) {
        Some(true) => {
            let (tx, rx) = channel::<Msg>();
            let reader_tx = tx.clone();
            let vigia = sys::vigiar(move || {
                let _ = reader_tx.send(Msg::Mudou);
            });
            let _ = std::thread::Builder::new()
                .name("avisos-windows-leitor".into())
                .spawn(move || reader(rx));
            let _ = tx.send(Msg::Base);
            c.baseline = true;
            c.seen.clear();
            c.runner = Some(Runner { tx, _vigia: vigia });
        }
        Some(false) => {
            // Soltar o Runner para o vigia e fecha o canal: o leitor termina sozinho.
            c.runner = None;
            c.seen.clear();
            c.notices.clear();
        }
        None => {}
    }
}

/// A thread que lê. Depois de cada escrita do Windows relê algumas vezes, porque o Windows só devolve
/// o aviso 0,2 a 0,5 s depois de escrevê-lo; escritas que chegam no meio juntam-se à mesma rodada.
fn reader(rx: Receiver<Msg>) {
    while let Ok(msg) = rx.recv() {
        match msg {
            Msg::Base => refresh(),
            Msg::Mudou => {
                for espera in [400u64, 900, 1600] {
                    std::thread::sleep(Duration::from_millis(espera));
                    while rx.try_recv().is_ok() {}
                    refresh();
                }
            }
        }
    }
}

fn refresh() {
    if !ctl().prefs.enabled {
        return;
    }
    let atuais = match sys::ler_todos() {
        Ok(lista) => lista,
        Err(err) => {
            crate::log::line(format!("avisos-windows: leitura falhou: {err}"));
            return;
        }
    };
    let (chegaram, aprendeu) = {
        let mut c = ctl();
        if c.runner.is_none() {
            return;
        }
        let baseline = c.baseline;
        c.baseline = false;
        let mut seen = std::mem::take(&mut c.seen);
        let todos = novos(&mut seen, atuais.clone(), baseline);
        c.seen = seen;
        let mut aprendeu = false;
        // Os apps da central entram na lista dos Ajustes mesmo na primeira leitura.
        for cru in &atuais {
            if !cru.app_id.eq_ignore_ascii_case(OWN_APP_ID) {
                aprendeu |= c.prefs.learn(&app_key(cru), &app_name(cru));
            }
        }
        let aceitos: Vec<Cru> = todos
            .into_iter()
            .filter(|cru| accepts(&c.prefs, cru))
            .collect();
        let avisos: Vec<Aviso> = aceitos.iter().map(to_notice).collect();
        for aviso in &avisos {
            c.notices.insert(0, aviso.clone());
        }
        c.notices.truncate(MAX_NOTICES);
        if aprendeu {
            prefs::save(&c.prefs);
        }
        (avisos, aprendeu)
    };
    if chegaram.is_empty() && !aprendeu {
        return;
    }
    changed();
    if let Some(app) = APP.get() {
        for notice in chegaram {
            let _ = app.emit_to(
                crate::island::WINDOW_LABEL,
                PILL_EVENT,
                PillEvent {
                    kind: "notice",
                    notice,
                },
            );
        }
    }
}

pub fn start(app: &AppHandle) {
    let _ = APP.set(app.clone());
    {
        let mut c = ctl();
        c.prefs = prefs::load();
    }
    // O bloqueio da tela vale para a fila de atenção de todas as fontes (WhatsApp e e-mail também),
    // por isso esta escuta existe mesmo com os avisos do Windows desligados. Ela dorme no GetMessage.
    let handle = app.clone();
    sys::escutar_sessao(move |locked| {
        let _ = handle.emit_to(crate::island::WINDOW_LABEL, LOCK_EVENT, locked);
        // O Hub para de desenhar os canvases enquanto ninguém vê a tela.
        let _ = handle.emit_to(crate::HUB_LABEL, LOCK_EVENT, locked);
    });
    apply();
}

// ── Comandos ──────────────────────────────────────────────────────────────────

#[tauri::command]
pub fn avisos_windows_island(window: WebviewWindow) -> Result<IslandView, String> {
    crate::window_guard::only_window(&window, crate::island::WINDOW_LABEL)?;
    Ok(ctl().island_view())
}

#[tauri::command]
pub fn avisos_windows_settings(window: WebviewWindow) -> Result<SettingsView, String> {
    crate::window_guard::only_window(&window, crate::HUB_LABEL)?;
    let prev_access = ctl().access;
    apply();
    let (view, access_changed) = {
        let c = ctl();
        (c.settings_view(), c.access != prev_access)
    };
    if access_changed {
        changed();
    }
    Ok(view)
}

/// O botão "Permitir": pede o acesso ao Windows. Se o dono já tinha negado, o Windows não pergunta de
/// novo; então abre Configurações → Privacidade → Notificações, onde ele muda a escolha.
#[tauri::command]
pub fn avisos_windows_request_access(window: WebviewWindow) -> Result<(), String> {
    crate::window_guard::only_window(&window, crate::HUB_LABEL)?;
    sys::pedir_acesso(|resultado| {
        if resultado == Acesso::Negado {
            crate::platform::open_url(PRIVACY_PAGE);
        }
        apply();
        changed();
    });
    Ok(())
}

/// Abre a página do Windows onde se muda a escolha (quando ela foi negada).
#[tauri::command]
pub fn avisos_windows_open_privacy(window: WebviewWindow) -> Result<(), String> {
    crate::window_guard::only_window(&window, crate::HUB_LABEL)?;
    crate::platform::open_url(PRIVACY_PAGE);
    Ok(())
}

#[tauri::command]
pub fn avisos_windows_set_options(
    window: WebviewWindow,
    enabled: bool,
    skip_covered: bool,
) -> Result<(), String> {
    crate::window_guard::only_window(&window, crate::HUB_LABEL)?;
    {
        let mut c = ctl();
        c.prefs.enabled = enabled;
        c.prefs.skip_covered = skip_covered;
        prefs::save(&c.prefs);
    }
    apply();
    changed();
    Ok(())
}

#[tauri::command]
pub fn avisos_windows_set_app(window: WebviewWindow, app: String, on: bool) -> Result<(), String> {
    crate::window_guard::only_window(&window, crate::HUB_LABEL)?;
    {
        let mut c = ctl();
        c.prefs.set_app(&app, on);
        if !on {
            c.notices.retain(|n| n.app_id != app);
        }
        prefs::save(&c.prefs);
    }
    changed();
    Ok(())
}

/// O "x" de um aviso na ilha (ou "limpar tudo" com id vazio).
#[tauri::command]
pub fn avisos_windows_dismiss(window: WebviewWindow, id: String) -> Result<(), String> {
    crate::window_guard::only_window(&window, crate::island::WINDOW_LABEL)?;
    {
        let mut c = ctl();
        if id.is_empty() {
            c.notices.clear();
        } else {
            c.notices.retain(|n| n.id != id);
        }
    }
    changed();
    Ok(())
}

/// "Copiar código": põe o código na área de transferência. Só vem de um clique da página.
#[tauri::command]
pub fn avisos_windows_copy(window: WebviewWindow, text: String) -> Result<bool, String> {
    crate::window_guard::only_any(&window, &[crate::HUB_LABEL, crate::island::WINDOW_LABEL])?;
    if text.is_empty() || text.chars().count() > 32 || text.chars().any(char::is_control) {
        return Ok(false);
    }
    Ok(sys::copiar(&text))
}

/// Combina bloqueio de tela e estado de "ocupado" do Windows (`tela-cheia`, `apresentacao`, `nao-perturbe`).
pub(crate) fn os_quiet_from(locked: bool, busy: Option<&str>) -> bool {
    locked || busy.is_some()
}

/// Se o Windows reporta silêncio neste instante (tela bloqueada, tela cheia, apresentação ou "não perturbe").
/// Perguntado sob demanda, sem timer nem laço.
pub(crate) fn is_os_quiet() -> bool {
    os_quiet_from(sys::tela_bloqueada(), sys::ocupado())
}

/// A tela do Windows está bloqueada agora (WTS). Usado pela observação supervisionada (AP03).
#[allow(dead_code)]
pub(crate) fn tela_bloqueada() -> bool {
    sys::tela_bloqueada()
}

/// O estado de ocupado do Windows (`"tela-cheia"`, `"apresentacao"`, `"nao-perturbe"` ou `None`).
#[allow(dead_code)]
pub(crate) fn ocupado() -> Option<&'static str> {
    sys::ocupado()
}

/// O Windows está em apresentação agora (SHQueryUserNotificationState). Usado pela observação (AP03).
#[allow(dead_code)]
pub(crate) fn apresentacao() -> bool {
    sys::ocupado() == Some("apresentacao")
}

/// Em que estado o Windows está agora: a página pergunta quando chega algo e enquanto há fila, nunca em laço.
#[tauri::command]
pub fn avisos_quiet_state(window: WebviewWindow) -> Result<QuietView, String> {
    crate::window_guard::only_window(&window, crate::island::WINDOW_LABEL)?;
    Ok(QuietView {
        locked: sys::tela_bloqueada(),
        busy: sys::ocupado(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cru(chave: &str, app_id: &str, nome: &str, titulo: &str) -> Cru {
        Cru {
            chave: chave.into(),
            app_id: app_id.into(),
            app_nome: nome.into(),
            titulo: titulo.into(),
            corpo: "texto".into(),
            em_ms: 1,
        }
    }

    #[test]
    fn whatsapp_e_outlook_sao_cobertos() {
        assert!(is_covered("5319275A.WhatsAppDesktop_cv1g1gvanyjgm!App", ""));
        assert!(is_covered(
            "Microsoft.OutlookForWindows_8wekyb3d8bbwe!Microsoft.OutlookforWindows",
            "Outlook"
        ));
        assert!(is_covered("Microsoft.Office.OUTLOOK.EXE.15", ""));
        assert!(!is_covered(
            "TelegramMessengerLLP.TelegramDesktop",
            "Telegram"
        ));
    }

    #[test]
    fn a_primeira_leitura_nao_vira_aviso_e_depois_so_os_novos() {
        let mut seen = HashSet::new();
        let primeira = novos(
            &mut seen,
            vec![cru("1:a", "x", "X", "t"), cru("2:b", "x", "X", "t")],
            true,
        );
        assert!(primeira.is_empty());
        assert_eq!(seen.len(), 2);
        let segunda = novos(
            &mut seen,
            vec![
                cru("1:a", "x", "X", "t"),
                cru("2:b", "x", "X", "t"),
                cru("3:c", "x", "X", "t"),
            ],
            false,
        );
        assert_eq!(
            segunda.iter().map(|c| c.chave.as_str()).collect::<Vec<_>>(),
            ["3:c"]
        );
        // Sem repetir na leitura seguinte.
        let terceira = novos(&mut seen, vec![cru("3:c", "x", "X", "t")], false);
        assert!(terceira.is_empty());
        // Um aviso que o Windows tirou sai da lista de vistos; o id reaproveitado com outra hora é novo.
        assert_eq!(seen.len(), 1);
        let quarta = novos(&mut seen, vec![cru("3:d", "x", "X", "t")], false);
        assert_eq!(quarta.len(), 1);
    }

    #[test]
    fn so_entra_o_que_o_dono_deixou() {
        let mut prefs = Prefs::default();
        assert!(accepts(&prefs, &cru("1:a", "Telegram", "Telegram", "Ana")));
        assert!(
            !accepts(
                &prefs,
                &cru("1:a", "Microsoft.OutlookForWindows!x", "Outlook", "Oi")
            ),
            "cobertos ficam de fora por padrão"
        );
        prefs.skip_covered = false;
        assert!(accepts(
            &prefs,
            &cru("1:a", "Microsoft.OutlookForWindows!x", "Outlook", "Oi")
        ));
        prefs.set_app("Telegram", false);
        assert!(!accepts(&prefs, &cru("1:a", "Telegram", "Telegram", "Ana")));
        assert!(
            !accepts(&prefs, &cru("1:a", OWN_APP_ID, "Lumen", "Aprovar?")),
            "o próprio Lumen nunca"
        );
    }

    #[test]
    fn app_sem_id_usa_o_nome_e_o_texto_e_cortado() {
        let c = Cru {
            chave: "9:z".into(),
            app_id: String::new(),
            app_nome: "Programa Antigo".into(),
            titulo: "x".repeat(900),
            corpo: "y".repeat(5000),
            em_ms: 5,
        };
        assert_eq!(app_key(&c), "sem-id:Programa Antigo");
        let aviso = to_notice(&c);
        assert_eq!(aviso.title.chars().count(), MAX_TITLE);
        assert_eq!(aviso.body.chars().count(), MAX_BODY);
        let anonimo = Cru {
            chave: "9:z".into(),
            app_id: String::new(),
            app_nome: String::new(),
            titulo: String::new(),
            corpo: "oi".into(),
            em_ms: 5,
        };
        assert_eq!(to_notice(&anonimo).app_name, "Outro aplicativo");
        assert_eq!(to_notice(&anonimo).title, "Outro aplicativo");
    }

    #[test]
    fn os_quiet_combines_lock_and_busy_states() {
        assert!(!os_quiet_from(false, None));
        assert!(os_quiet_from(true, None));
        assert!(os_quiet_from(false, Some("tela-cheia")));
        assert!(os_quiet_from(false, Some("apresentacao")));
        assert!(os_quiet_from(false, Some("nao-perturbe")));
        assert!(os_quiet_from(true, Some("nao-perturbe")));
    }

    #[test]
    fn runner_transition_activates_immediately_when_access_becomes_allowed() {
        assert_eq!(runner_transition(true, Acesso::Negado, false), None);
        assert_eq!(
            runner_transition(true, Acesso::Permitido, false),
            Some(true)
        );
        assert_eq!(runner_transition(true, Acesso::Permitido, true), None);
        assert_eq!(runner_transition(true, Acesso::Negado, true), Some(false));
        assert_eq!(runner_transition(false, Acesso::Permitido, false), None);
    }

    #[test]
    fn avisos_windows_settings_calls_apply_after_refreshing_access() {
        let src = include_str!("mod.rs").replace("\r\n", "\n");
        let start = src
            .find("pub fn avisos_windows_settings(")
            .expect("avisos_windows_settings exists");
        let body = &src[start..];
        let end = body.find("\n}\n").expect("avisos_windows_settings ends");
        let fn_body = &body[..end];
        assert!(
            fn_body.contains("apply();"),
            "avisos_windows_settings must call apply() so newly granted access starts the listener"
        );
    }
}
