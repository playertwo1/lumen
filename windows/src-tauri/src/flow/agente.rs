// "Pedir ao Lumen" pelo atalho do agente (Shift direito por padrão, ou outro gravado no Controle do PC): a voz é
// gravada como no ditado (o mesmo microfone, o mesmo reconhecimento do flow), mas ao terminar o texto não é colado
// em lugar nenhum: vira uma tarefa para o agente de PC, pelo mesmo caminho do chat ("Fazer por mim", modo PC).
// O Shift esquerdo continua só ditado.
//
// O gancho de teclado do atalho só existe com a opção ligada em Controle do PC; a thread dorme no canal enquanto
// ninguém fala. Desligada, nada roda. O modo ("segurar" ou "alternar") diz quem termina a gravação.
// O atalho da Navegação web (Ajustes, Navegação web; vazio = desligado) é um segundo gancho com a mesma máquina:
// o pedido falado vai ao chat no modo web, e nunca ao agente do PC.
#![cfg_attr(not(windows), allow(dead_code))]

use crate::computer_use::autorizacao::{self, Config, ModoAgente, ATALHO_PADRAO};
use crate::i18n::{t, tf};
use crate::web::autorizacao as web_autorizacao;

use super::logic::FlowKey;
use super::KeyEvent;

/// O atalho que o gancho do agente vigia: o gravado no Controle do PC, ou o Shift direito (o padrão).
/// O Windows separa o Shift direito do esquerdo pelo VK_RSHIFT, então o padrão não mexe no ditado do Shift esquerdo.
pub fn atalho_em_uso(cfg: &Config) -> Vec<String> {
    autorizacao::normalizar_atalho(&cfg.atalho_agente)
        .unwrap_or_else(|_| vec![ATALHO_PADRAO.to_string()])
}

/// O atalho da Navegação web que o gancho vigia: o gravado, ou nenhum (vazio = desligado, o padrão).
pub fn atalho_web_em_uso(cfg: &web_autorizacao::Config) -> Vec<String> {
    autorizacao::normalizar_atalho(&cfg.atalho_web).unwrap_or_default()
}

/// Quem recebe o pedido falado: o agente do PC (o atalho do Controle do PC) ou o chat no modo web (o da Navegação web).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Quem {
    Pc,
    Web,
}

/// A linha do log de um atalho da web com a Navegação web desligada: o atalho não faz nada.
pub const LOG_WEB_DESLIGADA: &str = "web: atalho ignorado: navegação web desligada";

/// Mais curto que isto é um toque (ou o Shift digitando uma maiúscula), não um pedido.
pub const TOQUE: f64 = super::logic::HOLD_THRESHOLD;

/// Um pedido falado maior que isto é cortado antes de ir ao chat.
pub const MAX_PEDIDO: usize = 700;

/// O ditado já usa alguma tecla do atalho do agente: as duas ações disputariam a mesma tecla.
pub fn conflita(key: FlowKey, combo: &[String], atalho: &[String]) -> bool {
    key.codes(combo).iter().any(|c| atalho.contains(c))
}

/// Por que um atalho do agente não é gravado. O texto é o que a página mostra.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ErroAtalho {
    /// Uma tecla que não serve de atalho, ou combinação grande demais, ou vazia.
    Invalido,
    /// A tecla ou combinação já é a do ditado.
    Ditado,
    /// A tecla é a que cancela o ditado.
    Cancelar,
    /// Outro atalho do Lumen (o nome) já usa a tecla.
    Lumen(String),
}

impl ErroAtalho {
    pub fn mensagem(&self) -> String {
        match self {
            ErroAtalho::Invalido => {
                t("That key can't be a shortcut. Pick common keys, up to 4 together.")
            }
            ErroAtalho::Ditado => {
                t("That key is already the dictation shortcut. Pick another one.")
            }
            ErroAtalho::Cancelar => t("That key cancels dictation. Pick another one."),
            ErroAtalho::Lumen(nome) => tf(
                "That key is already used by another Lumen shortcut ({name}). Pick another one.",
                &[("name", nome.as_str())],
            ),
        }
    }
}

/// Valida o atalho pedido pelo Hub: teclas conhecidas, sem bater no ditado, na tecla de cancelar ou em outro
/// atalho do Lumen (`outros`: nome e teclas). Devolve as teclas como ficam gravadas.
pub fn checar_atalho(
    pedido: &[String],
    ditado: &[String],
    cancelar: &str,
    outros: &[(&str, Vec<String>)],
) -> Result<Vec<String>, ErroAtalho> {
    let codes = autorizacao::normalizar_atalho(pedido).map_err(|_| ErroAtalho::Invalido)?;
    if codes.iter().any(|c| ditado.contains(c)) {
        return Err(ErroAtalho::Ditado);
    }
    if codes.iter().any(|c| c.as_str() == cancelar) {
        return Err(ErroAtalho::Cancelar);
    }
    if let Some((nome, _)) = outros
        .iter()
        .find(|(_, teclas)| codes.iter().any(|c| teclas.contains(c)))
    {
        return Err(ErroAtalho::Lumen((*nome).to_string()));
    }
    Ok(codes)
}

/// O que a tecla decidiu fazer com a gravação.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Acao {
    Nada,
    Comecar,
    Terminar,
    Cancelar,
}

/// Segurar para falar: começa na primeira descida, termina ao soltar; outra tecla (um atalho como
/// Shift + seta) ou Esc cancela. A repetição automática da tecla não recomeça nada.
#[derive(Debug, Clone, Copy, Default)]
pub struct Segurar {
    ativo: bool,
}

impl Segurar {
    pub fn evento(&mut self, e: KeyEvent) -> Acao {
        match (e, self.ativo) {
            (KeyEvent::Down, false) => {
                self.ativo = true;
                Acao::Comecar
            }
            (KeyEvent::Up, true) => {
                self.ativo = false;
                Acao::Terminar
            }
            (KeyEvent::Other | KeyEvent::Escape | KeyEvent::Cancel, true) => {
                self.ativo = false;
                Acao::Cancelar
            }
            _ => Acao::Nada,
        }
    }

    /// A gravação não abriu (sem microfone, sem modelo): a próxima descida começa de novo.
    pub fn reiniciar(&mut self) {
        self.ativo = false;
    }
}

/// O que fazer com o que foi falado.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Destino {
    /// O Controle do PC está desligado: avisa, com o botão para abrir a página.
    Desligado,
    /// Nada utilizável.
    Vazio,
    /// A tarefa para o chat, com o destino e as ferramentas certos.
    Enviar(String),
}

/// O que foi falado, limpo e cortado; `None` quando não sobrou nada.
fn tarefa_falada(falado: &str) -> Option<String> {
    let limpo = falado.split_whitespace().collect::<Vec<_>>().join(" ");
    if limpo.is_empty() {
        return None;
    }
    Some(limpo.chars().take(MAX_PEDIDO).collect())
}

pub fn decidir(cfg: &Config, falado: &str) -> Destino {
    if !cfg.ligado {
        return Destino::Desligado;
    }
    match tarefa_falada(falado) {
        Some(tarefa) => Destino::Enviar(mensagem(cfg, &tarefa)),
        None => Destino::Vazio,
    }
}

/// O pedido falado pelo atalho da web: o mesmo caminho do chat, no modo web (o navegador escolhido na NW-A é
/// o que as ferramentas de página usam).
pub fn decidir_web(cfg: &web_autorizacao::Config, falado: &str) -> Destino {
    if !cfg.ligado {
        return Destino::Desligado;
    }
    match tarefa_falada(falado) {
        Some(tarefa) => Destino::Enviar(mensagem_web(&tarefa)),
        None => Destino::Vazio,
    }
}

/// O mesmo modo web do "Fazer por mim" (Na web): o chat usa as ferramentas de página, e nenhum PC.
pub fn mensagem_web(tarefa: &str) -> String {
    format!("Na web: {tarefa} (Use as ferramentas ler_pagina e agir_na_pagina, só nos sites que a Navegação web permite. Para uma pesquisa, use o site de busca permitido.)")
}

pub fn aviso_web_desligada() -> String {
    t("Web browsing is off. Turn it on in Settings so Lumen can browse.")
}

/// A mesma mensagem do "Fazer por mim" (modo PC): com "Todos os aplicativos" o destino é qualquer app.
pub fn mensagem_pc(todos_apps: bool, tarefa: &str) -> String {
    if todos_apps {
        format!("Em qualquer app do PC: {tarefa} (Se o app não estiver aberto, abra com apps; use ler_tela e agir_na_tela no app que servir. Para pedidos na web, pode abrir e operar o Firefox.)")
    } else {
        format!("No PC: {tarefa} (Se o app não estiver aberto, abra com apps; use ler_tela e agir_na_tela só nos aplicativos autorizados da lista.)")
    }
}

/// A mesma mensagem do "Fazer por mim" (modo PC): com "Todos os aplicativos" o destino é qualquer app.
pub fn mensagem(cfg: &Config, tarefa: &str) -> String {
    mensagem_pc(cfg.todos_apps, tarefa)
}

/// Mapeia o destino do atalho de voz (`Pc` ou `Web`) para `VoiceDestination`.
pub fn destino_voz(quem: Quem) -> crate::voice_control::VoiceDestination {
    match quem {
        Quem::Pc => crate::voice_control::VoiceDestination::AskLumen,
        Quem::Web => crate::voice_control::VoiceDestination::Navigate,
    }
}

/// Formata o anúncio da pílula para uma resposta de voz do agente, orientando a nova fala em pt-BR
/// quando há esclarecimento pendente salvo na `ConversationSession`.
fn anuncio_resposta_voz(
    resposta: &crate::voice::via_chat::RespostaVoz,
) -> Option<(&'static str, &'static str, String, u64)> {
    let texto = resposta.text.trim();
    if texto.is_empty() {
        return None;
    }
    if resposta.needs_clarification {
        let msg = format!("{texto} Segure o atalho novamente para responder.");
        let limitado: String = msg.chars().take(240).collect();
        Some(("mic", "#F7B32B", limitado, 15))
    } else {
        let limitado: String = texto.chars().take(240).collect();
        Some(("check", "#3B9EFF", limitado, 12))
    }
}

pub fn aviso_desligado() -> String {
    "O Controle do PC está desligado. Ligue para o Lumen agir no computador.".into()
}

/// Pausa rápida bloqueia o agente por voz.
pub fn pode_iniciar(pausado: bool) -> bool {
    !pausado
}

/// Aviso da ilha quando a pausa rápida descarta um pedido já falado (o microfone já tinha ouvido).
pub const AVISO_PEDIDO_PAUSADO: &str =
    "O Lumen não atendeu seu pedido: a pausa rápida está ligada.";

/// O lado que o pedido de voz atende está ligado? Desligado, não se abre o microfone (o botão da pílula
/// avisa e para aqui).
pub fn ligado_para(quem: Quem, pc_ligado: bool, web_ligada: bool) -> bool {
    match quem {
        Quem::Pc => pc_ligado,
        Quem::Web => web_ligada,
    }
}

/// O nome do lado para a pílula ("pc" ou "web"): diz quem ouve enquanto o botão de voz grava.
pub fn lado_da_pilula(quem: Quem) -> &'static str {
    match quem {
        Quem::Pc => "pc",
        Quem::Web => "web",
    }
}

/// Modo alternar ("tocar para começar e tocar para parar"): o primeiro toque começa a ouvir, o próximo termina.
/// Soltar a tecla e as repetições não contam. Outra tecla no meio não cancela (o dono pode digitar enquanto
/// fala); só Esc (ou ✕ da pílula) cancela. O ✓ da pílula (`Finish`) termina, para o botão de voz; sem gravação
/// não faz nada.
#[derive(Debug, Clone, Copy, Default)]
pub struct Alternar {
    ativo: bool,
}

impl Alternar {
    pub fn evento(&mut self, e: KeyEvent) -> Acao {
        match (e, self.ativo) {
            (KeyEvent::Down, false) => {
                self.ativo = true;
                Acao::Comecar
            }
            (KeyEvent::Down | KeyEvent::Finish, true) => {
                self.ativo = false;
                Acao::Terminar
            }
            (KeyEvent::Escape | KeyEvent::Cancel, true) => {
                self.ativo = false;
                Acao::Cancelar
            }
            _ => Acao::Nada,
        }
    }

    pub fn reiniciar(&mut self) {
        self.ativo = false;
    }
}

/// A máquina do modo escolhido: segurar ou alternar, com o mesmo resultado para o resto do agente.
#[derive(Debug, Clone, Copy)]
pub struct Maquina {
    modo: ModoAgente,
    segurar: Segurar,
    alternar: Alternar,
}

impl Maquina {
    pub fn new(modo: ModoAgente) -> Self {
        Maquina {
            modo,
            segurar: Segurar::default(),
            alternar: Alternar::default(),
        }
    }

    pub fn evento(&mut self, e: KeyEvent) -> Acao {
        match self.modo {
            ModoAgente::Segurar => self.segurar.evento(e),
            ModoAgente::Alternar => self.alternar.evento(e),
        }
    }

    pub fn reiniciar(&mut self) {
        self.segurar.reiniciar();
        self.alternar.reiniciar();
    }
}

pub use real::{botao, cancelar_atalho, cancelar_botao, sincronizar, terminar_botao};

/// O nome de quem fala, nos registros e nas linhas de log: "agente" (Controle do PC) ou "web".
pub fn rotulo(quem: Quem) -> &'static str {
    match quem {
        Quem::Pc => "agente",
        Quem::Web => "web",
    }
}

mod real {
    use std::sync::atomic::Ordering;
    use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, Instant};

    use tauri::{AppHandle, Emitter};

    use super::super::{
        begin, begin_botao, has_valid_speech, os, pill, recusa_agente, take_is_full, CaptureOwner,
        Flow, Listening, MOTIVO_PAUSA_RAPIDA,
    };
    use super::{
        atalho_em_uso, atalho_web_em_uso, aviso_desligado, aviso_web_desligada, conflita, decidir,
        decidir_web, ligado_para, pode_iniciar, rotulo, Acao, Destino, Maquina, Quem,
        AVISO_PEDIDO_PAUSADO, LOG_WEB_DESLIGADA, TOQUE,
    };
    use crate::computer_use::autorizacao::{self, ModoAgente};
    use crate::i18n::t;
    use crate::speech;
    use crate::web::autorizacao as web_autorizacao;

    fn pausado() -> bool {
        crate::integrations::PAUSED.load(Ordering::Relaxed)
    }

    fn web_ligada() -> bool {
        web_autorizacao::carregar_de(&web_autorizacao::arquivo()).ligado
    }

    struct Rodando {
        tx: Sender<(KeyEvent, Instant)>,
        _listener: os::KeyListener,
        /// O atalho e o modo em uso: quando mudam, o gancho é refeito.
        codes: Vec<String>,
        modo: ModoAgente,
    }

    use super::KeyEvent;

    /// Um gancho por quem fala: o do Controle do PC e o da Navegação web. Os dois dividem o gancho de teclado
    /// compartilhado (`os`) e a máquina de segurar ou alternar; cada um tem a sua thread de voz.
    static ATIVO_PC: Mutex<Option<Rodando>> = Mutex::new(None);
    static ATIVO_WEB: Mutex<Option<Rodando>> = Mutex::new(None);

    /// O canal de cada botão da pílula ("Falar com o agente do PC" e "... da navegação web"). A thread do botão
    /// roda a mesma máquina no modo alternar, e fica parada em `recv()` entre os cliques (0 % de CPU).
    static BOTAO_PC: Mutex<Option<Sender<(KeyEvent, Instant)>>> = Mutex::new(None);
    static BOTAO_WEB: Mutex<Option<Sender<(KeyEvent, Instant)>>> = Mutex::new(None);

    fn canal_do_botao(quem: Quem) -> &'static Mutex<Option<Sender<(KeyEvent, Instant)>>> {
        match quem {
            Quem::Pc => &BOTAO_PC,
            Quem::Web => &BOTAO_WEB,
        }
    }

    /// Clique num botão de voz da pílula. O primeiro clique começa a ouvir; o próximo (o ✓ da pílula, que a
    /// barra mostra enquanto ouve) termina e manda o pedido, pelo mesmo caminho do atalho no modo alternar.
    /// Devolve `false` quando o lado está desligado: aí avisa e não abre o microfone.
    pub fn botao(app: &AppHandle, quem: Quem) -> bool {
        let pc = autorizacao::carregar_de(&autorizacao::arquivo()).ligado;
        if !ligado_para(quem, pc, web_ligada()) {
            avisar_desligado(app, quem);
            return false;
        }
        enviar_ao_botao(app, quem, KeyEvent::Down);
        true
    }

    /// O ✓ da pílula termina a gravação de um botão de voz que esteja ouvindo (sem ela, não faz nada).
    pub fn terminar_botao() {
        for guarda in [&BOTAO_PC, &BOTAO_WEB] {
            if let Some(tx) = guarda.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
                let _ = tx.send((KeyEvent::Finish, Instant::now()));
            }
        }
    }

    /// O ✕ da pílula cancela a gravação de um botão de voz (sem ela, não faz nada).
    pub fn cancelar_botao() {
        for guarda in [&BOTAO_PC, &BOTAO_WEB] {
            if let Some(tx) = guarda.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
                let _ = tx.send((KeyEvent::Cancel, Instant::now()));
            }
        }
    }

    /// O ✕ da pílula também cancela a gravação do atalho de tecla (Controle do PC e Navegação web), se algum
    /// gancho estiver ativo. Sem gravação em curso, a máquina ignora o ✕.
    pub fn cancelar_atalho() {
        for guarda in [&ATIVO_PC, &ATIVO_WEB] {
            if let Some(r) = guarda.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
                let _ = r.tx.send((KeyEvent::Cancel, Instant::now()));
            }
        }
    }

    /// Esc cancela a gravação começada pelo botão: um gancho de teclado só enquanto ela dura, que manda Esc ao
    /// mesmo canal do botão (o do ✕). Fora da gravação não existe gancho, então a ilha escondida segue em 0 % de CPU.
    fn armar_esc(quem: Quem) -> Option<os::KeyListener> {
        let tx = canal_do_botao(quem)
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()?;
        match os::listen_cancel(tx) {
            Ok(l) => Some(l),
            Err(err) => {
                crate::log::line(format!(
                    "{}: Esc do botão não pode ser vigiado: {err}",
                    rotulo(quem)
                ));
                None
            }
        }
    }

    /// Manda um toque à thread do botão; a primeira vez (ou se a thread anterior já saiu) cria a thread e o canal.
    fn enviar_ao_botao(app: &AppHandle, quem: Quem, evento: KeyEvent) {
        let mut canal = canal_do_botao(quem)
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if let Some(tx) = canal.as_ref() {
            if tx.send((evento, Instant::now())).is_ok() {
                return;
            }
        }
        let (tx, rx) = mpsc::channel::<(KeyEvent, Instant)>();
        let app2 = app.clone();
        std::thread::Builder::new()
            .name(format!("lumen-{}-botao", rotulo(quem)))
            .spawn(move || run(app2, rx, ModoAgente::Alternar, quem, true))
            .ok();
        let _ = tx.send((evento, Instant::now()));
        *canal = Some(tx);
    }

    /// O ditado usa alguma tecla deste atalho? Então as duas ações disputariam a mesma tecla.
    fn ditado_usa(app: &AppHandle, atalho: &[String]) -> bool {
        super::super::get(app).is_some_and(|f| {
            let store = f.store.lock().unwrap();
            store.prefs.enabled && conflita(store.prefs.key, &store.prefs.key_combo, atalho)
        })
    }

    /// Liga, desliga ou refaz os ganchos das teclas do agente conforme Controle do PC e Navegação web: a opção,
    /// o atalho e o modo. Chamado ao abrir o app, ao mudar qualquer uma dessas escolhas, e ao mudar a tecla do ditado.
    pub fn sincronizar(app: &AppHandle) {
        let cfg = autorizacao::carregar_de(&autorizacao::arquivo());
        let atalho = atalho_em_uso(&cfg);
        let quer = cfg.shift_direito && !ditado_usa(app, &atalho);
        vigiar(
            &ATIVO_PC,
            app,
            Quem::Pc,
            quer,
            atalho.clone(),
            cfg.modo_agente,
        );

        // O atalho da web: só com a Navegação web ligada, e nunca com a tecla do agente do PC.
        let web = web_autorizacao::carregar_de(&web_autorizacao::arquivo());
        let atalho_web = atalho_web_em_uso(&web);
        if !atalho_web.is_empty() && !web.ligado {
            crate::log::line(LOG_WEB_DESLIGADA);
        }
        let quer_web = web.ligado
            && !atalho_web.is_empty()
            && !atalho_web.iter().any(|c| atalho.contains(c))
            && !ditado_usa(app, &atalho_web);
        vigiar(
            &ATIVO_WEB,
            app,
            Quem::Web,
            quer_web,
            atalho_web,
            web.modo_web,
        );
    }

    /// Liga, refaz ou desliga um gancho. Um gancho já igual ao pedido fica como está.
    fn vigiar(
        guarda: &'static Mutex<Option<Rodando>>,
        app: &AppHandle,
        quem: Quem,
        quer: bool,
        atalho: Vec<String>,
        modo: ModoAgente,
    ) {
        let nome = rotulo(quem);
        let mut ativo = guarda.lock().unwrap();
        if let Some(antigo) = ativo.take() {
            if quer && antigo.codes == atalho && antigo.modo == modo {
                *ativo = Some(antigo);
                return;
            }
            let _ = antigo.tx.send((KeyEvent::Quit, Instant::now()));
            drop(antigo);
            crate::log::line(format!("{nome}: atalho desligado"));
        }
        if !quer {
            return;
        }
        let (tx, rx) = mpsc::channel::<(KeyEvent, Instant)>();
        let escuta = match quem {
            Quem::Pc => os::listen_agent,
            Quem::Web => os::listen_agent_web,
        };
        match escuta(&atalho, tx.clone()) {
            Ok(listener) => {
                let app2 = app.clone();
                std::thread::Builder::new()
                    .name(format!("lumen-{nome}-voz"))
                    .spawn(move || run(app2, rx, modo, quem, false))
                    .ok();
                *ativo = Some(Rodando {
                    tx,
                    _listener: listener,
                    codes: atalho,
                    modo,
                });
                crate::log::line(format!("{nome}: atalho ligado"));
            }
            Err(err) => crate::log::line(format!("{nome}: a tecla não pode ser vigiada: {err}")),
        }
    }

    /// O aviso de "desligado" de cada lado: o Controle do PC leva à sua página; a web só avisa.
    fn avisar_desligado(app: &AppHandle, quem: Quem) {
        match quem {
            Quem::Pc => pill::announce(
                app,
                "lock",
                "#F7B32B",
                aviso_desligado(),
                Some(("Abrir o Controle do PC".into(), "openComputador")),
                10,
            ),
            Quem::Web => {
                crate::log::line(LOG_WEB_DESLIGADA);
                pill::announce(app, "lock", "#F7B32B", aviso_web_desligada(), None, 10);
            }
        }
    }

    /// A thread de voz de um lado. `pelo_botao`: a thread do botão da pílula, que abre o microfone sem olhar o
    /// foco da pílula (o clique põe a pílula na frente) e põe a barra em "locked", com o ✓ e o ✕.
    fn run(
        app: AppHandle,
        rx: Receiver<(KeyEvent, Instant)>,
        modo: ModoAgente,
        quem: Quem,
        pelo_botao: bool,
    ) {
        let Some(flow) = super::super::get(&app) else {
            return;
        };
        let nome = rotulo(quem);
        let mut seg = Maquina::new(modo);
        let mut ouvindo: Option<Listening> = None;
        // Só o botão tem o gancho de Esc, e só enquanto ouve: sem gravação, a guarda é solta antes de esperar.
        let mut _esc: Option<os::KeyListener> = None;
        loop {
            if ouvindo.is_none() {
                _esc = None;
            }
            let recebido = if ouvindo.is_some() {
                match rx.recv_timeout(Duration::from_millis(33)) {
                    Ok(m) => Some(m),
                    Err(RecvTimeoutError::Timeout) => None,
                    Err(RecvTimeoutError::Disconnected) => break,
                }
            } else {
                match rx.recv() {
                    Ok(m) => Some(m),
                    Err(_) => break,
                }
            };
            if let Some((KeyEvent::Quit, _)) = recebido {
                drop(ouvindo.take());
                break;
            }
            if let Some((e, _)) = recebido {
                match seg.evento(e) {
                    Acao::Comecar => {
                        if !pode_iniciar(pausado()) {
                            recusa_agente(&app, MOTIVO_PAUSA_RAPIDA);
                            seg.reiniciar();
                        } else if quem == Quem::Web && !web_ligada() {
                            // A Navegação web foi desligada depois do gancho: o atalho não faz nada.
                            crate::log::line(LOG_WEB_DESLIGADA);
                            seg.reiniciar();
                        } else {
                            ouvindo = if pelo_botao {
                                begin_botao(&app, &flow)
                            } else {
                                begin(&app, &flow, CaptureOwner::Agent)
                            };
                            if ouvindo.is_none() {
                                seg.reiniciar();
                            } else if pelo_botao {
                                // Como o ditado mãos-livres: a barra mostra o ✓ (termina) e o ✕ (cancela),
                                // e diz quem está ouvindo.
                                pill::update(&app, |s| {
                                    s.phase = "locked".into();
                                    s.agente = Some(super::lado_da_pilula(quem).into());
                                });
                                _esc = armar_esc(quem);
                            }
                        }
                    }
                    Acao::Terminar => {
                        if let Some(l) = ouvindo.take() {
                            terminar(&app, &flow, l, quem);
                        }
                    }
                    Acao::Cancelar => {
                        if let Some(l) = ouvindo.take() {
                            let owned = flow.owns_capture(&l);
                            drop(l);
                            if owned {
                                flow.reset_pill_to_idle(&app, CaptureOwner::Agent);
                            }
                        }
                    }
                    Acao::Nada => {}
                }
            }
            if ouvindo.is_some() && !pode_iniciar(pausado()) {
                if let Some(l) = ouvindo.take() {
                    let owned = flow.owns_capture(&l);
                    drop(l);
                    if owned {
                        flow.reset_pill_to_idle(&app, CaptureOwner::Agent);
                    }
                }
                seg.reiniciar();
                crate::log::line(format!("{nome}: gravação cancelada por pausa rápida"));
                continue;
            }
            if ouvindo.as_ref().is_some_and(|l| l.capture.has_failed()) {
                seg.reiniciar();
                if let Some(l) = ouvindo.take() {
                    tratar_falha_captura(&app, &flow, l, quem);
                }
                continue;
            }
            if let Some(l) = &ouvindo {
                let (cheio, niveis) = {
                    let take = l.take.lock().unwrap();
                    (take_is_full(take.samples.len()), take.meter.levels)
                };
                let _ = app.emit_to(pill::LABEL, "pill-bands", niveis);
                if cheio {
                    seg.reiniciar();
                    if let Some(l) = ouvindo.take() {
                        terminar(&app, &flow, l, quem);
                    }
                }
            }
        }
    }

    fn tratar_falha_captura(app: &AppHandle, flow: &Arc<Flow>, mut l: Listening, quem: Quem) {
        crate::log::line(format!("{}: capture_failed", rotulo(quem)));
        drop(l.preview.take());
        drop(l._hush.take());
        let (samples_len, peak) = {
            let t = l.take.lock().unwrap();
            (t.samples.len(), t.peak)
        };
        if has_valid_speech(samples_len, peak) {
            terminar(app, flow, l, quem);
            pill::announce(
                app,
                "mic",
                "#F7B32B",
                "O microfone desconectou. Processando o que já foi gravado.".into(),
                None,
                6,
            );
        } else {
            l.capture.stop();
            let owned = flow.owns_capture(&l);
            drop(l);
            if owned {
                flow.reset_pill_to_idle(app, CaptureOwner::Agent);
            }
            pill::announce(
                app,
                "mic",
                "#FF6B6B",
                "O microfone desconectou e não pôde ser reaberto. Confira o microfone em Configurações."
                    .into(),
                Some(("Abrir Configurações".into(), "openSettings")),
                8,
            );
        }
    }

    /// Soltou o Shift (ou a tecla da web): pára de ouvir e manda o que foi falado ao chat, sem colar nada.
    /// O Controle do PC manda ao agente do PC; a Navegação web manda ao chat no modo web.
    fn terminar(app: &AppHandle, flow: &Arc<Flow>, mut l: Listening, quem: Quem) {
        l.capture.stop();
        let segundos = l.started.elapsed().as_secs_f64();
        let (amostras, pico) = {
            let mut t = l.take.lock().unwrap();
            (std::mem::take(&mut t.samples), t.peak)
        };
        let profile = l.profile;
        let owned = flow.owns_capture(&l);
        drop(l);
        if !pode_iniciar(pausado()) {
            crate::log::line(format!("{}: pedido ignorado em pausa rápida", rotulo(quem)));
            pill::announce(app, "mic", "#F7B32B", AVISO_PEDIDO_PAUSADO.into(), None, 6);
            if owned {
                flow.reset_pill_to_idle(app, CaptureOwner::Agent);
            }
            return;
        }
        if segundos < TOQUE {
            if owned {
                flow.reset_pill_to_idle(app, CaptureOwner::Agent);
            }
            return;
        }
        let cfg = autorizacao::carregar_de(&autorizacao::arquivo());
        let cfg_web = web_autorizacao::carregar_de(&web_autorizacao::arquivo());
        let ligado = match quem {
            Quem::Pc => cfg.ligado,
            Quem::Web => cfg_web.ligado,
        };
        if !ligado {
            if owned {
                flow.reset_pill_to_idle(app, CaptureOwner::Agent);
            }
            avisar_desligado(app, quem);
            return;
        }
        if amostras.len() < 16_000 / 4 || pico < 0.004 {
            let por_que: String = if pico < 0.004 {
                "Não ouvi nada. Confira o microfone escolhido em Configurações.".into()
            } else {
                t("Speak a little longer before you finish.")
            };
            pill::announce(app, "mic", "#F7B32B", por_que, None, 6);
            if owned {
                flow.reset_pill_to_idle(app, CaptureOwner::Agent);
            }
            return;
        }
        if owned && flow.can_reset_pill_to_idle(CaptureOwner::Agent) {
            pill::update(app, |s| s.phase = "thinking".into());
        }
        let app = app.clone();
        let flow = flow.clone();
        std::thread::Builder::new()
            .name(format!("lumen-{}-pedido", rotulo(quem)))
            .spawn(move || {
                let falado = speech::transcribe_profile(profile, &amostras)
                    .map(|t| t.text)
                    .unwrap_or_default();
                let destino = match quem {
                    Quem::Pc => decidir(&cfg, &falado),
                    Quem::Web => decidir_web(&cfg_web, &falado),
                };
                match destino {
                    Destino::Desligado => {
                        flow.reset_pill_to_idle(&app, CaptureOwner::Agent);
                        avisar_desligado(&app, quem);
                    }
                    Destino::Vazio => {
                        flow.reset_pill_to_idle(&app, CaptureOwner::Agent);
                        pill::announce(
                            &app,
                            "mic",
                            "#F7B32B",
                            "Não entendi nada. Fale mais perto do microfone.".into(),
                            None,
                            6,
                        );
                    }
                    Destino::Enviar(_) => {
                        if !pode_iniciar(pausado()) {
                            crate::log::line(format!(
                                "{}: pedido ignorado em pausa rápida",
                                rotulo(quem)
                            ));
                            pill::announce(
                                &app,
                                "mic",
                                "#F7B32B",
                                AVISO_PEDIDO_PAUSADO.into(),
                                None,
                                6,
                            );
                            flow.reset_pill_to_idle(&app, CaptureOwner::Agent);
                            return;
                        }
                        let Some(tarefa) = super::tarefa_falada(&falado) else {
                            flow.reset_pill_to_idle(&app, CaptureOwner::Agent);
                            return;
                        };
                        // Só o tamanho vai ao registro: o pedido é conteúdo do dono.
                        crate::log::line(format!(
                            "{}: pedido de voz com {} caracteres",
                            rotulo(quem),
                            tarefa.chars().count()
                        ));
                        let utterance = crate::voice::via_chat::final_utterance(
                            tarefa,
                            super::destino_voz(quem),
                        );
                        let wrapper = match quem {
                            Quem::Pc => crate::voice::via_chat::PromptWrapper::Pc {
                                todos_apps: cfg.todos_apps,
                            },
                            Quem::Web => crate::voice::via_chat::PromptWrapper::Web,
                        };
                        let resposta =
                            crate::voice::via_chat::pedir_com_wrapper(&app, utterance, wrapper);
                        flow.reset_pill_to_idle(&app, CaptureOwner::Agent);
                        if let Some((icone, cor, texto, duracao)) =
                            super::anuncio_resposta_voz(&resposta)
                        {
                            pill::announce(&app, icone, cor, texto, None, duracao);
                        }
                    }
                }
            })
            .ok();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::computer_use::autorizacao::Aprovacao;
    use crate::flow::logic::{Combo, ComboEdge};

    fn ligado() -> Config {
        Config {
            ligado: true,
            ..Default::default()
        }
    }

    #[test]
    fn anuncio_resposta_voz_orienta_nova_fala_em_pt_br_na_clarificacao() {
        let clarificacao = crate::voice::via_chat::RespostaVoz {
            text: "Qual é o nome exato da nota ou tarefa?".into(),
            acted: false,
            needs_clarification: true,
        };
        let (icone, cor, texto, duracao) =
            anuncio_resposta_voz(&clarificacao).expect("anúncio de esclarecimento");
        assert_eq!(icone, "mic");
        assert_eq!(cor, "#F7B32B");
        assert!(texto.contains("Qual é o nome exato da nota ou tarefa?"));
        assert!(texto.contains("Segure o atalho novamente para responder."));
        assert!(duracao >= 12);

        let normal = crate::voice::via_chat::RespostaVoz {
            text: "Nota encontrada.".into(),
            acted: true,
            needs_clarification: false,
        };
        let (icone, cor, texto, _) = anuncio_resposta_voz(&normal).expect("anúncio normal");
        assert_eq!(icone, "check");
        assert_eq!(cor, "#3B9EFF");
        assert_eq!(texto, "Nota encontrada.");

        let vazio = crate::voice::via_chat::RespostaVoz {
            text: "   ".into(),
            acted: false,
            needs_clarification: false,
        };
        assert!(anuncio_resposta_voz(&vazio).is_none());
    }

    #[test]
    fn segurar_comeca_ao_descer_e_termina_ao_soltar() {
        let mut s = Segurar::default();
        assert_eq!(s.evento(KeyEvent::Down), Acao::Comecar);
        assert_eq!(
            s.evento(KeyEvent::Down),
            Acao::Nada,
            "a repetição da tecla não recomeça"
        );
        assert_eq!(s.evento(KeyEvent::Up), Acao::Terminar);
        assert_eq!(s.evento(KeyEvent::Up), Acao::Nada);
    }

    #[test]
    fn outra_tecla_ou_esc_cancela_a_gravacao() {
        for e in [KeyEvent::Other, KeyEvent::Escape] {
            let mut s = Segurar::default();
            s.evento(KeyEvent::Down);
            assert_eq!(s.evento(e), Acao::Cancelar);
            assert_eq!(
                s.evento(KeyEvent::Up),
                Acao::Nada,
                "soltar depois do cancelamento não manda nada"
            );
        }
        let mut s = Segurar::default();
        assert_eq!(
            s.evento(KeyEvent::Other),
            Acao::Nada,
            "sem gravação não há o que cancelar"
        );
    }

    #[test]
    fn sem_microfone_a_proxima_descida_comeca_de_novo() {
        let mut s = Segurar::default();
        s.evento(KeyEvent::Down);
        s.reiniciar();
        assert_eq!(s.evento(KeyEvent::Down), Acao::Comecar);
    }

    fn padrao() -> Vec<String> {
        vec!["ShiftRight".into()]
    }

    #[test]
    fn padrao_e_o_shift_direito_e_arquivo_antigo_continua_assim() {
        assert_eq!(atalho_em_uso(&Config::default()), padrao());
        assert_eq!(atalho_em_uso(&ligado()), padrao());
        // Com o Shift direito no ditado a tecla é a mesma: o agente não liga o gancho.
        assert!(conflita(FlowKey::RightShift, &[], &padrao()));
        assert!(!conflita(FlowKey::LeftShift, &[], &padrao()));
        assert!(!conflita(FlowKey::RightCtrl, &[], &padrao()));
        // Um atalho do ditado que usa o Shift direito também conflita.
        assert!(conflita(
            FlowKey::Custom,
            &["ShiftRight".into(), "KeyF".into()],
            &padrao()
        ));
        assert!(!conflita(
            FlowKey::Custom,
            &["ShiftLeft".into(), "KeyF".into()],
            &padrao()
        ));
    }

    #[test]
    fn o_atalho_customizado_e_o_que_fica_vigiado() {
        let custom = Config {
            atalho_agente: vec!["AltRight".into(), "F9".into()],
            ..ligado()
        };
        assert_eq!(
            atalho_em_uso(&custom),
            vec!["AltRight".to_string(), "F9".into()]
        );
        // O Shift direito deixa de ser a tecla do agente quando o dono troca.
        assert!(!atalho_em_uso(&custom).contains(&"ShiftRight".to_string()));
    }

    #[test]
    fn conflito_com_o_ditado_e_recusado_sem_gravar() {
        let ditado = FlowKey::RightCtrl.codes(&[]);
        assert_eq!(
            checar_atalho(&["ControlRight".into()], &ditado, "Escape", &[]),
            Err(ErroAtalho::Ditado)
        );
        // Combinação do ditado personalizado: basta uma tecla em comum.
        let combo: Vec<String> = vec!["AltLeft".into(), "KeyF".into()];
        assert_eq!(
            checar_atalho(
                &["KeyF".into()],
                &FlowKey::Custom.codes(&combo),
                "Escape",
                &[]
            ),
            Err(ErroAtalho::Ditado)
        );
        assert!(!ErroAtalho::Ditado.mensagem().is_empty());
        // Sem conflito, grava as teclas como vieram (sem repetição).
        assert_eq!(
            checar_atalho(
                &["ShiftRight".into(), "ShiftRight".into()],
                &ditado,
                "Escape",
                &[]
            ),
            Ok(padrao())
        );
    }

    #[test]
    fn checar_recusa_tecla_invalida_tecla_de_cancelar_e_outro_atalho_do_lumen() {
        let ditado = FlowKey::RightCtrl.codes(&[]);
        for ruim in [vec![], vec!["Escape".to_string()], vec!["Hyper".into()]] {
            assert_eq!(
                checar_atalho(&ruim, &ditado, "Escape", &[]),
                Err(ErroAtalho::Invalido),
                "{ruim:?}"
            );
        }
        let cinco: Vec<String> = ["KeyA", "KeyB", "KeyC", "KeyD", "KeyE"]
            .map(String::from)
            .to_vec();
        assert_eq!(
            checar_atalho(&cinco, &ditado, "Escape", &[]),
            Err(ErroAtalho::Invalido)
        );
        assert_eq!(
            checar_atalho(&["F5".into()], &ditado, "F5", &[]),
            Err(ErroAtalho::Cancelar)
        );
        let outros = [("clicar através da ilha", vec!["AltRight".to_string()])];
        let Err(ErroAtalho::Lumen(nome)) =
            checar_atalho(&["AltRight".into()], &ditado, "Escape", &outros)
        else {
            panic!("o outro atalho do Lumen tem de recusar")
        };
        assert_eq!(nome, "clicar através da ilha");
        assert!(ErroAtalho::Lumen(nome)
            .mensagem()
            .contains("clicar através da ilha"));
    }

    #[test]
    fn alternar_comeca_no_primeiro_toque_e_termina_no_segundo() {
        let mut a = Alternar::default();
        assert_eq!(a.evento(KeyEvent::Down), Acao::Comecar);
        assert_eq!(a.evento(KeyEvent::Up), Acao::Nada, "soltar não termina");
        assert_eq!(a.evento(KeyEvent::Repeat), Acao::Nada);
        assert_eq!(a.evento(KeyEvent::Down), Acao::Terminar);
        assert_eq!(a.evento(KeyEvent::Up), Acao::Nada);
        // Depois de terminar, o próximo toque começa de novo.
        assert_eq!(a.evento(KeyEvent::Down), Acao::Comecar);
    }

    #[test]
    fn alternar_esc_cancela_e_outra_tecla_no_meio_nao_cancela() {
        let mut a = Alternar::default();
        a.evento(KeyEvent::Down);
        assert_eq!(
            a.evento(KeyEvent::Other),
            Acao::Nada,
            "digitar enquanto fala não cancela"
        );
        assert_eq!(a.evento(KeyEvent::Escape), Acao::Cancelar);
        assert_eq!(
            a.evento(KeyEvent::Down),
            Acao::Comecar,
            "depois do Esc, o próximo toque começa"
        );
        // Esc sem gravação não faz nada.
        let mut parado = Alternar::default();
        assert_eq!(parado.evento(KeyEvent::Escape), Acao::Nada);
        // Sem microfone, o reinício deixa a próxima tecla começar.
        a.reiniciar();
        assert_eq!(a.evento(KeyEvent::Down), Acao::Comecar);
    }

    #[test]
    fn a_maquina_segue_o_modo_escolhido() {
        let mut seg = Maquina::new(ModoAgente::Segurar);
        assert_eq!(seg.evento(KeyEvent::Down), Acao::Comecar);
        assert_eq!(
            seg.evento(KeyEvent::Up),
            Acao::Terminar,
            "segurar: soltar termina"
        );
        let mut alt = Maquina::new(ModoAgente::Alternar);
        assert_eq!(alt.evento(KeyEvent::Down), Acao::Comecar);
        assert_eq!(
            alt.evento(KeyEvent::Up),
            Acao::Nada,
            "alternar: soltar não termina"
        );
        assert_eq!(alt.evento(KeyEvent::Down), Acao::Terminar);
    }

    #[cfg(windows)]
    #[test]
    fn shift_direito_e_esquerdo_sao_teclas_diferentes_para_o_combo() {
        use crate::flow::os::code_vk;
        let vk_direito = code_vk("ShiftRight").unwrap();
        let vk_esquerdo = code_vk("ShiftLeft").unwrap();
        assert_eq!(
            (vk_direito, vk_esquerdo),
            (0xA1, 0xA0),
            "VK_RSHIFT e VK_LSHIFT"
        );
        // O gancho do agente vigia só o VK_RSHIFT: o esquerdo não está entre as suas teclas.
        let vigiadas: Vec<u32> = padrao().iter().filter_map(|c| code_vk(c)).collect();
        assert!(vigiadas.contains(&vk_direito) && !vigiadas.contains(&vk_esquerdo));
        let mut combo = Combo::new(vigiadas.len());
        let indice = |vk: u32| vigiadas.iter().position(|&k| k == vk);
        assert_eq!(
            indice(vk_esquerdo),
            None,
            "o Shift esquerdo fica fora do combo do agente (e segue sendo ditado)"
        );
        assert_eq!(
            combo.key(indice(vk_direito).unwrap(), true),
            ComboEdge::Down
        );
        assert_eq!(
            combo.key(indice(vk_direito).unwrap(), true),
            ComboEdge::Repeat
        );
        assert_eq!(combo.key(indice(vk_direito).unwrap(), false), ComboEdge::Up);
        // E o contrário: o ditado no Shift esquerdo ignora o direito.
        let ditado: Vec<u32> = FlowKey::LeftShift
            .codes(&[])
            .iter()
            .filter_map(|c| code_vk(c))
            .collect();
        assert_eq!(ditado, vec![vk_esquerdo]);
        assert!(!ditado.contains(&vk_direito));
    }

    #[test]
    fn desligado_avisa_e_nao_manda_nada() {
        assert_eq!(
            decidir(&Config::default(), "abre o bloco de notas"),
            Destino::Desligado
        );
        assert!(aviso_desligado().contains("Controle do PC"));
    }

    #[test]
    fn fala_vazia_nao_vira_tarefa() {
        assert_eq!(decidir(&ligado(), "   \n "), Destino::Vazio);
    }

    #[test]
    fn a_tarefa_vai_ao_chat_com_o_destino_certo() {
        let Destino::Enviar(m) = decidir(&ligado(), "  abre   o bloco de notas ") else {
            panic!()
        };
        assert!(m.starts_with("No PC: abre o bloco de notas"), "{m}");
        assert!(
            m.contains("apps")
                && m.contains("ler_tela")
                && m.contains("agir_na_tela")
                && m.contains("lista")
        );
        let todos = Config {
            ligado: true,
            todos_apps: true,
            aprovacao: Aprovacao::Nunca,
            ..Default::default()
        };
        let Destino::Enviar(m) = decidir(&todos, "abre o bloco de notas") else {
            panic!()
        };
        assert!(
            m.starts_with("Em qualquer app do PC: abre o bloco de notas"),
            "{m}"
        );
        assert!(m.contains("apps") && m.contains("Firefox"));
    }

    #[test]
    fn o_pedido_falado_tem_teto() {
        let longo = "a ".repeat(2000);
        let Destino::Enviar(m) = decidir(&ligado(), &longo) else {
            panic!()
        };
        assert!(m.chars().count() < MAX_PEDIDO + 200);
    }

    #[test]
    fn pausa_rapida_bloqueia_agente_por_voz() {
        assert!(pode_iniciar(false));
        assert!(!pode_iniciar(true));
    }

    #[test]
    fn pausa_rapida_recusa_o_pedido_com_motivo_no_log_e_aviso_na_ilha() {
        // Quem chama `recusa_agente` com este motivo gera a linha de log e o aviso da ilha.
        assert!(!pode_iniciar(true));
        assert_eq!(
            crate::flow::MOTIVO_PAUSA_RAPIDA,
            "a pausa rápida está ligada"
        );
        // Pedido já falado e descartado pela pausa: a ilha diz que não foi atendido, em uma frase.
        assert!(AVISO_PEDIDO_PAUSADO.starts_with("O Lumen não atendeu seu pedido"));
        assert!(AVISO_PEDIDO_PAUSADO.contains("a pausa rápida está ligada"));
    }

    #[test]
    fn destino_voz_mapeia_pc_para_ask_lumen_e_web_para_navigate() {
        assert_eq!(
            destino_voz(Quem::Pc),
            crate::voice_control::VoiceDestination::AskLumen
        );
        assert_eq!(
            destino_voz(Quem::Web),
            crate::voice_control::VoiceDestination::Navigate
        );
    }

    #[test]
    fn nada_cola_texto_em_lugar_nenhum() {
        let src = include_str!("agente.rs")
            .split("#[cfg(test)]")
            .next()
            .unwrap();
        for proibido in ["paste::", "send_paste", "deliver(", "clipboard"] {
            assert!(!src.contains(proibido), "{proibido}");
        }
    }

    #[test]
    fn agente_ignorado_durante_ditado_preserva_listening_e_fase() {
        use crate::flow::{CaptureOwner, Flow};

        let flow = Flow::for_tests();
        let dict_lease = flow
            .try_acquire_capture(CaptureOwner::Dictation, false)
            .expect("ditado livre adquire a sessão");
        assert!(dict_lease.mark_listening());
        assert!(flow.is_listening());

        // Simula Shift direito + letra durante ditado mãos-livres.
        let mut seg = Segurar::default();
        assert_eq!(seg.evento(KeyEvent::Down), Acao::Comecar);
        assert!(flow
            .try_acquire_capture(CaptureOwner::Agent, false)
            .is_none());
        seg.reiniciar();
        assert_eq!(seg.evento(KeyEvent::Other), Acao::Nada);
        assert_eq!(seg.evento(KeyEvent::Up), Acao::Nada);

        // O ditado continua ouvindo e o agente não pode voltar a pílula para idle.
        assert!(flow.is_listening());
        assert_eq!(flow.active_capture_owner(), Some(CaptureOwner::Dictation));
        assert!(!flow.can_reset_pill_to_idle(CaptureOwner::Agent));

        drop(dict_lease);
        assert!(!flow.is_listening());
        assert!(flow.can_reset_pill_to_idle(CaptureOwner::Agent));
    }

    #[test]
    fn agente_respeita_foco_da_pilula_e_nao_apaga_last_failed() {
        use crate::flow::{CaptureOwner, Flow, LastFailedTake};

        let flow = Flow::for_tests();
        flow.set_last_failed(LastFailedTake {
            samples: vec![0.1, 0.2],
            seconds: 0.8,
            preview: None,
            front: None,
            window: None,
            selected_text: None,
        });

        // Enquanto a pílula tem foco de teclado (ex. Shift+Tab), o agente não abre captura.
        assert!(flow
            .try_acquire_capture(CaptureOwner::Agent, true)
            .is_none());
        assert!(!flow.is_listening());
        assert!(flow.last_failed().is_some());

        // Sem foco na pílula, o agente adquire captura mas não apaga last_failed.
        let agent_lease = flow
            .try_acquire_capture(CaptureOwner::Agent, false)
            .expect("agente ocioso sem foco adquire captura");
        assert!(!CaptureOwner::Agent.should_release_pill_focus());
        assert!(!CaptureOwner::Agent.should_clear_last_failed());
        assert!(agent_lease.mark_listening());
        // Enquanto o agente grava, o ditado não pode abrir segunda sessão.
        assert!(flow
            .try_acquire_capture(CaptureOwner::Dictation, false)
            .is_none());
        assert!(!flow.can_reset_pill_to_idle(CaptureOwner::Dictation));

        drop(agent_lease);
        assert!(!flow.is_listening());
        assert!(flow.last_failed().is_some());
    }

    fn web_ligada() -> web_autorizacao::Config {
        web_autorizacao::Config {
            ligado: true,
            ..Default::default()
        }
    }

    #[test]
    fn o_atalho_da_web_vem_vazio_ou_do_arquivo_e_fica_desligado_por_padrao() {
        assert!(atalho_web_em_uso(&web_autorizacao::Config::default()).is_empty());
        let com = web_autorizacao::Config {
            atalho_web: vec!["F9".into()],
            ..web_ligada()
        };
        assert_eq!(atalho_web_em_uso(&com), vec!["F9".to_string()]);
        assert_eq!(rotulo(Quem::Pc), "agente");
        assert_eq!(rotulo(Quem::Web), "web");
    }

    #[test]
    fn o_atalho_da_web_recusa_o_do_pc_o_do_ditado_o_cancelar_e_o_clicar_atraves() {
        let ditado = FlowKey::RightCtrl.codes(&[]);
        let pc = vec!["ShiftRight".to_string()];
        let outros = [
            ("Controle do PC", pc.clone()),
            ("clicar através da ilha", vec!["AltRight".to_string()]),
        ];
        // O mesmo atalho do PC é recusado, com o nome dele.
        let Err(ErroAtalho::Lumen(nome)) =
            checar_atalho(&["ShiftRight".into()], &ditado, "Escape", &outros)
        else {
            panic!("o atalho do PC tem de recusar o da web")
        };
        assert_eq!(nome, "Controle do PC");
        // O ditado, a tecla de cancelar e o clicar-através também.
        assert_eq!(
            checar_atalho(&["ControlRight".into()], &ditado, "Escape", &outros),
            Err(ErroAtalho::Ditado)
        );
        assert_eq!(
            checar_atalho(&["F5".into()], &ditado, "F5", &outros),
            Err(ErroAtalho::Cancelar)
        );
        assert!(matches!(
            checar_atalho(&["AltRight".into()], &ditado, "Escape", &outros),
            Err(ErroAtalho::Lumen(_))
        ));
        // Uma tecla livre grava como veio; a lista vazia (desligar) é checada antes, pelo comando.
        assert_eq!(
            checar_atalho(&["F9".into()], &ditado, "Escape", &outros),
            Ok(vec!["F9".to_string()])
        );
        assert_eq!(
            checar_atalho(&[], &ditado, "Escape", &outros),
            Err(ErroAtalho::Invalido)
        );
    }

    #[test]
    fn web_desligada_ignora_o_atalho_e_o_log_diz_isso() {
        let desligada = web_autorizacao::Config {
            ligado: false,
            atalho_web: vec!["F9".into()],
            ..Default::default()
        };
        assert_eq!(
            decidir_web(&desligada, "pesquise o clima"),
            Destino::Desligado
        );
        assert_eq!(
            LOG_WEB_DESLIGADA,
            "web: atalho ignorado: navegação web desligada"
        );
        assert!(aviso_web_desligada().contains("Web browsing"));
    }

    #[test]
    fn o_atalho_da_web_leva_ao_modo_web_e_o_do_pc_ao_agente_do_pc() {
        // A web: o chat no modo web, com as ferramentas de página e nenhuma do PC.
        let Destino::Enviar(m) = decidir_web(&web_ligada(), "  pesquise   o clima ") else {
            panic!()
        };
        assert!(m.starts_with("Na web: pesquise o clima"), "{m}");
        assert!(
            m.contains("ler_pagina") && m.contains("agir_na_pagina"),
            "{m}"
        );
        assert!(!m.contains("No PC") && !m.contains("agir_na_tela"), "{m}");
        assert_eq!(decidir_web(&web_ligada(), "   "), Destino::Vazio);
        // O PC: o mesmo de sempre, com as ferramentas de tela e nenhuma de página.
        let pc = Config {
            ligado: true,
            ..Default::default()
        };
        let Destino::Enviar(p) = decidir(&pc, "pesquise o clima") else {
            panic!()
        };
        assert!(p.starts_with("No PC: pesquise o clima"), "{p}");
        assert!(!p.contains("ler_pagina"), "{p}");
    }

    #[test]
    fn o_pedido_da_web_tem_teto_como_o_do_pc() {
        let longo = "a ".repeat(2000);
        let Destino::Enviar(m) = decidir_web(&web_ligada(), &longo) else {
            panic!()
        };
        assert!(m.chars().count() < MAX_PEDIDO + 200);
    }

    #[test]
    fn o_botao_clique_1_comeca_clique_2_termina_no_modo_alternar() {
        // O clique do botão é um Down; o ✓ da pílula (Finish) também termina.
        let mut m = Maquina::new(ModoAgente::Alternar);
        assert_eq!(m.evento(KeyEvent::Down), Acao::Comecar, "clique 1");
        assert_eq!(m.evento(KeyEvent::Down), Acao::Terminar, "clique 2");
        assert_eq!(m.evento(KeyEvent::Down), Acao::Comecar);
        assert_eq!(m.evento(KeyEvent::Finish), Acao::Terminar, "o ✓ termina");
        // Sem gravação, o ✓ e o ✕ não fazem nada.
        assert_eq!(m.evento(KeyEvent::Finish), Acao::Nada);
        assert_eq!(m.evento(KeyEvent::Cancel), Acao::Nada);
        // O ✕ cancela a gravação do botão.
        m.evento(KeyEvent::Down);
        assert_eq!(m.evento(KeyEvent::Cancel), Acao::Cancelar);
    }

    #[test]
    fn o_x_da_pilula_cancela_a_gravacao_do_atalho_nos_dois_modos() {
        // ✕ da pílula chega como Cancel: durante a gravação do atalho cancela, fora dela não faz nada.
        let mut seg = Segurar::default();
        assert_eq!(seg.evento(KeyEvent::Cancel), Acao::Nada, "sem gravação");
        seg.evento(KeyEvent::Down);
        assert_eq!(seg.evento(KeyEvent::Cancel), Acao::Cancelar, "segurar");
        assert_eq!(seg.evento(KeyEvent::Up), Acao::Nada, "soltar depois do ✕");

        let mut alt = Alternar::default();
        alt.evento(KeyEvent::Down);
        assert_eq!(alt.evento(KeyEvent::Cancel), Acao::Cancelar, "alternar");
        assert_eq!(alt.evento(KeyEvent::Cancel), Acao::Nada);
    }

    #[test]
    fn o_botao_arma_o_esc_so_enquanto_a_gravacao_dura() {
        // Normaliza o fim de linha: no checkout do Windows (CI) o arquivo pode vir com CRLF.
        let fonte = include_str!("agente.rs").replace("\r\n", "\n");
        let src = fonte.split("#[cfg(test)]").next().unwrap();
        // Armado logo depois de a gravação começar; solto no topo do laço, antes de esperar o próximo toque.
        assert!(src.contains("_esc = armar_esc(quem);"));
        assert!(src.contains("if ouvindo.is_none() {\n                _esc = None;"));
    }

    #[test]
    fn o_lado_desligado_nao_abre_microfone_e_o_ligado_abre() {
        assert!(!ligado_para(Quem::Pc, false, true));
        assert!(ligado_para(Quem::Pc, true, false));
        assert!(!ligado_para(Quem::Web, true, false));
        assert!(ligado_para(Quem::Web, false, true));
    }

    #[test]
    fn o_botao_diz_quem_ouve_na_pilula() {
        assert_eq!(lado_da_pilula(Quem::Pc), "pc");
        assert_eq!(lado_da_pilula(Quem::Web), "web");
    }

    #[test]
    fn o_botao_usa_a_mesma_maquina_e_o_caminho_sem_foco_da_pilula() {
        let src = include_str!("agente.rs")
            .split("#[cfg(test)]")
            .next()
            .unwrap();
        // A thread do botão roda o mesmo `run` em modo alternar, marcada como botão.
        assert!(src.contains("ModoAgente::Alternar, quem, true"));
        assert!(src.contains("begin_botao(&app, &flow)"));
        // O atalho continua chamando `run` sem o botão.
        assert!(src.contains(".spawn(move || run(app2, rx, modo, quem, false))"));
        // E o botão não passa pelo caminho de "pausa rápida" sem checar: a checagem fica em `run`.
        assert!(src.contains("pode_iniciar(pausado())"));
    }

    #[test]
    fn o_botao_ignora_o_foco_da_pilula_mas_nao_o_ditado_nem_o_pending() {
        use crate::flow::{CaptureOwner, Flow};
        use std::sync::atomic::Ordering;

        let flow = Flow::for_tests();
        // O atalho com a pílula em foco é recusado; o botão, não.
        assert!(flow
            .try_acquire_capture(CaptureOwner::Agent, true)
            .is_none());
        let botao = flow
            .try_acquire_capture(CaptureOwner::Agent, false)
            .expect("o botão abre a captura com a pílula em foco");
        // Com o botão gravando, o ditado e outro agente continuam recusados.
        assert!(flow
            .try_acquire_capture(CaptureOwner::Dictation, false)
            .is_none());
        assert!(flow
            .try_acquire_capture(CaptureOwner::Agent, false)
            .is_none());
        drop(botao);

        // Transcrição pendente (pending > 0) recusa o botão, com o mesmo motivo do atalho.
        flow.pending.store(1, Ordering::SeqCst);
        assert_eq!(
            flow.capture_refusal(CaptureOwner::Agent, false),
            Some("um ditado ainda está sendo transcrito")
        );
        assert!(flow
            .try_acquire_capture(CaptureOwner::Agent, false)
            .is_none());
        flow.pending.store(0, Ordering::SeqCst);
        assert!(flow
            .try_acquire_capture(CaptureOwner::Agent, false)
            .is_some());
    }
}
