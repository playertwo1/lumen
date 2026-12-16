// "Pedir ao Lumen" pelo atalho do agente (Shift direito por padrão, ou outro gravado no Controle do PC): a voz é
// gravada como no ditado (o mesmo microfone, o mesmo reconhecimento do flow), mas ao terminar o texto não é colado
// em lugar nenhum: vira uma tarefa para o agente de PC, pelo mesmo caminho do chat ("Fazer por mim", modo PC).
// O Shift esquerdo continua só ditado.
//
// O gancho de teclado do atalho só existe com a opção ligada em Controle do PC; a thread dorme no canal enquanto
// ninguém fala. Desligada, nada roda. O modo ("segurar" ou "alternar") diz quem termina a gravação.
#![cfg_attr(not(windows), allow(dead_code))]

use crate::computer_use::autorizacao::{self, Config, ModoAgente, ATALHO_PADRAO};
use crate::i18n::{t, tf};

use super::logic::FlowKey;
use super::KeyEvent;

/// O atalho que o gancho do agente vigia: o gravado no Controle do PC, ou o Shift direito (o padrão).
/// O Windows separa o Shift direito do esquerdo pelo VK_RSHIFT, então o padrão não mexe no ditado do Shift esquerdo.
pub fn atalho_em_uso(cfg: &Config) -> Vec<String> {
    autorizacao::normalizar_atalho(&cfg.atalho_agente)
        .unwrap_or_else(|_| vec![ATALHO_PADRAO.to_string()])
}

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
                t("That key can't be the agent shortcut. Pick common keys, up to 4 together.")
            }
            ErroAtalho::Ditado => {
                t("That key is already the dictation shortcut. Pick another one for the agent.")
            }
            ErroAtalho::Cancelar => {
                t("That key cancels dictation. Pick another one for the agent.")
            }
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

pub fn decidir(cfg: &Config, falado: &str) -> Destino {
    if !cfg.ligado {
        return Destino::Desligado;
    }
    let limpo = falado.split_whitespace().collect::<Vec<_>>().join(" ");
    if limpo.is_empty() {
        return Destino::Vazio;
    }
    let tarefa: String = limpo.chars().take(MAX_PEDIDO).collect();
    Destino::Enviar(mensagem(cfg, &tarefa))
}

/// A mesma mensagem do "Fazer por mim" (modo PC): com "Todos os aplicativos" o destino é qualquer app.
pub fn mensagem(cfg: &Config, tarefa: &str) -> String {
    if cfg.todos_apps {
        format!("Em qualquer app do PC: {tarefa} (Se o app não estiver aberto, abra com apps; use ler_tela e agir_na_tela no app que servir. Para pedidos na web, pode abrir e operar o Firefox.)")
    } else {
        format!("No PC: {tarefa} (Se o app não estiver aberto, abra com apps; use ler_tela e agir_na_tela só nos aplicativos autorizados da lista.)")
    }
}

pub fn aviso_desligado() -> String {
    "O Controle do PC está desligado. Ligue para o Lumen agir no computador.".into()
}

/// Pausa rápida bloqueia o agente por voz.
pub fn pode_iniciar(pausado: bool) -> bool {
    !pausado
}

/// Modo alternar ("tocar para começar e tocar para parar"): o primeiro toque começa a ouvir, o próximo termina.
/// Soltar a tecla e as repetições não contam. Outra tecla no meio não cancela (o dono pode digitar enquanto
/// fala); só Esc (ou ✕ da pílula) cancela.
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
            (KeyEvent::Down, true) => {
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

pub use real::sincronizar;

mod real {
    use std::sync::atomic::Ordering;
    use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, Instant};

    use tauri::{AppHandle, Emitter};

    use super::super::{
        begin, has_valid_speech, os, pill, take_is_full, CaptureOwner, Flow, Listening,
    };
    use super::{
        atalho_em_uso, aviso_desligado, conflita, decidir, pode_iniciar, Acao, Destino, Maquina,
        TOQUE,
    };
    use crate::computer_use::autorizacao::{self, ModoAgente};
    use crate::i18n::t;
    use crate::speech;

    fn pausado() -> bool {
        crate::integrations::PAUSED.load(Ordering::Relaxed)
    }

    struct Rodando {
        tx: Sender<(KeyEvent, Instant)>,
        _listener: os::KeyListener,
        /// O atalho e o modo em uso: quando mudam, o gancho é refeito.
        codes: Vec<String>,
        modo: ModoAgente,
    }

    use super::KeyEvent;

    static ATIVO: Mutex<Option<Rodando>> = Mutex::new(None);

    /// Liga, desliga ou refaz o gancho da tecla do agente conforme Controle do PC: a opção, o atalho e o modo.
    /// Chamado ao abrir o app, ao mudar a opção, o atalho ou o modo, e ao mudar a tecla do ditado.
    pub fn sincronizar(app: &AppHandle) {
        let cfg = autorizacao::carregar_de(&autorizacao::arquivo());
        let atalho = atalho_em_uso(&cfg);
        let conflito = super::super::get(app).is_some_and(|f| {
            let store = f.store.lock().unwrap();
            store.prefs.enabled && conflita(store.prefs.key, &store.prefs.key_combo, &atalho)
        });
        let quer = cfg.shift_direito && !conflito;
        let mut ativo = ATIVO.lock().unwrap();
        if let Some(antigo) = ativo.take() {
            if quer && antigo.codes == atalho && antigo.modo == cfg.modo_agente {
                *ativo = Some(antigo);
                return;
            }
            let _ = antigo.tx.send((KeyEvent::Quit, Instant::now()));
            drop(antigo);
            crate::log::line("agente: atalho desligado");
        }
        if !quer {
            return;
        }
        let (tx, rx) = mpsc::channel::<(KeyEvent, Instant)>();
        match os::listen_agent(&atalho, tx.clone()) {
            Ok(listener) => {
                let app2 = app.clone();
                let modo = cfg.modo_agente;
                std::thread::Builder::new()
                    .name("lumen-agente-voz".into())
                    .spawn(move || run(app2, rx, modo))
                    .ok();
                *ativo = Some(Rodando {
                    tx,
                    _listener: listener,
                    codes: atalho,
                    modo: cfg.modo_agente,
                });
                crate::log::line("agente: atalho ligado");
            }
            Err(err) => crate::log::line(format!("agente: a tecla não pode ser vigiada: {err}")),
        }
    }

    fn run(app: AppHandle, rx: Receiver<(KeyEvent, Instant)>, modo: ModoAgente) {
        let Some(flow) = super::super::get(&app) else {
            return;
        };
        let mut seg = Maquina::new(modo);
        let mut ouvindo: Option<Listening> = None;
        loop {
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
                            crate::log::line("agente: ignorado em pausa rápida");
                            seg.reiniciar();
                        } else {
                            ouvindo = begin(&app, &flow, CaptureOwner::Agent);
                            if ouvindo.is_none() {
                                seg.reiniciar();
                            }
                        }
                    }
                    Acao::Terminar => {
                        if let Some(l) = ouvindo.take() {
                            terminar(&app, &flow, l);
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
                crate::log::line("agente: gravação cancelada por pausa rápida");
                continue;
            }
            if ouvindo.as_ref().is_some_and(|l| l.capture.has_failed()) {
                seg.reiniciar();
                if let Some(l) = ouvindo.take() {
                    tratar_falha_captura(&app, &flow, l);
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
                        terminar(&app, &flow, l);
                    }
                }
            }
        }
    }

    fn tratar_falha_captura(app: &AppHandle, flow: &Arc<Flow>, mut l: Listening) {
        crate::log::line("agente: capture_failed");
        drop(l.preview.take());
        drop(l._hush.take());
        let (samples_len, peak) = {
            let t = l.take.lock().unwrap();
            (t.samples.len(), t.peak)
        };
        if has_valid_speech(samples_len, peak) {
            terminar(app, flow, l);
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

    /// Soltou o Shift: pára de ouvir e manda o que foi falado ao agente, sem colar nada.
    fn terminar(app: &AppHandle, flow: &Arc<Flow>, mut l: Listening) {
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
            crate::log::line("agente: pedido ignorado em pausa rápida");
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
        if !cfg.ligado {
            if owned {
                flow.reset_pill_to_idle(app, CaptureOwner::Agent);
            }
            pill::announce(
                app,
                "lock",
                "#F7B32B",
                aviso_desligado(),
                Some(("Abrir o Controle do PC".into(), "openComputador")),
                10,
            );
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
            .name("lumen-agente-pedido".into())
            .spawn(move || {
                let falado = speech::transcribe_profile(profile, &amostras)
                    .map(|t| t.text)
                    .unwrap_or_default();
                match decidir(&cfg, &falado) {
                    Destino::Desligado => {
                        flow.reset_pill_to_idle(&app, CaptureOwner::Agent);
                        pill::announce(
                            &app,
                            "lock",
                            "#F7B32B",
                            aviso_desligado(),
                            Some(("Abrir o Controle do PC".into(), "openComputador")),
                            10,
                        );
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
                    Destino::Enviar(mensagem) => {
                        if !pode_iniciar(pausado()) {
                            crate::log::line("agente: pedido ignorado em pausa rápida");
                            flow.reset_pill_to_idle(&app, CaptureOwner::Agent);
                            return;
                        }
                        // Só o tamanho vai ao registro: o pedido é conteúdo do dono.
                        crate::log::line(format!(
                            "agente: pedido de voz com {} caracteres",
                            mensagem.chars().count()
                        ));
                        let resposta = crate::voice::via_chat::pedir(&app, &mensagem);
                        flow.reset_pill_to_idle(&app, CaptureOwner::Agent);
                        let texto: String = resposta.text.chars().take(240).collect();
                        if !texto.trim().is_empty() {
                            pill::announce(&app, "check", "#3B9EFF", texto, None, 12);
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
        use crate::speech::DictationProfile;

        let flow = Flow::for_tests();
        flow.set_last_failed(LastFailedTake {
            samples: vec![0.1, 0.2],
            profile: DictationProfile::Whisper,
            boost: false,
            seconds: 0.8,
            preview: None,
            front: None,
            window: None,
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
}
