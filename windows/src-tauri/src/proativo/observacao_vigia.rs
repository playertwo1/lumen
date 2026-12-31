#![allow(dead_code)]
// AP03: a leitura da janela em primeiro plano, só enquanto a observação está `Ativa`.
//
// O laço é uma thread que dorme 5 s entre as leituras e existe só com a sessão ativa. Quando ela pausa,
// bloqueia, entra em apresentação ou encerra, a thread para sozinha. Com a sessão desligada não há thread,
// nem leitura, nem CPU.
//
// O que sai da janela (app e título) fica só na memória (`ULTIMA`): sem disco, sem log e sem histórico.
// A ilha não recebe nada disso; recebe só a situação e o instante (`Visao`), vindos de `observacao`.
// Não lê: janela do próprio Lumen (sem processo legível), app fora da lista autorizada, app elevado e
// o que `computer_use::bloqueio` recusa (senha, credencial, UAC, administrador).

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use tauri::{AppHandle, Emitter};

use super::dose::{Clock, SystemClock};
use super::observacao::{aceitar_resultado, Estado, Evento, Observacao, Resultado};
/// Bloqueio de janela sensível (cópia mínima mantida só para `observacao_vigia`, removida na F3).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Bloqueio {
    Credenciais,
    Elevacao,
    Administrador,
}

const APPS_BLOQUEADOS: &[(&str, Bloqueio)] = &[
    ("consent", Bloqueio::Elevacao),
    ("consent.exe", Bloqueio::Elevacao),
    ("credentialuibroker", Bloqueio::Credenciais),
    ("credentialuibroker.exe", Bloqueio::Credenciais),
    ("credwiz", Bloqueio::Credenciais),
    ("credwiz.exe", Bloqueio::Credenciais),
    ("logonui", Bloqueio::Credenciais),
    ("logonui.exe", Bloqueio::Credenciais),
    ("winlogon", Bloqueio::Elevacao),
    ("winlogon.exe", Bloqueio::Elevacao),
    ("lockapp", Bloqueio::Credenciais),
    ("lockapp.exe", Bloqueio::Credenciais),
    ("securityhealthsystray", Bloqueio::Credenciais),
    ("windows security", Bloqueio::Credenciais),
    ("segurança do windows", Bloqueio::Credenciais),
];

const TITULOS_DE_ELEVACAO: &[&str] = &[
    "controle de conta de usuário",
    "user account control",
    "secure desktop",
    "área de trabalho segura",
];

const TITULOS_DE_CREDENCIAL: &[&str] = &[
    "credenciais",
    "credentials",
    "gerenciador de credenciais",
    "credential manager",
    "segurança do windows",
    "windows security",
    "windows hello",
    "insira o pin",
    "enter your pin",
    "digite sua senha",
    "enter your password",
    "entrar na conta",
];

fn janela_bloqueada(app: &str, titulo: &str, elevada: bool) -> Option<Bloqueio> {
    let a = app.trim().to_lowercase();
    let app_bloq = APPS_BLOQUEADOS
        .iter()
        .find(|(n, _)| *n == a)
        .map(|(_, b)| *b);
    let t = titulo.to_lowercase();
    let tit_bloq = if TITULOS_DE_ELEVACAO.iter().any(|p| t.contains(p)) {
        Some(Bloqueio::Elevacao)
    } else if TITULOS_DE_CREDENCIAL.iter().any(|p| t.contains(p)) {
        Some(Bloqueio::Credenciais)
    } else {
        None
    };
    app_bloq
        .or(tit_bloq)
        .or(elevada.then_some(Bloqueio::Administrador))
}

/// Intervalo entre duas leituras com a sessão ativa.
pub const INTERVALO: Duration = Duration::from_secs(5);

/// O que o leitor entrega de uma janela. `id` é um número opaco (o HWND), nunca mostrado.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Janela {
    pub id: String,
    /// Id do programa em minúsculas, sem `.exe` (como `flow::os::program_of`).
    pub app: String,
    pub titulo: String,
    /// Processo com mais privilégio que o Lumen (administrador ou elevado).
    pub elevada: bool,
}

/// De onde vem a janela em primeiro plano. Injetado: os testes usam um leitor falso.
pub trait LeitorJanela {
    fn primeiro_plano(&self) -> Option<Janela>;
}

/// Estado do Windows que pausa a leitura. Injetado: os testes não tocam na sessão real.
pub trait Sensores {
    fn tela_bloqueada(&self) -> bool;
    fn apresentacao(&self) -> bool;
}

/// Última leitura aceita. Só em memória; nunca gravada nem logada.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Leitura {
    /// Identificador opaco da janela (HWND). Só em memória; nunca gravado nem logado.
    pub janela_id: String,
    pub app: String,
    pub titulo: String,
}

/// Transição de janela sanitizada, só em memória, entregue ao coordenador enquanto a observação
/// está `Estado::Ativa`. Nunca gravada em disco nem enviada ao log.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TransicaoJanela {
    pub geracao: u64,
    /// Identificador opaco da janela (HWND). Só em memória; nunca gravado nem logado.
    pub janela_id: String,
    pub app: String,
    pub titulo: String,
}

const MAX_TITULO_SANITIZADO: usize = 120;

fn sanitizar_texto(bruto: &str) -> String {
    bruto
        .chars()
        .filter(|c| !c.is_control())
        .take(MAX_TITULO_SANITIZADO)
        .collect::<String>()
        .trim()
        .to_string()
}

/// Produz uma transição sanitizada quando a observação está `Estado::Ativa`, fora do modo privado,
/// e a janela autorizada mudou em relação à leitura anterior. Sem transição ou fora de `Ativa`,
/// devolve `None`.
pub fn sanitizar_transicao(
    obs: &Observacao,
    anterior: &Option<Leitura>,
    atual: &Option<Leitura>,
) -> Option<TransicaoJanela> {
    if obs.sessao.estado != Estado::Ativa || obs.sessao.privado {
        return None;
    }
    let nova = atual.as_ref()?;
    if anterior.as_ref() == Some(nova) {
        return None;
    }
    let app = sanitizar_texto(&nova.app).to_lowercase();
    if app.is_empty() {
        return None;
    }
    Some(TransicaoJanela {
        geracao: obs.sessao.geracao,
        janela_id: nova.janela_id.clone(),
        app,
        titulo: sanitizar_texto(&nova.titulo),
    })
}

/// Leitor somente-leitura em memória de `ULTIMA`. Só devolve a leitura enquanto a observação está
/// `Estado::Ativa`, fora do modo privado e sem pausa global. Nunca grava nem loga.
pub fn ultima_leitura() -> Option<Leitura> {
    if super::pausa_global_ativa() {
        return None;
    }
    let obs = super::observacao_guard();
    if obs.sessao.estado != Estado::Ativa || obs.sessao.privado {
        return None;
    }
    ultima_guard().clone()
}

/// O que o laço faz depois de um passo.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Passo {
    Continuar,
    Parar,
}

/// A última leitura aceita. Limpa a cada passo que não lê (pausa, bloqueio, troca, encerramento).
static ULTIMA: Mutex<Option<Leitura>> = Mutex::new(None);

/// Se a thread do laço está viva. Muda só com o lock da observação segurado.
static RODANDO: AtomicBool = AtomicBool::new(false);

fn ultima_guard() -> MutexGuard<'static, Option<Leitura>> {
    ULTIMA.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Um passo do laço. Sem sessão ativa não chama o leitor nem o sensor de janela.
pub fn passo(
    obs: &mut Observacao,
    agora_ms: i64,
    leitor: &dyn LeitorJanela,
    sensores: &dyn Sensores,
    ultima: &mut Option<Leitura>,
) -> Passo {
    if obs.sessao.estado != Estado::Ativa {
        *ultima = None;
        return Passo::Parar;
    }
    if sensores.tela_bloqueada() {
        *obs = obs.aplicar(Evento::WindowsBloqueou, agora_ms);
        *ultima = None;
        return Passo::Parar;
    }
    if sensores.apresentacao() {
        *obs = obs.aplicar(Evento::ApresentacaoIniciou, agora_ms);
        *ultima = None;
        return Passo::Parar;
    }
    let Some(janela) = leitor.primeiro_plano() else {
        *ultima = None;
        return Passo::Continuar;
    };
    let recusada = janela_bloqueada(&janela.app, &janela.titulo, janela.elevada).is_some();
    let resultado = Resultado {
        geracao: obs.sessao.geracao,
        janela_id: janela.id.clone(),
        app: janela.app.clone(),
    };
    *ultima = if !recusada && aceitar_resultado(&obs.sessao, &janela.id, &resultado) {
        Some(Leitura {
            janela_id: janela.id,
            app: janela.app,
            titulo: janela.titulo,
        })
    } else {
        None
    };
    Passo::Continuar
}

/// Esquece a última leitura. Chamado ao encerrar, para nada da sessão anterior ficar na memória.
pub fn limpar_ultima() {
    *ultima_guard() = None;
}

/// Liga a thread do laço se ela não estiver viva. Chamar com o lock da observação segurado, logo
/// depois de `LigarManual`; assim a parada (que também só muda o flag com o lock) não se perde.
pub fn garantir_rodando(app: AppHandle) {
    if RODANDO.swap(true, Ordering::SeqCst) {
        return;
    }
    let criada = std::thread::Builder::new()
        .name("proativo-observacao".into())
        .spawn(move || laco(app));
    if criada.is_err() {
        RODANDO.store(false, Ordering::SeqCst);
    }
}

fn laco(app: AppHandle) {
    loop {
        std::thread::sleep(INTERVALO);
        let pausado_global = super::pausa_global_ativa();
        let mut obs = super::observacao_guard();
        let mut ultima = ultima_guard();
        let antes = obs.visao();
        let anterior = ultima.clone();
        let resultado = if pausado_global {
            *obs = obs.aplicar(Evento::Pausar, SystemClock.now_ms());
            *ultima = None;
            Passo::Parar
        } else {
            passo(
                &mut obs,
                SystemClock.now_ms(),
                &LeitorReal,
                &SensoresReais,
                &mut ultima,
            )
        };
        let depois = obs.visao();
        let transicao = sanitizar_transicao(&obs, &anterior, &ultima);
        if resultado == Passo::Parar {
            // Com o lock segurado: um ligar que chegar agora vê o flag já baixo e cria outra thread.
            RODANDO.store(false, Ordering::SeqCst);
        }
        drop(ultima);
        drop(obs);
        if antes != depois {
            let _ = app.emit("proativo-observacao-changed", depois);
        }
        if let Some(transicao) = transicao {
            super::coordenador::ao_transicionar_janela(&app, transicao);
        }
        if resultado == Passo::Parar {
            super::coordenador::ao_parar_observacao();
            return;
        }
    }
}

/// A janela em primeiro plano pelas APIs Win32 que o app já usa (`flow::os`). Não lê conteúdo:
/// só o nome do programa e o título da janela.
pub struct LeitorReal;

impl LeitorJanela for LeitorReal {
    fn primeiro_plano(&self) -> Option<Janela> {
        let (programa, hwnd) = crate::flow::os::foreground_target();
        // Sem programa legível (janela do próprio Lumen, UWP sem acesso, área de trabalho): não lê.
        let (app, _nome) = programa?;
        let id = hwnd?;
        Some(Janela {
            id: id.to_string(),
            app,
            titulo: titulo_da_janela(id),
            elevada: crate::flow::os::foreground_is_elevated(),
        })
    }
}

fn titulo_da_janela(id: u64) -> String {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{GetWindowTextLengthW, GetWindowTextW};
    let hwnd = HWND(id as usize as *mut _);
    unsafe {
        let tamanho = GetWindowTextLengthW(hwnd);
        if tamanho <= 0 {
            return String::new();
        }
        let mut buffer = vec![0u16; tamanho as usize + 1];
        let lidos = GetWindowTextW(hwnd, &mut buffer);
        String::from_utf16_lossy(&buffer[..lidos.max(0) as usize])
    }
}

/// Tela bloqueada e apresentação, pelos sensores que o aviso já usa (`avisos_windows`).
pub struct SensoresReais;

impl Sensores for SensoresReais {
    fn tela_bloqueada(&self) -> bool {
        crate::avisos_windows::tela_bloqueada()
    }

    fn apresentacao(&self) -> bool {
        crate::avisos_windows::apresentacao()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    /// Leitor falso: devolve a janela dada e conta as chamadas.
    struct Falso {
        janela: Option<Janela>,
        chamadas: Cell<u32>,
    }

    impl Falso {
        fn com(janela: Option<Janela>) -> Self {
            Falso {
                janela,
                chamadas: Cell::new(0),
            }
        }
    }

    impl LeitorJanela for Falso {
        fn primeiro_plano(&self) -> Option<Janela> {
            self.chamadas.set(self.chamadas.get() + 1);
            self.janela.clone()
        }
    }

    #[derive(Default)]
    struct SensoresFalsos {
        bloqueada: bool,
        apresentacao: bool,
    }

    impl Sensores for SensoresFalsos {
        fn tela_bloqueada(&self) -> bool {
            self.bloqueada
        }
        fn apresentacao(&self) -> bool {
            self.apresentacao
        }
    }

    fn janela(id: &str, app: &str, titulo: &str) -> Janela {
        Janela {
            id: id.into(),
            app: app.into(),
            titulo: titulo.into(),
            elevada: false,
        }
    }

    fn ativa(apps: &[&str]) -> Observacao {
        Observacao::default().aplicar(
            Evento::LigarManual {
                apps: apps.iter().map(|a| a.to_string()).collect(),
            },
            1_000,
        )
    }

    #[test]
    fn intervalo_e_de_cinco_segundos() {
        assert_eq!(INTERVALO, Duration::from_secs(5));
    }

    #[test]
    fn laco_nao_roda_com_a_sessao_desligada() {
        let mut obs = Observacao::default();
        let leitor = Falso::com(Some(janela("100", "outlook", "Caixa")));
        let mut ultima = None;
        let p = passo(
            &mut obs,
            2_000,
            &leitor,
            &SensoresFalsos::default(),
            &mut ultima,
        );
        assert_eq!(p, Passo::Parar);
        assert_eq!(leitor.chamadas.get(), 0, "desligada não pode ler");
        assert!(ultima.is_none());
    }

    #[test]
    fn ativa_le_app_permitido_e_guarda_so_na_memoria() {
        let mut obs = ativa(&["outlook"]);
        let leitor = Falso::com(Some(janela("100", "outlook", "Caixa de entrada")));
        let mut ultima = None;
        let p = passo(
            &mut obs,
            2_000,
            &leitor,
            &SensoresFalsos::default(),
            &mut ultima,
        );
        assert_eq!(p, Passo::Continuar);
        assert_eq!(leitor.chamadas.get(), 1);
        assert_eq!(
            ultima,
            Some(Leitura {
                janela_id: "100".into(),
                app: "outlook".into(),
                titulo: "Caixa de entrada".into(),
            })
        );
    }

    #[test]
    fn privado_para_a_leitura_limpa_a_ultima_e_desligar_nao_reativa() {
        let mut obs = ativa(&["outlook"]);
        let leitor = Falso::com(Some(janela("100", "outlook", "Caixa de entrada")));
        let mut ultima = None;
        passo(
            &mut obs,
            2_000,
            &leitor,
            &SensoresFalsos::default(),
            &mut ultima,
        );
        assert!(ultima.is_some());

        // Ligar o privado: o laço para e a última leitura some.
        obs = obs.aplicar(Evento::ModoPrivado(true), 3_000);
        let p = passo(
            &mut obs,
            4_000,
            &leitor,
            &SensoresFalsos::default(),
            &mut ultima,
        );
        assert_eq!(p, Passo::Parar);
        assert!(ultima.is_none(), "a última leitura some com o privado");
        let lidas = leitor.chamadas.get();

        // Desligar o privado não liga a observação de volta: nada é lido.
        obs = obs.aplicar(Evento::ModoPrivado(false), 5_000);
        let p = passo(
            &mut obs,
            6_000,
            &leitor,
            &SensoresFalsos::default(),
            &mut ultima,
        );
        assert_eq!(p, Passo::Parar);
        assert_eq!(leitor.chamadas.get(), lidas, "não leu depois de desligar");
        assert!(ultima.is_none());
    }

    #[test]
    fn app_fora_da_lista_nao_e_guardado() {
        let mut obs = ativa(&["outlook"]);
        let leitor = Falso::com(Some(janela("200", "notepad", "Sem título")));
        let mut ultima = None;
        passo(
            &mut obs,
            2_000,
            &leitor,
            &SensoresFalsos::default(),
            &mut ultima,
        );
        assert!(ultima.is_none());
    }

    #[test]
    fn sem_janela_legivel_nao_guarda_nada() {
        let mut obs = ativa(&["outlook"]);
        let leitor = Falso::com(None);
        let mut ultima = Some(Leitura {
            janela_id: "100".into(),
            app: "outlook".into(),
            titulo: "antiga".into(),
        });
        let p = passo(
            &mut obs,
            2_000,
            &leitor,
            &SensoresFalsos::default(),
            &mut ultima,
        );
        assert_eq!(p, Passo::Continuar);
        assert!(ultima.is_none());
    }

    #[test]
    fn bloqueado_nao_e_lido() {
        let mut obs = ativa(&["outlook", "consent"]);
        let mut ultima = None;
        // Elevação do Windows (app da lista de bloqueio).
        let consent = Falso::com(Some(janela(
            "300",
            "consent",
            "Controle de Conta de Usuário",
        )));
        passo(
            &mut obs,
            2_000,
            &consent,
            &SensoresFalsos::default(),
            &mut ultima,
        );
        assert!(ultima.is_none());
        // Título de pedido de credencial num app permitido.
        let credencial = Falso::com(Some(janela("301", "outlook", "Credenciais do Windows")));
        passo(
            &mut obs,
            2_000,
            &credencial,
            &SensoresFalsos::default(),
            &mut ultima,
        );
        assert!(ultima.is_none());
        // Processo elevado (administrador) num app permitido.
        let elevada = Falso::com(Some(Janela {
            elevada: true,
            ..janela("302", "outlook", "Caixa")
        }));
        passo(
            &mut obs,
            2_000,
            &elevada,
            &SensoresFalsos::default(),
            &mut ultima,
        );
        assert!(ultima.is_none());
    }

    #[test]
    fn tela_bloqueada_pausa_sem_ler() {
        let mut obs = ativa(&["outlook"]);
        let leitor = Falso::com(Some(janela("100", "outlook", "Caixa")));
        let sensores = SensoresFalsos {
            bloqueada: true,
            ..Default::default()
        };
        let mut ultima = None;
        let p = passo(&mut obs, 2_000, &leitor, &sensores, &mut ultima);
        assert_eq!(p, Passo::Parar);
        assert_eq!(obs.sessao.estado, Estado::BloqueadaPeloWindows);
        assert_eq!(leitor.chamadas.get(), 0);
        assert!(ultima.is_none());
    }

    #[test]
    fn apresentacao_pausa_sem_ler() {
        let mut obs = ativa(&["outlook"]);
        let leitor = Falso::com(Some(janela("100", "outlook", "Caixa")));
        let sensores = SensoresFalsos {
            apresentacao: true,
            ..Default::default()
        };
        let mut ultima = None;
        assert_eq!(
            passo(&mut obs, 2_000, &leitor, &sensores, &mut ultima),
            Passo::Parar
        );
        assert_eq!(obs.sessao.estado, Estado::Apresentacao);
        assert_eq!(leitor.chamadas.get(), 0);
    }

    #[test]
    fn encerrar_para_a_leitura_e_esquece_o_que_foi_lido() {
        let mut obs = ativa(&["outlook"]);
        let leitor = Falso::com(Some(janela("100", "outlook", "Caixa")));
        let mut ultima = None;
        passo(
            &mut obs,
            2_000,
            &leitor,
            &SensoresFalsos::default(),
            &mut ultima,
        );
        assert!(ultima.is_some());
        obs = obs.aplicar(Evento::Encerrar, 3_000);
        let p = passo(
            &mut obs,
            8_000,
            &leitor,
            &SensoresFalsos::default(),
            &mut ultima,
        );
        assert_eq!(p, Passo::Parar);
        assert_eq!(
            leitor.chamadas.get(),
            1,
            "depois de encerrar não há nova leitura"
        );
        assert!(ultima.is_none());
    }

    #[test]
    fn troca_de_pausa_descarta_o_que_ja_foi_lido() {
        let mut obs = ativa(&["outlook"]);
        let leitor = Falso::com(Some(janela("100", "outlook", "Caixa")));
        let mut ultima = None;
        passo(
            &mut obs,
            2_000,
            &leitor,
            &SensoresFalsos::default(),
            &mut ultima,
        );
        obs = obs.aplicar(Evento::Pausar, 3_000);
        passo(
            &mut obs,
            8_000,
            &leitor,
            &SensoresFalsos::default(),
            &mut ultima,
        );
        assert!(ultima.is_none());
        assert_eq!(leitor.chamadas.get(), 1);
    }

    #[test]
    fn so_a_janela_do_hub_liga_a_observacao() {
        // O checkout do Windows pode trazer CRLF; o fim do comando é procurado como "\n}\n".
        let src = include_str!("mod.rs").replace("\r\n", "\n");
        let inicio = src
            .find("pub fn proativo_observacao_ligar(")
            .expect("o comando de ligar existe");
        let resto = &src[inicio..];
        let corpo = &resto[..resto.find("\n}\n").expect("fim do comando")];
        assert!(
            corpo.contains("only_hub(&window)"),
            "o ligar precisa ser só do Hub"
        );
        assert!(!corpo.contains("only_any"), "a ilha não liga a observação");
        // F2: Controle do PC removido, então nenhum lugar aplica LigarManual.
        let ligacoes = src.matches("Evento::LigarManual").count();
        assert_eq!(ligacoes, 0, "sem Controle do PC não há LigarManual");
    }

    #[test]
    fn nada_da_janela_vai_para_disco_nem_para_log() {
        let codigo = include_str!("observacao_vigia.rs")
            .split("#[cfg(test)]")
            .next()
            .unwrap();
        for banido in [
            "std::fs",
            "fs::",
            "File::",
            "write_all",
            "log::",
            "println!",
            "eprintln!",
            "tracing::",
            "serde_json::to_",
            "persist",
        ] {
            assert!(!codigo.contains(banido), "observacao_vigia.rs usa {banido}");
        }
    }
}
